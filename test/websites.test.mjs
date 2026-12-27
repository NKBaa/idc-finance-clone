import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import selfsigned from 'selfsigned';
import { createEmptyState, now } from '../src/store.mjs';
import { templateNodeScope } from '../src/template-delivery.mjs';
import { changeSites, normalizeWebsiteProxy, normalizeWebsiteReviewCategories, registerWebsiteRoutes, resolveWebsiteLimit, siteDomains, websiteOrigin, WEBSITE_REVIEW_CATEGORIES } from '../src/website-routes.mjs';
import { scheduleWebsites, websiteHandlers, reviewWebsite } from '../src/website-sync.mjs';
import { websiteAgent } from '../src/website-agent.mjs';
import { SecretVault } from '../src/vault.mjs';
import { accountsFor, changeAccount, changeCertificate, issueCertificate, queueRenewals } from '../src/website-certificates.mjs';
import { gatewayAgentVersion } from '../src/web-gateway.mjs';
import { releaseAddress, isAddressAvailable } from '../src/ipam.mjs';

function fixture() {
  const db = createEmptyState();
  const node = { id: 'edge', enabled: true, driverType: 'pve', pve: { nodeName: 'pve' }, ssh: { enabled: true }, ipCooldownMinutes: 0 };
  db.computeNodes.push(node);
  db.users.push({ id: 1 }, { id: 2 }, { id: 3, role: 'admin' });
  db.infraVms.push({ id: 8, vmid: '301', nodeId: 'edge', gatewayMode: 'isolated', gatewayIdentity: 'gateway', gatewayScope: templateNodeScope(node),
    gatewayNetwork: { bridge: 'vmbr0', ip: '192.168.9.5', prefix: 24, vlanTag: null } });
  db.websiteReview = { enabled: true, apiKeyEnc: 'private' };
  const vm = { id: 101, ip: '192.168.9.11', networkMode: 'nat', userId: 1, status: 'active', product: { bandwidth: 20 },
    pve: { nodeId: node.id, vmid: '200', identity: 'owner' } };
  db.instances.push(vm);
  const entry = { id: 'address', nodeId: node.id, instanceId: vm.id, status: 'allocated', poolType: 'nat', ip: vm.ip };
  db.ipAddresses.push(entry);
  const config = { description: 'idc-instance:owner', net0: 'virtio=AA,bridge=vmbr0,rate=2.5', ipconfig0: 'ip=192.168.9.11/24,gw=192.168.9.1' };
  const store = { read: () => db, write: fn => fn(db) };
  const snapshots = [];
  const service = { dns: false, online: true, score: 1, attempts: 0,
    async status() { return { active: true, configDigest: service.digest || 'initial', revision: snapshots.at(-1)?.revision || 0, routes: snapshots.at(-1)?.routes.length || 0 }; },
    async apply(snapshot) {
      snapshots.push(snapshot);
      if (!service.online) throw new Error('Lost ACK');
      service.digest = 'verified-' + snapshot.revision;
      return service.status();
    },
    async certificate() { return '2099-01-01T00:00:00Z'; },
    async inspect(route) { return { pages: [{ path: '/', status: 200, text: route.domain }] }; },
  };
  const driver = { config: async () => ({ ...config, net0: 'virtio=AA,bridge=vmbr0,rate=2.5' }), currentConfig: async () => config };
  const handlers = websiteHandlers({ store, agentFactory: (_node, gateway) => {
    if (gateway.id === service.unavailableGateway) throw new Error('Gateway unavailable');
    return service;
  }, driverFactory: () => driver,
    resolveTxt: async () => [[service.dns ? db.websites[0].token : 'wrong']],
    review: async (_settings, _vault, pages) => {
      service.attempts++;
      if (service.score === null) throw new Error('timeout');
      const site = db.websites[0];
      assert.equal(pages.filter(page => page.path === '/').length, site.domains.length * (1 + (site.policy?.ports?.length || 0)));
      service.pages = pages;
      return { score: service.score, reason: 'reviewed' };
    } });
  const change = (body, user = db.users[0]) => changeSites(db, user, user.role === 'admin', body);
  const create = { action: 'create', instanceId: vm.id, domains: ['Example.test', 'www.example.test'], port: 80, protocol: 'http' };
  const sync = (id = 8) => handlers.website_sync({ targetId: String(id) });
  const review = () => handlers.website_review({ targetId: db.websites[0].id });
  async function activate() {
    change(create);
    service.dns = true;
    await sync();
    await review();
    await sync();
    assert.equal(db.websites[0].status, 'active');
  }
  return { db, vm, entry, config, driver, service, snapshots, store, sync, review, change, create, activate };
}

test('isolated sites enforce tenant ownership, canonical names, origin selection and quotas', () => {
  const { db, change, create } = fixture();
  const [owner, other, admin] = db.users;
  assert.throws(() => change(create, other), /实例不存在/);
  assert.throws(() => change({ ...create, address: '192.168.9.1' }), /回源/);
  assert.deepEqual(siteDomains(['例子.TEST.']), ['xn--fsqu00a.test']);
  for (const name of ['*.test', 'site.test:80', 'site.test/abc', 'example.com', 'https://host.test']) assert.throws(() => siteDomains([name]));
  const { ids } = change(create);
  assert.throws(() => change({ ...create, domains: ['example.test.'] }), /已被绑定/);
  assert.throws(() => change({ action: 'delete', ids }, other), /网站不存在/);
  assert.throws(() => change({ action: 'recheck', ids }, owner), /无权/);
  change({ action: 'block', ids }, admin);
  assert.throws(() => change({ action: 'start', ids }), /复审/);
  change({ action: 'appeal', ids, appeal: 'fixed' });
  change({ ...create, domains: ['two.test'] });
  change({ ...create, domains: ['three.test'] });
  assert.throws(() => change({ ...create, domains: ['four.test'] }), /3/);
  const routes = new Map();
  registerWebsiteRoutes((method, path, access, _description, handler) => routes.set(method + path, { access, handler }));
  const list = routes.get('GET/websites').handler;
  assert.equal(list({ db, user: other }).websites.length, 0);
  assert.equal(list({ db, user: owner }).websites.length, 3);
  const adminConsole = list({ db, user: admin });
  assert.equal(adminConsole.websites.length, 0);
  assert.equal(adminConsole.instances.length, 0);
  assert.equal(adminConsole.settings, undefined);
  assert.equal(adminConsole.gateways, undefined);
  const customerChange = routes.get('POST/websites').handler;
  const writeAsAdmin = body => customerChange({ user: admin, body, write: fn => fn(db) });
  assert.throws(() => writeAsAdmin({ action: 'stop', ids }), /网站不存在/);
  const adminSite = { ...db.websites[0], id: 999, userId: admin.id };
  db.websites.push(adminSite);
  assert.throws(() => writeAsAdmin({ action: 'block', ids: [adminSite.id] }), /无权/);
  db.websites.pop();
  assert.equal(routes.get('GET/admin/websites').access, 'admin');
  const panel = routes.get('GET/admin/websites').handler({ db, user: admin });
  assert.equal(panel.websites.length, 3);
  assert.equal(panel.settings.apiKeyEnc, undefined);
  assert.doesNotMatch(JSON.stringify(panel.websites), /certificates|certificateErrors|tls/);
  const adminChange = routes.get('POST/admin/websites').handler;
  for (const action of ['create', 'edit', 'start', 'stop', 'delete', 'check']) {
    assert.throws(() => adminChange({ user: admin, body: { action, ids: action === 'create' ? [] : [db.websites[0].id] }, write: fn => fn(db) }), /仅支持查看和审核操作/);
  }
});

