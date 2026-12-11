import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';
import { runLifecycle } from '../src/lifecycle.mjs';

async function call(base, path, options = {}, state = {}) {
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

test('deferred orders lock stock, pay or cancel cleanly and expire after timeout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-unpaid-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  const app = createApp({ store, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const product = await call(base, '/admin/products', { method: 'POST', body: { name: 'Deferred VM', kind: 'cloud', region: 'HK', family: 'General', monthlyPrice: 1000, stock: 3, cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 1000, images: ['Ubuntu'], maxNatRules: 0, maxSnapshots: 0, maxBackups: 0, active: true } }, admin);
    await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    const users = await call(base, '/admin/users', {}, admin);
    const customerId = users.data.data.find((row) => row.email === 'user@example.test').id;
    await call(base, `/admin/users/${customerId}/credit`, { method: 'POST', body: { amount: 2000, note: 'test', requestId: 'unpaid-credit-1234' } }, admin);
    const first = await call(base, '/orders', { method: 'POST', body: { productId: product.data.data.id, months: 1, quantity: 1, image: 'Ubuntu', deferPayment: true, requestId: 'unpaid-order-1234' } }, customer);
    assert.equal(first.data.data.status, 'unpaid');
    assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, 2000);
    const paid = await call(base, `/orders/${first.data.data.id}/pay`, { method: 'POST', body: {} }, customer);
    assert.equal(paid.data.data.status, 'pending');
    assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, 1000);
    const second = await call(base, '/orders', { method: 'POST', body: { productId: product.data.data.id, months: 1, quantity: 1, image: 'Ubuntu', deferPayment: true, requestId: 'unpaid-order-5678' } }, customer);
    await call(base, `/orders/${second.data.data.id}/cancel`, { method: 'POST', body: {} }, customer);
    assert.equal(store.read().products[0].stock, 2);
    const third = await call(base, '/orders', { method: 'POST', body: { productId: product.data.data.id, months: 1, quantity: 1, image: 'Ubuntu', deferPayment: true, requestId: 'unpaid-order-9012' } }, customer);
    const productId = product.data.data.id;
    for (const stock of [100000, 99999]) {
      const edit = await call(base, `/admin/products/${productId}`, { method: 'PATCH', body: { stock } }, admin);
      assert.equal(edit.response.status, 409);
      const upsert = await call(base, '/admin/products/import', {
        method: 'POST', body: { mode: 'upsert', products: [{ id: productId, stock }] },
      }, admin);
      assert.equal(upsert.response.status, 409);
    }
    const edit = await call(base, `/admin/products/${productId}`, { method: 'PATCH', body: { stock: 99998 } }, admin);
    assert.equal(edit.response.status, 200, JSON.stringify(edit.data));
    store.write(db => { db.orders.find(row => row.id === first.data.data.id).status = 'provisioning'; });
    const whileProvisioning = await call(base, `/admin/products/${productId}`, { method: 'PATCH', body: { stock: 99999 } }, admin);
    assert.equal(whileProvisioning.response.status, 409);
    const importingWhileProvisioning = await call(base, '/admin/products/import', {
      method: 'POST', body: { mode: 'upsert', products: [{ id: productId, stock: 99999 }] },
    }, admin);
    assert.equal(importingWhileProvisioning.response.status, 409);
    store.write(db => { db.orders.find((row) => row.id === third.data.data.id).lockedUntil = new Date(Date.now() - 1000).toISOString(); });
    const lifecycle = runLifecycle(store);
    assert.equal(lifecycle.expiredOrders, 1);
    assert.equal(store.read().orders.find((row) => row.id === third.data.data.id).status, 'cancelled');
    assert.equal(store.read().products[0].stock, 99999);
    const refunded = await call(base, `/admin/orders/${first.data.data.id}/decision`, { method: 'POST', body: { action: 'refund' } }, admin);
    assert.equal(refunded.response.status, 200, JSON.stringify(refunded.data));
    assert.equal(store.read().products[0].stock, 100000);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
