import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { MockDriver } from '../src/compute/mock-driver.mjs';
import { addRow, addUser, now } from '../src/store.mjs';
import { SecretVault } from '../src/vault.mjs';
import { runJobs, recoverJobs } from '../src/jobs.mjs';
import { processLifecycleActions } from '../src/lifecycle.mjs';
import { createInstanceTransferJobHandlers, queueInstanceTransfer, INSTANCE_TRANSFER_JOB } from '../src/instance-transfer.mjs';
import { websiteHandlers } from '../src/website-sync.mjs';
import { changeSites } from '../src/website-routes.mjs';
import { templateNodeScope } from '../src/template-delivery.mjs';
import { createTestStore } from './test-store.mjs';

const seedPassword = 'fixture-password-for-source';
const image = 'Test Linux';
const nic0 = 'virtio=02:00:00:00:00:01,bridge=vmbr-nat';
const nic1 = 'virtio=02:00:00:00:00:02,bridge=vmbr-public';
const ipconfig0 = 'ip=192.168.42.10/24,gw=192.168.42.1';
const ipconfig1 = 'ip6=2001:db8::10/64,gw6=2001:db8::1';

class TransferDriver extends MockDriver {
  events = [];
  cloud = new Set();
  mode = '';

  async create(options) {
    const vm = await super.create(options);
    if (options.cleanTemplateClone) {
      this.events.push('clone:' + options.templateVmid);
      this.replacement = vm.vmid;
      assert.equal(options.ipconfig0, ipconfig0);
      assert.equal(options.ipconfig1, ipconfig1);
      assert.deepEqual(options.nicBandwidthAllocation, { net0: 40, net1: 60 });
      assert.ok(options.networkConfig.startsWith(nic0));
      assert.ok(options.networkConfig1.startsWith(nic1));
      await this.configure(vm.vmid, {
        scsi0: 'local-lvm:vm-' + vm.vmid + '-disk-0,size=32G', ide2: 'local-lvm:vm-' + vm.vmid + '-cloudinit,media=cdrom',
        cipassword: 'fixture-cloud-init-password-hash', onboot: 0,
        net0: options.networkConfig, net1: this.mode === 'network-drift' ? nic1 : options.networkConfig1, ipconfig0, ipconfig1,
      });
      if (this.mode === 'ambiguous-create') throw new Error('PVE response lost');
    }
    return vm;
  }

  async confirmVmAbsent(vmid) { assert.equal(this.machines.has(vmid), false); }
  async stop(vmid) { this.events.push('stop:' + vmid); return super.stop(vmid); }
  async start(vmid) {
    this.events.push('start:' + vmid);
    if (vmid === this.replacement) {
      assert.equal((await this.status(this.source)).status, 'stopped');
      if (this.mode === 'start-failed') throw new Error('PVE start failed');
    }
    return super.start(vmid);
  }
  async destroy(vmid) {
    this.events.push('destroy:' + vmid);
    if (vmid === this.source && this.mode === 'ambiguous-destroy') throw new Error('PVE response lost');
    if (vmid === this.source && this.mode === 'destroy-response-lost') {
      await super.destroy(vmid);
      throw new Error('PVE response lost');
    }
    return super.destroy(vmid);
  }
  async agentSetPassword(vmid, user, password) {
    this.events.push('password:' + vmid);
    assert.equal(user, 'root');
    assert.equal(password, this.machines.get(vmid).options.password);
    if (this.mode === 'waiting-agent') throw new Error('agent not ready');
  }
  async deleteSnapshot(vmid, name) {
    this.events.push('snapshot:' + vmid);
    return super.deleteSnapshot(vmid, name);
  }
  async deleteBackupVolume(storage, volume) {
    this.events.push('local-backup');
    return super.deleteBackupVolume(storage, volume);
  }
  async setFirewallOptions(vmid) { this.events.push('firewall:' + vmid); }
}