test('reverse proxy settings normalize path, TLS, CORS and browser cache options', () => {
  const proxy = normalizeWebsiteProxy({ path: '/api/', modifier: 'exact', upstreamHost: 'origin.example.com:8443', upstreamSni: 'origin.example.com', tlsVerify: false,
    cors: true, allowOrigins: 'https://app.example.com', allowMethods: 'GET, POST', allowHeaders: 'Authorization', allowCredentials: true,
    preflight: false, browserCache: 'enable', browserCacheTime: 2, browserCacheUnit: 'h' });
  assert.equal(proxy.path, '/api');
  assert.equal(proxy.modifier, 'exact');
  assert.equal(proxy.tlsVerify, false);
  assert.equal(proxy.cors, true);
  assert.equal(proxy.allowCredentials, true);
  assert.equal(proxy.preflight, false);
  assert.deepEqual([proxy.browserCache, proxy.browserCacheTime, proxy.browserCacheUnit], ['enable', 2, 'h']);
  assert.throws(() => normalizeWebsiteProxy({ path: '/api?token=1' }), /路径格式错误/);
  assert.throws(() => normalizeWebsiteProxy({ cors: true, allowOrigins: 'javascript:alert(1)' }), /跨域来源/);
  assert.throws(() => normalizeWebsiteProxy({ cors: true, allowCredentials: true, allowOrigins: '*' }), /不能使用/);
});

test('website quotas inherit from instance, product and node, with zero meaning unlimited', () => {
  const instance = { productId: 7, product: { maxWebsites: 4 } };
  const node = { maxWebsitesPerInstance: 2 };
  const db = { products: [{ id: 7, maxWebsites: 5 }] };
  assert.equal(resolveWebsiteLimit(instance, node, db), 5);
  assert.equal(resolveWebsiteLimit({ ...instance, maxWebsites: 1 }, node, db), 1);
  assert.equal(resolveWebsiteLimit({ ...instance, maxWebsites: 0 }, node, db), 0);
  assert.equal(resolveWebsiteLimit({}, {}, { products: [] }), 3);
});

test('server detail limits websites to the selected instance and its current owner', async () => {
  const { db, vm, activate } = fixture();
  await activate();
  const [owner, other, admin] = db.users;
  db.instances.push({ ...vm, id: 102, ip: '192.168.9.12' });
  db.websites.push({ ...db.websites[0], id: 999, instanceId: 102, domains: ['other.test'] });
  const routes = new Map();
  registerWebsiteRoutes((method, path, access, description, handler) => routes.set(method + path, handler));
  const url = new URL('https://example.test/websites?instance=101');
  const read = user => routes.get('GET/websites')({ db, user, url });
  const panel = read(owner);
  assert.deepEqual(panel.instances.map(row => row.id), [vm.id]);
  assert.deepEqual(panel.websites.map(row => row.domains), [['example.test', 'www.example.test']]);
  assert.equal(panel.websites[0].gatewayIp, '192.168.9.5');
  assert.equal(panel.websites[0].originIp, vm.ip);
  assert.deepEqual(read(other).websites, []);
  assert.deepEqual(read(admin).websites, []);
  const managed = routes.get('GET/admin/websites')({ db, user: admin, url });
  assert.deepEqual(managed.websites.map(row => row.instanceId), [vm.id]);
  vm.userId = other.id;
  assert.deepEqual(read(owner).websites, []);
  assert.deepEqual(read(other).websites, []);
});

test('production gateways accept public domains and expose public ingress without a local root certificate', async () => {
  const { db, change, create, vm } = fixture();
  const gateway = db.infraVms[0];
  gateway.gatewayMode = 'public';
  gateway.gatewayIdentity = 'a'.repeat(64);
  gateway.gatewayNetwork.publicIngress = 'gateway.example.com';
  assert.deepEqual(siteDomains(['Example.COM.'], 'public'), ['example.com']);
  assert.throws(() => siteDomains(['example.test'], 'public'), /正式域名/);
  const { ids } = change({ ...create, domains: ['example.com'] });
  const site = db.websites.find(row => row.id === ids[0]);
  Object.assign(site, { status: 'active', enabled: true });
  const routes = new Map();
  registerWebsiteRoutes((method, path, access, _description, handler) => routes.set(method + path, { access, handler }));
  const panel = routes.get('GET/websites').handler({ db, user: db.users[0] });
  assert.equal(panel.websites[0].gatewayMode, 'public');
  assert.equal(panel.websites[0].publicIngress, 'gateway.example.com');
  assert.equal(panel.instances.find(row => row.id === vm.id).gatewayMode, 'public');
  let publicProbe;
  const gatewayNode = db.computeNodes[0];
  const agent = websiteAgent(gatewayNode, gateway, null, async (_credentials, _command, options) => {
    publicProbe = JSON.parse(options.input);
    return { stdout: JSON.stringify({ expires: Date.UTC(2030, 0, 1) / 1000 }) };
  });
  await agent.certificate('example.com');
  assert.deepEqual(publicProbe.data, { domain: 'example.com', mode: 'certificate', tlsMode: 'public' });
  const root = routes.get('GET/websites/:id/root-certificate');
  await assert.rejects(root.handler({ db, user: db.users[0], params: { id: site.id } }), /本地根证书暂不可用/);
});

