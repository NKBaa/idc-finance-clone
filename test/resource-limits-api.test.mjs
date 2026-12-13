import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createApp } from '../server.mjs';
import { createTestStore } from './test-store.mjs';
import { addUser } from '../src/store.mjs';
import { runLifecycle, processLifecycleActions } from '../src/lifecycle.mjs';
import { readPveNicBandwidth } from '../src/disk-io.mjs';

// A PVE driver that keeps one VM and records the changes asked of it.
function fakePve(initial) {
  const config = { ...initial };
  const calls = [];
  return {
    calls,
    config: () => config,
    driver: {
      configure: async (_id, patch) => Object.assign(config, patch),
      config: async () => ({ ...config }),
      currentConfig: async () => ({ ...config }),
      async setResourceLimits(vmid, limits) {
        calls.push(['resource-limits', vmid, limits]);
        const patch = {};
        for (const [slot, bandwidthMbps] of Object.entries(limits.bandwidth || {})) {
          const rate = bandwidthMbps > 0 ? `rate=${Number((bandwidthMbps / 8).toFixed(6))}` : '';
          patch[slot] = [String(config[slot]).split(',').filter(part => !part.startsWith('rate=')), rate].filter(Boolean).join(',');
        }
        if (limits.cpuUnits !== undefined) patch.cpuunits = String(limits.cpuUnits);
        if (limits.cpuLimit !== undefined) patch.cpulimit = String(limits.cpuLimit);
        Object.assign(config, patch);
        return { vmid: String(vmid), changed: Object.keys(patch).length > 0 };
      },
    },
  };
}