async function fixture(t, { node = true, productId = 717 } = {}) {
  const store = await createTestStore();
  const vault = new SecretVault('local-transfer-test-key');
  const driver = new TransferDriver({ startId: 38500 });
  const template = await driver.create({ name: 'clean-test-template' });
  await driver.configure(template.vmid, { template: 1, ostype: 'l26', scsi0: 'local-lvm:base-38500-disk-0,size=32G', ide2: 'local-lvm:vm-38500-cloudinit,media=cdrom' });
  const identity = randomUUID();
  const source = await driver.create({ name: 'new-source-for-transfer-test', vmIdentity: identity });
  driver.source = source.vmid;
  await driver.configure(source.vmid, {
    cores: 2, memory: 2048, ostype: 'l26', net0: nic0, net1: nic1, ipconfig0, ipconfig1, onboot: 1,
    scsi0: 'local-lvm:vm-' + source.vmid + '-disk-0,size=32G',
  });
  await driver.start(source.vmid);
  await driver.createSnapshot(source.vmid, { name: 'old-snapshot' });
  const backup = await driver.createBackup(source.vmid, { storage: 'local' });
  driver.cloud.add('archive.vma.zst');

  const { instance, from, to, admin, order } = store.write(db => {
    const from = addUser(db, { email: 'from@test.invalid', name: 'From', password: seedPassword });
    const to = addUser(db, { email: 'to@test.invalid', name: 'To', password: seedPassword });
    const admin = addUser(db, { email: 'admin@test.invalid', name: 'Admin', password: seedPassword, role: 'admin' });
    const nodeId = node ? 'synthetic' : 'direct';
    if (node) db.computeNodes.push({
      id: nodeId, enabled: true, driverType: 'pve', pve: { imageSources: { [image]: 'template:' + template.vmid } },
      ssh: { enabled: true }, backup: { cloudProtocol: 's3', deleteCloudBackupsOnDestroy: false },
    });
    const product = { name: 'Test plan', cpu: 2, memory: 2, disk: 32, bandwidth: 100, pveImageSources: { [image]: 'template:' + template.vmid } };
    const order = addRow(db, 'orders', { userId: from.id, status: 'fulfilled', product, image, type: '新订单', total: 1600 });
    const group = addRow(db, 'groups', { userId: from.id, name: 'SSH', rules: [{ direction: 'in', protocol: 'tcp', action: 'allow', port: '22' }] });
    const instance = addRow(db, 'instances', {
      kind: 'cloud', userId: from.id, productId, product, orderId: order.id,
      image, name: source.name, status: 'active', expiresAt: '2099-03-04T00:00:00.000Z', monthlyPrice: 1600,
      pve: { nodeId, vmid: source.vmid, identity }, node: nodeId, networkMode: 'nat', ip: '192.168.42.10', ipv6: '2001:db8::10',
      securityGroupId: group.id, autoRenew: true, autoTrafficPurchase: true,
      nicBandwidthAllocation: { net0: 40, net1: 60 }, trafficUsedBytes: 123456, lastRawIn: 12345, lastRawOut: 1234,
      initialPasswordEnc: vault.encrypt(seedPassword),
    });
    order.instanceIds = [instance.id];
    db.natRules.push({ instanceId: instance.id, userId: from.id });
    db.instanceSnapshots.push({ instanceId: instance.id, userId: from.id, snapName: 'old-snapshot' });
    db.instanceBackups.push({
      id: 44, status: 'completed', instanceId: instance.id, userId: from.id, nodeId, vmid: source.vmid,
      storageMode: node ? 'local_staging_cloud' : 'local', cloudProtocol: 's3', cloudObject: 'archive.vma.zst', localStorage: 'local', localVolid: backup.volid,
    });
    db.ipChanges.push({ id: 38, instanceId: instance.id, userId: from.id, status: 'pending' });
    return { instance, from, to, admin, order };
  });
  driver.events.length = 0;
  const handlers = createInstanceTransferJobHandlers({
    store, vault, directPve: driver, driverFactory: () => driver,
    transferFactory: async () => ({ remove: async ({ target }) => {
      driver.events.push('cloud-backup');
      assert.equal(driver.cloud.delete(target), true);
    } }),
  });
  const run = () => runJobs(store, handlers, { matches: job => job.type === INSTANCE_TRANSFER_JOB });
  return { store, vault, driver, template, instance, from, to, admin, order, run };
}

