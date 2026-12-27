import { domainToASCII } from 'node:url';
import { gatewayAgentVersion, gatewaySubnetContains, privateGatewayIp } from './web-gateway.mjs';
import { accountsFor, attachStandaloneCertificate, certificateView, changeAccount, changeCertificate, httpOnly, setHttpOnly, standaloneCertificatesFor } from './website-certificates.mjs';
import { publicPolicy, reviewScope, websitePolicy } from './website-policy.mjs';
import { websiteAgent } from './website-agent.mjs';
import { queueWebsites } from './jobs.mjs';
import { addRow, log, now, secret } from './store.mjs';
import { adminLlmSettingsView, normalizeLlmSettings, testLlmConnection } from './llm-assistant.mjs';
import { templateNodeScope } from './template-delivery.mjs';

export const WEBSITE_REVIEW_CATEGORIES = Object.freeze([
  ['adult', '色情内容'],
  ['gambling', '赌博博彩'],
  ['phishing', '钓鱼诈骗'],
  ['malware', '恶意软件'],
  ['impersonation', '仿冒欺诈'],
  ['illegal_trade', '非法交易'],
  ['spam', '垃圾广告'],
]);
const websiteReviewCategoryIds = new Set(WEBSITE_REVIEW_CATEGORIES.map(([id]) => id));
const defaultWebsiteReviewCategories = WEBSITE_REVIEW_CATEGORIES.map(([id]) => id);

export const DEFAULT_WEBSITE_PROXY = Object.freeze({
  forceHttps: false,
  compression: 'off',
  path: '',
  modifier: 'prefix',
  upstreamHost: '',
  upstreamSni: '',
  tlsVerify: true,
  requestHeaders: [],
  responseHeaders: [],
  accessLog: false,
  websocket: true,
  cors: false,
  allowOrigins: '*',
  allowMethods: 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
  allowHeaders: 'Authorization, Content-Type',
  allowCredentials: false,
  preflight: true,
  browserCache: 'noModify',
  browserCacheTime: 0,
  browserCacheUnit: 'h',
});

const headerName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/;

