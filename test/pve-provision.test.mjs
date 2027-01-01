import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';
import { enqueueJob, runJobs } from '../src/jobs.mjs';
import { SecretVault } from '../src/vault.mjs';
import { createNodeDriver, normalizeComputeNode } from '../src/node-management.mjs';
import { normalizeIpEntry } from '../src/ipam.mjs';
import { createProvisionJobHandlers } from '../src/provisioning.mjs';
import { nodeCapacity } from '../src/capacity.mjs';
import { DEFAULT_DEDICATED_DISK_IO, DEFAULT_NAT_DISK_IO } from '../src/disk-io.mjs';

test('pending system disk orders reserve only the added GB until settlement', () => {
  const state = {
    computeNodes: [{ id: 'node1', capacity: { diskGbBase: 200 } }],
    instances: [{ id: 1, status: 'running', pve: { nodeId: 'node1' }, product: { disk: 20 }, options: { dataDisk: 100 } }],
    orders: [{ id: 1, type: '升降级订单', nodeId: 'node1', status: 'provisioning', reservedDiskGB: 15 }],
  };
  assert.equal(nodeCapacity(state, 'node1').available.diskGB, 65);
  state.orders[0].status = 'fulfilled';
  state.instances[0].product.disk = 35;
  assert.equal(nodeCapacity(state, 'node1').available.diskGB, 65);
});

test('upgrade orders reserve only paid CPU and memory increments until settlement', () => {
  const state = {
    computeNodes: [{ id: 'node1', capacity: { cpuBase: 8, memMbBase: 8192, diskGbBase: 200 } }],
    instances: [{ id: 1, status: 'running', pve: { nodeId: 'node1' }, product: { cpu: 2, memory: 2, disk: 20 } }],
    orders: [{ id: 1, type: '升降级订单', nodeId: 'node1', status: 'unpaid', quantity: 1, instanceIds: [1],
      lockedUntil: new Date(Date.now() + 60000).toISOString(), upgradeBaseline: 'saved',
      upgradeQuote: { current: { cpu: 2, memory: 2 }, target: { cpu: 4, memory: 4 } } }],
  };
  assert.deepEqual(nodeCapacity(state, 'node1').used, { cpu: 2, memoryMB: 2048, diskGB: 20 });
  state.orders[0].status = 'provisioning';
  assert.deepEqual(nodeCapacity(state, 'node1').used, { cpu: 4, memoryMB: 4096, diskGB: 20 });
  assert.deepEqual(nodeCapacity(state, 'node1', { excludeOrderId: 1 }).used, { cpu: 2, memoryMB: 2048, diskGB: 20 });
  state.orders[0].upgradeQuote.target = { cpu: 1, memory: 1 };
  assert.deepEqual(nodeCapacity(state, 'node1').used, { cpu: 2, memoryMB: 2048, diskGB: 20 });
  state.orders[0].status = 'fulfilled';
  state.instances[0].product = { cpu: 1, memory: 1, disk: 20 };
  assert.deepEqual(nodeCapacity(state, 'node1').used, { cpu: 1, memoryMB: 1024, diskGB: 20 });
});

