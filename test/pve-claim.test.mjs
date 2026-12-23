import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { runLifecycle, processLifecycleActions } from '../src/lifecycle.mjs';
import { runAutoRenew } from '../src/auto-renew.mjs';
import { addUser } from '../src/store.mjs';
import { SecretVault } from '../src/vault.mjs';
import { createTestStore } from './test-store.mjs';

async function call(base, path, options = {}, state = {}) {
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

test('claim without a product preserves customer access and enforces deletion protection', async t => {
  const store = await createTestStore();
  const owner = store.write(db => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    return addUser(db, { email: 'owner@example.test', name: 'Owner', password: 'owner-password-123' });
  });
  const destroyed = [];
  const vault = new SecretVault('pve-claim-test-vault-key-32bytes-long');
  const config = { name: 'claimed-vm', cores: 4, memory: 4096, scsi0: 'local:vm-103-disk-0,size=32G' };
  const directPve = {
    nodeName: 'pve',
    listVms: async () => [{ node: 'pve', vmid: '103', name: 'claimed-vm', status: 'stopped' }],
    status: async () => ({ status: 'stopped' }),
    config: async () => ({ ...config }),
    configure: async (_vmid, patch) => Object.assign(config, patch),
    destroy: async (vmid, options) => {
      assert.deepEqual(options, { removeProtection: true });
      destroyed.push(vmid);
    },
  };
  const app = createApp({ store, directPve, vault, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app);
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = {}, customer = {};
  await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
  await call(base, '/login', { method: 'POST', body: { email: owner.email, password: 'owner-password-123' } }, customer);

  const currentPassword = ' Existing-VM-Password ';
  const claimed = await call(base, '/admin/pve/claim', { method: 'POST', body: { vmid: '103', nodeId: 'direct', userId: owner.id, currentPassword, deletionLocked: true } }, admin);
  assert.equal(claimed.response.status, 200, JSON.stringify(claimed.data));
  const { instance, order } = claimed.data.data;
  assert.equal(order, null);
  assert.equal(instance.orderId, null);
  assert.equal(instance.productId, 0);
  assert.equal(instance.expiresAt, '');
  assert.equal(instance.product.cpu, 4);
  assert.equal('initialPasswordEnc' in instance, false);
  assert.equal('cipassword' in config, false);
  assert.equal(vault.decrypt(store.read().instances.find(row => row.id === instance.id).initialPasswordEnc), currentPassword);
  const credentials = await call(base, `/instances/${instance.id}/credentials`, {}, customer);
  assert.equal(credentials.data.data.password, currentPassword);
  assert.equal(store.read().orders.length, 0);

  const path = `/instances/${instance.id}`;
  const detail = (await call(base, path, {}, customer)).data.data;
  assert.equal(detail.hasInitialPassword, true);
  assert.equal('initialPasswordEnc' in detail, false);
  assert.equal(detail.capabilities.config, false);
  assert.equal(detail.capabilities.nodeControls, true);
  assert.equal(detail.capabilities.renew, false);
  assert.equal((await call(base, `${path}/backups`, {}, customer)).response.status, 200);
  for (const [method, suffix, body] of [['PATCH', '', { name: 'New name', deletionLocked: false }], ['POST', '/ipv6', {}]]) {
    const response = await call(base, path + suffix, { method, body }, customer);
    assert.equal(response.response.status, 403);
    assert.equal(response.data.error.code, 'INSTANCE_CONFIG_ADMIN_ONLY');
  }
  const natRules = await call(base, path + '/nat-rules', { method: 'POST', body: {} }, customer);
  assert.equal(natRules.response.status, 503);
  assert.equal(natRules.data.error.code, 'COMPUTE_NODE_NOT_FOUND');
  const adminPath = `/admin${path}`;
  assert.equal((await call(base, adminPath, { method: 'PATCH', body: { deletionLocked: false } }, customer)).response.status, 403);
  assert.equal((await call(base, adminPath, { method: 'PATCH', body: { name: 'Admin rename' } }, admin)).response.status, 200);

  const deletePath = '/admin/pve/vms/direct/103';
  const single = await call(base, deletePath, { method: 'DELETE' }, admin);
  assert.equal(single.response.status, 409);
  assert.equal(single.data.error.code, 'VM_DELETION_LOCKED');
  const forcedLocked = await call(base, `${deletePath}?forcePendingChanges=1`, { method: 'DELETE' }, admin);
  assert.equal(forcedLocked.response.status, 409);
  assert.equal(forcedLocked.data.error.code, 'VM_DELETION_LOCKED');
  const batch = await call(base, '/admin/pve/vms/batch-delete', { method: 'POST', body: { targets: [{ nodeId: 'direct', vmid: '103' }] } }, admin);
  assert.equal(batch.data.data.count, 0);
  assert.equal(batch.data.data.results[0].code, 'VM_DELETION_LOCKED');
  assert.deepEqual(destroyed, []);

  const cleared = await call(base, adminPath, { method: 'PATCH', body: { deletionLocked: false } }, admin);
  assert.equal(cleared.data.data.deletionLocked, false);
  store.write(db => { db.instances.find(row => row.id === instance.id).pendingNetworkChange = { operation: 'assign_ipv6' }; });
  const blocked = await call(base, deletePath, { method: 'DELETE' }, admin);
  assert.equal(blocked.response.status, 409);
  assert.equal(blocked.data.error.code, 'INSTANCE_BUSY');
  const deleted = await call(base, `${deletePath}?forcePendingChanges=1`, { method: 'DELETE' }, admin);
  assert.equal(deleted.response.status, 200, JSON.stringify(deleted.data));
  const deletedInstance = store.read().instances.find(row => row.id === instance.id);
  assert.equal(deletedInstance.status, 'deleted');
  assert.equal(deletedInstance.pendingNetworkChange, undefined);
  assert.deepEqual(destroyed, ['103']);
  const batchDeleted = await call(base, '/admin/pve/vms/batch-delete', { method: 'POST', body: { targets: [{ nodeId: 'direct', vmid: '104' }] } }, admin);
  assert.equal(batchDeleted.data.data.count, 1, JSON.stringify(batchDeleted.data));
  assert.deepEqual(destroyed, ['103', '104']);
});

test('admin can scan and claim an existing PVE VM once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-pve-claim-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  const directPve = { nodeName: 'pve', listVms: async () => [{ node: 'pve', vmid: '103', name: 'prod-server-u22', status: 'running', cpus: 4, maxmem: 4 * 1024 ** 3, maxdisk: 32 * 1024 ** 3 }] };
  const app = createApp({ store, directPve, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const users = await call(base, '/admin/users', {}, admin);
    const customer = users.data.data.find(user => user.email === 'user@example.test');
    const product = await call(base, '/admin/products', { method: 'POST', body: { name: 'Claimed VM', kind: 'cloud', region: 'PVE', family: 'Claim', monthlyPrice: 1000, stock: 0, cpu: 4, memory: 4, disk: 32, bandwidth: 100, traffic: 1000, images: ['Ubuntu'], maxNatRules: 0, maxSnapshots: 0, maxBackups: 0, active: true } }, admin);
    const inventory = await call(base, '/admin/pve/inventory', {}, admin);
    assert.equal(inventory.data.data.vms.length, 1);
    assert.equal(inventory.data.data.vms[0].instanceId, null);
    const claimed = await call(base, '/admin/pve/claim', { method: 'POST', body: { nodeId: 'direct', vmid: '103', userId: customer.id, productId: product.data.data.id, months: 1 } }, admin);
    assert.equal(claimed.response.status, 200);
    assert.equal(claimed.data.data.instance.pve.vmid, '103');
    assert.equal(claimed.data.data.instance.product.bandwidth, 100);
    assert.equal(claimed.data.data.order.type, '人工订单');
    const again = await call(base, '/admin/pve/claim', { method: 'POST', body: { nodeId: 'direct', vmid: '103', userId: customer.id, productId: product.data.data.id } }, admin);
    assert.equal(again.response.status, 409);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('admins can edit claim settings while preserving hardware, paid periods and masked credentials', async t => {
  const store = await createTestStore();
  const owner = store.write(db => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    return addUser(db, { email: 'owner@example.test', name: 'Owner', password: 'owner-password-123' });
  });
  const config = { cores: 4, memory: 4096, scsi0: 'local:vm-103-disk-0,size=32G' };
  const directPve = {
    nodeName: 'pve',
    listVms: async () => [{ node: 'pve', vmid: '103', name: 'claimed-vm', status: 'stopped' }],
    config: async () => ({ ...config }),
    configure: async (_vmid, patch) => Object.assign(config, patch),
  };
  const vault = new SecretVault('pve-claim-edit-vault-key-32bytes-long');
  const app = createApp({ store, directPve, vault, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false } });
  const server = createServer(app);
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = {}, customer = {};
  await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
  await call(base, '/login', { method: 'POST', body: { email: owner.email, password: 'owner-password-123' } }, customer);
  const productFields = { kind: 'cloud', region: 'PVE', family: 'Claim', monthlyPrice: 1000, stock: 2, cpu: 8,
    memory: 8, disk: 64, bandwidth: 100, traffic: 1000, images: ['Ubuntu'], maxNatRules: 0, maxSnapshots: 0, maxBackups: 0, active: true };
  const makeProduct = async (name, region = 'PVE') => {
    const result = await call(base, '/admin/products', { method: 'POST', body: { ...productFields, name, region } }, admin);
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    return result.data.data.id;
  };
  const productId = await makeProduct('Claim product');
  const replacement = await makeProduct('New claim product', 'HK');
  const claimed = await call(base, '/admin/pve/claim', { method: 'POST',
    body: { nodeId: 'direct', vmid: '103', userId: owner.id, productId, dataDiskUnitPrice: 300, currentPassword: 'original secret' } }, admin);
  assert.equal(claimed.response.status, 200, JSON.stringify(claimed.data));
  const { instance, order } = claimed.data.data;
  const path = `/admin/instances/${instance.id}`;
  const scoped = `/admin/users/${owner.id}/instances/${instance.id}`;
  const stored = () => store.read().instances.find(row => row.id === instance.id);
  const originalOrder = stored().orderId;
  const originalCipher = stored().initialPasswordEnc;
  const gib = 1024 ** 3;
  store.write(db => {
    const row = db.instances.find(item => item.id === instance.id);
    Object.assign(row, { autoTrafficAddedBytes: 100 * gib, autoTrafficBaseLimitBytes: 1000 * gib, trafficLimitBytes: 1100 * gib });
  });
  const patch = (body, session = admin, target = path) => call(base, target, { method: 'PATCH', body }, session);
  assert.equal((await patch({ claim: { image: 'Denied' } }, customer)).response.status, 403);
  for (const addr of [path, scoped, '/admin/instances']) {
    const result = await call(base, addr, {}, admin);
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    const record = Array.isArray(result.data.data) ? result.data.data.find(row => row.id === instance.id) : result.data.data;
    assert.equal(record.canEditClaim, true);
    assert.equal(record.hasInitialPassword, true);
    assert.equal('initialPasswordEnc' in record, false);
  }
  const updated = await patch({ name: 'New label', maxSnapshots: 5, deletionLocked: true, claim: {
    productId: replacement, expiryMode: 'unlimited', monthlyPrice: 1500, traffic: 250, image: 'Debian 13',
    currentPassword: '••••••••••••••••',
  } }, admin, scoped);
  assert.equal(updated.response.status, 200, JSON.stringify(updated.data));
  assert.equal('initialPasswordEnc' in updated.data.data, false);
  assert.equal(stored().productId, replacement);
  assert.equal(stored().region, 'HK');
  assert.equal(stored().product.region, 'HK');
  assert.equal(stored().orderId, originalOrder);
  assert.deepEqual(store.read().orders, [order]);
  assert.deepEqual(store.read().products.filter(row => [productId, replacement].includes(row.id)).map(row => row.stock), [2, 2]);
  assert.equal(stored().product.cpu, 4);
  assert.equal(stored().product.memory, 4);
  assert.equal(stored().product.disk, 32);
  assert.equal(stored().product.addonPrices.dataDisk, 300);
  assert.equal(stored().expiresAt, '');
  assert.equal(stored().monthlyPrice, 1500);
  assert.equal(stored().trafficLimitBytes, 350 * gib);
  assert.equal(stored().autoTrafficBaseLimitBytes, 250 * gib);
  assert.equal(stored().maxSnapshots, 5);
  assert.equal(stored().deletionLocked, true);
  assert.equal(stored().initialPasswordEnc, originalCipher);
  assert.equal((await patch({ claim: { currentPassword: '' } })).response.status, 200);
  assert.equal(stored().initialPasswordEnc, originalCipher);
  const expiresAt = new Date(Date.now() + 90 * 86400000).toISOString();
  assert.equal((await patch({ claim: { expiryMode: 'fixed', expiresAt, currentPassword: ' new secret ' } })).response.status, 200);
  assert.equal(stored().expiresAt, expiresAt);
  assert.equal(vault.decrypt(stored().initialPasswordEnc), ' new secret ');
  for (const claim of [{ traffic: 100000000 }, { monthlyPrice: -1 }, { currentPassword: 42 }, { cpu: 8 },
    { expiryMode: 'fixed', expiresAt: 'invalid date' }]) {
    const before = structuredClone(stored());
    assert.equal((await patch({ claim })).response.status, 400, JSON.stringify(claim));
    assert.deepEqual(stored(), before);
  }
  const detached = await patch({ maxNatRules: 0, maxBackups: 0, claim: { productId: 0, monthlyPrice: 0 } });
  assert.equal(detached.response.status, 200, JSON.stringify(detached.data));
  assert.equal(detached.data.data.region, '');
  assert.equal(stored().region, '');
  assert.equal(stored().product.region, '');
  assert.equal(stored().product.cpu, 4);
  assert.equal(stored().orderId, originalOrder);
  const reattached = await patch({ claim: { productId: replacement, monthlyPrice: 1500 } }, admin, scoped);
  assert.equal(reattached.response.status, 200, JSON.stringify(reattached.data));
  assert.equal(reattached.data.data.region, 'HK');
  store.write(db => db.orders.push({ id: 999, type: '续费订单', status: 'fulfilled', total: 1500, instanceIds: [instance.id], servicePeriod: { endAt: expiresAt } }));
  assert.equal((await patch({ claim: { expiryMode: 'unlimited' } })).response.status, 409);
  store.write(db => { db.instances.find(row => row.id === instance.id).pendingNetworkChange = { operation: 'test' }; });
  assert.equal((await patch({ claim: { image: 'Blocked' } })).response.status, 409);
  assert.equal(stored().image, 'Debian 13');
  store.write(db => {
    const row = db.instances.find(item => item.id === instance.id);
    delete row.pendingNetworkChange;
    row.status = 'expired';
    row.statusBeforeExpiry = 'stopped';
    row.lifecycleAction = 'stop';
    row.lifecycleAttempts = 0;
  });
  const extendedExpiry = new Date(Date.parse(expiresAt) + 30 * 86400000).toISOString();
  assert.equal((await patch({ claim: { expiryMode: 'fixed', expiresAt: extendedExpiry } })).response.status, 200);
  assert.equal(stored().status, 'stopped');
  assert.equal(stored().lifecycleAction, '');
  assert.equal(stored().expiresAt, extendedExpiry);
});

test('admins can extend finite claims without billing, while unlimited claims keep their product and do not expire', async t => {
  const store = await createTestStore();
  const owner = store.write(db => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    const owner = addUser(db, { email: 'owner@example.test', name: 'Owner', password: 'owner-password-123' });
    owner.balance = 1000;
    return owner;
  });
  const vmids = ['101', '102', '103', '104'];
  const vmConfigs = new Map(vmids.map(vmid => [vmid, { name: 'vm-' + vmid,
    net0: 'virtio,bridge=vmbr0,rate=6.25', net1: 'virtio,bridge=vmbr0,rate=6.25',
    ipconfig0: 'ip=203.0.113.5/24,gw=203.0.113.1,ip6=2001:db8::5/64,gw6=2001:db8::1', ipconfig1: 'ip=192.168.1.5/24' }]));
  vmConfigs.get('102').scsi0 = 'local:vm-102-disk-0,size=32G';
  vmConfigs.set('103', { net0: 'virtio,bridge=vmbr0', ipconfig0: 'ip6=240e::8/64,gw6=240e::1' });
  vmConfigs.set('104', { name: 'private-v4-public-v6', net0: 'virtio,bridge=vmbr0', net1: 'virtio,bridge=vmbr1',
    ipconfig0: 'ip=192.168.9.8/24', ipconfig1: 'ip6=240e::9/64,gw6=240e::1' });
  let diskWrites = 0;
  const directPve = {
    nodeName: 'pve',
    listVms: async () => vmids.map(vmid => ({ vmid, node: 'pve', name: 'vm-' + vmid, status: 'running' })),
    config: async vmid => ({ ...vmConfigs.get(vmid) }),
    configure: async (vmid, values) => Object.assign(vmConfigs.get(vmid), values),
    async setResourceLimits(vmid, { bandwidth, cpuUnits }) {
      const config = vmConfigs.get(vmid);
      const { pveNicBandwidthPatch } = await import('../src/compute/pve-driver.mjs');
      Object.assign(config, pveNicBandwidthPatch(config, bandwidth));
      config.cpuunits = cpuUnits;
    },
    resizeOrAttachDataDisk: async (vmid, args) => {
      diskWrites++;
      assert.equal(vmid, '102');
      assert.equal(args.targetSizeGB, 100);
      vmConfigs.get(vmid).scsi1 = 'local:vm-102-disk-1,size=100G';
      return { sizeGB: 100, disk: 'scsi1', action: 'attached' };
    },
  };
  const app = createApp({ store, directPve, secureCookie: false, email: { enabled: false, configured: false } });
  const server = createServer(app);
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = {}, customer = {};
  const post = (path, body, actor = admin) => call(base, path, { method: 'POST', body }, actor);
  await post('/login', { email: 'admin@example.test', password: 'admin-password-123' });
  await post('/login', { email: owner.email, password: 'owner-password-123' }, customer);
  const product = await post('/admin/products', { name: 'Claimed VM', kind: 'cloud', region: 'PVE', family: 'Claim', monthlyPrice: 1000, stock: 0, cpu: 4, memory: 4, disk: 32, bandwidth: 100, traffic: 0, images: ['Ubuntu'], maxNatRules: 0, maxSnapshots: 0, maxBackups: 0, active: true });
  assert.equal(product.response.status, 200, JSON.stringify(product.data));
  const claim = { nodeId: 'direct', userId: owner.id };
  const fixed = await post('/admin/pve/claim', { ...claim, vmid: '101', expiryMode: 'fixed', months: 2 });
  assert.equal(fixed.response.status, 200, JSON.stringify(fixed.data));
  assert.equal(fixed.data.data.order, null);
  const finite = fixed.data.data.instance;
  const day = 86400000;
  assert.equal(Date.parse(finite.expiresAt) - Date.parse(finite.pve.checkedAt), 60 * day);
  const id = finite.id;
  const patch = (path, body, actor = admin) => call(base, path, { method: 'PATCH', body }, actor);
  const adminPath = `/admin/users/${owner.id}/instances/${id}`;
  assert.equal((await patch(adminPath, { extendDays: 1 }, customer)).response.status, 403);
  for (const extendDays of [0, -1, 1.5, '2', 36501]) {
    assert.equal((await patch(adminPath, { extendDays })).response.status, 400);
  }
  const beforeExtension = store.read();
  const extended = await patch(adminPath, { extendDays: 7 });
  assert.equal(extended.response.status, 200, JSON.stringify(extended.data));
  assert.equal(Date.parse(extended.data.data.expiresAt), Date.parse(finite.expiresAt) + 7 * day);
  assert.deepEqual(store.read().orders, beforeExtension.orders);
  assert.deepEqual(store.read().transactions, beforeExtension.transactions);
  assert.equal(store.read().users.find(row => row.id === owner.id).balance, owner.balance);
  assert.equal(store.read().logs.filter(row => row.instanceId === id && row.description.includes('手动延长 7 天')).length, 2);

  store.write(db => {
    const row = db.instances.find(item => item.id === id);
    row.expiresAt = new Date(Date.now() - day).toISOString();
    row.status = 'stopped';
  });
  runLifecycle(store);
  assert.equal(store.read().instances.find(row => row.id === id).lifecycleAction, 'stop');
  const before = Date.now();
  const recovered = await patch(`/admin/instances/${id}`, { extendDays: 3 });
  assert.equal(recovered.response.status, 200, JSON.stringify(recovered.data));
  assert.ok(Date.parse(recovered.data.data.expiresAt) >= before + 3 * day);
  assert.equal(recovered.data.data.status, 'stopped');
  assert.equal(recovered.data.data.graceUntil, '');
  assert.equal(recovered.data.data.lifecycleAction, '');
  assert.deepEqual(await processLifecycleActions(store, directPve), []);
  for (const lifecycleAction of ['destroy', 'refund_destroy']) {
    store.write(db => { db.instances.find(row => row.id === id).lifecycleAction = lifecycleAction; });
    assert.equal((await patch(adminPath, { extendDays: 1 })).response.status, 409);
  }
  store.write(db => { db.instances.find(row => row.id === id).lifecycleAction = ''; });

  const unlimited = await post('/admin/pve/claim', { ...claim, vmid: '102', expiryMode: 'unlimited', dataDiskUnitPrice: 250 });
  assert.equal(unlimited.response.status, 200, JSON.stringify(unlimited.data));
  const { instance, order } = unlimited.data.data;
  assert.equal(instance.expiresAt, '');
  assert.equal(instance.productId, 0);
  assert.equal(order, null);
  const path = `/instances/${instance.id}`;
  const detail = await call(base, path, {}, customer);
  assert.equal(detail.data.data.capabilities.renew, false);
  assert.equal(detail.data.data.capabilities.upgrade, false);
  assert.equal(detail.data.data.capabilities.dataDisk, true);
  assert.equal(detail.data.data.capabilities.nicBandwidth, false);
  assert.deepEqual(detail.data.data.networkNics.map(nic => nic.purpose), ['public', 'private']);
  assert.equal((await patch(path + '/network-bandwidth', { allocation: { net0: 60, net1: 35 } }, customer)).response.status, 409);
  const limitPath = '/admin/pve/vms/direct/102/resource-limits';
  const limits = await patch(limitPath, { planBandwidthMbps: 80, cpuUnits: 250 });
  assert.equal(limits.response.status, 200, JSON.stringify(limits.data));
  assert.deepEqual(limits.data.data.nics, [{ slot: 'net0', bandwidthMbps: 80 }]);
  assert.doesNotMatch(vmConfigs.get('102').net1, /rate=/);
  const ledger = (await call(base, '/admin/instances', {}, admin)).data.data.find(row => row.id === instance.id);
  const inventory = (await call(base, '/admin/pve/inventory', {}, admin)).data.data.vms.find(row => row.vmid === '102');
  assert.equal(ledger.resourceLimitsTarget, 'direct');
  assert.equal(inventory.instanceId, ledger.id);
  assert.equal(inventory.planBandwidthMbps, ledger.product.bandwidth);
  assert.equal(inventory.planBandwidthMbps, 80);
  assert.equal((await call(base, path + '/network-bandwidth', {}, customer)).response.status, 409);
  const buyDisk = { sizeGB: 100, requestId: 'unlimited-data-disk' };
  const purchased = await post(path + '/data-disk', buyDisk, customer);
  assert.equal(purchased.response.status, 200, JSON.stringify(purchased.data));
  assert.equal(purchased.data.data.chargedCents, 250);
  assert.equal(purchased.data.data.monthlyDelta, 0);
  assert.equal((await post(path + '/data-disk', buyDisk, customer)).response.status, 200);
  assert.equal(diskWrites, 1);
  assert.equal((await call(base, path, {}, customer)).data.data.options.dataDisk, 100);
  assert.equal(store.read().users.find(row => row.id === owner.id).balance, 750);
  assert.equal((await patch(path, { autoRenew: true }, customer)).response.status, 403);
  const extendUnlimited = await patch(`/admin${path}`, { extendDays: 1 });
  assert.equal(extendUnlimited.response.status, 409, JSON.stringify(extendUnlimited.data));
  assert.equal((await post(path + '/renew', { months: 1, requestId: 'unlimited-renew-test' }, customer)).response.status, 409);
  assert.equal((await post(path + '/upgrade/quote', { cpu: 2 }, customer)).response.status, 403);
  const future = Date.now() + 365 * day;
  runLifecycle(store, { currentTime: future });
  assert.equal(store.read().instances.find(row => row.id === instance.id).status, 'active');
  assert.equal(runAutoRenew(store, { currentTime: future }).renewed, 0);
  assert.equal(store.read().instances.find(row => row.id === instance.id).expiresAt, '');
  const ipv6Only = await post('/admin/pve/claim', { ...claim, vmid: '103', expiryMode: 'unlimited' });
  assert.equal(ipv6Only.response.status, 200, JSON.stringify(ipv6Only.data));
  assert.equal(ipv6Only.data.data.instance.networkMode, 'dedicated');
  assert.equal(ipv6Only.data.data.instance.ipv4, '');
  assert.equal(ipv6Only.data.data.instance.sshEndpoint, '[240e::8]:22');
  const rejectedPrivateIpv4 = await post('/admin/pve/claim', { ...claim, vmid: '104', expiryMode: 'unlimited', ip: '192.168.9.8' });
  assert.equal(rejectedPrivateIpv4.response.status, 400);
  const privateV4PublicV6 = await post('/admin/pve/claim', { ...claim, vmid: '104', expiryMode: 'unlimited' });
  assert.equal(privateV4PublicV6.response.status, 200, JSON.stringify(privateV4PublicV6.data));
  assert.equal(privateV4PublicV6.data.data.instance.networkMode, 'dedicated');
  assert.equal(privateV4PublicV6.data.data.instance.ipv4, '');
  assert.equal(privateV4PublicV6.data.data.instance.ip, '240e::9');
  assert.equal(privateV4PublicV6.data.data.instance.sshEndpoint, '[240e::9]:22');
});

test('claim detects single-stack, dual-stack, NAT with IPv6 and isolated NICs on a shared bridge', async () => {
  const { detectedPveNetworkMode, extractPveVmSpecs } = await import('../src/compute/pve-driver.mjs');
  const { isPublicIpv4 } = await import('../src/ipam.mjs');
  const cases = [
    ['ip=203.0.113.8/24,gw=203.0.113.1', null, 'dedicated', true, false],
    ['ip6=240e::8/64,gw6=240e::1', null, 'dedicated', false, true],
    ['ip=203.0.113.8/24,gw=203.0.113.1,ip6=240e::8/64,gw6=240e::1', null, 'dedicated', true, true],
    ['ip=10.0.0.8/24,gw=10.0.0.1', 'ip6=240e::8/64,gw6=240e::1', 'nat', true, true],
    ['ip=203.0.113.8/24,gw=203.0.113.1,ip6=240e::8/64,gw6=240e::1', 'ip=10.0.0.8/24,ip6=fd00::8/64', 'dedicated', true, true],
  ];
  for (const [ipconfig0, ipconfig1, mode, ipv4, ipv6] of cases) {
    const specs = extractPveVmSpecs({ net0: 'virtio,bridge=shared', ipconfig0, nameserver: '1.1.1.1',
      ...(ipconfig1 && { net1: 'virtio,bridge=shared', ipconfig1 }) });
    assert.equal(detectedPveNetworkMode(specs, 'shared'), mode);
    assert.equal(Boolean(specs.ip), ipv4);
    assert.equal(specs.publicIpv4, isPublicIpv4(specs.ip) ? specs.ip : '');
    assert.equal(Boolean(specs.ipv6), ipv6);
    assert.equal(specs.nics.length, ipconfig1 ? 2 : 1);
    if (ipconfig1) assert.equal(specs.nics[1].routed, mode === 'nat');
  }
});

test('admin can claim a PVE VM for an admin account and link iKuai DNAT rules', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-pve-claim-ikuai-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));

  let vmDescription = '';
  let ipv6OnlyDescription = '';
  let reserveDuringConfigure = false;
  const pveServer = createServer(async (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/api2/json/nodes/pve/qemu') {
      return res.end(JSON.stringify({ data: [{ vmid: 104, name: 'iKuai-VM', status: 'running', cpus: 4, maxmem: 8 * 1024 ** 3, maxdisk: 32 * 1024 ** 3, uptime: 7200 }, { vmid: 105, name: 'unbound-vm', status: 'running', cpus: 2, maxmem: 2 * 1024 ** 3, maxdisk: 16 * 1024 ** 3, uptime: 120 }] }));
    }
    if (req.url === '/api2/json/nodes/pve/qemu/104/status/current') {
      return res.end(JSON.stringify({ data: { vmid: 104, status: 'running', cpu: 0.12, mem: 2 * 1024 ** 3, maxmem: 8 * 1024 ** 3, uptime: 7200 } }));
    }
    if (req.url === '/api2/json/nodes/pve/qemu/104/config') {
      if (req.method === 'POST') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const patch = new URLSearchParams(raw);
        if (patch.get('delete') === 'description') vmDescription = '';
        else if (patch.has('description')) vmDescription = patch.get('description');
        if (reserveDuringConfigure) {
          reserveDuringConfigure = false;
          store.write(db => Object.assign(db.ipAddresses.find(entry => entry.id === 'claim-dual-ipv6'), { status: 'reserved', orderId: 99 }));
        }
        return res.end(JSON.stringify({ data: null }));
      }
      return res.end(JSON.stringify({ data: { name: 'iKuai-VM', description: vmDescription, cores: 4, memory: 8192, scsi0: 'local-lvm:vm-104-disk-0,size=32G', net0: 'virtio=AA:BB:CC:DD:EE:FF,bridge=vmbr0', ipconfig0: 'ip6=2001:db8::104/64,gw6=2001:db8::1', ostype: 'l26' } }));
    }
    if (req.url === '/api2/json/nodes/pve/qemu/105/config') {
      if (req.method === 'POST') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        ipv6OnlyDescription = new URLSearchParams(raw).get('description') || '';
        return res.end(JSON.stringify({ data: null }));
      }
      return res.end(JSON.stringify({ data: { description: ipv6OnlyDescription, net0: 'virtio,bridge=vmbr1', ipconfig0: 'ip6=2001:db8::105/64,gw6=2001:db8::1' } }));
    }
    if (req.url === '/api2/json/nodes/pve/qemu/106/config') {
      return res.end(JSON.stringify({ data: {
        net0: 'virtio,bridge=vmbr0,tag=50', ipconfig0: 'ip=dhcp',
        net1: 'virtio,bridge=vmbr0,tag=50', ipconfig1: 'ip=192.168.9.106/24',
        net2: 'virtio,bridge=vmbr0,tag=51', ipconfig2: 'ip=dhcp',
        net3: 'virtio,bridge=vmbr1', ipconfig3: 'ip6=2001:db8::106/64,gw6=2001:db8::1',
      } }));
    }
    if (req.url.endsWith('/status/reboot')) {
      return res.end(JSON.stringify({ data: 'UPID:pve:0001:0001:0001:qmreboot:104:root@pam:' }));
    }
    if (req.url.includes('/tasks/') && req.url.endsWith('/status')) {
      return res.end(JSON.stringify({ data: { status: 'stopped', exitstatus: 'OK' } }));
    }
    res.end(JSON.stringify({ data: [] }));
  });
  pveServer.listen(0, '127.0.0.1');
  await once(pveServer, 'listening');
  const pveEndpoint = `http://127.0.0.1:${pveServer.address().port}`;

  const vault = new (await import('../src/vault.mjs')).SecretVault('test-vault-key-32-bytes-long-value');
  const { normalizeComputeNode } = await import('../src/node-management.mjs');
  const node = normalizeComputeNode({
    id: 'hk-ikuai', name: 'HK iKuai', driverType: 'pve',
    pve: { endpoint: pveEndpoint, nodeName: 'pve', tlsVerify: false },
    pveToken: 'root@pam!auto=secret',
    ikuai: { mode: 'mock', publicHost: '203.0.113.10', wanInterface: 'wan1', portRanges: '22000-22050' },
  }, null, { vault });
  store.write(db => {
    db.computeNodes.push(node);
    db.nodeNetworkBindings.push({ nodeId: node.id, natBridge: 'vmbr0', natVlanTag: 50 });
    for (const [id, ip, poolType] of [
      ['claim-ipv4', '192.168.9.104', 'nat'], ['claim-dual-ipv6', '2001:0DB8:0:0:0:0:0:104', 'ipv6'],
      ['claim-only-ipv6', '2001:db8::105', 'ipv6'],
    ]) db.ipAddresses.push({ id, nodeId: node.id, ip, poolType, status: 'available' });
  });

  const app = createApp({ store, vault, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const users = await call(base, '/admin/users', {}, admin);
    const adminUser = users.data.data.find(user => user.email === 'admin@example.test');
    const product = await call(base, '/admin/products', { method: 'POST', body: { name: 'Claimed Node VM', kind: 'cloud', nodeId: 'hk-ikuai', region: 'PVE', family: 'Claim', monthlyPrice: 1000, stock: 0, cpu: 4, memory: 8, disk: 32, bandwidth: 100, traffic: 1000, images: ['Ubuntu'], maxNatRules: 0, maxSnapshots: 0, maxBackups: 0, active: true } }, admin);

    const opts = await call(base, '/admin/pve/claim-options?nodeId=hk-ikuai', {}, admin);
    assert.equal(opts.response.status, 200);
    assert.equal(opts.data.data.ikuaiMode, 'mock');

    const claim = body => call(base, '/admin/pve/claim', { method: 'POST', body: {
      nodeId: 'hk-ikuai', vmid: '104', userId: adminUser.id, productId: product.data.data.id,
      months: 1, networkMode: 'nat', ip: '192.168.9.104', ikuaiAction: 'create_nat', privatePort: 22, ...body,
    } }, admin);
    assert.equal((await claim({ privatePort: 65536 })).response.status, 400);
    assert.equal(vmDescription, '');
    assert.equal(store.read().instances.length, 0);
    reserveDuringConfigure = true;
    const busy = await claim({ publicPort: 23000 });
    assert.equal(busy.response.status, 409, JSON.stringify(busy.data));
    assert.equal(vmDescription, '');
    assert.equal(store.read().instances.length, 0);
    assert.equal(store.read().ipAddresses[1].orderId, 99);
    store.write(db => Object.assign(db.ipAddresses[1], { status: 'available', orderId: null }));
    const claimed = await claim({ publicPort: 23000 });
    assert.equal(claimed.response.status, 200);
    assert.equal(claimed.data.data.instance.userId, adminUser.id);
    assert.equal(claimed.data.data.instance.ip, '192.168.9.104');
    assert.equal(claimed.data.data.instance.ipv6, '2001:db8::104');
    for (const entry of store.read().ipAddresses.slice(0, 2)) {
      assert.equal(entry.status, 'allocated');
      assert.equal(entry.instanceId, claimed.data.data.instance.id);
    }
    assert.equal(Date.parse(claimed.data.data.instance.trafficResetAt) - Date.parse(claimed.data.data.instance.serviceStartedAt), 30 * 86400000);
    assert.equal(claimed.data.data.instance.natSyncStatus, 'failed');
    assert.equal(claimed.data.data.natRule, null);
    assert.equal(store.read().asyncJobs.find(job => job.id === claimed.data.data.natJobId).status, 'pending');

    const vmDetail = await call(base, '/admin/pve/vms/hk-ikuai/104', {}, admin);
    assert.equal(vmDetail.response.status, 200);
    assert.equal(vmDetail.data.data.config.net0, 'virtio=AA:BB:CC:DD:EE:FF,bridge=vmbr0');
    assert.equal(vmDetail.data.data.instance.ownerName, 'Admin');

    const networkDetail = await call(base, '/admin/pve/vms/hk-ikuai/106', {}, admin);
    assert.equal(networkDetail.response.status, 200);
    assert.deepEqual(networkDetail.data.data.networkInterfaces.map(nic => [nic.slot, nic.purpose]), [
      ['net0', 'nat'], ['net1', 'private'], ['net2', 'private'], ['net3', 'public'],
    ]);

    const powerRes = await call(base, '/admin/pve/vms/hk-ikuai/104/power', { method: 'POST', body: { action: 'reboot' } }, admin);
    assert.equal(powerRes.response.status, 200);
    assert.equal(powerRes.data.data.vmid, '104');

    // Operate on unbound VM 105 via detail/power/vnc/snapshots WITHOUT auto-claiming it to admin!
    const unboundDetail = await call(base, '/admin/pve/vms/hk-ikuai/105', {}, admin);
    assert.equal(unboundDetail.response.status, 200);
    assert.equal(unboundDetail.data.data.instance, null);
    const inv = await call(base, '/admin/pve/inventory', {}, admin);
    const vm105 = inv.data.data.vms.find(v => v.vmid === '105');
    assert.equal(vm105.instanceId, null);
    const ipv6Only = await claim({ vmid: '105', networkMode: 'dedicated', ip: '', ikuaiAction: 'none' });
    assert.equal(ipv6Only.response.status, 200, JSON.stringify(ipv6Only.data));
    assert.equal(ipv6Only.data.data.instance.ip, '2001:db8::105');
    assert.equal(store.read().ipAddresses[2].status, 'allocated');
    assert.equal(store.read().ipAddresses[2].instanceId, ipv6Only.data.data.instance.id);
    const { allocateAddress } = await import('../src/ipam.mjs');
    assert.equal(store.write(db => allocateAddress(db, { nodeId: node.id, poolType: 'ipv6' })), null);
  } finally {
    server.close();
    pveServer.close();
    await rm(root, { recursive: true, force: true });
  }
});


