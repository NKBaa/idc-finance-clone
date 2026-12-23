import { createPrivateKey, X509Certificate } from 'node:crypto';
import { createSecureContext } from 'node:tls';
import { domainToASCII } from 'node:url';
import acme from 'acme-client';
import selfsigned from 'selfsigned';
import RPCClient from '@alicloud/pop-core';
import { addPendingJob, queueWebsites } from './jobs.mjs';
import { addRow, log, now } from './store.mjs';
import { invalid, needAgent } from './website-policy.mjs';

const day = 86400000;
const running = job => ['pending', 'running'].includes(job?.status);
const covers = (domain, zone) => domain === zone || domain.endsWith('.' + zone);

function accountView({ id, kind, userId, name, provider, zone, email, createdAt }) {
  return { id, kind, userId, name, provider, zone, email, createdAt };
}

export function accountsFor(db, user) {
  return (db.websiteAccounts || []).filter(row => row.userId === user.id).map(accountView);
}

function account(db, owner, id, kind) {
  const row = db.websiteAccounts?.find(item => item.id === Number(id) && item.userId === owner && item.kind === kind);
  if (!row) invalid('网站服务账户不存在', 404);
  return row;
}

export function changeAccount(db, user, vault, input) {
  const { kind, provider } = input;
  const rows = db.websiteAccounts ||= [];
  const current = input.id ? account(db, user.id, input.id, kind) : null;
  if (current && input.action === 'delete') {
    if (db.websites.some(site => Object.values(site.tls || {}).some(item => item.dnsId === current.id || item.acmeId === current.id))
        || db.websiteCertificates?.some(row => [row.tls?.dnsId, row.tls?.acmeId].includes(current.id))
        || db.asyncJobs.some(job => job.type === 'website_issue' && running(job) && [job.payload.dnsId, job.payload.acmeId].includes(current.id))) {
      invalid('请先解除证书与此账户的关联', 409);
    }
    rows.splice(rows.indexOf(current), 1);
    log(db, user, '删除网站服务账户 #' + current.id);
    return { id: current.id };
  }
  if (input.action !== 'save' || !['acme','dns'].includes(kind)) invalid('账户操作无效');
  if (current && current.provider !== provider) invalid('请新建对应服务商的账户');
  if (!current && rows.filter(row => row.userId === user.id).length >= 50) invalid('账户数量已达上限');
  const name = String(input.name || '').trim();
  if (!name || name.length > 64) invalid('请填写账户名称');
  const values = { name, kind, userId: user.id, provider };
  function encrypted(key) {
    const value = String(input[key] || '').trim();
    if (value && value.length <= 512) return vault.encrypt(value);
    if (!value && current?.[key + 'Enc']) return current[key + 'Enc'];
    invalid('请填写有效的服务商凭据');
  }
  if (kind === 'dns') {
    if (!['aliyun','cloudflare'].includes(provider)) invalid('DNS 服务商无效');
    const zone = Object.hasOwn(input, 'zone') ? String(input.zone || '').toLowerCase().trim() : String(current?.zone || '');
    if (zone && (zone.length > 253 || !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(zone))) invalid('请核对 DNS 托管域名');
    Object.assign(values, { zone, accessEnc: encrypted('access'), secretEnc: encrypted('secret') });
    if (provider === 'cloudflare' && !/^[a-f0-9]{32}$/i.test(vault.decrypt(values.accessEnc))) invalid('Cloudflare Zone ID 无效');
  } else {
    if (!['letsencrypt','zerossl'].includes(provider)) invalid('ACME 服务商无效');
    const email = String(input.email || '').trim();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || input.agreed !== true) invalid('请填写邮箱并同意证书服务条款');
    values.email = email;
    if (provider === 'zerossl') Object.assign(values, { accessEnc: encrypted('access'), secretEnc: encrypted('secret') });
  }
  const saved = current ? Object.assign(current, values) : addRow(db, 'websiteAccounts', values);
  log(db, user, '保存网站服务账户 #' + saved.id);
  return accountView(saved);
}

