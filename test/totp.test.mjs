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

test('super admin can enable TOTP and complete a TOTP login challenge', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-totp-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'super@example.test', name: 'Super', password: 'super-password-123', role: 'super_admin' }));
  const app = createApp({ store, vault: new SecretVault('test-vault-key-32-bytes-long-value'), pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const session = {};
    await call(base, '/login', { method: 'POST', body: { email: 'super@example.test', password: 'super-password-123' } }, session);
    const setup = await call(base, '/account/totp/setup', { method: 'POST', body: {} }, session);
    const secret = setup.data.data.secret;
    assert.ok(secret);
    await call(base, '/account/totp/enable', { method: 'POST', body: { code: totpCode(secret) } }, session);
    const challenge = await call(base, '/login', { method: 'POST', body: { email: 'super@example.test', password: 'super-password-123' } }, {});
    assert.equal(challenge.data.data.requiresTotp, true);
    const confirmed = await call(base, '/login/totp/confirm', { method: 'POST', body: { challengeId: challenge.data.data.challengeId, code: totpCode(secret) } }, {});
    assert.equal(confirmed.response.status, 200);
    assert.equal(confirmed.data.data.user.role, 'super_admin');
    assert.equal(confirmed.data.data.user.totpSecretEnc, undefined);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a linked OAuth login still requires configured super-admin TOTP', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'idc-oauth-totp-'));
  const store = await createTestStore();
  const vault = new SecretVault('test-vault-key-32-bytes-long-value');
  const botToken = '123456:telegram-test-token';
  const secret = 'JBSWY3DPEHPK3PXP';
  store.write((db) => {
    const user = addUser(db, { email: 'super@example.test', name: 'Super', password: 'super-password-123', role: 'super_admin' });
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
  assert.equal(verified.data.data.user.role, 'super_admin');
});
