import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';
import { SecretVault } from '../src/vault.mjs';
import { allocateAddress, normalizeIpEntry, releaseAddress } from '../src/ipam.mjs';
import { normalizeNetworkBinding } from '../src/network-bindings.mjs';
import { createNodeDriver } from '../src/node-management.mjs';

test('IP release honors a node cooldown of zero and expired cooldowns can be allocated', () => {
  const direct = { nodeId: 'immediate', poolType: 'nat', status: 'allocated', instanceId: 2, orderId: 3 };
  const cooled = { nodeId: 'delayed', poolType: 'nat', status: 'cooldown', cooldownUntil: new Date(Date.now() - 1000).toISOString() };
  const state = { computeNodes: [{ id: 'immediate', ipCooldownMinutes: 0 }], ipAddresses: [direct, cooled] };
  releaseAddress(state, direct);
  assert.equal(direct.status, 'available');
  assert.equal(direct.instanceId, null);
  assert.equal(allocateAddress(state, { nodeId: 'immediate' }), direct);
  assert.equal(allocateAddress(state, { nodeId: 'delayed' }), cooled);
  assert.equal(cooled.status, 'reserved');
  assert.equal(cooled.cooldownUntil, '');
});

test('IPv6 removal deletes only the selected address and preserves the remaining IPv6', async () => {
  const store = await createTestStore();
  const node = { id: 'ipv6-select-node', driverType: 'mock', createdAt: new Date().toISOString() };
  const driver = createNodeDriver(node);
  const vmid = '239';
  const identity = 'ipv6-select-identity';
  await driver.create({ vmid, vmIdentity: identity });
  await driver.configure(vmid, {
    net0: 'virtio=AA:BB:CC:DD:EE:01,bridge=vmbr0', ipconfig0: 'ip=192.0.2.39/24,ip6=2001:db8::39/64,gw6=2001:db8::1',
    net1: 'virtio=AA:BB:CC:DD:EE:02,bridge=vmbr1', ipconfig1: 'ip6=2001:db8::40/64,gw6=2001:db8::1',
  });
  store.write(db => {
    const owner = addUser(db, { email: 'ipv6-select@test.example', name: 'User', password: 'customer-password-123' });
    db.computeNodes.push(node);
    const instance = addRow(db, 'instances', {
      userId: owner.id, kind: 'cloud', status: 'stopped', name: 'IPv6 select',
      expiresAt: new Date(Date.now() + 15 * 86400000).toISOString(), options: { ipv6: 2 },
      monthlyPrice: 400, product: { addonPrices: { ipv6: 200 } },
      ip: '192.0.2.39', ipv6: '2001:db8::39', ipv6Addresses: ['2001:db8::39', '2001:db8::40'],
      networkMode: 'dedicated', networkProfile: { ipv6Mode: 'pool', ipv6Prefix: 64, ipv6Gateway: '2001:db8::1', bridge1: 'vmbr1' },
      node: node.id, pve: { nodeId: node.id, vmid, identity },
    });
    for (const ip of instance.ipv6Addresses) db.ipAddresses.push(normalizeIpEntry({
      nodeId: node.id, poolType: 'ipv6', ip, status: 'allocated', instanceId: instance.id,
    }));
  });
  const server = createServer(createApp({ store, epay: { options: { enabled: false } }, email: { enabled: false, configured: false } }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const customer = {};
    await call(`http://127.0.0.1:${server.address().port}`, '/login', { method: 'POST', body: { email: 'ipv6-select@test.example', password: 'customer-password-123' } }, customer);
    const instance = store.read().instances[0];
    const removed = await call(`http://127.0.0.1:${server.address().port}`, `/instances/${instance.id}/ipv6?address=${encodeURIComponent('2001:db8::40')}`, {
      method: 'DELETE',
    }, customer);
    assert.equal(removed.response.status, 200, JSON.stringify(removed.data));
    assert.deepEqual(removed.data.data.removed, ['2001:db8::40']);
    assert.equal(removed.data.data.instance.ipv6, '2001:db8::39');
    assert.deepEqual(removed.data.data.instance.ipv6Addresses, ['2001:db8::39']);
    assert.equal(removed.data.data.instance.options.ipv6, 1);
    assert.equal(store.read().ipAddresses.find(row => row.ip === '2001:db8::39').status, 'allocated');
    assert.equal(store.read().ipAddresses.find(row => row.ip === '2001:db8::40').status, 'cooldown');
    const config = await driver.config(vmid);
    assert.match(config.ipconfig0, /ip6=2001:db8::39/);
    assert.equal(config.ipconfig1, undefined);
    assert.equal(config.net1, undefined);
  } finally {
    server.close();
  }
});

async function call(base, path, options = {}, state = {}) {
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

test('IPAM imports node-scoped addresses and NAT rules enforce uniqueness', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-ipam-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const vault = new SecretVault('test-vault-key-32-bytes-long-value');
  const app = createApp({ store, vault, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    await call(base, '/admin/compute-nodes', { method: 'POST', body: { id: 'hk-1', name: 'HK 1', driverType: 'mock' } }, admin);
    const imported = await call(base, '/admin/ip-addresses', { method: 'POST', body: { nodeId: 'hk-1', poolType: 'nat', addresses: '192.168.9.200-192.168.9.202', gateway: '192.168.9.1', prefix: 24 } }, admin);
    assert.equal(imported.data.data.length, 3);
    const list = await call(base, '/admin/ip-addresses', {}, admin);
    assert.equal(list.data.data.addresses.length, 3);
    const gatewayAddress = list.data.data.addresses[0];
    store.write(db => db.infraVms.push({
      id: 301, nodeId: 'hk-1', vmid: '301', name: 'idc-web-gateway-301',
      gatewayNetwork: { addressId: gatewayAddress.id },
    }));
    const withGateway = await call(base, '/admin/ip-addresses', {}, admin);
    const owned = withGateway.data.data.addresses.find(row => row.id === gatewayAddress.id);
    assert.deepEqual(owned.gatewayOwner, { id: 301, name: 'idc-web-gateway-301', vmid: '301' });
    const websiteAddress = withGateway.data.data.addresses[1];
    store.write(db => { db.ipAddresses.find(row => row.id === websiteAddress.id).websiteGatewayId = 301; });
    const withWebsiteGateway = await call(base, '/admin/ip-addresses', {}, admin);
    const websiteOwned = withWebsiteGateway.data.data.addresses.find(row => row.id === websiteAddress.id);
    assert.deepEqual(websiteOwned.gatewayOwner, { id: 301, name: 'idc-web-gateway-301', vmid: '301' });
    const rule = await call(base, '/admin/nat-rules', { method: 'POST', body: { nodeId: 'hk-1', wanInterface: 'wan1', publicIp: '203.0.113.1', publicPort: 30001, privateIp: '192.168.9.200', privatePort: 22, protocol: 'tcp+udp' } }, admin);
    assert.equal(rule.response.status, 200);
    assert.equal(rule.data.data.protocol, 'tcp+udp');
    for (const protocol of ['tcp', 'udp']) {
      const duplicate = await call(base, '/admin/nat-rules', { method: 'POST', body: { nodeId: 'hk-1', wanInterface: 'wan1', publicIp: '203.0.113.1', publicPort: 30001, privateIp: '192.168.9.201', privatePort: 22, protocol } }, admin);
      assert.equal(duplicate.response.status, 409);
    }
    const rules = await call(base, '/admin/nat-rules', {}, admin);
    assert.equal(rules.data.data.rules.length, 1);
    const deleted = await call(base, '/admin/nat-rules/' + rule.data.data.id, { method: 'DELETE' }, admin);
    assert.equal(deleted.data.data.id, rule.data.data.id);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('IP change registration loads node IP options and reallocates the selected address', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-ip-change-'));
  const store = await createTestStore();
  let adminUser;
  let customerUser;
  store.write(db => {
    adminUser = addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    customerUser = addUser(db, { email: 'customer@example.test', name: 'Customer', password: 'customer-password-123' });
    db.computeNodes.push({ id: 'node-ip-change', name: 'IP Change Node', driverType: 'mock', enabled: true, ipCooldownMinutes: 0 });
    db.instances.push({ id: 10, userId: customerUser.id, orderId: null, kind: 'cloud', networkMode: 'dedicated', name: 'server-10', ip: '203.0.113.10', ipv4: '203.0.113.10', ipv4Addresses: ['203.0.113.10'], ipv6: '2001:db8::10', ipv6Addresses: ['2001:db8::10'], pve: { nodeId: 'node-ip-change', vmid: '110' } });
    db.ipAddresses.push(
      normalizeIpEntry({ nodeId: 'node-ip-change', poolType: 'public', ip: '203.0.113.10', status: 'allocated', instanceId: 10 }),
      normalizeIpEntry({ nodeId: 'node-ip-change', poolType: 'public', ip: '203.0.113.11', status: 'available' }),
      normalizeIpEntry({ nodeId: 'node-ip-change', poolType: 'public', ip: '203.0.113.13', status: 'allocated', instanceId: 99 }),
      normalizeIpEntry({ nodeId: 'node-ip-change', poolType: 'nat', ip: '192.0.2.10', status: 'available' }),
      normalizeIpEntry({ nodeId: 'node-ip-change', poolType: 'ipv6', ip: '2001:db8::10', status: 'allocated', instanceId: 10 }),
      normalizeIpEntry({ nodeId: 'node-ip-change', poolType: 'ipv6', ip: '2001:db8::11', status: 'available' }),
      normalizeIpEntry({ nodeId: 'other-node', poolType: 'public', ip: '203.0.113.12', status: 'available' }),
    );
    db.ipChanges.push({ id: 20, userId: customerUser.id, instanceId: 10, instanceName: 'server-10', orderId: null, requestId: 'ip-change-options', requestNumber: 'IP000020', status: 'pending', refundProgress: '—', amount: 0 });
  });
  const vault = new SecretVault('test-vault-key-32-bytes-long-value');
  const app = createApp({ store, vault, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, customer = {};
    await call(base, '/login', { method: 'POST', body: { email: adminUser.email, password: 'admin-password-123' } }, admin);
    await call(base, '/login', { method: 'POST', body: { email: customerUser.email, password: 'customer-password-123' } }, customer);
    const options = await call(base, '/admin/ip-changes/20/addresses', {}, admin);
    assert.deepEqual(options.data.data.addresses.map(row => row.ip), ['203.0.113.11', '2001:db8::11']);
    assert.equal((await call(base, '/admin/ip-changes/20/addresses', {}, customer)).response.status, 403);
    const otherNodeEntry = store.read().ipAddresses.find(row => row.ip === '203.0.113.12');
    const usedEntry = store.read().ipAddresses.find(row => row.ip === '203.0.113.13');
    assert.equal((await call(base, '/admin/ip-changes/20/decision', { method: 'POST', body: { action: 'approve', ipEntryId: otherNodeEntry.id } }, admin)).response.status, 409);
    assert.equal((await call(base, '/admin/ip-changes/20/decision', { method: 'POST', body: { action: 'approve', ipEntryId: usedEntry.id } }, admin)).response.status, 409);
    const approved = await call(base, '/admin/ip-changes/20/decision', { method: 'POST', body: { action: 'approve', ipEntryId: options.data.data.addresses[0].id } }, admin);
    assert.equal(approved.data.data.ip, '203.0.113.11');
    const saved = store.read();
    assert.equal(saved.instances.find(row => row.id === 10).ip, '203.0.113.11');
    assert.equal(saved.ipAddresses.find(row => row.ip === '203.0.113.11').status, 'allocated');
    assert.equal(saved.ipAddresses.find(row => row.ip === '203.0.113.10').status, 'available');
    await call(base, '/admin/ip-changes/20/decision', { method: 'POST', body: { action: 'approve', ipEntryId: options.data.data.addresses[0].id } }, admin);
    const nextRequest = await call(base, '/ip-changes', { method: 'POST', body: { instanceId: 10, requestId: 'ip-change-options-v6' } }, customer);
    const v6Options = await call(base, `/admin/ip-changes/${nextRequest.data.data.id}/addresses`, {}, admin);
    const v6Entry = v6Options.data.data.addresses.find(row => row.ip === '2001:db8::11');
    const v6Approval = await call(base, `/admin/ip-changes/${nextRequest.data.data.id}/decision`, { method: 'POST', body: { action: 'approve', ipEntryId: v6Entry.id } }, admin);
    assert.equal(v6Approval.data.data.ip, '2001:db8::11');
    const finalState = store.read();
    const finalInstance = finalState.instances.find(row => row.id === 10);
    assert.equal(finalInstance.ip, '203.0.113.11');
    assert.equal(finalInstance.ipv6, '2001:db8::11');
    assert.equal(finalState.ipAddresses.find(row => row.ip === '2001:db8::10').status, 'available');
    assert.equal(finalState.ipAddresses.find(row => row.ip === '2001:db8::11').status, 'allocated');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});


test('IPv6 pool CIDR import, NAT->dedicated mode switch, and automated IPv4/IPv6 addition work end-to-end', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-ipam-auto-'));
  const store = await createTestStore();
  store.write(db => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    const cust = addUser(db, { email: 'cust@example.test', name: 'Cust', password: 'cust-password-1234', role: 'customer' });
    cust.balance = 50000;
  });
  const vault = new SecretVault('test-vault-key-32-bytes-long-value');
  const pveCalls = [];
  const directPve = {
    nodeName: 'pve',
    nextVmId: async () => '210',
    create: async (options) => { pveCalls.push(['create', options]); return { vmid: options.vmid, name: options.name }; },
    configure: async (vmid, body) => { pveCalls.push(['configure', vmid, body]); return {}; },
    start: async () => ({ status: 'running' }),
    stop: async () => ({}),
    destroy: async () => ({}),
  };
  const app = createApp({ store, vault, directPve, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    await call(base, '/login', { method: 'POST', body: { email: 'cust@example.test', password: 'cust-password-1234' } }, customer);

    await call(base, '/admin/compute-nodes', {
      method: 'POST',
      body: { id: 'node-auto', name: 'Node Auto', driverType: 'mock', enabled: true, pve: { endpoint: 'https://192.0.2.10:8006', nodeName: 'pve', bridge: 'vmbr1', importFrom: '/tmp/u.img' }, pveToken: 'root@pam!t=sec', capacity: { cpuBase: 16, cpuOvercommit: 2, memMbBase: 32768, memOvercommit: 1.5, diskGbBase: 500 }, ikuai: { mode: 'mock', publicHost: '203.0.113.10', portRanges: '22000-22010' } },
    }, admin);
    await call(base, '/admin/network-bindings', {
      method: 'PUT',
      body: { nodeId: 'node-auto', natBridge: 'vmbr1', dedicatedBridge: 'vmbr0', ipv6Bridge: 'vmbr0', ipv6Mode: 'pool' },
    }, admin);

    // Import NAT, public IPv4 and IPv6 CIDR pool
    await call(base, '/admin/ip-addresses', { method: 'POST', body: { nodeId: 'node-auto', poolType: 'nat', addresses: '10.10.0.10-10.10.0.12', gateway: '10.10.0.1', prefix: 24 } }, admin);
    await call(base, '/admin/ip-addresses', { method: 'POST', body: { nodeId: 'node-auto', poolType: 'public', addresses: '203.0.113.20-203.0.113.22', gateway: '203.0.113.1', prefix: 24 } }, admin);
    const v6Import = await call(base, '/admin/ip-addresses', { method: 'POST', body: { nodeId: 'node-auto', poolType: 'ipv6', addresses: '240e:100::/126', gateway: '240e:100::1', prefix: 64 } }, admin);
    assert.equal(v6Import.response.status, 200);
    assert.equal(v6Import.data.data.length, 3);

    // Create NAT product that allows switching to dedicated IP
    const prodRes = await call(base, '/admin/products', {
      method: 'POST',
      body: {
        name: 'NAT Switchable', kind: 'cloud', region: 'HK', family: 'NAT', nodeId: 'node-auto',
        networkMode: 'nat', allowDedicatedSwitch: true, monthlyPrice: 1000, stock: 5,
        cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 1000, images: ['Ubuntu'], maxNatRules: 0, maxSnapshots: 0, maxBackups: 0, active: true,
        addonPrices: { dataDisk: 0, ipv4: 500, ipv6: 100, ddos: 0 },
      },
    }, admin);
    assert.equal(prodRes.data.data.allowDedicatedSwitch, true);

    // Ordering extra IPv4 in NAT mode is rejected
    const badOrder = await call(base, '/orders', {
      method: 'POST',
      body: { productId: prodRes.data.data.id, months: 1, quantity: 1, image: 'Ubuntu', options: { ipv4: 2 }, requestId: 'nat-bad-v4-1234' },
    }, customer);
    assert.equal(badOrder.response.status, 400);

    // Place valid NAT order & provision
    const okOrder = await call(base, '/orders', {
      method: 'POST',
      body: { productId: prodRes.data.data.id, months: 1, quantity: 1, image: 'Ubuntu', requestId: 'nat-ok-v4-123456' },
    }, customer);
    assert.equal(okOrder.response.status, 200);
    const provRes = await call(base, `/admin/orders/${okOrder.data.data.id}/pve-provision`, { method: 'POST', body: { nodeId: 'node-auto' } }, admin);
    assert.equal(provRes.response.status, 200, JSON.stringify(provRes.data));
    const { runJobs } = await import('../src/jobs.mjs');
    const jRes = await runJobs(store, app.jobHandlers);
    assert.ok(jRes.length > 0, 'expected provision job, got ' + JSON.stringify(provRes.data));
    assert.equal(jRes[0].status, 'completed', jRes[0].error || '');

    const instId = (await call(base, '/instances', {}, customer)).data.data[0].id;

    // Cannot add independent IPv4 while in NAT mode
    const v4InNat = await call(base, `/instances/${instId}/ipv4`, { method: 'POST', body: { count: 1 } }, customer);
    assert.equal(v4InNat.response.status, 409);

    // Automated IPv6 addition works even in NAT mode (dual-NIC)
    const addV6 = await call(base, `/instances/${instId}/ipv6`, { method: 'POST', body: { count: 1 } }, customer);
    assert.equal(addV6.response.status, 200, JSON.stringify(addV6.data));
    assert.equal(addV6.data.data.added.length, 1);
    assert.equal(addV6.data.data.instance.dualNic, true);

    // Switch NAT -> dedicated mode
    const switched = await call(base, `/instances/${instId}/network-mode`, { method: 'POST', body: { networkMode: 'dedicated' } }, customer);
    assert.equal(switched.response.status, 200, JSON.stringify(switched.data));
    assert.equal(switched.data.data.instance.networkMode, 'dedicated');
    assert.equal(switched.data.data.instance.ipv4, '203.0.113.20');

    // Additional IPv4 addresses cannot be delivered through single-address cloud-init.
    const addV4 = await call(base, `/instances/${instId}/ipv4`, { method: 'POST', body: { count: 1 } }, customer);
    assert.equal(addV4.response.status, 409);
    assert.equal(addV4.data.error.code, 'MULTIPLE_IPS_UNSUPPORTED');
    assert.equal(store.read().ipAddresses.find(row => row.ip === '203.0.113.21').status, 'available');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});


test('per-instance maxNatRules overrides product and global limit and blocks excess NAT mappings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-nat-limit-'));
  const store = await createTestStore();
  store.write(db => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    const cust = addUser(db, { email: 'cust@example.test', name: 'Cust', password: 'cust-password-1234', role: 'customer' });
    cust.balance = 50000;
  });
  const vault = new SecretVault('test-vault-key-32-bytes-long-value');
  const directPve = {
    nodeName: 'pve',
    nextVmId: async () => '220',
    create: async (options) => ({ vmid: options.vmid, name: options.name }),
    start: async () => ({ status: 'running' }),
    stop: async () => ({}),
    destroy: async () => ({}),
  };
  const app = createApp({ store, vault, directPve, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    await call(base, '/login', { method: 'POST', body: { email: 'cust@example.test', password: 'cust-password-1234' } }, customer);
    await call(base, '/admin/compute-nodes', {
      method: 'POST',
      body: { id: 'node-nat', name: 'Node NAT', driverType: 'mock', enabled: true, capacity: { cpuBase: 16, cpuOvercommit: 1, memMbBase: 32768, memOvercommit: 1, diskGbBase: 500 }, pve: { importFrom: '/tmp/u.img' }, ikuai: { mode: 'mock', publicHost: '203.0.113.10', portRanges: '22000-22010' } },
    }, admin);
    await call(base, '/admin/ip-addresses', { method: 'POST', body: { nodeId: 'node-nat', poolType: 'nat', addresses: '10.10.1.10-10.10.1.12', gateway: '10.10.1.1', prefix: 24 } }, admin);
    const prodRes = await call(base, '/admin/products', {
      method: 'POST',
      body: { name: 'NAT Limit 2', kind: 'cloud', region: 'HK', family: 'NAT', nodeId: 'node-nat', networkMode: 'nat', maxNatRules: 2, monthlyPrice: 1000, stock: 5, cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 1000, images: ['Ubuntu'], maxSnapshots: 0, maxBackups: 0, active: true },
    }, admin);
    assert.equal(prodRes.data.data.maxNatRules, 2);

    const ordRes = await call(base, '/orders', { method: 'POST', body: { productId: prodRes.data.data.id, months: 1, quantity: 1, image: 'Ubuntu', requestId: 'nat-lim-ord-1234' } }, customer);
    await call(base, `/admin/orders/${ordRes.data.data.id}/pve-provision`, { method: 'POST', body: { nodeId: 'node-nat' } }, admin);
    const { runJobs } = await import('../src/jobs.mjs');
    await runJobs(store, app.jobHandlers);
    const instId = (await call(base, '/instances', {}, customer)).data.data[0].id;

    // 1 rule already auto-created for SSH, limit is 2 -> 2nd succeeds, 3rd blocked with 409 NAT_LIMIT_REACHED
    const r2 = await call(base, `/instances/${instId}/nat-rules`, { method: 'POST', body: { privatePort: 80, protocol: 'tcp+udp' } }, customer);
    assert.equal(r2.response.status, 200);
    assert.equal(r2.data.data.protocol, 'tcp+udp');
    const r3 = await call(base, `/instances/${instId}/nat-rules`, { method: 'POST', body: { privatePort: 443, protocol: 'tcp' } }, customer);
    assert.equal(r3.response.status, 409);
    assert.equal(r3.data.error.code, 'NAT_LIMIT_REACHED');

    // Admin increases per-VM limit to 3 -> now 3rd succeeds!
    const patchRes = await call(base, `/admin/instances/${instId}`, { method: 'PATCH', body: { maxNatRules: 3 } }, admin);
    assert.equal(patchRes.response.status, 200);
    assert.equal(patchRes.data.data.maxNatRules, 3);
    const listRes = await call(base, `/instances/${instId}/nat-rules`, {}, customer);
    assert.equal(listRes.data.data.maxRules, 3);
    const r3ok = await call(base, `/instances/${instId}/nat-rules`, { method: 'POST', body: { privatePort: 443, protocol: 'tcp' } }, customer);
    assert.equal(r3ok.response.status, 200);

    store.write(db => { db.instances.find(row => row.id === instId).productId = 0; });
    const instancePath = `/instances/${instId}`;
    const detail = (await call(base, instancePath, {}, customer)).data.data;
    assert.equal(detail.capabilities.config, false);
    assert.equal(detail.capabilities.natRules, true);
    const rename = await call(base, instancePath, { method: 'PATCH', body: { name: 'restricted' } }, customer);
    assert.equal(rename.response.status, 403);
    const full = await call(base, `${instancePath}/nat-rules`, { method: 'POST', body: { privatePort: 8080 } }, customer);
    assert.equal(full.response.status, 409);
    assert.equal(full.data.error.code, 'NAT_LIMIT_REACHED');
    const removed = await call(base, `${instancePath}/nat-rules/${r3ok.data.data.id}`, { method: 'DELETE' }, customer);
    assert.equal(removed.response.status, 200, JSON.stringify(removed.data));
    const created = await call(base, `${instancePath}/nat-rules`, { method: 'POST', body: { privatePort: 8080, protocol: 'tcp+udp' } }, customer);
    assert.equal(created.response.status, 200, JSON.stringify(created.data));
    assert.equal(created.data.data.privatePort, 8080);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('IP addresses can be deleted in bulk, and only available ones are removed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-ipam-bulk-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const vault = new SecretVault('test-vault-key-32-bytes-long-value');
  const app = createApp({ store, vault, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false }, operatorAddresses: [] });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
  const admin = {};
  await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
  await call(base, '/admin/compute-nodes', { method: 'POST', body: { id: 'bulk-1', name: 'Bulk 1', driverType: 'mock' } }, admin);
  await call(base, '/admin/ip-addresses', { method: 'POST', body: { nodeId: 'bulk-1', poolType: 'nat', addresses: '10.20.0.10-10.20.0.13', gateway: '10.20.0.1', prefix: 24 } }, admin);
  const before = (await call(base, '/admin/ip-addresses', {}, admin)).data.data.addresses;
  assert.equal(before.length, 4);
  // One address is in use: the page shows no delete button for it, and the bulk call must leave it alone.
  const inUse = before.find(row => row.ip === '10.20.0.12');
  store.write(db => { db.ipAddresses.find(row => row.id === inUse.id).status = 'allocated'; db.ipAddresses.find(row => row.id === inUse.id).instanceId = 7; });
  // An empty selection is rejected rather than treated as "delete nothing".
  const empty = await call(base, '/admin/ip-addresses/batch-delete', { method: 'POST', body: { ids: [] } }, admin);
  assert.equal(empty.response.status, 400);
  // All four are selected; the one in use is skipped.
  const result = await call(base, '/admin/ip-addresses/batch-delete', { method: 'POST', body: { ids: before.map(row => row.id) } }, admin);
  assert.equal(result.response.status, 200);
  assert.deepEqual({ deleted: result.data.data.deleted, deletedIds: result.data.data.deletedIds, skipped: result.data.data.skipped }, {
    deleted: 3, deletedIds: before.filter(row => row.id !== inUse.id).map(row => row.id), skipped: 1,
  });
  const after = (await call(base, '/admin/ip-addresses', {}, admin)).data.data.addresses;
  assert.deepEqual(after.map(row => row.ip), ['10.20.0.12']);
  assert.equal(after[0].instanceId, 7);
  // No task or infrastructure record remains after a lost gateway restore acknowledgement.
  store.write(db => Object.assign(db.ipAddresses.find(row => row.id === inUse.id), {
    status: 'available', instanceId: null, gatewayReservation: 999,
  }));
  const path = '/admin/ip-addresses/' + inUse.id;
  assert.equal((await call(base, path, { method: 'PATCH', body: { status: 'available' } }, admin)).response.status, 409);
  assert.equal((await call(base, path, { method: 'DELETE' }, admin)).response.status, 409);
  const bulk = await call(base, '/admin/ip-addresses/batch-delete', { method: 'POST', body: { ids: [inUse.id] } }, admin);
  assert.equal(bulk.data.data.deleted, 0);
  const held = (await call(base, '/admin/ip-addresses', {}, admin)).data.data.addresses[0];
  assert.equal(held.status, 'reserved');
  assert.equal(held.canReleaseGateway, false);
  assert.equal((await call(base, path + '/release-gateway', { method: 'POST', body: { reservation: 999 } }, admin)).response.status, 409);
  } finally {
  server.close();
  await rm(root, { recursive: true, force: true });
  }
});

for (const scenario of ['shutdown', 'shutdown-unconfirmed', 'configure', 'configure-response', 'current-config', 'start', 'already-restarted', 'expired', 'suspended']) {
  test(`IPv6 removal safely handles ${scenario} without duplicating refunds`, async () => {
    const inactive = ['expired', 'suspended'].includes(scenario);
    const failure = scenario === 'already-restarted' ? 'configure-response' : inactive ? null : scenario;
    const store = await createTestStore();
    const node = { id: `ipv6-retry-${failure}`, driverType: 'mock', createdAt: new Date().toISOString() };
    const driver = createNodeDriver(node);
    const vmid = '241', identity = `ipv6-retry-${failure}`;
    await driver.create({ vmid, vmIdentity: identity });
    await driver.configure(vmid, {
      net0: 'virtio=AA:BB:CC:DD:EE:01,bridge=vmbr0',
      ipconfig0: 'ip=192.0.2.10/24,gw=192.0.2.1,ip6=2001:db8::10/64,gw6=2001:db8::1',
    });
    await driver.start(vmid);
    store.write(db => {
      const owner = addUser(db, { email: 'ipv6-retry@test.example', name: 'User', password: 'customer-password-123' });
      owner.balance = 1000;
      db.computeNodes.push(node);
      const instance = addRow(db, 'instances', {
        userId: owner.id, kind: 'cloud', status: inactive ? scenario : 'active', name: 'IPv6 retry',
        ...(scenario === 'suspended' && { suspendReason: 'traffic_limit' }),
        expiresAt: new Date(Date.now() + (scenario === 'expired' ? -1 : 1) * 86400000).toISOString(),
        productId: 1, product: { bandwidth: 100, addonPrices: { ipv6: 200 } }, monthlyPrice: 400,
        ipv6Addon: { userId: owner.id, monthlyCents: 200, chargedCents: 200,
          startAt: new Date(Date.now() - 86400000).toISOString(), endAt: new Date(Date.now() + 86400000).toISOString() },
        ipv6: '2001:db8::10', ip: '192.0.2.10', node: node.id, pve: { nodeId: node.id, vmid, identity },
      });
      db.ipAddresses.push(normalizeIpEntry({ nodeId: node.id, poolType: 'ipv6', ip: instance.ipv6,
        status: 'allocated', instanceId: instance.id }));
    });
    const server = createServer(createApp({ store, epay: { options: { enabled: false } }, email: { enabled: false, configured: false } }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`, customer = {};
    const events = [];
    const original = { shutdown: driver.shutdown, configure: driver.configure, start: driver.start };
    let injected = false;
    driver.shutdown = async function (id) {
      events.push('shutdown');
      assert.equal(store.read().instances[0].pendingNetworkChange.restartAfterRemoval, true);
      if (!injected && failure?.startsWith('shutdown')) {
        injected = true;
        if (failure === 'shutdown') throw Error('shutdown failed');
        return { status: 'stopped' }; // The driver response alone cannot confirm shutdown.
      }
      return original.shutdown.call(this, id);
    };
    driver.configure = async function (id, patch) {
      events.push('configure');
      assert.equal((await this.status(id)).status, 'stopped');
      if (!injected && failure?.startsWith('configure')) {
        injected = true;
        if (failure === 'configure-response') await original.configure.call(this, id, patch);
        throw Error('configure failed');
      }
      return original.configure.call(this, id, patch);
    };
    driver.start = async function (id) {
      events.push('start');
      assert.doesNotMatch((await this.config(id)).ipconfig0, /ip6=/);
      if (!injected && failure === 'start') { injected = true; throw Error('start failed'); }
      return original.start.call(this, id);
    };
    if (failure === 'current-config') {
      const before = await driver.config(vmid);
      driver.currentConfig = async () => {
        if (!injected) { injected = true; return before; }
        return driver.config(vmid);
      };
    }
    try {
      await call(base, '/login', { method: 'POST', body: { email: 'ipv6-retry@test.example', password: 'customer-password-123' } }, customer);
      const path = `/instances/${store.read().instances[0].id}/ipv6`;
      let result = await call(base, path, { method: 'DELETE' }, customer);
      if (failure) {
        assert.equal(result.response.status, 502, JSON.stringify(result.data));
        assert.equal(store.read().users[0].balance, 1000);
        assert.equal(store.read().ipAddresses[0].status, 'allocated');
        assert.equal(store.read().instances[0].pendingNetworkChange.restartAfterRemoval, true);
        assert.equal(store.read().instances[0].ipv6, '2001:db8::10');
        if (failure !== 'start') assert.equal(events.includes('start'), false);
        if (scenario === 'already-restarted') await original.start.call(driver, vmid);
        result = await call(base, path, { method: 'DELETE' }, customer);
      }
      assert.equal(result.response.status, 200, JSON.stringify(result.data));
      assert.ok(result.data.data.refundCents > 0);
      assert.equal(result.data.data.restartRequired, false);
      assert.equal(result.data.data.powerStatus, inactive ? 'stopped' : 'running');
      if (inactive) {
        assert.equal(result.data.data.instance.status, scenario);
        assert.equal(store.read().instances[0].status, scenario);
        assert.equal(events.includes('start'), false);
      }
      if (scenario === 'already-restarted') assert.deepEqual(events, ['shutdown', 'configure', 'shutdown', 'start']);
      assert.equal(store.read().instances[0].pendingNetworkChange, undefined);
      assert.equal(store.read().ipAddresses[0].status, 'cooldown');
      assert.equal(store.read().users[0].balance, 1000 + result.data.data.refundCents);
      const eventsBeforeRetry = [...events];
      const balanceBeforeRetry = store.read().users[0].balance;
      const repeated = await call(base, path, { method: 'DELETE' }, customer);
      assert.equal(repeated.response.status, 200, JSON.stringify(repeated.data));
      const { instance: settled, ...resultWithoutInstance } = repeated.data.data;
      assert.ok(settled.ipv6RemovedAt);
      assert.deepEqual(resultWithoutInstance, { removed: [], refundCents: 0, powerStatus: null, restartRequired: false, alreadyRemoved: true });
      assert.deepEqual(events, eventsBeforeRetry);
      assert.equal(store.read().users[0].balance, balanceBeforeRetry);
      assert.equal(store.read().transactions.filter(row => row.type === '退款').length, 1);
      assert.equal((await driver.status(vmid)).status, inactive ? 'stopped' : 'running');
      assert.equal(events[0], 'shutdown');
    } finally {
      Object.assign(driver, original);
      delete driver.currentConfig;
      server.close();
    }
  });
}

// Adding IPv6 splits the plan's total bandwidth across the public-facing interfaces.
test('adding IPv6 splits the plan bandwidth between the existing and the new interface', async () => {
  const store = await createTestStore();
  const node = { id: 'split-node', driverType: 'mock', createdAt: new Date().toISOString() };
  const driver = createNodeDriver(node);
  const vmid = '240';
  const identity = 'split-identity';
  await driver.create({ vmid, vmIdentity: identity });
  await driver.configure(vmid, {
    net0: 'virtio=AA:BB:CC:DD:EE:01,bridge=vmbr0', ipconfig0: 'ip=192.168.9.50/24,gw=192.168.9.1',
    net2: 'virtio=AA:BB:CC:DD:EE:02,bridge=vmbr0,rate=6.25', ipconfig2: 'ip=10.0.0.50/24',
  });
  const app = createApp({ store, epay: { options: { enabled: false } }, email: { enabled: false, configured: false } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const customer = {}, admin = {};
    store.write(db => {
      const owner = addUser(db, { email: 'user@split.test', name: 'User', password: 'customer-password-123' });
      owner.balance = 1000;
      addUser(db, { email: 'admin@split.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
      db.computeNodes.push(node);
      db.nodeNetworkBindings.push(normalizeNetworkBinding({ nodeId: node.id, ipv6Mode: 'pool', ipv6Bridge: 'vmbr1' }));
      db.ipAddresses.push(normalizeIpEntry({ nodeId: node.id, poolType: 'ipv6', ip: '2001:db8::10', gateway: '2001:db8::1', prefix: 64 }));
      addRow(db, 'instances', {
        userId: owner.id, kind: 'cloud', status: 'active', name: 'NAT 100M', expiresAt: new Date(Date.now() + 15 * 86400000).toISOString(),
        productId: 1, product: { name: 'NAT 100M', cpu: 1, memory: 1, disk: 10, bandwidth: 100, networkMode: 'nat', addonPrices: { ipv6: 200 } },
        monthlyPrice: 200,
        ip: '192.168.9.50', networkMode: 'nat', bridge: 'vmbr0', node: node.id, pve: { nodeId: node.id, vmid, identity },
      });
    });
    await call(base, '/login', { method: 'POST', body: { email: 'user@split.test', password: 'customer-password-123' } }, customer);
    const instance = store.read().instances[0];
    const ipPath = `/instances/${instance.id}/ipv6`;
    const notAssigned = await call(base, ipPath, { method: 'DELETE' }, customer);
    assert.equal(notAssigned.response.status, 409);
    assert.equal(notAssigned.data.error.code, 'IPV6_NOT_ASSIGNED');
    const added = await call(base, `/instances/${instance.id}/ipv6`, { method: 'POST', body: { count: 1 } }, customer);
    assert.equal(added.response.status, 200, JSON.stringify(added.data));
    assert.equal(added.data.data.instance.dualNic, true);
    assert.equal(added.data.data.chargedCents, 100);
    assert.equal(added.data.data.powerStatus, 'stopped');
    const vmConfig = await driver.config(vmid);
    assert.match(vmConfig.net0, /(?:^|,)rate=6\.25(?:,|$)/, 'the existing interface is lowered to half: ' + vmConfig.net0);
    assert.match(vmConfig.net1, /bridge=vmbr1/);
    assert.match(vmConfig.net1, /(?:^|,)rate=6\.25(?:,|$)/, 'the new interface gets half: ' + vmConfig.net1);
    assert.equal(vmConfig.net2, 'virtio=AA:BB:CC:DD:EE:02,bridge=vmbr0');
    const path = `/instances/${instance.id}/network-bandwidth`;
    const before = await call(base, path, {}, customer);
    assert.deepEqual(before.data.data.nics.map(nic => nic.bandwidthMbps), [50, 50]);
    const excess = await call(base, path, { method: 'PATCH', body: { allocation: { net0: 60, net1: 45 } } }, customer);
    assert.equal(excess.response.status, 400);
    assert.deepEqual(await driver.config(vmid), vmConfig);
    const privateAllocation = await call(base, path, { method: 'PATCH', body: { allocation: { net0: 40, net1: 40, net2: 20 } } }, customer);
    assert.equal(privateAllocation.response.status, 400);
    const invalid = await call(base, path, { method: 'PATCH', body: { allocation: { net0: 100, net1: 0 } } }, customer);
    assert.equal(invalid.response.status, 400);
    assert.deepEqual(await driver.config(vmid), vmConfig);
    await driver.configure(vmid, { net2: vmConfig.net2 + ',rate=6.25' });
    const allocation = { net0: 60.125, net1: 30.5 };
    const changed = await call(base, path, { method: 'PATCH', body: { allocation } }, customer);
    assert.equal(changed.response.status, 200, JSON.stringify(changed.data));
    assert.deepEqual(store.read().instances[0].nicBandwidthAllocation, allocation);
    const updated = await driver.config(vmid);
    assert.match(updated.net0, /rate=7\.515625$/);
    assert.match(updated.net1, /rate=3\.8125$/);
    assert.equal(updated.net2, vmConfig.net2);
    assert.deepEqual((await call(base, path, {}, customer)).data.data.nics, [
      { slot: 'net0', bandwidthMbps: 60.125, currentMbps: 60.125 },
      { slot: 'net1', bandwidthMbps: 30.5, currentMbps: 30.5 },
    ]);
    store.write(db => Object.assign(db.instances[0], { trafficLimitBytes: 100, trafficUsedBytes: 100 }));
    const cappedAllocation = { net0: 80, net1: 20 };
    assert.equal((await call(base, path, { method: 'PATCH', body: { allocation: cappedAllocation } }, customer)).response.status, 200);
    const capped = (await call(base, path, {}, customer)).data.data.nics;
    assert.deepEqual(capped.map(nic => nic.bandwidthMbps), [80, 20]);
    assert.ok(capped.reduce((sum, nic) => sum + nic.currentMbps, 0) <= 5);
    assert.deepEqual(store.read().instances[0].nicBandwidthAllocation, cappedAllocation);
    store.write(db => { db.instances[0].trafficUsedBytes = 0; });
    await call(base, path, { method: 'PATCH', body: { allocation } }, customer);
    await driver.createSnapshot(vmid, { name: 'before-ipv6-removal' });
    await driver.start(vmid);
    const beforeBlockedRemoval = await driver.config(vmid);
    for (const [field, value, code] of [
      ['status', 'deleted', 'IPV6_REMOVAL_UNAVAILABLE'],
      ['lifecycleAction', 'suspend_traffic', 'INSTANCE_LIFECYCLE_PENDING'],
      ['pendingBillingChange', { orderId: 123 }, 'INSTANCE_BILLING_PENDING'],
      ['pendingNetworkChange', { operation: 'assign-ipv4' }, 'NETWORK_CHANGE_PENDING'],
    ]) {
      store.write(db => { db.instances[0][field] = value; });
      const blocked = await call(base, ipPath, { method: 'DELETE' }, customer);
      assert.equal(blocked.response.status, 409, JSON.stringify(blocked.data));
      assert.equal(blocked.data.error.code, code);
      store.write(db => {
        if (field === 'status') db.instances[0].status = 'active';
        else delete db.instances[0][field];
      });
    }
    assert.deepEqual(await driver.config(vmid), beforeBlockedRemoval);
    assert.equal((await driver.status(vmid)).status, 'running');
    assert.equal(store.read().transactions.filter(row => row.type === '退款').length, 0);
    const removed = await call(base, `/instances/${instance.id}/ipv6`, { method: 'DELETE' }, customer);
    assert.equal(removed.response.status, 200, JSON.stringify(removed.data));
    assert.equal(removed.data.data.powerStatus, 'running');
    assert.equal(removed.data.data.restartRequired, false);
    assert.equal((await driver.status(vmid)).status, 'running');
    assert.equal(store.read().instances[0].status, 'running');
    assert.equal(removed.data.data.refundCents, 99);
    assert.equal(store.read().instances[0].monthlyPrice, 200);
    assert.equal(store.read().instances[0].ipv6, '');
    assert.ok(!store.read().instances[0].ipv6Addresses);
    assert.equal(store.read().ipAddresses.find(row => row.ip === '2001:db8::10').status, 'cooldown');
    const afterRemoval = await driver.config(vmid);
    assert.equal(afterRemoval.net1, undefined);
    assert.match(afterRemoval.net0, /rate=12\.5(?:,|$)/);
    assert.equal(afterRemoval.net2, 'virtio=AA:BB:CC:DD:EE:02,bridge=vmbr0');
    assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, 999);
    const oldSnapshot = await call(base, `/instances/${instance.id}/snapshots/before-ipv6-removal/rollback`,
      { method: 'POST', body: {} }, customer);
    assert.equal(oldSnapshot.data.error?.code, 'RESTORE_IPV6_REMOVED');
    await call(base, '/login', { method: 'POST', body: { email: 'admin@split.test', password: 'admin-password-123' } }, admin);
    store.write(db => db.ipAddresses.push(normalizeIpEntry({
      nodeId: node.id, poolType: 'ipv6', ip: '2001:db8::11', gateway: '2001:db8::1', prefix: 64,
    })));
    const readded = await call(base, `/instances/${instance.id}/ipv6`, { method: 'POST', body: { count: 1 } }, customer);
    assert.equal(readded.response.status, 200, JSON.stringify(readded.data));
    // Older records can have an allocated address without a duplicate address in the instance ledger.
    store.write(db => {
      db.instances[0].ipv6 = '';
      delete db.instances[0].ipv6Addresses;
    });
    const details = await call(base, `/instances/${instance.id}`, {}, customer);
    assert.equal(details.data.data.capabilities.removeIpv6, true);
    const ledger = await call(base, '/admin/instances', {}, admin);
    assert.equal(ledger.data.data.find(row => row.id === instance.id).canRemoveIpv6, true);
    const dualConfig = await driver.config(vmid);
    await driver.configure(vmid, {
      delete: 'net1,ipconfig1', net0: afterRemoval.net0, ipconfig0: `${dualConfig.ipconfig0},${dualConfig.ipconfig1}`,
    });
    await driver.stop(vmid);
    const adminRemoval = await call(base, `/admin/instances/${instance.id}/ipv6`, { method: 'DELETE' }, admin);
    assert.equal(adminRemoval.response.status, 200, JSON.stringify(adminRemoval.data));
    assert.equal(adminRemoval.data.data.removed[0], '2001:db8::11');
    assert.equal(adminRemoval.data.data.powerStatus, 'stopped');
    assert.equal(adminRemoval.data.data.restartRequired, false);
    assert.equal((await driver.status(vmid)).status, 'stopped');
    assert.equal((await driver.config(vmid)).ipconfig0, afterRemoval.ipconfig0);
    const lastRefund = store.read().transactions.find(row => row.type === '退款');
    assert.equal(lastRefund.userId, instance.userId);
    assert.notEqual(lastRefund.actorId, instance.userId);
    const repeated = await call(base, `/admin/instances/${instance.id}/ipv6`, { method: 'DELETE' }, admin);
    assert.equal(repeated.response.status, 200);
    assert.equal(repeated.data.data.alreadyRemoved, true);
    assert.equal(repeated.data.data.refundCents, 0);
    assert.equal(store.read().transactions.filter(row => row.type === '退款').length, 2);
    const oldRoute = await call(base, '/admin/instances/' + instance.id, { method: 'PATCH', body: { bandwidth: 81 } }, admin);
    assert.equal(oldRoute.response.status, 400);
    assert.equal(store.read().instances[0].product.bandwidth, 100);
  } finally {
    server.close();
  }
});
