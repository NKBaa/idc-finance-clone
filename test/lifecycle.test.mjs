import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTestStore } from './test-store.mjs';
import { runLifecycle, collectPveTraffic, processLifecycleActions } from '../src/lifecycle.mjs';
import { readPveNicBandwidth } from '../src/disk-io.mjs';
import { trafficNicLimits } from '../src/traffic-policy.mjs';

test('exhausted traffic throttles uplinks without stopping the VM and restores the saved allocation on reset', async () => {
  const store = await createTestStore();
  const config = {
    net0: 'virtio,bridge=vmbr0,rate=10', ipconfig0: 'ip=10.0.0.2/24,gw=10.0.0.1',
    net1: 'virtio,bridge=vmbr1,rate=2.5', ipconfig1: 'ip6=2001:db8::2/64,gw6=2001:db8::1',
    net2: 'virtio,bridge=vmbr2,rate=1', ipconfig2: 'ip=10.2.0.2/24',
  };
  store.write(db => db.instances.push({ id: 1, status: 'active', pve: { vmid: '301' }, product: { bandwidth: 100 },
    trafficLimitBytes: 100, trafficUsedBytes: 100, nicBandwidthAllocation: { net0: 80, net1: 20 } }));
  let writes = 0;
  const driver = {
    config: async () => ({ ...config }),
    configure: async (_vmid, patch) => { writes++; Object.assign(config, patch); },
    stop: () => assert.fail('traffic exhaustion must not stop the VM'),
    start: () => assert.fail('throttling must not change power state'),
  };
  runLifecycle(store);
  assert.equal(store.read().instances[0].lifecycleAction, 'throttle_traffic');
  assert.equal((await processLifecycleActions(store, { driverFor: () => driver }))[0].status, 'completed');
  assert.equal(store.read().instances[0].status, 'active');
  assert.ok(store.read().instances[0].trafficThrottledAt);
  assert.ok(readPveNicBandwidth(config.net0) + readPveNicBandwidth(config.net1) <= 5);
  assert.equal(readPveNicBandwidth(config.net2), 0);
  assert.deepEqual(store.read().instances[0].nicBandwidthAllocation, { net0: 80, net1: 20 });
  runLifecycle(store);
  await processLifecycleActions(store, { driverFor: () => driver });
  assert.equal(writes, 1, 'a completed throttle is not repeatedly applied');
  store.write(db => { db.instances[0].trafficResetAt = new Date(Date.now() - 1).toISOString(); });
  runLifecycle(store);
  await processLifecycleActions(store, { driverFor: () => driver });
  assert.equal(readPveNicBandwidth(config.net0), 80);
  assert.equal(readPveNicBandwidth(config.net1), 20);
  assert.equal(store.read().instances[0].trafficThrottledAt, '');
  assert.equal(store.read().instances[0].trafficBandwidthRestore, undefined);
});

test('failed throttling retries, quota recovery cancels it, and expiry still takes priority', async () => {
  const store = await createTestStore();
  let fail = true;
  const config = { net0: 'virtio,rate=12.5' };
  const driver = { config: async () => ({ ...config }), configure: async (_id, patch) => {
    if (fail) throw Error('temporary network error');
    Object.assign(config, patch);
  } };
  store.write(db => db.instances.push({ id: 1, status: 'stopped', pve: { vmid: '301' }, product: { bandwidth: 100 },
    trafficLimitBytes: 100, trafficUsedBytes: 100 }));
  runLifecycle(store);
  assert.equal((await processLifecycleActions(store, { driverFor: () => driver }))[0].status, 'failed');
  assert.equal(store.read().instances[0].lifecycleAttempts, 1);
  fail = false;
  await processLifecycleActions(store, { driverFor: () => driver });
  assert.equal(readPveNicBandwidth(config.net0), 5);
  assert.equal(store.read().instances[0].status, 'stopped');
  store.write(db => { db.instances[0].trafficLimitBytes = 200; });
  runLifecycle(store);
  await processLifecycleActions(store, { driverFor: () => driver });
  assert.equal(readPveNicBandwidth(config.net0), 100);
  store.write(db => Object.assign(db.instances[0], { trafficLimitBytes: 100, lifecycleAction: 'throttle_traffic', expiresAt: new Date(Date.now() - 1).toISOString() }));
  assert.equal(runLifecycle(store).expired, 1);
  assert.equal(store.read().instances[0].lifecycleAction, 'stop');
});

