import crypto from 'node:crypto';
import { addUser, log, normalizeUsername, now, secret } from './store.mjs';

const AUTH_REQUEST_TIMEOUT_MS = 10000;

async function authFetchJson(fetchImpl, url, options = {}) {
  try {
    const response = await fetchImpl(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(AUTH_REQUEST_TIMEOUT_MS),
    });
    return { ok: response.ok, data: await response.json() };
  } catch {
    throw Object.assign(new Error('第三方认证服务暂时不可用，请稍后重试'), { status: 502, code: 'AUTH_PROVIDER_UNAVAILABLE' });
  }
}

export const OAUTH_PROVIDERS = [
  { id: 'github', name: 'GitHub', callbackPath: '/oauth/github', docHint: '在 GitHub Developer Settings → OAuth Apps 填入主页与授权回调 URL' },
  { id: 'discord', name: 'Discord', callbackPath: '/oauth/discord', docHint: '在 Discord Developer Portal → OAuth2 Redirects 添加授权回调 URL' },
  { id: 'oidc', name: 'OIDC', callbackPath: '/oauth/oidc', docHint: '在您的 OIDC IdP（如 Keycloak / Authelia / Authentik）注册此回调 URL' },
  { id: 'telegram', name: 'Telegram', callbackPath: '/oauth/telegram', docHint: '在 BotFather 使用 /setdomain 绑定网站域名并填写 Bot Token' },
  { id: 'linuxdo', name: 'LinuxDO', callbackPath: '/oauth/linuxdo', docHint: '在 LinuxDO Connect 应用管理中配置主页与回调地址' },
  { id: 'wechat', name: '微信', callbackPath: '/oauth/wechat', docHint: '在微信开放平台网站应用中填写授权回调域' },
];

export const DEFAULT_AUTH_SETTINGS = Object.freeze({
  // 基本身份验证
  passwordLoginEnabled: true,
  registrationEnabled: true,
  passwordRegistrationEnabled: true,
  ipRegistrationLimit24h: 0,
  // 密码登录防爆破：同一账号 + 来源 IP 在窗口内错误达到次数后临时锁定该组合；
  // 同一来源 IP 不论账号错误达到次数后锁定该来源，防止轮换账号或猜别人的账号。
  loginMaxFailures: 5,
  loginIpMaxFailures: 20,
  loginWindowMinutes: 15,
  loginLockMinutes: 10,
  requireEmailVerificationOnRegister: false,
  emailDomainRestrictionEnabled: false,
  emailAliasRestrictionEnabled: false,
  emailDomainWhitelist: '',

  // 机器人保护 (Cloudflare Turnstile)
  turnstileEnabled: false,
  turnstileSiteKey: '',
  turnstileSecretKeyEnc: '',

  // OAuth 集成
  oauth: {
    github: { enabled: false, clientId: '', clientSecretEnc: '' },
    discord: { enabled: false, clientId: '', clientSecretEnc: '' },
    oidc: { enabled: false, clientId: '', clientSecretEnc: '', authorizationEndpoint: '', tokenEndpoint: '', userinfoEndpoint: '', scope: 'openid profile email' },
    telegram: { enabled: false, botUsername: '', botTokenEnc: '' },
    linuxdo: { enabled: false, clientId: '', clientSecretEnc: '' },
    wechat: { enabled: false, appId: '', appSecretEnc: '' },
  },
});

const bool = (v, fallback) => (v === undefined || v === null) ? fallback : (v === true || v === 'true' || v === '1' || v === 1 || v === 'on');
const cleanStr = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function normalizeEmailDomainWhitelist(raw) {
  const list = String(raw || '')
    .split(/[\n,;]+/)
    .map((s) => s.trim().toLowerCase().replace(/^@+/, ''))
    .filter((s) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(s));
  return [...new Set(list)].join('\n');
}

