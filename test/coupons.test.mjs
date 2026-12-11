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

async function call(base, path, options = {}, state = {}) {
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

test('admin can create, update and delete coupons with uniqueness', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-coupons-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const app = createApp({ store, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const created = await call(base, '/admin/coupons', { method: 'POST', body: { code: 'SAVE10', discountType: 'percent', discountValue: 10, minAmount: 1000, maxUses: 10, enabled: true } }, admin);
    assert.equal(created.data.data.code, 'SAVE10');
    const duplicate = await call(base, '/admin/coupons', { method: 'POST', body: { code: 'SAVE10', discountType: 'percent', discountValue: 20, enabled: true } }, admin);
    assert.equal(duplicate.response.status, 409);
    const updated = await call(base, '/admin/coupons/' + created.data.data.id, { method: 'PATCH', body: { discountValue: 20 } }, admin);
    assert.equal(updated.data.data.discountValue, 20);
    const deleted = await call(base, '/admin/coupons/' + created.data.data.id, { method: 'DELETE' }, admin);
    assert.equal(deleted.data.data.id, created.data.data.id);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('coupon discounts order total and refund restores usage', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-coupon-order-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  const app = createApp({ store, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const product = await call(base, '/admin/products', { method: 'POST', body: { name: 'Coupon VM', kind: 'cloud', region: 'HK', family: 'General', monthlyPrice: 1000, stock: 1, cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 1000, images: ['Ubuntu'], maxNatRules: 0, maxSnapshots: 0, maxBackups: 0, active: true } }, admin);
    const coupon = await call(base, '/admin/coupons', { method: 'POST', body: { code: 'SAVE10', discountType: 'percent', discountValue: 10, minAmount: 0, maxUses: 1, enabled: true } }, admin);
    await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    const users = await call(base, '/admin/users', {}, admin);
    const customerId = users.data.data.find((row) => row.email === 'user@example.test').id;
    await call(base, `/admin/users/${customerId}/credit`, { method: 'POST', body: { amount: 1000, note: 'test', requestId: 'coupon-credit-1234' } }, admin);
    const order = await call(base, '/orders', { method: 'POST', body: { productId: product.data.data.id, months: 1, quantity: 1, image: 'Ubuntu', options: { discountCode: 'SAVE10' }, requestId: 'coupon-order-1234' } }, customer);
    assert.equal(order.data.data.total, 900);
    assert.equal(order.data.data.couponId, coupon.data.data.id);
    let list = await call(base, '/admin/coupons', {}, admin);
    assert.equal(list.data.data.coupons[0].usedCount, 1);
    await call(base, `/admin/orders/${order.data.data.id}/decision`, { method: 'POST', body: { action: 'refund' } }, admin);
    list = await call(base, '/admin/coupons', {}, admin);
    assert.equal(list.data.data.coupons[0].usedCount, 0);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