test('claim binds multiple existing iKuai rules with their WAN, ranges and protocols', async t => {
  const store = await createTestStore();
  const adminUser = store.write(db => addUser(db, {
    email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin',
  }));
  const remoteRules = [
    { id: 3, interface: 'wan1', lan_addr: '192.168.9.200', wan_port: '20000', lan_port: '22', protocol: 'tcp+udp' },
    { id: 4, interface: 'wan2', lan_addr: '192.168.9.200', wan_port: '20001-20200', lan_port: '20001-20200', protocol: 'TCP+UDP',
      src_addr: { custom: [], object: ['office'] } },
    { id: 5, interface: 'wan1', lan_addr: '192.168.9.201', wan_port: '21000', lan_port: '22', protocol: 'udp' },
  ];
  const deleted = [];
  const descriptions = new Map();
  const remote = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/api2/json/nodes/pve/qemu') {
      return res.end(JSON.stringify({ data: [200, 201, 202].map(vmid => ({ vmid, status: 'stopped', name: `vm-${vmid}` })) }));
    }
    const config = path.match(/\/qemu\/(\d+)\/config$/);
    if (config) {
      const [, vmid] = config;
      if (req.method === 'POST') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        descriptions.set(vmid, new URLSearchParams(raw).get('description'));
        return res.end('{"data":null}');
      }
      return res.end(JSON.stringify({ data: { description: descriptions.get(vmid), net0: 'virtio,bridge=vmbr0' } }));
    }
    if (req.method === 'GET' && path === '/api/v4.0/network/dnat/rules') {
      const data = remoteRules.filter(rule => !deleted.includes(rule.id));
      return res.end(JSON.stringify({ code: 0, results: { total: data.length, data } }));
    }
    if (req.method === 'GET' && path === '/api/v4.0/network/wan') {
      return res.end(JSON.stringify({ code: 0, results: { total: 1, data: [{ interface: 'wan2', ipv4_addr: '203.0.113.20' }] } }));
    }
    if (req.method === 'DELETE' && path === '/api/v4.0/network/dnat/rules/4') {
      deleted.push(4);
      return res.end('{"code":0}');
    }
    res.statusCode = 404;
    return res.end('{"code":404}');
  });
  remote.listen(0, '127.0.0.1');
  await once(remote, 'listening');
  t.after(() => remote.close());
  const endpoint = `http://127.0.0.1:${remote.address().port}`;
  const vault = new SecretVault('test-vault-key-32-bytes-long-value');
  const { normalizeComputeNode } = await import('../src/node-management.mjs');
  store.write(db => db.computeNodes.push(normalizeComputeNode({
    id: 'nat-claim', name: 'NAT claim', driverType: 'pve',
    pve: { endpoint, nodeName: 'pve' }, pveToken: 'root@pam!auto=secret',
    ikuai: { mode: 'v4', endpoint, wanInterface: 'wan1', publicHost: '203.0.113.10' }, ikuaiToken: 'test-token',
  }, null, { vault })));
  const app = createApp({ store, vault, pve: {}, epay: { options: { enabled: false } },
    email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = {};
  await call(base, '/login', { method: 'POST', body: { email: adminUser.email, password: 'admin-password-123' } }, admin);
  const claim = body => call(base, '/admin/pve/claim', { method: 'POST', body: {
    nodeId: 'nat-claim', vmid: '200', userId: adminUser.id, networkMode: 'nat', ikuaiAction: 'bind_existing', ...body,
  } }, admin);

  assert.equal((await claim({ ikuaiRuleIds: [] })).response.status, 400);
  assert.equal((await claim({ ikuaiRuleIds: [3, 5] })).response.status, 400);
  assert.equal((await claim({ ip: '192.168.9.201', ikuaiRuleIds: [3] })).response.status, 400);
  assert.equal((await claim({ ikuaiRuleIds: [3, 99] })).response.status, 404);
  assert.equal(descriptions.size, 0);
  store.write(db => {
    db.computeNodes.push({ ...structuredClone(db.computeNodes.find(node => node.id === 'nat-claim')), id: 'shared-router' });
    db.natRules.push({ id: 'overlap', nodeId: 'shared-router', wanInterface: 'wan2',
      publicIp: '203.0.113.20', publicPort: 20100, protocol: 'tcp' });
  });
  assert.equal((await claim({ ikuaiRuleIds: [4, 3] })).response.status, 409);
  assert.equal(descriptions.size, 0);
  store.write(db => { db.natRules = db.natRules.filter(rule => rule.id !== 'overlap'); });
  const result = await claim({ ikuaiRuleIds: [4, 3] });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  const { natRule, natRules, instance } = result.data.data;
  assert.equal(instance.ip, '192.168.9.200');
  assert.equal(instance.sshEndpoint, '203.0.113.10:20000');
  assert.deepEqual(natRules.map(rule => rule.protocol), ['tcp+udp', 'tcp+udp']);
  assert.equal(natRule.ikuaiRuleId, 4);
  assert.deepEqual(
    [natRule.publicIp, natRule.publicPort, natRule.publicPortEnd, natRule.privatePort, natRule.privatePortEnd, natRule.automaticSsh],
    ['203.0.113.20', 20001, 20200, 20001, 20200, false],
  );
  const listing = await call(base, `/instances/${instance.id}/nat-rules`, {}, admin);
  assert.equal(listing.response.status, 200);
  assert.deepEqual(listing.data.data.rules.map(rule => [rule.ikuaiRuleId, rule.publicPortEnd]), [[4, 20200], [3, undefined]]);
  assert.equal(Object.hasOwn(listing.data.data.rules[0], 'importedDnat'), false);
  assert.equal((await claim({ vmid: '202', ikuaiRuleIds: [3] })).response.status, 409);
  assert.equal(descriptions.has('202'), false);
  const legacy = await claim({ vmid: '201', ikuaiRuleId: '5' });
  assert.equal(legacy.response.status, 200, JSON.stringify(legacy.data));
  assert.equal(legacy.data.data.natRule.ikuaiRuleId, 5);
  assert.equal(legacy.data.data.instance.sshEndpoint, undefined);
  for (const [nodeId, protocol] of [['nat-claim', 'tcp'], ['nat-claim', 'udp'], ['shared-router', 'tcp']]) {
    const overlap = await call(base, '/admin/nat-rules', { method: 'POST', body: {
      nodeId, wanInterface: 'wan2', publicIp: '203.0.113.20', publicPort: 20100,
      privateIp: '192.168.9.201', privatePort: 80, protocol,
    } }, admin);
    assert.equal(overlap.response.status, 409);
  }
  remoteRules[1].wan_port = '20001-20199';
  assert.equal((await call(base, `/admin/nat-rules/${natRule.id}`, { method: 'DELETE' }, admin)).response.status, 502);
  assert.deepEqual(deleted, []);
  remoteRules[1].wan_port = '20001-20200';
  remoteRules[1].src_addr.object = ['other-office'];
  assert.equal((await call(base, `/admin/nat-rules/${natRule.id}`, { method: 'DELETE' }, admin)).response.status, 502);
  assert.deepEqual(deleted, []);
  remoteRules[1].src_addr.object = ['office'];
  assert.equal((await call(base, `/admin/nat-rules/${natRule.id}`, { method: 'DELETE' }, admin)).response.status, 200);
  assert.deepEqual(deleted, [4]);
  assert.deepEqual(store.read().natRules.map(rule => rule.ikuaiRuleId), [3, 5]);
});