export function normalizeAuthSettings(input = {}, existing = null, { vault = null } = {}) {
  const base = existing || DEFAULT_AUTH_SETTINGS;
  const src = input && typeof input === 'object' ? input : {};
  const encSecret = (plain, clearFlag, prevEnc, existingEnc) => {
    if (clearFlag) return '';
    const val = cleanStr(plain, 2000);
    if (!val) return existingEnc || prevEnc || '';
    if (!vault) throw Object.assign(new Error('VAULT_KEY 未配置，无法保存密钥'), { status: 503, code: 'VAULT_NOT_CONFIGURED' });
    return vault.encrypt(val);
  };

  const ipLimitNum = Number(src.ipRegistrationLimit24h ?? base.ipRegistrationLimit24h ?? 0);
  const ipRegistrationLimit24h = Number.isFinite(ipLimitNum) && ipLimitNum >= 0 ? Math.min(10000, Math.floor(ipLimitNum)) : 0;

  const boundedInt = (value, fallback, min, max) => {
    const num = Number(value);
    return Number.isFinite(num) && num >= min ? Math.min(max, Math.trunc(num)) : fallback;
  };
  const loginMaxFailures = Number(src.loginMaxFailures ?? base.loginMaxFailures ?? 5);
  const loginPolicy = {
    loginMaxFailures: Number.isFinite(loginMaxFailures) && loginMaxFailures >= 0 ? Math.min(1000, Math.trunc(loginMaxFailures)) : 5,
    loginIpMaxFailures: boundedInt(src.loginIpMaxFailures ?? base.loginIpMaxFailures, 20, 0, 10000),
    loginWindowMinutes: boundedInt(src.loginWindowMinutes ?? base.loginWindowMinutes, 15, 1, 1440),
    loginLockMinutes: boundedInt(src.loginLockMinutes ?? base.loginLockMinutes, 10, 1, 10080),
  };

  const prevOauth = base.oauth || DEFAULT_AUTH_SETTINGS.oauth;
  const inOauth = src.oauth && typeof src.oauth === 'object' ? src.oauth : {};
  const normProvider = (id, builder) => builder(inOauth[id] || {}, prevOauth[id] || {});

  return {
    passwordLoginEnabled: bool(src.passwordLoginEnabled, base.passwordLoginEnabled ?? true),
    registrationEnabled: bool(src.registrationEnabled, base.registrationEnabled ?? true),
    passwordRegistrationEnabled: bool(src.passwordRegistrationEnabled, base.passwordRegistrationEnabled ?? true),
    ipRegistrationLimit24h,
    ...loginPolicy,
    requireEmailVerificationOnRegister: bool(src.requireEmailVerificationOnRegister, base.requireEmailVerificationOnRegister ?? false),
    emailDomainRestrictionEnabled: bool(src.emailDomainRestrictionEnabled, base.emailDomainRestrictionEnabled ?? false),
    emailAliasRestrictionEnabled: bool(src.emailAliasRestrictionEnabled, base.emailAliasRestrictionEnabled ?? false),
    emailDomainWhitelist: src.emailDomainWhitelist !== undefined ? normalizeEmailDomainWhitelist(src.emailDomainWhitelist) : (base.emailDomainWhitelist || ''),

    turnstileEnabled: bool(src.turnstileEnabled, base.turnstileEnabled ?? false),
    turnstileSiteKey: src.turnstileSiteKey !== undefined ? cleanStr(src.turnstileSiteKey, 200) : (base.turnstileSiteKey || ''),
    turnstileSecretKeyEnc: encSecret(src.turnstileSecretKey, src.clearTurnstileSecret, base.turnstileSecretKeyEnc, src.turnstileSecretKeyEnc),

    oauth: {
      github: normProvider('github', (cur, old) => ({
        enabled: bool(cur.enabled, old.enabled ?? false),
        clientId: cur.clientId !== undefined ? cleanStr(cur.clientId, 200) : (old.clientId || ''),
        clientSecretEnc: encSecret(cur.clientSecret, cur.clearSecret, old.clientSecretEnc, cur.clientSecretEnc),
      })),
      discord: normProvider('discord', (cur, old) => ({
        enabled: bool(cur.enabled, old.enabled ?? false),
        clientId: cur.clientId !== undefined ? cleanStr(cur.clientId, 200) : (old.clientId || ''),
        clientSecretEnc: encSecret(cur.clientSecret, cur.clearSecret, old.clientSecretEnc, cur.clientSecretEnc),
      })),
      oidc: normProvider('oidc', (cur, old) => ({
        enabled: bool(cur.enabled, old.enabled ?? false),
        clientId: cur.clientId !== undefined ? cleanStr(cur.clientId, 200) : (old.clientId || ''),
        clientSecretEnc: encSecret(cur.clientSecret, cur.clearSecret, old.clientSecretEnc, cur.clientSecretEnc),
        authorizationEndpoint: cur.authorizationEndpoint !== undefined ? cleanStr(cur.authorizationEndpoint, 500) : (old.authorizationEndpoint || ''),
        tokenEndpoint: cur.tokenEndpoint !== undefined ? cleanStr(cur.tokenEndpoint, 500) : (old.tokenEndpoint || ''),
        userinfoEndpoint: cur.userinfoEndpoint !== undefined ? cleanStr(cur.userinfoEndpoint, 500) : (old.userinfoEndpoint || ''),
        scope: cur.scope !== undefined ? (cleanStr(cur.scope, 200) || 'openid profile email') : (old.scope || 'openid profile email'),
      })),
      telegram: normProvider('telegram', (cur, old) => ({
        enabled: bool(cur.enabled, old.enabled ?? false),
        botUsername: cur.botUsername !== undefined ? cleanStr(cur.botUsername, 120).replace(/^@+/, '') : (old.botUsername || ''),
        botTokenEnc: encSecret(cur.botToken, cur.clearSecret, old.botTokenEnc, cur.botTokenEnc),
      })),
      linuxdo: normProvider('linuxdo', (cur, old) => ({
        enabled: bool(cur.enabled, old.enabled ?? false),
        clientId: cur.clientId !== undefined ? cleanStr(cur.clientId, 200) : (old.clientId || ''),
        clientSecretEnc: encSecret(cur.clientSecret, cur.clearSecret, old.clientSecretEnc, cur.clientSecretEnc),
      })),
      wechat: normProvider('wechat', (cur, old) => ({
        enabled: bool(cur.enabled, old.enabled ?? false),
        appId: cur.appId !== undefined ? cleanStr(cur.appId, 200) : (old.appId || ''),
        appSecretEnc: encSecret(cur.appSecret, cur.clearSecret, old.appSecretEnc, cur.appSecretEnc),
      })),
    },
  };
}

