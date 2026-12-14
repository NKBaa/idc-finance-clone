import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { runLifecycle, processLifecycleActions } from '../src/lifecycle.mjs';
import { runAutoRenew } from '../src/auto-renew.mjs';
import { returnInstanceStock } from '../src/refunds.mjs';
import { nodeCapacity } from '../src/capacity.mjs';
import { migrate } from '../src/db/migrate.mjs';
import { syncRelationalState } from '../src/db/relational-mirror.mjs';
import { fileURLToPath } from 'node:url';
import { createTestStore } from './test-store.mjs';

async function request(base, path, session, method = 'GET', body, expected = 200) {
  const response = await fetch(base + '/api/v1' + path, {
    method, headers: { ...(session.cookie && { cookie: session.cookie }), ...(session.csrf && { 'x-csrf-token': session.csrf }),
      ...(body !== undefined && { 'content-type': 'application/json' }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const payload = await response.json();
  assert.equal(response.status, expected, method + ' ' + path + ': ' + JSON.stringify(payload));
  if (payload.data?.csrf) session.csrf = payload.data.csrf;
  if (response.headers.get('set-cookie')) session.cookie = response.headers.get('set-cookie').split(';')[0];
  return payload.data;
}

test('revoking purchased VM ownership preserves the VM and billing, removes access, and permits safe reclaim', async t => {
  const store = await createTestStore();
  await migrate(store.database, { directory: fileURLToPath(new URL('../src/db/migrations/sqlite/', import.meta.url)), driver: 'sqlite' });
  const ids = store.write(db => {
    const admin = addUser(db, { email: 'admin@unclaim.test', name: 'Admin', password: 'unclaim-password-123', role: 'admin' });
    const owner = addUser(db, { email: 'owner@unclaim.test', name: 'Owner', password: 'unclaim-password-123', balance: 5000 });
    owner.balance = 5000;
    const recipient = addUser(db, { email: 'new@unclaim.test', name: 'New', password: 'unclaim-password-123' });
    const peerAdmin = addUser(db, { email: 'peer@unclaim.test', name: 'Peer admin', password: 'unclaim-password-123', role: 'admin' });
    db.computeNodes.push({ id: 'direct', name: 'Direct', driverType: 'mock', capacity: { cpuBase: 20, memMbBase: 20000, diskGbBase: 500 } });
    const product = addRow(db, 'products', { name: 'Plan', kind: 'cloud', cpu: 2, memory: 2, disk: 20, bandwidth: 100, traffic: 100, monthlyPrice: 1000, stock: 4 });
    const order = addRow(db, 'orders', { userId: owner.id, productId: product.id, product, type: '新订单', status: 'fulfilled',
      payment: '钱包', total: 1000, months: 1, quantity: 1, instanceIds: [] });
    const instance = addRow(db, 'instances', { userId: owner.id, orderId: order.id, productId: product.id, product,
      name: 'Purchased', kind: 'cloud', status: 'active', node: 'direct', networkMode: 'nat', ip: '192.168.9.10', ipv4: '192.168.9.10',
      ipv6: '2001:db8::10', ipv4Addresses: ['192.168.9.10'], ipv6Addresses: ['2001:db8::10'],
      pve: { nodeId: 'direct', node: 'pve', vmid: '120', identity: 'original-vm-identity' },
      autoRenew: true, autoTrafficPurchase: true, initialPasswordEnc: 'old-secret', deletionLocked: true,
      image: 'Debian 13', spec: { cpu: 2, memory: 2, disk: 20, bandwidth: 100 }, options: { dataDisk: 100 },
      expiresAt: new Date(Date.now() + 86400000).toISOString() });
    const group = addRow(db, 'groups', { userId: owner.id, name: 'Firewall', rules: [{ direction: 'in', action: 'ACCEPT', protocol: 'tcp', port: '22' }] });
    instance.securityGroupId = group.id;
    order.instanceIds = [instance.id];
    const peerInstance = addRow(db, 'instances', { userId: peerAdmin.id, name: 'Peer VM', kind: 'cloud', status: 'active', pve: { nodeId: 'direct', vmid: '121' } });
    const transfer = addRow(db, 'transfers', { userId: owner.id, recipientId: recipient.id, instanceId: instance.id, status: 'pending' });
    const ipChange = addRow(db, 'ipChanges', { userId: owner.id, instanceId: instance.id, orderId: order.id, status: 'pending' });
    db.ipAddresses.push({ id: 'nat-address', nodeId: 'direct', poolType: 'nat', ip: instance.ip, status: 'allocated', instanceId: instance.id, orderId: order.id },
      { id: 'ipv6-address', nodeId: 'direct', poolType: 'ipv6', ip: instance.ipv6, status: 'allocated', instanceId: instance.id, orderId: order.id });
    db.natRules.push({ id: 'retained-nat', nodeId: 'direct', instanceId: instance.id, userId: owner.id,
      publicIp: '203.0.113.10', publicPort: 22001, privateIp: instance.ip, privatePort: 22, protocol: 'tcp', wanInterface: 'wan1', automaticSsh: true, status: 'active' });
    addRow(db, 'instanceBackups', { instanceId: instance.id, userId: owner.id, name: 'backup', status: 'completed', vmIdentity: instance.pve.identity });
    addRow(db, 'instanceSnapshots', { instanceId: instance.id, userId: owner.id, snapName: 'snapshot' });
    return { admin: admin.id, owner: owner.id, recipient: recipient.id, peerAdmin: peerAdmin.id, instance: instance.id, order: order.id, product: product.id,
      transfer: transfer.id, ipChange: ipChange.id, peerInstance: peerInstance.id };
  });
  const config = { description: 'idc-instance:original-vm-identity', cores: 2, memory: 2048, scsi0: 'local:vm-120-disk-0,size=20G',
    scsi1: 'local:vm-120-disk-1,size=100G',
    net0: 'virtio=AA:BB:CC:DD:EE:01,bridge=vmbr0,rate=12.5', ipconfig0: 'ip=192.168.9.10/24,gw=192.168.9.1' };
  const mutations = [];
  const directPve = { nodeName: 'pve', config: async () => ({ ...config }),
    listVms: async () => [{ vmid: '120', node: 'pve', name: 'Purchased', status: 'running' }],
    status: async () => ({ status: 'running' }), configure: async (_id, patch) => { mutations.push(patch); Object.assign(config, patch); },
    stop: async () => { mutations.push('stop'); }, destroy: async () => { mutations.push('destroy'); } };
  const app = createApp({ store, directPve, bootstrapAdmin: false, epay: { options: { enabled: false } }, email: { enabled: false, configured: false } });
  const server = createServer(app);
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const admin = {}, owner = {}, recipient = {};
  for (const [session, email] of [[admin, 'admin'], [owner, 'owner'], [recipient, 'new']]) {
    await request(base, '/login', session, 'POST', { email: email + '@unclaim.test', password: 'unclaim-password-123' });
  }
  const path = `/admin/users/${ids.owner}/instances/${ids.instance}/unclaim`;
  await request(base, path, owner, 'POST', {}, 403);
  await request(base, path, { cookie: admin.cookie }, 'POST', {}, 403);
  const peerPath = `/admin/users/${ids.peerAdmin}/instances/${ids.peerInstance}/unclaim`;
  assert.deepEqual(await request(base, peerPath, admin, 'POST', {}), { instanceId: ids.peerInstance, previousOwnerId: ids.peerAdmin });
  for (const [field, value] of [['pendingBillingChange', {}], ['pendingNetworkChange', {}], ['lifecycleAction', 'stop'], ['rescuePlan', {}]]) {
    store.write(db => { db.instances.find(row => row.id === ids.instance)[field] = value; });
    await request(base, path, admin, 'POST', {}, 409);
    store.write(db => { delete db.instances.find(row => row.id === ids.instance)[field]; });
  }
  for (const type of ['snapshot_create', 'backup_create', 'instance_nat_sync']) {
    store.write(db => db.asyncJobs.push({ id: 900, type, targetType: 'instance', targetId: String(ids.instance), payload: { instanceId: ids.instance }, status: 'pending' }));
    await request(base, path, admin, 'POST', {}, 409);
    store.write(db => { db.asyncJobs = []; });
  }
  for (const pending of [{ status: 'unpaid', instanceIds: [ids.instance] }, { status: 'fulfilled', refundStatus: 'processing', refundPlan: { instanceIds: [ids.instance] } }]) {
    const pendingId = store.write(db => addRow(db, 'orders', { userId: ids.owner, ...pending })).id;
    await request(base, path, admin, 'POST', {}, 409);
    store.write(db => { db.orders = db.orders.filter(order => order.id !== pendingId); });
  }
  let closed = 0;
  const token = app.vncBroker.issue({ userId: ids.owner, instanceId: ids.instance });
  const adminToken = app.vncBroker.issue({ userId: ids.admin, instanceId: ids.instance });
  app.vncBroker.track({ userId: ids.owner, instanceId: ids.instance }, { once() {}, terminate() { closed++; } }, { terminate() { closed++; } });
  const originalConfig = structuredClone(config);
  const before = store.read();
  assert.deepEqual(await request(base, path, admin, 'POST', {}), { instanceId: ids.instance, previousOwnerId: ids.owner });
  const after = store.read();
  const detached = after.instances.find(row => row.id === ids.instance);
  assert.equal(detached.userId, null);
  assert.equal(detached.status, 'unclaimed');
  assert.equal(detached.autoRenew, false);
  assert.equal(detached.autoTrafficPurchase, false);
  assert.equal(detached.deletionLocked, true);
  for (const field of ['orders', 'transactions', 'products', 'ipAddresses', 'instanceSnapshots', 'instanceBackups']) assert.deepEqual(after[field], before[field], field);
  assert.equal(after.users.find(row => row.id === ids.owner).balance, 5000);
  assert.equal(after.natRules[0].userId, null);
  assert.equal(after.transfers.find(row => row.id === ids.transfer).status, 'cancelled');
  assert.equal(after.ipChanges.find(row => row.id === ids.ipChange).status, 'cancelled');
  assert.equal(app.vncBroker.get(token), null);
  assert.ok(app.vncBroker.get(adminToken));
  assert.equal(closed, 2);
  assert.deepEqual(config, originalConfig);
  assert.deepEqual(mutations, []);
  assert.equal((await request(base, '/instances', owner)).length, 0);
  assert.equal((await request(base, '/admin/users/' + ids.owner + '/instances', admin)).instances.length, 0);
  assert.ok(!(await request(base, '/admin/instances', admin)).some(row => row.id === ids.instance));
  for (const suffix of ['', '/credentials', '/nat-rules', '/backups', '/snapshots']) await request(base, '/instances/' + ids.instance + suffix, owner, 'GET', undefined, 404);
  await request(base, '/instances/' + ids.instance + '/power', owner, 'POST', { action: 'stop' }, 404);
  await request(base, '/instances/' + ids.instance + '/vnc', owner, 'POST', {}, 404);
  assert.equal((await request(base, '/orders/' + ids.order, owner)).canRefundToWallet, false);
  const unclaimed = (await request(base, '/admin/pve/inventory', admin)).vms[0];
  assert.equal(unclaimed.instanceId, null);
  assert.equal(unclaimed.userId, null);
  assert.equal(unclaimed.canRevokeOwnership, false);
  assert.equal(unclaimed.ip, detached.ip);
  assert.equal(unclaimed.deletionLocked, true);
  assert.equal(unclaimed.deletionLockTargetId, ids.instance);
  const raw = await request(base, '/admin/pve/vms/direct/120', admin);
  assert.equal(raw.instance, null);
  assert.equal(raw.natRules.length, 1);
  assert.equal((await request(base, '/admin/pve/claim-options?nodeId=direct&vmid=120', admin)).reclaiming, true);
  const future = Date.now() + 100 * 86400000;
  runLifecycle(store, { currentTime: future });
  runAutoRenew(store, { currentTime: future });
  await processLifecycleActions(store, { directPve });
  assert.equal(store.read().instances.find(row => row.id === ids.instance).status, 'unclaimed');
  assert.deepEqual(mutations, []);
  await syncRelationalState(store.database, store.read());
  assert.deepEqual(await store.database.get('SELECT user_id, order_id, status FROM instances WHERE id = ?', [ids.instance]),
    { user_id: null, order_id: ids.order, status: 'unclaimed' });
  assert.deepEqual(await store.database.all('PRAGMA foreign_key_check'), []);
  const claim = { nodeId: 'direct', vmid: '120', userId: ids.recipient };
  config.description = 'idc-instance:someone-else';
  await request(base, '/admin/pve/claim', admin, 'POST', claim, 409);
  config.description = originalConfig.description;
  await request(base, '/admin/pve/claim', admin, 'POST', { ...claim, ip: '192.168.9.11' }, 409);
  const result = await request(base, '/admin/pve/claim', admin, 'POST', claim);
  const reclaimed = store.read().instances.find(row => row.id === result.instance.id);
  assert.equal(reclaimed.userId, ids.recipient);
  assert.equal(reclaimed.pve.identity, 'original-vm-identity');
  assert.equal(reclaimed.deletionLocked, true);
  assert.equal(reclaimed.sshEndpoint, '203.0.113.10:22001');
  assert.equal(reclaimed.initialPasswordEnc, undefined);
  assert.equal(reclaimed.image, 'Debian 13');
  assert.equal(reclaimed.spec.bandwidth, 100);
  assert.equal(reclaimed.options.dataDisk, 100);
  assert.equal(reclaimed.pve.dataDiskSlot, 'scsi1');
  const oldGroup = before.groups.find(row => row.id === detached.securityGroupId);
  const newGroup = store.read().groups.find(row => row.id === reclaimed.securityGroupId);
  assert.notEqual(newGroup.id, oldGroup.id);
  assert.equal(newGroup.userId, ids.recipient);
  assert.deepEqual(newGroup.rules, oldGroup.rules);
  assert.deepEqual(store.read().groups.find(row => row.id === oldGroup.id), oldGroup);
  assert.equal((await request(base, '/instances/' + reclaimed.id + '/backups', recipient)).backups.length, 1);
  assert.deepEqual(mutations, []);
  for (const field of ['ipAddresses', 'natRules', 'instanceSnapshots', 'instanceBackups']) {
    assert.ok(store.read()[field].every(row => row.instanceId === reclaimed.id), field);
  }
  assert.equal(store.read().instanceBackups[0].vmIdentity, reclaimed.pve.identity);
  assert.deepEqual(store.read().orders, before.orders);
  assert.equal(store.read().instances.find(row => row.id === ids.instance).pve, undefined);
  assert.equal(nodeCapacity(store.read(), 'direct').used.cpu, 2);
  await syncRelationalState(store.database, store.read());
  assert.deepEqual(await store.database.all('PRAGMA foreign_key_check'), []);
  const stock = store.read().products[0].stock;
  store.write(db => {
    const row = db.instances.find(row => row.id === reclaimed.id);
    row.status = 'deleted';
    returnInstanceStock(db, row);
    returnInstanceStock(db, row);
    returnInstanceStock(db, db.instances.find(row => row.id === ids.instance));
  });
  assert.equal(store.read().products[0].stock, stock + 1);
});

test('revoking a manual claim keeps its protection editable and permits later physical deletion', async t => {
  const store = await createTestStore();
  const ids = store.write(db => {
    const admin = addUser(db, { name: 'Admin', email: 'admin@manual.test', role: 'admin', password: 'manual-password-123' });
    const owner = addUser(db, { name: 'Owner', email: 'owner@manual.test', password: 'manual-password-123' });
    return { admin: admin.id, owner: owner.id };
  });
  const config = { cores: 1, memory: 1024, scsi0: 'local:vm-130-disk-0,size=10G' };
  const destroyed = [];
  const directPve = { nodeName: 'pve', config: async () => ({ ...config }), configure: async (_vmid, patch) => Object.assign(config, patch),
    listVms: async () => [{ vmid: '130', node: 'pve', status: 'stopped', name: 'Manual' }],
    status: async () => ({ status: 'stopped' }), destroy: async vmid => destroyed.push(vmid) };
  const app = createApp({ store, directPve, bootstrapAdmin: false, epay: { options: { enabled: false } }, email: { enabled: false, configured: false } });
  const server = createServer(app);
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const admin = {};
  await request(base, '/login', admin, 'POST', { email: 'admin@manual.test', password: 'manual-password-123' });
  const { instance } = await request(base, '/admin/pve/claim', admin, 'POST', { nodeId: 'direct', vmid: '130', userId: ids.owner, deletionLocked: true });
  const before = structuredClone(config);
  await request(base, `/admin/users/${ids.owner}/instances/${instance.id}/unclaim`, admin, 'POST', {});
  assert.deepEqual(config, before);
  await request(base, '/admin/pve/vms/direct/130', admin, 'DELETE', undefined, 409);
  await request(base, '/admin/instances/' + instance.id, admin, 'PATCH', { name: 'Invalid mutation' }, 400);
  await request(base, '/admin/instances/' + instance.id, admin, 'PATCH', { deletionLocked: false });
  await request(base, '/admin/pve/vms/direct/130', admin, 'DELETE');
  assert.deepEqual(destroyed, ['130']);
  assert.equal(store.read().instances.find(row => row.id === instance.id).status, 'deleted');
  assert.equal(store.read().orders.length, 0);
});
