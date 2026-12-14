import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { addUser } from '../src/store.mjs';
import { totpCode } from '../src/totp.mjs';
import { SecretVault } from '../src/vault.mjs';
import { createTestStore, persistedPayload } from './test-store.mjs';

const password = 'testing-password-2026';
const settings = '/admin/login-email-verification';
const confirm = '/login/verification/confirm';
const bind = '/account/email/verification';
const codeFrom = message => /\b(\d{6})\b/.exec(message.text)[1];

async function fixture(t) {
  const store = await createTestStore();
  const sent = [];
  const email = { enabled: true, configured: true, fail: false, async send(message) {
    if (this.fail) throw new Error('SMTP private detail');
    sent.push(message);
  } };
  store.write(db => {
    const admin = addUser(db, { email: 'ops@example.test', name: '运营', username: 'operator', password, role: 'admin' });
    admin.emailVerifiedAt = '2026-12-01T00:00:00.000Z';
    const customer = addUser(db, { email: 'buyer@example.test', name: '客户', username: 'buyer', password });
    customer.emailNotifications = false;
    delete db.loginEmailVerification;
  });
  const vault = new SecretVault('test-vault-key-32-bytes-long-value');
  const server = createServer(createApp({ store, email, vault, secureCookie: false, bootstrapAdmin: false }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function request(path, { method = 'GET', body, session, csrf = true, expected = 200 } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (session?.cookie) headers.Cookie = session.cookie;
    if (session?.data.csrf && csrf) headers['X-CSRF-Token'] = session.data.csrf;
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, { method, headers, body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(result.error ?? {})}`);
    return { ...result, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  return {
    request, sent, email, store,
    login: (account, options = {}) => request('/login', { method: 'POST', body: { account, password }, ...options }),
    verify: (challengeId, code, expected = 200) => request(confirm, { method: 'POST', body: { challengeId, code }, expected }),
    toggle: (session, enabled, options = {}) => request(settings, { method: 'PATCH', body: { enabled, currentPassword: password }, session, ...options })
  };
}

test('global login verification is opt-in and issues exactly one session after verification', async t => {
  const env = await fixture(t);
  const admin = await env.login('operator');
  const customer = await env.login('buyer');
  assert.ok(customer.cookie);
  assert.deepEqual((await env.request(settings, { session: admin })).data, { enabled: false, smtpConfigured: true, missingEmailCount: 0 });
  await env.toggle(customer, true, { expected: 403 });
  await env.toggle(admin, true, { csrf: false, expected: 403 });
  assert.equal((await env.toggle(admin, true, { body: { enabled: true, currentPassword: 'wrong' }, expected: 403 })).error.code, 'CURRENT_PASSWORD_INVALID');
  assert.equal((await env.toggle(admin, true)).data.enabled, true);
  await env.login('buyer', { body: { account: 'buyer', password: 'wrong-password-2026' }, expected: 401 });
  assert.equal(env.sent.length, 0);
  const logCount = () => env.store.read().logs.filter(row => row.description === '登录系统').length;
  const before = logCount();
  const challenge = await env.login('buyer');
  const { challengeId } = challenge.data;
  assert.match(challengeId, /^[a-f0-9]{64}$/);
  assert.deepEqual(challenge.data, { requiresEmailVerification: true, challengeId, maskedEmail: 'b***@example.test', expiresIn: 600 });
  assert.equal(challenge.cookie, undefined);
  assert.equal(logCount(), before);
  assert.deepEqual((await env.request('/session')).data, { user: null, csrf: null });
  await env.request('/account', { expected: 401 });
  assert.equal(env.sent[0].to, 'buyer@example.test');
  assert.equal((await env.login('buyer@example.test', { expected: 429 })).error.code, 'LOGIN_EMAIL_CODE_COOLDOWN');
  const code = codeFrom(env.sent[0]);
  const wrongCode = code === '000000' ? '000001' : '000000';
  assert.equal((await env.verify(challengeId, wrongCode, 400)).error.code, 'LOGIN_EMAIL_CODE_INVALID');
  const session = await env.verify(challengeId, code);
  assert.ok(session.cookie);
  assert.equal(session.data.user.username, 'buyer');
  assert.equal(session.data.user.emailVerifiedAt, null);
  assert.equal(logCount(), before + 1);
  assert.equal((await env.verify(challengeId, code, 400)).error.code, 'LOGIN_EMAIL_CODE_EXPIRED');
  assert.equal((await env.request('/account/email', { session })).data.loginEmailVerification, true);
  assert.equal((await env.request('/account', { method: 'PATCH', body: { email: '', currentPassword: password }, session, expected: 409 })).error.code, 'LOGIN_EMAIL_REQUIRED');
  const registration = await env.request('/register', { method: 'POST', body: { email: 'new@example.test', name: '新用户', password } });
  assert.deepEqual(registration.data, { requiresLogin: true });
  assert.equal(registration.cookie, undefined);
  const pending = await env.login('new@example.test');
  env.email.configured = false;
  assert.equal((await env.toggle(admin, false)).data.enabled, false);
  assert.equal((await env.verify(pending.data.challengeId, codeFrom(env.sent.at(-1)), 400)).error.code, 'LOGIN_EMAIL_CODE_EXPIRED');
  assert.ok((await env.login('new@example.test')).cookie);
  const disk = await persistedPayload(env.store);
  assert.doesNotMatch(disk, new RegExp(challengeId));
  assert.equal(JSON.parse(disk).emailOutbox.length, 0);
});

test('an account that opts in to TOTP completes both enabled login checks', async t => {
  const env = await fixture(t);
  const admin = await env.login('operator');
  const customer = await env.login('buyer');
  const { data: { secret } } = await env.request('/account/totp/setup', { method: 'POST', session: customer, body: {} });
  await env.request('/account/totp/enable', { method: 'POST', session: customer, body: { code: totpCode(secret) } });
  await env.toggle(admin, true);

  const emailChallenge = await env.login('buyer');
  assert.equal(emailChallenge.data.requiresEmailVerification, true);
  assert.equal(emailChallenge.cookie, undefined);
  const totpChallenge = await env.verify(emailChallenge.data.challengeId, codeFrom(env.sent.at(-1)));
  assert.equal(totpChallenge.data.requiresTotp, true);
  assert.equal(totpChallenge.cookie, undefined);
  const verified = await env.request('/login/totp/confirm', {
    method: 'POST', body: { challengeId: totpChallenge.data.challengeId, code: totpCode(secret) },
  });
  assert.ok(verified.cookie);
  assert.equal(verified.data.user.id, customer.data.user.id);
});

test('account changes invalidate pending sign-ins and re-enabling does not restore old sessions', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-04T00:00:00Z') });
  const env = await fixture(t);
  const admin = await env.login('operator');
  const customer = await env.login('buyer');
  const id = customer.data.user.id;
  const { data: { secret } } = await env.request('/account/totp/setup', { method: 'POST', session: customer, body: {} });
  await env.request('/account/totp/enable', { method: 'POST', session: customer, body: { code: totpCode(secret) } });
  await env.toggle(admin, true);
  await env.request('/admin/users', { method: 'POST', session: admin,
    body: { name: '新用户', username: 'newuser', password }, expected: 409 });

  const pendingEmail = await env.login('buyer');
  const emailCode = codeFrom(env.sent.at(-1));
  const setDisabled = disabled => env.request('/admin/users/batch', { method: 'POST', session: admin, body: { userIds: [id], disabled } });
  assert.equal((await setDisabled(true)).data.count, 1);
  await env.verify(pendingEmail.data.challengeId, emailCode, 400);
  await setDisabled(false);
  await env.verify(pendingEmail.data.challengeId, emailCode, 400);
  await env.request('/account', { session: customer, expected: 401 });

  t.mock.timers.tick(60_000);
  const email = await env.login('buyer');
  const totp = await env.verify(email.data.challengeId, codeFrom(env.sent.at(-1)));
  assert.equal(totp.data.requiresTotp, true);
  await env.request(`/admin/users/${id}`, { method: 'PATCH', session: admin, body: { role: 'admin' } });
  const rejected = await env.request('/login/totp/confirm', {
    method: 'POST', body: { challengeId: totp.data.challengeId, code: totpCode(secret) }, expected: 400,
  });
  assert.equal(rejected.error.code, 'TOTP_CHALLENGE_EXPIRED');
  assert.equal(rejected.cookie, undefined);

  await env.request(`/admin/users/${id}`, { method: 'PATCH', session: admin, body: { email: '' }, expected: 409 });
  const updated = await env.request(`/admin/users/${admin.data.user.id}`, {
    method: 'PATCH', session: admin, body: { email: 'new-ops@example.test' },
  });
  assert.equal(updated.data.emailVerifiedAt, null);
});

test('missing bound mail, SMTP failure, expiry, password change, and exhausted attempts allow recovery', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-04T00:00:00Z') });
  const env = await fixture(t);
  const admin = await env.login('operator');
  const customer = await env.login('buyer');
  await env.request('/account', { method: 'PATCH', body: { email: '', currentPassword: password }, session: customer });
  assert.equal((await env.toggle(admin, true, { expected: 409 })).error.code, 'LOGIN_EMAIL_REQUIRED');
  await env.request(`${bind}/request`, { method: 'POST', body: { email: 'buyer@example.test', currentPassword: password }, session: customer });
  await env.request(`${bind}/confirm`, { method: 'POST', body: { email: 'buyer@example.test', code: codeFrom(env.sent.at(-1)) }, session: customer });
  env.email.configured = false;
  assert.equal((await env.toggle(admin, true, { expected: 503 })).error.code, 'SMTP_NOT_CONFIGURED');
  env.email.configured = true;
  await env.toggle(admin, true);
  assert.equal(JSON.parse(await persistedPayload(env.store)).loginEmailVerification, true);
  env.email.fail = true;
  const failure = await env.login('buyer', { expected: 502 });
  assert.equal(failure.error.code, 'LOGIN_EMAIL_SEND_FAILED');
  assert.equal(failure.cookie, undefined);
  assert.doesNotMatch(failure.error.message, /private detail/);
  assert.equal((await env.login('buyer', { expected: 429 })).error.code, 'LOGIN_EMAIL_CODE_COOLDOWN');
  env.email.fail = false;
  t.mock.timers.tick(60_000);
  const first = await env.login('buyer');
  const code = codeFrom(env.sent.at(-1));
  const wrong = code === '111111' ? '111112' : '111111';
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal((await env.verify(first.data.challengeId, wrong, 400)).error.code, 'LOGIN_EMAIL_CODE_INVALID');
  }
  assert.equal((await env.verify(first.data.challengeId, wrong, 400)).error.code, 'LOGIN_EMAIL_CODE_EXPIRED');
  await env.verify(first.data.challengeId, code, 400);
  t.mock.timers.tick(60_000);
  const second = await env.login('buyer');
  const secondCode = codeFrom(env.sent.at(-1));
  t.mock.timers.tick(600_000);
  await env.verify(second.data.challengeId, secondCode, 400);
  const third = await env.login('buyer');
  const thirdCode = codeFrom(env.sent.at(-1));
  await env.request('/account/password', { method: 'POST', body: { currentPassword: password, password: 'changed-password-2026' }, session: customer });
  await env.verify(third.data.challengeId, thirdCode, 400);
  t.mock.timers.tick(60_000);
  const final = await env.login('buyer', { body: { email: 'buyer@example.test', password: 'changed-password-2026' } });
  assert.ok((await env.verify(final.data.challengeId, codeFrom(env.sent.at(-1)))).cookie);
});