export function adminAuthSettingsView(raw) {
  const s = normalizeAuthSettings(raw);
  return {
    passwordLoginEnabled: s.passwordLoginEnabled,
    registrationEnabled: s.registrationEnabled,
    passwordRegistrationEnabled: s.passwordRegistrationEnabled,
    ipRegistrationLimit24h: s.ipRegistrationLimit24h,
    loginMaxFailures: s.loginMaxFailures,
    loginIpMaxFailures: s.loginIpMaxFailures,
    loginWindowMinutes: s.loginWindowMinutes,
    loginLockMinutes: s.loginLockMinutes,
    requireEmailVerificationOnRegister: s.requireEmailVerificationOnRegister,
    emailDomainRestrictionEnabled: s.emailDomainRestrictionEnabled,
    emailAliasRestrictionEnabled: s.emailAliasRestrictionEnabled,
    emailDomainWhitelist: s.emailDomainWhitelist,
    turnstileEnabled: s.turnstileEnabled,
    turnstileSiteKey: s.turnstileSiteKey,
    hasTurnstileSecret: Boolean(s.turnstileSecretKeyEnc),
    oauth: {
      github: { enabled: s.oauth.github.enabled, clientId: s.oauth.github.clientId, hasSecret: Boolean(s.oauth.github.clientSecretEnc) },
      discord: { enabled: s.oauth.discord.enabled, clientId: s.oauth.discord.clientId, hasSecret: Boolean(s.oauth.discord.clientSecretEnc) },
      oidc: {
        enabled: s.oauth.oidc.enabled,
        clientId: s.oauth.oidc.clientId,
        hasSecret: Boolean(s.oauth.oidc.clientSecretEnc),
        authorizationEndpoint: s.oauth.oidc.authorizationEndpoint,
        tokenEndpoint: s.oauth.oidc.tokenEndpoint,
        userinfoEndpoint: s.oauth.oidc.userinfoEndpoint,
        scope: s.oauth.oidc.scope,
      },
      telegram: { enabled: s.oauth.telegram.enabled, botUsername: s.oauth.telegram.botUsername, hasSecret: Boolean(s.oauth.telegram.botTokenEnc) },
      linuxdo: { enabled: s.oauth.linuxdo.enabled, clientId: s.oauth.linuxdo.clientId, hasSecret: Boolean(s.oauth.linuxdo.clientSecretEnc) },
      wechat: { enabled: s.oauth.wechat.enabled, appId: s.oauth.wechat.appId, hasSecret: Boolean(s.oauth.wechat.appSecretEnc) },
    },
  };
}