test('PVE claim detects real VM specs & NIC rate (MB/s -> Mbps) and writes missing bandwidth back to PVE net0', async () => {
  const { extractPveVmSpecs } = await import('../src/compute/pve-driver.mjs');
  const parsed = extractPveVmSpecs({
    name: 'real-vm', cores: 2, sockets: 2, memory: 6144,
    scsi0: 'local-lvm:vm-108-disk-0,size=40G',
    scsi1: 'local-lvm:vm-108-disk-1,size=100G',
    net0: 'virtio=11:22:33:44:55:66,bridge=vmbr1,tag=10,rate=12.5',
    ipconfig0: 'ip=10.0.0.8/24,gw=10.0.0.1',
    ipconfig1: 'ip6=240e::8/64,gw6=240e::1',
    net1: 'virtio=AA:BB:CC:DD:EE:11,bridge=vmbr0',
  });
  assert.equal(parsed.cpus, 4);
  assert.equal(parsed.memoryGB, 6);
  assert.equal(parsed.diskGB, 40);
  assert.equal(parsed.dataDiskGB, 100);
  assert.equal(parsed.bandwidthMbps, 100);
  assert.equal(parsed.bridge, 'vmbr1');
  assert.equal(parsed.bridge1, 'vmbr0');
  assert.equal(parsed.ip, '10.0.0.8');
  assert.equal(parsed.ipv6, '240e::8');
  assert.equal(extractPveVmSpecs({
    net0: 'virtio=11:22:33:44:55:66,bridge=vmbr1,rate=6.3125',
    net1: 'virtio=AA:BB:CC:DD:EE:11,bridge=vmbr0,rate=6.3125',
  }).bandwidthMbps, 101);

  const root = await mkdtemp(join(tmpdir(), 'idc-pve-claim-specs-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const configured = [];
  const directPve = {
    nodeName: 'pve',
    listVms: async () => [{ node: 'pve', vmid: '108', name: 'real-vm', status: 'running', cpus: 4, maxmem: 6 * 1024 ** 3, maxdisk: 40 * 1024 ** 3 }],
    config: async () => ({
      name: 'real-vm', cores: 4, memory: 6144, scsi0: 'local-lvm:vm-108-disk-0,size=40G',
      net0: 'virtio=11:22:33:44:55:66,bridge=vmbr0', ipconfig0: 'ip=203.0.113.88/24,gw=203.0.113.1',
      net1: 'virtio,bridge=vmbr0,rate=6.25', ipconfig1: 'ip=10.0.0.8/24',
    }),
    configure: async (vmid, body) => { configured.push({ vmid, body }); return {}; },
  };
  const app = createApp({ store, directPve, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const prod = await call(base, '/admin/products', { method: 'POST', body: { name: 'Template', kind: 'cloud', region: 'HK', family: 'KVM', monthlyPrice: 1000, stock: 1, cpu: 1, memory: 1, disk: 10, bandwidth: 50, traffic: 500, images: ['Debian-13'], maxNatRules: 0, maxSnapshots: 0, maxBackups: 0, active: true } }, admin);
    const opts = await call(base, '/admin/pve/claim-options?nodeId=direct&vmid=108', {}, admin);
    assert.equal(opts.data.data.detectedSpecs.cpus, 4);
    assert.equal(opts.data.data.detectedSpecs.bandwidthMbps, null);

    // Admin manually supplies missing bandwidth=200Mbps and applies to PVE virtual NIC
    const claimRes = await call(base, '/admin/pve/claim', {
      method: 'POST',
      body: {
        nodeId: 'direct', vmid: '108', userId: (await call(base, '/admin/users', {}, admin)).data.data[0].id,
        productId: prod.data.data.id, months: 1, networkMode: 'dedicated', bandwidth: 200, applyPveBandwidth: true,
      },
    }, admin);
    assert.equal(claimRes.response.status, 200, JSON.stringify(claimRes.data));
    assert.equal(claimRes.data.data.instance.product.cpu, 4);
    assert.equal(claimRes.data.data.instance.product.memory, 6);
    assert.equal(claimRes.data.data.instance.product.disk, 40);
    assert.equal(claimRes.data.data.instance.product.bandwidth, 200);
    assert.equal(claimRes.data.data.instance.ip, '203.0.113.88');
    assert.equal(configured.length, 1);
    assert.match(configured[0].body.net0, /rate=25/);
    assert.equal(configured[0].body.net1, 'virtio,bridge=vmbr0');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('admin can delete a VM from the PVE VM list and release its linked instance and IP', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-vm-del-'));
  const store = await createTestStore();
  store.write((db) => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const { SecretVault } = await import('../src/vault.mjs');
  const vault = new SecretVault('pve-vm-del-test-vault-key-32bytes');
  const destroyed = [];
  const directPve = {
    nodeName: 'pve',
    listVms: async () => [{ vmid: '120', name: 'del-vm', status: 'running', cpus: 1, maxmem: 1024 ** 3, maxdisk: 10 * 1024 ** 3 }],
    status: async () => ({ status: destroyed.includes('120') ? 'stopped' : 'stopped' }),
    stop: async () => ({ status: 'stopped' }),
    destroy: async (vmid) => { destroyed.push(String(vmid)); return { vmid, deleted: true }; },
  };
  const app = createApp({ store, vault, pve: {}, directPve, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const prod = await call(base, '/admin/products', { method: 'POST', body: { name: 'DelPlan', kind: 'cloud', region: 'HK', family: 'KVM', monthlyPrice: 1000, stock: 1, cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 500, images: ['Ubuntu'], maxNatRules: 0, maxSnapshots: 0, maxBackups: 0, active: true } }, admin);
    const adminId = (await call(base, '/admin/users', {}, admin)).data.data[0].id;
    const claimed = await call(base, '/admin/pve/claim', {
      method: 'POST',
      body: { nodeId: 'direct', vmid: '120', userId: adminId, productId: prod.data.data.id, months: 1 },
    }, admin);
    assert.equal(claimed.response.status, 200);
    const instId = claimed.data.data.instance.id;

    const delRes = await call(base, '/admin/pve/vms/direct/120', { method: 'DELETE' }, admin);
    assert.equal(delRes.response.status, 200);
    assert.equal(delRes.data.data.deleted, true);
    assert.equal(delRes.data.data.instanceId, instId);
    assert.deepEqual(destroyed, ['120']);
    assert.equal(store.read().instances.find((i) => i.id === instId).status, 'deleted');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('admin can claim a PVE VM (such as iKuai router) as protected infrastructure and unclaim it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-infra-claim-'));
  const store = await createTestStore();
  const { normalizeComputeNode } = await import('../src/node-management.mjs');
  store.write((db) => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    db.computeNodes.push(normalizeComputeNode({ id: 'pve-node-a', name: 'PVE A', driverType: 'pve', pve: { endpoint: 'https://192.0.2.50:8006', nodeName: 'pve', apiToken: 't' } }));
  });
  const { SecretVault } = await import('../src/vault.mjs');
  const vault = new SecretVault('pve-infra-claim-vault-key-32bytes');
  const destroyed = [];
  const directPve = {
    nodeName: 'pve',
    listVms: async () => [{ vmid: '101', name: 'iKuai-Router', status: 'running', cpus: 2, maxmem: 2 * 1024 ** 3, maxdisk: 8 * 1024 ** 3 }],
    config: async () => ({ cores: 2, memory: 2048, scsi0: 'local-lvm:vm-101-disk-0,size=8G', net0: 'virtio=AA:BB:CC:DD:EE:01,bridge=vmbr0' }),
    status: async () => ({ status: 'stopped' }),
    stop: async () => ({ status: 'stopped' }),
    destroy: async (vmid) => { destroyed.push(String(vmid)); return { vmid, deleted: true }; },
  };
  const app = createApp({ store, vault, pve: {}, directPve, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const claim = overrides => call(base, '/admin/pve/claim', {
      method: 'POST', body: {
        claimType: 'infra',
        nodeId: 'direct',
        vmid: '101',
        role: 'ikuai',
        name: '主路由爱快',
        managementIp: '192.168.9.1',
        managementUrl: '192.168.9.1:8080',
        boundNodeId: 'pve-node-a',
        protected: true,
        syncToNode: true,
        ...overrides,
      },
    }, admin);
    for (const managementUrl of ['ftp://router.test', 'https://user:password@router.test', 'http:/router.test', '[2001:db8::1]:99999']) {
      const invalidUrl = await claim({ managementUrl });
      assert.equal(invalidUrl.response.status, 400, JSON.stringify(invalidUrl.data));
      assert.equal(invalidUrl.data.error.field, 'managementUrl');
    }
    const claimRes = await claim();
    assert.equal(claimRes.response.status, 200, JSON.stringify(claimRes.data));
    assert.equal(claimRes.data.data.claimType, 'infra');
    assert.equal(claimRes.data.data.infra.role, 'ikuai');
    assert.equal(claimRes.data.data.infra.managementUrl, 'http://192.168.9.1:8080');
    const router = () => store.read().computeNodes.find(n => n.id === 'pve-node-a').ikuai;
    assert.equal(router().endpoint, 'http://192.168.9.1:8080');
    assert.equal(router().infraVmId, claimRes.data.data.infra.id);
    assert.equal(router().vmid, '101');
    const editNode = await call(base, '/admin/compute-nodes/pve-node-a', { method: 'PATCH', body: { name: 'PVE A revised' } }, admin);
    assert.equal(editNode.response.status, 200, JSON.stringify(editNode.data));
    assert.equal(router().infraVmId, claimRes.data.data.infra.id);
    assert.equal(router().vmid, '101');
    store.write(db => { db.infraVms[0].managementUrl = '192.168.9.1:8080'; });
    const details = await call(base, '/admin/pve/vms/direct/101', {}, admin);
    assert.equal(details.response.status, 200, JSON.stringify(details.data));
    assert.equal(details.data.data.infra.managementUrl, 'http://192.168.9.1:8080');
    const inventory = await call(base, '/admin/pve/inventory', {}, admin);
    const infraVm = inventory.data.data.vms.find(row => row.vmid === '101' && row.nodeId === 'direct');
    assert.equal(infraVm.infraProtected, true);
    assert.equal(infraVm.infraId, claimRes.data.data.infra.id);

    const infraPath = `/admin/infra-vms/${claimRes.data.data.infra.id}`;
    assert.equal((await call(base, infraPath, {}, admin)).data.data.syncToNode, true);
    store.write(db => {
      const node = db.computeNodes.find(row => row.id === 'pve-node-a');
      node.ikuai.endpoint = 'http://custom-router.test';
      node.ikuai.passwordEnc = 'saved-credential';
      db.computeNodes.push({ ...structuredClone(node), id: 'pve-node-b', ikuai: { endpoint: '', passwordEnc: 'target-credential' } });
      db.computeNodes.push({ ...structuredClone(node), id: 'pve-node-c', ikuai: { endpoint: 'http://other-router.test', infraVmId: 999 } });
    });
    const patchInfra = body => call(base, infraPath, { method: 'PATCH', body }, admin);
    const notesEdit = await patchInfra({ notes: 'Revised notes' });
    assert.equal(notesEdit.response.status, 200, JSON.stringify(notesEdit.data));
    assert.equal(router().endpoint, 'http://custom-router.test');
    assert.equal(router().passwordEnc, 'saved-credential');
    const move = await patchInfra({ name: 'Revised router', boundNodeId: 'pve-node-b', managementUrl: '', managementIp: '2001:db8::9 192.168.9.9' });
    assert.equal(move.response.status, 200, JSON.stringify(move.data));
    assert.equal(move.data.data.syncToNode, true);
    assert.equal(router().infraVmId, undefined);
    assert.equal(router().vmid, undefined);
    assert.equal(router().passwordEnc, 'saved-credential');
    const targetRouter = () => store.read().computeNodes.find(row => row.id === 'pve-node-b').ikuai;
    assert.equal(targetRouter().infraVmId, claimRes.data.data.infra.id);
    assert.equal(targetRouter().endpoint, 'http://[2001:db8::9]');
    assert.equal(targetRouter().passwordEnc, 'target-credential');
    const beforeCollision = structuredClone(store.read().infraVms);
    assert.equal((await patchInfra({ boundNodeId: 'pve-node-c' })).response.status, 409);
    assert.deepEqual(store.read().infraVms, beforeCollision);
    assert.equal(targetRouter().infraVmId, claimRes.data.data.infra.id);
    assert.equal((await patchInfra({ managementIp: 'invalid address' })).response.status, 400);
    assert.equal((await patchInfra({ managementUrl: 'ftp://router.test' })).response.status, 400);
    assert.equal((await patchInfra({ protected: 'false' })).response.status, 400);
    assert.equal((await patchInfra({ syncToNode: false })).response.status, 200);
    assert.equal(targetRouter().infraVmId, undefined);
    assert.equal(targetRouter().passwordEnc, 'target-credential');
    const restore = await patchInfra({ boundNodeId: 'pve-node-a', syncToNode: true, managementIp: '192.168.9.1', managementUrl: '192.168.9.1:8080' });
    assert.equal(restore.response.status, 200, JSON.stringify(restore.data));

    // Protected infra VM cannot be accidentally destroyed
    const blockedDel = await call(base, '/admin/pve/vms/direct/101', { method: 'DELETE' }, admin);
    assert.equal(blockedDel.response.status, 409);
    assert.equal(blockedDel.data.error.code, 'INFRA_VM_PROTECTED');
    assert.equal(destroyed.length, 0);

    // Unclaim removes protection
    const unclaim = await call(base, `/admin/infra-vms/${claimRes.data.data.infra.id}`, { method: 'DELETE' }, admin);
    assert.equal(unclaim.response.status, 200);
    assert.equal(store.read().infraVms.length, 0);
    assert.equal(router().infraVmId, undefined);
    assert.equal(router().vmid, undefined);
    assert.equal(router().endpoint, 'http://192.168.9.1:8080');

    const reclaim = await claim({ managementUrl: '[2001:db8::1]:8080', protected: false });
    assert.equal(reclaim.response.status, 200, JSON.stringify(reclaim.data));
    assert.equal(reclaim.data.data.infra.managementUrl, 'http://[2001:db8::1]:8080');
    const deleted = await call(base, '/admin/pve/vms/direct/101', { method: 'DELETE' }, admin);
    assert.equal(deleted.response.status, 200, JSON.stringify(deleted.data));
    assert.deepEqual(destroyed, ['101']);
    assert.deepEqual(store.read().infraVms, []);
    assert.equal(router().infraVmId, undefined);
    assert.equal(router().vmid, undefined);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('template-only deletion validates the node VM and clears its matching bindings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-pve-template-delete-'));
  const store = await createTestStore();
  const { SecretVault } = await import('../src/vault.mjs');
  const { normalizeComputeNode } = await import('../src/node-management.mjs');
  const vault = new SecretVault('pve-template-delete-test-vault');
  const deleted = [];
  let protectedTemplate = true;
  const pveServer = createServer((req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    res.setHeader('content-type', 'application/json');
    if (path === '/api2/json/nodes') return res.end(JSON.stringify({ data: [{ node: 'pve' }] }));
    if (path === '/api2/json/nodes/pve/qemu') {
      return res.end(JSON.stringify({ data: [
        ...(!deleted.length ? [{ vmid: 901, name: 'Ubuntu template', status: 'stopped', template: 1 }] : []),
        { vmid: 902, name: 'Regular VM', status: 'stopped', template: 0 },
      ] }));
    }
    if (path.endsWith('/status/current')) return res.end(JSON.stringify({ data: { status: 'stopped' } }));
    if (req.method === 'DELETE' && path === '/api2/json/nodes/pve/qemu/901') {
      if (protectedTemplate) {
        res.statusCode = 409;
        return res.end(JSON.stringify({ message: 'Template is protected' }));
      }
      deleted.push('901');
      return res.end(JSON.stringify({ data: 'UPID:pve:12:3:4:qmdestroy:901:root@pam:' }));
    }
    if (path.includes('/tasks/') && path.endsWith('/status')) {
      return res.end(JSON.stringify({ data: { status: 'stopped', exitstatus: 'OK' } }));
    }
    res.end(JSON.stringify({ data: {} }));
  });
  pveServer.listen(0, '127.0.0.1');
  await once(pveServer, 'listening');
  store.write(db => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    db.computeNodes.push(normalizeComputeNode({
      id: 'template-node', name: 'Template node', driverType: 'pve',
      pve: {
        endpoint: `http://127.0.0.1:${pveServer.address().port}`,
        nodeName: 'pve', tlsVerify: false,
        templateVmid: '901',
        imageSources: { Ubuntu: 'template:901', Debian: 'template:902', Custom: '/images/custom.qcow2' },
      },
      pveToken: 'root@pam!test=secret',
    }, null, { vault }));
    db.computeNodes.push(normalizeComputeNode({
      id: 'other-node', name: 'Other node', driverType: 'mock',
      pve: { templateVmid: '901', imageSources: { Ubuntu: 'template:901' } },
    }));
    db.products.push({ id: 9001, nodeId: 'template-node', pveTemplateVmid: '901', pveImageSources: { Ubuntu: 'template:901', Debian: 'template:902' }, revision: 4 });
  });
  const app = createApp({ store, vault, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);

    const regularVm = await call(base, '/admin/pve/vms/template-node/902?templateOnly=1', { method: 'DELETE' }, admin);
    assert.equal(regularVm.response.status, 409);
    assert.equal(regularVm.data.error.code, 'PVE_VM_NOT_TEMPLATE');
    assert.deepEqual(deleted, []);

    const templatePath = '/admin/pve/vms/template-node/901?templateOnly=1';
    const blocked = await call(base, templatePath, { method: 'DELETE' }, admin);
    assert.equal(blocked.response.status, 409);
    assert.equal(store.read().computeNodes[0].pve.templateVmid, '901');
    assert.equal(store.read().computeNodes[0].pve.imageSources.Ubuntu, 'template:901');

    protectedTemplate = false;
    const result = await call(base, templatePath, { method: 'DELETE' }, admin);
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.data.deleted, true);
    assert.deepEqual(deleted, ['901']);
    const node = store.read().computeNodes[0];
    assert.equal(node.pve.templateVmid, '');
    assert.deepEqual(node.pve.imageSources, { Debian: 'template:902', Custom: '/images/custom.qcow2' });
    const otherNode = store.read().computeNodes[1];
    assert.equal(otherNode.pve.templateVmid, '901');
    assert.deepEqual(otherNode.pve.imageSources, { Ubuntu: 'template:901' });
    const product = store.read().products[0];
    assert.equal(product.pveTemplateVmid, '');
    assert.deepEqual(product.pveImageSources, { Debian: 'template:902' });
    assert.equal(product.revision, 5);
    const missing = await call(base, templatePath, { method: 'DELETE' }, admin);
    assert.equal(missing.response.status, 404);
    assert.deepEqual(deleted, ['901']);
  } finally {
    server.close();
    pveServer.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('an infrastructure VM accepts several management addresses, IPv4 and IPv6', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-infra-ips-'));
  const store = await createTestStore();
  const { normalizeComputeNode } = await import('../src/node-management.mjs');
  store.write((db) => {
  addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
  db.computeNodes.push(normalizeComputeNode({ id: 'node-dual', name: 'Dual', driverType: 'pve', pve: { endpoint: 'https://192.0.2.60:8006', nodeName: 'pve', apiToken: 't' } }));
  });
  const { SecretVault } = await import('../src/vault.mjs');
  const vault = new SecretVault('pve-infra-ips-vault-key-32-bytes');
  const directPve = {
  nodeName: 'pve',
  listVms: async () => [{ vmid: '201', name: 'router', status: 'running', cpus: 1, maxmem: 1024 ** 3, maxdisk: 8 * 1024 ** 3 }],
  config: async () => ({ cores: 1, memory: 1024, scsi0: 'local-lvm:vm-201-disk-0,size=8G', net0: 'virtio=AA:BB:CC:DD:EE:01,bridge=vmbr0' }),
  status: async () => ({ status: 'running' }),
  };
  const app = createApp({ store, vault, pve: {}, directPve, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
  const admin = {};
  await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
  const claim = body => call(base, '/admin/pve/claim', { method: 'POST', body: { claimType: 'infra', nodeId: 'direct', vmid: '201', role: 'router', ...body } }, admin);

  // Several addresses in one field, IPv4 and IPv6 mixed, separated by new lines and commas.
  const first = await claim({ name: 'dual stack router', managementIp: '192.168.9.1\n2001:db8::1, fd00::10' });
  assert.equal(first.response.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.data.infra.managementIp, '192.168.9.1 2001:db8::1 fd00::10');

  // The same list round-trips unchanged once it is stored, and duplicates are dropped.
  const inventory = await call(base, '/admin/pve/inventory', {}, admin);
  const row = inventory.data.data.vms.find(vm => vm.vmid === '201');
  assert.equal(row.ip, '192.168.9.1 2001:db8::1 fd00::10');

  // Invalid values are refused: not an address, a range instead of a list of addresses, and too many.
  // The VM is released first, because a VM that is already claimed cannot be claimed again.
  await call(base, '/admin/infra-vms/' + first.data.data.infra.id, { method: 'DELETE' }, admin);
  for (const managementIp of ['192.168.9.1 not-an-address', '192.168.9.1/24', Array.from({ length: 21 }, (_, i) => `10.0.0.${i + 1}`).join(' ')]) {
  const rejected = await claim({ managementIp });
  assert.equal(rejected.response.status, 400, JSON.stringify(rejected.data));
  }
  } finally {
  server.close();
  await rm(root, { recursive: true, force: true });
  }
});

test('the iKuai address built from an IPv6 management address wraps the address in brackets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-infra-ipv6-'));
  const store = await createTestStore();
  const { normalizeComputeNode } = await import('../src/node-management.mjs');
  store.write((db) => {
  addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
  // A node without an iKuai address yet: the claim fills it in from the management address.
  db.computeNodes.push(normalizeComputeNode({ id: 'node-v6', name: 'V6', driverType: 'pve', pve: { endpoint: 'https://192.0.2.70:8006', nodeName: 'pve', apiToken: 't' } }));
  });
  const { SecretVault } = await import('../src/vault.mjs');
  const vault = new SecretVault('pve-infra-ipv6-vault-key-32-byte');
  const directPve = {
  nodeName: 'pve',
  listVms: async () => [{ vmid: '301', name: 'ikuai-v6', status: 'running', cpus: 1, maxmem: 1024 ** 3, maxdisk: 8 * 1024 ** 3 }],
  config: async () => ({ cores: 1, memory: 1024, scsi0: 'local-lvm:vm-301-disk-0,size=8G', net0: 'virtio=AA:BB:CC:DD:EE:01,bridge=vmbr0' }),
  status: async () => ({ status: 'running' }),
  };
  const app = createApp({ store, vault, pve: {}, directPve, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
  const admin = {};
  await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
  // The first address is IPv6: without brackets a URL would read the colons as a host and port.
  const claimed = await call(base, '/admin/pve/claim', { method: 'POST', body: { claimType: 'infra', nodeId: 'direct', vmid: '301', role: 'ikuai', name: 'ikuai v6', managementIp: '2001:db8::1 192.168.9.1', boundNodeId: 'node-v6', syncToNode: true } }, admin);
  assert.equal(claimed.response.status, 200, JSON.stringify(claimed.data));
  assert.equal(store.read().computeNodes.find(node => node.id === 'node-v6').ikuai.endpoint, 'http://[2001:db8::1]');
  // The address is stored as a list; a URL built from it must parse to the right host.
  const parsed = new URL(store.read().computeNodes.find(node => node.id === 'node-v6').ikuai.endpoint);
  assert.equal(parsed.hostname, '[2001:db8::1]');
  } finally {
  server.close();
  await rm(root, { recursive: true, force: true });
  }
});
