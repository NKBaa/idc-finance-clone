import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';
import { SecretVault } from '../src/vault.mjs';
import {
  buildOAuthAuthorizeUrl,
  exchangeOAuthUser,
  findOrCreateOAuthUser,
  normalizeAuthSettings,
  verifyTurnstileToken,
} from '../src/auth-settings.mjs';

test('authSettings enforces registration policies, IP cap, email domain whitelist and alias blocking', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-auth-policy-'));
  const store = await createTestStore();
  const vault = new SecretVault('auth-policy-test-vault-key-32byte');
  store.write((db) => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const app = createApp({ store, vault, bootstrapAdmin: false });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const login = await fetch(base + '/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: 'admin@example.test', password: 'admin-password-123' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const { data: { csrf } } = await login.json();

    const save = await fetch(base + '/admin/auth-settings', {
      method: 'PUT',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({
        passwordLoginEnabled: true,
        registrationEnabled: true,
        passwordRegistrationEnabled: true,
        ipRegistrationLimit24h: 1,
        requireEmailVerificationOnRegister: false,
        emailDomainRestrictionEnabled: true,
        emailAliasRestrictionEnabled: true,
        emailDomainWhitelist: 'qq.com\n@Example.COM',
        oauth: {
          github: { enabled: true, clientId: 'gh-client-1', clientSecret: 'gh-secret-1' },
        },
        turnstileEnabled: false,
      }),
    });
    assert.equal(save.status, 200);
    const savedBody = (await save.json()).data;
    assert.equal(savedBody.emailDomainWhitelist, 'qq.com\nexample.com');
    assert.equal(savedBody.oauth.github.hasSecret, true);

    const opts = (await (await fetch(base + '/auth/options')).json()).data;
    assert.equal(opts.oauthProviders.length, 1);
    assert.equal(opts.oauthProviders[0].id, 'github');

    // Reject alias with +
    const aliasRes = await fetch(base + '/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bob', email: 'bob+tag@qq.com', password: 'bob-password-1234' }),
    });
    assert.equal(aliasRes.status, 400);
    assert.equal((await aliasRes.json()).error.code, 'EMAIL_ALIAS_FORBIDDEN');

    // Reject non-whitelisted domain
    const domainRes = await fetch(base + '/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bob', email: 'bob@gmail.com', password: 'bob-password-1234' }),
    });
    assert.equal(domainRes.status, 400);
    assert.equal((await domainRes.json()).error.code, 'EMAIL_DOMAIN_FORBIDDEN');

    // Accept first valid registration
    const okRes = await fetch(base + '/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bob', email: 'bob@qq.com', password: 'bob-password-1234' }),
    });
    assert.equal(okRes.status, 200);

    // Block second registration from same IP within 24h
    const capRes = await fetch(base + '/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bob2', email: 'bob2@qq.com', password: 'bob-password-1234' }),
    });
    assert.equal(capRes.status, 429);
    assert.equal((await capRes.json()).error.code, 'IP_REGISTRATION_LIMIT');

    // Disable passwordLoginEnabled for customers, keep admin login working
    await fetch(base + '/admin/auth-settings', {
      method: 'PUT',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ passwordLoginEnabled: false }),
    });
    const custDenied = await fetch(base + '/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: 'bob@qq.com', password: 'bob-password-1234' }),
    });
    assert.equal(custDenied.status, 403);
    assert.equal((await custDenied.json()).error.code, 'PASSWORD_LOGIN_DISABLED');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Turnstile verification and OAuth providers (GitHub / Telegram / OIDC) work end-to-end', async () => {
  const vault = new SecretVault('turnstile-oauth-vault-key-32-byt');
  const incomplete = normalizeAuthSettings({ turnstileEnabled: true, turnstileSiteKey: '' }, null, { vault });
  await assert.rejects(() => verifyTurnstileToken({ settings: incomplete, token: '', vault }), (err) => err.code === 'TURNSTILE_MISCONFIGURED');
  const settings = normalizeAuthSettings({
    turnstileEnabled: true,
    turnstileSiteKey: '0x4AAAAAA_SITE_KEY',
    turnstileSecretKey: '0x4AAAAAA_SECRET_KEY',
    oauth: {
      github: { enabled: true, clientId: 'gh-id', clientSecret: 'gh-sec' },
      telegram: { enabled: true, botUsername: 'my_idc_bot', botToken: '123456:TG_BOT_TOKEN' },
      oidc: {
        enabled: true,
        clientId: 'oidc-id',
        clientSecret: 'oidc-sec',
        authorizationEndpoint: 'https://sso.example.test/authorize',
        tokenEndpoint: 'https://sso.example.test/token',
        userinfoEndpoint: 'https://sso.example.test/userinfo',
      },
    },
  }, null, { vault });

  await assert.rejects(
    () => verifyTurnstileToken({ settings, token: '', vault }),
    (err) => err.code === 'TURNSTILE_REQUIRED'
  );
  const passTurnstile = await verifyTurnstileToken({
    settings,
    token: 'cf-ok-token',
    ip: '198.51.100.1',
    vault,
    fetchImpl: async (_url, options) => {
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(options.redirect, 'error');
      return { ok: true, json: async () => ({ success: true }) };
    },
  });
  assert.equal(passTurnstile.ok, true);

  const ghUrl = buildOAuthAuthorizeUrl({ provider: 'github', settings, callbackUrl: 'https://idc.test/oauth/github', stateToken: 'state1234' });
  assert.match(ghUrl, /github\.com\/login\/oauth\/authorize/);
  assert.match(ghUrl, /client_id=gh-id/);

  const ghProfile = await exchangeOAuthUser({
    provider: 'github',
    query: { code: 'gh-code' },
    settings,
    callbackUrl: 'https://idc.test/oauth/github',
    vault,
    fetchImpl: async (url) => {
      if (url.includes('access_token')) return { json: async () => ({ access_token: 'tok-1' }) };
      if (url.includes('/user/emails')) return { ok: true, json: async () => [{ email: 'octo@example.test', primary: true, verified: true }] };
      return { ok: true, json: async () => ({ id: 9988, login: 'octocat', name: 'Octo Cat', email: 'unverified@example.test' }) };
    },
  });
  assert.equal(ghProfile.externalId, '9988');
  assert.equal(ghProfile.email, 'octo@example.test');

  // Verify Telegram HMAC-SHA256 login payload
  const tgFields = { auth_date: String(Math.floor(Date.now() / 1000)), first_name: 'Alice', id: '777001', username: 'alice_tg' };
  const checkStr = Object.keys(tgFields).sort().map((k) => `${k}=${tgFields[k]}`).join('\n');
  const tgSecret = crypto.createHash('sha256').update('123456:TG_BOT_TOKEN').digest();
  const hash = crypto.createHmac('sha256', tgSecret).update(checkStr).digest('hex');
  const tgProfile = await exchangeOAuthUser({ provider: 'telegram', query: { ...tgFields, hash }, settings, callbackUrl: 'https://idc.test/oauth/telegram', vault });
  assert.equal(tgProfile.externalId, '777001');

  const root = await mkdtemp(join(tmpdir(), 'idc-oauth-user-'));
  const store = await createTestStore();
  const created = store.write((db) => findOrCreateOAuthUser(db, ghProfile, { ip: '198.51.100.2' }));
  assert.equal(created.email, 'octo@example.test');
  const reused = store.write((db) => findOrCreateOAuthUser(db, ghProfile, { ip: '198.51.100.2' }));
  assert.equal(reused.id, created.id);
  assert.ok(created.emailVerifiedAt);
  const linked = store.write((db) => findOrCreateOAuthUser(db, { ...ghProfile, externalId: 'different-account' }));
  assert.equal(linked.id, created.id);
  const unverified = store.write((db) => findOrCreateOAuthUser(db, { ...ghProfile, externalId: 'unverified-account', emailVerified: false }));
  assert.equal(unverified.email, '');
  assert.ok(!unverified.emailVerifiedAt);
  await rm(root, { recursive: true, force: true });
});