export function publicAuthOptions(raw) {
  const s = normalizeAuthSettings(raw);
  const enabledOauth = OAUTH_PROVIDERS
    .filter((p) => {
      const cfg = s.oauth[p.id];
      if (!cfg?.enabled) return false;
      if (p.id === 'telegram') return Boolean(cfg.botUsername && cfg.botTokenEnc);
      if (p.id === 'wechat') return Boolean(cfg.appId && cfg.appSecretEnc);
      if (p.id === 'oidc') return Boolean(cfg.clientId && cfg.clientSecretEnc && cfg.authorizationEndpoint && cfg.tokenEndpoint);
      return Boolean(cfg.clientId && cfg.clientSecretEnc);
    })
    .map((p) => ({ id: p.id, name: p.name }));
  return {
    passwordLoginEnabled: s.passwordLoginEnabled,
    registrationEnabled: s.registrationEnabled,
    passwordRegistrationEnabled: s.passwordRegistrationEnabled,
    requireEmailVerificationOnRegister: s.requireEmailVerificationOnRegister,
    emailDomainRestrictionEnabled: s.emailDomainRestrictionEnabled,
    emailAliasRestrictionEnabled: s.emailAliasRestrictionEnabled,
    emailDomainWhitelist: s.emailDomainRestrictionEnabled ? s.emailDomainWhitelist.split(/\r?\n/).filter(Boolean) : [],
    turnstileEnabled: Boolean(s.turnstileEnabled && s.turnstileSiteKey && s.turnstileSecretKeyEnc),
    turnstileSiteKey: s.turnstileEnabled ? s.turnstileSiteKey : '',
    oauthProviders: enabledOauth,
  };
}

export function validateRegistrationPolicy(db, { email, ip = '' } = {}) {
  const s = normalizeAuthSettings(db?.authSettings);
  if (!s.registrationEnabled || !s.passwordRegistrationEnabled) {
    throw Object.assign(new Error('当前未开放账户注册'), { status: 403, code: 'REGISTRATION_DISABLED' });
  }
  const cleanEmail = String(email || '').trim().toLowerCase();
  const at = cleanEmail.indexOf('@');
  if (at > 0) {
    const local = cleanEmail.slice(0, at);
    const domain = cleanEmail.slice(at + 1);
    if (s.emailAliasRestrictionEnabled && local.includes('+')) {
      throw Object.assign(new Error('不允许使用含 + 别名的邮箱地址注册'), { status: 400, code: 'EMAIL_ALIAS_FORBIDDEN' });
    }
    if (s.emailDomainRestrictionEnabled) {
      const whitelist = new Set(s.emailDomainWhitelist.split(/\r?\n/).map((d) => d.trim().toLowerCase()).filter(Boolean));
      if (!whitelist.size || !whitelist.has(domain)) {
        throw Object.assign(new Error('当前邮箱域名不在允许注册的白名单内'), { status: 400, code: 'EMAIL_DOMAIN_FORBIDDEN' });
      }
    }
  }
  if (s.ipRegistrationLimit24h > 0 && ip) {
    const cutoff = Date.now() - 24 * 3600 * 1000;
    const recentCount = (db.users || []).filter((u) => u.registeredIp === ip && Date.parse(u.createdAt || 0) >= cutoff).length;
    if (recentCount >= s.ipRegistrationLimit24h) {
      throw Object.assign(new Error(`同一 IP 24 小时内最多注册 ${s.ipRegistrationLimit24h} 个账户`), { status: 429, code: 'IP_REGISTRATION_LIMIT' });
    }
  }
  return s;
}