test('traffic cap never increases a slower plan or emits unlimited rates for tiny allocations', () => {
  const instance = { trafficLimitBytes: 100, trafficUsedBytes: 100, product: { bandwidth: 3 } };
  assert.deepEqual(trafficNicLimits(instance, ['net0', 'net1']), { net0: 1.5, net1: 1.5 });
  const rates = trafficNicLimits(instance, ['net0', 'net1'], { net0: 0.001, net1: 1000 });
  assert.ok(rates.net0 > 0 && rates.net1 > 0 && rates.net0 + rates.net1 <= 5);
});

test('legacy traffic-suspended VMs resume with the cap and an obsolete throttle cannot stop an unlimited VM', async () => {
  const store = await createTestStore();
  const config = { net0: 'virtio,rate=12.5' };
  let starts = 0;
  const driver = {
    config: async () => ({ ...config }), configure: async (_id, patch) => Object.assign(config, patch),
    status: async () => ({ status: 'stopped' }), start: async () => { starts++; },
    stop: () => assert.fail('traffic actions never stop a VM'),
  };
  store.write(db => db.instances.push({ id: 1, status: 'suspended', suspendReason: 'traffic_limit', pve: { vmid: '301' },
    product: { bandwidth: 100 }, trafficLimitBytes: 100, trafficUsedBytes: 100 }));
  runLifecycle(store);
  await processLifecycleActions(store, { driverFor: () => driver });
  assert.equal(starts, 1);
  assert.equal(readPveNicBandwidth(config.net0), 5);
  assert.equal(store.read().instances[0].status, 'active');
  store.write(db => Object.assign(db.instances[0], { trafficLimitBytes: 0, lifecycleAction: 'throttle_traffic', lifecycleActionAt: new Date().toISOString() }));
  await processLifecycleActions(store, { driverFor: () => driver });
  assert.equal(store.read().instances[0].lifecycleAction, 'restore_traffic');
  await processLifecycleActions(store, { driverFor: () => driver });
  assert.equal(readPveNicBandwidth(config.net0), 100);
  assert.equal(starts, 1);
});

test('deletion protection skips elapsed grace periods and stops already queued destruction', async () => {
  const store = await createTestStore();
  const past = new Date(Date.now() - 86400000).toISOString();
  store.write(db => {
    db.instances.push({ id: 1, userId: 1, status: 'expired', graceUntil: past, deletionLocked: true, pve: { vmid: '301' } });
  });
  runLifecycle(store);
  assert.equal(store.read().instances[0].lifecycleAction, undefined);
  store.write(db => Object.assign(db.instances[0], { lifecycleAction: 'destroy', lifecycleActionAt: past }));
  await processLifecycleActions(store, { driverFor: () => assert.fail('protected VM should never reach its driver') });
  assert.equal(store.read().instances[0].status, 'expired');
  assert.equal(store.read().instances[0].lifecycleAction, '');
  store.write(db => { db.instances[0].deletionLocked = false; });
  runLifecycle(store);
  assert.equal(store.read().instances[0].lifecycleAction, 'destroy');
});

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