test('public sites review every origin and publish only validated settings and domain-specific HTTPS', async () => {
  const { db, change, create, activate, service, snapshots, sync } = fixture();
  const gateway = db.infraVms[0];
  Object.assign(gateway, { gatewayMode: 'public', gatewayVersion: gatewayAgentVersion });
  const policy = { folder: '/news', index: 'index.html', ports: [8080], balance: 'least_conn', username: 'reader',
    password: 'sample-password', realIp: true, cors: 'https://www.example.com', maxConcurrent: 40 };
  Object.assign(create, { domains: ['example.com'], policy, proxy: { forceHttps: true, accessLog: true } });
  await activate();
  assert.deepEqual(service.pages.map(page => page.port), [80,8080]);
  const site = db.websites[0];
  assert.ok(site.policy.passwordHash.startsWith('$2'));
  const routes = new Map();
  const accessLogs = async () => ({ entries: [{ domain: 'example.com' }, { domain: 'other.com' }] });
  registerWebsiteRoutes((method, path, access, description, handler) => routes.set(method + path, handler), () => ({ accessLogs }));
  const ctx = { db, read: () => db, user: db.users[0], params: { id: site.id } };
  const panel = routes.get('GET/websites')(ctx);
  assert.equal(panel.websites[0].policy.hasPassword, true);
  assert.doesNotMatch(JSON.stringify(panel), /passwordHash|sample-password/);
  const logs = routes.get('GET/websites/:id/logs');
  await assert.rejects(logs({ ...ctx, user: db.users[1] }), /网站不存在/);
  assert.deepEqual(await logs(ctx), { entries: [{ domain: 'example.com' }] });
  const edit = { ...create, ids: [site.id], action: 'edit' };
  assert.throws(() => change({ ...edit, policy: { folder: '/../etc' } }), /路径/);
  assert.throws(() => change({ ...edit, policy: { ports: [80], balance: 'random' } }), /回源端口/);
  assert.throws(() => change({ ...edit, policy: { ...policy, password: '' }, httpOnlyDomains: site.domains }), /HTTPS/);
  assert.throws(() => change({ ...edit, generation: 0 }), /刷新/);
  change({ ...edit, policy: { ...policy, username: '', password: '' }, httpOnlyDomains: site.domains });
  await sync();
  assert.equal(snapshots.at(-1).routes[0].httpOnly, true);
  assert.deepEqual(site.certificates, {});
  change({ ...edit, policy: { folder: '/new' } });
  assert.equal(site.review, null);
});

test('legacy gateways receive concrete proxy hosts and reject unsupported policy changes', async () => {
  const { db, change, create, activate, snapshots } = fixture();
  db.infraVms[0].gatewayVersion = '0.2.0';
  create.proxy = { accessLog: true };
  await activate();
  for (const route of snapshots.at(-1).routes) {
    assert.equal(route.proxy.upstreamHost, route.domain);
    assert.equal(route.proxy.upstreamSni, route.domain);
    assert.equal(route.proxy.path, undefined);
    assert.equal(route.proxy.cors, undefined);
    assert.equal(route.siteId, undefined);
  }
  assert.throws(() => change({ ...create, action: 'edit', ids: [db.websites[0].id], policy: { index: 'home.html' } }), /升级/);
});

test('certificate upload, scoped account access, renewal and stale orders', async () => {
  const { db, create, activate, sync, snapshots, change } = fixture();
  const store = { read: () => db, write: fn => fn(db) };
  const vault = new SecretVault('certificate-fixture');
  const [owner, other, admin] = db.users;
  Object.assign(db.infraVms[0], { gatewayVersion: gatewayAgentVersion, gatewayMode: 'public' });
  create.domains = ['www.example.org','app.example.org'];
  await activate();
  const site = db.websites[0];
  const domain = site.domains[0];
  const request = { siteId: site.id, domain };
  const update = body => changeCertificate(db, owner, false, vault, { ...request, ...body });
  const pair = await selfsigned.generate([{ name: 'commonName', value: domain }], { extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: domain }] }] });
  const cert = new X509Certificate(pair.cert);
  assert.equal(cert.checkHost(domain), domain);
  const upload = { mode: 'upload', cert: pair.cert, privateKey: pair.private };
  assert.throws(() => changeCertificate(db, other, false, vault, { ...request, ...upload }), /不存在/);
  assert.throws(() => update({ ...upload, domain: site.domains[1] }), /单域名/);
  assert.throws(() => update({ ...upload, privateKey: 'invalid' }), /私钥/);
  update(upload);
  assert.equal(site.tls[domain].fingerprint, cert.fingerprint256);
  await sync();
  assert.ok(snapshots.at(-1).routes[0].certificate.keyEnc);
  const dns = changeAccount(db, owner, vault, { action: 'save', kind: 'dns', name: 'zone', provider: 'aliyun', access: 'access-test', secret: 'secret-test' });
  const identity = changeAccount(db, owner, vault, { action: 'save', kind: 'acme', name: 'ca', email: 'test@example.org', provider: 'letsencrypt', agreed: true });
  assert.deepEqual(accountsFor(db, admin), []);
  const order = { mode: 'dns', acmeId: identity.id, dnsId: dns.id };
  assert.throws(() => changeCertificate(db, admin, true, vault, { ...request, ...order }), /不存在/);
  update(order);
  const first = db.asyncJobs[0];
  await assert.rejects(issueCertificate(store, vault, first, async () => { throw new Error('secret-test'); }), /申请失败/);
  first.status = 'failed';
  assert.equal(site.tls[domain].fingerprint, cert.fingerprint256);
  update(order);
  const second = db.asyncJobs[0];
  const item = site.tls[domain];
  await issueCertificate(store, vault, second, async () => ({ cert: item.pem, key: upload.privateKey }));
  second.status = 'completed';
  assert.equal(site.tls[domain].mode, 'dns');
  assert.throws(() => changeAccount(db, owner, vault, { ...dns, action: 'delete' }), /解除/);
  const routes = new Map();
  registerWebsiteRoutes((method, path, access, description, handler) => routes.set(method + path, handler));
  const panel = routes.get('GET/websites')({ db, user: owner });
  assert.doesNotMatch(JSON.stringify([panel, db.asyncJobs]), /secret-test|access-test|PRIVATE KEY|BEGIN CERTIFICATE|keyEnc|secretEnc/);
  Object.assign(site.tls[domain], { expires: now(), attemptAt: '' });
  queueRenewals(db, site);
  const renewal = db.asyncJobs[0];
  assert.equal(renewal.type, 'website_issue');
  queueRenewals(db, site);
  assert.equal(db.asyncJobs[0], renewal);
  change({ ...create, action: 'edit', ids: [site.id], domains: [domain] });
  assert.deepEqual(await issueCertificate(store, vault, renewal), { skipped: true });
  renewal.status = 'completed';
  update({ mode: 'off', targets: [{ siteId: site.id, domain, generation: site.generation }] });
  assert.equal(site.tls[domain].keyEnc, undefined);
  changeAccount(db, owner, vault, { ...dns, action: 'delete' });
});

