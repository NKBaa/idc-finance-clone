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

test('login guard locks an account per source and a source across accounts, then forgets it afterwards', () => {
  let time = 0;
  const guard = createLoginGuard({ now: () => time });
  const policy = loginPolicy(normalizeAuthSettings({ loginMaxFailures: 3, loginWindowMinutes: 10, loginLockMinutes: 5 }));
  assert.deepEqual(policy, { maxFailures: 3, maxIpFailures: 20, windowMs: 10 * MINUTE, lockMs: 5 * MINUTE });
  const attempt = (key, ip) => guard.recordFailure(key, policy, ip);
  for (let i = 1; i < 3; i += 1) assert.deepEqual(attempt('user:alice', '1.1.1.1'), { account: 0, ip: 0 });
  assert.deepEqual(attempt('user:alice', '1.1.1.1'), { account: 5 * MINUTE, ip: 0 });
  assert.equal(guard.lockedFor('user:alice', policy, '1.1.1.1'), 300);
  assert.equal(guard.lockedFor('user:bob', policy, '1.1.1.1'), 0, 'other accounts from the same source are not affected');
  assert.equal(guard.lockedFor('user:alice', policy, '2.2.2.2'), 0, 'the real user on another IP can still sign in');

  // 别人知道账号也不能把对方锁住：另一个 IP 的错误只会锁定「该账号 + 攻击者 IP」这个组合，
  // 真正的用户在自己常用的 IP 上不受影响。
  for (let i = 1; i < 3; i += 1) assert.equal(attempt('user:alice', '9.9.9.9').account, 0);
  assert.equal(attempt('user:alice', '9.9.9.9').account, 5 * MINUTE, 'the attacker only locks themselves out of alice');
  assert.equal(guard.lockedFor('user:alice', policy, '1.1.1.1'), 300, 'lock from the first source is unchanged');
  assert.equal(guard.lockedFor('user:alice', policy, '1.1.1.2'), 0, 'the real user from a new IP is not locked');

  // 来源 IP 锁：轮换账号也逃不过，达到上限后该来源所有账号的密码登录都被拒绝。
  // 已累计 3 次（alice + 9.9.9.9），再错 17 次不同账号即达到 20。
  for (let i = 0; i < 16; i += 1) assert.equal(attempt('user:' + i, '9.9.9.9').ip, 0);
  assert.equal(guard.lockedFor('user:bob', policy, '9.9.9.9'), 0);
  assert.equal(attempt('user:whoever', '9.9.9.9').ip, 5 * MINUTE);
  assert.equal(guard.lockedFor('user:bob', policy, '9.9.9.9'), 300, 'locked by the source, not by the account');
  assert.equal(guard.lockedFor('user:bob', policy, '8.8.8.8'), 0);

  // 锁定结束后重新计数：再错一次不应立刻再次锁定。
  time = 5 * MINUTE;
  assert.equal(guard.lockedFor('user:alice', policy, '1.1.1.1'), 0);
  assert.equal(guard.lockedFor('user:alice', policy, '9.9.9.9'), 0);
  assert.deepEqual(attempt('user:alice', '1.1.1.1'), { account: 0, ip: 0 });

  // 成功登录后清零该账号 + 来源组合，来源总数不清零。
  attempt('user:alice', '1.1.1.1');
  attempt('user:alice', '1.1.1.1');
  guard.reset('user:alice', '1.1.1.1');
  assert.equal(guard.recordFailure('user:alice', policy, '1.1.1.1').account, 0);
  assert.equal(guard.recordFailure('user:alice', policy, '1.1.1.1').account, 0);
  assert.equal(guard.recordFailure('user:alice', policy, '1.1.1.1').account, 10 * MINUTE, 'locks again from the current time');
  guard.reset('user:alice', '1.1.1.1');

  // 超过统计窗口后重新计数。
  time = 30 * MINUTE;
  for (let i = 1; i < 3; i += 1) assert.equal(attempt('user:carol', '3.3.3.3').account, 0);
  time = 41 * MINUTE;
  assert.equal(attempt('user:carol', '3.3.3.3').account, 0);

  // 策略关闭时不锁定。
  const off = loginPolicy(normalizeAuthSettings({ loginMaxFailures: 0, loginIpMaxFailures: 0 }));
  assert.equal(off.maxFailures, 0);
  assert.equal(off.maxIpFailures, 0);
  for (let i = 0; i < 50; i += 1) assert.deepEqual(guard.recordFailure('user:dave', off, '4.4.4.4'), { account: 0, ip: 0 });
  assert.equal(guard.lockedFor('user:dave', off, '4.4.4.4'), 0);
  // 只关闭账号锁时，来源锁仍然生效。
  const sourceOnly = loginPolicy(normalizeAuthSettings({ loginMaxFailures: 0, loginIpMaxFailures: 2 }));
  assert.equal(guard.recordFailure('user:erin', sourceOnly, '5.5.5.5').ip, 0);
  assert.equal(guard.recordFailure('user:erin', sourceOnly, '5.5.5.5').ip, 51 * MINUTE);
  // 只关闭来源锁时，账号锁仍然生效。
  const accountOnly = loginPolicy(normalizeAuthSettings({ loginMaxFailures: 2, loginIpMaxFailures: 0 }));
  assert.equal(guard.recordFailure('user:frank', accountOnly, '6.6.6.6').account, 0);
  assert.equal(guard.recordFailure('user:frank', accountOnly, '6.6.6.6').account, 51 * MINUTE);
  assert.equal(guard.lockedFor('user:frank', accountOnly, '6.6.6.6'), 600);
});

