import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { MockDriver } from '../src/compute/mock-driver.mjs';
import { normalizeIpEntry } from '../src/ipam.mjs';
import { recoverJobs, runJobs } from '../src/jobs.mjs';
import { previewLogCleanup } from '../src/log-cleanup.mjs';
import { createNodeComponentJobHandlers, DEFAULT_GITHUB_TEMPLATE_REPO, listGitHubTemplates } from '../src/node-components.mjs';
import { NAT_SYNC_JOB } from '../src/nat-service.mjs';
import { createIkuaiClient, normalizeComputeNode } from '../src/node-management.mjs';
import { createProvisionJobHandlers } from '../src/provisioning.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';
import { approvedCloudTemplates, cacheKeyFor, imageKey, importedTemplateName, matchesTemplateNodeScope, nodeCloudBinding, rememberTemplateCatalog, resolveDeliveryTemplate, templateNodeScope, verifiedTemplateCache } from '../src/template-delivery.mjs';
import { SecretVault } from '../src/vault.mjs';
import { WINDOWS_RELEASE_TEMPLATES, normalizeMultipartAsset } from '../src/windows-release-templates.mjs';

const digest = '2'.repeat(64);

test('template snapshots and cache keys isolate direct PVE and SSH forwarding', () => {
  const direct = { id: 'shared', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    pve: { endpoint: 'https://192.0.2.10:8006', nodeName: 'pve' }, ssh: { host: '192.0.2.10', port: 22, hostKeyFingerprint: 'key' } };
  const proxied = { ...direct, updatedAt: '2026-01-03T00:00:00Z', pve: { ...direct.pve, proxyViaSsh: true } };
  const snapshot = { key: 'fixed' };
  const originalKey = cacheKeyFor(direct, snapshot);
  const db = { nodeTemplateCache: { [originalKey]: { nodeId: direct.id, vmid: '9010' } } };
  assert.notEqual(originalKey, cacheKeyFor(proxied, snapshot));
  assert.equal(verifiedTemplateCache(db, direct, snapshot).vmid, '9010');
  assert.equal(verifiedTemplateCache(db, proxied, snapshot), null);
  assert.equal(matchesTemplateNodeScope(proxied, templateNodeScope(direct)), false);
  const legacy = createHash('sha256').update(JSON.stringify(
    [direct.id, direct.pve.endpoint, direct.pve.nodeName, direct.ssh.host, direct.ssh.port, direct.ssh.hostKeyFingerprint],
  )).digest('hex');
  assert.equal(matchesTemplateNodeScope(direct, legacy, '2026-01-02T00:00:00Z'), true);
  assert.equal(matchesTemplateNodeScope(proxied, legacy, '2026-01-02T00:00:00Z'), false);
});
const file = 'vzdump-qemu-9302-debian-13-amd64.vma.zst';
const url = `https://github.com/${DEFAULT_GITHUB_TEMPLATE_REPO}/releases/download/v1/${file}`;
const asset = { alias: 'debian-13', url, filename: file, ostype: 'l26', sizeBytes: 1200, sha256: digest, source: 'release', tag: 'v1' };
const ubuntuFile = 'vzdump-qemu-9301-ubuntu-24.04-amd64.vma.zst';
const ubuntu = { ...asset, alias: 'ubuntu-24.04', filename: ubuntuFile,
  url: `https://github.com/${DEFAULT_GITHUB_TEMPLATE_REPO}/releases/download/v1/${ubuntuFile}`, sha256: '3'.repeat(64) };