test('automatic traffic purchases debit once, extend only the current quota, and stop at the cycle cap', async () => {
  const store = await createTestStore();
  store.write(db => {
    db.users.push({ id: 1, role: 'customer', balance: 1000, name: 'User' });
    db.products.push({ id: 9, upgradeUnitPrices: { traffic: 100 }, resources: { traffic: { unitPrice: 50 } } });
    db.instances.push({ id: 1, userId: 1, productId: 9, product: {}, status: 'active', trafficLimitBytes: 10 * 1024 ** 3,
      trafficUsedBytes: 8 * 1024 ** 3, trafficResetAt: new Date(Date.now() + 86400000).toISOString(),
      autoTrafficPurchase: true, autoTrafficPackageGB: 5, autoTrafficCycleLimitCents: 1000, trafficPurchaseSpentCents: 0 });
  });

  assert.equal(runLifecycle(store).trafficPurchases, 1);
  let state = store.read();
  assert.equal(state.instances[0].trafficLimitBytes, 15 * 1024 ** 3);
  assert.equal(state.instances[0].autoTrafficAddedBytes, 5 * 1024 ** 3);
  assert.equal(state.instances[0].autoTrafficBaseLimitBytes, 10 * 1024 ** 3);
  assert.equal(state.instances[0].trafficPurchaseSpentCents, 500);
  assert.equal(state.users[0].balance, 500);
  assert.equal(state.orders[0].type, '流量包订单');
  assert.equal(state.transactions[0].amount, -500);
  assert.equal(runLifecycle(store).trafficPurchases, 0);

  store.write(db => { db.instances[0].trafficUsedBytes = 12 * 1024 ** 3; });
  assert.equal(runLifecycle(store).trafficPurchases, 1);
  state = store.read();
  assert.equal(state.instances[0].trafficPurchaseSpentCents, 1000);
  assert.equal(state.users[0].balance, 0);
  assert.equal(state.orders.length, 2);

  store.write(db => { db.instances[0].trafficUsedBytes = 16 * 1024 ** 3; });
  assert.equal(runLifecycle(store).trafficPurchases, 0);
  assert.equal(store.read().instances[0].trafficPurchaseError, '已达到本周期自动购流消费上限');
  assert.equal(store.read().orders.length, 2);

  store.write(db => {
    db.instances[0].trafficResetAt = new Date(Date.now() - 1).toISOString();
    db.instances[0].trafficUsedBytes = 16 * 1024 ** 3;
    db.instances[0].autoTrafficBaseLimitBytes = 20 * 1024 ** 3;
    db.instances[0].trafficLimitBytes = 30 * 1024 ** 3;
  });
  runLifecycle(store);
  state = store.read();
  assert.equal(state.instances[0].trafficLimitBytes, 20 * 1024 ** 3);
  assert.equal(state.instances[0].autoTrafficAddedBytes, 0);
  assert.equal(state.instances[0].trafficPurchaseSpentCents, 0);
  assert.equal(state.instances[0].trafficPurchaseError, '');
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

test('older claims initialize a missing flow cycle and reset expired purchases and spend', async () => {
  const store = await createTestStore();
  const gb = 1024 ** 3;
  const currentTime = Date.now();
  store.write(db => db.instances.push({ id: 42, status: 'active', createdAt: new Date(currentTime - 31 * 86400000).toISOString(),
    trafficLimitBytes: 15 * gb, trafficUsedBytes: 12 * gb, autoTrafficBaseLimitBytes: 10 * gb,
    autoTrafficAddedBytes: 5 * gb, trafficPurchaseSpentCents: 500 }));
  runLifecycle(store, { currentTime });
  const [instance] = store.read().instances;
  assert.equal(instance.trafficLimitBytes, 10 * gb);
  assert.equal(instance.trafficUsedBytes, 0);
  assert.equal(instance.trafficPurchaseSpentCents, 0);
  assert.equal(Date.parse(instance.trafficResetAt), currentTime + 30 * 86400000);
});

test('a stale traffic suspension for an unlimited instance never reaches the driver', async () => {
  const store = await createTestStore();
  store.write(db => db.instances.push({ id: 42, status: 'active', pve: { vmid: '342' }, trafficLimitBytes: 0, trafficUsedBytes: 1000,
    lifecycleAction: 'suspend_traffic', lifecycleActionAt: new Date().toISOString(), suspendReason: 'traffic_limit' }));
  await processLifecycleActions(store, { driverFor: () => assert.fail('unlimited instance must not be stopped') });
  assert.equal(store.read().instances[0].lifecycleAction, '');
  assert.equal(store.read().instances[0].status, 'active');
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