test('certificates can be requested or uploaded before a website exists and are adopted when one is created', async () => {
  const { db, change, create } = fixture();
  Object.assign(db.infraVms[0], { gatewayMode: 'public', gatewayVersion: gatewayAgentVersion });
  const [owner] = db.users;
  const vault = new SecretVault('standalone-certificate-fixture');
  const domain = 'future.example.org';
  const pair = await selfsigned.generate([{ name: 'commonName', value: domain }], { extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: domain }] }] });
  const upload = changeCertificate(db, owner, false, vault, { domain, mode: 'upload', cert: pair.cert, privateKey: pair.private });
  assert.equal(upload.domain, domain);
  assert.equal(db.websites.some(site => site.domains.includes(domain)), false);
  assert.equal(db.websiteCertificates.length, 1);
  const routes = new Map();
  registerWebsiteRoutes((method, path, access, description, handler) => routes.set(method + path, handler));
  const panel = routes.get('GET/websites')({ db, user: owner });
  assert.equal(panel.standaloneCertificates[0].domain, domain);
  assert.doesNotMatch(JSON.stringify(panel.standaloneCertificates), /PRIVATE KEY|BEGIN CERTIFICATE|keyEnc/);

  const dns = changeAccount(db, owner, vault, { action: 'save', kind: 'dns', name: 'zone', zone: 'example.org', provider: 'aliyun', access: 'access-test', secret: 'secret-test' });
  const identity = changeAccount(db, owner, vault, { action: 'save', kind: 'acme', name: 'ca', email: 'test@example.org', provider: 'letsencrypt', agreed: true });
  changeCertificate(db, owner, false, vault, { domain, mode: 'dns', dnsId: dns.id, acmeId: identity.id });
  const job = db.asyncJobs.find(row => row.type === 'website_issue');
  const store = { read: () => db, write: fn => fn(db) };
  await issueCertificate(store, vault, job, async () => ({ cert: pair.cert, key: pair.private }));
  job.status = 'completed';
  const fingerprint = new X509Certificate(pair.cert).fingerprint256;
  assert.equal(db.websiteCertificates[0].tls.fingerprint, fingerprint);

  change({ ...create, domains: [domain] });
  assert.equal(db.websiteCertificates.length, 0);
  assert.equal(db.websites[0].tls[domain].fingerprint, fingerprint);
});

test('a gateway selected for removal cannot receive new websites even after failed-job history is cleared', () => {
  const { db, create, change } = fixture();
  db.infraVms[0].gatewayDeleting = 900;
  assert.throws(() => change(create), /请检查隔离网关/);
  assert.equal(db.websites.length, 0);
});

test('DNS proof and review precede routing, certificate state reflects the gateway, and PVE rate drift suspends routes', async () => {
  const { db, create, change, config, sync, review, snapshots, service, vm } = fixture();
  change(create);
  await sync();
  const site = db.websites[0];
  assert.equal(site.status, 'dns');
  assert.deepEqual(snapshots.at(-1).routes, []);
  service.dns = true;
  await sync();
  assert.equal(site.status, 'review');
  await review();
  await sync();
  assert.equal(snapshots.at(-1).routes.length, 2);
  assert.equal(site.certificates['example.test'], '2099-01-01T00:00:00Z');
  const count = snapshots.length;
  await sync();
  assert.equal(snapshots.length, count);
  vm.trafficLimitBytes = vm.trafficUsedBytes = 100;
  await sync();
  assert.equal(site.status, 'network');
  assert.deepEqual(snapshots.at(-1).routes, []);
  config.net0 = 'virtio=AA,bridge=vmbr0,rate=0.625';
  await sync();
  assert.equal(site.status, 'active');
  vm.reinstalledAt = now();
  await sync();
  assert.equal(site.status, 'review');
  assert.deepEqual(snapshots.at(-1).routes, []);
  vm.userId = 2;
  await sync();
  assert.equal(db.websites.length, 0);
  change({ ...create, domains: ['new-owner.test'] }, db.users[1]);
  assert.equal(db.websites[0].userId, 2);
});

test('management IPs on independent nodes do not take a website offline', async () => {
  const { db, vm, activate, snapshots, sync } = fixture();
  await activate();
  const infra = { id: 12, nodeId: 'other', managementIp: vm.ip };
  db.infraVms.push(infra);
  await sync();
  assert.equal(db.websites[0].status, 'active');
  assert.equal(snapshots.at(-1).routes.length, 2);
  infra.nodeId = vm.pve.nodeId;
  await sync();
  assert.equal(db.websites[0].status, 'offline');
  assert.deepEqual(snapshots.at(-1).routes, []);
});

