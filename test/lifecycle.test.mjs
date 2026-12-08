import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTestStore } from './test-store.mjs';
import { runLifecycle, collectPveTraffic, processLifecycleActions } from '../src/lifecycle.mjs';

test('lifecycle expires services, warns before expiry and resets traffic', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-life-'));
  const store = await createTestStore();
  try {
    store.write((db) => {
      db.users.push({ id: 1, name: 'User', username: 'user', passwordHash: 'hash', role: 'customer', createdAt: new Date().toISOString() });
      db.instances.push(
        { id: 1, userId: 1, name: 'expired', status: 'active', expiresAt: new Date(Date.now() - 1000).toISOString(), createdAt: new Date().toISOString() },
        { id: 2, userId: 1, name: 'soon', status: 'active', expiresAt: new Date(Date.now() + 3 * 86400000).toISOString(), createdAt: new Date().toISOString() },
        { id: 3, userId: 1, name: 'traffic', status: 'active', expiresAt: new Date(Date.now() + 30 * 86400000).toISOString(), trafficUsedGB: 10, trafficResetAt: new Date(Date.now() - 1000).toISOString(), createdAt: new Date().toISOString() }
      );
    });
    const result = runLifecycle(store);
    assert.equal(result.expired, 1);
    assert.equal(result.warned, 1);
    assert.equal(result.trafficReset, 1);
    assert.equal(store.read().instances[0].status, 'expired');
    assert.ok(store.read().instances[1].expiryWarningAt);
    assert.equal(store.read().instances[2].trafficUsedGB, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('PVE traffic collection accumulates deltas and handles reset to zero', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-traffic-'));
  const store = await createTestStore();
  try {
    store.write((db) => {
      db.instances.push({ id: 1, status: 'active', pve: { node: 'pve', vmid: '106' }, lastRawIn: 100, lastRawOut: 50, trafficUsedBytes: 0, createdAt: new Date().toISOString() });
    });
    const driver = { status: async () => ({ status: 'running', netin: 10, netout: 5 }) };
    const result = await collectPveTraffic(store, driver);
    assert.equal(result.updated, 1);
    assert.equal(store.read().instances[0].trafficUsedBytes, 15);
    assert.equal(store.read().instances[0].lastRawIn, 10);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('upstream expiry preserves the instance for remote reconciliation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'idc-upstream-life-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await createTestStore();
  store.write(db => db.instances.push({ id: 70, provisionMode: 'upstream', status: 'active',
    expiresAt: new Date(Date.now() - 1000).toISOString(), providerRemoteId: '55' }));
  assert.equal(runLifecycle(store).expired, 1);
  store.write(db => { db.instances[0].graceUntil = new Date(Date.now() - 1000).toISOString(); });
  assert.equal(runLifecycle(store).graceExpired, 0);
  assert.deepEqual(await processLifecycleActions(store), []);
  assert.equal(store.read().instances[0].status, 'expired');
});


test('lifecycle actions stop on expiry, destroy after grace and clean NAT/IP', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-life-actions-'));
  const store = await createTestStore();
  try {
    store.write((db) => {
      db.users.push({ id: 1, name: 'User', username: 'user', passwordHash: 'hash', role: 'customer', createdAt: new Date().toISOString() });
      db.instances.push({ id: 1, userId: 1, name: 'vm', status: 'active', expiresAt: new Date(Date.now() - 1000).toISOString(), pve: { vmid: '106' }, createdAt: new Date().toISOString() });
      db.ipAddresses.push({ id: 'ip1', nodeId: 'pve', poolType: 'nat', ip: '192.168.9.240', status: 'allocated', instanceId: 1, createdAt: new Date().toISOString() });
      db.natRules.push({ id: 'nat1', nodeId: 'pve', instanceId: 1, wanInterface: 'wan1', publicIp: '203.0.113.1', publicPort: 22000, privateIp: '192.168.9.240', privatePort: 22, protocol: 'tcp', ikuaiRuleId: '8', status: 'active' });
      db.instanceSnapshots.push({ id: 1, instanceId: 1, snapName: 'before-destroy' });
    });
    const calls = [];
    const driver = { stop: async (vmid) => calls.push(['stop', vmid]), destroy: async (vmid) => calls.push(['destroy', vmid]) };
    let remoteRules = [{ id: '8', interfaceName: 'wan1', lanAddr: '192.168.9.240', lanPort: 22, wanPort: 22000, protocol: 'tcp' }];
    const ikuai = {
      getDnatRules: async () => remoteRules,
      deleteDnat: async id => { calls.push(['nat', id]); remoteRules = []; },
    };
    const first = runLifecycle(store);
    assert.equal(first.expired, 1);
    assert.equal(store.read().instances[0].lifecycleAction, 'stop');
    await processLifecycleActions(store, { driverFor: () => driver, ikuaiFor: () => ikuai });
    assert.equal(store.read().instances[0].status, 'expired');
    assert.equal(store.read().instances[0].lifecycleAction, '');
    store.write((db) => { db.instances[0].graceUntil = new Date(Date.now() - 1000).toISOString(); });
    const second = runLifecycle(store);
    assert.equal(second.graceExpired, 1);
    assert.equal(store.read().instances[0].lifecycleAction, 'destroy');
    await processLifecycleActions(store, { driverFor: () => driver, ikuaiFor: () => ikuai });
    assert.equal(store.read().instances[0].status, 'deleted');
    assert.equal(store.read().natRules.length, 0);
    assert.equal(store.read().ipAddresses[0].status, 'cooldown');
    assert.ok(calls.some((call) => call[0] === 'stop'));
    assert.ok(calls.some((call) => call[0] === 'destroy'));
    assert.ok(calls.some((call) => call[0] === 'nat'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a customer stopped VM still expires and is destroyed only after its grace period', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-stopped-life-'));
  const store = await createTestStore();
  try {
    store.write(db => {
      db.users.push({ id: 1, name: 'User', username: 'user', passwordHash: 'hash', role: 'customer' });
      db.instances.push({ id: 1, userId: 1, name: 'stopped VM', status: 'stopped', expiresAt: new Date(Date.now() - 1000).toISOString(), pve: { vmid: '109', nodeId: 'node-1' } });
    });
    const calls = [];
    const driver = {
      status: async () => ({ status: 'stopped' }),
      stop: async () => calls.push('stop'),
      destroy: async vmid => calls.push(['destroy', vmid]),
    };
    assert.equal(runLifecycle(store).expired, 1);
    await processLifecycleActions(store, { driverFor: () => driver });
    assert.equal(store.read().instances[0].status, 'expired');
    assert.deepEqual(calls, []);

    store.write(db => { db.instances[0].graceUntil = new Date(Date.now() - 1000).toISOString(); });
    assert.equal(runLifecycle(store).graceExpired, 1);
    await processLifecycleActions(store, { driverFor: () => driver });
    assert.equal(store.read().instances[0].status, 'deleted');
    assert.deepEqual(calls, [['destroy', '109']]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('expiry refuses a reused VMID and retains the IP until router deletion is confirmed', async t => {
  const root = await mkdtemp(join(tmpdir(), 'idc-life-guard-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await createTestStore();
  store.write(db => {
    db.instances.push({ id: 1, status: 'expired', lifecycleAction: 'destroy', pve: { nodeId: 'node-x', vmid: '106', identity: 'ours' } });
    db.ipAddresses.push({ id: 'ip1', nodeId: 'node-x', poolType: 'nat', ip: '192.0.2.9', status: 'allocated', instanceId: 1 });
    db.natRules.push({ id: 'nat1', nodeId: 'node-x', instanceId: 1, wanInterface: 'wan1', ikuaiRuleId: '2', privateIp: '192.0.2.9', privatePort: 22, publicPort: 22000, protocol: 'tcp', routerComment: 'ours' });
  });
  let identity = 'replacement';
  let remote = [{ id: 2, interfaceName: 'wan1', lanAddr: '192.0.2.9', lanPort: 22, wanPort: 22000, protocol: 'tcp', comment: 'unrelated' }];
  let allowDelete = false;
  const calls = [];
  const driver = { config: async () => ({ description: 'idc-instance:' + identity }), destroy: async () => calls.push('vm') };
  const ikuai = {
    getDnatRules: async () => remote,
    deleteDnat: async () => { calls.push('router'); if (allowDelete) remote = []; },
  };
  const process = () => processLifecycleActions(store, { driverFor: () => driver, ikuaiFor: () => ikuai });
  assert.equal((await process())[0].status, 'failed');
  assert.deepEqual(calls, []);
  identity = 'ours';
  assert.equal((await process())[0].status, 'failed');
  assert.deepEqual(calls, [], 'cannot delete a conflicting router rule ID');
  remote[0].comment = 'ours';
  assert.equal((await process())[0].status, 'failed');
  assert.deepEqual(calls, ['router']);
  assert.equal(store.read().ipAddresses[0].status, 'allocated');
  assert.equal(store.read().natRules.length, 1);
  allowDelete = true;
  assert.equal((await process())[0].status, 'completed');
  assert.deepEqual(calls, ['router', 'router', 'vm']);
  assert.equal(store.read().ipAddresses[0].status, 'cooldown');
  assert.equal(store.read().natRules.length, 0);
});

test('traffic reset keeps the cumulative counters as a billing-period baseline', async t => {
  const root = await mkdtemp(join(tmpdir(), 'idc-traffic-baseline-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await createTestStore();
  store.write(db => db.instances.push({ id: 1, status: 'running', pve: { vmid: '120' }, trafficResetAt: new Date(Date.now() - 1000).toISOString() }));
  let counters = { netin: 100, netout: 50 };
  const driver = { status: async () => ({ status: 'running', ...counters }) };
  assert.equal((await collectPveTraffic(store, driver)).updated, 1);
  assert.equal(store.read().instances[0].trafficUsedBytes, 150);
  assert.equal(runLifecycle(store).trafficReset, 1);
  assert.equal((await collectPveTraffic(store, driver)).updated, 1);
  assert.equal(store.read().instances[0].trafficUsedBytes, 0);
  counters = { netin: 111, netout: 60 };
  assert.equal((await collectPveTraffic(store, driver)).updated, 1);
  assert.equal(store.read().instances[0].trafficUsedBytes, 21);
});