test('invalid login policy values fall back to safe bounds', () => {
  const policy = loginPolicy(normalizeAuthSettings({ loginMaxFailures: -5, loginWindowMinutes: 'abc', loginLockMinutes: 999999 }));
  assert.deepEqual(policy, { maxFailures: 5, maxIpFailures: 20, windowMs: 15 * MINUTE, lockMs: 10080 * MINUTE });
  const ipBounded = loginPolicy(normalizeAuthSettings({ loginIpMaxFailures: -1 }));
  assert.equal(ipBounded.maxIpFailures, 20, 'invalid values fall back to the default');
  assert.equal(loginPolicy(normalizeAuthSettings({ loginIpMaxFailures: 0 })).maxIpFailures, 0);
  assert.equal(loginPolicy(normalizeAuthSettings({ loginIpMaxFailures: 999999 })).maxIpFailures, 10000);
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
  const app = createApp({ store, bootstrapAdmin: false, trustProxy: true, email: { enabled: true, configured: false } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const post = (path, body, state = {}) => fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.ip ? { 'x-forwarded-for': state.ip } : {}) },
    body: JSON.stringify(body),
  }).then(async response => ({ status: response.status, body: await response.json(), response }));
  const signIn = (account, password, ip) => post('/login', { account, password }, { ip });
  const USER = '203.0.113.10', ATTACKER = '198.51.100.66';

  const shortPassword = await signIn('alice', 'wrong', ATTACKER);
  assert.equal(shortPassword.status, 400);
  assert.equal(shortPassword.body.error.message, '密码错误');

  // 攻击者知道账号：在同一来源连续输错会锁定「账号 + 攻击者 IP」，Alice 在自己的 IP 上仍可正常登录。
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const failed = await signIn('alice', 'wrong-password', ATTACKER);
    assert.equal(failed.status, 401);
    assert.equal(failed.body.error.message, '密码错误');
  }
  const locked = await signIn('alice', 'correct-password-123', ATTACKER);
  assert.equal(locked.status, 423);
  assert.equal(locked.body.error?.code ?? locked.body.code, 'LOGIN_LOCKED');
  // 用邮箱登录也受同一把锁约束。
  assert.equal((await signIn('alice@example.test', 'correct-password-123', ATTACKER)).status, 423);
  assert.equal(store.read().emailOutbox.filter(row => row.type === 'login_locked' && row.userId === userId).length, 1);
  // 真正的用户没有被别人锁在门外。
  assert.equal((await signIn('alice', 'correct-password-123', USER)).status, 200);
  // 不存在的账号同样会被锁定，响应与真实账号一致。
  for (let attempt = 0; attempt < 5; attempt += 1) await signIn('ghost', 'wrong-password', ATTACKER);
  assert.equal((await signIn('ghost', 'anything', ATTACKER)).status, 423);
  assert.equal(store.read().emailOutbox.filter(row => row.type === 'login_locked').length, 1, 'no email without an owner');

  // 来源锁：攻击者换账号继续猜，达到单 IP 上限后，这个来源的任何密码登录都被拒绝，且不再多发邮件。
  let ipLockedAt;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const result = await signIn(`target-${attempt}`, 'wrong-password', '198.51.100.99');
    ipLockedAt ??= result.status === 423 ? attempt : undefined;
  }
  assert.equal(ipLockedAt, undefined);
  const sourceLocked = await signIn('alice', 'correct-password-123', '198.51.100.99');
  assert.equal(sourceLocked.status, 423, 'the source is locked regardless of account');
  assert.equal((await signIn('alice', 'correct-password-123', USER)).status, 200, 'other sources are unaffected');
  assert.equal(store.read().emailOutbox.filter(row => row.type === 'login_locked' && row.userId === userId).length, 1, 'source lock does not email account owners');
  // 管理员放宽单 IP 上限后立即生效。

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
  assert.equal(view.loginIpMaxFailures, 20, 'the per-source limit is part of the admin view');
  assert.equal((await signIn('alice', 'correct-password-123', ATTACKER)).status, 200);
  assert.equal((await signIn('alice', 'wrong-password', ATTACKER)).status, 401);
  // 单 IP 上限设为 0 时来源锁关闭，但账号锁（已放宽为 0）之外的行为不受影响。
  const relaxIp = await fetch(base + '/admin/auth-settings', {
    method: 'PUT', headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
    body: JSON.stringify({ loginIpMaxFailures: 0 }),
  });
  assert.equal((await relaxIp.json()).data.loginIpMaxFailures, 0);
  assert.equal((await signIn('alice', 'correct-password-123', '198.51.100.99')).status, 200, 'source lock is lifted when the limit is disabled');

  const invalid = await fetch(base + '/admin/auth-settings', {
    method: 'PUT', headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
    body: JSON.stringify({ loginMaxFailures: -1, loginWindowMinutes: 0, loginLockMinutes: 1.9 }),
  });
  const bounded = (await invalid.json()).data;
  assert.equal(bounded.loginMaxFailures, 5);
  assert.equal(bounded.loginWindowMinutes, 15);
  assert.equal(bounded.loginLockMinutes, 1);
});