test('migration keeps working routes until a live gateway matches the current bridge and VLAN', async () => {
  const { db, activate, entry, service, sync, snapshots, change, create } = fixture();
  await activate();
  const old = db.infraVms[0];
  const candidate = (id, bridge, vlanTag) => ({ ...old, id, vmid: String(300 + id), gatewayIdentity: 'gateway-' + id,
    gatewayNetwork: { ...old.gatewayNetwork, ip: '192.168.9.' + id, bridge, vlanTag }, gatewayDigest: '' });
  db.infraVms.unshift(candidate(10, 'vmbr1', null), candidate(11, 'vmbr0', 33), candidate(12, 'vmbr0', null));
  delete old.gatewayNetwork;
  service.unavailableGateway = 12;
  const site = db.websites[0];
  change({ ...create, action: 'edit', ids: [site.id], notes: 'stays online' });
  await sync();
  assert.equal(site.status, 'active');
  assert.equal(entry.websiteGatewayId, old.id);
  assert.equal(snapshots.at(-1).routes.length, 2);
  service.unavailableGateway = null;
  await sync();
  assert.equal(site.gatewayId, 12);
  assert.deepEqual(snapshots.at(-1).routes, []);
  assert.equal(entry.websiteGatewayId, undefined);
});

test('a site previously pinned to a mismatched bridge moves to a verified gateway', async () => {
  const { db, activate, sync } = fixture();
  await activate();
  const old = db.infraVms[0];
  db.infraVms.push({ ...old, id: 9, vmid: '302', gatewayIdentity: 'new' });
  old.gatewayNetwork = { ...old.gatewayNetwork, bridge: 'vmbr9' };
  await sync();
  assert.equal(db.websites[0].status, 'network');
  await sync();
  assert.equal(db.websites[0].gatewayId, 9);
});

test('a compliant pending NIC cannot mask an uncapped current NIC or unavailable live config', async () => {
  const { activate, config, driver, sync, snapshots, db } = fixture();
  await activate();
  config.net0 = 'virtio=AA,bridge=vmbr0';
  await sync();
  assert.equal(db.websites[0].status, 'network');
  assert.deepEqual(snapshots.at(-1).routes, []);
  delete driver.currentConfig;
  await sync();
  assert.equal(db.websites[0].status, 'network');
});

test('legacy sites and new siblings switch together only after the old gateway confirms removal', async () => {
  const { db, activate, change, create, entry, service, sync, snapshots } = fixture();
  await activate();
  const site = db.websites[0];
  const old = db.infraVms[0];
  const replacement = { ...old, id: 9, vmid: '302', gatewayIdentity: 'new', gatewayDigest: '', gatewayRevision: 0, gatewayConfigDigest: '' };
  delete old.gatewayNetwork;
  db.infraVms.push(replacement);
  const routes = new Map();
  registerWebsiteRoutes((method, path, access, desc, handler) => routes.set(method + path, handler));
  const panel = () => routes.get('GET/websites')({ db, user: db.users[0] });
  assert.equal(panel().instances.length, 1);
  change({ ...create, action: 'edit', ids: [site.id], notes: 'edited' });
  const { ids } = change({ ...create, domains: ['second.test'] });
  change({ action: 'block', ids }, db.users[2]);
  service.online = false;
  await assert.rejects(sync(), /同步失败/);
  assert.equal(entry.websiteGatewayId, old.id);
  assert.deepEqual(snapshots.at(-1).routes, []);
  assert.equal(site.status, 'migrating');
  assert.ok(db.websites.every(row => row.gatewayId === old.id));
  assert.deepEqual(await sync(9), { skipped: true });
  service.online = true;
  await sync();
  assert.ok(db.websites.every(row => row.gatewayId === replacement.id));
  assert.equal(entry.websiteGatewayId, undefined);
  assert.equal(site.notes, 'edited');
  assert.equal(site.review, null);
  assert.deepEqual(site.certificates, {});
  assert.equal(site.certCheckedAt, '');
  assert.equal(db.websites[0].blocked, true);
  assert.ok(db.asyncJobs.some(job => job.type === 'website_sync' && job.targetId === '9'));
  await sync(9);
  assert.equal(site.status, 'review');
  assert.equal(db.websites[0].status, 'blocked');
  assert.equal(panel().websites[0].gatewayIp, replacement.gatewayNetwork.ip);
});

test('the scheduler migrates a stopped legacy site even without an edit', async () => {
  const { db, change, create, sync } = fixture();
  const { ids } = change(create);
  change({ action: 'stop', ids });
  await sync();
  db.asyncJobs.length = 0;
  db.infraVms.push({ ...db.infraVms[0], id: 9, vmid: '302' });
  delete db.infraVms[0].gatewayNetwork;
  await scheduleWebsites({ read: () => db }, job => sync(job.targetId));
  assert.equal(db.websites[0].gatewayId, 9);
  assert.equal(db.websites[0].status, 'stopped');
});

test('only the linked owner can retrieve the canonical public gateway root', async () => {
  const { activate, db, vm } = fixture();
  await activate();
  db.infraVms[0].gatewayIdentity = 'a'.repeat(64);
  assert.equal(db.infraVms[0].gatewayMode, 'isolated');
  assert.ok(websiteOrigin(db, vm, db.infraVms[0]));
  const cert = rootCertificates.map(pem => new X509Certificate(pem)).find(row => row.ca && row.checkIssued(row)
    && row.verify(row.publicKey) && Date.parse(row.validFrom) <= Date.now() && Date.parse(row.validTo) > Date.now());
  const routes = new Map();
  let calls = 0;
  const factory = (node, gateway) => websiteAgent(node, gateway, null, async (_, command, options) => {
    calls++;
    assert.equal(gateway.id, 8);
    assert.deepEqual(JSON.parse(options.input).data, { mode: 'root', tlsMode: 'internal' });
    return { stdout: JSON.stringify({ pem: cert.toString() + '\nPRIVATE DATA', key: 'private' }) };
  });
  registerWebsiteRoutes((method, path, access, desc, handler) => routes.set(method + path, { access, handler }), factory);
  const customer = routes.get('GET/websites/:id/root-certificate');
  const context = { db, read: () => db, params: { id: db.websites[0].id } };
  assert.equal(routes.get('GET/admin/websites/:id/root-certificate'), undefined);
  await assert.rejects(customer.handler({ ...context, user: db.users[1] }), /不存在/);
  assert.equal(calls, 0);
  const expected = { pem: cert.toString(), fingerprint: cert.fingerprint256 };
  assert.deepEqual(await customer.handler({ ...context, user: db.users[0] }), expected);
  vm.userId = 2;
  await assert.rejects(customer.handler({ ...context, user: db.users[0] }), /不可用/);
  assert.equal(calls, 1);
});

