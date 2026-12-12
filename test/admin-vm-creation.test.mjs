import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { PveDriver } from '../src/compute/pve-driver.mjs';
import { canonicalIpAddress, normalizeIpEntry } from '../src/ipam.mjs';
import { runJobs } from '../src/jobs.mjs';
import { normalizeComputeNode } from '../src/node-management.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { approvedCloudTemplates, cacheKeyFor, importedTemplateName, templateJobInUse } from '../src/template-delivery.mjs';
import { SecretVault } from '../src/vault.mjs';
import { createTestStore } from './test-store.mjs';

test('IPv6 address identity is canonical across equivalent textual forms', () => {
  assert.equal(canonicalIpAddress('2001:0db8:0:0:0:0:0:7'), canonicalIpAddress('2001:db8::7'));
  assert.equal(canonicalIpAddress('::ffff:192.0.2.7'), canonicalIpAddress('::ffff:c000:207'));
});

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
    defaultBridge: 'vmbr1', defaultStorage: 'local-lvm', vmid: '100', canSetTemplatePassword: false,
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
  const createRequest = writes.find(row => row.body.vmid === '100');
  assert.equal(createRequest.body.scsi0, 'local-lvm:32');
  assert.equal(createRequest.body.net0, 'virtio,bridge=vmbr1,firewall=1');
  assert.equal(createRequest.body.ide2, 'local:iso/debian.iso,media=cdrom');
  assert.equal(createRequest.body.boot, 'order=ide2;scsi0');
  assert.equal(writes.find(row => row.body.vmid === '103').body.net0, 'virtio,bridge=vmbr1,firewall=1,rate=12.5');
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
  const writes = [];
  const templateConfig = {
    cores: 2, sockets: 2, memory: 2048, scsi0: 'local-lvm:vm-100-disk-0,size=32G',
    ide2: 'local-lvm:vm-100-cloudinit,media=cdrom',
    net0: 'e1000=02:00:00:00:00:01,bridge=old,tag=7', net3: 'virtio,bridge=old', ipconfig3: 'ip=dhcp',
    cicustom: 'network=local:snippets/old.yml,user=local:snippets/user.yml',
  };
  const configs = new Map();
  let settled = false;
  const remote = await listen(t, createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const vmid = path.split('/').at(-2);
    const requestBody = async () => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));
    };
    let data;
    if (path.endsWith('/clone') && req.method === 'POST') {
      const { newid, storage, name, description } = await requestBody();
      clones.push({ path, vmid: newid, storage });
      configs.set(newid, { ...(vmid === '900' ? configs.get('900') : templateConfig), name, description });
      data = 'UPID:pve:cloud';
    } else if (path.endsWith('/config') && req.method === 'POST') {
      const { delete: removed, ...body } = await requestBody();
      writes.push({ vmid, body, removed });
      const config = configs.get(vmid);
      Object.assign(config, body);
      if (body.scsi1?.startsWith('local-lvm:64')) config.scsi1 += ',size=64G';
      for (const key of (removed || '').split(',')) delete config[key];
      data = null;
    } else if (path.endsWith('/resize') && req.method === 'PUT') {
      const { disk, size } = await requestBody();
      const config = configs.get(vmid);
      config[disk] = config[disk].replace(/size=\w+/, 'size=' + size);
      data = null;
    } else if (path.endsWith('/qemu') && req.method === 'POST') {
      const body = await requestBody();
      configs.set(body.vmid, { ...body, scsi0: body.scsi0 + ',size=48G',
        ...(body.scsi1 && { scsi1: body.scsi1 + ',size=64G' }) });
      vms.push({ vmid: body.vmid, name: body.name });
      data = 'UPID:pve:custom';
    } else if (path.endsWith('/nextid')) data = vms.length ? 101 : 100;
    else if (path.endsWith('/qemu')) data = vms;
    else if (path.endsWith('/100/config')) data = { ...templateConfig, ostype: asset.ostype, citype: 'configdrive2' };
    else if (path.endsWith('/config')) data = configs.get(vmid);
    else if (path.endsWith('/firewall/rules')) data = [];
    else if (path.endsWith('/firewall/options') && req.method === 'PUT') {
      configs.get(path.split('/').at(-3)).firewallSet = true;
      data = null;
    } else if (path.endsWith('/status/start') && req.method === 'POST') {
      const vm = configs.get(path.split('/').at(-3));
      assert.equal(vm.firewallSet, true);
      vm.running = true;
      data = 'UPID:pve:start';
    } else if (path.endsWith('/status/current')) data = { status: configs.get(path.split('/').at(-3))?.running ? 'running' : 'stopped' };
    else if (path.includes('/tasks/')) data = settled ? { status: 'stopped', exitstatus: 'OK' } : { status: 'running' };
    else if (path.endsWith('/storage')) data = [{ storage: 'local-lvm', active: 1, content: 'images' }];
    else if (path.endsWith('/network')) data = ['vmbr1', 'vmbr2'].map(iface => ({ iface, type: 'bridge' }));
    else { res.writeHead(404).end(); return; }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data }));
  }));
  const store = await createTestStore();
  const vault = new SecretVault('admin-create-cloud-template-test');
  const asset = approvedCloudTemplates(store.read())[0];
  const node = store.write(db => {
    addUser(db, { name: 'Admin', email: 'admin@example.test', role: 'admin', password: 'admin-password-123' });
    addUser(db, { name: 'Customer', email: 'customer@example.test', password: 'customer-password-123' });
    addRow(db, 'products', { name: 'Cloud server', kind: 'cloud', networkMode: 'dedicated', bandwidth: 100, stock: 2 });
    addRow(db, 'groups', { userId: 1002, name: 'Customer group', rules: [] });
    const node = normalizeComputeNode({
      id: 'pve-test', name: 'PVE', driverType: 'pve', enabled: true,
      pve: { endpoint: remote, nodeName: 'pve', nameserver: '1.1.1.1' }, pveToken: 'root@pam!test=token',
      ikuai: { publicHost: '198.51.100.10' },
      ssh: { enabled: true, host: '192.0.2.20', username: 'root', hostKeyFingerprint: 'SHA256:dGVzdA' },
      sshPassword: 'fake-node-password',
    }, null, { vault });
    db.computeNodes.push(node);
    db.nodeNetworkBindings.push({ nodeId: node.id, natBridge: 'vmbr1', dedicatedBridge: 'vmbr1', ipv6Bridge: 'vmbr2', ipv6VlanTag: 27 });
    db.ipAddresses.push(
      normalizeIpEntry({ nodeId: node.id, poolType: 'nat', ip: '10.0.0.7', gateway: '10.0.0.1' }),
      normalizeIpEntry({ nodeId: node.id, poolType: 'ipv6', ip: '2001:db8::7', gateway: '2001:db8::1' }),
      normalizeIpEntry({ nodeId: node.id, poolType: 'ipv6', ip: '2001:db8::8', gateway: '2001:db8::1' }),
      normalizeIpEntry({ nodeId: node.id, poolType: 'nat', ip: '10.0.0.8', status: 'disabled' }),
      normalizeIpEntry({ nodeId: node.id, poolType: 'public', ip: '198.51.100.8', bridgeOverride: 'vmbr-missing' }),
      normalizeIpEntry({ nodeId: node.id, poolType: 'ipv6', ip: '2001:db8::9', cooldownUntil: '2099-01-01T00:00:00Z' }),
    );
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
  const [nat, ipv6, ipv6Only] = options.ipAddresses;
  assert.deepEqual(options.ipAddresses.map(row => row.ip), ['10.0.0.7', '2001:db8::7', '2001:db8::8']);
  const assignment = { userId: 1002, productId: 1003, expiresAt: '' };
  const spec = { nodeId: node.id, mode: 'template', name: 'cloud-clone', cloudTemplateKey: asset.key,
    ...assignment, cores: 6, memoryMB: 4096, diskGB: 48, storage: 'local-lvm',
    networkMode: 'nat', ipv4Id: 'auto', ipv6Id: ipv6.id };
  assert.equal((await call('/admin/pve/vms', { ...spec, cloudTemplateKey: '0'.repeat(64) }, 409)).code, 'VM_CREATE_TEMPLATE_UNAVAILABLE');
  assert.equal((await call('/admin/pve/vms', { ...spec, ipv4Id: ipv6.id }, 409)).code, 'VM_CREATE_IP_UNAVAILABLE');
  const { job } = await call('/admin/pve/vms', spec);
  const readJob = () => store.read().asyncJobs.find(row => row.id === job.id);
  const advance = () => store.write(db => { db.asyncJobs.find(row => row.id === job.id).nextRunAt = new Date(0).toISOString(); });
  const runCreation = (id) => runJobs(store, app.jobHandlers, { matches: row => row.type === 'admin_vm_create' && (!id || row.id === id) });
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
  assert.deepEqual(clones, [{ path: '/api2/json/nodes/pve/qemu/100/clone', vmid: '101', storage: 'local-lvm' }]);
  assert.deepEqual((await call(optionsPath)).ipAddresses.map(row => row.ip), [ipv6Only.ip]);
  assert.equal((await call('/admin/pve/vms', { ...spec, vmid: '102' }, 409)).code, 'VM_CREATE_IP_POOL_EMPTY');
  settled = true;
  advance();
  await runCreation();
  assert.equal(readJob().status, 'completed', readJob().error);
  assert.deepEqual(writes, [{
    vmid: '101', removed: 'net3,ipconfig3',
    body: { cores: '6', sockets: '1', memory: '4096', net0: 'e1000=02:00:00:00:00:01,bridge=vmbr1,rate=6.25',
      ipconfig0: 'ip=10.0.0.7/24,gw=10.0.0.1', net1: 'virtio,firewall=1,bridge=vmbr2,tag=27,rate=6.25',
      ipconfig1: 'ip6=2001:db8::7/64,gw6=2001:db8::1', nameserver: '1.1.1.1', cicustom: 'user=local:snippets/user.yml' },
  }]);
  const instance = store.read().instances.find(row => row.id === readJob().result.instanceId);
  assert.deepEqual(instance.spec, { cpu: 6, memory: 4, disk: 48, bandwidth: 100 });
  assert.equal(instance.networkMode, 'nat');
  assert.deepEqual(instance.ipv4Addresses, [nat.ip]);
  assert.deepEqual(instance.ipv6Addresses, [ipv6.ip]);
  assert.ok(instance.dualNic);
  assert.deepEqual(instance.networkProfile, {
    bridge: 'vmbr1', vlanTag: null, type: 'linux-bridge', mode: 'nat', gateway: '10.0.0.1', prefix: 24,
    bridge1: 'vmbr2', vlanTag1: 27, ipv6Mode: 'pool', ipv6Gateway: '2001:db8::1', ipv6Prefix: 64,
  });
  assert.deepEqual(store.read().ipAddresses.filter(row => row.instanceId === instance.id).map(row => row.status), ['allocated', 'allocated']);
  assert.equal(store.read().asyncJobs.filter(row => row.type === 'instance_nat_sync' && row.targetId === String(instance.id)).length, 1);

  const customSpec = { ...assignment, nodeId: node.id, vmid: '102', name: 'custom-ipv6',
    mode: 'custom', cores: 2, memoryMB: 2048, diskGB: 48, storage: 'local-lvm', networkMode: 'dedicated', ipv6Id: 'auto',
    dataDiskGB: 64, dataDiskStorage: 'local-lvm', trafficGB: 80, bandwidthMbps: 60,
    osType: 'win11', machine: 'q35', bios: 'ovmf', cpuType: 'host', netModel: 'e1000e', tpm: true,
    cpuUnits: 200, cpuLimit: 1.5, diskIoLimits: { readMiB: 40, writeIops: 500 },
    securityGroupId: 1004, startAfterCreate: true };
  assert.equal((await call('/admin/pve/vms', { ...customSpec, securityGroupId: 1005 }, 409)).code, 'VM_CREATE_GROUP_UNAVAILABLE');
  await call('/admin/pve/vms', { ...customSpec, cpuLimit: 1.555 }, 400);
  const custom = await call('/admin/pve/vms', customSpec);
  const racing = await call('/admin/pve/vms', { ...customSpec, vmid: '103', name: 'racing-ipv6' });
  const badBridge = await call('/admin/pve/vms', { ...customSpec, vmid: '104', ipv6Id: '', ipv4Id: 'auto' });
  await runCreation(custom.job.id);
  await runCreation();
  const customJob = store.read().asyncJobs.find(row => row.id === custom.job.id);
  assert.equal(customJob.status, 'completed', customJob.error);
  assert.equal(configs.get('102').ipconfig0, 'ip6=2001:db8::8/64,gw6=2001:db8::1');
  assert.equal(configs.get('102').ide2, 'local-lvm:cloudinit');
  assert.equal(configs.get('102').citype, 'configdrive2');
  assert.equal(configs.get('102').bios, 'ovmf');
  assert.equal(configs.get('102').machine, 'q35');
  assert.equal(configs.get('102').cpu, 'host');
  assert.equal(configs.get('102').cpuunits, '200');
  assert.equal(configs.get('102').cpulimit, '1.5');
  assert.match(configs.get('102').scsi0, /,mbps_rd=40,iops_wr=500,/);
  assert.match(configs.get('102').scsi1, /,mbps_rd=40,iops_wr=500,/);
  assert.match(configs.get('102').net0, /^e1000e,.*rate=7\.5$/);
  assert.equal(configs.get('102').tpmstate0, 'local-lvm:1,version=v2.0');
  assert.equal(configs.get('102').net1, undefined);
  const customInstance = store.read().instances.find(row => row.id === customJob.result.instanceId);
  assert.equal(customInstance.ip, ipv6Only.ip);
  assert.equal(customInstance.ipv4, '');
  assert.equal(customInstance.status, 'active');
  assert.equal(customInstance.firewallSyncStatus, 'synced');
  assert.equal(customInstance.trafficLimitBytes, 80 * 1024 ** 3);
  assert.equal(customInstance.spec.bandwidth, 60);
  assert.equal(customInstance.options.dataDisk, 64);
  assert.equal(customInstance.pve.dataDiskSlot, 'scsi1');
  assert.deepEqual(customInstance.diskIoPolicy, { readMiB: 40, writeMiB: 0, readIops: 0, writeIops: 500 });
  assert.deepEqual(customInstance.diskIoOverride, customInstance.diskIoPolicy);
  for (const result of [racing, badBridge]) {
    const failed = store.read().asyncJobs.find(row => row.id === result.job.id);
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /地址池已无可用地址/);
    assert.equal(failed.submissionStarted, undefined);
  }
  const password = 'Template!Pass12';
  configs.set('900', { ...templateConfig, cicustom: '', ostype: 'l26', ciuser: 'debian', cpulimit: 2 });
  vms.push({ vmid: 900, name: 'local-template', template: 1 });
  const local = await call('/admin/pve/vms', { ...assignment, nodeId: node.id, vmid: '105', name: 'local-clone',
    mode: 'template', templateVmid: '900', initialPassword: password, dataDiskGB: 64, bandwidthMbps: 0,
    cpuUnits: 150, cpuLimit: 0, useDefaultDiskIo: true });
  for (const job of [local.job, (await call('/admin/jobs')).jobs.find(row => row.id === local.job.id)]) {
    assert.equal(job.adminVmPasswordEnc, undefined);
    assert.equal(job.payload.initialPassword, undefined);
  }
  await runCreation(local.job.id);
  const localJob = store.read().asyncJobs.find(row => row.id === local.job.id);
  assert.equal(localJob.status, 'completed', localJob.error);
  assert.equal(configs.get('105').cipassword, password);
  assert.equal(configs.get('105').ciuser, 'debian');
  assert.equal(configs.get('105').cpuunits, '150');
  assert.equal(configs.get('105').cpulimit, '0');
  assert.match(configs.get('105').scsi0, /,mbps_rd=100,mbps_wr=50,iops_rd=3000,iops_wr=1500/);
  assert.match(configs.get('105').scsi1, /,mbps_rd=100,mbps_wr=50,iops_rd=3000,iops_wr=1500/);
  assert.equal(localJob.adminVmPasswordEnc, undefined);
  const localInstance = store.read().instances.find(row => row.id === localJob.instanceId);
  assert.equal(vault.decrypt(localInstance.initialPasswordEnc), password);
  assert.equal(localInstance.options.dataDisk, 64);
  assert.equal(localInstance.diskIoOverride, null);
  assert.equal(localInstance.diskIoPolicy.writeMiB, 50);
});
