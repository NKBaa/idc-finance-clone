import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { PveDriver } from '../src/compute/pve-driver.mjs';
import { runJobs } from '../src/jobs.mjs';
import { normalizeComputeNode } from '../src/node-management.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { approvedCloudTemplates, cacheKeyFor, importedTemplateName, templateJobInUse } from '../src/template-delivery.mjs';
import { SecretVault } from '../src/vault.mjs';
import { createTestStore } from './test-store.mjs';

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port;
}

test('administrators can queue a custom VM or clone a real PVE template and resume polling the PVE task', async t => {
  const writes = [];
  const vmConfigs = new Map();
  const vms = [{ vmid: 900, name: 'debian-template', template: 1 }, { vmid: 901, name: 'regular-vm' }];
  let settled = false;
  const remote = await listen(t, createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname.replace('/api2/json', '');
    let data;
    if (req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));
      writes.push({ path, body });
      vmConfigs.set(body.vmid || body.newid, { ...body, scsi0: `${body.scsi0},size=32G` });
      data = 'UPID:test:' + (body.vmid || body.newid);
    } else if (path === '/cluster/nextid') data = 100;
    else if (path.endsWith('/qemu')) data = vms;
    else if (path.endsWith('/network')) data = [{ iface: 'vmbr1', type: 'bridge' }, { iface: 'enp1s0', type: 'eth' }];
    else if (path.endsWith('/storage')) data = [
      { storage: 'local-lvm', active: 1, content: 'images,rootdir' },
      { storage: 'local', active: 1, content: 'iso,backup' },
      { storage: 'offline', active: 0, content: 'images' },
    ];
    else if (path.endsWith('/content')) data = [{ content: 'iso', volid: 'local:iso/debian.iso' }];
    else if (path.endsWith('/config')) data = vmConfigs.get(path.split('/').at(-2));
    else if (path.endsWith('/status/current')) data = { status: 'stopped' };
    else if (path.includes('/tasks/')) data = settled ? { status: 'stopped', exitstatus: 'OK' } : { status: 'running' };
    else { res.writeHead(404).end(); return; }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data }));
  }));

  const store = await createTestStore();
  store.write(db => {
    addUser(db, { name: 'Admin', email: 'admin@example.test', role: 'admin', password: 'admin-password-123' });
    addUser(db, { name: 'Customer', email: 'customer@example.test', password: 'customer-password-123' });
    addRow(db, 'products', { name: 'Basic cloud', kind: 'cloud', stock: 7, cpu: 2, memory: 4, disk: 40, bandwidth: 100, traffic: 0, monthlyPrice: 20, images: ['Debian 12'] });
    addRow(db, 'instances', { status: 'deleted', pve: { nodeId: 'direct', vmid: '103' } });
    addUser(db, { name: 'Super admin', email: 'super@example.test', role: 'super_admin', password: 'super-password-123' });
  });
  const directPve = new PveDriver({ endpoint: remote, nodeName: 'pve', apiToken: 'root@pam!test=token', bridge: 'vmbr1' });
  const app = createApp({ store, directPve, epay: { options: { enabled: false } }, email: { enabled: false, configured: false } });
  const base = await listen(t, createServer(app));
  async function call(path, body, auth = {}) {
    const response = await fetch(base + '/api/v1' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...auth },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, cookie: response.headers.get('set-cookie'), ...await response.json() };
  }
  const login = async username => {
    const response = await call('/login', { email: username + '@example.test', password: username + '-password-123' });
    assert.equal(response.status, 200);
    return { cookie: response.cookie.split(';')[0], 'x-csrf-token': response.data.csrf };
  };
  const [admin, customer] = await Promise.all([login('admin'), login('customer')]);
  const inventory = await call('/admin/pve/inventory', null, admin);
  assert.equal(inventory.data.nodes[0].canCreate, true);
  const options = '/admin/pve/create-options?nodeId=direct';
  assert.equal((await call(options, null, customer)).status, 403);
  const creationOptions = (await call(options, null, admin)).data;
  const { users: assignableUsers, products: assignableProducts, ...pveOptions } = creationOptions;
  assert.deepEqual(pveOptions, {
    storages: ['local-lvm'], bridges: ['vmbr1'], isos: ['local:iso/debian.iso'],
    templates: [{ vmid: '900', name: 'debian-template' }], isoListIncomplete: false,
    defaultBridge: 'vmbr1', defaultStorage: 'local-lvm', vmid: '100',
  });
  assert.equal(assignableUsers.some(row => row.email === 'customer@example.test'), true);
  assert.equal(assignableUsers.some(row => row.email === 'super@example.test'), false);
  assert.equal(assignableProducts[0].name, 'Basic cloud');
  const custom = { nodeId: 'direct', mode: 'custom', vmid: '100', name: 'vm-custom', cores: 4, memoryMB: 4096,
    diskGB: 32, storage: 'local-lvm', bridge: 'vmbr1', iso: 'local:iso/debian.iso' };
  const path = '/admin/pve/vms';
  assert.equal((await call(path, custom, customer)).status, 403);
  assert.equal((await call(path, { ...custom, memoryMB: 0 }, admin)).status, 400);
  const created = await call(path, custom, admin);
  assert.equal(created.status, 200, JSON.stringify(created));
  const duplicate = await call(path, custom, admin);
  assert.equal(duplicate.error?.code, 'VM_CREATE_VMID_TAKEN');
  const cloned = await call(path, { nodeId: 'direct', mode: 'template', vmid: '101', name: 'vm-clone', templateVmid: '900' }, admin);
  const assigned = await call(path, { ...custom, vmid: '103', name: 'vm-assigned', userId: 1002, productId: 1003, expiresAt: '2027-01-15' }, admin);
  assert.equal((await call(path, { ...custom, vmid: '104', userId: 1005, productId: 1003, expiresAt: '' }, admin)).error?.code, 'USER_NOT_FOUND');
  const invalidTemplate = await call(path, { nodeId: 'direct', mode: 'template', vmid: '102', name: 'bad-source', templateVmid: '901' }, admin);
  assert.equal(writes.length, 0);
  await runJobs(store, app.jobHandlers);
  const { id: customJob } = created.data.job;
  const { id: cloneJob } = cloned.data.job;
  const getJob = id => store.read().asyncJobs.find(row => row.id === id);
  assert.equal(getJob(customJob).remoteUpid, 'UPID:test:100');
  assert.equal(getJob(cloneJob).status, 'pending');
  assert.equal(getJob(invalidTemplate.data.job.id).status, 'failed');
  assert.equal((await call('/admin/jobs/' + cloneJob + '/cancel', {}, admin)).status, 409);
  assert.equal(writes.length, 3);
  const createRequest = writes.find(row => row.path === '/nodes/pve/qemu');
  assert.equal(createRequest.body.scsi0, 'local-lvm:32');
  assert.equal(createRequest.body.net0, 'virtio,bridge=vmbr1,firewall=1');
  assert.equal(createRequest.body.ide2, 'local:iso/debian.iso,media=cdrom');
  assert.equal(createRequest.body.boot, 'order=ide2;scsi0');
  const cloneRequest = writes.find(row => row.path === '/nodes/pve/qemu/900/clone');
  assert.equal(cloneRequest.body.full, '1');
  assert.equal(cloneRequest.body.newid, '101');
  settled = true;
  store.write(db => {
    for (const job of db.asyncJobs.filter(row => row.status === 'pending')) job.nextRunAt = new Date(0).toISOString();
  });
  await runJobs(store, app.jobHandlers);
  assert.equal(writes.length, 3, 'polling must only read the previous UPID');
  assert.deepEqual(getJob(cloneJob).result, { nodeId: 'direct', vmid: '101', name: 'vm-clone' });
  assert.equal(getJob(customJob).status, 'completed');
  assert.equal(store.read().orders.length, 0);
  const instance = store.read().instances.find(row => row.pve?.vmid === '103');
  assert.equal(instance.userId, 1002);
  assert.equal(instance.orderId, null);
  assert.equal(instance.expiresAt, '2027-01-15T15:59:59.999Z');
  assert.deepEqual(instance.spec, { cpu: 4, memory: 4, disk: 32, bandwidth: 100 });
  assert.equal(instance.status, 'stopped');
  assert.ok(vmConfigs.get('103').description.includes(`idc-instance:${instance.pve.identity}`));
  assert.equal(getJob(assigned.data.job.id).result.instanceId, instance.id);
  assert.equal(store.read().products[0].stock, 7, 'direct creation must not consume product stock');
  assert.equal(store.read().instances.length, 2);
  const retried = await app.jobHandlers.admin_vm_create(getJob(assigned.data.job.id));
  assert.equal(retried.instanceId, instance.id);
  assert.equal(store.read().instances.length, 2);
});

