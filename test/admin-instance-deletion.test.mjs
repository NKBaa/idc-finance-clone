import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';

async function fixture(t) {
  const store = await createTestStore();
  const ids = store.write(db => {
    addUser(db, { email: 'admin@delete.test', name: 'Admin', password: 'delete-password-123', role: 'admin' });
    const owner = addUser(db, { email: 'owner@delete.test', name: 'Owner', password: 'delete-password-123' });
    const product = addRow(db, 'products', { name: 'Plan', kind: 'cloud', stock: 0 });
    const order = addRow(db, 'orders', { userId: owner.id, productId: product.id, type: '新订单', status: 'fulfilled',
      payment: '钱包', quantity: 1, instanceIds: [], total: 1000 });
    const instance = addRow(db, 'instances', { userId: owner.id, orderId: order.id, productId: product.id, product,
      name: 'Ledger VM', kind: 'cloud', status: 'active', node: 'direct', autoRenew: true, autoTrafficPurchase: true,
      pve: { nodeId: 'direct', node: 'pve', vmid: '106', identity: 'ledger-vm' } });
    order.instanceIds = [instance.id];
    db.computeNodes.push({ id: 'router', driverType: 'mock', ikuai: { mode: 'mock' } });
    db.ipAddresses.push({ id: 'address', nodeId: 'direct', ip: '192.168.9.20', poolType: 'nat', status: 'allocated', instanceId: instance.id, orderId: order.id });
    db.natRules.push({ id: 'nat', nodeId: 'router', instanceId: instance.id, publicPort: 22001, privatePort: 22,
      privateIp: '192.168.9.20', wanInterface: 'wan1', protocol: 'tcp', status: 'active' });
    db.instanceSnapshots.push({ id: 900, instanceId: instance.id, snapName: 'before' });
    return { instance: instance.id, owner: owner.id, product: product.id, order: order.id };
  });
  const state = { present: true, running: true, description: 'idc-instance:ledger-vm', readError: null, deleteError: null, beforeDelete: null };
  const calls = [];
  const directPve = {
    nodeName: 'pve',
    config: async () => {
      if (state.readError) throw state.readError;
      if (!state.present) throw Object.assign(new Error('VM not found'), { status: 404, code: 'VM_NOT_FOUND' });
      return { description: state.description };
    },
    status: async () => ({ status: state.running ? 'running' : 'stopped' }),
    stop: async () => { calls.push('stop'); state.running = false; },
    destroy: async (vmid, options) => {
      assert.equal(vmid, '106');
      assert.deepEqual(options, { removeProtection: true });
      calls.push('destroy');
      await state.beforeDelete?.();
      if (state.deleteError) throw state.deleteError;
      state.present = false;
    },
    confirmVmAbsent: async () => { calls.push('confirm-absent'); assert.equal(state.present, false); },
  };
  const server = createServer(createApp({ store, directPve, bootstrapAdmin: false,
    epay: { options: { enabled: false } }, email: { enabled: false, configured: false } }));
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  async function request(path, session, method = 'GET', body, expected = 200) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1' + path, {
      method, headers: { ...(session.cookie && { cookie: session.cookie }), ...(session.csrf && { 'x-csrf-token': session.csrf }),
        ...(body !== undefined && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const payload = await response.json();
    assert.equal(response.status, expected, method + ' ' + path + ' ' + JSON.stringify(payload));
    if (response.headers.get('set-cookie')) session.cookie = response.headers.get('set-cookie').split(';')[0];
    if (payload.data?.csrf) session.csrf = payload.data.csrf;
    return payload.data ?? payload.error;
  }
  const admin = {}, owner = {};
  for (const [session, name] of [[admin, 'admin'], [owner, 'owner']]) {
    await request('/login', session, 'POST', { email: name + '@delete.test', password: 'delete-password-123' });
  }
  return { store, ids, state, calls, request, admin, owner, path: '/admin/instances/' + ids.instance + '/destroy' };
}

test('ledger deletion destroys the VM, releases resources and preserves order references across retries', async t => {
  const env = await fixture(t);
  const { store, ids, request, admin, owner, path, state, calls } = env;
  await request(path, owner, 'POST', {}, 403);
  await request(path, { cookie: admin.cookie }, 'POST', {}, 403);
  await request(path, admin, 'POST', { force: 'true' }, 400);
  assert.deepEqual(calls, []);
  assert.equal((await request('/admin/instances', admin)).find(row => row.id === ids.instance).canDestroy, true);
  const originalOrder = structuredClone(store.read().orders[0]);
  const result = await request(path, admin, 'POST', {});
  assert.equal(result.id, ids.instance);
  assert.equal(result.vmid, '106');
  assert.equal(state.present, false);
  assert.deepEqual(calls, ['stop', 'destroy']);
  const deleted = store.read().instances.find(row => row.id === ids.instance);
  assert.equal(deleted.status, 'deleted');
  assert.ok(deleted.recordRemovedAt);
  assert.equal(deleted.autoRenew, false);
  assert.equal(deleted.autoTrafficPurchase, false);
  assert.equal(store.read().natRules.length, 0);
  assert.equal(store.read().instanceSnapshots.length, 0);
  assert.equal(store.read().ipAddresses[0].instanceId, null);
  assert.equal(store.read().products[0].stock, 1);
  assert.deepEqual(store.read().orders[0], originalOrder);
  assert.ok(!(await request('/admin/instances', admin)).some(row => row.id === ids.instance));
  state.present = true;
  state.description = 'idc-instance:replacement';
  await request(path, admin, 'POST', { force: true });
  assert.deepEqual(calls, ['stop', 'destroy']);
  assert.equal(state.present, true);
  assert.equal(store.read().products[0].stock, 1);
});

test('forced ledger deletion clears locks and pending changes and cancels queued operations', async t => {
  const { store, ids, request, admin, path } = await fixture(t);
  store.write(db => Object.assign(db.instances[0], { deletionLocked: true, pendingBillingChange: {}, pendingNetworkChange: {} }));
  assert.equal((await request(path, admin, 'POST', {}, 409)).code, 'VM_DELETION_LOCKED');
  store.write(db => {
    db.asyncJobs.push({ id: 901, type: 'snapshot_create', targetType: 'instance', targetId: String(ids.instance), status: 'pending' });
    db.ipChanges.push({ id: 902, instanceId: ids.instance, status: 'pending' });
    db.transfers.push({ id: 903, instanceId: ids.instance, status: 'pending' });
  });
  await request(path, admin, 'POST', { force: true });
  const db = store.read();
  assert.equal(db.instances[0].deletionLocked, false);
  assert.equal(db.instances[0].pendingBillingChange, undefined);
  assert.equal(db.instances[0].pendingNetworkChange, undefined);
  assert.equal(db.asyncJobs[0].status, 'cancelled');
  assert.equal(db.ipChanges[0].status, 'cancelled');
  assert.equal(db.transfers[0].status, 'cancelled');
});

test('forced ledger deletion reconciles a confirmed absent VM', async t => {
  const { store, state, calls, request, admin, path } = await fixture(t);
  state.present = false;
  await request(path, admin, 'POST', {}, 404);
  assert.equal(store.read().instances[0].status, 'active');
  await request(path, admin, 'POST', { force: true });
  assert.deepEqual(calls, ['confirm-absent']);
  assert.equal(store.read().instances[0].status, 'deleted');
});

for (const scenario of ['identity-changed', 'node-unavailable', 'running-job', 'transfer', 'refund', 'provisioning']) {
  test('forced ledger deletion verifies the target and coordinates ' + scenario, async t => {
    const { store, ids, state, calls, request, admin, path } = await fixture(t);
    if (scenario === 'identity-changed') state.description = 'idc-instance:another-vm';
    if (scenario === 'node-unavailable') state.readError = Object.assign(new Error('Node unavailable'), { status: 503, code: 'PVE_UNAVAILABLE' });
    store.write(db => {
      if (scenario === 'running-job') db.asyncJobs.push({ id: 901, type: 'instance_reinstall', targetType: 'instance', targetId: String(ids.instance), status: 'running' });
      if (scenario === 'transfer') db.instances[0].lifecycleAction = 'transfer_reprovision';
      if (scenario === 'refund') db.orders[0].refundStatus = 'processing';
      if (scenario === 'provisioning') db.asyncJobs.push({ id: 902, type: 'provision_instance', targetType: 'order', targetId: String(ids.order), status: 'running' });
    });
    await request(path, admin, 'POST', { force: true }, scenario === 'node-unavailable' ? 503 : 409);
    assert.deepEqual(calls, []);
    assert.equal(store.read().instances[0].status, 'active');
    assert.equal(store.read().ipAddresses[0].status, 'allocated');
  });
}

test('failed ledger deletion retains the entry and a retry finishes after remote deletion', async t => {
  const { store, state, request, admin, path } = await fixture(t);
  state.deleteError = Object.assign(new Error('PVE delete failed'), { status: 502, code: 'PVE_TASK_FAILED' });
  await request(path, admin, 'POST', { force: true }, 502);
  assert.equal(store.read().instances[0].status, 'active');
  assert.equal(store.read().instances[0].recordRemovedAt, undefined);
  assert.equal(store.read().ipAddresses[0].status, 'allocated');
  state.present = false;
  await request(path, admin, 'POST', { force: true });
  assert.equal(store.read().instances[0].status, 'deleted');
});

test('an instance without a VM can be deleted from the ledger', async t => {
  const { store, calls, request, admin, path } = await fixture(t);
  store.write(db => { delete db.instances[0].pve; });
  await request(path, admin, 'POST', {});
  assert.deepEqual(calls, []);
  assert.equal(store.read().instances[0].status, 'deleted');
  assert.ok(store.read().instances[0].recordRemovedAt);
});

test('concurrent ledger deletions perform one remote deletion', async t => {
  const { store, state, calls, request, admin, path } = await fixture(t);
  let release, started;
  const entered = new Promise(resolve => { started = resolve; });
  const waiting = new Promise(resolve => { release = resolve; });
  state.beforeDelete = async () => { started(); await waiting; };
  const first = request(path, admin, 'POST', { force: true });
  await entered;
  try { await request(path, admin, 'POST', { force: true }, 409); }
  finally { release(); }
  await first;
  assert.deepEqual(calls, ['stop', 'destroy']);
  assert.equal(store.read().products[0].stock, 1);
});