export async function verifyTurnstileToken({ settings, token, ip = '', vault = null, fetchImpl = fetch } = {}) {
  const s = normalizeAuthSettings(settings);
  if (!s.turnstileEnabled) return { ok: true, skipped: true };
  if (!s.turnstileSiteKey || !s.turnstileSecretKeyEnc || !vault) {
    throw Object.assign(new Error('Cloudflare Turnstile 密钥未配置完整'), { status: 503, code: 'TURNSTILE_MISCONFIGURED' });
  }
  const responseToken = cleanStr(token, 4096);
  if (!responseToken) {
    throw Object.assign(new Error('请先完成机器人人机验证'), { status: 400, code: 'TURNSTILE_REQUIRED' });
  }
  const secretKey = vault.decrypt(s.turnstileSecretKeyEnc);
  const body = new URLSearchParams({ secret: secretKey, response: responseToken, ...(ip ? { remoteip: ip } : {}) });
  const { ok, data } = await authFetchJson(fetchImpl, 'https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!ok || !data?.success) {
    throw Object.assign(new Error('人机验证失败或已过期，请刷新后重试'), { status: 400, code: 'TURNSTILE_FAILED' });
  }
  return { ok: true };
}

export function buildOAuthAuthorizeUrl({ provider, settings, callbackUrl, stateToken }) {
  const s = normalizeAuthSettings(settings);
  const cfg = s.oauth?.[provider];
  if (!cfg?.enabled) throw Object.assign(new Error('该 OAuth 登录方式未启用'), { status: 400, code: 'OAUTH_DISABLED' });
  if (provider === 'github') {
    const u = new URL('https://github.com/login/oauth/authorize');
    u.searchParams.set('client_id', cfg.clientId);
    u.searchParams.set('redirect_uri', callbackUrl);
    u.searchParams.set('scope', 'read:user user:email');
    u.searchParams.set('state', stateToken);
    return u.toString();
  }
  if (provider === 'discord') {
    const u = new URL('https://discord.com/api/oauth2/authorize');
    u.searchParams.set('client_id', cfg.clientId);
    u.searchParams.set('redirect_uri', callbackUrl);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'identify email');
    u.searchParams.set('state', stateToken);
    return u.toString();
  }
  if (provider === 'oidc') {
    const u = new URL(cfg.authorizationEndpoint);
    u.searchParams.set('client_id', cfg.clientId);
    u.searchParams.set('redirect_uri', callbackUrl);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', cfg.scope || 'openid profile email');
    u.searchParams.set('state', stateToken);
    return u.toString();
  }
  if (provider === 'linuxdo') {
    const u = new URL('https://connect.linux.do/oauth2/authorize');
    u.searchParams.set('client_id', cfg.clientId);
    u.searchParams.set('redirect_uri', callbackUrl);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'user');
    u.searchParams.set('state', stateToken);
    return u.toString();
  }
  if (provider === 'wechat') {
    const u = new URL('https://open.weixin.qq.com/connect/qrconnect');
    u.searchParams.set('appid', cfg.appId);
    u.searchParams.set('redirect_uri', callbackUrl);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'snsapi_login');
    u.searchParams.set('state', stateToken);
    return u.toString() + '#wechat_redirect';
  }
  if (provider === 'telegram') {
    const u = new URL('https://oauth.telegram.org/auth');
    u.searchParams.set('bot_id', '');
    u.searchParams.set('origin', new URL(callbackUrl).origin);
    u.searchParams.set('return_to', callbackUrl);
    return { botUsername: cfg.botUsername, callbackUrl, stateToken, widgetMode: true };
  }
  throw Object.assign(new Error('不支持的 OAuth 提供商'), { status: 400, code: 'OAUTH_PROVIDER_INVALID' });
}

