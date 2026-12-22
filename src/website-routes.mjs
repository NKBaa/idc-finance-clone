import { domainToASCII } from 'node:url';
import { gatewaySubnetContains, privateGatewayIp } from './web-gateway.mjs';
import { websiteAgent } from './website-agent.mjs';
import { queueWebsites } from './jobs.mjs';
import { addRow, log, now, secret } from './store.mjs';
import { adminLlmSettingsView, normalizeLlmSettings } from './llm-assistant.mjs';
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

export function siteDomains(input) {
  if (!Array.isArray(input) || !input.length || input.length > 5) reject('每个网站可绑定 1 至 5 个域名', 400);
  const domains = input.map(raw => {
    if (typeof raw !== 'string' || /[\s\x00-\x1f%/\\?#:@]/.test(raw)) reject('域名格式错误', 400);
    const name = domainToASCII(raw).toLowerCase().replace(/\.$/, '');
    if (name.length > 241 || !name.endsWith('.test') || !name.split('.').every(label =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) reject('隔离环境仅支持 .test 测试域名', 400);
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
      || gateway.gatewayMode !== 'isolated' || !gateway.gatewayIdentity || gateway.gatewayScope !== templateNodeScope(node)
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
  if (sites.length && (!current || current.gatewayMode !== 'isolated' || current.nodeId !== instance.pve?.nodeId
      || sites.some(site => site.gatewayId !== assigned || site.userId !== instance.userId))) return null;
  if (current?.gatewayNetwork) return websiteOrigin(db, instance, current) ? current : null;
  return db.infraVms.find(row => row.gatewayNetwork && websiteOrigin(db, instance, row, assigned)) || null;
}

function websitePanel(db, user, admin) {
  const gateways = db.infraVms.filter(row => row.gatewayMode === 'isolated');
  const instances = [];
  for (const vm of db.instances) {
    if (!admin && vm.userId !== user.id) continue;
    const gateway = websiteGateway(db, vm);
    if (!gateway) continue;
    instances.push({ id: vm.id, userId: vm.userId, name: vm.name, ip: vm.ip || vm.ipv4,
      used: (db.websites || []).filter(row => row.instanceId === vm.id).length, limit: 3 });
  }
  const websites = (db.websites || []).filter(row => admin || row.userId === user.id).map(site => {
    const vm = db.instances.find(row => row.id === site.instanceId);
    const owned = vm?.userId === site.userId && vm.status !== 'deleted';
    return { id: site.id, instanceId: site.instanceId, name: owned ? vm.name : '', domains: site.domains,
      protocol: site.protocol, port: site.port, group: site.group, notes: site.notes, token: site.token,
      status: owned || site.removing ? site.status : 'offline', enabled: site.enabled, blocked: site.blocked,
      verifiedAt: site.verifiedAt, review: site.review && { at: site.review.at, score: site.review.score, manual: site.review.manual, reason: site.review.reason },
      appeal: site.appeal, certificates: site.certificates || {}, reviewFailure: site.reviewFailure,
      gatewayIp: gateways.find(gateway => gateway.id === site.gatewayId)?.gatewayNetwork?.ip,
      ...(admin && { userId: site.userId, gatewayId: site.gatewayId,
        history: (site.history || []).filter(item => Date.parse(item.at) > Date.now() - 30 * 86400000) }) };
  });
  return { websites, instances, ...(admin && { settings: websiteReviewSettingsView(db.websiteReview),
    gateways: gateways.map(({ id, nodeId, vmid, name, gatewayVersion, gatewayCheckedAt, gatewayError, gatewayNetwork, gatewayIngress }) =>
      ({ id, nodeId, vmid, name, gatewayVersion, gatewayCheckedAt, gatewayError, ip: gatewayNetwork?.ip, gatewayIngress })) }) };
}

function saveSite(db, user, admin, body, site) {
  const instance = db.instances.find(row => row.id === (site?.instanceId ?? body.instanceId));
  if (!instance || (!admin && instance.userId !== user.id) || (site && instance.userId !== site.userId)) reject('实例不存在', 404);
  const assigned = site || db.websites?.find(row => row.instanceId === instance.id);
  const gateway = websiteGateway(db, instance);
  if (!gateway && !(site && websiteOrigin(db, instance, db.infraVms.find(row => row.id === site.gatewayId)))) {
    reject('请检查隔离网关和实例 NAT 地址分配');
  }
  const domains = siteDomains(body.domains);
  if (!Number.isInteger(body.port) || body.port < 1 || body.port > 65535 || !['http','https'].includes(body.protocol)
      || ['ip','address','origin','privateIp','gatewayId','userId'].some(key => key in body)) reject('请检查回源协议和端口', 400);
  db.websites ||= [];
  if (!site && db.websites.filter(row => row.instanceId === instance.id).length >= 3) reject('每台实例最多创建 3 个网站');
  if (db.websites.some(other => other.id !== site?.id && other.domains.some(domain => domains.includes(domain)))) reject('域名已被绑定');
  const platform = URL.parse(db.branding?.serverUrl)?.hostname;
  if (platform && domains.some(domain => domain === platform || domain.endsWith('.' + platform))) reject('平台保留域名');
  const row = site || addRow(db, 'websites', { userId: instance.userId, instanceId: instance.id, gatewayId: assigned?.gatewayId ?? gateway.id,
    enabled: true, blocked: false, generation: 0 });
  if (!site && row.gatewayId !== gateway.id) row.awaitingMigration = true;
  const changedDomains = JSON.stringify(row.domains) !== JSON.stringify(domains);
  if (changedDomains || row.port !== body.port || row.protocol !== body.protocol) {
    if (changedDomains) Object.assign(row, { token: secret(24), verifiedAt: '', certificates: {} });
    Object.assign(row, { domains, protocol: body.protocol, port: body.port, review: null, appeal: '', lastAttempt: '' });
    delete row.reviewFailure;
  }
  row.notes = String(body.notes || '').trim().slice(0, 200);
  row.group = String(body.group || '').trim().slice(0, 40);
  return row;
}

export function changeSites(db, user, admin, body) {
  const action = body.action;
  const ids = Array.isArray(body.ids) ? [...new Set(body.ids)] : [];
  if (action === 'create' ? ids.length !== 0 : !ids.length || ids.length > 100) reject('请检查网站选择', 400);
  const selected = ids.map(id => {
    const site = db.websites?.find(row => row.id === id && (admin || row.userId === user.id));
    if (!site) reject('网站不存在', 404);
    if (site.removing) reject('正在清理网关配置');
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
  return { ids: selected.map(row => row.id) };
}

function certificateGateway(db, user, admin, id) {
  const site = db.websites?.find(row => row.id === Number(id) && (admin || row.userId === user.id));
  if (!site || site.removing) reject('网站不存在', 404);
  const instance = db.instances.find(row => row.id === site.instanceId && row.userId === site.userId);
  const gateway = db.infraVms.find(row => row.id === site.gatewayId);
  if (site.status !== 'active' || !site.enabled || site.blocked || !gateway?.gatewayNetwork
      || !websiteOrigin(db, instance, gateway)) reject('本地根证书暂不可用');
  return gateway;
}

export function registerWebsiteRoutes(addRoute, agentFactory = websiteAgent) {
  for (const admin of [false, true]) {
    const path = admin ? '/admin/websites' : '/websites';
    const access = admin ? 'admin' : 'customer';
    addRoute('GET', path, access, '无 → WebsitePanel', c => websitePanel(c.db, c.user, admin));
    addRoute('GET', path + '/:id/root-certificate', access, '网站 ID → { pem, fingerprint }', async c => {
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
  addRoute('PATCH', '/admin/websites/review', 'admin', '{ baseUrl, model, apiKey?, blockedCategories? } → ReviewSettings', c => c.write(db => {
    const previousCategories = normalizeWebsiteReviewCategories(undefined, db.websiteReview?.blockedCategories);
    const settings = {
      ...normalizeLlmSettings({ ...c.body, provider: 'openai_compatible', enabled: true }, db.websiteReview, { vault: c.vault }),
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