const catalog = { repo: DEFAULT_GITHUB_TEMPLATE_REPO, templates: [asset, ubuntu] };
const isProvision = job => job.type === 'provision_instance';
const isImport = job => job.type === 'node_template_import';
const pricing = { stock: 10, active: true, monthlyPrice: 1000, cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 1000, maxNatRules: 0, maxSnapshots: 0, maxBackups: 0 };

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'idc-on-demand-'));
  const store = await createTestStore();
  const vault = new SecretVault('templates-test-0123456789-0123456789');
  const products = store.write(db => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', role: 'admin', password: 'admin-password' });
    const user = addUser(db, { email: 'user@example.test', name: 'User', password: 'customer-password' });
    user.balance = 20000;
    return ['a', 'b'].map((nodeId, n) => {
      db.computeNodes.push(normalizeComputeNode({
        id: nodeId, name: nodeId, driverType: 'pve', enabled: true, autoProvision: true,
        capacity: { cpuBase: 16, memMbBase: 32768, diskGbBase: 500 },
        pve: { nodeName: nodeId, endpoint: `https://192.0.2.${n + 10}:8006`, storage: `storage-${nodeId}`, templateVmid: '9001' },
        ssh: { enabled: true, host: `192.0.2.${n + 10}`, username: 'root', hostKeyFingerprint: 'SHA256:dGVzdA' },
        sshPassword: 'fake-node-password',
      }, null, { vault }));
      for (let i = 20; i < 26; i++) db.ipAddresses.push(normalizeIpEntry({
        nodeId, poolType: 'nat', ip: `192.168.${10+n}.${i}`, prefix: 24, gateway: `192.168.${10+n}.1`,
      }));
      return addRow(db, 'products', {
        ...pricing, name: `Cloud ${nodeId}`, kind: 'cloud', networkMode: 'nat', region: 'HK', family: 'General',
        nodeId, images: ['Ubuntu-24.04', 'Debian 13', 'Alpine'], addonPrices: { dataDisk: 500 },
      });
    });
  });
  rememberTemplateCatalog(store, catalog);
  const drivers = new Map(products.map(product => [product.nodeId, new MockDriver({ nodeId: product.nodeId })]));
  const agentPasswordCalls = [];
  let agentPasswordUnavailable = false;
  for (const driver of drivers.values()) {
    driver.agentSetPassword = async (vmid, username, password) => {
      assert.equal((await driver.status(vmid)).status, 'running');
      agentPasswordCalls.push({ vmid, username, password });
      if (agentPasswordUnavailable) throw new Error('guest agent unavailable');
    };
  }
  const driverFactory = node => drivers.get(node.id);
  const nodeCommands = [];
  const observedDownloads = [];
  const multipartCalls = [];
  let simulateFailure = false;
  const sshRunner = async (credentials, command, options) => {
    nodeCommands.push(command);
    const nodeId = credentials.config.host.endsWith('.10') ? 'a' : 'b';
    if (options.input) {
      const request = JSON.parse(options.input);
      multipartCalls.push(request);
      if (request.op === 'cancel' || request.op === 'cleanup') {
        options.onLine({ type: 'result', result: request.op === 'cancel' ? { requested: true } : { deleted: 3 } });
        return {};
      }
      const total = request.sizeBytes;
      options.onLine({ type: 'progress', phase: 'downloading', bytes: 123456789, total, part: 1, parts: 3 });
      observedDownloads.push(store.read().asyncJobs.find(row => row.id === request.runId)?.progress);
      if (simulateFailure) {
        const code = simulateFailure === 'cancel' ? 'TEMPLATE_CANCELLED' : 'TEMPLATE_NODE_ERROR';
        throw Object.assign(new Error('分卷 SHA-256 校验失败'), { code, retryable: false, state: { phase: 'verifying' } });
      }
      const vmid = request.vmid || String(9300 + nodeCommands.length);
      drivers.get(nodeId).machines.set(vmid, { vmid, template: true, name: importedTemplateName(request.cacheKey), ostype: request.ostype, citype: 'configdrive2' });
      options.onLine({ type: 'progress', phase: 'confirming', bytes: total, total });
      options.onLine({ type: 'result', result: { vmid, sha256: request.sha256, sizeBytes: total } });
      return {};
    }
    const match = command.match(/idc-template-cache\/([a-f0-9]{64})/);
    assert.ok(match);
    options.onLine({ type: 'progress', phase: 'downloading', bytes: 600, total: 1200 });
    observedDownloads.push(store.read().asyncJobs.find(row => row.status === 'running' && row.payload?.cacheKey === match[1])?.progress);
    if (simulateFailure) throw Object.assign(new Error('断开 GitHub 连接'), { retryable: false });
    options.onLine({ type: 'progress', phase: 'importing', bytes: 1200, total: 1200 });
    const vmid = String(9300 + nodeCommands.length);
    drivers.get(nodeId).machines.set(vmid, { vmid, template: true, name: importedTemplateName(match[1]) });
    return { stdout: `IMPORTED_VMID:${vmid}:1200\n` };
  };
  const handlers = { ...createProvisionJobHandlers({ store, vault, driverFactory, env: {}, email: { enabled: false } }),
    ...createNodeComponentJobHandlers({ store, vault, driverFactory, sshRunner }) };
  const server = createServer(createApp({ store, vault }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  const fetchApi = async (path, body, session = {}, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
      method,
      headers: { ...(session.cookie && { cookie: session.cookie, 'x-csrf-token': session.csrf }), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: JSON.stringify(body),
    });
    const json = await response.json();
    return { ...json, status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
  const login = async (role, password) => {
    const result = await fetchApi('/login', { account: `${role}@example.test`, password });
    assert.equal(result.status, 200);
    return { cookie: result.cookie, csrf: result.data.csrf };
  };
  const user = await login('user', 'customer-password');
  const admin = await login('admin', 'admin-password');
  const approved = approvedCloudTemplates(store.read()).find(item => item.alias === 'Debian 13');
  assert.ok(approved);
  store.write(db => db.computeNodes.forEach(node => {
    node.pve.cloudTemplateBindings = { [imageKey(approved.alias)]: approved };
  }));
  const orderInput = (product, request, extra) => ({ productId: product.id, quantity: 1, months: 1,
    image: 'Debian 13', requestId: 'template-order-' + request, ...extra });
  const business = async () => {
    store.write(db => { for (const job of db.asyncJobs.filter(isProvision)) if (job.status === 'pending') job.nextRunAt = new Date(0).toISOString(); });
    return runJobs(store, handlers, { matches: isProvision });
  };
  return { store, products, drivers, handlers, nodeCommands, multipartCalls, observedDownloads, business, user, admin, fetchApi, orderInput,
    agentPasswordCalls, failAgentPassword: value => { agentPasswordUnavailable = value; },
    runDownloads: () => runJobs(store, handlers, { matches: isImport }), failDownload: value => { simulateFailure = value; } };
}

test('only approved release assets enter the automatic catalog and a failure retains the last catalog', async () => {
  const data = await listGitHubTemplates({ fetchImpl: async path => path.endsWith('templates.json')
    ? { ok: true, json: async () => ({ templates: [] }) }
    : { ok: true, json: async () => [{ tag_name: 'v1', assets: [{ name: file, browser_download_url: url, size: 1200, digest: 'sha256:' + digest }] }] } });
  assert.equal(data.templates[0].alias, 'debian-13');
  assert.equal(data.templates[0].sha256, digest);
  let db = {};
  const store = { read: () => db, write: fn => fn(db) };
  rememberTemplateCatalog(store, { ...data, templates: [{ ...asset, url: 'https://github.com/other/repo/releases/download/v1/debian.qcow2' }, ...data.templates] });
  assert.equal(db.templateCatalog.templates.length, 3);
  assert.equal(db.templateCatalog.templates[0].url, url);
  const saved = db.templateCatalog;
  rememberTemplateCatalog(store, { ...data, templates: [], warnings: ['GitHub unavailable'] });
  assert.equal(db.templateCatalog, saved);
});

test('Windows cloud bindings accept node-scoped custom names and support explicit prefetch', async t => {
  const { store, products, admin, fetchApi } = await setup(t);
  const [core] = WINDOWS_RELEASE_TEMPLATES.map(item => normalizeMultipartAsset(item));
  const result = await fetchApi(`/admin/compute-nodes/${products[0].nodeId}/templates/bind-cloud`, { key: core.key, bindingAlias: 'Windows Server Custom' }, admin);
  assert.equal(result.status, 200, JSON.stringify(result));
  const nodeA = store.read().computeNodes.find(node => node.id === products[0].nodeId);
  const nodeB = store.read().computeNodes.find(node => node.id === products[1].nodeId);
  assert.equal(nodeA.pve.cloudTemplateBindings[imageKey(core.alias)].key, core.key);
  assert.equal(nodeA.pve.cloudTemplateBindings[imageKey(core.alias)].bindingAlias, 'Windows Server Custom');
  assert.equal(nodeB.pve.cloudTemplateBindings[imageKey(core.alias)], undefined);
  assert.equal(result.data.job, undefined);
  assert.equal(store.read().asyncJobs.length, 0);
  const prefetchPath = `/admin/compute-nodes/${nodeA.id}/templates/prefetch`;
  const prefetchBody = { alias: 'Windows Server Custom', key: core.key };
  const prefetch = await fetchApi(prefetchPath, prefetchBody, admin);
  assert.equal(prefetch.status, 200, JSON.stringify(prefetch));
  assert.equal(prefetch.data.job.type, 'node_template_import');
  assert.equal(prefetch.data.job.payload.alias, core.alias);
  assert.equal(prefetch.data.job.payload.cacheKey, cacheKeyFor(nodeA, core));
  assert.equal((await fetchApi(prefetchPath, prefetchBody, admin)).data.job.id, prefetch.data.job.id);
  assert.equal(store.read().asyncJobs.length, 1);
  assert.deepEqual((await fetchApi(`/admin/product-template-options?nodeId=${nodeA.id}`, undefined, admin)).data.templates.map(row => row.alias).sort(),
    ['Debian 13', 'Windows Server Custom'].sort());
  assert.ok(!(await fetchApi(`/admin/product-template-options?nodeId=${nodeB.id}`, undefined, admin)).data.templates.some(row => row.alias === 'Windows Server Custom'));
  const unbound = await fetchApi(`/admin/compute-nodes/${nodeA.id}/templates/unbind-cloud`, { alias: 'Windows Server Custom', key: core.key }, admin);
  assert.equal(unbound.status, 200, JSON.stringify(unbound));
  assert.equal(nodeCloudBinding(store.read().computeNodes[0], 'Windows Server Custom'), null);
  store.write(db => { db.computeNodes[1].ssh.hostKeyFingerprint = ''; });
  const manual = await fetchApi(`/admin/compute-nodes/${nodeB.id}/templates/bind-cloud`, { key: core.key }, admin);
  assert.equal(manual.status, 200, JSON.stringify(manual));
  assert.equal(manual.data.job, undefined);
  assert.equal(store.read().asyncJobs.length, 1);
});

test('renaming a cloud binding preserves pinned orders and matches the original cached template', async t => {
  const { store, products, admin, user, fetchApi, orderInput, runDownloads, nodeCommands, business } = await setup(t);
  const product = products[0];
  const nodeId = product.nodeId;
  const endpoint = `/admin/compute-nodes/${nodeId}/templates/bind-cloud`;
  const debian = approvedCloudTemplates(store.read()).find(asset => asset.alias === 'Debian 13');
  const name = '自定义系统';
  const bound = await fetchApi(endpoint, { key: debian.key, bindingAlias: name, previousKey: debian.key }, admin);
  assert.equal(bound.status, 200, JSON.stringify(bound));
  assert.equal(bound.data.job, undefined, 'renaming an uncached binding does not queue a download');
  assert.equal(store.read().asyncJobs.length, 0);
  const prefetch = await fetchApi(endpoint.replace(/bind-cloud$/, 'prefetch'), { key: debian.key, alias: name }, admin);
  assert.equal(prefetch.status, 200, JSON.stringify(prefetch));
  const listed = (await fetchApi('/products')).data.find(row => row.id === product.id);
  assert.deepEqual(listed.images, [name]);
  assert.equal(listed.checkout.imageOsNames[name], debian.alias);
  const placed = await fetchApi('/orders', orderInput(product, 'custom-name', { image: name, deferPayment: true }), user);
  assert.equal(placed.status, 200, JSON.stringify(placed));
  const pinned = store.read().orders.find(order => order.id === placed.data.id).templateSelection;
  assert.deepEqual(pinned.asset, debian);
  assert.equal(pinned.bindingAlias, name);

  const ubuntu = approvedCloudTemplates(store.read()).find(asset => asset.alias === 'Ubuntu 24.04');
  assert.equal((await fetchApi(endpoint, { key: ubuntu.key, bindingAlias: name }, admin)).status, 409);
  const renamed = await fetchApi(endpoint, { key: debian.key, bindingAlias: '系统 2', previousKey: debian.key }, admin);
  assert.equal(renamed.status, 200, JSON.stringify(renamed));
  assert.equal(renamed.data.job, undefined);
  assert.deepEqual(store.read().asyncJobs.filter(isImport), [prefetch.data.job]);
  const node = store.read().computeNodes[0];
  assert.equal(nodeCloudBinding(node, name), null);
  assert.equal(nodeCloudBinding(node, name, { includePrevious: true }).key, debian.key);
  await runDownloads();
  const cacheKey = cacheKeyFor(node, debian);
  const cached = store.read().nodeTemplateCache[cacheKey];
  assert.deepEqual(cached.asset, debian);
  const cachedRename = await fetchApi(endpoint, { key: debian.key, bindingAlias: '已缓存系统', previousKey: debian.key }, admin);
  assert.equal(cachedRename.status, 200, JSON.stringify(cachedRename));
  assert.equal(cachedRename.data.job, undefined);
  assert.deepEqual(store.read().nodeTemplateCache[cacheKey], cached);
  assert.equal(store.read().asyncJobs.filter(isImport).length, 1);
  await runDownloads();
  assert.equal(nodeCommands.length, 1);
  assert.equal((await fetchApi(`/orders/${placed.data.id}/pay`, {}, user)).data.status, 'provisioning');
  await business();
  assert.equal(store.read().orders.find(order => order.id === placed.data.id).status, 'fulfilled');
  assert.equal(nodeCommands.length, 1, 'the order reuses the template prefetched before the rename');
});

test('products can select Ubuntu and Debian without cache only on their bound nodes', async t => {
  const { store, products, user, admin, fetchApi, orderInput } = await setup(t);
  const [nodeA, nodeB] = products.map(product => product.nodeId);
  const path = `/admin/compute-nodes/${nodeA}/templates/bind-cloud`;
  const template = approvedCloudTemplates(store.read()).find(row => row.alias === 'Ubuntu 24.04');
  assert.ok(template);
  const rejected = await fetchApi(path, { key: '0'.repeat(64), url: ubuntu.url, sha256: ubuntu.sha256 }, admin);
  assert.equal(rejected.error.code, 'CLOUD_TEMPLATE_UNAVAILABLE');
  assert.equal((await fetchApi(path, { key: template.key }, user)).status, 403);
  const bound = await fetchApi(path, { key: template.key }, admin);
  assert.deepEqual(bound.data?.binding, template);
  const options = ['Ubuntu 24.04', 'Debian 13'];
  assert.deepEqual((await fetchApi(`/admin/product-template-options?nodeId=${nodeA}`, undefined, admin))
    .data.templates.map(row => row.alias).sort(), [...options].sort());
  const update = { images: ['Ubuntu-24.04', 'Debian 13'] };
  const writeA = await fetchApi('/admin/products/' + products[0].id, update, admin, 'PATCH');
  assert.equal(writeA.status, 200, JSON.stringify(writeA));
  const writeB = await fetchApi('/admin/products/' + products[1].id, update, admin, 'PATCH');
  assert.equal(writeB.error.code, 'PVE_TEMPLATE_UNAVAILABLE');
  const listing = (await fetchApi('/products')).data;
  assert.deepEqual(listing.find(row => row.id === products[0].id).images, options);
  assert.deepEqual(listing.find(row => row.id === products[0].id).checkout.onDemandImages, options);
  assert.deepEqual(listing.find(row => row.id === products[1].id).images, ['Debian 13']);
  for (const image of options) assert.equal((await fetchApi('/quote', orderInput(products[0], 'both', { image }))).status, 200);
  assert.equal((await fetchApi('/admin/compute-nodes/' + nodeB + '/templates/prefetch', {
    alias: template.alias, key: template.key,
  }, admin)).status, 409);
  assert.equal(store.read().asyncJobs.length, 1);
  assert.equal(Object.keys(store.read().nodeTemplateCache || {}).length, 0);
});

test('prefetch deduplicates, and rebind or unbind preserves existing orders and cached templates', async t => {
  const { store, products, drivers, nodeCommands, user, admin, fetchApi, orderInput, business, runDownloads } = await setup(t);
  const product = products[0];
  const node = store.read().computeNodes[0];
  const endpoint = '/admin/compute-nodes/' + node.id + '/templates/';
  const first = approvedCloudTemplates(store.read()).find(row => row.alias === 'Debian 13');
  const originalInput = { alias: first.alias, key: first.key };
  const prefetch = await fetchApi(endpoint + 'prefetch', originalInput, admin);
  assert.equal(prefetch.status, 200, JSON.stringify(prefetch));
  assert.equal((await fetchApi(endpoint + 'prefetch', originalInput, admin)).data.job.id, prefetch.data.job.id);
  const quote1 = await fetchApi('/quote', orderInput(product, 'v1'));
  const order1 = (await fetchApi('/orders', orderInput(product, 'v1', { deferPayment: true, quoteKey: quote1.data.quoteKey }), user)).data;
  await runDownloads();
  const originalCache = store.read().nodeTemplateCache[cacheKeyFor(node, first)];
  assert.ok(originalCache);
  assert.equal(nodeCommands.length, 1);

  rememberTemplateCatalog(store, { ...catalog, templates: [
    { ...asset, tag: 'v2', url: asset.url.replace('/v1/', '/v2/'), sha256: '4'.repeat(64) }, ubuntu,
  ] });
  const next = approvedCloudTemplates(store.read()).find(row => row.alias === 'Debian 13');
  const nextInput = { alias: next.alias, key: next.key };
  assert.notEqual(next.key, first.key);
  const switched = await fetchApi(endpoint + 'bind-cloud', { key: next.key }, admin);
  assert.equal(switched.status, 200, JSON.stringify(switched));
  assert.deepEqual(switched.data.binding, next);
  assert.equal(switched.data.job.payload.cacheKey, cacheKeyFor(node, next));
  assert.equal((await fetchApi(endpoint + 'unbind-cloud', originalInput, admin)).status, 409);
  const quote2 = await fetchApi('/quote', orderInput(product, 'v2'));
  assert.equal(quote2.status, 200);
  assert.notEqual(quote2.data.quoteKey, quote1.data.quoteKey);
  assert.equal((await fetchApi('/orders', orderInput(product, 'stale-quote', { quoteKey: quote1.data.quoteKey }), user)).error.code, 'QUOTE_CHANGED');
  const order2 = (await fetchApi('/orders', orderInput(product, 'v2', { deferPayment: true, quoteKey: quote2.data.quoteKey }), user)).data;
  assert.equal((await fetchApi(endpoint + 'unbind-cloud', nextInput, admin)).status, 200);
  assert.equal((await fetchApi('/quote', orderInput(product, 'after-unbind'))).error.code, 'PVE_TEMPLATE_UNAVAILABLE');
  assert.deepEqual((await fetchApi('/products')).data.find(row => row.id === product.id).images, []);
  assert.ok(drivers.get(node.id).machines.has(originalCache.vmid));
  assert.equal(store.read().nodeTemplateCache[cacheKeyFor(node, first)].vmid, originalCache.vmid);

  for (const [order, pinned] of [[order1, first], [order2, next]]) {
    assert.deepEqual(store.read().orders.find(row => row.id === order.id).templateSelection.asset, pinned);
    const paid = await fetchApi('/orders/' + order.id + '/pay', {}, user);
    assert.equal(paid.data.status, 'provisioning', JSON.stringify(paid));
  }
  await business();
  assert.equal(store.read().orders.find(row => row.id === order1.id).status, 'fulfilled');
  assert.equal(nodeCommands.length, 1);
  assert.equal(store.read().asyncJobs.filter(isImport).find(job => job.status === 'pending').payload.tag, next.tag);
  await runDownloads();
  await business();
  assert.equal(nodeCommands.length, 2);
  assert.equal(store.read().orders.find(row => row.id === order2.id).status, 'fulfilled');
  assert.equal(store.read().computeNodes[0].pve.cloudTemplateBindings[imageKey(first.alias)], undefined);
  assert.equal(store.read().instances.every(instance => instance.initialUser === 'root'), true);
});

test('checkout lists a non-cached template, waits for payment, and shares target-node downloads before cloning', async t => {
  const env = await setup(t);
  const { store, products, drivers, nodeCommands, observedDownloads, user, fetchApi, orderInput, business, runDownloads } = env;
  const entry = (await fetchApi('/products')).data.find(row => row.id === products[0].id);
  assert.ok(entry.images.includes('Debian 13'));
  assert.deepEqual(entry.checkout.onDemandImages, ['Debian 13']);
  assert.deepEqual(entry.checkout.passwordImages, ['Debian 13']);
  const options = { options: { dataDisk: 100 } };
  const quote = await fetchApi('/quote', orderInput(products[0], 'quote', options));
  assert.equal(quote.status, 200, JSON.stringify(quote));
  assert.equal((await fetchApi('/quote', orderInput(products[0], 'no-fallback', { image: 'Alpine' }))).error.code, 'PVE_TEMPLATE_UNAVAILABLE');
  const unpaid = await fetchApi('/orders', orderInput(products[0], 'unpaid', { ...options, deferPayment: true, initialPassword: 'test-password-123!' }), user);
  assert.equal(unpaid.data?.status, 'unpaid', JSON.stringify(unpaid));
  assert.equal(unpaid.data.templateSelection, undefined);
  assert.equal(store.read().asyncJobs.length, 0, 'the fixture binds its initial template without invoking the API');
  assert.equal(nodeCommands.length, 0);
  const paid = await fetchApi(`/orders/${unpaid.data.id}/pay`, {}, user);
  assert.equal(paid.data.status, 'provisioning');
  const second = await fetchApi('/orders', orderInput(products[0], 'second'), user);
  const third = await fetchApi('/orders', orderInput(products[1], 'third'), user);
  assert.equal(second.data.status, 'provisioning');
  assert.equal(third.data.status, 'provisioning');
  // The chosen asset remains pinned across catalog changes.
  rememberTemplateCatalog(store, { ...catalog, templates: [{ ...asset, tag: 'v2', url: url.replace('/v1/', '/v2/') }] });
  await business();
  assert.ok(store.read().asyncJobs.find(isImport), JSON.stringify(store.read()));
  const jobs = store.read().asyncJobs;
  assert.equal(jobs.filter(isImport).length, 2);
  assert.ok(jobs.filter(isImport).every(row => row.payload.url === url && row.payload.tag === 'v1'));
  assert.equal(store.read().ipAddresses.filter(row => row.status !== 'available').length, 0);
  assert.equal(store.read().orders.some(row => row.provisionResources?.length), false);
  const progress = await fetchApi(`/orders/${paid.data.id}`, undefined, user);
  assert.deepEqual(progress.data.templateProgress, { phase: 'queued', bytes: 0, total: 1200, percent: null });
  assert.ok(!JSON.stringify(progress).includes('github.com'));
  // Simulate process interruption after the shared dependencies have been persisted.
  store.write(db => {
    db.asyncJobs.find(isImport).status = 'running';
    db.asyncJobs.find(isProvision).status = 'running';
  });
  assert.equal(recoverJobs(store), 2);
  await runDownloads();
  assert.equal(nodeCommands.length, 2);
  assert.ok(nodeCommands.some(cmd => cmd.includes('storage-a')));
  assert.ok(nodeCommands.some(cmd => cmd.includes('storage-b')));
  assert.ok(nodeCommands.every(cmd => cmd.includes(digest) && cmd.includes('flock') && cmd.includes('qmrestore')));
  assert.ok(observedDownloads.every(row => row?.phase === 'downloading' && row.percent === 50));
  await business();
  assert.equal(store.read().orders.filter(row => row.status === 'fulfilled').length, 3,
    JSON.stringify(store.read().asyncJobs.filter(isProvision)));
  for (const [nodeId, driver] of drivers) {
    const imported = [...driver.machines.values()].find(vm => vm.template);
    const clones = [...driver.machines.values()].filter(vm => !vm.template);
    assert.equal(clones.length, nodeId === 'a' ? 2 : 1);
    assert.ok(clones.every(vm => vm.options.templateVmid === imported.vmid && imported.vmid !== '9001'));
  }
  const firstVm = [...drivers.get('a').machines.values()].find(vm => vm.options?.password === 'test-password-123!');
  assert.equal(firstVm.options.dataDiskGB, 100);

  rememberTemplateCatalog(store, catalog);
  const again = await fetchApi('/orders', orderInput(products[0], 'cache'), user);
  assert.equal(again.data.status, 'provisioning');
  await business();
  assert.equal(store.read().orders.find(order => order.id === again.data.id).status, 'fulfilled');
  assert.equal(store.read().asyncJobs.filter(isImport).length, 2);
  await business();
  assert.equal(store.read().instances.length, 4);
});

test('turning off payment-triggered provisioning still lets administrators start on-demand deployment', async t => {
  const { store, products, user, admin, fetchApi, orderInput, business, runDownloads } = await setup(t);
  store.write(db => { db.computeNodes[0].autoProvision = null; });
  const previous = process.env.AUTO_PROVISION_ON_PAYMENT;
  t.after(() => {
    if (previous === undefined) delete process.env.AUTO_PROVISION_ON_PAYMENT;
    else process.env.AUTO_PROVISION_ON_PAYMENT = previous;
  });
  process.env.AUTO_PROVISION_ON_PAYMENT = '0';
  const sale = await fetchApi('/orders', orderInput(products[0], 'manual'), user);
  assert.equal(sale.data.status, 'pending');
  assert.equal(store.read().asyncJobs.length, 0);
  const started = await fetchApi(`/admin/orders/${sale.data.id}/pve-provision`, {}, admin);
  assert.equal(started.status, 200, JSON.stringify(started));
  await business(); await runDownloads(); await business();
  assert.equal(store.read().orders.find(order => order.id === sale.data.id).status, 'fulfilled');
  process.env.AUTO_PROVISION_ON_PAYMENT = '1';
  const automatic = await fetchApi('/orders', orderInput(products[0], 'global-auto'), user);
  assert.equal(automatic.status, 200, JSON.stringify(automatic));
  assert.equal(automatic.data.status, 'provisioning');
  assert.ok(store.read().asyncJobs.some(job => isProvision(job) && job.targetId === String(automatic.data.id)));
});

test('admin checkout uses the purchase catalog, provisions for the owner and releases stock on cancellation', async t => {
  const { store, products, drivers, user, admin, fetchApi, orderInput, business, runDownloads, failDownload } = await setup(t);
  const { ownerId, adminId, groupId, adminGroupId } = store.write(db => {
    const owner = db.users.find(row => row.email === 'user@example.test');
    const actor = db.users.find(row => row.email === 'admin@example.test');
    const group = addRow(db, 'groups', { userId: owner.id, name: 'Customer group', rules: [] });
    const adminGroup = addRow(db, 'groups', { userId: actor.id, name: 'Admin group', rules: [] });
    db.computeNodes.forEach(node => { node.autoProvision = false; });
    db.computeNodes.find(node => node.id === 'b').pve.imageSources = { Alpine: 'template:9002' };
    return { ownerId: owner.id, adminId: actor.id, groupId: group.id, adminGroupId: adminGroup.id };
  });
  drivers.get('b').machines.set('9002', { vmid: '9002', template: true, ostype: 'l26' });
  const optionsPath = '/admin/pve/checkout-options';
  assert.equal((await fetchApi(optionsPath, undefined, user)).status, 403);
  const options = await fetchApi(optionsPath, undefined, admin);
  assert.ok(options.data.users.some(row => row.id === ownerId));
  assert.ok(options.data.users.some(row => row.id === adminId));
  const checkout = product => options.data.products.find(row => row.id === product.id).checkout;
  assert.deepEqual(checkout(products[0]).onDemandImages, ['Debian 13']);
  assert.ok(checkout(products[1]).passwordImages.includes('Alpine'));
  assert.deepEqual((await fetchApi(optionsPath + '?userId=' + ownerId, undefined, admin)).data.groups, [
    { id: groupId, name: 'Customer group', ruleCount: 0 },
  ]);
  const submit = (body, session = admin) => fetchApi('/admin/pve/checkout', body, session);
  const quoted = async (product, request, extra) => {
    const input = orderInput(product, request, extra);
    const quote = await fetchApi('/quote', input);
    assert.equal(quote.status, 200, JSON.stringify(quote));
    return { ...input, quoteKey: quote.data.quoteKey, userId: ownerId, expiryMode: 'fixed' };
  };
  const cloud = { ...await quoted(products[0], 'admin-cloud', { options: { securityGroup: true, securityGroupId: groupId, dataDisk: 100 } }),
    initialPassword: 'test-password-123!', expiryMode: 'permanent' };
  assert.equal((await submit(cloud, user)).status, 403);
  assert.equal((await submit({ ...cloud, userId: adminId })).error.code, 'SECURITY_GROUP_NOT_FOUND');
  assert.equal((await submit({ ...cloud, quoteKey: undefined })).error.code, 'QUOTE_CHANGED');
  const wrongGroup = await quoted(products[0], 'admin-wrong-group', { options: { securityGroup: true, securityGroupId: adminGroupId } });
  assert.equal((await submit(wrongGroup)).error.code, 'SECURITY_GROUP_NOT_FOUND');
  const created = await submit(cloud);
  assert.equal(created.status, 200, JSON.stringify(created));
  const id = created.data.id;
  const detailPath = '/admin/orders/' + id;
  assert.equal(created.data.total, 0);
  assert.equal(created.data.status, 'provisioning');
  assert.equal((await submit(cloud)).data.id, id);
  assert.equal((await fetchApi(detailPath + '/decision', { action: 'cancel' }, admin)).status, 409);
  assert.equal((await fetchApi(detailPath + '/decision', { action: 'fulfill' }, admin)).status, 409);
  assert.equal(store.read().products.find(row => row.id === products[0].id).stock, 9);
  assert.equal(store.read().users.find(row => row.id === ownerId).balance, 20000);
  assert.equal(store.read().transactions.length, 0);
  await business();
  const progress = await fetchApi(detailPath, undefined, admin);
  assert.equal(progress.data.deliveryActive, true);
  assert.equal(progress.data.templateProgress.phase, 'queued');
  assert.equal(progress.data.ownerName, 'User');
  await runDownloads();
  await business();
  const done = await fetchApi(detailPath, undefined, admin);
  assert.equal(done.data.status, 'fulfilled');
  assert.equal(done.data.visibleInstanceIds.length, 1);
  const instance = store.read().instances.find(row => row.id === done.data.visibleInstanceIds[0]);
  assert.equal(instance.userId, ownerId);
  assert.equal(instance.expiresAt, '');
  assert.equal(instance.options.dataDisk, 100);
  assert.equal(instance.securityGroupId, groupId);
  assert.equal(store.read().orderCredentials[id], undefined);

  const local = await submit(await quoted(products[1], 'admin-local', { image: 'Alpine', months: 2 }));
  assert.equal(local.status, 200, JSON.stringify(local));
  await business();
  const localInstance = store.read().instances.find(row => row.orderId === local.data.id);
  assert.equal(Date.parse(localInstance.expiresAt) - Date.parse(localInstance.serviceStartedAt), 60 * 86400000);
  assert.equal(drivers.get('b').machines.get(localInstance.pve.vmid).options.templateVmid, '9002');

  const failure = await submit({ ...await quoted(products[1], 'admin-fail'), initialPassword: 'test-password-456!' });
  assert.equal(failure.status, 200, JSON.stringify(failure));
  failDownload(true);
  await business(); await runDownloads(); await business();
  const failedPath = '/admin/orders/' + failure.data.id;
  const failed = (await fetchApi(failedPath, undefined, admin)).data;
  assert.match(failed.provisionError, /断开 GitHub 连接/);
  assert.equal(failed.canRetryProvision, true);
  assert.equal(failed.canCancelProvision, true);
  const failedJob = store.read().asyncJobs.find(row => row.type === 'provision_instance' && Number(row.targetId) === failure.data.id && row.status === 'failed');
  store.write(db => { db.users.find(row => row.id === ownerId).disabled = true; });
  const genericRetry = await fetchApi(`/admin/jobs/${failedJob.id}/retry`, {}, admin);
  assert.equal(genericRetry.error.code, 'USER_NOT_FOUND');
  store.write(db => { db.users.find(row => row.id === ownerId).disabled = false; });
  assert.equal((await fetchApi(failedPath + '/pve-provision', { nodeId: 'a' }, admin)).status, 409);
  const requeued = await fetchApi(failedPath + '/pve-provision', {}, admin);
  assert.equal(requeued.data.order.status, 'provisioning');
  assert.equal(requeued.data.jobs[0].payload.nodeId, 'b');
  await business(); await runDownloads(); await business();
  store.write(db => { db.users.find(row => row.id === ownerId).disabled = true; });
  const disabledOwnerOrder = (await fetchApi(failedPath, undefined, admin)).data;
  assert.equal(disabledOwnerOrder.canRetryProvision, false);
  assert.equal(disabledOwnerOrder.canCancelProvision, true);
  assert.equal((await fetchApi(failedPath + '/decision', { action: 'cancel' }, admin)).data.status, 'cancelled');
  assert.equal((await fetchApi(failedPath + '/decision', { action: 'cancel' }, admin)).data.status, 'cancelled');
  assert.equal(store.read().products.find(row => row.id === products[1].id).stock, 9);
  assert.equal(store.read().orderCredentials[failure.data.id], undefined);
});

test('a failed shared import keeps its cause, survives cleanup while referenced, and can be requeued', async t => {
  const { store, products, drivers, user, admin, fetchApi, orderInput, business, runDownloads, failDownload } = await setup(t);
  const created = await fetchApi('/orders', orderInput(products[0], 'retry'), user);
  assert.equal(created.status, 200, JSON.stringify(created));
  const id = created.data.id;
  const businessResult = await business();
  assert.equal(businessResult[0]?.status, 'pending', JSON.stringify({ businessResult, state: store.read().asyncJobs }));
  const importId = store.read().asyncJobs.find(isImport).id;
  const refused = await fetchApi(`/admin/jobs/${importId}/cancel`, {}, admin);
  assert.equal(refused.error.code, 'TEMPLATE_JOB_IN_USE');
  failDownload(true);
  await runDownloads();
  assert.equal(store.read().asyncJobs.find(isImport).status, 'failed');
  assert.equal(previewLogCleanup(store.read(), { nodeId: '', before: Date.now() + 1000, includeFailed: true }, 'node-downloads').count, 0);
  await business();
  const failed = await fetchApi(`/orders/${id}`, undefined, user);
  assert.match(failed.data.provisionError, /系统模板准备失败/);
  assert.equal(failed.data.provisionStatus, 'failed');
  assert.equal(store.read().orders.find(order => order.id === id).provisionResources?.length || 0, 0);
  const job = store.read().asyncJobs.find(isProvision);
  const retry = await fetchApi(`/admin/jobs/${job.id}/retry`, {}, admin);
  assert.equal(retry.status, 200, JSON.stringify(retry));
  failDownload(false);
  await business(); await runDownloads(); await business();
  assert.equal(store.read().orders.find(order => order.id === id).status, 'fulfilled');

  const savedNode = store.read().computeNodes[0];
  const remote = resolveDeliveryTemplate(store.read(), { product: products[0], image: 'Debian 13', node: savedNode }).remoteTemplate;
  const cache = store.read().nodeTemplateCache[cacheKeyFor(savedNode, remote)];
  // A reused VMID is not accepted as the cached source.
  drivers.get('a').machines.set(cache.vmid, { vmid: cache.vmid, name: 'not-the-imported-template', template: true });
  const next = await fetchApi('/orders', orderInput(products[0], 'stale-cache'), user);
  await business(); await runDownloads(); await business();
  assert.equal(store.read().orders.find(order => order.id === next.data.id).status, 'fulfilled');
  assert.notEqual(store.read().nodeTemplateCache[cacheKeyFor(savedNode, remote)].vmid, cache.vmid);
});

test('Windows checkout downloads only the selected Release variant and shares each node-scoped import', async t => {
  const { store, products, drivers, handlers, admin, user, fetchApi, orderInput, business, runDownloads,
    multipartCalls, observedDownloads, agentPasswordCalls, failAgentPassword } = await setup(t);
  const [core, desktop] = WINDOWS_RELEASE_TEMPLATES.map(item => normalizeMultipartAsset(item));
  store.write(db => products.forEach(({ id, nodeId }) => {
    const product = db.products.find(row => row.id === id);
    product.images = [core.alias, desktop.alias];
    product.disk = 50;
    const node = db.computeNodes.find(row => row.id === nodeId);
    node.pve.cloudUser = 'root';
    node.maxNatRulesPerInstance = 10;
    node.ikuai = { ...node.ikuai, mode: 'mock', publicHost: nodeId === 'a' ? '203.0.113.10' : '203.0.113.11' };
  }));
  for (const product of products) for (const selected of [core, desktop]) {
    const bound = await fetchApi(`/admin/compute-nodes/${product.nodeId}/templates/bind-cloud`, { key: selected.key }, admin);
    assert.equal(bound.status, 200, JSON.stringify(bound));
    assert.equal(bound.data.job, undefined);
  }
  assert.equal(store.read().asyncJobs.length, 0);
  const listed = (await fetchApi('/products')).data.find(row => row.id === products[0].id);
  assert.deepEqual(listed.checkout.onDemandImages, [core.alias, desktop.alias]);
  store.write(db => { db.products.find(row => row.id === products[0].id).disk = 31; });
  const tooSmall = await fetchApi('/quote', orderInput(products[0], 'undersized-windows', { image: core.alias }));
  assert.equal(tooSmall.error.code, 'WINDOWS_SYSTEM_DISK_TOO_SMALL');
  store.write(db => { db.products.find(row => row.id === products[0].id).disk = 32; });
  assert.equal((await fetchApi('/quote', orderInput(products[0], 'minimum-windows', { image: core.alias }))).status, 200);
  store.write(db => { db.products.find(row => row.id === products[0].id).disk = 50; });
  const weak = await fetchApi('/orders', orderInput(products[0], 'weak-win-password', {
    image: core.alias, initialPassword: 'onlylowercasepass',
  }), user);
  assert.equal(weak.error.code, 'INVALID_WINDOWS_PASSWORD');
  const orders = [];
  for (const [index, selected] of [desktop, core, desktop].entries()) {
    const placed = await fetchApi('/orders', orderInput(products[index % 2], 'windows-' + index, {
      image: selected.alias, ...(index === 0 && { deferPayment: true }), ...(index === 1 && { initialPassword: 'Separate#22Password' }),
    }), user);
    assert.equal(placed.status, 200, JSON.stringify(placed));
    const order = store.read().orders.find(row => row.id === placed.data.id);
    assert.deepEqual(order.templateSelection.asset, selected);
    assert.equal(order.templateSelection.nodeId, products[index % 2].nodeId);
    assert.equal(placed.data.templateSelection, undefined);
    orders.push(order.id);
    if (index === 0) {
      assert.equal(store.read().asyncJobs.filter(isImport).length, 0);
      store.write(db => { db.templateCatalog = { templates: [{ ...core, tag: 'replaced' }] }; });
      const paid = await fetchApi('/orders/' + order.id + '/pay', {}, user);
      assert.equal(paid.data.status, 'provisioning');
      await business();
      const downloads = store.read().asyncJobs.filter(isImport);
      assert.deepEqual(downloads.map(job => [job.targetId, job.payload.key]), [['a', desktop.key]]);
    }
  }
  await business();
  const dependencies = store.read().asyncJobs.filter(isImport).sort((a, b) => a.targetId.localeCompare(b.targetId));
  assert.deepEqual(dependencies.map(job => [job.targetId, job.payload.key]), [['a', desktop.key], ['b', core.key]]);
  const [desktopJob, coreJob] = dependencies;
  const dependencyFor = orderId => store.read().asyncJobs.find(job => isProvision(job) && job.targetId === String(orderId)).payload.templateJobId;
  assert.deepEqual(orders.map(dependencyFor), [desktopJob.id, coreJob.id, desktopJob.id]);
  await runDownloads();
  assert.deepEqual(multipartCalls.filter(row => row.op === 'import').map(row => [row.nodeName, row.manifestSha256]).sort(),
    [['a', desktop.manifestSha256], ['b', core.manifestSha256]]);
  for (const [index, selected] of [desktop, core].entries()) {
    const nodeId = products[index].nodeId;
    const request = multipartCalls.find(row => row.nodeName === nodeId && row.op === 'import' && row.manifestSha256 === selected.manifestSha256);
    for (const key of ['tag', 'manifestUrl', 'manifestSha256', 'sizeBytes', 'sha256']) assert.equal(request[key], selected[key]);
    const cache = store.read().nodeTemplateCache[request.cacheKey];
    assert.equal(cache.verifiedSha256, selected.sha256);
    assert.equal(cache.asset.manifestSha256, selected.manifestSha256);
    assert.equal(store.read().computeNodes[index].pve.imageSources[selected.alias], undefined);
    assert.ok(store.read().computeNodes[index].pve.cloudTemplateBindings[imageKey(selected.alias)]);
    assert.equal(store.read().nodeTemplateCache[cacheKeyFor(store.read().computeNodes[1 - index], selected)], undefined);
  }
  assert.ok(observedDownloads.every(row => row.bytes === 123456789 && row.part === 1));
  failAgentPassword(true);
  await business();
  assert.equal(store.read().instances.length, 0, 'credentials must not be delivered before the guest accepts them');
  assert.ok(store.read().orders.every(order => order.provisionStatus === 'waiting_guest'));
  const firstAttempt = structuredClone(agentPasswordCalls);
  assert.equal(firstAttempt.length, 3);
  const vmCount = [...drivers.values()].reduce((count, driver) => count + driver.machines.size, 0);
  failAgentPassword(false);
  await business();
  assert.deepEqual(agentPasswordCalls.slice(3), firstAttempt, 'a retry must use the same VM and original password');
  assert.equal([...drivers.values()].reduce((count, driver) => count + driver.machines.size, 0), vmCount);
  assert.equal(store.read().orders.filter(order => order.status === 'fulfilled').length, 3);
  assert.ok(store.read().instances.every(row => row.initialUser === 'Administrator' && row.guestOsFamily === 'windows'));
  const natJobs = await runJobs(store, handlers, { matches: job => job.type === NAT_SYNC_JOB });
  assert.equal(natJobs.length, 3);
  assert.ok(natJobs.every(job => job.status === 'completed'), JSON.stringify(natJobs));
  const state = store.read();
  for (const row of state.instances) {
    const response = await fetchApi('/instances/' + row.id + '/credentials', undefined, user);
    assert.equal(response.data.username, 'Administrator');
    assert.equal(row.sshEndpoint, undefined);
    const { data: { rules } } = await fetchApi('/instances/' + row.id + '/nat-rules', undefined, user);
    assert.equal(rules.length, 1);
    const [rule] = rules;
    assert.equal(rule.status, 'active');
    assert.equal(rule.privateIp, row.ip);
    assert.equal(rule.privatePort, 3389);
    assert.equal(rule.protocol, 'tcp');
    assert.equal(rule.automaticSsh, false);
    const router = createIkuaiClient(state.computeNodes.find(node => node.id === row.node));
    const remote = (await router.getDnatRules()).find(entry => String(entry.id) === String(rule.ikuaiRuleId));
    assert.equal(Number(remote.lanPort), 3389);
  }
  const cloned = [...drivers.values()].flatMap(driver => [...driver.machines.values()].filter(vm => !vm.template));
  assert.ok(cloned.every(vm => vm.options.cloudUser === 'Administrator' && vm.options.diskGB === 50));
  assert.ok(cloned.some(vm => vm.options.password === 'Separate#22Password'));
  assert.equal(new Set(cloned.map(vm => vm.options.password)).size, 3);
});

test('manual multipart API verifies trusted metadata and handles duplicates, cancellation and safe retry', async t => {
  const { store, admin, fetchApi, runDownloads, multipartCalls, failDownload } = await setup(t);
  const [core, desktop] = WINDOWS_RELEASE_TEMPLATES;
  const path = '/admin/compute-nodes/a/templates/import-github';
  const request = { url: core.url, assetId: core.id, tag: 'fabricated', sha256: '0'.repeat(64), manifestSha256: '1'.repeat(64), sizeBytes: 1 };
  const mixed = await fetchApi(path, { ...request, url: desktop.url }, admin);
  assert.equal(mixed.status, 400);
  const first = await fetchApi(path, request, admin);
  assert.equal(first.status, 200, JSON.stringify(first));
  assert.equal(first.data.job.payload.tag, core.tag);
  assert.equal(first.data.job.payload.sha256, core.sha256);
  assert.equal(first.data.job.payload.manifestSha256, core.manifestSha256);
  const id = first.data.job.id;
  assert.equal((await fetchApi(path, request, admin)).data.job.id, id);
  assert.equal((await fetchApi(path, { ...request, vmid: '9450' }, admin)).status, 409);
  assert.equal((await fetchApi('/admin/jobs/' + id + '/cancel', {}, admin)).data.status, 'cancelled');
  const retry = await fetchApi('/admin/jobs/' + id + '/retry', {}, admin);
  assert.notEqual(retry.data.id, id);
  failDownload(true);
  await runDownloads();
  const failed = store.read().asyncJobs.find(row => row.id === retry.data.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /校验模板.*SHA-256/);
  assert.deepEqual(multipartCalls.map(row => row.op), ['import']);
  assert.equal(store.read().nodeTemplateCache?.[failed.payload.cacheKey], undefined);
  assert.equal(store.read().computeNodes[0].pve.imageSources[core.alias], undefined);
  assert.equal(previewLogCleanup(store.read(), { nodeId: 'a', before: Date.now() + 1000, includeFailed: true }, 'node-downloads').count, 0);
  const endpoint = store.read().computeNodes[0].pve.endpoint;
  store.write(db => { db.computeNodes[0].pve.endpoint = 'https://192.0.2.200:8006'; });
  assert.equal((await fetchApi('/admin/jobs/' + failed.id + '/template-cleanup', {}, admin)).status, 409);
  const requeued = await fetchApi('/admin/jobs/' + failed.id + '/retry', {}, admin);
  assert.equal(requeued.status, 200);
  await runDownloads();
  assert.equal(multipartCalls.length, 1, 'changed node must not be contacted');
  store.write(db => { db.computeNodes[0].pve.endpoint = endpoint; });
  failDownload(false);
  assert.equal((await fetchApi('/admin/jobs/' + failed.id + '/retry', {}, admin)).status, 200);
  await runDownloads();
  assert.equal(store.read().asyncJobs.find(row => row.id === failed.id).status, 'completed');
  assert.equal(multipartCalls.at(-1).op, 'cleanup');
  assert.ok(store.read().nodeTemplateCache[failed.payload.cacheKey]);
  assert.ok(store.read().asyncJobs.find(row => row.id === id).templateFilesCleanedAt);
});