async function call(base, path, options = {}, state = {}) {
  const { expect = 200, ...request } = options;
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...request, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  assert.equal(response.status, expect, `${options.method || 'GET'} ${path}: ${JSON.stringify(data)}`);
  const cookie = response.headers.get('set-cookie'); if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

test('an administrator reads and sets the bandwidth limit and CPU weight of a VM', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-resource-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  store.write(db => {
    const owner = addUser(db, { email: 'super@example.test', name: 'Super Admin', password: 'super-password-123', role: 'super_admin' });
    db.instances.push({ id: 900, userId: owner.id, kind: 'cloud', status: 'active', node: 'direct', pve: { nodeId: 'direct', vmid: '103' } });
    db.instances.push({ id: 901, userId: owner.id, kind: 'cloud', status: 'active', node: 'pve-a', pve: { node: 'pve-a', vmid: '104' } });
  });
  const pve = fakePve({ vmid: '101', name: 'web', template: '0', net0: 'virtio=CA:FE:00:00:00:01,bridge=vmbr0,rate=12.5', net1: 'virtio=CA:FE:00:00:00:02,bridge=vmbr1,rate=12.5', cpuunits: '100' });
  pve.driver.nodeName = 'pve-a';
  pve.driver.config = async () => ({
    boot: 'order=ide2;virtio1;net0', ide2: 'local:cloudinit,media=cdrom',
    scsi0: 'local:vm-101-data,size=1T', virtio1: 'local:vm-101-system,size=768M',
    sata0: 'local:vm-101-extra', net0: 'virtio,bridge=vmbr0', net1: 'virtio,bridge=vmbr0',
    ipconfig0: 'ip=8.8.4.4/29,gw=8.8.4.1,ip6=2602:294::100/64,gw6=2602:294::1',
    ipconfig1: 'ip=10.0.0.2/24',
    ...pve.config(),
  });
  const metricPeriods = [];
  pve.driver.metrics = async (_vmid, timeframe) => {
    metricPeriods.push(timeframe);
    return [{ time: 1700000000 }, { time: 1700000060, cpu: 0.43, mem: 2 * 1024 ** 3 }];
  };
  pve.driver.listVms = async () => [{ vmid: '101', name: 'web' }, { vmid: '103', name: 'super-admin-vm' }, { vmid: '104', name: 'legacy-super-admin-vm' }];
  const app = createApp({ store, directPve: pve.driver, secureCookie: false, bootstrapAdmin: false, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, customer = {}, superAdmin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    await call(base, '/login', { method: 'POST', body: { email: 'super@example.test', password: 'super-password-123' } }, superAdmin);
    const inventory = await call(base, '/admin/pve/inventory', {}, admin);
    assert.equal(inventory.data.data.vms.find(vm => vm.vmid === '101').resourceLimitsAvailable, true, 'direct PVE VMs expose resource limits');
    const vmDetail = await call(base, '/admin/pve/vms/direct/101', {}, admin);
    assert.equal(vmDetail.data.data.resourceLimitsAvailable, true);
    assert.deepEqual(vmDetail.data.data.disks.map(({ slot, system, sizeGB }) => [slot, system, sizeGB]), [
      ['scsi0', false, 1024], ['virtio1', true, 0.75], ['sata0', false, null],
    ]);
    assert.deepEqual(vmDetail.data.data.networkInterfaces.map(nic => [nic.slot, nic.purpose, nic.ip, nic.ipv6]), [
      ['net0', 'public', '8.8.4.4', '2602:294::100'], ['net1', 'private', '10.0.0.2', ''],
    ]);
    assert.deepEqual(metricPeriods, [], 'non-monitor requests skip RRD');
    const history = await call(base, '/admin/pve/vms/direct/101?timeframe=day', {}, admin);
    assert.deepEqual(metricPeriods, ['day']);
    assert.deepEqual(history.data.data.metrics.map(point => [point.time, point.cpu, point.memUsedGB]), [[1700000060000, 43, 2]]);
    const superInventory = await call(base, '/admin/pve/inventory', {}, superAdmin);
    const path = '/admin/pve/vms/direct/101/resource-limits';
    // Only an administrator may read or change the limits.
    await call(base, path, { expect: 403 }, customer);
    await call(base, path, { method: 'PATCH', body: { bandwidthMbps: 1, cpuUnits: 1 }, expect: 403 }, customer);
    for (const vmid of ['103', '104']) {
      const restricted = `/admin/pve/vms/direct/${vmid}/resource-limits`;
      assert.equal(inventory.data.data.vms.find(vm => vm.vmid === vmid).resourceLimitsAvailable, false);
      assert.equal(superInventory.data.data.vms.find(vm => vm.vmid === vmid).resourceLimitsAvailable, true);
      await call(base, restricted, { expect: 403 }, admin);
      await call(base, restricted, { method: 'PATCH', body: { bandwidthMbps: 1 }, expect: 403 }, admin);
      await call(base, restricted, {}, superAdmin);
    }
    // 12.5 MB/s is read back as 100 Mbps.
    const before = await call(base, path, {}, admin);
    assert.deepEqual(before.data.data, { nics: [{ slot: 'net0', bandwidthMbps: 100 }], cpuUnits: 100, cpuLimit: 0, sources: { planBandwidth: 'unset', nics: { net0: 'override' }, cpuUnits: 'override', cpuLimit: 'default' } });
    // Set both values.
    const set = await call(base, path, { method: 'PATCH', body: { nics: [{ slot: 'net0', bandwidthMbps: 200 }], cpuUnits: 500, cpuLimit: 2.5 } }, admin);
    assert.deepEqual(set.data.data, { nics: [{ slot: 'net0', bandwidthMbps: 200 }], cpuUnits: 500, cpuLimit: 2.5, sources: { planBandwidth: 'unset', nics: { net0: 'override' }, cpuUnits: 'override', cpuLimit: 'override' } });
    assert.deepEqual(pve.calls, [['resource-limits', '101', { bandwidth: { net0: 200 }, cpuUnits: 500, cpuLimit: 2.5 }]]);
    assert.deepEqual((await call(base, path, {}, admin)).data.data, set.data.data);
    // 0 removes the bandwidth limit.
    await call(base, path, { method: 'PATCH', body: { nics: [{ slot: 'net0', bandwidthMbps: 0 }], cpuUnits: 100, cpuLimit: 0 } }, admin);
    assert.deepEqual((await call(base, path, {}, admin)).data.data.nics, [{ slot: 'net0', bandwidthMbps: 0 }]);
    // Out-of-range values are refused before reaching the node.
    const count = pve.calls.length;
    for (const body of [{ nics: [{ slot: 'net0', bandwidthMbps: -1 }] }, { nics: [{ slot: 'net0', bandwidthMbps: 1000001 }] }, { nics: [{ slot: 'net9', bandwidthMbps: 100 }] }, { nics: [{ slot: 'net1', bandwidthMbps: 100 }] }, { nics: [] }, { cpuUnits: 0 }, { bandwidthMbps: 100, cpuUnits: 10001 }, { bandwidthMbps: 100, cpuUnits: 100, cpuLimit: -1 }, { bandwidthMbps: 100, cpuUnits: 100, cpuLimit: 129 }, { bandwidthMbps: 100, cpuUnits: 100, cpuLimit: 1.234 }]) {
      await call(base, path, { method: 'PATCH', body, expect: 400 }, admin);
    }
    assert.equal(pve.calls.length, count, 'no change reached the node');
    // The change is written to the operation log.
    const entries = store.read().logs.map(row => row.description).filter(text => String(text).includes('#101'));
    assert.ok(entries.some(text => text.includes('net0 200 Mbps') && text.includes('CPU 权重 500') && text.includes('CPU 性能上限 2.5 核')), 'the change is recorded: ' + JSON.stringify(entries));
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('changing one interface leaves a different limit on the other interface untouched', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-resource-nics-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  // Two interfaces with different limits: 100 Mbps on net0 and 500 Mbps on net1.
  const pve = fakePve({ vmid: '102', name: 'dual', template: '0', net0: 'virtio=CA:FE:00:00:00:01,bridge=vmbr0,rate=12.5', net1: 'virtio=CA:FE:00:00:00:02,bridge=vmbr1,rate=62.5', ipconfig0: 'ip=203.0.113.10/24,gw=203.0.113.1', ipconfig1: 'ip=198.51.100.10/24,gw=198.51.100.1', cpuunits: '100' });
  const app = createApp({ store, directPve: pve.driver, secureCookie: false, bootstrapAdmin: false, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
  const admin = {};
  await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
  const path = '/admin/pve/vms/direct/102/resource-limits';
  // Each interface is reported with its own limit.
  const before = (await call(base, path, {}, admin)).data.data;
  assert.deepEqual(before.nics, [{ slot: 'net0', bandwidthMbps: 100 }, { slot: 'net1', bandwidthMbps: 500 }]);
  // Lower net0 only. net1 must keep 500 Mbps; with a single value for the whole VM it would have been lowered too.
  const changed = await call(base, path, { method: 'PATCH', body: { nics: [{ slot: 'net0', bandwidthMbps: 50 }] } }, admin);
  assert.equal(changed.response.status, 200, JSON.stringify(changed.data));
  assert.deepEqual(changed.data.data.nics, [{ slot: 'net0', bandwidthMbps: 50 }, { slot: 'net1', bandwidthMbps: 500 }]);
  assert.ok(pve.config().net1.endsWith('rate=62.5'), 'net1 keeps its limit: ' + pve.config().net1);
  assert.ok(pve.config().net0.endsWith('rate=6.25'), 'net0 gets the new limit: ' + pve.config().net0);
  // Saving the values the dialog shows, unchanged, changes nothing on the node.
  pve.calls.length = 0;
  await call(base, path, { method: 'PATCH', body: { nics: [{ slot: 'net0', bandwidthMbps: 50 }, { slot: 'net1', bandwidthMbps: 500 }] } }, admin);
  assert.deepEqual(pve.calls, [['resource-limits', '102', { bandwidth: { net0: 50, net1: 500 } }]]);
  assert.ok(pve.config().net0.endsWith('rate=6.25') && pve.config().net1.endsWith('rate=62.5'));
  const instance = store.write(db => {
    const owner = addUser(db, { email: 'owner@limits.test', name: 'Owner', password: 'customer-password-123' });
    const row = { id: 902, userId: owner.id, productId: 90, kind: 'cloud', status: 'active',
      product: { name: '100 Mbps', bandwidth: 100 }, node: 'direct', pve: { nodeId: 'direct', vmid: '102' } };
    db.products.push({ id: 90, bandwidth: 100 });
    db.instances.push(row);
    return row;
  });
  assert.equal((await call(base, path, {}, admin)).data.data.sources.planBandwidth, 'product');
  const downgraded = (await call(base, path, { method: 'PATCH', body: { planBandwidthMbps: 81 } }, admin)).data.data;
  assert.deepEqual(downgraded.nics.map(nic => nic.bandwidthMbps), [40.5, 40.5]);
  assert.equal(downgraded.sources.planBandwidth, 'override');
  assert.equal(store.read().instances.find(row => row.id === instance.id).spec.bandwidth, 81);
  const wrongTotal = await call(base, path, { method: 'PATCH', body: { nics: [{ slot: 'net0', bandwidthMbps: 41 }] }, expect: 400 }, admin);
  assert.equal(wrongTotal.data.error.code, 'NIC_BANDWIDTH_EXCEEDS_PLAN');
  const zero = await call(base, path, { method: 'PATCH', body: { nics: [{ slot: 'net0', bandwidthMbps: 0 }] }, expect: 400 }, admin);
  assert.equal(zero.data.error.code, 'NIC_BANDWIDTH_UNLIMITED');
  const override = await call(base, path, { method: 'PATCH', body: { nics: [{ slot: 'net0', bandwidthMbps: 0 }], exceedPlan: true } }, admin);
  assert.deepEqual(override.data.data.nics.map(nic => nic.bandwidthMbps), [0, 40.5]);
  assert.equal(override.data.data.planBandwidthMbps, 81);
  } finally {
  server.close();
  await rm(root, { recursive: true, force: true });
  }
});

for (const override of [false, true]) {
  test(`admin edits during throttling preserve normal rates (override=${override})`, async t => {
    const store = await createTestStore();
    store.write(db => {
      addUser(db, { email: 'admin@traffic.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
      const owner = addUser(db, { email: 'owner@traffic.test', name: 'Owner', password: 'owner-password-123' });
      db.instances.push({ id: 1, userId: owner.id, status: 'active', kind: 'cloud', node: 'direct', pve: { nodeId: 'direct', vmid: '102' },
        product: { bandwidth: 100 }, trafficLimitBytes: 100, trafficUsedBytes: 100 });
    });
    const pve = fakePve({ net0: 'virtio,rate=10', ipconfig0: 'ip=192.0.2.2/24,gw=192.0.2.1',
      net1: 'virtio,rate=2.5', ipconfig1: 'ip6=2001:db8::2/64,gw6=2001:db8::1' });
    const app = createApp({ store, directPve: pve.driver, secureCookie: false, bootstrapAdmin: false, pve: {},
      epay: { options: { enabled: false } }, email: { enabled: false, configured: false } });
    const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@traffic.test', password: 'admin-password-123' } }, admin);
    const path = '/admin/pve/vms/direct/102/resource-limits';
    if (override) await call(base, path, { method: 'PATCH', body: { nics: [{ slot: 'net0', bandwidthMbps: 0 }], exceedPlan: true } }, admin);
    const expected = override ? [0, 20] : [80, 20];
    runLifecycle(store);
    await processLifecycleActions(store, { driverFor: () => pve.driver });
    assert.deepEqual((await call(base, path, {}, admin)).data.data.nics.map(nic => nic.bandwidthMbps), expected);
    const edited = (await call(base, path, { method: 'PATCH', body: { nics: [{ slot: 'net1', bandwidthMbps: override ? 200 : 2 }], exceedPlan: override } }, admin)).data.data;
    expected[1] = override ? 200 : 2;
    assert.deepEqual(edited.nics.map(nic => nic.bandwidthMbps), expected);
    assert.ok(readPveNicBandwidth(pve.config().net0) + readPveNicBandwidth(pve.config().net1) <= 5);
    store.write(db => { db.instances[0].trafficUsedBytes = 0; });
    runLifecycle(store);
    await processLifecycleActions(store, { driverFor: () => pve.driver });
    assert.deepEqual([readPveNicBandwidth(pve.config().net0), readPveNicBandwidth(pve.config().net1)], expected);
    assert.equal(store.read().instances[0].trafficBandwidthRestore, undefined);
    store.write(db => { db.instances[0].trafficUsedBytes = 100; });
    runLifecycle(store);
    await processLifecycleActions(store, { driverFor: () => pve.driver });
    const changedPlan = (await call(base, path, { method: 'PATCH', body: { planBandwidthMbps: 50 } }, admin)).data.data;
    assert.deepEqual(changedPlan.nics.map(nic => nic.bandwidthMbps), [25, 25]);
    assert.ok(readPveNicBandwidth(pve.config().net0) + readPveNicBandwidth(pve.config().net1) <= 5);
    store.write(db => { db.instances[0].trafficUsedBytes = 0; });
    runLifecycle(store);
    await processLifecycleActions(store, { driverFor: () => pve.driver });
    assert.deepEqual([readPveNicBandwidth(pve.config().net0), readPveNicBandwidth(pve.config().net1)], [25, 25]);
  });
}