async function httpFixture(t, f) {
  const app = createApp({ store: f.store, vault: f.vault, directPve: f.driver, email: { enabled: false } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  async function request(path, state, method = 'GET', body, status = 200) {
    const response = await fetch(base + path, { method, headers: {
      ...(state.cookie && { cookie: state.cookie, 'x-csrf-token': state.csrf }),
      ...(body && { 'content-type': 'application/json' }),
    }, ...(body && { body: JSON.stringify(body) }) });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    if (response.headers.has('set-cookie')) state.cookie = response.headers.get('set-cookie').split(';')[0];
    if (result.data?.csrf) state.csrf = result.data.csrf;
    return result.data ?? result.error;
  }
  async function login(user) {
    const state = {};
    await request('/login', state, 'POST', { account: user.email, password: seedPassword });
    return state;
  }
  return { request, login };
}

test('accepting a plan replaces a newly created VM, confirms a fresh password and purges old backups before handoff', async t => {
  const f = await fixture(t);
  const { request, login } = await httpFixture(t, f);
  const [from, to, admin] = await Promise.all([login(f.from), login(f.to), login(f.admin)]);
  const { code } = await request('/transfers', to);
  assert.deepEqual((await request('/transfers', from)).availableInstances.map(row => row.id), [f.instance.id]);
  const input = { code, instanceId: f.instance.id };
  await request('/transfers', from, 'POST', input, 409);
  const transfer = await request('/transfers', from, 'POST', { ...input, confirmRebuild: true });
  const decision = '/transfers/' + transfer.id + '/decision';
  const accept = { action: 'accept', confirmRebuild: true };
  await request(decision, from, 'POST', accept, 404);
  await request(decision, to, 'POST', { action: 'accept' }, 409);
  assert.equal((await request(decision, to, 'POST', accept)).status, 'processing');
  assert.equal((await request(decision, to, 'POST', accept)).status, 'processing');
  const job = f.store.read().asyncJobs.find(row => row.type === INSTANCE_TRANSFER_JOB);
  await request('/admin/jobs/' + job.id + '/cancel', admin, 'POST', {}, 409);
  const credentials = '/instances/' + f.instance.id + '/credentials';
  await request(credentials, from, 'GET', undefined, 409);
  await request(credentials, to, 'GET', undefined, 404);
  await request('/instances/' + f.instance.id + '/snapshots', from, 'POST', { name: 'blocked' }, 409);
  assert.deepEqual(await processLifecycleActions(f.store), []);
  assert.equal((await f.run())[0].status, 'completed');

  const state = f.store.read();
  const moved = state.instances[0];
  const replacement = f.driver.replacement;
  assert.notEqual(replacement, f.driver.source);
  assert.equal(moved.pve.vmid, replacement);
  assert.equal(moved.externalId, replacement);
  assert.equal(moved.expiresAt, f.instance.expiresAt);
  assert.equal(moved.trafficUsedBytes, f.instance.trafficUsedBytes);
  assert.deepEqual(moved.product, f.instance.product);
  assert.equal(moved.userId, f.to.id);
  assert.equal(moved.lastRawIn, 0);
  assert.equal(moved.lastRawOut, 0);
  assert.equal(moved.autoRenew, false);
  assert.equal(moved.autoTrafficPurchase, false);
  assert.equal(state.orders[0].userId, f.from.id);
  assert.equal(state.orders[0].total, f.order.total);
  assert.equal(state.natRules[0].userId, f.to.id);
  assert.equal(state.ipChanges[0].status, 'cancelled');
  assert.equal(state.groups.find(row => row.id === moved.securityGroupId).userId, f.to.id);
  assert.equal(state.instanceSnapshots.length, 0);
  assert.equal(state.instanceBackups.length, 0);
  assert.equal(f.driver.backups.size, 0);
  assert.equal(f.driver.cloud.size, 0);
  assert.deepEqual(f.driver.events, [
    'clone:' + f.template.vmid, 'firewall:' + replacement, 'stop:' + f.driver.source,
    'start:' + replacement, 'password:' + replacement, 'snapshot:' + f.driver.source,
    'local-backup', 'cloud-backup', 'destroy:' + f.driver.source,
  ]);
  assert.equal(f.driver.machines.has(f.driver.source), false);
  assert.equal((await f.driver.config(replacement)).onboot, 1);
  await request(credentials, from, 'GET', undefined, 404);
  const delivered = await request(credentials, to);
  assert.notEqual(delivered.password, seedPassword);
  assert.equal(delivered.password, f.driver.machines.get(replacement).options.password);
  const history = await request('/transfers', to);
  assert.equal(history.transfers[0].status, 'accepted');
  assert.equal(Object.hasOwn(history.transfers[0], 'work'), false);
  assert.equal(JSON.stringify(await request('/admin/jobs', admin)).includes(moved.initialPasswordEnc), false);
});

function enqueue(f) {
  return f.store.write(db => queueInstanceTransfer(db, db.instances[0], f.to, f.to.id));
}

test('transfer waits for gateway removal, keeps sites on rollback and frees them after handoff', async t => {
  const f = await fixture(t);
  const { store, driver, instance, from, to } = f;
  const create = { action: 'create', instanceId: instance.id, domains: ['before.test'], protocol: 'http', port: 80 };
  store.write(db => {
    const node = db.computeNodes[0];
    db.infraVms.push({ id: 88, nodeId: node.id, vmid: '888', gatewayScope: templateNodeScope(node), gatewayMode: 'isolated',
      gatewayIdentity: 'gateway', gatewayNetwork: { bridge: 'vmbr-nat', ip: '192.168.42.2', prefix: 24, vlanTag: null } });
    db.ipAddresses.push({ id: 'nat-ip', instanceId: instance.id, ip: instance.ip, nodeId: node.id, poolType: 'nat', status: 'allocated', websiteGatewayId: 88 });
    changeSites(db, from, false, create);
    db.websites[0].status = 'active';
    db.asyncJobs.length = 0;
  });
  let revision = 1;
  const handlers = websiteHandlers({ store, driverFactory: () => driver, agentFactory: () => ({
    status: async () => ({ revision, routes: 1, configDigest: 'active' }),
    apply: async snapshot => {
      assert.deepEqual(snapshot.routes, []);
      revision = snapshot.revision;
      return { revision, routes: 0, configDigest: 'removed' };
    },
  }) });
  async function drainRoutes() {
    assert.equal((await f.run())[0].status, 'pending');
    assert.equal((await runJobs(store, handlers, { matches: job => job.type === 'website_sync' }))[0].status, 'completed');
    assert.equal(store.read().ipAddresses[0].websiteGatewayId, undefined);
    store.write(db => { db.asyncJobs.find(job => job.type === INSTANCE_TRANSFER_JOB && job.status === 'pending').nextRunAt = now(); });
  }
  enqueue(f);
  await drainRoutes();
  assert.equal(driver.events.length, 0);
  driver.mode = 'start-failed';
  assert.equal((await f.run())[0].status, 'failed');
  assert.equal(store.read().websites[0].userId, from.id);
  assert.ok(store.read().asyncJobs.some(job => job.type === 'website_sync' && job.status === 'pending'));
  driver.mode = '';
  enqueue(f);
  await drainRoutes();
  assert.equal((await f.run())[0].status, 'completed');
  assert.equal(store.read().websites.length, 0);
  store.write(db => changeSites(db, to, false, { ...create, domains: ['after.test'] }));
  assert.equal(store.read().websites[0].userId, to.id);
});

test('a legacy pending transfer cannot trigger a rebuild, but can still be cancelled', async t => {
  const f = await fixture(t);
  f.store.write(db => addRow(db, 'transfers', {
    userId: f.from.id, recipientId: f.to.id, instanceId: f.instance.id, name: f.instance.name, status: 'pending',
  }));
  const { request, login } = await httpFixture(t, f);
  const [from, to] = await Promise.all([login(f.from), login(f.to)]);
  const { transfers: [legacy] } = await request('/transfers', to);
  assert.equal(legacy.mode, 'legacy');
  const path = '/transfers/' + legacy.id + '/decision';
  await request(path, to, 'POST', { action: 'accept', confirmRebuild: true }, 409);
  assert.equal(f.store.read().asyncJobs.length, 0);
  assert.equal((await request(path, from, 'POST', { action: 'cancel' })).status, 'cancelled');
});

test('a failed start rolls back without destroying the source or removing its archives', async t => {
  const f = await fixture(t, { node: true });
  f.driver.mode = 'start-failed';
  enqueue(f);
  assert.equal((await f.run())[0].status, 'failed');
  assert.equal(f.store.read().transfers[0].status, 'failed');
  assert.equal(f.store.read().transfers[0].work, undefined);
  assert.equal(f.store.read().instances[0].lifecycleAction, '');
  assert.equal(f.store.read().instances[0].userId, f.from.id);
  assert.equal((await f.driver.status(f.driver.source)).status, 'running');
  assert.equal((await f.driver.config(f.driver.source)).onboot, 1);
  assert.equal(f.driver.machines.has(f.driver.replacement), false);
  assert.equal(f.driver.backups.size, 1);
  assert.equal(f.driver.snapshots.size, 1);
});

test('an unconfirmed source deletion preserves the replacement and requires review', async t => {
  const f = await fixture(t);
  f.driver.mode = 'ambiguous-destroy';
  enqueue(f);
  assert.equal((await f.run())[0].status, 'failed');
  assert.equal(f.store.read().transfers[0].status, 'review');
  assert.equal(f.store.read().instances[0].lifecycleAction, 'transfer_reprovision');
  assert.equal(f.store.read().instances[0].userId, f.from.id);
  assert.equal((await f.driver.status(f.driver.replacement)).status, 'running');
  assert.equal((await f.driver.status(f.driver.source)).status, 'stopped');
  assert.deepEqual(await processLifecycleActions(f.store), []);
});

test('administrator rechecks an uncertain deletion without sending another delete', async t => {
  const f = await fixture(t);
  f.driver.mode = 'destroy-response-lost';
  enqueue(f);
  await f.run();
  assert.equal(f.store.read().transfers[0].status, 'review');
  const { request, login } = await httpFixture(t, f);
  const admin = await login(f.admin);
  const { jobs: [job] } = await request('/admin/jobs', admin);
  assert.equal(job.transfer.canConfirm, true);
  assert.equal(job.transfer.newVmid, f.driver.replacement);
  await request('/admin/jobs/' + job.id + '/retry', admin, 'POST', {});
  assert.equal((await f.run())[0].status, 'completed');
  assert.equal(f.store.read().instances[0].userId, f.to.id);
  assert.equal(f.driver.events.filter(event => event === 'destroy:' + f.driver.source).length, 1);
});

test('a lost clone response never deletes an unconfirmed replacement', async t => {
  const f = await fixture(t);
  f.driver.mode = 'ambiguous-create';
  enqueue(f);
  await f.run();
  assert.equal(f.store.read().transfers[0].status, 'review');
  assert.equal((await f.driver.status(f.driver.source)).status, 'running');
  assert.equal((await f.driver.status(f.driver.replacement)).status, 'stopped');
  assert.deepEqual(f.driver.events, ['clone:' + f.template.vmid]);
  const { request, login } = await httpFixture(t, f);
  const admin = await login(f.admin);
  const { jobs: [job] } = await request('/admin/jobs', admin);
  assert.equal(job.transfer.reviewAction, 'check_clone');
  assert.equal(job.transfer.canConfirm, true);
  const retry = () => request('/admin/jobs/' + job.id + '/retry', admin, 'POST', {});
  await retry();
  await f.run();
  assert.equal(f.store.read().transfers[0].status, 'review');
  assert.ok(f.driver.machines.has(f.driver.replacement));
  await f.driver.destroy(f.driver.replacement); // Simulate verified removal in PVE.
  await retry();
  await f.run();
  assert.equal(f.store.read().transfers[0].status, 'failed');
  assert.equal(f.store.read().instances[0].lifecycleAction, '');
  assert.equal((await f.driver.status(f.driver.source)).status, 'running');
  assert.equal(f.driver.events.filter(event => event.startsWith('clone:')).length, 1);
});

test('partial cleanup keeps both VM bindings and can resume without repeating completed deletion', async t => {
  const f = await fixture(t);
  const deleteVolume = f.driver.deleteBackupVolume.bind(f.driver);
  f.driver.deleteBackupVolume = async () => { throw new Error('storage temporarily offline'); };
  enqueue(f);
  await f.run();
  assert.equal(f.store.read().transfers[0].status, 'review');
  assert.equal(f.store.read().transfers[0].work.cleanupStarted, true);
  assert.equal(f.store.read().instances[0].lifecycleAction, 'transfer_reprovision');
  assert.equal((await f.driver.status(f.driver.source)).status, 'stopped');
  assert.equal((await f.driver.status(f.driver.replacement)).status, 'running');
  assert.deepEqual(await f.driver.listSnapshots(f.driver.source), []);
  assert.equal(f.driver.backups.size, 1);
  const { request, login } = await httpFixture(t, f);
  const admin = await login(f.admin);
  const { jobs: [job] } = await request('/admin/jobs', admin);
  assert.equal(job.transfer.reviewAction, 'resume_cleanup');
  f.driver.deleteBackupVolume = deleteVolume;
  await request('/admin/jobs/' + job.id + '/retry', admin, 'POST', {});
  assert.equal((await f.run())[0].status, 'completed');
  assert.equal(f.driver.events.filter(event => event.startsWith('snapshot:')).length, 1);
  assert.equal(f.driver.backups.size, 0);
  assert.equal(f.store.read().instances[0].userId, f.to.id);
});

test('an administrator cannot approve an IP change after cutover', async t => {
  const f = await fixture(t);
  f.driver.mode = 'waiting-agent';
  enqueue(f);
  await f.run();
  assert.equal(f.store.read().transfers[0].work.newStarted, true);
  const { request, login } = await httpFixture(t, f);
  const admin = await login(f.admin);
  assert.equal((await request('/admin/ip-changes', admin))[0].canApprove, false);
  await request('/admin/ip-changes/38/addresses', admin, 'GET', undefined, 409);
  await request('/admin/ip-changes/38/decision', admin, 'POST', { action: 'approve', ip: '192.168.42.99' }, 409);
  assert.equal(f.store.read().instances[0].ip, '192.168.42.10');
});

test('transfer preserves non-rate NIC settings and will not cut over a replacement that lost them', async t => {
  const config = nic1 + ',link_down=1,trunks=200;201,firewall=0,mtu=1450';
  for (const mode of ['', 'network-drift']) {
    const f = await fixture(t);
    await f.driver.configure(f.driver.source, { net1: config });
    f.driver.mode = mode;
    enqueue(f);
    const [result] = await f.run();
    if (!mode) {
      assert.equal(result.status, 'completed');
      assert.equal((await f.driver.config(f.driver.replacement)).net1, config);
    } else {
      assert.equal(result.status, 'failed');
      assert.equal((await f.driver.status(f.driver.source)).status, 'running');
      assert.deepEqual(f.driver.events, ['clone:' + f.template.vmid]);
    }
  }
});

test('a restarted worker completes after the agent becomes ready without recreating the VM', async t => {
  const f = await fixture(t);
  f.driver.mode = 'waiting-agent';
  enqueue(f);
  assert.equal((await f.run())[0].status, 'pending');
  const queued = f.store.read().transfers[0];
  assert.equal(queued.phase, 'switching');
  assert.equal(f.store.read().instances[0].userId, f.from.id);
  f.store.write(db => { db.asyncJobs[0].status = 'running'; });
  assert.equal(recoverJobs(f.store), 1);
  f.driver.mode = '';
  assert.equal((await f.run())[0].status, 'completed');
  assert.equal(f.store.read().instances[0].pve.vmid, queued.work.newVmid);
  assert.equal(f.driver.events.filter(event => event.startsWith('clone:')).length, 1);
});

test('an interrupted deletion can be confirmed after restart without resubmitting it', async t => {
  const f = await fixture(t);
  f.driver.mode = 'waiting-agent';
  enqueue(f);
  await f.run();
  await f.driver.destroy(f.driver.source);
  f.store.write(db => {
    db.transfers[0].work.destroySubmitted = true;
    db.transfers[0].phase = 'deleting';
    db.asyncJobs[0].nextRunAt = now();
  });
  assert.equal((await f.run())[0].status, 'completed');
  assert.equal(f.driver.events.filter(event => event === 'destroy:' + f.driver.source).length, 1);
});

test('the customer and administrator cannot directly transfer an independently managed VM', async t => {
  const f = await fixture(t, { productId: 0, node: false });
  const { request, login } = await httpFixture(t, f);
  const [from, to, admin] = await Promise.all([login(f.from), login(f.to), login(f.admin)]);
  const { code } = await request('/transfers', to);
  assert.deepEqual((await request('/transfers', from)).availableInstances, []);
  assert.equal((await request('/transfers', from, 'POST', { code, instanceId: f.instance.id }, 409)).code, 'TRANSFER_PRODUCTLESS');
  const scoped = '/admin/users/' + f.from.id + '/instances/' + f.instance.id;
  await request(scoped + '/transfer', admin, 'POST', { recipientId: f.to.id }, 409);
  await request(scoped + '/unclaim', admin, 'POST', {});
  assert.equal(f.store.read().instances[0].status, 'unclaimed');
  assert.equal(f.driver.machines.has(f.driver.source), true);
  assert.deepEqual(f.driver.events, []);
});

test('a source with an additional disk of unknown size is left untouched', async t => {
  const f = await fixture(t);
  await f.driver.configure(f.driver.source, { scsi1: 'local-lvm:vm-' + f.driver.source + '-disk-1' });
  enqueue(f);
  await f.run();
  assert.equal(f.store.read().transfers[0].status, 'failed');
  assert.deepEqual(f.driver.events, []);
  assert.equal(f.driver.machines.size, 2);
});
