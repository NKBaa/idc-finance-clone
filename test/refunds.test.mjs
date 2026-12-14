import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { PveDriver } from '../src/compute/pve-driver.mjs';
import { runJobs } from '../src/jobs.mjs';
import { processLifecycleActions } from '../src/lifecycle.mjs';
import { openDatabase } from '../src/db/index.mjs';
import { createDatabaseStateStore } from '../src/db/state-store.mjs';
import { BILLING_MONTH, calculateServiceRefund, refundNodeFingerprint, settleServiceRefund } from '../src/refunds.mjs';
import { ipv6RemovalBilling, renewalIpv6MonthlyCents } from '../src/ipv6-billing.mjs';
import { addRow, addUser, createEmptyState } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';

const stamp = time => new Date(time).toISOString();
const halfMonth = BILLING_MONTH / 2;
const localProduct = { id: 1, name: 'Demo', kind: 'cloud', monthlyPrice: 2000, stock: 2, active: true };

function seedPeriods(db, timestamp, userId = 1, count = 2) {
  db.products.push(localProduct);
  const order = addRow(db, 'orders', {
    userId, type: '新订单', status: 'fulfilled', productId: localProduct.id, product: localProduct,
    months: 1, quantity: count, total: count * 2000, payment: '钱包', instanceIds: [],
  });
  const instances = Array.from({ length: count }, (_, index) => addRow(db, 'instances', {
    userId, orderId: order.id, productId: localProduct.id, product: localProduct,
    kind: 'cloud', status: 'active', autoRenew: true,
    serviceStartedAt: stamp(timestamp - halfMonth), expiresAt: stamp(timestamp + halfMonth),
    pve: { nodeId: 'direct', vmid: String(120 + index), identity: 'refund-fixture-' + index },
  }));
  order.instanceIds = instances.map(row => row.id);
  const renewal = addRow(db, 'orders', {
    userId, type: '续费订单', status: 'fulfilled', productId: localProduct.id, product: localProduct,
    months: 1, quantity: 1, total: 1500, payment: '钱包', instanceIds: [instances[0].id],
    createdAt: stamp(timestamp - 1000),
    servicePeriod: { startAt: stamp(timestamp + halfMonth), endAt: stamp(timestamp + halfMonth + BILLING_MONTH) },
  });
  instances[0].expiresAt = renewal.servicePeriod.endAt;
  for (const row of [order, renewal]) addRow(db, 'transactions', {
    orderId: row.id, userId, type: row.type, amount: -row.total,
  });
  return { order, renewal, instances };
}

async function web(t, store, options = {}) {
  const app = createApp({ store, secureCookie: false, email: { enabled: false, configured: false }, ...options });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function request(path, state = {}, method = 'GET', body, expected = 200) {
    const headers = body ? { 'content-type': 'application/json' } : {};
    if (state.cookie) headers.cookie = state.cookie;
    if (state.csrf) headers['x-csrf-token'] = state.csrf;
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
      method, headers, body: JSON.stringify(body),
    });
    const payload = await res.json();
    assert.equal(res.status, expected, `${method} ${path}: ${JSON.stringify(payload)}`);
    const cookie = res.headers.get('set-cookie');
    if (cookie) state.cookie = cookie.split(';')[0];
    if (payload.data?.csrf) state.csrf = payload.data.csrf;
    return payload.data ?? payload.error;
  }
  return { app, request };
}