export async function exchangeOAuthUser({ provider, query = {}, settings, callbackUrl, vault, fetchImpl = fetch } = {}) {
  const s = normalizeAuthSettings(settings);
  const cfg = s.oauth?.[provider];
  if (!cfg?.enabled) throw Object.assign(new Error('该 OAuth 登录方式未启用'), { status: 400, code: 'OAUTH_DISABLED' });
  if (!vault) throw Object.assign(new Error('VAULT_KEY 未配置'), { status: 503, code: 'VAULT_NOT_CONFIGURED' });

  if (provider === 'telegram') {
    const botToken = vault.decrypt(cfg.botTokenEnc);
    const { hash, ...rest } = query;
    if (!hash || !rest.id) throw Object.assign(new Error('Telegram 授权参数无效'), { status: 400, code: 'OAUTH_FAILED' });
    const authDate = Number(rest.auth_date);
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (!Number.isSafeInteger(authDate) || authDate > nowSeconds + 30 || nowSeconds - authDate > 300) {
      throw Object.assign(new Error('Telegram 登录授权已过期，请重新登录'), { status: 400, code: 'OAUTH_EXPIRED' });
    }
    const dataCheck = Object.keys(rest).filter((k) => rest[k] !== undefined && rest[k] !== '').sort().map((k) => `${k}=${rest[k]}`).join('\n');
    const secretKey = crypto.createHash('sha256').update(botToken).digest();
    const expectedHash = crypto.createHmac('sha256', secretKey).update(dataCheck).digest('hex');
    const expected = Buffer.from(expectedHash, 'hex');
    const actual = Buffer.from(String(hash), 'hex');
    if (!/^[a-f0-9]{64}$/i.test(String(hash)) || !crypto.timingSafeEqual(expected, actual)) {
      throw Object.assign(new Error('Telegram 签名校验失败'), { status: 400, code: 'OAUTH_FAILED' });
    }
    return {
      provider: 'telegram',
      externalId: String(rest.id),
      username: rest.username || `tg_${rest.id}`,
      name: [rest.first_name, rest.last_name].filter(Boolean).join(' ') || rest.username || `TG 用户 ${rest.id}`,
      email: '',
    };
  }

  const code = cleanStr(query.code, 1000);
  if (!code) throw Object.assign(new Error('缺少 OAuth 授权码'), { status: 400, code: 'OAUTH_CODE_MISSING' });

  if (provider === 'wechat') {
    const appSecret = vault.decrypt(cfg.appSecretEnc);
    const { ok, data: tokenJson } = await authFetchJson(fetchImpl, `https://api.weixin.qq.com/sns/oauth2/access_token?appid=${encodeURIComponent(cfg.appId)}&secret=${encodeURIComponent(appSecret)}&code=${encodeURIComponent(code)}&grant_type=authorization_code`);
    if (ok === false || !tokenJson?.access_token || !tokenJson.openid) throw Object.assign(new Error('微信授权失败'), { status: 400, code: 'OAUTH_FAILED' });
    const { ok: infoOk, data: info } = await authFetchJson(fetchImpl, `https://api.weixin.qq.com/sns/userinfo?access_token=${encodeURIComponent(tokenJson.access_token)}&openid=${encodeURIComponent(tokenJson.openid)}`);
    if (infoOk === false || !info || info.errcode) throw Object.assign(new Error('微信用户资料获取失败'), { status: 400, code: 'OAUTH_FAILED' });
    return { provider: 'wechat', externalId: String(info.unionid || tokenJson.openid), username: `wx_${String(tokenJson.openid).slice(0, 12)}`, name: info.nickname || '微信用户', email: '' };
  }

  const clientSecret = vault.decrypt(cfg.clientSecretEnc);
  const tokenEndpoint = provider === 'github'
    ? 'https://github.com/login/oauth/access_token'
    : provider === 'discord'
      ? 'https://discord.com/api/oauth2/token'
      : provider === 'linuxdo'
        ? 'https://connect.linux.do/oauth2/token'
        : cfg.tokenEndpoint;
  const tokenParams = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: callbackUrl,
    grant_type: 'authorization_code',
  });
  const { ok: tokenOk, data: tokenJson } = await authFetchJson(fetchImpl, tokenEndpoint, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenParams.toString(),
  });
  const accessToken = tokenJson?.access_token;
  if (tokenOk === false || !accessToken) throw Object.assign(new Error('OAuth 获取令牌失败'), { status: 400, code: 'OAUTH_FAILED' });

  const userinfoUrl = provider === 'github'
    ? 'https://api.github.com/user'
    : provider === 'discord'
      ? 'https://discord.com/api/users/@me'
      : provider === 'linuxdo'
        ? 'https://connect.linux.do/api/user'
        : cfg.userinfoEndpoint;
  const { ok: userOk, data: profile } = await authFetchJson(fetchImpl, userinfoUrl, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}`, 'User-Agent': 'idc-finance-clone/1.0' },
  });
  const extId = userOk === false ? '' : String(profile?.id || profile?.sub || '');
  if (!extId) throw Object.assign(new Error('未能读取第三方账户 ID'), { status: 400, code: 'OAUTH_FAILED' });
  let verifiedEmail = '';
  if (provider === 'github') {
    try {
      const { ok: emailsOk, data: emails } = await authFetchJson(fetchImpl, 'https://api.github.com/user/emails', {
        headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}`, 'User-Agent': 'idc-finance-clone/1.0' },
      });
      const primary = emailsOk !== false && Array.isArray(emails) ? (emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified)) : null;
      if (primary?.email) verifiedEmail = String(primary.email).trim().toLowerCase();
    } catch { /* optional */ }
  }
  if (['discord', 'oidc', 'linuxdo'].includes(provider) && (provider === 'discord' ? profile.verified : profile.email_verified) === true) {
    verifiedEmail = String(profile.email || '').trim().toLowerCase();
  }
  return {
    provider,
    externalId: extId,
    username: String(profile.login || profile.username || profile.preferred_username || `${provider}_${extId}`),
    name: String(profile.name || profile.global_name || profile.username || profile.login || `${provider} 用户`),
    email: verifiedEmail,
    emailVerified: Boolean(verifiedEmail),
  };
}

