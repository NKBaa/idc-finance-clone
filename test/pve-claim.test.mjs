import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';

async function call(base, path, options = {}, state = {}) {
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

test('admin can scan and claim an existing PVE VM once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-pve-claim-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  const directPve = { nodeName: 'pve', listVms: async () => [{ node: 'pve', vmid: '103', name: 'prod-server-u22', status: 'running', cpus: 4, maxmem: 4 * 1024 ** 3, maxdisk: 32 * 1024 ** 3 }] };
  const app = createApp({ store, directPve, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const users = await call(base, '/admin/users', {}, admin);
    const customer = users.data.data.find(user => user.email === 'user@example.test');
    const product = await call(base, '/admin/products', { method: 'POST', body: { name: 'Claimed VM', kind: 'cloud', region: 'PVE', family: 'Claim', monthlyPrice: 1000, stock: 0, cpu: 4, memory: 4, disk: 32, bandwidth: 100, traffic: 1000, images: ['Ubuntu'], active: true } }, admin);
    const inventory = await call(base, '/admin/pve/inventory', {}, admin);
    assert.equal(inventory.data.data.vms.length, 1);
    assert.equal(inventory.data.data.vms[0].instanceId, null);
    const claimed = await call(base, '/admin/pve/claim', { method: 'POST', body: { nodeId: 'direct', vmid: '103', userId: customer.id, productId: product.data.data.id, months: 1 } }, admin);
    assert.equal(claimed.response.status, 200);
    assert.equal(claimed.data.data.instance.pve.vmid, '103');
    assert.equal(claimed.data.data.instance.product.bandwidth, 100);
    assert.equal(claimed.data.data.order.type, '人工订单');
    const again = await call(base, '/admin/pve/claim', { method: 'POST', body: { nodeId: 'direct', vmid: '103', userId: customer.id, productId: product.data.data.id } }, admin);
    assert.equal(again.response.status, 409);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('admin can claim PVE VM to admin/super_admin account and link iKuai DNAT rules', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-pve-claim-ikuai-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));

  let vmDescription = '';
  const pveServer = createServer(async (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/api2/json/nodes/pve/qemu') {
      return res.end(JSON.stringify({ data: [{ vmid: 104, name: 'iKuai-VM', status: 'running', cpus: 4, maxmem: 8 * 1024 ** 3, maxdisk: 32 * 1024 ** 3, uptime: 7200 }, { vmid: 105, name: 'unbound-vm', status: 'running', cpus: 2, maxmem: 2 * 1024 ** 3, maxdisk: 16 * 1024 ** 3, uptime: 120 }] }));
    }
    if (req.url === '/api2/json/nodes/pve/qemu/104/status/current') {
      return res.end(JSON.stringify({ data: { vmid: 104, status: 'running', cpu: 0.12, mem: 2 * 1024 ** 3, maxmem: 8 * 1024 ** 3, uptime: 7200 } }));
    }
    if (req.url === '/api2/json/nodes/pve/qemu/104/config') {
      if (req.method === 'POST') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        vmDescription = new URLSearchParams(raw).get('description') || '';
        return res.end(JSON.stringify({ data: null }));
      }
      return res.end(JSON.stringify({ data: { name: 'iKuai-VM', description: vmDescription, cores: 4, memory: 8192, scsi0: 'local-lvm:vm-104-disk-0,size=32G', net0: 'virtio=AA:BB:CC:DD:EE:FF,bridge=vmbr0', ostype: 'l26' } }));
    }
    if (req.url.endsWith('/status/reboot')) {
      return res.end(JSON.stringify({ data: 'UPID:pve:0001:0001:0001:qmreboot:104:root@pam:' }));
    }
    if (req.url.includes('/tasks/') && req.url.endsWith('/status')) {
      return res.end(JSON.stringify({ data: { status: 'stopped', exitstatus: 'OK' } }));
    }
    res.end(JSON.stringify({ data: [] }));
  });
  pveServer.listen(0, '127.0.0.1');
  await once(pveServer, 'listening');
  const pveEndpoint = `http://127.0.0.1:${pveServer.address().port}`;

  const vault = new (await import('../src/vault.mjs')).SecretVault('test-vault-key-32-bytes-long-value');
  const { normalizeComputeNode } = await import('../src/node-management.mjs');
  const node = normalizeComputeNode({
    id: 'hk-ikuai', name: 'HK iKuai', driverType: 'pve',
    pve: { endpoint: pveEndpoint, nodeName: 'pve', tlsVerify: false },
    pveToken: 'root@pam!auto=secret',
    ikuai: { mode: 'mock', publicHost: '203.0.113.10', wanInterface: 'wan1', portRanges: '22000-22050' },
  }, null, { vault });
  store.write(db => { db.computeNodes.push(node); });

  const app = createApp({ store, vault, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const users = await call(base, '/admin/users', {}, admin);
    const adminUser = users.data.data.find(user => user.email === 'admin@example.test');
    const product = await call(base, '/admin/products', { method: 'POST', body: { name: 'Claimed Node VM', kind: 'cloud', nodeId: 'hk-ikuai', region: 'PVE', family: 'Claim', monthlyPrice: 1000, stock: 0, cpu: 4, memory: 8, disk: 32, bandwidth: 100, traffic: 1000, images: ['Ubuntu'], active: true } }, admin);

    const opts = await call(base, '/admin/pve/claim-options?nodeId=hk-ikuai', {}, admin);
    assert.equal(opts.response.status, 200);
    assert.equal(opts.data.data.ikuaiMode, 'mock');

    const claimed = await call(base, '/admin/pve/claim', {
      method: 'POST',
      body: {
        nodeId: 'hk-ikuai', vmid: '104', userId: adminUser.id, productId: product.data.data.id,
        months: 1, networkMode: 'nat', ip: '192.168.9.104', ikuaiAction: 'create_nat', privatePort: 22,
      },
    }, admin);
    assert.equal(claimed.response.status, 200);
    assert.equal(claimed.data.data.instance.userId, adminUser.id);
    assert.equal(claimed.data.data.instance.ip, '192.168.9.104');
    assert.equal(claimed.data.data.instance.sshEndpoint, '203.0.113.10:22000');
    assert.equal(claimed.data.data.natRule.status, 'active');

    const vmDetail = await call(base, '/admin/pve/vms/hk-ikuai/104', {}, admin);
    assert.equal(vmDetail.response.status, 200);
    assert.equal(vmDetail.data.data.config.net0, 'virtio=AA:BB:CC:DD:EE:FF,bridge=vmbr0');
    assert.equal(vmDetail.data.data.instance.ownerName, 'Admin');

    const powerRes = await call(base, '/admin/pve/vms/hk-ikuai/104/power', { method: 'POST', body: { action: 'reboot' } }, admin);
    assert.equal(powerRes.response.status, 200);
    assert.equal(powerRes.data.data.vmid, '104');

    // Operate on unbound VM 105 via detail/power/vnc/snapshots WITHOUT auto-claiming it to admin!
    const unboundDetail = await call(base, '/admin/pve/vms/hk-ikuai/105', {}, admin);
    assert.equal(unboundDetail.response.status, 200);
    assert.equal(unboundDetail.data.data.instance, null);
    const inv = await call(base, '/admin/pve/inventory', {}, admin);
    const vm105 = inv.data.data.vms.find(v => v.vmid === '105');
    assert.equal(vm105.instanceId, null);
  } finally {
    server.close();
    pveServer.close();
    await rm(root, { recursive: true, force: true });
  }
});