test('gateway ACK loss holds the old address across deletion and a higher revision releases it', async () => {
  const { db, activate, change, service, sync, entry, snapshots } = fixture();
  await activate();
  change({ action: 'delete', ids: [db.websites[0].id] });
  releaseAddress(db, entry);
  assert.equal(isAddressAvailable(entry), false);
  service.online = false;
  await assert.rejects(sync, /网关同步失败：Lost ACK/);
  assert.equal(db.infraVms[0].gatewayError, '网关同步失败：Lost ACK');
  assert.equal(db.websites.length, 0);
  assert.equal(isAddressAvailable(entry), false);
  service.online = true;
  await sync();
  assert.ok(snapshots.at(-1).revision > snapshots.at(-2).revision);
  assert.equal(isAddressAvailable(entry), true);
  assert.equal(db.websites.length, 0);
});

test('gateway sync errors preserve the diagnostic at the end of long command output', async () => {
  const { db, activate, service, sync } = fixture();
  await activate();
  service.digest = 'changed';
  service.apply = async () => { throw new Error('Caddy output '.repeat(50) + 'actual reload failure'); };
  await assert.rejects(sync, /actual reload failure/);
  assert.match(db.infraVms[0].gatewayError, /actual reload failure/);
});

test('website deletion removes the record immediately and retries gateway cleanup after failure', async () => {
  const { db, change, create, store, service, sync } = fixture();
  const { ids } = change(create);
  const entry = db.ipAddresses[0];
  const site = db.websites[0];
  site.status = 'active';
  db.infraVms[0].gatewayDigest = 'old-routes';
  db.infraVms[0].gatewayRevision = 4;
  db.infraVms[0].gatewayConfigDigest = 'old-config';
  db.ipAddresses[0].websiteGatewayId = db.infraVms[0].id;
  releaseAddress(db, entry);
  change({ action: 'delete', ids });
  const routes = new Map();
  registerWebsiteRoutes((method, path, _access, _description, handler) => routes.set(method + path, handler));
  assert.equal(routes.get('GET/websites')({ db, user: db.users[0] }).websites.length, 0);
  assert.equal(db.websites.length, 0);
  assert.equal(isAddressAvailable(entry), false);
  const failedSync = db.asyncJobs.find(job => job.type === 'website_sync');
  assert.equal(failedSync.status, 'pending');
  service.online = false;
  await assert.rejects(sync, /同步失败/);
  assert.equal(isAddressAvailable(entry), false);
  failedSync.status = 'failed';
  service.online = true;
  let scheduled = 0;
  await scheduleWebsites(store, async () => { scheduled++; });
  assert.equal(scheduled, 1);
  await sync();
  assert.equal(isAddressAvailable(entry), true);
  assert.ok(db.infraVms[0].gatewayDigest);
  assert.notEqual(db.infraVms[0].gatewayDigest, 'old-routes');
});

test('review outages preserve approved sites, high risk blocks them and new origins must be reviewed', async () => {
  const { activate, create, change, db, service, review, sync, snapshots } = fixture();
  await activate();
  const site = db.websites[0];
  site.review.at = '2001-01-01';
  service.score = null;
  await assert.rejects(review, /审核接口/);
  await sync();
  assert.equal(site.status, 'active');
  service.score = 96;
  await review();
  await sync();
  assert.equal(site.status, 'blocked');
  assert.deepEqual(snapshots.at(-1).routes, []);
  const ids = [site.id];
  change({ action: 'recheck', ids }, db.users[2]);
  change({ ...create, action: 'edit', ids, port: 8443 });
  await sync();
  assert.equal(site.status, 'review');
  assert.equal(site.review, null);
});

test('review API rejects incomplete responses and does not forward credentials through redirects', async () => {
  const settings = { enabled: true, baseUrl: 'https://review.test', model: 'local', apiKeyEnc: 'encrypted' };
  const vault = { decrypt: () => 'token' };
  const fetch = async (url, options) => {
    assert.equal(url, settings.baseUrl + '/v1/chat/completions');
    assert.equal(options.redirect, 'error');
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{}' } }] }) };
  };
  await assert.rejects(reviewWebsite(settings, vault, [{ text: 'homepage', status: 200 }], fetch), /审核结果无效/);
  assert.equal((await reviewWebsite(settings, vault, [{ status: 302 }], fetch)).score, 60);
});

test('website review categories are validated, returned without secrets and applied to the review request', async () => {
  assert.deepEqual(normalizeWebsiteReviewCategories(['spam', 'adult', 'spam', 'unknown', 3]), ['spam', 'adult']);
  assert.deepEqual(normalizeWebsiteReviewCategories(undefined, ['malware']), ['malware']);
  assert.deepEqual(normalizeWebsiteReviewCategories(undefined), WEBSITE_REVIEW_CATEGORIES.map(([id]) => id));

  const { db } = fixture();
  db.websites.push({ id: 901, userId: db.instances[0].userId, instanceId: db.instances[0].id, domains: ['review.test'],
    gatewayId: db.infraVms[0].id, generation: 4, status: 'active', enabled: true, blocked: false,
    protocol: 'https', port: 443, review: { score: 5 }, lastAttempt: 'old' });
  const routes = new Map();
  registerWebsiteRoutes((method, path, access, _description, handler) => routes.set(method + path, { access, handler }));
  const writeReview = routes.get('PATCH/admin/websites/review').handler;
  const saved = writeReview({
    db, user: db.users[2], body: { baseUrl: 'https://review.test/v1', model: 'review-model', apiKey: 'token', blockedCategories: ['spam', 'spam', 'bad-id'] },
    vault: { encrypt: value => 'encrypted:' + value }, write: action => action(db),
  });
  assert.deepEqual(saved.blockedCategories, ['spam']);
  assert.equal(saved.apiKeyEnc, undefined);
  assert.equal(db.websites[0].review, null);
  assert.equal(db.websites[0].generation, 5);
  assert.equal(db.websites[0].lastAttempt, '');
  assert.deepEqual(routes.get('GET/admin/websites').handler({ db, user: db.users[2] }).settings.blockedCategories, ['spam']);

  let prompt;
  await reviewWebsite({ enabled: true, baseUrl: 'https://review.test', model: 'review-model', apiKeyEnc: 'encrypted', blockedCategories: ['gambling'] },
    { decrypt: () => 'token' }, [{ status: 200, text: 'content' }], async (_url, options) => {
      prompt = JSON.parse(options.body).messages[0].content;
      return { ok: true, json: async () => ({ choices: [{ message: { content: '{"score":10,"reason":"正常"}' } }] }) };
    });
  assert.match(prompt, /赌博博彩/);
  assert.doesNotMatch(prompt, /色情内容/);
});