export function findOrCreateOAuthUser(db, profile, { ip = '' } = {}) {
  const provider = profile.provider;
  const externalId = String(profile.externalId);
  let user = (db.users || []).find((u) => u.oauthBindings?.[provider]?.id === externalId);
  const verifiedEmail = profile.emailVerified === true ? cleanStr(profile.email, 254).toLowerCase() : '';
  if (!user && verifiedEmail) {
    user = db.users.find((u) => u.email?.toLowerCase() === verifiedEmail);
    if (user && ['admin', 'super_admin'].includes(user.role)) {
      throw Object.assign(new Error('管理员账号不支持通过邮箱自动关联 OAuth'), { status: 403, code: 'OAUTH_ADMIN_LINK_REQUIRED' });
    }
  }
  if (user) {
    if (user.disabled) throw Object.assign(new Error('该账户已被禁用，请联系管理员'), { status: 403, code: 'ACCOUNT_DISABLED' });
    user.oauthBindings ||= {};
    user.oauthBindings[provider] = { id: externalId, username: profile.username, linkedAt: now() };
    user.updatedAt = now();
    log(db, user, `通过 ${provider} OAuth 登录`);
    return user;
  }
  const s = normalizeAuthSettings(db?.authSettings);
  if (!s.registrationEnabled) {
    throw Object.assign(new Error('平台已关闭新用户注册，请先联系管理员开通或绑定已有账户'), { status: 403, code: 'REGISTRATION_DISABLED' });
  }
  let baseUsername = normalizeUsername(String(profile.username || '').replace(/[^A-Za-z0-9_.-]/g, '_')) || `${provider}_${externalId.slice(0, 8)}`;
  let candidateUsername = baseUsername;
  let n = 1;
  while ((db.users || []).some((u) => u.username?.toLowerCase() === candidateUsername.toLowerCase())) {
    candidateUsername = `${baseUsername.slice(0, 26)}_${n++}`;
  }
  const created = addUser(db, {
    email: verifiedEmail,
    name: String(profile.name || candidateUsername).slice(0, 60),
    username: candidateUsername,
    password: secret(16),
    role: 'customer',
  });
  created.oauthBindings = { [provider]: { id: externalId, username: profile.username, linkedAt: now() } };
  if (verifiedEmail) created.emailVerifiedAt = now();
  if (ip) created.registeredIp = ip;
  log(db, created, `通过 ${provider} OAuth 注册并登录`);
  return created;
}