async function call(base, path, options = {}, state = {}) {
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

test('admin can auto-provision a dedicated cloud order with disk I/O limits through the direct PVE driver', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-auto-pve-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  const created = [];
  const directPve = {
    nodeName: 'pve',
    nextVmId: async () => String(200 + created.length),
    create: async (options) => { created.push(options); return { vmid: options.vmid, name: options.name, status: 'stopped' }; },
    start: async () => ({ status: 'running' }),
    stop: async () => ({}),
    destroy: async () => ({}),
  };
  const app = createApp({ store, directPve, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const product = await call(base, '/admin/products', { method: 'POST', body: { name: 'Auto VM', kind: 'cloud', networkMode: 'dedicated', region: 'HK', family: 'General', monthlyPrice: 1000, stock: 2, cpu: 2, memory: 2, disk: 10, bandwidth: 100, traffic: 1000, images: ['Ubuntu'], maxSnapshots: 0, maxBackups: 0, active: true } }, admin);
    await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    const users = await call(base, '/admin/users', {}, admin);
    const customerId = users.data.data.find((row) => row.email === 'user@example.test').id;
    await call(base, `/admin/users/${customerId}/credit`, { method: 'POST', body: { amount: 1000, note: 'test', requestId: 'credit-auto-1234' } }, admin);
    const order = await call(base, '/orders', { method: 'POST', body: { productId: product.data.data.id, months: 1, quantity: 1, image: 'Ubuntu', requestId: 'order-auto-1234' } }, customer);
    assert.equal(order.data.data.status, 'pending');
    const provisionPath = `/admin/orders/${order.data.data.id}/pve-provision`;
    const queued = await call(base, provisionPath, { method: 'POST', body: { importFrom: '/tmp/ubuntu.img', ipconfig0: 'ip=dhcp' } }, admin);
    assert.equal(queued.response.status, 200);
    assert.equal(queued.data.data.order.status, 'provisioning');
    assert.equal(queued.data.data.jobs.length, 1);
    const firstJob = queued.data.data.jobs[0];
    const cancel = await call(base, `/admin/jobs/${firstJob.id}/cancel`, { method: 'POST', body: {} }, admin);
    assert.equal(cancel.data.data.status, 'cancelled');
    assert.equal(store.read().orders[0].status, 'pending');
    assert.equal(store.read().orders[0].provisionStatus, 'cancelled');
    // Releases before the fix left the order marked as queued with no runnable task.
    store.write(db => Object.assign(db.orders[0], { status: 'provisioning', provisionStatus: 'queued' }));
    const resumed = await call(base, provisionPath, { method: 'POST', body: {} }, admin);
    assert.equal(resumed.response.status, 200, JSON.stringify(resumed.data));
    const newJob = resumed.data.data.jobs[0];
    assert.notEqual(newJob.id, firstJob.id);
    assert.equal(newJob.payload.ipconfig0, 'ip=dhcp');
    const duplicate = await call(base, provisionPath, { method: 'POST', body: {} }, admin);
    assert.equal(duplicate.data.data.jobs[0].id, newJob.id);
    const results = await runJobs(store, app.jobHandlers);
    assert.equal(results[0].status, 'completed');
    assert.equal(created.length, 1);
    const fulfilledOrder = await call(base, `/orders/${order.data.data.id}`, {}, customer);
    assert.equal(fulfilledOrder.data.data.status, 'fulfilled');
    assert.equal(created[0].importFrom, '/tmp/ubuntu.img');
    assert.deepEqual(created[0].diskIoLimits, DEFAULT_DEDICATED_DISK_IO);
    const instances = await call(base, '/instances', {}, customer);
    assert.equal(instances.data.data.length, 1);
    const adminInstances = await call(base, '/admin/instances', {}, admin);
    assert.equal(adminInstances.data.data[0].pve.vmid, '200');
    assert.equal(adminInstances.data.data[0].networkMode, 'dedicated');
    assert.deepEqual(adminInstances.data.data[0].diskIoPolicy, DEFAULT_DEDICATED_DISK_IO);
    const legacyOrder = store.write(db => {
      const original = db.orders[0];
      const legacy = addRow(db, 'orders', {
        ...original, id: db.sequence + 1, status: 'pending', instanceIds: [], provisionResources: [], total: 1000,
        ddosPricingMode: undefined, optionMonthlyPrice: 200,
        options: { ...original.options, ddos: 20 },
        product: { ...original.product, addonPrices: { ...original.product.addonPrices, ddos: 20 } },
      });
      addRow(db, 'transactions', { orderId: legacy.id, userId: legacy.userId, type: legacy.type, amount: -legacy.total });
      return legacy;
    });
    assert.equal((await call(base, `/admin/orders/${legacyOrder.id}/pve-provision`, { method: 'POST', body: {} }, admin)).data.error.code, 'LEGACY_DDOS_REFUND_REQUIRED');
    const decisionPath = `/admin/orders/${legacyOrder.id}/decision`;
    assert.equal((await call(base, decisionPath, { method: 'POST', body: { action: 'fulfill' } }, admin)).data.error.code, 'LEGACY_DDOS_REFUND_REQUIRED');
    const refund = await call(base, decisionPath, { method: 'POST', body: { action: 'refund' } }, admin);
    assert.equal(refund.data.data.status, 'refunded');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});


test('checkout encrypts the template password, reserves attached disk space and passes both to PVE', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-cvm-checkout-'));
  const store = await createTestStore();
  const vault = new SecretVault('checkout-local-test-key-32-bytes');
  const password = 'Test-VM-Only_32!';
  let customerId, productId;
  store.write(db => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    const user = addUser(db, { email: 'user@example.test', name: 'User', password: 'customer-password-234' });
    customerId = user.id;
    user.balance = 20000;
    db.computeNodes.push(normalizeComputeNode({ id: 'checkout', name: 'Checkout', driverType: 'mock', enabled: true,
      autoProvision: false, capacity: { cpuBase: 8, memMbBase: 16384, diskGbBase: 200 },
      pve: { imageSources: 'Debian-12=template:9000' }, ikuai: { mode: 'mock', publicHost: '203.0.113.8', portRanges: '22000-22010' },
    }, null, { vault }));
    db.ipAddresses.push(normalizeIpEntry({ nodeId: 'checkout', poolType: 'nat', ip: '192.168.10.70', prefix: 24, gateway: '192.168.10.1' }));
    productId = addRow(db, 'products', { name: 'Checkout VM', kind: 'cloud', networkMode: 'nat', billingMode: 'fixed',
      nodeId: 'checkout', region: 'HK', family: 'General', stock: 5, active: true, monthlyPrice: 1000,
      cpu: 1, memory: 1, disk: 20, bandwidth: 100, traffic: 1000, images: ['Debian-12', 'Other'], addonPrices: { dataDisk: 500 },
    }).id;
  });
  const app = createApp({ store, vault, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const customer = {}, admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'customer-password-234' } }, customer);
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const catalog = await call(base, '/products?kind=cloud');
    assert.deepEqual(catalog.data.data[0].checkout, { passwordImages: ['Debian-12'], dataDiskImages: ['Debian-12'] });
    const config = { productId, months: 1, quantity: 1, image: 'Debian-12', options: { dataDisk: 100 } };
    const quote = body => call(base, '/quote', { method: 'POST', body });
    assert.equal((await quote({ ...config, image: 'Other' })).data.error.code, 'DATA_DISK_UNSUPPORTED');
    assert.equal((await quote({ ...config, quantity: 2 })).data.error.code, 'NODE_CAPACITY_INSUFFICIENT');
    const priced = await quote(config);
    assert.equal(priced.data.data.total, 1500);
    const buy = body => call(base, '/orders', { method: 'POST', body }, customer);
    const request = { ...config, quoteKey: priced.data.data.quoteKey, requestId: 'checkout-order-1234', initialPassword: password };
    assert.equal((await buy({ ...request, initialPassword: 'invalid' })).data.error.code, 'INVALID_VM_PASSWORD');
    const ordered = await buy(request);
    assert.equal(ordered.response.status, 200);
    const orderId = ordered.data.data.id;
    const encrypted = store.read().orderCredentials[orderId];
    assert.equal(vault.decrypt(encrypted), password);
    assert.doesNotMatch(JSON.stringify(ordered.data), /Test-VM-Only/);
    assert.ok(!JSON.stringify(ordered.data).includes(encrypted));
    assert.ok(!JSON.stringify(store.read().idempotency).includes(password));
    assert.equal((await buy(request)).data.data.id, orderId);
    assert.equal((await buy({ ...request, initialPassword: 'another-test-password' })).response.status, 409);
    assert.equal(store.read().users.find(row => row.id === customerId).balance, 18500);
    assert.equal(nodeCapacity(store.read(), 'checkout').used.diskGB, 120);
    assert.equal((await call(base, `/admin/orders/${orderId}/decision`, { method: 'POST', body: { action: 'fulfill' } }, admin)).response.status, 409);
    const queued = await call(base, `/admin/orders/${orderId}/pve-provision`, { method: 'POST', body: {} }, admin);
    assert.equal(queued.response.status, 200, JSON.stringify(queued.data));
    assert.equal(nodeCapacity(store.read(), 'checkout').used.diskGB, 120);
    const created = [];
    const handlers = createProvisionJobHandlers({ store, vault, env: {}, email: { enabled: false }, driverFactory: () => ({ nodeName: 'mock',
      nextVmId: async () => '504', create: async params => { created.push(params); return createNodeDriver(store.read().computeNodes[0], vault).create(params); }, start: async () => ({}),
    }), ikuaiFactory: () => ({ addDnat: async () => ({ id: 401 }) }) });
    const results = await runJobs(store, handlers);
    assert.equal(results[0].status, 'completed', results[0].error || '');
    assert.equal(created[0].password, password);
    assert.equal(created[0].templateVmid, '9000');
    assert.equal(created[0].diskGB, 20);
    assert.equal(created[0].dataDiskGB, 100);
    const delivered = store.read();
    assert.equal(vault.decrypt(delivered.instances[0].initialPasswordEnc), password);
    assert.equal(delivered.instances[0].options.dataDisk, 100);
    assert.equal(delivered.orderCredentials[orderId], undefined);
    assert.equal(nodeCapacity(delivered, 'checkout').used.diskGB, 120);
    const reinstalled = await call(base, `/instances/${delivered.instances[0].id}/reinstall`, { method: 'POST', body: {} }, customer);
    assert.equal(reinstalled.response.status, 200, JSON.stringify(reinstalled.data));
    assert.equal(reinstalled.data.data.options.dataDisk, 100);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('node-scoped provisioning keeps SSH NAT pending until the router confirms the original rule', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-node-provision-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  const app = createApp({ store, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] }, vault: new (await import('../src/vault.mjs')).SecretVault('test-vault-key-32-bytes-long-value') });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    await call(base, '/admin/compute-nodes', { method: 'POST', body: { id: 'hk-1', name: 'HK 1', driverType: 'mock', maxNatRulesPerInstance: 10, capacity: { cpuBase: 16, memMbBase: 32768, diskGbBase: 500 }, ikuai: { mode: 'mock', publicHost: '203.0.113.5', portRanges: '22000-22010' } } }, admin);
    await call(base, '/admin/network-bindings', { method: 'PUT', body: { nodeId: 'hk-1', natBridge: 'vmbr9', natType: 'linux-bridge', natVlanTag: 120 } }, admin);
    await call(base, '/admin/ip-addresses', { method: 'POST', body: { nodeId: 'hk-1', poolType: 'nat', addresses: '192.168.9.230', gateway: '192.168.9.1', prefix: 24 } }, admin);
    const product = await call(base, '/admin/products', { method: 'POST', body: { name: 'Node VM', kind: 'cloud', nodeId: 'hk-1', region: 'HK', family: 'General', monthlyPrice: 1000, stock: 1, cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 1000, images: ['Ubuntu'], maxSnapshots: 0, maxBackups: 0, active: true } }, admin);
    await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    const users = await call(base, '/admin/users', {}, admin);
    const customerId = users.data.data.find((row) => row.email === 'user@example.test').id;
    await call(base, `/admin/users/${customerId}/credit`, { method: 'POST', body: { amount: 1000, note: 'test', requestId: 'node-credit-1234' } }, admin);
    const order = await call(base, '/orders', { method: 'POST', body: { productId: product.data.data.id, months: 1, quantity: 1, image: 'Ubuntu', requestId: 'node-order-1234' } }, customer);
    const queued = await call(base, `/admin/orders/${order.data.data.id}/pve-provision`, { method: 'POST', body: { importFrom: '/tmp/ubuntu.img' } }, admin);
    assert.equal(queued.response.status, 200);
    const rules = [];
    let submissions = 0;
    const handlers = createProvisionJobHandlers({ store, vault: app.vault, ikuaiFactory: () => ({
      addDnat: async rule => {
        submissions += 1;
        rules.push({ ...rule, id: 401 });
        throw new Error('router response lost');
      },
      getDnatRules: async () => rules,
    }) });
    const jobs = await runJobs(store, { ...app.jobHandlers, instance_nat_sync: handlers.instance_nat_sync });
    assert.equal(jobs[0].status, 'completed', jobs[0].error);
    const queuedRule = store.read().natRules[0];
    assert.equal(queuedRule.status, 'failed');
    assert.equal(store.read().instances[0].natSyncStatus, 'failed');
    assert.equal(store.read().orders.find(row => row.id === order.data.data.id).status, 'fulfilled');
    store.write(db => { db.asyncJobs.find(job => job.id === queuedRule.natJobId).nextRunAt = new Date(0).toISOString(); });
    assert.equal((await runJobs(store, handlers))[0].status, 'completed');
    assert.equal(submissions, 1);
    assert.equal(store.read().natRules[0].id, queuedRule.id);
    assert.equal(store.read().natRules[0].ikuaiRuleId, 401);
    const instance = store.read().instances[0];
    assert.equal(instance.node, 'hk-1');
    assert.equal(instance.bridge, 'vmbr9');
    assert.equal(instance.ip, '192.168.9.230');
    assert.equal(instance.sshEndpoint, '203.0.113.5:22000');
    assert.equal(store.read().ipAddresses.find((row) => row.poolType === 'nat').status, 'allocated');
    assert.equal(store.read().natRules[0].automaticSsh, true);
    assert.equal(store.read().natRules[0].status, 'active');
    const natList = await call(base, `/instances/${instance.id}/nat-rules`, {}, customer);
    assert.equal(natList.response.status, 200);
    assert.equal(natList.data.data.rules.length, 1);
    assert.equal(natList.data.data.rules[0].automaticSsh, true);
    assert.equal(natList.data.data.rules[0].privatePort, 22);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('dedicated networkMode uses dedicatedBridge and public IP pool without creating iKuai NAT rules', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-dedicated-pve-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  const app = createApp({ store, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] }, vault: new (await import('../src/vault.mjs')).SecretVault('test-vault-key-32-bytes-long-value') });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    await call(base, '/admin/compute-nodes', { method: 'POST', body: { id: 'hk-dual', name: 'HK Dual', driverType: 'mock', capacity: { cpuBase: 16, memMbBase: 32768, diskGbBase: 500 }, ikuai: { mode: 'mock', publicHost: '203.0.113.5', portRanges: '22000-22010' } } }, admin);
    await call(base, '/admin/network-bindings', { method: 'PUT', body: { nodeId: 'hk-dual', dedicatedBridge: 'vmbr0', dedicatedType: 'linux-bridge', natBridge: 'vmbr1', natType: 'linux-bridge' } }, admin);
    await call(base, '/admin/ip-addresses', { method: 'POST', body: { nodeId: 'hk-dual', poolType: 'public', addresses: '203.0.113.88', gateway: '203.0.113.1', prefix: 24 } }, admin);
    const product = await call(base, '/admin/products', { method: 'POST', body: { name: 'Public VM', kind: 'cloud', nodeId: 'hk-dual', networkMode: 'dedicated', region: 'HK', family: 'General', monthlyPrice: 2000, stock: 1, cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 1000, images: ['Ubuntu'], maxSnapshots: 0, maxBackups: 0, active: true } }, admin);
    await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    const users = await call(base, '/admin/users', {}, admin);
    const customerId = users.data.data.find((row) => row.email === 'user@example.test').id;
    await call(base, `/admin/users/${customerId}/credit`, { method: 'POST', body: { amount: 2000, note: 'test', requestId: 'ded-credit-1234' } }, admin);
    const order = await call(base, '/orders', { method: 'POST', body: { productId: product.data.data.id, months: 1, quantity: 1, image: 'Ubuntu', requestId: 'ded-order-1234' } }, customer);
    const queued = await call(base, `/admin/orders/${order.data.data.id}/pve-provision`, { method: 'POST', body: { importFrom: '/tmp/ubuntu.img' } }, admin);
    assert.equal(queued.response.status, 200);
    const jobs = await runJobs(store, app.jobHandlers);
    assert.equal(jobs[0].status, 'completed');
    const instance = store.read().instances[0];
    assert.equal(instance.networkMode, 'dedicated');
    assert.equal(instance.bridge, 'vmbr0');
    assert.equal(instance.ip, '203.0.113.88');
    assert.equal(instance.sshEndpoint, '203.0.113.88:22');
    assert.equal(instance.initialUser, 'root');
    const creds = await call(base, `/instances/${instance.id}/credentials`, {}, customer);
    assert.equal(creds.data.data.username, 'root');
    assert.ok(creds.data.data.password.length >= 10);
    assert.equal(store.read().ipAddresses.find((row) => row.poolType === 'public').status, 'allocated');
    assert.equal(store.read().natRules.length, 0);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('node imageSources maps customer selected OS image to specific qcow2 path or template VMID', async () => {
  const { resolvePveImageSource, normalizeComputeNode } = await import('../src/node-management.mjs');
  const vault = new (await import('../src/vault.mjs')).SecretVault('test-vault-key-32-bytes-long-value');
  const node = normalizeComputeNode({
    id: 'hk-img', name: 'HK Images', driverType: 'pve',
    pve: {
      endpoint: 'https://192.168.9.100:8006',
      importFrom: '/var/lib/vz/template/iso/fallback.img',
      imageSources: 'Ubuntu-22.04=/var/lib/vz/template/iso/jammy.img\nDebian-12=/var/lib/vz/template/iso/debian-12.qcow2\nRocky-*=template:9003',
    },
    pveToken: 'root@pam!auto=secret',
  }, null, { vault });
  assert.deepEqual(resolvePveImageSource({ image: 'Debian-12', node }), { importFrom: '/var/lib/vz/template/iso/debian-12.qcow2', templateVmid: undefined });
  assert.deepEqual(resolvePveImageSource({ image: 'Rocky-9', node }), { importFrom: '', templateVmid: '9003' });
  assert.deepEqual(resolvePveImageSource({ image: 'Alpine-3.20', node }), { importFrom: '/var/lib/vz/template/iso/fallback.img', templateVmid: undefined });
});