test('appeals require a current administrator decision and removal stops routing before IP reuse', async () => {
  const { activate, db, change, sync, service, review, entry, vm, snapshots } = fixture();
  await activate();
  service.score = 88;
  await review();
  await sync();
  const site = db.websites[0];
  const ids = [site.id];
  change({ action: 'appeal', ids, appeal: '整改完毕' });
  const request = { action: 'approve', ids, reviewedAt: site.review.at, reason: '已核实' };
  assert.throws(() => change(request), /无权/);
  assert.throws(() => change({ ...request, reviewedAt: '' }, db.users[2]), /审核记录/);
  change(request, db.users[2]);
  await sync();
  assert.equal(site.status, 'active');
  assert.equal(site.review.manual, true);
  vm.status = 'deleted';
  releaseAddress(db, entry);
  assert.equal(isAddressAvailable(entry), false);
  await sync();
  assert.equal(db.websites.length, 0);
  assert.deepEqual(snapshots.at(-1).routes, []);
  assert.equal(isAddressAvailable(entry), true);
});

test('an origin change during a review discards the old verdict', async () => {
  const { db, activate, create, change, sync, service, review } = fixture();
  await activate();
  const site = db.websites[0];
  const ids = [site.id];
  service.inspect = async () => {
    change({ ...create, ids, action: 'edit', port: 8080 });
    return { pages: [{ path: '/', status: 200, text: 'previous site' }] };
  };
  await review();
  await sync();
  assert.equal(site.review, null);
  assert.equal(site.status, 'review');
});

test('periodic synchronization shares a gateway lock with user jobs and does not grow the job list', async () => {
  const { activate, db, service, sync } = fixture();
  await activate();
  db.asyncJobs.length = 0;
  const status = service.status;
  let concurrent;
  service.status = async () => {
    concurrent = await sync();
    return status();
  };
  await scheduleWebsites({ read: () => db }, job => sync(job.targetId));
  assert.equal(concurrent.deferred, true);
  assert.equal(db.asyncJobs.length, 0);
});