test('a multi-instance purchase allocates actual payment, and a future renewal refunds in full', () => {
  const db = createEmptyState();
  db.users.push({ id: 1, balance: 0 });
  const time = Date.UTC(2026, 11, 8);
  const { order, renewal, instances } = seedPeriods(db, time);
  order.total += 3;
  db.transactions.find(row => row.orderId === order.id).amount = -order.total;
  assert.deepEqual(calculateServiceRefund(db, order, time).entries.map(line => [line.orderId, line.items.map(item => item.amount)]),
    [[order.id, [1001, 1000]], [renewal.id, [1500]]]);
  assert.equal(calculateServiceRefund(db, renewal, time).amount, 2501);
  instances[1].deletionLocked = true;
  const protectedPlan = calculateServiceRefund(db, order, time);
  assert.equal(protectedPlan.eligible, false);
  assert.match(protectedPlan.reason, /销毁保护/);
  delete instances[1].deletionLocked;
  const oldKey = calculateServiceRefund(db, renewal, time).key;
  renewal.total -= 1;
  db.transactions.find(row => row.orderId === renewal.id).amount = -renewal.total;
  assert.notEqual(calculateServiceRefund(db, renewal, time).key, oldKey);
  delete renewal.servicePeriod;
  assert.equal(calculateServiceRefund(db, renewal, time).amount, 2500, 'legacy date can be reconstructed');
  const paidUntil = instances[0].expiresAt;
  instances[0].adminExtendedUntil = instances[0].expiresAt = stamp(Date.parse(paidUntil) + halfMonth);
  assert.equal(calculateServiceRefund(db, renewal, time).amount, 2500, 'a free extension adds no refundable amount');
  instances[0].expiresAt = stamp(time + BILLING_MONTH);
  assert.equal(calculateServiceRefund(db, renewal, time).eligible, false);
});

test('whole-server refund excludes IPv6 charges already refunded on removal', () => {
  const db = createEmptyState();
  db.users.push({ id: 1, balance: 200 });
  const time = Date.UTC(2026, 11, 8);
  const { order, renewal, instances: [instance] } = seedPeriods(db, time, 1, 1);
  Object.assign(order, { options: { ipv6: 1 }, product: { ...localProduct, addonPrices: { ipv6: 300 } },
    monthlyPrice: 2000, discount: 400 });
  instance.monthlyPrice = 2000;
  renewal.ipv6MonthlyCents = 200;
  assert.equal(renewalIpv6MonthlyCents(db, instance), 250);
  const { refundCents, monthlyDelta, offsets } = ipv6RemovalBilling(db, instance, time);
  assert.equal(monthlyDelta, 250);
  assert.equal(refundCents, 325);
  instance.ipv6RefundOffsets = offsets;
  instance.ipv6RemovedAt = stamp(time);
  assert.equal(renewalIpv6MonthlyCents(db, instance), 0);
  assert.equal(ipv6RemovalBilling(db, instance, time).refundCents, 0);
  assert.equal(calculateServiceRefund(db, renewal, time).amount + refundCents, 2500);
});

test('multi-instance settlement waits for every confirmed deletion and can retry a blocked wallet credit', () => {
  const db = createEmptyState();
  const owner = { id: 1, balance: 0 };
  db.users.push(owner);
  const time = Date.UTC(2026, 11, 8);
  const { order, renewal, instances } = seedPeriods(db, time);
  const plan = calculateServiceRefund(db, order, time);
  Object.assign(order, { refundPlan: plan, refundStatus: 'processing' });
  Object.assign(instances[0], { status: 'deleted', refundOrderId: order.id });
  assert.equal(settleServiceRefund(db, order), false);
  Object.assign(instances[1], { status: 'deleted', refundOrderId: order.id });
  owner.balance = Number.MAX_SAFE_INTEGER;
  assert.equal(settleServiceRefund(db, order), false);
  assert.equal(order.refundNeedsReview, true);
  assert.equal(db.transactions.filter(row => row.type === '退款').length, 0);
  owner.balance = 0;
  assert.equal(settleServiceRefund(db, order), true);
  assert.equal(settleServiceRefund(db, order), false);
  assert.equal(order.refundNeedsReview, undefined);
  assert.equal(owner.balance, 3500);
  assert.equal(renewal.status, 'refunded');
});

