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

async function startApp(options) {
  const root = await mkdtemp(join(tmpdir(), 'idc-proxy-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  const app = createApp({ store, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] }, ...options });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { root, server, base: `http://127.0.0.1:${server.address().port}` };
}

test('trusted HTTPS reverse proxy sets Secure session cookies and accepts forwarded origin', async () => {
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

test('untrusted proxy rejects mismatched HTTPS Origin', async () => {
  const env = await startApp({});
  try {
    const customer = {};
    await call(env.base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    const rejected = await call(env.base, '/account', { method: 'PATCH', headers: { origin: 'https://idc.example.com', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'idc.example.com' }, body: { name: 'Rejected' } }, customer);
    assert.equal(rejected.response.status, 403);
  } finally { env.server.close(); await rm(env.root, { recursive: true, force: true }); }
});