test('guest transport pins the node, sends the snapshot through stdin and verifies the returned revision', async () => {
  const { db } = fixture();
  const node = db.computeNodes[0];
  const gateway = { ...db.infraVms[0], gatewayIdentity: 'a'.repeat(64) };
  const snapshot = { revision: 7, routes: [{ domain: 'green.test', address: '192.168.9.11', port: 80, https: false }] };
  const agent = websiteAgent(node, gateway, null, async (_, command, options) => {
    const input = JSON.parse(options.input);
    assert.equal(input.operation, 'apply');
    const nodeProgram = Buffer.from(command.split("'")[1], 'base64').toString();
    assert.match(nodeProgram, /'--current','1'/);
    assert.match(nodeProgram, /Gateway operation failed \(exitcode /);
    assert.match(input.program, /Gateway agent failed \(exitcode /);
    assert.match(input.program, /Caddy configuration validation failed/);
    assert.match(input.program, /var\/lib\/caddy\/\.local\/share\/caddy/);
    assert.equal(input.vmid, gateway.vmid);
    assert.deepEqual(input.data, snapshot);
    assert.ok(!command.includes('green.test'));
    return { stdout: JSON.stringify({ active: true, version: '0.1.0', revision: 6, routes: 1 }) };
  });
  await assert.rejects(agent.apply(snapshot), /尚未确认/);
  node.ssh.host = 'changed';
  assert.throws(() => websiteAgent(node, gateway, null), /身份/);
});

test('origins must be reachable on the pinned gateway subnet, bridge and VLAN', async () => {
  const { db, config, activate, sync, snapshots, change, create } = fixture();
  const network = { bridge: 'vmbr0', ip: '192.168.8.5', prefix: 24, vlanTag: null };
  db.infraVms[0].gatewayNetwork = network;
  assert.throws(() => change(create), /NAT/);
  network.ip = '192.168.9.5';
  await activate();
  config.net0 += ',tag=20';
  await sync();
  assert.equal(db.websites[0].status, 'network');
  assert.deepEqual(snapshots.at(-1).routes, []);
  config.net0 = 'virtio=AA,bridge=vmbr1,rate=2.5';
  await sync();
  assert.equal(db.websites[0].status, 'network');
});

test('runtime drift forces reapply even at equal revision and route count, and missing confirmation retains IP', async () => {
  const { db, activate, service, snapshots, sync, change, entry } = fixture();
  await activate();
  const before = snapshots.at(-1);
  service.digest = 'different';
  await sync();
  assert.equal(snapshots.at(-1).revision, before.revision + 1);
  assert.deepEqual(snapshots.at(-1).routes, before.routes);
  change({ action: 'delete', ids: [db.websites[0].id] });
  releaseAddress(db, entry);
  service.apply = async ({ revision }) => ({ revision, routes: 0 });
  await assert.rejects(sync, /同步失败/);
  assert.equal(isAddressAvailable(entry), false);
  assert.equal(db.websites.length, 0);
});

test('first review failures show their stage and retry time and clear after recovery', async () => {
  const { db, change, create, service, sync, review } = fixture();
  change(create);
  service.dns = true;
  await sync();
  service.inspect = async () => { throw new Error('internal diagnostic'); };
  await assert.rejects(review, /审核接口/);
  const site = db.websites[0];
  await sync();
  assert.equal(site.status, 'review_failed');
  assert.equal(site.reviewFailure.cause, 'origin');
  assert.ok(Date.parse(site.reviewFailure.retryAt) > Date.now());
  const routes = new Map();
  registerWebsiteRoutes((method, path, access, desc, handler) => routes.set(method + path, handler));
  const panel = routes.get('GET/websites')({ db, user: db.users[0] });
  assert.deepEqual(panel.websites[0].reviewFailure, site.reviewFailure);
  db.asyncJobs.length = 0;
  site.lastAttempt = '2001-01-01';
  await sync();
  assert.equal(db.asyncJobs.at(-1).type, 'website_review');
  service.inspect = async () => ({ pages: [{ path: '/', status: 200, text: 'home' }, { path: '/docs', status: 200, text: 'details' }] });
  service.score = null;
  await assert.rejects(review, /审核接口/);
  assert.equal(site.reviewFailure.cause, 'api');
  service.score = 12;
  await review();
  await sync();
  assert.equal(site.status, 'active');
  assert.equal(site.reviewFailure, undefined);
  assert.equal(service.pages.filter(page => page.path === '/docs').length, 2);
});

test('guest sampling reads JSON and only bounded same-origin links through the selected address', async () => {
  const { db } = fixture();
  const gateway = { ...db.infraVms[0], gatewayIdentity: 'a'.repeat(64) };
  const harness = String.raw`import io, json, socket, sys
from unittest.mock import patch
program = sys.argv[1]
class Connection:
    def __enter__(self): return self
    def __exit__(self,*args): pass
    def sendall(self, data): self.path = data.split()[1]
    def makefile(self, mode):
        if self.path == b'/':
            return io.BytesIO(b'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\nhello<a href="/slow">slow</a><a href="/about">about</a><a href="http://other.test/bad">other</a><a href="/skip?key=value">skip</a>')
        if self.path == b'/api':
            return io.BytesIO(b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{"route":"api"}')
        if self.path == b'/slow': raise socket.timeout('slow child')
        assert self.path == b'/about'
        return io.BytesIO(b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{"ok":true}')
def connect(address, timeout):
    assert address == ('192.168.9.11',80)
    return Connection()
with patch.object(socket,'create_connection',connect): exec(program,{})`;
  const agent = websiteAgent(db.computeNodes[0], gateway, null, async (_, command, options) => {
    const input = JSON.parse(options.input);
    const result = spawnSync(process.env.IDC_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
      ['-c', harness, input.program], { input: JSON.stringify(input.data), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result;
  });
  const { pages } = await agent.inspect({ address: '192.168.9.11', port: 80, domain: 'example.test', https: false });
  assert.deepEqual(pages.map(page => page.path), ['/', '/about']);
  assert.equal(pages[1].text, '{"ok":true}');
  const proxy = await agent.inspect({ address: '192.168.9.11', port: 80, domain: 'example.test', https: false, path: '/api' });
  assert.deepEqual(proxy.pages, [{ path: '/api', status: 200, text: '{"route":"api"}' }]);
});

test('guest verifies Caddy runtime against the adapted file before acknowledging a snapshot', async () => {
  const { db } = fixture();
  const gateway = { ...db.infraVms[0], gatewayIdentity: 'a'.repeat(64) };
  const harness = String.raw`import http.client, io, json, os, pathlib, subprocess, sys
from unittest.mock import patch, mock_open
import types
sys.modules['fcntl'] = types.SimpleNamespace(LOCK_EX=2, flock=lambda *args: None)
sys.modules['grp'] = types.SimpleNamespace(getgrnam=lambda name: types.SimpleNamespace(gr_gid=0))
sys.modules['pwd'] = types.SimpleNamespace(getpwnam=lambda name: types.SimpleNamespace(pw_uid=0))
import grp, pwd
operation, program, runtime, *flags = sys.argv[1:]
sys.argv = [sys.argv[0], operation, *flags]
def agent(args, **options):
    if args[0] == '/usr/local/bin/idc-gateway':
        assert args[1] == operation
        if operation == 'apply':
            assert json.load(options['stdin']) == {'revision': 5, 'routes': []}
        return json.dumps(dict(active=True,version='0.1.0',revision=5,routes=0))
    assert args[1] == 'adapt'
    return b'{"apps":{}}'
class Connection:
    def __init__(self, host, port, timeout): assert (host, port) == ('127.0.0.1',2019)
    def request(self, method, path): assert (method, path) == ('GET','/config/')
    def getresponse(self):
        response = io.BytesIO(runtime.encode())
        response.status = 200
        return response
with patch('builtins.open',mock_open()), patch.object(pathlib.Path,'exists',return_value=False), patch.object(http.client,'HTTPConnection',Connection), patch.object(pathlib.Path,'read_bytes',return_value=b'unchanged'), patch.object(os,'makedirs'), patch.object(os,'chown',create=True), patch.object(os,'chmod'), patch.object(subprocess,'check_output',agent):
    exec(program,{})`;
  let runtime = '{"apps":{}}';
  const agent = websiteAgent(db.computeNodes[0], gateway, null, async (_, command, options) => {
    const input = JSON.parse(options.input);
    const result = spawnSync(process.env.IDC_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
      ['-c', harness, input.operation, input.program, runtime, ...(input.data.verify ? ['verify'] : [])], { input: JSON.stringify(input.data), encoding: 'utf8' });
    if (result.status) throw new Error(result.stderr);
    return result;
  });
  const snapshot = { revision: 5, routes: [] };
  const confirmed = await agent.apply(snapshot);
  assert.equal((await agent.status()).configDigest, confirmed.configDigest);
  runtime = '{"apps":{"http":{}}}';
  assert.notEqual((await agent.status()).configDigest, confirmed.configDigest);
  await assert.rejects(agent.status({ verify: true }), /runtime differs/);
  await assert.rejects(agent.status({ recover: true }), /runtime differs/);
  await assert.rejects(agent.apply(snapshot), /runtime differs/);
});