// Only the record created for this order may be removed. Existing TXT records stay intact.
export function dnsProvider(row, vault) {
  const access = vault.decrypt(row.accessEnc);
  const secret = vault.decrypt(row.secretEnc);
  if (row.provider === 'aliyun') {
    const client = new RPCClient({ accessKeyId: access, accessKeySecret: secret, endpoint: 'https://alidns.aliyuncs.com', apiVersion: '2015-01-09' });
    const call = (name, args) => client.request(name, args, { method: 'POST', timeout: 15000 });
    let zone = row.zone || '';
    const resolveZone = async domain => {
      if (zone) return zone;
      const result = await call('DescribeDomainInfo', { DomainName: domain });
      zone = String(result?.DomainName || result?.PunyCode || '').toLowerCase().replace(/\.$/, '');
      if (!zone) throw new Error('无法识别 DNS 托管区域');
      return zone;
    };
    return {
      async add(host, value) {
        const resolved = await resolveZone(host.replace(/^_acme-challenge\./, '').replace(/^\./, ''));
        const suffix = '.' + resolved;
        const rr = host === resolved ? '@' : host.endsWith(suffix) ? host.slice(0, -suffix.length) : host;
        const result = await call('AddDomainRecord', { DomainName: resolved, RR: rr, Type: 'TXT', Value: value });
        return result.RecordId;
      },
      remove: id => call('DeleteDomainRecord', { RecordId: id }),
    };
  }
  if (!/^[a-f0-9]{32}$/i.test(access)) invalid('Cloudflare Zone ID 无效');
  async function call(method, suffix, body) {
    const response = await fetch('https://api.cloudflare.com/client/v4/zones/' + access + '/dns_records' + suffix, {
      method, redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error('DNS 操作失败');
    return data.result;
  }
  return {
    add: async (name, content) => (await call('POST', '', { type: 'TXT', name, content, ttl: 60 })).id,
    remove: id => call('DELETE', '/' + encodeURIComponent(id)),
  };
}

function verifyPair(domain, cert, key) {
  try {
    if (typeof cert !== 'string' || typeof key !== 'string' || cert.length > 24576 || key.length > 8192) throw new Error();
    const blocks = cert.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
    const chain = blocks.map(pem => new X509Certificate(pem));
    const leaf = chain[0];
    const privateKey = createPrivateKey(key);
    if (leaf.ca || !leaf.checkHost(domain) || !leaf.checkPrivateKey(privateKey) || leaf.subjectAltName !== 'DNS:' + domain
        || !(Date.parse(leaf.validFrom) <= Date.now() && Date.parse(leaf.validTo) > Date.now())
        || !['rsa', 'ec'].includes(privateKey.asymmetricKeyType)) throw new Error();
    const pem = chain.map(item => item.toString()).join('\n');
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    createSecureContext({ cert: pem, key: privatePem });
    return { pem, privatePem, issuer: leaf.issuer, fingerprint: leaf.fingerprint256, expires: new Date(leaf.validTo).toISOString() };
  } catch { invalid('请提供有效的单域名 PEM 证书链及匹配的私钥'); }
}

function installPair(item, domain, cert, key, vault) {
  const { privatePem, ...details } = verifyPair(domain, cert, key);
  Object.assign(item, details, { keyEnc: vault.encrypt(privatePem) });
}

function event(item, message) {
  item.events = [{ at: now(), message }, ...(item.events || [])].slice(0, 20);
}

function deploy(db, site, domain) {
  delete site.certificates?.[domain];
  delete site.observedTls?.[domain];
  delete site.certificateErrors?.[domain];
  site.certCheckedAt = '';
  site.generation++;
  site.status = 'pending';
  queueWebsites(db, site.gatewayId);
}

function queueIssue(db, site, domain, item, options) {
  const job = addPendingJob(db, { type: 'website_issue', targetType: 'website', targetId: String(site.id),
    payload: { domain, owner: site.userId, ...options } });
  delete item.issueError;
  item.jobId = job.id;
  item.attemptAt = now();
  event(item, '已提交证书申请');
}

function standaloneDomain(input, mode) {
  if (typeof input !== 'string') invalid('域名格式错误', 400);
  const raw = input.trim();
  const domain = domainToASCII(raw).toLowerCase().replace(/\.$/, '');
  if (/[\s\x00-\x1f%/\\?#:@]/.test(raw) || domain.length > 253 || !/\.[a-z0-9-]*[a-z][a-z0-9-]*$/.test(domain)
      || (mode === 'dns' && domain.endsWith('.test'))
      || !domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) invalid('域名格式错误', 400);
  return domain;
}

function changeStandaloneCertificate(db, user, vault, input) {
  const { mode } = input;
  if (!['dns', 'upload'].includes(mode)) invalid('请选择证书方式');
  const domain = standaloneDomain(input.domain, mode);
  db.websiteCertificates ||= [];
  let certificate = db.websiteCertificates.find(row => row.userId === user.id && row.domain === domain);
  const previous = certificate?.tls || {};
  if (previous.jobId && db.asyncJobs.some(job => job.id === previous.jobId && running(job))) invalid('证书申请进行中', 409);
  const item = { mode, notes: previous.notes, events: previous.events };
  if (mode === 'dns') {
    const dns = account(db, user.id, input.dnsId, 'dns');
    if (dns.zone && !covers(domain, dns.zone)) invalid('DNS 账户未托管该域名');
    const identity = account(db, user.id, input.acmeId, 'acme');
    Object.assign(item, { dnsId: dns.id, acmeId: identity.id, accountOwner: user.id });
  } else installPair(item, domain, input.cert, input.privateKey, vault);
  if (!certificate) certificate = addRow(db, 'websiteCertificates', { userId: user.id, domain, createdAt: now() });
  if (mode === 'dns') {
    const job = addPendingJob(db, { type: 'website_issue', targetType: 'website_certificate', targetId: String(certificate.id),
      payload: { certificateId: certificate.id, domain, owner: user.id, mode, dnsId: item.dnsId, acmeId: item.acmeId, accountOwner: user.id } });
    item.jobId = job.id;
    item.attemptAt = now();
    event(item, '已提交证书申请');
  } else event(item, '证书校验通过，等待关联网站');
  if (mode === 'dns' && previous.keyEnc) Object.assign(item, { pem: previous.pem, keyEnc: previous.keyEnc, issuer: previous.issuer, expires: previous.expires, fingerprint: previous.fingerprint });
  certificate.tls = item;
  certificate.updatedAt = now();
  if (mode === 'upload') {
    const site = db.websites.find(row => row.userId === user.id && !row.removing && row.domains.includes(domain));
    if (site && attachStandaloneCertificate(db, site, domain, db.infraVms.find(gateway => gateway.id === site.gatewayId))) deploy(db, site, domain);
  }
  log(db, user, '保存未关联网站的证书 ' + domain + ' · ' + mode);
  return { domain, certificateId: certificate.id };
}

export function certificateView(db, site, user) {
  return Object.fromEntries(site.domains.map(domain => {
    const item = site.tls?.[domain] || {};
    const { mode = 'auto', issuer, expires, fingerprint, events, notes } = item;
    const job = item.jobId && db.asyncJobs.find(row => row.id === item.jobId);
    const linked = item.accountOwner === user.id ? { acmeId: item.acmeId, dnsId: item.dnsId } : {};
    const observed = site.observedTls?.[domain];
    return [domain, { mode, disabled: item.disabled, issuer: issuer || observed?.issuer, expires, fingerprint: fingerprint || observed?.fingerprint,
      events, notes, issueError: item.issueError, pending: running(job), ...linked }];
  }));
}

export function standaloneCertificatesFor(db, user) {
  return (db.websiteCertificates || []).filter(row => row.userId === user.id).map(row => {
    const item = row.tls || {};
    const job = item.jobId && db.asyncJobs.find(candidate => candidate.id === item.jobId);
    return { id: row.id, domain: row.domain, createdAt: row.createdAt, updatedAt: row.updatedAt,
      tls: { mode: item.mode, issuer: item.issuer, expires: item.expires, fingerprint: item.fingerprint, events: item.events, notes: item.notes,
        issueError: item.issueError, pending: running(job), acmeId: item.accountOwner === user.id ? item.acmeId : undefined,
        dnsId: item.accountOwner === user.id ? item.dnsId : undefined } };
  });
}

export function httpOnly(site, domain) {
  const item = site?.tls?.[domain];
  return item?.mode === 'off' || Boolean(item?.disabled);
}

export function attachStandaloneCertificate(db, site, domain, gateway) {
  if (!gateway || site.removing || httpOnly(site, domain) || site.tls?.[domain]?.keyEnc) return false;
  const rows = db.websiteCertificates || [];
  const index = rows.findIndex(row => row.userId === site.userId && row.domain === domain && row.tls?.keyEnc
    && Date.parse(row.tls.expires) > Date.now() && !db.asyncJobs.some(job => job.id === row.tls.jobId && running(job)));
  if (index < 0) return false;
  try { needAgent(gateway); } catch { return false; }
  site.tls ||= {};
  site.tls[domain] = rows[index].tls;
  rows.splice(index, 1);
  return true;
}

export function setHttpOnly(db, site, domains, gateway) {
  if (!Array.isArray(domains) || domains.some(name => !site.domains.includes(name))) invalid('网站或域名不存在');
  for (const name of site.domains) {
    const disabled = domains.includes(name);
    if (httpOnly(site, name) === disabled) continue;
    needAgent(gateway);
    site.tls ||= {};
    const item = site.tls[name] ||= { mode: 'auto' };
    if (item.jobId && db.asyncJobs.some(job => job.id === item.jobId && running(job))) invalid('证书申请进行中', 409);
    if (item.mode === 'off') item.mode = 'auto';
    item.disabled = disabled;
    event(item, disabled ? '已关闭 HTTPS' : '已开启 HTTPS');
    delete site.certificates?.[name];
    delete site.certificateErrors?.[name];
    delete site.observedTls?.[name];
    site.certCheckedAt = '';
  }
}

function certificateTarget(db, user, admin, input) {
  const site = db.websites.find(row => row.id === Number(input.siteId) && (admin || row.userId === user.id));
  const domain = input.domain;
  if (!site || site.removing || !site.domains.includes(domain)) invalid('网站或域名不存在', 404);
  if (input.generation != null && input.generation !== site.generation) invalid('网站配置已更新，请刷新后重试', 409);
  return site;
}

export function changeCertificate(db, user, admin, vault, input) {
  if (input.targets) {
    if (input.mode !== 'off' || !Array.isArray(input.targets) || !input.targets.length || input.targets.length > 100) invalid('每次请选择 1 至 100 个证书');
    const targets = input.targets.map(target => {
      if (target.certificateId && !target.siteId) {
        const row = db.websiteCertificates?.find(item => item.id === Number(target.certificateId) && (admin || item.userId === user.id));
        if (!row || row.domain !== target.domain) invalid('网站或域名不存在', 404);
        return { certificate: row };
      }
      const row = certificateTarget(db, user, admin, target);
      return { siteId: row.id, domain: target.domain, mode: 'off' };
    });
    for (const target of targets) if (!target.certificate) changeCertificate(db, user, admin, vault, target);
    const deleted = new Set(targets.map(target => target.certificate?.id).filter(id => id != null));
    if (deleted.size) db.websiteCertificates = db.websiteCertificates.filter(row => !deleted.has(row.id));
    return { count: targets.length };
  }
  if (!input.siteId) {
    if (admin) invalid('运营网站管理仅支持查看和审核操作', 403);
    return changeStandaloneCertificate(db, user, vault, input);
  }
  const site = certificateTarget(db, user, admin, input);
  const { domain } = input;
  const gateway = db.infraVms.find(row => row.id === site.gatewayId);
  site.tls ||= {};
  const previous = site.tls[domain] || {};
  const { mode } = input;
  if (mode === 'notes') {
    previous.notes = String(input.notes || '').trim().slice(0, 200);
    site.tls[domain] = previous;
    return { domain };
  }
  if (!['auto','off','upload','dns'].includes(mode)) invalid('请选择证书方式');
  if (mode !== 'auto') needAgent(gateway);
  if (db.asyncJobs.some(job => job.type === 'website_issue' && job.targetId === String(site.id) && job.payload.domain === domain && running(job))) invalid('证书申请进行中', 409);
  const item = { mode, notes: previous.notes, events: previous.events };
  if (mode === 'dns') {
    const options = { mode };
    if (gateway.gatewayMode !== 'public' || !site.verifiedAt || site.blocked || !site.enabled) invalid('请先完成生产域名验证并启用网站');
    const dns = account(db, user.id, input.dnsId, 'dns');
    if (dns.zone && !covers(domain, dns.zone)) invalid('DNS 账户未托管该域名');
    const acmeRow = account(db, user.id, input.acmeId, 'acme');
    Object.assign(options, { dnsId: dns.id, acmeId: acmeRow.id, accountOwner: user.id });
    queueIssue(db, site, domain, previous, options);
    site.tls[domain] = previous;
  } else {
    if (mode === 'upload') installPair(item, domain, input.cert, input.privateKey, vault);
    if (mode === 'off' && (site.policy?.username || site.policy?.hsts)) invalid('请先关闭密码访问和 HSTS');
    event(item, { auto: '已切换到网关自动签发', off: '已关闭 HTTPS', upload: '证书校验通过，等待部署' }[mode]);
    site.tls[domain] = item;
    deploy(db, site, domain);
  }
  log(db, user, '网站 #' + site.id + ' 证书 ' + domain + ' · ' + mode);
  return { domain };
}

export function queueRenewals(db, site) {
  for (const [domain, item] of Object.entries(site.tls || {})) {
    if (item.disabled || item.mode !== 'dns' || Date.parse(item.expires) > Date.now() + 30 * day || Date.parse(item.attemptAt) > Date.now() - day) continue;
    if (item.jobId && db.asyncJobs.some(job => job.id === item.jobId && running(job))) continue;
    const { acmeId, dnsId, accountOwner } = item;
    queueIssue(db, site, domain, item, { mode: 'dns', acmeId, dnsId, accountOwner });
  }
}

export async function requestDnsCertificate({ domain, dns, identity, vault, accountKey, notify }) {
  const records = dnsProvider(dns, vault);
  const externalAccountBinding = identity.provider === 'zerossl' ? { kid: vault.decrypt(identity.accessEnc), hmacKey: vault.decrypt(identity.secretEnc) } : undefined;
  const client = new acme.Client({ directoryUrl: acme.directory[identity.provider].production, accountKey, externalAccountBinding });
  const [key, csr] = await acme.crypto.createCsr({ commonName: domain, altNames: [domain] });
  let recordId;
  async function cleanup() {
    if (!recordId) return;
    await records.remove(recordId);
    recordId = null;
  }
  try {
    const cert = await client.auto({ csr, email: identity.email, termsOfServiceAgreed: true, challengePriority: ['dns-01'],
      async challengeCreateFn(auth, challenge, value) {
        if (auth.identifier.value !== domain || challenge.type !== 'dns-01') invalid('域名验证请求不匹配');
        recordId = await records.add('_acme-challenge.' + domain, value);
        if (!recordId) invalid('DNS 服务未返回记录编号');
        notify('已添加 DNS 验证记录，等待签发');
      },
      challengeRemoveFn: cleanup,
    });
    return { cert: cert.toString(), key: key.toString() };
  } finally {
    try { await cleanup(); } catch { notify('DNS 验证记录清理失败，请检查对应 TXT 记录'); }
  }
}

export async function issueCertificate(store, vault, job, issue = requestDnsCertificate) {
  const { domain, mode, owner, dnsId, acmeId, accountOwner, certificateId } = job.payload;
  const standalone = Boolean(certificateId);
  const current = db => standalone
    ? db.websiteCertificates?.find(row => row.id === Number(certificateId) && row.userId === owner && row.tls?.jobId === job.id && row.domain === domain)
    : db.websites.find(site => site.id === Number(job.targetId) && site.userId === owner
      && !site.removing && site.tls?.[domain]?.jobId === job.id && site.domains.includes(domain));
  const itemFor = row => standalone ? row?.tls : row?.tls?.[domain];
  const notify = message => store.write(db => {
    const row = current(db);
    if (row) event(itemFor(row), message);
  });
  if (!current(store.read())) return { skipped: true };
  try {
    let result;
    if (mode === 'self') {
      const pair = await selfsigned.generate([{ name: 'commonName', value: domain }], {
        algorithm: 'sha256', keyType: 'ec', notAfterDate: new Date(Date.now() + 365 * day),
        extensions: [{ name: 'basicConstraints', cA: false }, { name: 'subjectAltName', altNames: [{ type: 2, value: domain }] }],
      });
      result = { cert: pair.cert, key: pair.private };
    } else {
      const site = current(store.read());
      if (!standalone && (!site?.verifiedAt || site.blocked || !site.enabled)) invalid('域名状态已变化');
      const identity = account(store.read(), accountOwner, acmeId, 'acme');
      if (!identity.keyEnc) {
        const key = await acme.crypto.createPrivateEcdsaKey();
        store.write(db => { account(db, accountOwner, acmeId, 'acme').keyEnc ||= vault.encrypt(key.toString()); });
        await store.persist?.();
      }
      const latest = account(store.read(), accountOwner, acmeId, 'acme');
      const dns = account(store.read(), accountOwner, dnsId, 'dns');
      if (!current(store.read())) return { skipped: true };
      result = await issue({ domain, dns, identity: latest, vault, accountKey: vault.decrypt(latest.keyEnc), notify });
    }
    store.write(db => {
      const row = current(db);
      if (!row) return;
      if (standalone) {
        const previous = row.tls;
        const item = { mode, events: previous.events, notes: previous.notes, dnsId, acmeId, accountOwner, attemptAt: now() };
        installPair(item, domain, result.cert, result.key, vault);
        event(item, '证书签发成功，等待关联网站');
        delete item.jobId;
        row.tls = item;
        row.updatedAt = now();
        const site = db.websites.find(candidate => candidate.userId === owner && !candidate.removing && candidate.domains.includes(domain));
        if (site && attachStandaloneCertificate(db, site, domain, db.infraVms.find(gateway => gateway.id === site.gatewayId))) deploy(db, site, domain);
        return;
      }
      if (mode === 'dns' && (!row.verifiedAt || row.blocked || !row.enabled)) invalid('域名状态已变化');
      const { events, notes } = row.tls[domain];
      const item = { mode, events, notes, dnsId, acmeId, accountOwner, attemptAt: now() };
      installPair(item, domain, result.cert, result.key, vault);
      event(item, '证书签发成功，等待网关部署');
      row.tls[domain] = item;
      deploy(db, row, domain);
    });
    return { domain };
  } catch {
    const message = mode === 'self' ? '自签证书生成失败' : '证书申请失败，请检查账户凭据、解析权限和 DNS 生效情况';
    store.write(db => {
      const item = itemFor(current(db));
      if (item) {
        item.issueError = message;
        event(item, message);
      }
    });
    throw Object.assign(new Error(message), { retryable: false });
  }
}