test('SQLite refund survives a lost destroy response and posts each original bill once', async t => {
  const root = await mkdtemp(join(tmpdir(), 'idc-refund-'));
  const file = join(root, 'state.sqlite');
  let db = await openDatabase({ driver: 'sqlite', file });
  let store = await createDatabaseStateStore({ db });
  t.after(async () => { await store.close(); await rm(root, { recursive: true, force: true }); });
  const buyer = store.write(next => addUser(next, { email: 'buyer@example.test', name: 'Buyer', password: 'buyer-password-123' }));
  const staff = store.write(next => addUser(next, { email: 'staff@example.test', name: 'Staff', password: 'staff-password-123', role: 'admin' }));
  const { order, renewal, instances } = store.write(next => seedPeriods(next, Date.now() + 60000, buyer.id));
  const target = instances[0], vmid = target.pve.vmid, events = [];
  let vmState = 'running', vmTag = 'different-vm', lost = true;
  const driver = {
    nodeName: 'test-node',
    config: async () => {
      if (vmState === 'deleted') throw Object.assign(new Error(`Configuration file 'nodes/test-node/qemu-server/${vmid}.conf' does not exist`), { status: 500, code: 'PVE_HTTP_ERROR' });
      return { description: 'idc-instance:' + vmTag };
    },
    status: async () => ({ status: vmState }),
    stop: async () => { events.push('stop'); vmState = 'stopped'; },
    destroy: async () => {
      assert.equal(vmState, 'stopped');
      events.push('destroy');
      vmState = 'deleted';
      if (lost) { lost = false; throw new Error('test: response lost after destroy'); }
    },
  };
  store.write(next => {
    next.ipAddresses.push({ id: 'test-ip', instanceId: target.id, status: 'allocated', poolType: 'nat', ip: '192.0.2.1' });
    next.instanceSnapshots.push({ instanceId: target.id, snapName: 'original' });
  });
  const { request } = await web(t, store, { directPve: driver });
  const client = {}, operator = {};
  await request('/login', client, 'POST', { email: buyer.email, password: 'buyer-password-123' });
  await request('/login', operator, 'POST', { email: staff.email, password: 'staff-password-123' });
  const refundPath = '/orders/' + renewal.id + '/refund';
  const quote = (await request('/orders/' + renewal.id, client)).refundQuote;
  assert.equal(quote.kind, 'prorated');
  assert.equal(quote.amount, 2500);
  await request(refundPath, client, 'POST', { quoteKey: 'stale' }, 409);
  await request(refundPath, client, 'POST', { quoteKey: quote.key }, 409);
  assert.deepEqual(events, []);
  vmTag = target.pve.identity;
  const accepted = await request(refundPath, client, 'POST', { quoteKey: quote.key });
  assert.equal(accepted.refundStatus, 'processing');
  assert.equal((await request('/orders/' + order.id, client)).refundStatus, 'processing');
  assert.equal((await request(refundPath, client, 'POST', { quoteKey: quote.key })).refundStatus, 'processing');
  await request('/instances/' + target.id + '/renew', client, 'POST', { months: 1, requestId: 'renew-while-refunding' }, 409);
  await request('/instances/' + target.id + '/power', client, 'POST', { action: 'start' }, 409);
  await request('/admin/pve/vms/direct/' + vmid + '/power', operator, 'POST', { action: 'start' }, 409);
  assert.equal(store.read().asyncJobs.filter(job => job.targetType === 'order_refund').length, 1);
  const cleanupBackups = async (_id, reason) => { assert.equal(reason, 'refund_destroy'); events.push('backups'); };
  const process = () => processLifecycleActions(store, { driverFor: () => driver, cleanupBackups });
  driver.nodeName = 'another-node';
  assert.equal((await process())[0].status, 'failed');
  assert.deepEqual(events, []);
  driver.nodeName = 'test-node';
  assert.equal((await process())[0].status, 'failed');
  assert.equal((await request('/orders/' + renewal.id, client)).refundDelayed, true);
  assert.equal(store.read().users.find(row => row.id === buyer.id).balance, 0);
  assert.deepEqual(events, ['stop', 'backups', 'destroy']);

  await store.close();
  db = await openDatabase({ driver: 'sqlite', file });
  store = await createDatabaseStateStore({ db });
  assert.equal((await process())[0].status, 'completed');
  await process();
  assert.deepEqual(events, ['stop', 'backups', 'destroy', 'backups']);
  const state = store.read();
  assert.equal(state.instances.find(row => row.id === target.id).status, 'deleted');
  assert.equal(state.instances.find(row => row.id === instances[1].id).status, 'active');
  assert.equal(state.ipAddresses[0].status, 'cooldown');
  assert.equal(state.instanceSnapshots.length, 0);
  assert.equal(state.orders.find(row => row.id === order.id).status, 'fulfilled');
  assert.equal(state.orders.find(row => row.id === renewal.id).status, 'refunded');
  assert.equal(state.users.find(row => row.id === buyer.id).balance, 2500);
  assert.deepEqual(state.transactions.filter(row => row.type === '退款').map(row => [row.orderId, row.amount]),
    [[renewal.id, 1500], [order.id, 1000]]);
  assert.equal(calculateServiceRefund(state, state.orders.find(row => row.id === order.id), Date.now()).eligible, true);
});