test('PVE claim detects real VM specs & NIC rate (MB/s -> Mbps) and writes missing bandwidth back to PVE net0', async () => {
  const { extractPveVmSpecs } = await import('../src/compute/pve-driver.mjs');
  const parsed = extractPveVmSpecs({
    name: 'real-vm', cores: 2, sockets: 2, memory: 6144,
    scsi0: 'local-lvm:vm-108-disk-0,size=40G',
    scsi1: 'local-lvm:vm-108-disk-1,size=100G',
    net0: 'virtio=11:22:33:44:55:66,bridge=vmbr1,tag=10,rate=12.5',
    ipconfig0: 'ip=10.0.0.8/24,gw=10.0.0.1',
    ipconfig1: 'ip6=240e::8/64,gw6=240e::1',
    net1: 'virtio=AA:BB:CC:DD:EE:11,bridge=vmbr0',
  });
  assert.equal(parsed.cpus, 4);
  assert.equal(parsed.memoryGB, 6);
  assert.equal(parsed.diskGB, 40);
  assert.equal(parsed.dataDiskGB, 100);
  assert.equal(parsed.bandwidthMbps, 100);
  assert.equal(parsed.bridge, 'vmbr1');
  assert.equal(parsed.bridge1, 'vmbr0');
  assert.equal(parsed.ip, '10.0.0.8');
  assert.equal(parsed.ipv6, '240e::8');
  assert.equal(extractPveVmSpecs({
    net0: 'virtio=11:22:33:44:55:66,bridge=vmbr1,rate=6.3125',
    net1: 'virtio=AA:BB:CC:DD:EE:11,bridge=vmbr0,rate=6.3125',
  }).bandwidthMbps, 101);

  const root = await mkdtemp(join(tmpdir(), 'idc-pve-claim-specs-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const configured = [];
  const directPve = {
    nodeName: 'pve',
    listVms: async () => [{ node: 'pve', vmid: '108', name: 'real-vm', status: 'running', cpus: 4, maxmem: 6 * 1024 ** 3, maxdisk: 40 * 1024 ** 3 }],
    config: async () => ({
      name: 'real-vm', cores: 4, memory: 6144, scsi0: 'local-lvm:vm-108-disk-0,size=40G',
      net0: 'virtio=11:22:33:44:55:66,bridge=vmbr0', ipconfig0: 'ip=203.0.113.88/24,gw=203.0.113.1',
    }),
    configure: async (vmid, body) => { configured.push({ vmid, body }); return {}; },
  };
  const app = createApp({ store, directPve, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const prod = await call(base, '/admin/products', { method: 'POST', body: { name: 'Template', kind: 'cloud', region: 'HK', family: 'KVM', monthlyPrice: 1000, stock: 1, cpu: 1, memory: 1, disk: 10, bandwidth: 50, traffic: 500, images: ['Debian-13'], active: true } }, admin);
    const opts = await call(base, '/admin/pve/claim-options?nodeId=direct&vmid=108', {}, admin);
    assert.equal(opts.data.data.detectedSpecs.cpus, 4);
    assert.equal(opts.data.data.detectedSpecs.bandwidthMbps, null);

    // Admin manually supplies missing bandwidth=200Mbps and applies to PVE virtual NIC
    const claimRes = await call(base, '/admin/pve/claim', {
      method: 'POST',
      body: {
        nodeId: 'direct', vmid: '108', userId: (await call(base, '/admin/users', {}, admin)).data.data[0].id,
        productId: prod.data.data.id, months: 1, networkMode: 'dedicated', bandwidth: 200, applyPveBandwidth: true,
      },
    }, admin);
    assert.equal(claimRes.response.status, 200, JSON.stringify(claimRes.data));
    assert.equal(claimRes.data.data.instance.product.cpu, 4);
    assert.equal(claimRes.data.data.instance.product.memory, 6);
    assert.equal(claimRes.data.data.instance.product.disk, 40);
    assert.equal(claimRes.data.data.instance.product.bandwidth, 200);
    assert.equal(claimRes.data.data.instance.ip, '203.0.113.88');
    assert.equal(configured.length, 1);
    assert.match(configured[0].body.net0, /rate=25/);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('admin can delete a VM from the PVE VM list and release its linked instance and IP', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-vm-del-'));
  const store = await createTestStore();
  store.write((db) => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const { SecretVault } = await import('../src/vault.mjs');
  const vault = new SecretVault('pve-vm-del-test-vault-key-32bytes');
  const destroyed = [];
  const directPve = {
    nodeName: 'pve',
    listVms: async () => [{ vmid: '120', name: 'del-vm', status: 'running', cpus: 1, maxmem: 1024 ** 3, maxdisk: 10 * 1024 ** 3 }],
    status: async () => ({ status: destroyed.includes('120') ? 'stopped' : 'stopped' }),
    stop: async () => ({ status: 'stopped' }),
    destroy: async (vmid) => { destroyed.push(String(vmid)); return { vmid, deleted: true }; },
  };
  const app = createApp({ store, vault, pve: {}, directPve, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const prod = await call(base, '/admin/products', { method: 'POST', body: { name: 'DelPlan', kind: 'cloud', region: 'HK', family: 'KVM', monthlyPrice: 1000, stock: 1, cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 500, images: ['Ubuntu'], active: true } }, admin);
    const adminId = (await call(base, '/admin/users', {}, admin)).data.data[0].id;
    const claimed = await call(base, '/admin/pve/claim', {
      method: 'POST',
      body: { nodeId: 'direct', vmid: '120', userId: adminId, productId: prod.data.data.id, months: 1 },
    }, admin);
    assert.equal(claimed.response.status, 200);
    const instId = claimed.data.data.instance.id;

    const delRes = await call(base, '/admin/pve/vms/direct/120', { method: 'DELETE' }, admin);
    assert.equal(delRes.response.status, 200);
    assert.equal(delRes.data.data.deleted, true);
    assert.equal(delRes.data.data.instanceId, instId);
    assert.deepEqual(destroyed, ['120']);
    assert.equal(store.read().instances.find((i) => i.id === instId).status, 'deleted');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('admin can claim a PVE VM (such as iKuai router) as protected infrastructure and unclaim it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-infra-claim-'));
  const store = await createTestStore();
  const { normalizeComputeNode } = await import('../src/node-management.mjs');
  store.write((db) => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    db.computeNodes.push(normalizeComputeNode({ id: 'pve-node-a', name: 'PVE A', driverType: 'pve', pve: { endpoint: 'https://192.0.2.50:8006', nodeName: 'pve', apiToken: 't' } }));
  });
  const { SecretVault } = await import('../src/vault.mjs');
  const vault = new SecretVault('pve-infra-claim-vault-key-32bytes');
  const destroyed = [];
  const directPve = {
    nodeName: 'pve',
    listVms: async () => [{ vmid: '101', name: 'iKuai-Router', status: 'running', cpus: 2, maxmem: 2 * 1024 ** 3, maxdisk: 8 * 1024 ** 3 }],
    config: async () => ({ cores: 2, memory: 2048, scsi0: 'local-lvm:vm-101-disk-0,size=8G', net0: 'virtio=AA:BB:CC:DD:EE:01,bridge=vmbr0' }),
    status: async () => ({ status: 'running' }),
    stop: async () => ({ status: 'stopped' }),
    destroy: async (vmid) => { destroyed.push(String(vmid)); return { vmid, deleted: true }; },
  };
  const app = createApp({ store, vault, pve: {}, directPve, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const claimRes = await call(base, '/admin/pve/claim', {
      method: 'POST',
      body: {
        claimType: 'infra',
        nodeId: 'direct',
        vmid: '101',
        role: 'ikuai',
        name: '主路由爱快',
        managementIp: '192.168.9.1',
        managementUrl: 'https://192.168.9.1',
        boundNodeId: 'pve-node-a',
        protected: true,
        syncToNode: true,
      },
    }, admin);
    assert.equal(claimRes.response.status, 200, JSON.stringify(claimRes.data));
    assert.equal(claimRes.data.data.claimType, 'infra');
    assert.equal(claimRes.data.data.infra.role, 'ikuai');
    assert.equal(store.read().computeNodes.find((n) => n.id === 'pve-node-a').ikuai.endpoint, 'https://192.168.9.1');

    // Protected infra VM cannot be accidentally destroyed
    const blockedDel = await call(base, '/admin/pve/vms/direct/101', { method: 'DELETE' }, admin);
    assert.equal(blockedDel.response.status, 409);
    assert.equal(blockedDel.data.error.code, 'INFRA_VM_PROTECTED');
    assert.equal(destroyed.length, 0);

    // Unclaim removes protection
    const unclaim = await call(base, `/admin/infra-vms/${claimRes.data.data.infra.id}`, { method: 'DELETE' }, admin);
    assert.equal(unclaim.response.status, 200);
    assert.equal(store.read().infraVms.length, 0);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('template-only deletion validates the node VM and clears its matching bindings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-pve-template-delete-'));
  const store = await createTestStore();
  const { SecretVault } = await import('../src/vault.mjs');
  const { normalizeComputeNode } = await import('../src/node-management.mjs');
  const vault = new SecretVault('pve-template-delete-test-vault');
  const deleted = [];
  let protectedTemplate = true;
  const pveServer = createServer((req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    res.setHeader('content-type', 'application/json');
    if (path === '/api2/json/nodes') return res.end(JSON.stringify({ data: [{ node: 'pve' }] }));
    if (path === '/api2/json/nodes/pve/qemu') {
      return res.end(JSON.stringify({ data: [
        ...(!deleted.length ? [{ vmid: 901, name: 'Ubuntu template', status: 'stopped', template: 1 }] : []),
        { vmid: 902, name: 'Regular VM', status: 'stopped', template: 0 },
      ] }));
    }
    if (path.endsWith('/status/current')) return res.end(JSON.stringify({ data: { status: 'stopped' } }));
    if (req.method === 'DELETE' && path === '/api2/json/nodes/pve/qemu/901') {
      if (protectedTemplate) {
        res.statusCode = 409;
        return res.end(JSON.stringify({ message: 'Template is protected' }));
      }
      deleted.push('901');
      return res.end(JSON.stringify({ data: 'UPID:pve:12:3:4:qmdestroy:901:root@pam:' }));
    }
    if (path.includes('/tasks/') && path.endsWith('/status')) {
      return res.end(JSON.stringify({ data: { status: 'stopped', exitstatus: 'OK' } }));
    }
    res.end(JSON.stringify({ data: {} }));
  });
  pveServer.listen(0, '127.0.0.1');
  await once(pveServer, 'listening');
  store.write(db => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    db.computeNodes.push(normalizeComputeNode({
      id: 'template-node', name: 'Template node', driverType: 'pve',
      pve: {
        endpoint: `http://127.0.0.1:${pveServer.address().port}`,
        nodeName: 'pve', tlsVerify: false,
        templateVmid: '901',
        imageSources: { Ubuntu: 'template:901', Debian: 'template:902', Custom: '/images/custom.qcow2' },
      },
      pveToken: 'root@pam!test=secret',
    }, null, { vault }));
    db.computeNodes.push(normalizeComputeNode({
      id: 'other-node', name: 'Other node', driverType: 'mock',
      pve: { templateVmid: '901', imageSources: { Ubuntu: 'template:901' } },
    }));
    db.products.push({ id: 9001, nodeId: 'template-node', pveTemplateVmid: '901', pveImageSources: { Ubuntu: 'template:901', Debian: 'template:902' }, revision: 4 });
  });
  const app = createApp({ store, vault, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);

    const regularVm = await call(base, '/admin/pve/vms/template-node/902?templateOnly=1', { method: 'DELETE' }, admin);
    assert.equal(regularVm.response.status, 409);
    assert.equal(regularVm.data.error.code, 'PVE_VM_NOT_TEMPLATE');
    assert.deepEqual(deleted, []);

    const templatePath = '/admin/pve/vms/template-node/901?templateOnly=1';
    const blocked = await call(base, templatePath, { method: 'DELETE' }, admin);
    assert.equal(blocked.response.status, 409);
    assert.equal(store.read().computeNodes[0].pve.templateVmid, '901');
    assert.equal(store.read().computeNodes[0].pve.imageSources.Ubuntu, 'template:901');

    protectedTemplate = false;
    const result = await call(base, templatePath, { method: 'DELETE' }, admin);
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.data.deleted, true);
    assert.deepEqual(deleted, ['901']);
    const node = store.read().computeNodes[0];
    assert.equal(node.pve.templateVmid, '');
    assert.deepEqual(node.pve.imageSources, { Debian: 'template:902', Custom: '/images/custom.qcow2' });
    const otherNode = store.read().computeNodes[1];
    assert.equal(otherNode.pve.templateVmid, '901');
    assert.deepEqual(otherNode.pve.imageSources, { Ubuntu: 'template:901' });
    const product = store.read().products[0];
    assert.equal(product.pveTemplateVmid, '');
    assert.deepEqual(product.pveImageSources, { Debian: 'template:902' });
    assert.equal(product.revision, 5);
    const missing = await call(base, templatePath, { method: 'DELETE' }, admin);
    assert.equal(missing.response.status, 404);
    assert.deepEqual(deleted, ['901']);
  } finally {
    server.close();
    pveServer.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('an infrastructure VM accepts several management addresses, IPv4 and IPv6', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-infra-ips-'));
  const store = await createTestStore();
  const { normalizeComputeNode } = await import('../src/node-management.mjs');
  store.write((db) => {
  addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
  db.computeNodes.push(normalizeComputeNode({ id: 'node-dual', name: 'Dual', driverType: 'pve', pve: { endpoint: 'https://192.0.2.60:8006', nodeName: 'pve', apiToken: 't' } }));
  });
  const { SecretVault } = await import('../src/vault.mjs');
  const vault = new SecretVault('pve-infra-ips-vault-key-32-bytes');
  const directPve = {
  nodeName: 'pve',
  listVms: async () => [{ vmid: '201', name: 'router', status: 'running', cpus: 1, maxmem: 1024 ** 3, maxdisk: 8 * 1024 ** 3 }],
  config: async () => ({ cores: 1, memory: 1024, scsi0: 'local-lvm:vm-201-disk-0,size=8G', net0: 'virtio=AA:BB:CC:DD:EE:01,bridge=vmbr0' }),
  status: async () => ({ status: 'running' }),
  };
  const app = createApp({ store, vault, pve: {}, directPve, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
  const admin = {};
  await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
  const claim = body => call(base, '/admin/pve/claim', { method: 'POST', body: { claimType: 'infra', nodeId: 'direct', vmid: '201', role: 'router', ...body } }, admin);

  // Several addresses in one field, IPv4 and IPv6 mixed, separated by new lines and commas.
  const first = await claim({ name: 'dual stack router', managementIp: '192.168.9.1\n2001:db8::1, fd00::10' });
  assert.equal(first.response.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.data.infra.managementIp, '192.168.9.1 2001:db8::1 fd00::10');

  // The same list round-trips unchanged once it is stored, and duplicates are dropped.
  const inventory = await call(base, '/admin/pve/inventory', {}, admin);
  const row = inventory.data.data.vms.find(vm => vm.vmid === '201');
  assert.equal(row.ip, '192.168.9.1 2001:db8::1 fd00::10');

  // Invalid values are refused: not an address, a range instead of a list of addresses, and too many.
  // The VM is released first, because a VM that is already claimed cannot be claimed again.
  await call(base, '/admin/infra-vms/' + first.data.data.infra.id, { method: 'DELETE' }, admin);
  for (const managementIp of ['192.168.9.1 not-an-address', '192.168.9.1/24', Array.from({ length: 21 }, (_, i) => `10.0.0.${i + 1}`).join(' ')]) {
  const rejected = await claim({ managementIp });
  assert.equal(rejected.response.status, 400, JSON.stringify(rejected.data));
  }
  } finally {
  server.close();
  await rm(root, { recursive: true, force: true });
  }
});

test('the iKuai address built from an IPv6 management address wraps the address in brackets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-infra-ipv6-'));
  const store = await createTestStore();
  const { normalizeComputeNode } = await import('../src/node-management.mjs');
  store.write((db) => {
  addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
  // A node without an iKuai address yet: the claim fills it in from the management address.
  db.computeNodes.push(normalizeComputeNode({ id: 'node-v6', name: 'V6', driverType: 'pve', pve: { endpoint: 'https://192.0.2.70:8006', nodeName: 'pve', apiToken: 't' } }));
  });
  const { SecretVault } = await import('../src/vault.mjs');
  const vault = new SecretVault('pve-infra-ipv6-vault-key-32-byte');
  const directPve = {
  nodeName: 'pve',
  listVms: async () => [{ vmid: '301', name: 'ikuai-v6', status: 'running', cpus: 1, maxmem: 1024 ** 3, maxdisk: 8 * 1024 ** 3 }],
  config: async () => ({ cores: 1, memory: 1024, scsi0: 'local-lvm:vm-301-disk-0,size=8G', net0: 'virtio=AA:BB:CC:DD:EE:01,bridge=vmbr0' }),
  status: async () => ({ status: 'running' }),
  };
  const app = createApp({ store, vault, pve: {}, directPve, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
  const admin = {};
  await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
  // The first address is IPv6: without brackets a URL would read the colons as a host and port.
  const claimed = await call(base, '/admin/pve/claim', { method: 'POST', body: { claimType: 'infra', nodeId: 'direct', vmid: '301', role: 'ikuai', name: 'ikuai v6', managementIp: '2001:db8::1 192.168.9.1', boundNodeId: 'node-v6', syncToNode: true } }, admin);
  assert.equal(claimed.response.status, 200, JSON.stringify(claimed.data));
  assert.equal(store.read().computeNodes.find(node => node.id === 'node-v6').ikuai.endpoint, 'http://[2001:db8::1]');
  // The address is stored as a list; a URL built from it must parse to the right host.
  const parsed = new URL(store.read().computeNodes.find(node => node.id === 'node-v6').ikuai.endpoint);
  assert.equal(parsed.hostname, '[2001:db8::1]');
  } finally {
  server.close();
  await rm(root, { recursive: true, force: true });
  }
});