function normalizeHeaderList(input) {
  const source = Array.isArray(input) ? input : [];
  if (source.length > 16) reject('高级代理请求头数量不能超过 16 个', 400);
  return source.slice(0, 16).flatMap(item => {
    const name = String(item?.name || '').trim();
    const value = String(item?.value || '').trim();
    if (!headerName.test(name) || /^[#+-]|`/.test(name) || !value || Buffer.byteLength(value) > 512 || /[\r\n{}\x00`]/.test(value)) reject('高级代理请求头格式错误', 400);
    return [{ name, value }];
  });
}

export function normalizeWebsiteProxy(input, existing = null) {
  const base = existing && typeof existing === 'object' ? existing : DEFAULT_WEBSITE_PROXY;
  const src = input && typeof input === 'object' ? input : {};
  const compression = ['off', 'gzip', 'zstd', 'gzip zstd'].includes(src.compression) ? src.compression : (base.compression || 'off');
  const path = String(src.path ?? base.path ?? '').trim().replace(/\/+$/, '');
  if (path && (path.length > 160 || !/^\/[a-zA-Z0-9._~/-]+$/.test(path) || path.includes('//') || path.split('/').some(segment => ['.', '..'].includes(segment)))) {
    reject('反向代理路径格式错误', 400);
  }
  const modifier = ['prefix', 'exact'].includes(src.modifier) ? src.modifier : (base.modifier || 'prefix');
  const requestHeaders = normalizeHeaderList(src.requestHeaders ?? base.requestHeaders);
  const hostHeader = requestHeaders.findLast(header => header.name.toLowerCase() === 'host');
  const host = String(hostHeader?.value ?? src.upstreamHost ?? base.upstreamHost ?? '').trim();
  const sni = String(src.upstreamSni ?? base.upstreamSni ?? '').trim().slice(0, 253);
  const validHost = value => !value || /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::[0-9]{1,5})?$/i.test(value);
  const port = Number(host.split(':')[1] || 1);
  if (host.length > 253 || !validHost(host) || port < 1 || port > 65535 || !validHost(sni) || sni.includes(':')) reject('高级代理中的回源 Host 或 SNI 格式错误', 400);
  const cors = bool(src.cors, base.cors ?? false);
  const allowOrigins = String(src.allowOrigins ?? base.allowOrigins ?? '*').trim();
  const allowMethods = String(src.allowMethods ?? base.allowMethods ?? '').trim();
  const allowHeaders = String(src.allowHeaders ?? base.allowHeaders ?? '').trim();
  const allowCredentials = cors && bool(src.allowCredentials, base.allowCredentials ?? false);
  for (const [value, label, max] of [[allowOrigins, '跨域来源', 512], [allowMethods, '跨域方法', 256], [allowHeaders, '跨域请求头', 512]]) {
    if (value.length > max || /[\r\n{}\x00`]/.test(value)) reject(label + '格式错误', 400);
  }
  if (cors && allowOrigins !== '*' && !/^https?:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?$/i.test(allowOrigins)) reject('跨域来源应为完整的 HTTP 或 HTTPS 来源，或 *', 400);
  if (cors && allowCredentials && allowOrigins === '*') reject('允许携带凭据时不能使用 * 作为跨域来源', 400);
  const browserCache = ['enable', 'disable', 'noModify'].includes(src.browserCache) ? src.browserCache : (base.browserCache || 'noModify');
  const browserCacheTime = Number(src.browserCacheTime ?? base.browserCacheTime ?? 0);
  const browserCacheUnit = ['s', 'm', 'h', 'd', 'w'].includes(src.browserCacheUnit) ? src.browserCacheUnit : (base.browserCacheUnit || 'h');
  if (!Number.isInteger(browserCacheTime) || browserCacheTime < 0 || browserCacheTime > 3650) reject('浏览器缓存时间应为 0 至 3650', 400);
  return {
    forceHttps: bool(src.forceHttps, base.forceHttps ?? false),
    compression,
    path,
    modifier,
    upstreamHost: host,
    upstreamSni: sni,
    tlsVerify: bool(src.tlsVerify, base.tlsVerify ?? true),
    requestHeaders: requestHeaders.filter(header => header.name.toLowerCase() !== 'host'),
    responseHeaders: normalizeHeaderList(src.responseHeaders ?? base.responseHeaders),
    accessLog: bool(src.accessLog, base.accessLog ?? false),
    websocket: bool(src.websocket, base.websocket ?? true),
    cors,
    allowOrigins: cors ? allowOrigins : '',
    allowMethods: cors ? allowMethods : '',
    allowHeaders: cors ? allowHeaders : '',
    allowCredentials,
    preflight: cors && bool(src.preflight, base.preflight ?? true),
    browserCache,
    browserCacheTime: browserCache === 'enable' ? browserCacheTime : 0,
    browserCacheUnit,
  };
}

const bool = (value, fallback) => value === undefined || value === null ? fallback : value === true || value === 'true' || value === '1' || value === 1 || value === 'on';

export function normalizeWebsiteReviewCategories(input, existing) {
  const fallback = Array.isArray(existing) ? existing : defaultWebsiteReviewCategories;
  const source = Array.isArray(input) ? input : fallback;
  return [...new Set(source.filter(id => typeof id === 'string' && websiteReviewCategoryIds.has(id)))];
}

function websiteReviewSettingsView(raw) {
  return { ...adminLlmSettingsView(raw), blockedCategories: normalizeWebsiteReviewCategories(raw?.blockedCategories) };
}

function reject(message, status = 409) {
  throw Object.assign(new Error(message), { status, code: 'WEBSITE_INVALID' });
}

export function siteDomains(input, mode = 'isolated') {
  if (!['isolated', 'public'].includes(mode)) reject('网关模式无效');
  if (!Array.isArray(input) || !input.length || input.length > 5) reject('每个网站可绑定 1 至 5 个域名', 400);
  const domains = input.map(raw => {
    if (typeof raw !== 'string' || /[\s\x00-\x1f%/\\?#:@]/.test(raw)) reject('域名格式错误', 400);
    const name = domainToASCII(raw).toLowerCase().replace(/\.$/, '');
    const local = name.endsWith('.test');
    if (name.length > 253 || !/\.[a-z0-9-]*[a-z][a-z0-9-]*$/.test(name) || (mode === 'isolated' && !local) || (mode === 'public' && local) || !name.split('.').every(label =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
      reject(mode === 'isolated' ? '隔离网关仅支持 .test 测试域名' : '生产网关需要可公开解析的正式域名', 400);
    }
    return name;
  });
  if (new Set(domains).size !== domains.length) reject('域名重复', 400);
  return domains;
}

export function websiteOrigin(db, instance, gateway, previousId) {
  const owner = db.users.find(user => user.id === instance?.userId);
  const node = db.computeNodes.find(row => row.id === gateway?.nodeId);
  if (!owner || owner.disabled || !instance?.pve?.identity || !instance.pve.vmid || instance.networkMode !== 'nat'
      || (process.env.IDENTITY_REQUIRED === '1' && owner.role !== 'admin' && owner.realnameStatus !== 'approved')
      || instance.pve.nodeId !== gateway?.nodeId || !node?.enabled || node.driverType !== 'pve' || !node.ssh?.enabled
      || !['isolated', 'public'].includes(gateway.gatewayMode) || !gateway.gatewayIdentity || gateway.gatewayScope !== templateNodeScope(node)
      || gateway.gatewayDeleting
      || !['running','active','stopped'].includes(instance.status) || instance.lifecycleAction || instance.pendingNetworkChange
      || (instance.expiresAt && !(Date.parse(instance.expiresAt) > Date.now()))) return null;
  const ip = instance.ip || instance.ipv4;
  const network = gateway.gatewayNetwork;
  if (!privateGatewayIp(ip) || (!network && ip.startsWith('10.0.2.'))) return null;
  if (network && (!gatewaySubnetContains(network, ip) || network.ip === ip)) return null;
  const entries = db.ipAddresses.filter(row => row.ip === ip && row.nodeId === node.id);
  const entry = entries[0];
  if (entries.length !== 1 || entry.poolType !== 'nat' || entry.status !== 'allocated' || entry.instanceId !== instance.id
      || entry.gatewayReservation || (entry.websiteGatewayId && entry.websiteGatewayId !== gateway.id && entry.websiteGatewayId !== previousId)
      || entry.gateway === ip || node.ssh.host === ip || URL.parse(node.pve?.endpoint)?.hostname === ip
      || URL.parse(node.ikuai?.endpoint)?.hostname === ip || db.infraVms.some(row => row.nodeId === node.id && row.managementIp === ip)
      || db.instances.some(row => row.id !== instance.id && row.status !== 'deleted' && row.pve?.nodeId === node.id && (row.ip || row.ipv4) === ip)) return null;
  return entry;
}

// A legacy gateway stays responsible for the instance until it confirms route removal.
export function websiteGateway(db, instance) {
  if (!instance) return null;
  const sites = (db.websites || []).filter(row => row.instanceId === instance.id);
  const assigned = sites[0]?.gatewayId;
  const current = db.infraVms.find(row => row.id === assigned);
  if (sites.length && (!current || !['isolated', 'public'].includes(current.gatewayMode) || current.nodeId !== instance.pve?.nodeId
      || sites.some(site => site.gatewayId !== assigned || site.userId !== instance.userId))) return null;
  if (current?.gatewayNetwork) return websiteOrigin(db, instance, current) ? current : null;
  return db.infraVms.find(row => row.gatewayNetwork && websiteOrigin(db, instance, row, assigned)) || null;
}

export function resolveWebsiteLimit(instance = null, node = null, db = null) {
  const values = [
    instance?.maxWebsites,
    (db?.products || []).find(row => row.id === instance?.productId)?.maxWebsites,
    instance?.product?.maxWebsites,
    node?.maxWebsitesPerInstance,
  ];
  for (const value of values) {
    if (value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0) {
      return Math.trunc(Number(value));
    }
  }
  return 3;
}

function websitePanel(db, user, admin, instanceId = null) {
  const matchesInstance = id => instanceId === null || String(id) === instanceId;
  const gateways = db.infraVms.filter(row => ['isolated', 'public'].includes(row.gatewayMode));
  const instances = [];
  for (const vm of db.instances) {
    if (!matchesInstance(vm.id) || (!admin && vm.userId !== user.id)) continue;
    const gateway = websiteGateway(db, vm);
    if (!gateway) continue;
    const node = db.computeNodes.find(row => row.id === vm.pve?.nodeId || row.id === vm.node);
    instances.push({ id: vm.id, userId: vm.userId, name: vm.name, ip: vm.ip || vm.ipv4, gatewayMode: gateway.gatewayMode, advanced: gateway.gatewayVersion === gatewayAgentVersion,
      used: (db.websites || []).filter(row => row.instanceId === vm.id).length, limit: resolveWebsiteLimit(vm, node, db) });
  }
  const websites = (db.websites || []).filter(row => matchesInstance(row.instanceId) && (admin || row.userId === user.id)).flatMap(site => {
    const vm = db.instances.find(row => row.id === site.instanceId);
    const owned = vm?.userId === site.userId && vm.status !== 'deleted';
    if (instanceId !== null && !owned) return [];
    const gateway = gateways.find(row => row.id === site.gatewayId);
    return { id: site.id, instanceId: site.instanceId, name: owned ? vm.name : '', domains: site.domains,
      ...(instanceId !== null && { originIp: vm.ip || vm.ipv4 }),
      protocol: site.protocol, port: site.port, group: site.group, notes: site.notes, token: site.token,
      status: owned || site.removing ? site.status : 'offline', enabled: site.enabled, blocked: site.blocked, removing: Boolean(site.removing),
      verifiedAt: site.verifiedAt, review: site.review && { at: site.review.at, score: site.review.score, manual: site.review.manual, reason: site.review.reason },
      appeal: site.appeal, reviewFailure: site.reviewFailure,
      ...(!admin && { certificates: site.certificates || {} }),
      proxy: site.proxy,
      policy: publicPolicy(site.policy),
      ...(!admin && { tls: certificateView(db, site, user), generation: site.generation }),
      advanced: gateway?.gatewayVersion === gatewayAgentVersion,
      ...(!admin && { certificateErrors: site.certificateErrors || {} }),
      gatewayMode: gateway?.gatewayMode, gatewayIp: gateway?.gatewayNetwork?.ip, publicIngress: gateway?.gatewayNetwork?.publicIngress,
      ...(admin && { userId: site.userId, gatewayId: site.gatewayId,
        history: (site.history || []).filter(item => Date.parse(item.at) > Date.now() - 30 * 86400000) }) };
  });
  return { websites, instances, accounts: admin ? [] : accountsFor(db, user), standaloneCertificates: admin ? [] : standaloneCertificatesFor(db, user), agentVersion: gatewayAgentVersion, ...(admin && { settings: websiteReviewSettingsView(db.websiteReview),
    gateways: gateways.map(({ id, nodeId, vmid, name, gatewayVersion, gatewayCheckedAt, gatewayError, gatewayNetwork, gatewayIngress, gatewayMode }) =>
      ({ id, nodeId, vmid, name, gatewayVersion, gatewayCheckedAt, gatewayError, ip: gatewayNetwork?.ip, publicIngress: gatewayNetwork?.publicIngress, gatewayIngress, gatewayMode })) }) };
}

function siteHttpOnly(names, mode) {
  return Array.isArray(names) && !names.length ? [] : siteDomains(names, mode);
}

function saveSite(db, user, admin, body, site) {
  const instance = db.instances.find(row => row.id === (site?.instanceId ?? body.instanceId));
  if (!instance || (!admin && instance.userId !== user.id) || (site && instance.userId !== site.userId)) reject('实例不存在', 404);
  const assigned = site || db.websites?.find(row => row.instanceId === instance.id);
  const gateway = websiteGateway(db, instance) || (site && db.infraVms.find(row => row.id === site.gatewayId && websiteOrigin(db, instance, row)));
  if (!gateway) {
    reject('请检查隔离网关和实例 NAT 地址分配');
  }
  const domains = siteDomains(body.domains, gateway.gatewayMode);
  if (site && body.generation != null && body.generation !== site.generation) reject('网站配置已更新，请刷新后重试');
  if (!Number.isInteger(body.port) || body.port < 1 || body.port > 65535 || !['http','https'].includes(body.protocol)
      || ['ip','address','origin','privateIp','gatewayId','userId'].some(key => key in body)) reject('请检查回源协议和端口', 400);
  db.websites ||= [];
  if (!site) {
    const node = db.computeNodes.find(row => row.id === instance.pve?.nodeId || row.id === instance.node);
    const limit = resolveWebsiteLimit(instance, node, db);
    const used = db.websites.filter(row => row.instanceId === instance.id).length;
    if (limit > 0 && used >= limit) reject(`每台实例最多创建 ${limit} 个网站`);
  }
  if (db.websites.some(other => other.id !== site?.id && other.domains.some(domain => domains.includes(domain)))) reject('域名已被绑定');
  const platform = URL.parse(db.branding?.serverUrl)?.hostname;
  if (platform && domains.some(domain => domain === platform || domain.endsWith('.' + platform))) reject('平台保留域名');
  const policy = body.policy ? websitePolicy(body.policy, site?.policy, body.port, gateway) : site?.policy;
  const proxy = body.proxy ? normalizeWebsiteProxy(body.proxy, site?.proxy) : site?.proxy;
  if (policy?.ports?.includes(body.port)) reject('负载均衡端口不能与主端口重复');
  const disabled = body.httpOnlyDomains === undefined ? domains.filter(name => httpOnly(site, name)) : siteHttpOnly(body.httpOnlyDomains, gateway.gatewayMode);
  if ((policy?.username || policy?.hsts) && (disabled.length || !proxy?.forceHttps)) reject('密码访问和 HSTS 需要所有域名开启 HTTPS 并强制跳转');
  const row = site || addRow(db, 'websites', { userId: instance.userId, instanceId: instance.id, gatewayId: assigned?.gatewayId ?? gateway.id,
    enabled: true, blocked: false, generation: 0 });
  if (!site && row.gatewayId !== gateway.id) row.awaitingMigration = true;
  const changedDomains = JSON.stringify(row.domains) !== JSON.stringify(domains);
  if (changedDomains || row.port !== body.port || row.protocol !== body.protocol || JSON.stringify(reviewScope(row)) !== JSON.stringify(reviewScope({ policy, proxy }))) {
    if (changedDomains) {
      row.tls = Object.fromEntries(domains.filter(name => row.tls?.[name]).map(name => [name, row.tls[name]]));
      for (const item of Object.values(row.tls)) delete item.jobId;
      Object.assign(row, { token: secret(24), verifiedAt: '', certificates: {}, observedTls: {}, certificateErrors: {}, certCheckedAt: '' });
    }
    Object.assign(row, { domains, protocol: body.protocol, port: body.port, review: null, appeal: '', lastAttempt: '' });
    delete row.reviewFailure;
  }
  let attachedCertificate = false;
  for (const domain of domains) attachedCertificate = attachStandaloneCertificate(db, row, domain, gateway) || attachedCertificate;
  setHttpOnly(db, row, disabled, gateway);
  row.notes = String(body.notes || '').trim().slice(0, 200);
  row.group = String(body.group || '').trim().slice(0, 40);
  row.proxy = proxy;
  row.policy = policy;
  if (attachedCertificate) {
    row.generation++;
    row.status = row.removing ? 'removing' : 'pending';
    row.updatedAt = now();
    queueWebsites(db, row.gatewayId);
  }
  return row;
}

export function changeSites(db, user, admin, body) {
  const action = body.action;
  if (admin && ['create', 'edit', 'start', 'stop', 'delete', 'check'].includes(action)) reject('运营网站管理仅支持查看和审核操作', 403);
  const ids = Array.isArray(body.ids) ? [...new Set(body.ids)] : [];
  if (action === 'create' ? ids.length !== 0 : !ids.length || ids.length > 100) reject('请检查网站选择', 400);
  const selected = ids.map(id => {
    const site = db.websites?.find(row => row.id === id && (admin || row.userId === user.id));
    if (!site) reject('网站不存在', 404);
    if (site.removing && action !== 'delete') reject('正在清理网关配置');
    return site;
  });
  if (action === 'create' || action === 'edit') {
    if (selected.length > 1) reject('请选择单个网站', 400);
    selected[0] = saveSite(db, user, admin, body, selected[0]);
  } else if (action === 'appeal') {
    if (selected.length !== 1 || !selected[0].blocked || typeof body.appeal !== 'string' || !body.appeal.trim()) reject('请检查申诉信息', 400);
    selected[0].appeal = body.appeal.trim().slice(0, 1000);
  } else if (admin && action === 'approve') {
    const site = selected[0];
    if (selected.length !== 1 || !site.blocked || !site.review || site.review.at !== body.reviewedAt
        || typeof body.reason !== 'string' || !body.reason.trim()) reject('请核对审核记录并填写复审意见');
    const decision = { at: now(), reason: body.reason.trim().slice(0, 200), manual: true, actorId: user.id };
    site.history = [decision, ...(site.history || [])].slice(0, 250);
    site.review = { ...decision, fingerprint: site.review.fingerprint };
    site.blocked = false;
    site.appeal = '';
  } else if (!['start','stop','delete','check'].includes(action) && !(admin && ['block','recheck'].includes(action))) {
    reject('无权执行该操作', 403);
  }
  if (action === 'start' && selected.some(row => row.blocked)) reject('暂停中的网站需要管理员复审');
  for (const row of selected) {
    if (action === 'start' || action === 'stop') row.enabled = action === 'start';
    if (action === 'delete') row.removing = true;
    if (action === 'block') row.blocked = true;
    if (action === 'recheck') {
      Object.assign(row, { blocked: false, review: null, appeal: '', lastAttempt: '' });
      delete row.reviewFailure;
    }
    if (action === 'check') row.verifiedAt = '';
    row.generation++;
    row.status = row.removing ? 'removing' : row.awaitingMigration ? 'migrating' : 'pending';
    row.updatedAt = now();
    queueWebsites(db, row.gatewayId);
    log(db, user, '网站 #' + row.id + ' · ' + action, { instanceId: row.instanceId });
  }
  if (action === 'delete') {
    const deletedIds = new Set(selected.map(row => row.id));
    db.websites = db.websites.filter(row => !deletedIds.has(row.id));
  }
  return { ids: selected.map(row => row.id) };
}

function certificateGateway(db, user, admin, id) {
  const site = db.websites?.find(row => row.id === Number(id) && (admin || row.userId === user.id));
  if (!site || site.removing) reject('网站不存在', 404);
  const instance = db.instances.find(row => row.id === site.instanceId && row.userId === site.userId);
  const gateway = db.infraVms.find(row => row.id === site.gatewayId);
  if (site.status !== 'active' || !site.enabled || site.blocked || !gateway?.gatewayNetwork
      || gateway.gatewayMode !== 'isolated'
      || !websiteOrigin(db, instance, gateway)) reject('本地根证书暂不可用');
  return gateway;
}

export function registerWebsiteRoutes(addRoute, agentFactory = websiteAgent) {
  for (const admin of [false, true]) {
    const path = admin ? '/admin/websites' : '/websites';
    const access = admin ? 'admin' : 'customer';
    if (!admin) {
      addRoute('POST', path + '/accounts', access, '账户设置 → Account', c => c.write(db => changeAccount(db, c.user, c.vault, c.body)));
      addRoute('POST', path + '/certificates', access, '证书设置 → { domain } 或 { count }', c => c.write(db => changeCertificate(db, c.user, false, c.vault, c.body)));
    }
    addRoute('GET', path + '/:id/logs', access, '网站 ID → { entries }', async c => {
      const lookup = db => db.websites.find(site => site.id === Number(c.params.id) && !site.removing && (admin || site.userId === c.user.id));
      const site = lookup(c.db);
      if (!site) reject('网站不存在', 404);
      const gateway = c.db.infraVms.find(row => row.id === site.gatewayId);
      const node = c.db.computeNodes.find(row => row.id === gateway?.nodeId);
      if (!node || !site.proxy?.accessLog || gateway.gatewayVersion !== gatewayAgentVersion) reject('请先升级网关并开启访问日志');
      let result;
      try { result = await agentFactory(node, gateway, c.vault).accessLogs(site.id); }
      catch { reject('读取网站日志失败', 503); }
      const latest = lookup(c.read());
      if (!latest || latest.generation !== site.generation || latest.gatewayId !== gateway.id) reject('网站配置已更新，请刷新后重试');
      return { entries: result.entries.filter(row => latest.domains.includes(row.domain)) };
    });
    addRoute('GET', path, access, 'instance? → WebsitePanel', c => websitePanel(c.db, c.user, admin, c.url?.searchParams.get('instance')));
    if (!admin) addRoute('GET', path + '/:id/root-certificate', access, '网站 ID → { pem, fingerprint }', async c => {
      const gateway = certificateGateway(c.db, c.user, admin, c.params.id);
      const node = c.db.computeNodes.find(row => row.id === gateway.nodeId);
      let certificate;
      try { certificate = await agentFactory(node, gateway, c.vault).rootCertificate(); }
      catch { reject('本地根证书暂不可用', 503); }
      const latest = certificateGateway(c.read(), c.user, admin, c.params.id);
      if (latest.id !== gateway.id || latest.gatewayIdentity !== gateway.gatewayIdentity) reject('本地根证书暂不可用');
      return { pem: certificate.pem, fingerprint: certificate.fingerprint };
    });
    addRoute('POST', path, access, '{ action, ids?, instanceId?, domains?, port?, protocol? } → { ids }',
      c => c.write(db => changeSites(db, c.user, admin, c.body)));
  }
  addRoute('POST', '/admin/websites/review/test', 'admin', '{ provider?, baseUrl, model, apiKey? } → LlmConnectionTest', async c => {
    const settings = normalizeLlmSettings({ ...(c.body || {}), enabled: true }, c.db.websiteReview, { vault: c.vault });
    let url;
    try { url = new URL(settings.baseUrl); } catch { reject('请检查审核接口地址', 400); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) reject('请填写 HTTPS 审核接口地址', 400);
    return await testLlmConnection({ settings, vault: c.vault });
  });
  addRoute('PATCH', '/admin/websites/review', 'admin', '{ provider?, baseUrl, model, apiKey?, blockedCategories? } → ReviewSettings', c => c.write(db => {
    const previousCategories = normalizeWebsiteReviewCategories(undefined, db.websiteReview?.blockedCategories);
    const settings = {
      ...normalizeLlmSettings({ ...c.body, enabled: true }, db.websiteReview, { vault: c.vault }),
      blockedCategories: normalizeWebsiteReviewCategories(c.body?.blockedCategories, db.websiteReview?.blockedCategories),
    };
    let url;
    try { url = new URL(settings.baseUrl); } catch { reject('请检查审核接口地址', 400); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) reject('请填写 HTTPS 审核接口地址', 400);
    if (!settings.apiKeyEnc || (db.websiteReview?.baseUrl !== settings.baseUrl && !(typeof c.body.apiKey === 'string' && c.body.apiKey.trim()))) reject('请填写审核接口密钥', 400);
    if (JSON.stringify(previousCategories) !== JSON.stringify(settings.blockedCategories)) {
      for (const site of db.websites || []) {
        site.review = null;
        site.lastAttempt = '';
        site.generation = (site.generation || 0) + 1;
        delete site.reviewFailure;
      }
    }
    db.websiteReview = settings;
    for (const id of new Set(db.websites?.map(site => site.gatewayId))) queueWebsites(db, id);
    log(db, c.user, '更新网站 AI 审核接口');
    return websiteReviewSettingsView(settings);
  }));
}
