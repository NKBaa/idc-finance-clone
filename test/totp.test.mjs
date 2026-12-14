import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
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
import { totpCode } from '../src/totp.mjs';
import { normalizeAuthSettings } from '../src/auth-settings.mjs';

async function call(base, path, options = {}, state = {}) {
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

test('each account role can opt in to TOTP and turn it off again', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-totp-'));
  const store = await createTestStore();
  const roles = ['customer', 'admin'];
  const password = 'account-password-123';
  store.write(db => {
    for (const role of roles) addUser(db, { email: `${role}@example.test`, name: role, password, role });
  });
  const app = createApp({ store, vault: new SecretVault('test-vault-key-32-bytes-long-value'), pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const role of roles) {
      const credentials = { method: 'POST', body: { email: `${role}@example.test`, password } };
      const session = {};
      const initial = await call(base, '/login', credentials, session);
      assert.equal(initial.data.data.user.role, role);
      assert.ok(session.cookie);
      const setup = await call(base, '/account/totp/setup', { method: 'POST', body: {} }, session);
      const secret = setup.data.data.secret;
      assert.ok(secret);
      const enabled = await call(base, '/account/totp/enable', { method: 'POST', body: { code: totpCode(secret) } }, session);
      assert.equal(enabled.data.data.totpEnabled, true);

      const challenge = await call(base, '/login', credentials);
      assert.equal(challenge.data.data.requiresTotp, true);
      assert.equal(challenge.response.headers.get('set-cookie'), null);
      if (role === 'customer') {
        for (let attempt = 1; attempt <= 5; attempt++) {
          const wrong = await call(base, '/login/totp/confirm', { method: 'POST', body: { challengeId: challenge.data.data.challengeId, code: 'invalid' } });
          assert.equal(wrong.data.error.code, attempt === 5 ? 'TOTP_CHALLENGE_EXPIRED' : 'TOTP_INVALID');
        }
      }
      const valid = role === 'customer' ? await call(base, '/login', credentials) : challenge;
      const verifiedSession = {};
      const confirmed = await call(base, '/login/totp/confirm', { method: 'POST', body: { challengeId: valid.data.data.challengeId, code: totpCode(secret) } }, verifiedSession);
      assert.equal(confirmed.response.status, 200);
      assert.equal(confirmed.data.data.user.role, role);
      assert.equal(confirmed.data.data.user.totpSecretEnc, undefined);

      const disabled = await call(base, '/account/totp/disable', { method: 'POST', body: { code: totpCode(secret) } }, verifiedSession);
      assert.equal(disabled.data.data.totpEnabled, false);
      const next = await call(base, '/login', credentials);
      assert.equal(next.data.data.user.role, role);
      assert.ok(next.response.headers.get('set-cookie'));
    }
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a linked OAuth login requires TOTP when enabled on a customer account', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'idc-oauth-totp-'));
  const store = await createTestStore();
  const vault = new SecretVault('test-vault-key-32-bytes-long-value');
  const botToken = '123456:telegram-test-token';
  const secret = 'JBSWY3DPEHPK3PXP';
  store.write((db) => {
    const user = addUser(db, { email: 'buyer@example.test', name: 'Buyer', password: 'account-password-123' });
    user.oauthBindings = { telegram: { id: '777001' } };
    user.totpEnabled = true;
    user.totpSecretEnc = vault.encrypt(secret);
    db.authSettings = normalizeAuthSettings({ oauth: { telegram: { enabled: true, botUsername: 'idc_test_bot', botToken } } }, db.authSettings, { vault });
  });
  const server = createServer(createApp({ store, vault, bootstrapAdmin: false }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), id: '777001' };
  const signed = createHmac('sha256', createHash('sha256').update(botToken).digest())
    .update(`auth_date=${fields.auth_date}\nid=${fields.id}`)
    .digest('hex');
  const started = await call(base, '/oauth/telegram/start');
  const cookie = started.response.headers.get('set-cookie').split(';')[0];
  const cookieState = new URL(started.data.data.callbackUrl).searchParams.get('state');
  const body = { ...fields, hash: signed, state: cookieState };
  const crossBrowser = await call(base, '/oauth/telegram/callback', { method: 'POST', body });
  assert.equal(crossBrowser.data.error.code, 'OAUTH_STATE_INVALID');
  const challenge = await call(base, '/oauth/telegram/callback', { method: 'POST', headers: { cookie }, body });
  assert.equal(challenge.response.status, 200);
  assert.equal(challenge.response.headers.get('set-cookie'), null);
  assert.equal(challenge.data.data.requiresTotp, true);
  const verified = await call(base, '/login/totp/confirm', { method: 'POST', body: { challengeId: challenge.data.data.challengeId, code: totpCode(secret) } });
  assert.equal(verified.response.status, 200);
  assert.ok(verified.response.headers.get('set-cookie'));
  assert.equal(verified.data.data.user.role, 'customer');
});