test('a customer can terminate a multi-instance purchase one server at a time and recover stock once per server', async t => {
  const store = await createTestStore();
  const buyer = store.write(db => addUser(db, { email: 'individual@example.test', name: 'Buyer', password: 'buyer-password-123' }));
  const { order, instances } = store.write(db => {
    const seeded = seedPeriods(db, Date.now() + 60000, buyer.id);
    db.products[db.products.indexOf(localProduct)] = { ...localProduct, resources: { cpu: { stock: 0 } } };
    seeded.order.resourceReservation = { cpu: 4 };
    return seeded;
  });
  const vms = new Map(instances.map(instance => [instance.pve.vmid, { status: 'running', identity: instance.pve.identity }]));
  const driver = {
    nodeName: 'test-node',
    config: async vmid => {
      const vm = vms.get(vmid);
      if (vm) return { description: 'idc-instance:' + vm.identity };
      throw Object.assign(new Error('VM not found'), { status: 404, code: 'VM_NOT_FOUND' });
    },
    status: async vmid => ({ status: vms.get(vmid).status }),
    stop: async vmid => { vms.get(vmid).status = 'stopped'; },
    destroy: async vmid => { vms.delete(vmid); },
  };
  const { request } = await web(t, store, { directPve: driver });
  const client = {};
  await request('/login', client, 'POST', { email: buyer.email, password: 'buyer-password-123' });
  for (const [index, instance] of instances.entries()) {
    const path = `/instances/${instance.id}/termination`;
    const quote = await request(path, client);
    assert.equal(quote.eligible, true);
    assert.deepEqual(quote.instanceIds, [instance.id]);
    assert.equal((await request(path, client, 'POST', { quoteKey: quote.key })).refundStatus, 'processing');
    assert.equal((await request(path, client, 'POST', { quoteKey: quote.key })).refundStatus, 'processing');
    await processLifecycleActions(store, { driverFor: () => driver });
    await processLifecycleActions(store, { driverFor: () => driver });
    assert.equal(vms.size, instances.length - index - 1);
    assert.equal((await request(path, client, 'POST', { quoteKey: quote.key })).refundStatus, 'completed');
    const state = store.read();
    const product = state.products.find(row => row.id === order.productId);
    assert.equal(product.stock, localProduct.stock + index + 1);
    assert.equal(product.resources.cpu.stock, 2 * (index + 1));
  }
  const state = store.read();
  assert.equal(state.orders.find(row => row.id === order.id).status, 'refunded');
  assert.equal(state.transactions.filter(row => row.type === '退款').length, 3);
  assert.equal(state.users.find(row => row.id === buyer.id).balance, 3500);
});