test('NAT VM with IPv6 option attaches dual NICs (net0=NAT iKuai + net1=public IPv6) and configures ipconfig0+ipconfig1', async () => {
  const { PveDriver } = await import('../src/compute/pve-driver.mjs');
  const root = await mkdtemp(join(tmpdir(), 'idc-nat-ipv6-'));
  const store = await createTestStore();
  const vault = new SecretVault('nat-ipv6-test-vault-key-32bytes');
  const configuredBodies = [];
  const createdBodies = [];
  const { PveClient } = await import('../src/compute/pve-client.mjs');
  const fakeClient = Object.assign(new PveClient({ endpoint: 'https://192.0.2.9:8006', apiToken: 'root@pam!t=sec', tlsVerify: false }), {
    nextVmId: async () => '310',
    qemu: async () => [{ vmid: 9001, template: 1 }],
    cloneVm: async (_node, templateVmid, body) => {
      assert.equal(templateVmid, '9001');
      createdBodies.push(body); return 'UPID:pve:1';
    },
    waitForTask: async () => ({ status: 'stopped', exitstatus: 'OK' }),
    vmConfig: async () => ({
      net2: 'virtio=AA:BB:CC:DD:EE:02,bridge=vmbr1,rate=6.25', ipconfig2: 'ip=10.0.0.8/24',
      scsi0: 'local-lvm:vm-310-disk-0,size=10G', description: createdBodies[0]?.description, ...configuredBodies[0],
    }),
    resizeDisk: async () => 'UPID:pve:2',
    configureVm: async (_node, _vmid, body) => { configuredBodies.push(body); return 'UPID:pve:3'; },
    startVm: async () => 'UPID:pve:4',
    vmStatus: async () => ({ status: 'running' }),
  });

  store.write((db) => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    const customer = addUser(db, { email: 'cust@example.test', name: 'Cust', password: 'cust-password-1234', role: 'customer' });
    customer.balance = 50000;
    const node = normalizeComputeNode({
      id: 'pve-dual', name: 'PVE Dual NIC', driverType: 'pve', enabled: true,
      pve: { endpoint: 'https://192.0.2.9:8006', nodeName: 'pve', storage: 'local-lvm', bridge: 'vmbr1', tlsVerify: false, imageSources: { 'Ubuntu-22.04': 'template:9001' } },
      pveToken: 'root@pam!t=sec',
      ikuai: { mode: 'mock', endpoint: 'https://192.0.2.1', publicHost: '203.0.113.50', portRanges: '22000-22010' },
    }, null, { vault });
    db.computeNodes.push(node);
    db.nodeNetworkBindings.push({
      nodeId: 'pve-dual',
      natBridge: 'vmbr1', natType: 'linux-bridge', natVlanTag: null,
      dedicatedBridge: 'vmbr0', dedicatedType: 'linux-bridge', dedicatedVlanTag: null,
      ipv6Bridge: 'vmbr0', ipv6Type: 'linux-bridge', ipv6VlanTag: 100, ipv6Mode: 'pool',
    });
    db.ipAddresses.push(
      normalizeIpEntry({ nodeId: 'pve-dual', poolType: 'nat', ip: '192.168.10.50', gateway: '192.168.10.1', prefix: 24 }),
      normalizeIpEntry({ nodeId: 'pve-dual', poolType: 'ipv6', ip: '240e:100::50', gateway: '240e:100::1', prefix: 64 }),
    );
    addRow(db, 'products', {
      name: 'NAT+IPv6 KVM', kind: 'cloud', region: 'HK', family: 'NAT', billingMode: 'fixed',
      nodeId: 'pve-dual', networkMode: 'nat', monthlyPrice: 1000, stock: 10,
      cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 1000, images: ['Ubuntu-22.04'], active: true,
      addonPrices: { dataDisk: 0, ipv4: 0, ddos: 0 }, resources: {}, revision: 0,
    });
    addRow(db, 'orders', {
      userId: customer.id, productId: db.products[0].id, type: '新订单', status: 'pending',
      months: 1, quantity: 1, image: 'Ubuntu-22.04', monthlyPrice: 1000, total: 1000,
      options: { dataDisk: 0, ipv4: 1, ipv6: 1, ddos: 10, securityGroup: false, discountCode: '' },
      product: structuredClone(db.products[0]),
    });
  });

  const driver = new PveDriver({ nodeId: 'pve-dual', nodeName: 'pve', storage: 'local-lvm', bridge: 'vmbr1', client: fakeClient });
  const handlers = createProvisionJobHandlers({
    store,
    vault,
    email: { enabled: false, configured: false },
    driverFactory: () => driver,
    ikuaiFactory: () => ({ addDnat: async () => ({ id: 901 }), deleteDnat: async () => ({}) }),
  });
  enqueueJob(store, {
    type: 'provision_instance', targetType: 'order', targetId: String(store.read().orders[0].id),
    payload: { orderId: store.read().orders[0].id, index: 0, quantity: 1, nodeId: 'pve-dual' },
  });
  const res = await runJobs(store, handlers);
  assert.equal(res[0].status, 'completed', res[0].error || '');

  assert.equal(configuredBodies.length, 1);
  assert.match(configuredBodies[0].net0, /bridge=vmbr1/);
  assert.match(configuredBodies[0].scsi0, /mbps_wr=50/);
  assert.match(configuredBodies[0].net1, /bridge=vmbr0/);
  assert.match(configuredBodies[0].net1, /tag=100/);
  assert.match(configuredBodies[0].net0, /,rate=6\.25$/);
  assert.match(configuredBodies[0].net1, /,rate=6\.25$/);
  assert.equal(configuredBodies[0].net2, 'virtio=AA:BB:CC:DD:EE:02,bridge=vmbr1');
  assert.equal(configuredBodies[0].ipconfig0, 'ip=192.168.10.50/24,gw=192.168.10.1');
  assert.equal(configuredBodies[0].ipconfig1, 'ip6=240e:100::50/64,gw6=240e:100::1');

  const inst = store.read().instances[0];
  assert.deepEqual(inst.diskIoPolicy, DEFAULT_NAT_DISK_IO);
  assert.equal(inst.dualNic, true);
  assert.equal(inst.bridge, 'vmbr1');
  assert.equal(inst.bridge1, 'vmbr0');
  assert.equal(inst.ipv4, '192.168.10.50');
  assert.equal(inst.ipv6, '240e:100::50');
  assert.deepEqual(inst.ipv6Addresses, ['240e:100::50']);

  await rm(root, { recursive: true, force: true });
});
