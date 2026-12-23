import bcrypt from 'bcryptjs';
import { gatewayAgentVersion } from './web-gateway.mjs';

export function invalid(message, status = 400) {
  throw Object.assign(new Error(message), { status, code: 'WEBSITE_INVALID' });
}

export function needAgent(gateway) {
  if (gateway?.gatewayVersion !== gatewayAgentVersion) invalid('请管理员先将网站网关升级到 ' + gatewayAgentVersion, 409);
}

function pathValue(value) {
  const path = String(value || '').trim().replace(/\/+$/, '');
  if (path && (path.length > 160 || path.includes('//') || !/^\/[a-zA-Z0-9._~/-]+$/.test(path) || path.split('/').some(segment => ['.','..'].includes(segment)))) {
    invalid('路径应以 / 开头，不能包含相对路径、参数或通配符');
  }
  return path;
}

export function websitePolicy(input, previous, port, gateway) {
  const policy = {};
  const folder = pathValue(input.folder);
  if (folder) policy.folder = folder;
  if (input.index) {
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,95}$/.test(input.index)) invalid('默认文档应为单个文件名');
    policy.index = String(input.index);
  }
  if (input.rewriteFrom || input.rewriteTo) {
    policy.rewriteFrom = pathValue(input.rewriteFrom);
    policy.rewriteTo = pathValue(input.rewriteTo);
    if (!policy.rewriteFrom || !policy.rewriteTo) invalid('请填写完整的重写路径');
  }
  const limit = Number(input.maxBodyMB || 0);
  if (!Number.isInteger(limit) || limit < 0 || limit > 10240) invalid('请求体限制应为 0 至 10240 MiB');
  if (limit) policy.maxBodyMB = limit;
  const concurrent = Number(input.maxConcurrent || 0);
  if (!Number.isInteger(concurrent) || concurrent < 0 || concurrent > 10000) invalid('并发限制应为 0 至 10000');
  if (concurrent) policy.maxConcurrent = concurrent;
  if (input.ports?.length) {
    if (!Array.isArray(input.ports) || input.ports.length > 4 || input.ports.some(p => !Number.isInteger(p) || p < 1 || p > 65535)
        || new Set([port, ...input.ports]).size !== input.ports.length + 1) invalid('最多添加 4 个不同的回源端口');
    if (!['round_robin', 'least_conn', 'ip_hash', 'random'].includes(input.balance)) invalid('负载均衡策略无效');
    policy.ports = input.ports;
    policy.balance = input.balance;
  }
  if (input.cors) {
    const value = String(input.cors).trim();
    const url = URL.parse(value);
    if (value !== '*' && (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== value || !/^[a-z0-9.:/-]+$/.test(value))) {
      invalid('跨域来源应为完整的 HTTP 或 HTTPS 来源，或 *');
    }
    policy.cors = value;
  }
  if (input.realIp) policy.realIp = true;
  if (input.hsts) policy.hsts = true;
  if (input.username) {
    if (!/^[a-zA-Z0-9_.-]{1,48}$/.test(input.username)) invalid('访问用户名格式错误');
    policy.username = String(input.username);
    if (input.password) {
      if (typeof input.password !== 'string' || input.password.length < 10 || Buffer.byteLength(input.password) > 72) invalid('访问密码至少 10 个字符，最多 72 字节');
      policy.passwordHash = bcrypt.hashSync(input.password, 10);
    } else if (previous?.username === policy.username && previous.passwordHash) policy.passwordHash = previous.passwordHash;
    else invalid('请填写访问密码');
  } else if (input.password) invalid('请填写访问用户名');
  if (!Object.keys(policy).length) return undefined;
  needAgent(gateway);
  return policy;
}

export function publicPolicy(policy) {
  const { passwordHash, ...settings } = policy || {};
  return { ...settings, hasPassword: Boolean(passwordHash) };
}

export function reviewScope(site) {
  const { folder, index, rewriteFrom, rewriteTo, ports } = site.policy || {};
  const proxy = site.proxy || {};
  return [folder, index, rewriteFrom, rewriteTo, ports, proxy.path, proxy.modifier, proxy.upstreamHost, proxy.upstreamSni,
    proxy.tlsVerify, proxy.requestHeaders, proxy.responseHeaders, proxy.cors, proxy.allowOrigins, proxy.allowMethods,
    proxy.allowHeaders, proxy.allowCredentials, proxy.preflight, proxy.browserCache, proxy.browserCacheTime, proxy.browserCacheUnit]
    .map(value => value || null);
}