test('retired upstream routes and queued jobs cannot execute, and historical charges stay intact', async t => {
  const root = await mkdtemp(join(tmpdir(), 'idc-legacy-finance-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await createTestStore();
  const staff = store.write(next => addUser(next, { email: 'staff@example.test', name: 'Staff', password: 'staff-password-123', role: 'admin' }));
  const { legacy, ddos, oldJob } = store.write(db => {
    const product = { ...localProduct, providerId: 'retired-provider', providerProductCode: '76' };
    db.products.push(product);
    const draft = { userId: staff.id, type: '新订单', status: 'pending', productId: product.id, product, total: 2000,
      payment: '钱包', months: 1, quantity: 1, instanceIds: [] };
    const legacy = addRow(db, 'orders', draft);
    const ddos = addRow(db, 'orders', { ...draft, product: { ...localProduct, addonPrices: { ddos: 20 } },
      optionMonthlyPrice: 200, options: { ddos: 20 }, productId: 2 });
    const oldJob = addRow(db, 'asyncJobs', { type: 'provision_upstream_order', targetType: 'order',
      targetId: String(legacy.id), status: 'running', payload: { orderId: legacy.id }, attempts: 1 });
    return { legacy, ddos, oldJob };
  });
  const { app, request } = await web(t, store);
  const operator = {};
  await request('/login', operator, 'POST', { email: staff.email, password: 'staff-password-123' });
  assert.equal(app.jobHandlers.provision_upstream_order, undefined);
  assert.equal(store.read().asyncJobs.find(row => row.id === oldJob.id).status, 'cancelled');
  assert.deepEqual(await runJobs(store, app.jobHandlers), []);
  assert.deepEqual(await request('/products'), []);
  assert.equal((await request('/availability-status')).providers, undefined);
  await request('/admin/providers', operator, 'GET', undefined, 404);
  await request('/admin/orders/' + legacy.id + '/upstream-provision', operator, 'POST', {}, 404);
  await request('/admin/orders/' + legacy.id + '/upstream-reconcile', operator, 'POST', {}, 404);
  await request('/admin/jobs/' + oldJob.id + '/retry', operator, 'POST', {}, 409);
  await request('/admin/orders/' + legacy.id + '/pve-provision', operator, 'POST', {}, 409);
  assert.equal((await request('/orders/' + legacy.id, operator)).canRefundToWallet, false);
  assert.equal((await request('/orders/' + ddos.id, operator)).legacyDdosRefundRequired, true);
  await request('/orders/' + ddos.id + '/refund', operator, 'POST', {}, 409);
  assert.equal(store.read().orders.find(row => row.id === ddos.id).total, ddos.total);
});


function seedProcessing(store, driverFor, count = 1) {
  return store.write(db => {
    const buyer = addUser(db, { email: 'buyer@example.test', name: 'Buyer', password: 'buyer-password-123' });
    const timestamp = Date.now();
    const seeded = seedPeriods(db, timestamp, buyer.id, count);
    const plan = calculateServiceRefund(db, seeded.order, timestamp);
    Object.assign(seeded.order, { refundStatus: 'processing', refundPlan: plan });
    for (const instance of seeded.instances) {
      Object.assign(instance, { lifecycleAction: 'refund_destroy', refundOrderId: seeded.order.id,
        refundNodeFingerprint: refundNodeFingerprint(driverFor(instance)) });
    }
    db.ipAddresses.push({ id: 'fixture-ip', instanceId: seeded.instances[0].id, status: 'allocated', poolType: 'nat', ip: '192.0.2.1' });
    return seeded;
  });
}

test('refund never trusts a generic PVE 404, invalid delete reply, incomplete task, or a migrated VM', async t => {
  const root = await mkdtemp(join(tmpdir(), 'idc-refund-pve-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let mode, existing = true;
  const emulator = createServer((req, res) => {
    const path = new URL(req.url, 'http://fixture').pathname;
    const json = (data, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    const missing = vmid => {
      res.statusCode = 500;
      res.statusMessage = "Configuration file 'nodes/test-node/qemu-server/" + vmid + ".conf' does not exist";
      json({ data: null }, 500);
    };
    if (path.endsWith('/config')) {
      if (mode === 'gateway404') return json({ message: 'QEMU route not found' }, 404);
      if (mode === 'different-vmid') return missing(121);
      if (!existing) return missing(120);
      return json({ data: { description: 'idc-instance:refund-fixture-0' } });
    }
    if (path.endsWith('/status/current')) return json({ data: { status: 'stopped' } });
    if (path.endsWith('/qemu/120') && req.method === 'DELETE') {
      if (mode === 'html') return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>');
      if (['migrated', 'success'].includes(mode)) existing = false;
      return json({ data: 'UPID:test-node:12:3:4:qmdestroy:120:root@pam:' });
    }
    if (path.includes('/tasks/')) return json({ data: mode === 'no-exit' ? { status: 'stopped' } : { status: 'stopped', exitstatus: 'OK' } });
    if (path.endsWith('/cluster/nextid')) {
      assert.equal(new URL(req.url, 'http://fixture').searchParams.get('vmid'), '120');
      return mode === 'migrated' ? json({ message: 'VM 120 already exists' }, 500) : json({ data: '120' });
    }
    return json({ message: 'unexpected test endpoint' }, 404);
  });
  emulator.listen(0, '127.0.0.1');
  await once(emulator, 'listening');
  t.after(() => new Promise(resolve => emulator.close(resolve)));
  const driver = new PveDriver({ endpoint: 'http://127.0.0.1:' + emulator.address().port, nodeName: 'test-node', apiToken: 'fixture' });
  const driverFor = () => driver;
  const store = await createTestStore();
  const { order, instances } = seedProcessing(store, driverFor);
  for (mode of ['gateway404', 'different-vmid', 'html', 'no-exit', 'still-present', 'migrated']) {
    assert.equal((await processLifecycleActions(store, { driverFor }))[0].status, 'failed', mode);
    const db = store.read();
    assert.equal(db.orders.find(row => row.id === order.id).refundStatus, 'processing', mode);
    assert.equal(db.instances.find(row => row.id === instances[0].id).status, 'active', mode);
    assert.equal(db.ipAddresses[0].status, 'allocated', mode);
    assert.equal(db.transactions.filter(row => row.type === '退款').length, 0, mode);
  }
  mode = 'success';
  existing = true;
  assert.equal((await processLifecycleActions(store, { driverFor }))[0].status, 'completed');
  assert.equal(store.read().orders.find(row => row.id === order.id).refundStatus, 'completed');
});

test('all targets stop before cleanup, and a partial group deletion can resume', async t => {
  const root = await mkdtemp(join(tmpdir(), 'idc-refund-group-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await createTestStore();
  const vmStates = new Map([['120', 'running'], ['121', 'running']]);
  const events = [];
  const driver = {
    nodeId: 'test-node',
    async config(vmid) {
      if (!vmStates.has(vmid)) throw Object.assign(new Error('VM missing'), { status: 404, code: 'VM_NOT_FOUND' });
      return { description: 'idc-instance:refund-fixture-' + (Number(vmid) - 120) };
    },
    async status(vmid) { return { status: vmStates.get(vmid) }; },
    async stop(vmid) { vmStates.set(vmid, 'stopped'); events.push('stop:' + vmid); },
    async destroy(vmid) { vmStates.delete(vmid); events.push('destroy:' + vmid); },
  };
  const driverFor = () => driver;
  const { order, instances } = seedProcessing(store, driverFor, 2);
  let failCleanup = true;
  const cleanupBackups = async id => {
    assert.equal(vmStates.get('121'), 'stopped');
    if (id === instances[0].id) {
      assert.equal(vmStates.get('120'), 'stopped');
      assert.deepEqual([...events].sort(), ['stop:120', 'stop:121']);
    } else if (failCleanup) {
      return { errors: [{ message: 'fixture cleanup failed' }] };
    }
  };
  const run = () => processLifecycleActions(store, { driverFor, cleanupBackups });
  assert.deepEqual((await run()).map(row => row.status), ['completed', 'failed']);
  assert.equal(store.read().orders.find(row => row.id === order.id).refundStatus, 'processing');
  assert.equal(store.read().transactions.filter(row => row.type === '退款').length, 0);
  failCleanup = false;
  assert.deepEqual((await run()).map(row => row.status), ['completed']);
  assert.deepEqual(events.slice(-2), ['destroy:120', 'destroy:121']);
  assert.equal(store.read().orders.find(row => row.id === order.id).refundStatus, 'completed');
});

test('historical defense refunds are authorized, bounded by net fees, and idempotent', async t => {
  const root = await mkdtemp(join(tmpdir(), 'idc-ddos-refund-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await createTestStore();
  const { buyer, staff, order, uncertain, adminOrder } = store.write(db => {
    const buyer = addUser(db, { email: 'buyer@example.test', password: 'buyer-password-123' });
    const staff = addUser(db, { email: 'staff@example.test', password: 'staff-password-123', role: 'admin' });
    const adminOwner = addUser(db, { email: 'owner@example.test', password: 'owner-password-123', role: 'admin' });
    const { order, renewal, instances } = seedPeriods(db, Date.now(), buyer.id);
    const product = { ...order.product, addonPrices: { ddos: 20 } };
    Object.assign(order, { product, options: { ddos: 20 }, monthlyPrice: 2150, optionMonthlyPrice: 200, discount: 50, total: 4300 });
    db.transactions.find(row => row.orderId === order.id).amount = -order.total;
    Object.assign(renewal, { product, options: { ddos: 20 } });
    const { id: originalId, ...snapshot } = order;
    const adminOrder = addRow(db, 'orders', { ...snapshot, userId: adminOwner.id, instanceIds: [] });
    assert.notEqual(adminOrder.id, originalId);
    addRow(db, 'transactions', { orderId: adminOrder.id, userId: adminOwner.id, type: order.type, amount: -order.total });
    assert.equal(instances[0].status, 'active');
    return { buyer, staff, order, uncertain: renewal, adminOrder };
  });
  const { request } = await web(t, store);
  const client = {}, operator = {};
  await request('/login', client, 'POST', { email: buyer.email, password: 'buyer-password-123' });
  await request('/login', operator, 'POST', { email: staff.email, password: 'staff-password-123' });
  const path = id => '/admin/orders/' + id + '/manual-ddos-refund';
  const payload = { amount: 150, note: '核对历史防护费用', requestId: 'historical-refund-1' };
  const adminOrders = await request('/admin/orders', operator);
  assert.equal(adminOrders.find(row => row.id === order.id).legacyDdosRefundMax, 390);
  assert.equal(adminOrders.find(row => row.id === uncertain.id).canRefundLegacyDdos, false);
  assert.equal((await request('/orders/' + uncertain.id + '/refund', client, 'POST', {}, 409)).code, 'LEGACY_DDOS_REFUND_REQUIRED');
  await request(path(order.id), client, 'POST', payload, 403);
  assert.equal(adminOrders.find(row => row.id === adminOrder.id).canRefundLegacyDdos, true);
  await request(path(adminOrder.id), operator, 'POST', { ...payload, requestId: 'admin-order-refund-1' });
  await request(path(uncertain.id), operator, 'POST', payload, 409);
  await request(path(order.id), operator, 'POST', { ...payload, amount: 391 }, 409);
  const first = await request(path(order.id), operator, 'POST', payload);
  assert.equal((await request(path(order.id), operator, 'POST', payload)).transaction.id, first.transaction.id);
  await request(path(order.id), operator, 'POST', { ...payload, amount: 149 }, 409);
  await request(path(order.id), operator, 'POST', { ...payload, amount: 241, requestId: 'historical-refund-2' }, 409);
  await request(path(order.id), operator, 'POST', { ...payload, amount: 240, requestId: 'historical-refund-2' });
  const db = store.read();
  assert.equal(db.users.find(row => row.id === buyer.id).balance, 390);
  assert.equal(db.users.find(row => row.id === adminOrder.userId).balance, 150);
  assert.equal(db.transactions.filter(row => row.type === '退款').length, 3);
  assert.equal(db.orders.find(row => row.id === order.id).status, 'fulfilled');
  assert.equal(db.orders.find(row => row.id === order.id).total, order.total);
  assert.ok(db.instances.every(row => row.status === 'active'));
});
