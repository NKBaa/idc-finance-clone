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
import { SecretVault } from '../src/vault.mjs';

async function call(base, path, options = {}, state = {}) {
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

test('realname data is encrypted, masked and manually reviewed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-realname-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  const vault = new SecretVault('test-vault-key-32-bytes-long-value');
  const app = createApp({ store, vault, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const customerLogin = await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    const customerId = customerLogin.data.data.user.id;
    const submitted = await call(base, '/account/realname', { method: 'POST', body: { type: 'id_card', name: '张三', idNumber: '110101199001011234' } }, customer);
    assert.equal(submitted.response.status, 200);
    assert.equal(submitted.data.data.status, 'pending');
    assert.equal(submitted.data.data.maskedName, '张*');
    assert.equal(submitted.data.data.maskedIdNumber, '110********1234');
    const user = store.read().users.find(row => row.id === customerId);
    assert.ok(user.realnameDataEnc);
    assert.equal(user.realnameDataEnc.includes('110101199001011234'), false);
    assert.equal(JSON.stringify(await call(base, '/account', {}, customer)).includes('110101199001011234'), false);
    const adminList = await call(base, '/admin/realnames', {}, admin);
    assert.equal(adminList.data.data.length, 1);
    assert.equal(adminList.data.data[0].maskedIdNumber, '110********1234');
    const approved = await call(base, `/admin/realnames/${customerId}`, { method: 'PATCH', body: { action: 'approve' } }, admin);
    assert.equal(approved.data.data.status, 'approved');
    assert.equal((await call(base, '/account/realname', {}, customer)).data.data.status, 'approved');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});


test('external identity provider task can be created and queried', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-realname-external-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  const identity = {
    enabled: true,
    safeInfo: () => ({ enabled: true, required: false, provider: 'mock', configured: true }),
    initialize: async ({ realName }) => ({ certifyId: 'task-1', provider: 'mock', maskedName: realName[0] + '*', verifyUrl: 'https://verify.example.test' }),
    query: async () => ({ status: 'passed', message: '实名认证已通过' }),
  };
  const app = createApp({ store, identity, vault: new SecretVault('test-vault-key-32-bytes-long-value'), pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    const started = await call(base, '/account/realname/verify', { method: 'POST', body: { name: '张三', idNumber: '110101199001011234' } }, customer);
    assert.equal(started.data.data.certifyId, 'task-1');
    assert.equal((await call(base, '/account/realname', {}, customer)).data.data.identity.provider, 'mock');
    const queried = await call(base, '/account/realname/verify/query', { method: 'POST', body: {} }, customer);
    assert.equal(queried.data.data.status, 'passed');
    assert.equal((await call(base, '/account/realname', {}, customer)).data.data.status, 'approved');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});


test('IDENTITY_REQUIRED blocks orders until realname is approved', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-realname-gate-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  const app = createApp({ store, vault: new SecretVault('test-vault-key-32-bytes-long-value'), pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const previous = process.env.IDENTITY_REQUIRED;
  try {
    const admin = {}, customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const product = await call(base, '/admin/products', { method: 'POST', body: { name: 'Gate VM', kind: 'cloud', region: 'HK', family: 'Gate', monthlyPrice: 1000, stock: 1, cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 1000, images: ['Ubuntu'], maxNatRules: 0, maxSnapshots: 0, maxBackups: 0, active: true } }, admin);
    await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    const users = await call(base, '/admin/users', {}, admin);
    const customerId = users.data.data.find(row => row.email === 'user@example.test').id;
    await call(base, `/admin/users/${customerId}/credit`, { method: 'POST', body: { amount: 1000, note: 'test', requestId: 'realname-gate-credit' } }, admin);
    process.env.IDENTITY_REQUIRED = '1';
    const blocked = await call(base, '/orders', { method: 'POST', body: { productId: product.data.data.id, months: 1, quantity: 1, image: 'Ubuntu', requestId: 'realname-gate-order' } }, customer);
    assert.equal(blocked.response.status, 409);
    assert.equal(blocked.data.error.code, 'REALNAME_REQUIRED');
  } finally {
    if (previous === undefined) delete process.env.IDENTITY_REQUIRED; else process.env.IDENTITY_REQUIRED = previous;
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