test('a cloud template is prepared on the selected node before the VMID is allocated and cloned', async t => {
  const vms = [];
  const clones = [];
  const remote = await listen(t, createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    let data;
    if (path.endsWith('/clone') && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      clones.push({ path, vmid: new URLSearchParams(Buffer.concat(chunks).toString()).get('newid') });
      data = 'UPID:pve:cloud';
    } else if (path.endsWith('/nextid')) data = vms.length ? 101 : 100;
    else if (path.endsWith('/qemu')) data = vms;
    else if (path.endsWith('/100/config')) data = { ostype: asset.ostype, citype: 'configdrive2' };
    else if (path.includes('/tasks/')) data = { status: 'stopped', exitstatus: 'OK' };
    else if (path.endsWith('/storage') || path.endsWith('/network')) data = [];
    else { res.writeHead(404).end(); return; }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data }));
  }));
  const store = await createTestStore();
  const vault = new SecretVault('admin-create-cloud-template-test');
  const asset = approvedCloudTemplates(store.read())[0];
  const node = store.write(db => {
    addUser(db, { name: 'Admin', email: 'admin@example.test', role: 'admin', password: 'admin-password-123' });
    const node = normalizeComputeNode({
      id: 'pve-test', name: 'PVE', driverType: 'pve', enabled: true,
      pve: { endpoint: remote, nodeName: 'pve' }, pveToken: 'root@pam!test=token',
      ssh: { enabled: true, host: '192.0.2.20', username: 'root', hostKeyFingerprint: 'SHA256:dGVzdA' },
      sshPassword: 'fake-node-password',
    }, null, { vault });
    db.computeNodes.push(node);
    return node;
  });
  const app = createApp({ store, vault, epay: { options: { enabled: false } }, email: { enabled: false, configured: false } });
  const base = await listen(t, createServer(app));
  const auth = { 'content-type': 'application/json' };
  async function call(path, body, expected = 200) {
    const response = await fetch(base + '/api/v1' + path, {
      method: body ? 'POST' : 'GET', headers: auth, body: body && JSON.stringify(body),
    });
    const json = await response.json();
    assert.equal(response.status, expected, JSON.stringify(json));
    if (path === '/login') {
      auth.cookie = response.headers.get('set-cookie').split(';')[0];
      auth['x-csrf-token'] = json.data.csrf;
    }
    return json.data || json.error;
  }
  await call('/login', { email: 'admin@example.test', password: 'admin-password-123' });
  const optionsPath = '/admin/pve/create-options?nodeId=' + node.id;
  const options = await call(optionsPath);
  assert.deepEqual(options.templates, []);
  assert.deepEqual(options.cloudTemplates.find(row => row.key === asset.key), {
    key: asset.key, name: asset.alias, alias: asset.alias, tag: asset.tag, cached: false, available: true,
  });
  const spec = { nodeId: node.id, mode: 'template', name: 'cloud-clone', cloudTemplateKey: asset.key };
  assert.equal((await call('/admin/pve/vms', { ...spec, cloudTemplateKey: '0'.repeat(64) }, 409)).code, 'VM_CREATE_TEMPLATE_UNAVAILABLE');
  const { job } = await call('/admin/pve/vms', spec);
  const readJob = () => store.read().asyncJobs.find(row => row.id === job.id);
  const advance = () => store.write(db => { db.asyncJobs.find(row => row.id === job.id).nextRunAt = new Date(0).toISOString(); });
  const runCreation = () => runJobs(store, app.jobHandlers, { matches: row => row.type === 'admin_vm_create' });
  await runCreation();
  const importId = readJob().payload.templateJobId;
  assert.equal(templateJobInUse(store.read(), importId), true);
  assert.deepEqual(clones, []);
  assert.equal((await call('/admin/jobs')).jobs.find(row => row.id === job.id).templatePreparation.status, 'pending');

  // The first attempt fails before reaching any PVE mutation. Retrying the
  // creation task must start with a fresh preparation dependency.
  store.write(db => Object.assign(db.asyncJobs.find(row => row.id === importId), { status: 'failed', error: 'Test download failed' }));
  advance();
  await runCreation();
  assert.equal(readJob().status, 'failed');
  assert.match(readJob().error, /Test download failed/);
  await call('/admin/jobs/' + job.id + '/retry', {});
  await runCreation();
  const retryImportId = readJob().payload.templateJobId;
  assert.notEqual(retryImportId, importId);

  await runJobs(store, {
    node_template_import(importJob) {
      assert.equal(importJob.id, retryImportId);
      assert.ok(templateJobInUse(store.read(), importJob.id));
      const key = cacheKeyFor(node, asset);
      assert.equal(importJob.payload.cacheKey, key);
      vms.push({ vmid: 100, name: importedTemplateName(key), template: 1 });
      store.write(db => {
        db.nodeTemplateCache = { [key]: { nodeId: node.id, vmid: '100', asset, verifiedSha256: asset.sha256 } };
      });
    },
  }, { matches: row => row.type === 'node_template_import' });

  // A verified cache stays usable if SSH is later disabled; only uncached
  // assets require SSH for their initial download.
  store.write(db => { db.computeNodes.find(row => row.id === node.id).ssh.enabled = false; });
  const cachedOption = (await call(optionsPath)).cloudTemplates.find(row => row.key === asset.key);
  assert.equal(cachedOption.cached, true);
  assert.equal(cachedOption.available, true);
  advance();
  await runCreation();
  assert.deepEqual(clones, [{ path: '/api2/json/nodes/pve/qemu/100/clone', vmid: '101' }]);
  assert.deepEqual(readJob().result, { nodeId: node.id, vmid: '101', name: spec.name });
});
