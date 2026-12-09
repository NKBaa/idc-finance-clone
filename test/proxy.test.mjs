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

async function startApp(options, { seedCustomer = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'idc-proxy-'));
  const store = await createTestStore();
  if (seedCustomer) store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  const app = createApp({ store, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] }, ...options });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { root, server, base: `http://127.0.0.1:${server.address().port}` };
}

test('HTTPS deployment sets Secure session cookies', async () => {
  const env = await startApp({ secureCookie: true, trustProxy: true });
  try {
    const customer = {};
    const login = await call(env.base, '/login', { method: 'POST', headers: { origin: 'https://idc.example.com', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'idc.example.com' }, body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    assert.equal(login.response.status, 200);
    assert.match(login.response.headers.get('set-cookie') || '', /; Secure(?:;|$)/);
    const updated = await call(env.base, '/account', { method: 'PATCH', headers: { origin: 'https://idc.example.com', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'idc.example.com' }, body: { name: 'Proxy User' } }, customer);
    assert.equal(updated.response.status, 200);
    assert.equal(updated.data.data.name, 'Proxy User');
  } finally { env.server.close(); await rm(env.root, { recursive: true, force: true }); }
});

test('writes without Fetch Metadata accept a proxy origin that matches the forwarded host and ignore the scheme', async () => {
  const env = await startApp({ secureCookie: false, trustProxy: true });
  try {
    const customer = {};
    await call(env.base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    const updated = await call(env.base, '/account', { method: 'PATCH', headers: { origin: 'https://idc.example.com', 'x-forwarded-host': 'idc.example.com' }, body: { name: 'Proxy User' } }, customer);
    assert.equal(updated.response.status, 200);
    assert.equal(updated.data.data.name, 'Proxy User');
  } finally { env.server.close(); await rm(env.root, { recursive: true, force: true }); }
});
test('writes without Fetch Metadata reject an Origin whose host differs from the request host', async t => {
  const env = await startApp({ secureCookie: false, trustProxy: false });
  t.after(async () => { env.server.close(); await rm(env.root, { recursive: true, force: true }); });
  const customer = {};
  await call(env.base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
  for (const origin of ['https://evil.example.com', 'null', 'https://idc.example.com:8443']) {
    const rejected = await call(env.base, '/account', { method: 'PATCH', headers: { origin }, body: { name: 'Attacker' } }, customer);
    assert.equal(rejected.response.status, 403, origin);
    assert.equal(rejected.data.error.code, 'FORBIDDEN', origin);
  }
  const unchanged = await call(env.base, '/session', {}, customer);
  assert.equal(unchanged.data.data.user.name, 'User');
});

test('browser same-origin login and initial password change work through a proxy without origin configuration', async t => {
  const env = await startApp({ bootstrapAdmin: true, secureCookie: false, trustProxy: false }, { seedCustomer: false });
  t.after(async () => { env.server.close(); await rm(env.root, { recursive: true, force: true }); });
  const state = {};
  const headers = { origin: 'https://idc.example.com', 'sec-fetch-site': 'same-origin' };
  const login = await call(env.base, '/login', { method: 'POST', headers, body: { account: 'admin', password: 'admin' } }, state);
  assert.equal(login.response.status, 200);
  assert.equal(login.data.data.user.mustChangePassword, true);

  const change = await call(env.base, '/account/password', { method: 'POST', headers, body: { currentPassword: 'admin', password: 'new-admin-password-123' } }, state);
  assert.equal(change.response.status, 200);
  assert.equal(change.data.data.user.mustChangePassword, false);
});

test('browser writes from a different origin are rejected by Fetch Metadata', async t => {
  const env = await startApp({});
  t.after(async () => { env.server.close(); await rm(env.root, { recursive: true, force: true }); });
  for (const fetchSite of ['cross-site', 'same-site']) {
    const rejected = await call(env.base, '/login', {
      method: 'POST', headers: { origin: env.base, 'sec-fetch-site': fetchSite }, body: { email: 'user@example.test', password: 'user-password-123' }
    });
    assert.equal(rejected.response.status, 403);
    assert.equal(rejected.data.error.code, 'FORBIDDEN');
  }
});
