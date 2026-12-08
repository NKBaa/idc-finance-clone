import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp, createProductionApp } from '../server.mjs';
import { addUser } from '../src/store.mjs';
import { createTestStore, openTestDatabaseStore } from './test-store.mjs';

async function tempDb(t) {
  const dir = await mkdtemp(join(tmpdir(), 'idc-test-admin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function serve(store, bootstrapAdmin = true, handler = createApp({ store, bootstrapAdmin, secureCookie: false })) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  return {
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
    async request(path, { method = 'GET', body, auth, csrf = auth?.csrf, status = 200, code } = {}) {
      const headers = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (csrf) headers['X-CSRF-Token'] = csrf;
      if (auth?.cookie) headers.Cookie = auth.cookie;
      const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const payload = await response.json();
      assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(payload.error || {})}`);
      if (code) assert.equal(payload.error.code, code);
      return { ...payload.data, cookie: response.headers.get('Set-Cookie')?.split(';')[0], data: payload.data };
    }
  };
}

const initial = { email: 'admin', password: 'admin' };
const login = (app, body = initial, options = {}) => app.request('/login', { method: 'POST', body, ...options });
const changedPassword = 'changed-on-first-login-123';
const change = (app, auth, options = {}) => app.request('/account/password', {
  method: 'POST', body: { currentPassword: 'admin', password: changedPassword }, auth, ...options
});

test('existing administrators and explicit bootstrap opt-out keep working', async () => {
  const store = await createTestStore();
  const off = await serve(store, false);
  try {
    await login(off, initial, { status: 401 });
    await off.request('/register', { method: 'POST', body: { ...initial, name: '客户' }, status: 400 });
    await off.request('/register', { method: 'POST', body: { email: 'user@example.test', name: '客户', password: 'admin' }, status: 400 });
    assert.equal(store.read().users.length, 0);
  } finally { await off.close(); }
  store.write(db => addUser(db, { email: 'old@example.test', name: '旧管理员', password: 'original-admin-123', role: 'admin' }));
  const app = await serve(store);
  try {
    await login(app, initial, { status: 401 });
    const admin = await login(app, { email: 'old@example.test', password: 'original-admin-123' });
    assert.equal(admin.user.mustChangePassword, false);
    await app.request('/admin/products', { auth: admin });
    assert.equal(store.read().users.length, 1);
  } finally { await app.close(); }
});

test('production startup initializes credentials in a fresh database and preserves them across restarts', async t => {
  const dir = await tempDb(t);
  const env = { DB_DRIVER: 'sqlite', DB_FILE: join(dir, 'db.sqlite'), VAULT_KEY_FILE: join(dir, 'vault.key'), IDC_BOOTSTRAP_ADMIN: undefined };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  function setEnv(settings) {
    for (const [key, value] of Object.entries(settings)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  setEnv(env);
  try {
    for (const fresh of [true, false]) {
      const production = await createProductionApp({ secureCookie: true });
      try {
        assert.equal(production.store.read().users.length, 1);
        assert.equal(production.store.read().initialAdminCreated, true);
        assert.equal(production.store.read().users[0].mustChangePassword, fresh);
        const app = await serve(production.store, undefined, production);
        try {
          if (fresh) {
            const admin = await login(app);
            await app.request('/admin/users', { auth: admin, status: 403, code: 'PASSWORD_CHANGE_REQUIRED' });
            await change(app, admin);
          } else {
            await login(app, initial, { status: 401, code: 'INVALID_CREDENTIALS' });
            await login(app, { ...initial, password: changedPassword });
          }
        } finally { await app.close(); }
      } finally { await production.store.close(); }
    }
  } finally { setEnv(previous); }
});

test('initial session can only inspect the session, change its password or log out', async t => {
  const file = join(await tempDb(t), 'db.sqlite');
  const store = await openTestDatabaseStore(file);
  const app = await serve(store);
  try {
    assert.deepEqual((await app.request('/products')).data, []);
    const initialDb = store.read();
    assert.equal(initialDb.initialAdminCreated, true);
    assert.equal(initialDb.users.length, 1);
    assert.notEqual(initialDb.users[0].passwordHash, initial.password);
    const admin = await login(app);
    assert.deepEqual(admin.user, { id: initialDb.users[0].id, username: 'admin', name: '平台管理员', role: 'admin', mustChangePassword: true });
    assert.deepEqual((await app.request('/session', { auth: admin })).user, admin.user);
    for (const path of ['/admin/products', '/admin/users', '/account', '/products', '/wallet']) {
      await app.request(path, { auth: admin, status: 403, code: 'PASSWORD_CHANGE_REQUIRED' });
    }
    await app.request('/admin/products', { method: 'POST', auth: admin, body: {}, status: 403, code: 'PASSWORD_CHANGE_REQUIRED' });
    await login(app, initial, { auth: admin, status: 403, code: 'PASSWORD_CHANGE_REQUIRED' });
    await change(app, admin, { csrf: null, status: 403, code: 'CSRF_REQUIRED' });
    await change(app, admin, { body: { currentPassword: 'incorrect-pass-123', password: changedPassword }, status: 403, code: 'FORBIDDEN' });
    await change(app, admin, { body: { currentPassword: 'admin', password: 'admin' }, status: 400, code: 'INVALID_INPUT' });
    assert.equal((await app.request('/session', { auth: admin })).user.mustChangePassword, true);
    await app.request('/logout', { method: 'POST', body: {}, auth: admin, csrf: null, status: 403, code: 'CSRF_REQUIRED' });
    await app.request('/logout', { method: 'POST', body: {}, auth: admin });
    assert.equal((await app.request('/session', { auth: admin })).user, null);

    const first = await login(app);
    const second = await login(app);
    const changed = await change(app, first);
    assert.equal(changed.user.mustChangePassword, false);
    assert.notEqual(changed.cookie, first.cookie);
    assert.notEqual(changed.csrf, first.csrf);
    for (const old of [first, second]) {
      assert.equal((await app.request('/session', { auth: old })).user, null);
      await app.request('/admin/products', { auth: old, status: 401, code: 'AUTH_REQUIRED' });
    }
    assert.deepEqual((await app.request('/admin/products', { auth: changed })).data, []);
    await login(app, initial, { status: 401, code: 'INVALID_CREDENTIALS' });
  } finally { await app.close(); await store.close(); }

  const reopened = await openTestDatabaseStore(file);
  const restarted = await serve(reopened);
  try {
    await login(restarted, initial, { status: 401 });
    const admin = await login(restarted, { ...initial, password: changedPassword });
    assert.equal(admin.user.mustChangePassword, false);
    await restarted.request('/admin/users', { auth: admin });
    assert.equal(reopened.read().users.length, 1);
  } finally { await restarted.close(); await reopened.close(); }
});

test('customers can register or set a unique username while keeping email login', async () => {
  const app = await serve(await createTestStore());
  try {
    const password = 'customer-secret-123';
    const email = 'user@example.test';
    const register = (email, username, options = {}) => app.request('/register', {
      method: 'POST', body: { email, name: '客户', password, ...(username === undefined ? {} : { username }) }, ...options
    });
    const customer = await register(email, ' Test_User-1 ');
    assert.equal(customer.user.username, 'test_user-1');
    assert.equal(customer.user.mustChangePassword, false);
    assert.equal((await login(app, { account: ' TEST_USER-1 ', password })).user.id, customer.user.id);
    assert.equal((await login(app, { account: 'USER@example.test', password })).user.id, customer.user.id);
    assert.equal((await login(app, { email, password })).user.id, customer.user.id);
    await login(app, { account: 'test_user-1', password: 'wrong-password-123' }, { status: 401 });
    await login(app, { account: 'test_user-1', password: 'admin' }, { status: 400 });
    await app.request('/admin/products', { auth: customer, status: 403 });
    await register('duplicate@example.test', 'TEST_USER-1', { status: 409, code: 'CONFLICT' });
    await register('reserved@example.test', 'ADMIN', { status: 409, code: 'CONFLICT' });
    await register('invalid@example.test', 'fake@example.test', { status: 400, code: 'INVALID_INPUT' });
    await register('invalid@example.test', 'Kate', { status: 400, code: 'INVALID_INPUT' });

    const legacy = await register('old@example.test');
    assert.equal(legacy.user.username, undefined);
    const update = (username, options = {}) => app.request('/account', {
      method: 'PATCH', body: { username }, auth: legacy, ...options
    });
    await update('test_user-1', { status: 409 });
    await update('new.name', { csrf: null, status: 403, code: 'CSRF_REQUIRED' });
    assert.equal((await update('NEW.Name')).data.username, 'new.name');
    assert.equal((await update('new.name')).data.username, 'new.name');
    assert.equal((await login(app, { account: 'new.name', password })).user.id, legacy.user.id);
    await update('changed.name');
    await login(app, { account: 'new.name', password }, { status: 401 });
    assert.equal((await login(app, { account: 'changed.name', password })).user.id, legacy.user.id);
    assert.equal((await login(app, { account: 'old@example.test', password })).user.id, legacy.user.id);
  } finally { await app.close(); }
});
