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

async function request(base, path, state, method = 'GET', body, expected = 200) {
  const headers = { ...(state.cookie ? { cookie: state.cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const payload = await response.json();
  if (response.status !== expected) throw new Error(method + ' ' + path + ': ' + response.status + ' ' + JSON.stringify(payload));
  if (payload.data?.csrf) state.csrf = payload.data.csrf;
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  return payload.data;
}

test('admin can inspect and edit a user VM and cannot directly transfer an unverified binding', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-admin-user-vms-'));
  const store = await createTestStore();
  let ids;
  store.write(db => {
    addUser(db, { email: 'admin@vm.test', name: '运营管理员', password: 'admin-password-123', role: 'admin' });
    const oldOwner = addUser(db, { email: 'old@vm.test', name: '原账户', password: 'old-owner-password-123' });
    const recipient = addUser(db, { email: 'new@vm.test', name: '新账户', password: 'new-owner-password-123' });
    const disabled = addUser(db, { email: 'disabled@vm.test', name: '禁用账户', password: 'disabled-owner-password-123' });
    disabled.disabled = true;
    const peerAdmin = addUser(db, { email: 'peer@vm.test', name: '另一位管理员', password: 'peer-admin-password-123', role: 'admin' });
    const group = addRow(db, 'groups', { userId: oldOwner.id, name: '来源防火墙', rules: [{ direction: 'in', protocol: 'tcp', port: '22', source: 'any', action: 'allow' }] });
    const otherGroup = addRow(db, 'groups', { userId: disabled.id, name: '其他账户防火墙', rules: [] });
    const instance = addRow(db, 'instances', {
      userId: oldOwner.id, kind: 'cloud', status: 'active', name: '待转移实例', remark: '', expiresAt: '2099-01-01T00:00:00.000Z',
      productId: 10, product: { name: '测试套餐', cpu: 2, memory: 4, disk: 50, bandwidth: 100 },
      ip: '192.0.2.11', node: 'direct', pve: { nodeId: 'direct', node: 'pve-a', vmid: '120' },
      autoRenew: true, autoTrafficPurchase: true, securityGroupId: group.id, initialPasswordEnc: 'never-leak-this-secret',
    });
    const otherInstance = addRow(db, 'instances', {
      userId: oldOwner.id, kind: 'cloud', status: 'active', name: '另一个实例', expiresAt: '2099-01-01T00:00:00.000Z',
      product: { cpu: 1, memory: 1, disk: 10, bandwidth: 50 }, securityGroupId: group.id,
    });
    instance.orderId = 800;
    db.orders.push({ id: 800, userId: oldOwner.id, instanceIds: [instance.id], status: 'fulfilled' });
    const archived = addRow(db, 'instances', {
      userId: oldOwner.id, name: '已删除虚拟机', kind: 'cloud', status: 'deleted',
      pve: { nodeId: 'direct', vmid: '122' },
    });
    const archivedTicket = addRow(db, 'tickets', { userId: oldOwner.id, instanceId: archived.id, title: '历史工单' });
    addRow(db, 'instances', { userId: oldOwner.id, name: '物理服务器', kind: 'dedicated', status: 'active' });
    const peerInstance = addRow(db, 'instances', { userId: peerAdmin.id, name: '管理员实例', kind: 'cloud', status: 'active', pve: { nodeId: 'direct', vmid: '121' } });
    const peerArchive = addRow(db, 'instances', { userId: peerAdmin.id, name: '管理员的已删除实例', kind: 'cloud', status: 'deleted' });
    db.infraVms.push({ id: 'router', nodeId: 'direct', vmid: '123', name: '基础设施', role: 'router', protected: true });
    db.natRules.push({ id: 'nat-1', instanceId: instance.id, userId: oldOwner.id, nodeId: 'direct', publicPort: 22001 });
    db.instanceSnapshots.push({ id: 901, instanceId: instance.id, userId: oldOwner.id, snapName: 'before-transfer' });
    db.instanceBackups.push({ id: 902, instanceId: instance.id, userId: oldOwner.id, name: 'backup-before-transfer', status: 'completed', storageMode: 'cloud' });
    const ipChange = addRow(db, 'ipChanges', { userId: oldOwner.id, instanceId: instance.id, orderId: 800, status: 'pending', requestId: 'transfer-ip-request-1' });
    ids = { oldOwner: oldOwner.id, recipient: recipient.id, disabled: disabled.id, peerAdmin: peerAdmin.id, group: group.id, otherGroup: otherGroup.id, instance: instance.id, otherInstance: otherInstance.id, ipChange: ipChange.id,
      archived: archived.id, archivedTicket: archivedTicket.id, peerInstance: peerInstance.id, peerArchive: peerArchive.id };
  });
  let firewallFailure = true;
  const directPve = { nodeName: 'pve-a', firewallRules: async () => [], setFirewallOptions: async () => {},
    destroy: async () => assert.fail('removing an archived record must never destroy a PVE VM'),
    addFirewallRule: async () => { if (firewallFailure) throw new Error('node offline'); }, listVms: async () => [
    { vmid: '120', name: '待转移实例' },
    { vmid: '121', name: '管理员实例' },
    { vmid: '122', name: '未认领虚拟机' },
    { vmid: '123', name: '基础设施' },
    { vmid: '124', name: '系统模板', template: true },
  ] };
  const app = createApp({ store, directPve, bootstrapAdmin: false, epay: { options: { enabled: false } }, email: { enabled: false, configured: false } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const admin = {}, oldOwner = {}, recipient = {};
    await request(base, '/login', admin, 'POST', { email: 'admin@vm.test', password: 'admin-password-123' });
    await request(base, '/login', oldOwner, 'POST', { email: 'old@vm.test', password: 'old-owner-password-123' });
    await request(base, '/login', recipient, 'POST', { email: 'new@vm.test', password: 'new-owner-password-123' });

    const ledger = await request(base, '/admin/instances', admin);
    assert.equal(ledger.find(row => row.id === ids.archived).canRemoveRecord, true);
    assert.equal(ledger.find(row => row.id === ids.peerArchive).canRemoveRecord, true);
    assert.equal(ledger.find(row => row.id === ids.instance).canRemoveRecord, false);
    assert.ok((await request(base, '/instances', oldOwner)).some(row => row.id === ids.archived));
    const customerArchivePath = `/instances/${ids.archived}`;
    assert.equal((await request(base, customerArchivePath, oldOwner)).status, 'deleted');
    const archivePath = `/admin/instances/${ids.archived}`;
    await request(base, archivePath, oldOwner, 'DELETE', undefined, 403);
    await request(base, archivePath, { cookie: admin.cookie }, 'DELETE', undefined, 403);
    assert.deepEqual(await request(base, `/admin/instances/${ids.peerArchive}`, admin, 'DELETE'), { id: ids.peerArchive });
    await request(base, `/admin/instances/${ids.instance}`, admin, 'DELETE', undefined, 409);
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.deepEqual(await request(base, archivePath, admin, 'DELETE'), { id: ids.archived });
    }
    assert.ok(!(await request(base, '/admin/instances', admin)).some(row => row.id === ids.archived));
    assert.ok(!(await request(base, '/instances', oldOwner)).some(row => row.id === ids.archived));
    assert.ok(!(await request(base, '/dashboard', oldOwner)).instances.some(row => row.id === ids.archived));
    await request(base, customerArchivePath, oldOwner, 'GET', undefined, 404);
    await request(base, customerArchivePath, admin, 'GET', undefined, 404);
    await request(base, `/admin/users/${ids.oldOwner}${customerArchivePath}`, admin, 'GET', undefined, 404);
    assert.equal((await request(base, `/tickets/${ids.archivedTicket}`, oldOwner)).instanceId, ids.archived);
    assert.equal(store.read().instances.find(row => row.id === ids.archived).status, 'deleted');
    assert.equal((await request(base, '/admin/audit', admin)).filter(row => row.instanceId === ids.archived).length, 1);

    const listedUsers = await request(base, '/admin/users', admin);
    assert.equal(listedUsers.find(row => row.id === ids.oldOwner).vmCount, 2);
    assert.equal('transferCode' in listedUsers.find(row => row.id === ids.oldOwner), false);
    const listing = await request(base, '/admin/users/' + ids.oldOwner + '/instances', admin);
    assert.equal(listing.owner.id, ids.oldOwner);
    assert.equal(listing.instances.length, 2);
    assert.equal(listing.instances.find(row => row.id === ids.instance).vmid, '120');
    assert.equal(JSON.stringify(listing).includes('never-leak-this-secret'), false);
    const detail = await request(base, '/admin/users/' + ids.oldOwner + '/instances/' + ids.instance, admin);
    assert.equal(detail.name, '待转移实例');
    assert.equal('initialPasswordEnc' in detail, false);
    assert.equal((await request(base, '/instances/' + ids.instance, oldOwner)).orderAccessible, true);
    const groupPath = '/instances/' + ids.instance + '/security-group';
    assert.deepEqual(await request(base, groupPath + 's', admin), [{ id: ids.group, name: '来源防火墙' }]);
    await request(base, groupPath + 's', recipient, 'GET', undefined, 404);
    await request(base, groupPath, admin, 'POST', { groupId: ids.otherGroup }, 404);
    const failedBind = await request(base, groupPath, admin, 'POST', { groupId: ids.group });
    assert.equal(failedBind.firewallSyncStatus, 'failed');
    assert.equal(store.read().instances.find(row => row.id === ids.instance).firewallSyncStatus, 'failed');
    firewallFailure = false;
    const synced = await request(base, '/instances/' + ids.instance + '/firewall/sync', admin, 'POST', {});
    assert.equal(synced.firewallSyncStatus, 'synced');
    await request(base, '/admin/users/' + ids.recipient + '/instances/' + ids.instance, admin, 'GET', undefined, 409);

    await request(base, '/admin/users/' + ids.oldOwner + '/instances/' + ids.instance, admin, 'PATCH', {
      name: '已编辑名称', remark: '管理员备注', ip: '192.0.2.21', maxNatRules: 0, maxSnapshots: 4, maxBackups: 2,
    });
    const scopedPath = `/admin/users/${ids.oldOwner}/instances/${ids.instance}`;
    for (const [path, quota, limit] of [
      [`/admin/instances/${ids.instance}`, 'maxNatRules', 0],
      [scopedPath, 'maxSnapshots', 4],
      [scopedPath, 'maxBackups', 2],
    ]) {
      await request(base, path, admin, 'PATCH', { name: '不应保存', [quota]: null }, 409);
      const row = store.read().instances.find(row => row.id === ids.instance);
      assert.equal(row.name, '已编辑名称');
      assert.equal(row[quota], limit);
    }
    store.write(db => { db.instances.find(row => row.id === ids.instance).product.maxSnapshots = 0; });
    assert.equal((await request(base, scopedPath, admin, 'PATCH', { maxSnapshots: null })).maxSnapshots, undefined);
    assert.equal(store.read().instances.find(row => row.id === ids.instance).maxSnapshots, undefined);
    await request(base, '/admin/users/' + ids.oldOwner + '/instances/' + ids.instance, admin, 'PATCH', { ip: 'not-an-ip' }, 400);

    const { vms } = await request(base, '/admin/pve/inventory', admin);
    const vm = vms.find(row => row.vmid === '120');
    assert.equal(vm.canReassignUser, false);
    assert.equal(vm.userId, ids.oldOwner);
    assert.equal(vm.instanceId, ids.instance);
    assert.ok(vms.filter(row => row.vmid !== '120').every(row => row.canReassignUser === false));
    const transferPath = '/admin/users/' + vm.userId + '/instances/' + vm.instanceId + '/transfer';
    await request(base, transferPath, oldOwner, 'POST', { recipientId: ids.recipient }, 403);
    await request(base, transferPath, { cookie: admin.cookie }, 'POST', { recipientId: ids.recipient }, 403);
    await request(base, transferPath, admin, 'POST', { recipientId: ids.disabled }, 409);
    await request(base, transferPath, admin, 'POST', { recipientId: ids.oldOwner }, 409);
    const peerVms = `/admin/users/${ids.peerAdmin}/instances`;
    assert.equal((await request(base, peerVms, admin)).instances[0].id, ids.peerInstance);
    const updatedPeer = await request(base, `${peerVms}/${ids.peerInstance}`, admin, 'PATCH', { remark: '管理员备注' });
    assert.equal(updatedPeer.remark, '管理员备注');
    await request(base, transferPath, admin, 'POST', { recipientId: ids.peerAdmin }, 409);
    await request(base, transferPath, admin, 'POST', { recipientId: ids.recipient }, 409);
    assert.equal((await request(base, '/ip-changes', oldOwner)).find(row => row.id === ids.ipChange).status, 'pending');
    assert.equal((await request(base, '/instances', oldOwner)).some(row => row.id === ids.instance), true);
    await request(base, '/instances/' + ids.instance, recipient, 'GET', undefined, 404);
    assert.equal(store.read().orders.find(row => row.id === 800).userId, ids.oldOwner);
    assert.equal(store.read().instanceSnapshots[0].userId, ids.oldOwner);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('administrators manage their own VM in instance detail with the same permissions as customers', async t => {
  const store = await createTestStore();
  const roles = ['customer', 'admin'];
  const fixtures = store.write(db => roles.map((role, index) => {
    const email = role + '@self-vm.test';
    const user = addUser(db, { email, name: role, role, password: 'self-vm-test-password' });
    const group = addRow(db, 'groups', { userId: user.id, name: 'Own firewall', rules: [] });
    const replacement = addRow(db, 'groups', { userId: user.id, name: 'Replacement firewall', rules: [] });
    const instance = addRow(db, 'instances', {
      userId: user.id, kind: 'cloud', status: 'active', name: 'Plan VM', networkMode: 'nat',
      productId: 20, product: { bandwidth: 100, allowDedicatedSwitch: false },
      pve: { nodeId: 'direct', vmid: String(100 + index) },
    });
    const claimed = addRow(db, 'instances', {
      userId: user.id, kind: 'cloud', status: 'active', name: 'Claimed VM', productId: 0,
      product: { bandwidth: 100 },
      pve: { nodeId: 'direct', vmid: String(200 + index) },
    });
    for (const [userId, label] of [[user.id, 'owner'], [null, 'system']]) {
      addRow(db, 'logs', { userId, instanceId: instance.id, description: label });
      db.natRules.push({ id: label, userId, instanceId: instance.id, publicPort: label === 'owner' ? 22001 : 22002 });
      addRow(db, 'instanceBackups', { userId, instanceId: instance.id, name: label, status: 'completed' });
    }
    return { role, email, userId: user.id, instanceId: instance.id, claimedId: claimed.id, vmid: claimed.pve.vmid,
      groupId: group.id, replacementId: replacement.id,
      systemBackupId: db.instanceBackups[0].id };
  }));
  const firewall = new Map();
  const directPve = {
    nodeName: 'pve',
    config: async () => ({ net0: 'virtio,bridge=vmbr0,rate=6.25', net1: 'virtio,bridge=vmbr1,rate=6.25' }),
    firewallRules: async vmid => firewall.get(vmid) || [],
    deleteFirewallRule: async (vmid, position) => {
      firewall.set(vmid, firewall.get(vmid).filter(rule => rule.pos !== position));
    },
    addFirewallRule: async (vmid, rule) => {
      firewall.set(vmid, [...(firewall.get(vmid) || []), rule]);
    },
    setFirewallOptions: async () => {},
    configure: async () => {},
    setResourceLimits: async () => {},
    setDiskIoLimits: async () => {},
  };
  const app = createApp({ store, directPve, bootstrapAdmin: false, epay: { options: { enabled: false } }, email: { enabled: false, configured: false } });
  const server = createServer(app);
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;

  for (const { role, email, userId, instanceId, claimedId, vmid, groupId, replacementId, systemBackupId } of fixtures) {
    const session = {};
    await request(base, '/login', session, 'POST', { email, password: 'self-vm-test-password' });
    const path = '/instances/' + instanceId;
    const claimedPath = '/instances/' + claimedId;
    const detail = await request(base, path, session);
    assert.equal(detail.capabilities.nicBandwidth, true, role);
    for (const field of ['resourceLimitsTarget', 'resourceLimitsVmid', 'diskIoAvailable']) {
      assert.equal(Object.hasOwn(detail, field), false, role);
    }
    assert.deepEqual(detail.activity.map(row => row.description), ['owner'], role);
    assert.deepEqual((await request(base, path + '/nat-rules', session)).rules.map(row => row.id), ['owner'], role);
    assert.deepEqual((await request(base, path + '/backups', session)).backups.map(row => row.name), ['owner'], role);
    await request(base, path + '/nat-rules/system', session, 'DELETE', undefined, 404);
    await request(base, path + '/backups/' + systemBackupId + '/restore', session, 'POST', {}, 404);
    await assert.rejects(request(base, path + '/network-mode', session, 'POST', {}), /403 .*DEDICATED_SWITCH_DISABLED/);
    await assert.rejects(request(base, path + '/network-bandwidth', session, 'PATCH', { allocation: { net0: 60, net1: 50 } }), /400 .*NIC_BANDWIDTH_EXCEEDS_PLAN/);
    assert.equal((await request(base, path + '/network-bandwidth', session)).totalMbps, 100);
    const claimed = await request(base, claimedPath, session);
    assert.equal(claimed.capabilities.config, false, role);
    assert.equal(claimed.capabilities.securityGroup, true, role);
    assert.equal(claimed.securityGroupId ?? null, null, role);
    assert.deepEqual(await request(base, claimedPath + '/security-groups', session), [
      { id: replacementId, name: 'Replacement firewall' }, { id: groupId, name: 'Own firewall' },
    ], role);
    const groupPath = claimedPath + '/security-group';
    const otherAccount = fixtures.find(fixture => fixture.userId !== userId);
    await request(base, groupPath, session, 'POST', { groupId: otherAccount.groupId }, 404);
    await request(base, '/security/groups/' + otherAccount.groupId, session, 'PATCH', { rules: [] }, 404);
    if (role === 'customer') await request(base, '/instances/' + otherAccount.claimedId + '/security-group', session, 'POST', { groupId }, 404);

    const bound = await request(base, groupPath, session, 'POST', { groupId });
    assert.equal(bound.securityGroupId, groupId);
    assert.equal(bound.firewallSyncStatus, 'synced');
    await assert.rejects(request(base, claimedPath, session, 'PATCH', { name: 'New name' }), /403 .*INSTANCE_CONFIG_ADMIN_ONLY/);
    const sshRule = { direction: 'in', protocol: 'tcp', port: '22', source: 'any', action: 'allow' };
    const edited = await request(base, '/security/groups/' + groupId, session, 'PATCH', { rules: [sshRule] });
    assert.deepEqual(edited.rules, [sshRule]);
    assert.deepEqual(edited.firewallSync, { synced: 1, failed: 0 });
    assert.deepEqual(firewall.get(vmid).map(rule => rule.dport), ['22']);

    const httpsRule = { ...sshRule, port: '443' };
    await request(base, '/security/groups/' + replacementId, session, 'PATCH', { rules: [httpsRule] });
    const switched = await request(base, groupPath, session, 'POST', { groupId: replacementId });
    assert.equal(switched.securityGroupId, replacementId);
    assert.equal(switched.firewallSyncStatus, 'synced');
    assert.deepEqual(firewall.get(vmid).map(rule => rule.dport), ['443']);
    const synced = await request(base, claimedPath + '/firewall/sync', session, 'POST', {});
    assert.equal(synced.firewallSyncStatus, 'synced');
    const unbound = await request(base, groupPath, session, 'POST', { groupId: null });
    assert.equal(unbound.securityGroupId, null);
    assert.equal(unbound.firewallSyncStatus, 'disabled');
    assert.deepEqual(firewall.get(vmid), []);

    if (role === 'customer') continue;
    const scopedPath = '/admin/users/' + userId + path;
    assert.deepEqual(await request(base, scopedPath, session), detail, role);
    const ledger = await request(base, '/admin/instances', session);
    assert.equal(ledger.find(row => row.id === instanceId).resourceLimitsTarget, 'direct');
    const other = await request(base, '/instances/' + fixtures[0].instanceId, session);
    assert.equal(other.resourceLimitsTarget, 'direct');
    assert.deepEqual(other.activity.map(row => row.description), ['system', 'owner']);
    assert.equal((await request(base, scopedPath, session, 'PATCH', { name: 'Admin edit' })).name, 'Admin edit');
  }
});
