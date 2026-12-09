import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { createLoginGuard, loginPolicy } from '../src/login-guard.mjs';
import { normalizeAuthSettings } from '../src/auth-settings.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';

const MINUTE = 60000;

test('login guard locks an identifier after the configured failures and forgets it afterwards', () => {
  let time = 0;
  const guard = createLoginGuard({ now: () => time });
  const policy = loginPolicy(normalizeAuthSettings({ loginMaxFailures: 3, loginWindowMinutes: 10, loginLockMinutes: 5 }));
  assert.deepEqual(policy, { maxFailures: 3, windowMs: 10 * MINUTE, lockMs: 5 * MINUTE });
  for (let attempt = 1; attempt < 3; attempt += 1) assert.equal(guard.recordFailure('user:alice', policy), 0);
  assert.equal(guard.recordFailure('user:alice', policy), 5 * MINUTE);
  assert.equal(guard.lockedFor('user:alice', policy), 300);
  assert.equal(guard.lockedFor('user:bob', policy), 0, 'other identifiers are not affected');

  // 锁定结束后重新计数：再错一次不应立刻再次锁定。
  time = 5 * MINUTE;
  assert.equal(guard.lockedFor('user:alice', policy), 0);
  assert.equal(guard.recordFailure('user:alice', policy), 0);

  // 成功登录后清零。
  guard.recordFailure('user:alice', policy);
  guard.reset('user:alice');
  assert.equal(guard.lockedFor('user:alice', policy), 0);
  assert.equal(guard.recordFailure('user:alice', policy), 0);
  assert.equal(guard.recordFailure('user:alice', policy), 0);
  assert.equal(guard.recordFailure('user:alice', policy), 10 * MINUTE, 'locks again from the current time');
  guard.reset('user:alice');

  // 超过统计窗口后重新计数。
  time = 30 * MINUTE;
  for (let attempt = 1; attempt < 3; attempt += 1) assert.equal(guard.recordFailure('user:carol', policy), 0);
  time = 41 * MINUTE;
  assert.equal(guard.recordFailure('user:carol', policy), 0);

  // 策略关闭时不锁定。
  const off = loginPolicy(normalizeAuthSettings({ loginMaxFailures: 0 }));
  for (let attempt = 0; attempt < 20; attempt += 1) assert.equal(guard.recordFailure('user:dave', off), 0);
  assert.equal(guard.lockedFor('user:dave', off), 0);
});

test('invalid login policy values fall back to safe bounds', () => {
  const policy = loginPolicy(normalizeAuthSettings({ loginMaxFailures: -5, loginWindowMinutes: 'abc', loginLockMinutes: 999999 }));
  assert.deepEqual(policy, { maxFailures: 5, windowMs: 15 * MINUTE, lockMs: 10080 * MINUTE });
});

test('password login is blocked while locked, the owner is emailed and admins can relax the policy', async t => {
  const store = await createTestStore();
  let userId;
  store.write(db => {
    const user = addUser(db, { email: 'alice@example.test', name: 'Alice', username: 'alice', password: 'correct-password-123' });
    user.emailVerifiedAt = new Date().toISOString();
    userId = user.id;
    addUser(db, { username: 'root', name: 'Root', password: 'admin-password-123', role: 'admin' });
    const order = addRow(db, 'orders', { userId, type: '新订单', status: 'fulfilled', productId: 1, product: { id: 1, name: 'Demo' }, months: 1, quantity: 1, total: 1, payment: '钱包', instanceIds: [] });
    addRow(db, 'instances', { userId, orderId: order.id, productId: 1, product: { id: 1, name: 'Demo' }, kind: 'cloud', status: 'active', monthlyPrice: 100, expiresAt: new Date(Date.now() + 86400000).toISOString() });
  });
  const app = createApp({ store, bootstrapAdmin: false, email: { enabled: true, configured: false } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const post = (path, body, state = {}) => fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(state.cookie ? { cookie: state.cookie } : {}) },
    body: JSON.stringify(body),
  }).then(async response => ({ status: response.status, body: await response.json(), response }));
  const signIn = (account, password) => post('/login', { account, password });

  for (let attempt = 0; attempt < 5; attempt += 1) assert.equal((await signIn('alice', 'wrong-password')).status, 401);
  const locked = await signIn('alice', 'correct-password-123');
  assert.equal(locked.status, 423);
  assert.equal(locked.body.error?.code ?? locked.body.code, 'LOGIN_LOCKED');
  // 用邮箱登录也受同一把锁约束。
  assert.equal((await signIn('alice@example.test', 'correct-password-123')).status, 423);
  assert.equal(store.read().emailOutbox.filter(row => row.type === 'login_locked' && row.userId === userId).length, 1);
  // 不存在的账号同样会被锁定，响应与真实账号一致。
  for (let attempt = 0; attempt < 5; attempt += 1) await signIn('ghost', 'wrong-password');
  assert.equal((await signIn('ghost', 'anything')).status, 423);
  assert.equal(store.read().emailOutbox.filter(row => row.type === 'login_locked').length, 1, 'no email without an owner');

  // 管理员在后台放宽策略后立即生效，无需重启。
  const root = await signIn('root', 'admin-password-123');
  assert.equal(root.status, 200);
  const cookie = root.response.headers.get('set-cookie').split(';')[0];
  const csrf = root.body.data.csrf;
  const save = await fetch(base + '/admin/auth-settings', {
    method: 'PUT', headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
    body: JSON.stringify({ loginMaxFailures: 0 }),
  });
  assert.equal(save.status, 200);
  const view = (await save.json()).data;
  assert.equal(view.loginMaxFailures, 0);
  assert.equal(view.loginWindowMinutes, 15, 'omitted fields keep their previous value');
  assert.equal((await signIn('alice', 'correct-password-123')).status, 200);
  assert.equal((await signIn('alice', 'wrong-password')).status, 401);

  const invalid = await fetch(base + '/admin/auth-settings', {
    method: 'PUT', headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
    body: JSON.stringify({ loginMaxFailures: -1, loginWindowMinutes: 0, loginLockMinutes: 1.9 }),
  });
  const bounded = (await invalid.json()).data;
  assert.equal(bounded.loginMaxFailures, 5);
  assert.equal(bounded.loginWindowMinutes, 15);
  assert.equal(bounded.loginLockMinutes, 1);
});
