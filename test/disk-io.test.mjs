import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { PveDriver } from '../src/compute/pve-driver.mjs';
import { DEFAULT_DEDICATED_DISK_IO, DEFAULT_NAT_DISK_IO, UNLIMITED_DISK_IO, deliveryDiskIoLimits, diskIoConfigMatches, instanceDiskIoDefault, instanceDiskIoLimits, nicBandwidthLimits, normalizeDiskIoLimits } from '../src/disk-io.mjs';
import { normalizeComputeNode, publicComputeNode } from '../src/node-management.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';

const policy = normalizeDiskIoLimits({ readMiB: 80, writeMiB: 30, readIops: 1200, writeIops: 600 });
const dedicatedPolicy = { readMiB: 150, writeMiB: 75, readIops: 4500, writeIops: 2250 };
const identity = 'disk-io-test';
const description = 'idc-instance:' + identity;
const original = {
  digest: 'test-digest', description,
  virtio0: 'local-lvm:vm-140-disk-0,cache=none,discard=on,iothread=1,mbps=200,iops=6000,bps_rd_max_length=5,size=10G',
  scsi2: 'file=local-lvm:vm-140-disk-2,ssd=1,iops_wr=2000,iops_wr_max=4000,iops_wr_length=10,size=10G',
  ide2: 'local:cloudinit,media=cdrom',
  sata2: 'local:140/vm-140-cloudinit.qcow2',
  sata3: 'local:iso/rescue.iso,media=cdrom',
  ide0: 'none',
  efidisk0: 'local-lvm:vm-140-disk-eft',
  tpmstate0: 'local-lvm:vm-140-disk-tpm',
  unused0: 'local-lvm:vm-140-disk-old',
};
const statefulDriver = () => {
  const driver = new PveDriver({ nodeName: 'pve' });
  const state = { desired: { ...original }, current: { ...original }, writes: [], hot: true, events: [] };
  driver.client.vmConfig = async (_node, _vmid, { current } = {}) => ({ ...(current ? state.current : state.desired) });
  driver.client.configureVm = async (_node, _vmid, patch) => {
    const { digest, ...changes } = patch;
    state.writes.push(patch);
    for (const [key, raw] of Object.entries(changes)) {
      if (typeof raw !== 'string' || !/^(?:file=)?local-lvm:/.test(raw)) continue;
      const value = raw.replace(/^local-lvm:(\d+)(?=,|$)/, 'local-lvm:vm-140-new-disk,size=$1G');
      state.desired[key] = value;
      if (state.hot) state.current[key] = value;
    }
    return 'UPID:configure';
  };
  driver.client.waitForTask = async () => {};
  driver.client.cloneVm = async () => 'UPID:clone';
  driver.client.resizeDisk = async () => { state.events.push('resize'); return 'UPID:resize'; };
  return { driver, state };
};

test('NAT and dedicated disk I/O defaults are independent per node and product overrides win', () => {
  const node = normalizeComputeNode({ id: 'test', driverType: 'mock', pve: { natDiskIoLimits: policy, dedicatedDiskIoLimits: dedicatedPolicy } });
  const fallback = normalizeComputeNode({ id: 'other', driverType: 'mock' });
  const saved = publicComputeNode(node).pve;
  const defaults = publicComputeNode(fallback).pve;
  assert.deepEqual(saved.natDiskIoLimits, policy);
  assert.deepEqual(saved.dedicatedDiskIoLimits, dedicatedPolicy);
  assert.deepEqual(saved.effectiveDedicatedDiskIoLimits, dedicatedPolicy);
  assert.deepEqual(defaults.effectiveNatDiskIoLimits, DEFAULT_NAT_DISK_IO);
  assert.equal(defaults.dedicatedDiskIoLimits, null);
  assert.deepEqual(defaults.effectiveDedicatedDiskIoLimits, DEFAULT_DEDICATED_DISK_IO);
  const nat = { networkMode: 'nat' }, dedicated = { networkMode: 'dedicated' };
  assert.deepEqual(deliveryDiskIoLimits(fallback, nat), DEFAULT_NAT_DISK_IO);
  assert.deepEqual(deliveryDiskIoLimits(fallback, dedicated), DEFAULT_DEDICATED_DISK_IO);
  assert.deepEqual(deliveryDiskIoLimits(node, nat), policy);
  assert.deepEqual(deliveryDiskIoLimits(node, dedicated), dedicatedPolicy);
  assert.deepEqual(deliveryDiskIoLimits(node, { ...dedicated, diskIoLimits: policy }), policy);
  assert.deepEqual(deliveryDiskIoLimits(node, { ...dedicated, diskIoLimits: UNLIMITED_DISK_IO }), UNLIMITED_DISK_IO);
  assert.equal(deliveryDiskIoLimits(node, { ...dedicated, providerId: 'upstream', diskIoLimits: policy }), null);
  const updated = normalizeComputeNode({ pve: { dedicatedDiskIoLimits: UNLIMITED_DISK_IO } }, node);
  assert.deepEqual(deliveryDiskIoLimits(updated, dedicated), UNLIMITED_DISK_IO);
  assert.deepEqual(deliveryDiskIoLimits(updated, nat), policy);
  const reset = normalizeComputeNode({ pve: { dedicatedDiskIoLimits: null } }, updated);
  assert.deepEqual(deliveryDiskIoLimits(reset, dedicated), DEFAULT_DEDICATED_DISK_IO);
  const instance = { ...dedicated, product: nat, diskIoPolicy: policy };
  assert.deepEqual(instanceDiskIoDefault(node, instance), policy);
  assert.deepEqual(instanceDiskIoLimits(instance), policy);
  assert.deepEqual(instanceDiskIoDefault(node, { ...instance, product: dedicated }), dedicatedPolicy);
  for (const value of [{}, [], { readMiB: -1 }, { readMiB: '10' }, { readIops: true }, { writeIops: 1.5 }, { mbps: 100 }]) {
    assert.throws(() => normalizeDiskIoLimits(value), { code: 'INVALID_DISK_IO_LIMITS' });
  }
});

test('PVE clone configures every fixed disk and optional purchased disk, without modifying media', async () => {
  const { driver, state } = statefulDriver();
  const result = await driver.create({ vmid: 140, templateVmid: 9000, vmIdentity: identity, diskGB: 40, dataDiskGB: 100, diskIoLimits: policy });
  const [patch] = state.writes;
  assert.equal(result.dataDiskSlot, 'scsi1');
  assert.deepEqual(state.events, ['resize']);
  assert.ok(diskIoConfigMatches(state.current, policy));
  assert.match(patch.virtio0, /size=10G/);
  assert.match(patch.scsi2, /^file=local-lvm:vm-140-disk-2,ssd=1,size=10G,/);
  assert.match(patch.scsi1, /^local-lvm:100,/);
  assert.equal(patch.digest, original.digest);
  for (const slot of ['ide2', 'sata2', 'sata3', 'ide0', 'efidisk0', 'tpmstate0', 'unused0']) assert.equal(patch[slot], undefined);
  state.hot = false;
  state.current = { ...original };
  await assert.rejects(driver.create({ vmid: 140, templateVmid: 9000, vmIdentity: identity, diskIoLimits: policy }), { code: 'PVE_DISK_IO_UNCONFIRMED' });
});

test('updating an existing VM keeps disk properties, replaces legacy limits, and distinguishes pending from applied', async () => {
  const { driver, state } = statefulDriver();
  state.hot = false;
  const res = await driver.setDiskIoLimits(140, policy, { vmIdentity: identity });
  assert.deepEqual(res, { vmid: '140', disks: ['virtio0', 'scsi2'], status: 'pending', changed: true });
  assert.equal(state.writes[0].virtio0, 'local-lvm:vm-140-disk-0,cache=none,discard=on,iothread=1,size=10G,mbps_rd=80,mbps_wr=30,iops_rd=1200,iops_wr=600');
  assert.equal((await driver.diskIoStatus(140, policy)).status, 'pending');
  state.current = { ...state.desired };
  assert.equal((await driver.setDiskIoLimits(140, policy, { vmIdentity: identity })).status, 'applied');
  assert.equal(state.writes.length, 1);
  await assert.rejects(driver.setDiskIoLimits(140, policy, { vmIdentity: 'wrong' }), { code: 'PVE_VM_IDENTITY_MISMATCH' });
  state.hot = true;
  assert.equal((await driver.setDiskIoLimits(140, UNLIMITED_DISK_IO)).status, 'applied');
  assert.doesNotMatch(state.current.virtio0, /mbps|iops/);
  assert.match(state.current.virtio0, /cache=none,discard=on,iothread=1,size=10G/);
  state.desired.scsi5 = 'local-lvm:vm-140-disk-pending';
  await assert.rejects(driver.setDiskIoLimits(140, policy), { code: 'PVE_DISK_CHANGES_PENDING' });
});

test('purchased data disks receive I/O limits and capacity-only expansion keeps them', async () => {
  const { driver, state } = statefulDriver();
  await driver.resizeOrAttachDataDisk(140, { targetSizeGB: 100, diskIoLimits: policy });
  assert.ok(diskIoConfigMatches({ scsi1: state.current.scsi1 }, policy));
  await driver.resizeOrAttachDataDisk(140, { targetSizeGB: 200, dataDiskSlot: 'scsi1', existingSizeGB: 100, diskIoLimits: policy });
  assert.deepEqual(state.events, ['resize']);
  assert.equal(state.writes.length, 1);
});

test('a configured but not hot-plugged disk reports pending and permits the next power-on', async () => {
  const { driver, state } = statefulDriver();
  await driver.setDiskIoLimits(140, policy);
  state.hot = false;
  const attached = await driver.resizeOrAttachDataDisk(140, { targetSizeGB: 100, diskIoLimits: policy });
  assert.equal(attached.diskIoStatus, 'pending');
  assert.equal(state.current.scsi1, undefined);
  assert.equal((await driver.setDiskIoLimits(140, policy)).status, 'pending');
  assert.equal(state.writes.length, 2);
  state.current = { ...state.desired };
  assert.equal((await driver.diskIoStatus(140, policy)).status, 'applied');
});

test('rollback reapplies disk I/O before starting and refuses an auto-resuming memory snapshot with mismatching limits', async () => {
  const { driver, state } = statefulDriver();
  let running = true;
  driver.client.vmStatus = async () => ({ status: running ? 'running' : 'stopped' });
  driver.client.snapshotConfig = async () => ({ ...original, vmstate: 'local-lvm:vm-memory-state' });
  driver.client.rollbackSnapshot = async () => { running = false; state.events.push('rollback'); return 'UPID:rollback'; };
  driver.client.startVm = async () => {
    assert.ok(diskIoConfigMatches(state.current, policy));
    state.events.push('start');
    running = true;
    return 'UPID:start';
  };
  await assert.rejects(driver.rollbackSnapshot(140, 'before', { diskIoLimits: policy, vmIdentity: identity }), { code: 'PVE_SNAPSHOT_DISK_IO_CONFLICT' });
  assert.deepEqual(state.events, []);
  driver.client.snapshotConfig = async () => ({ ...original });
  assert.equal((await driver.rollbackSnapshot(140, 'before', { diskIoLimits: policy, vmIdentity: identity })).status, 'running');
  assert.deepEqual(state.events, ['rollback', 'start']);
});

test('only an authorized administrator can apply I/O limits to an existing unmanaged dedicated VM', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-disk-io-'));
  const store = await createTestStore();
  const instance = store.write(db => {
    addUser(db, { email: 'admin@disk.test', name: 'Admin', role: 'admin', password: 'admin-password-123' });
    const owner = addUser(db, { email: 'user@disk.test', name: 'User', password: 'customer-password-123' });
    return addRow(db, 'instances', { name: 'IO VM', userId: owner.id, status: 'active', networkMode: 'dedicated', product: { networkMode: 'dedicated' },
      node: 'direct', pve: { nodeId: 'direct', vmid: '140', identity } });
  });
  const { driver, state } = statefulDriver();
  const app = createApp({ store, directPve: driver, bootstrapAdmin: false, epay: { options: { enabled: false } }, email: { enabled: false, configured: false } });
  const server = createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  const request = async (path, auth, method = 'GET', body, expected = 200) => {
    const response = await fetch(base + path, { method, headers: {
      ...(auth.cookie ? { cookie: auth.cookie, 'x-csrf-token': auth.csrf } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    }, body: body ? JSON.stringify(body) : undefined });
    const payload = await response.json();
    assert.equal(response.status, expected, JSON.stringify(payload));
    if (payload.data?.csrf) Object.assign(auth, { csrf: payload.data.csrf, cookie: response.headers.get('set-cookie').split(';')[0] });
    return payload.data;
  };
  try {
    const admin = {}, user = {};
    const path = '/admin/instances/' + instance.id + '/disk-io';
    await request('/login', admin, 'POST', { email: 'admin@disk.test', password: 'admin-password-123' });
    await request('/login', user, 'POST', { email: 'user@disk.test', password: 'customer-password-123' });
    const initial = await request(path, admin);
    assert.equal(initial.status, 'unmanaged');
    assert.deepEqual(initial.defaults, DEFAULT_DEDICATED_DISK_IO);
    await request(path, user, 'PATCH', { limits: policy }, 403);
    await request(path, admin, 'PATCH', { limits: { writeMiB: -1 } }, 400);
    assert.equal(state.writes.length, 0);
    state.hot = false;
    assert.equal((await request(path, admin, 'PATCH', { limits: policy })).status, 'pending');
    assert.deepEqual(store.read().instances[0].diskIoPolicy, policy);
    state.current = { ...state.desired };
    assert.equal((await request(path, admin)).status, 'applied');
    state.hot = true;
    assert.equal((await request(path, admin, 'PATCH', { limits: null })).status, 'applied');
    assert.deepEqual(store.read().instances[0].diskIoPolicy, DEFAULT_DEDICATED_DISK_IO);
    assert.ok(diskIoConfigMatches(state.current, DEFAULT_DEDICATED_DISK_IO));
    assert.equal(store.read().instances[0].diskIoOverride, null);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});


// A plan's bandwidth is a total for the whole VM. PVE limits each interface on its own and has no shared limit,
// so the total is split across the interfaces; by default evenly, rounded down so the sum never exceeds the plan.
test('a plan bandwidth is split evenly across network interfaces and never exceeds the plan', () => {
  // One interface keeps the whole plan.
  assert.deepEqual(nicBandwidthLimits(100, ['net0']), { net0: 100 });
  // Two interfaces split it evenly.
  assert.deepEqual(nicBandwidthLimits(100, ['net0', 'net1']), { net0: 50, net1: 50 });
  // Fractional shares preserve an even split while staying within an odd plan total.
  assert.deepEqual(nicBandwidthLimits(101, ['net0', 'net1']), { net0: 50.5, net1: 50.5 });
  // The same for any number of interfaces.
  assert.deepEqual(nicBandwidthLimits(90, ['net0', 'net1', 'net2']), { net0: 30, net1: 30, net2: 30 });
  // A plan of 0 (unlimited) stays unlimited on every interface rather than becoming a 0 Mbps limit.
  assert.deepEqual(nicBandwidthLimits(0, ['net0', 'net1']), { net0: 0, net1: 0 });
  assert.deepEqual(nicBandwidthLimits(undefined, ['net0', 'net1']), { net0: 0, net1: 0 });
  // No interface, nothing to set.
  assert.deepEqual(nicBandwidthLimits(100, []), {});
  assert.deepEqual(nicBandwidthLimits(100, null, { net0: 100 }), {});
  assert.deepEqual(nicBandwidthLimits(100, ['net0', 'net1'], null), { net0: 50, net1: 50 });
  assert.deepEqual(nicBandwidthLimits(100, ['net0', 'net1'], ['bad']), { net0: 50, net1: 50 });
  // A saved allocation is used when it fits the plan and every interface has a share.
  assert.deepEqual(nicBandwidthLimits(100, ['net0', 'net1'], { net0: 60, net1: 40 }), { net0: 60, net1: 40 });
  // A saved allocation that would exceed the plan, or that leaves an interface without a share, falls back to the even split.
  assert.deepEqual(nicBandwidthLimits(100, ['net0', 'net1'], { net0: 80, net1: 40 }), { net0: 50, net1: 50 });
  assert.deepEqual(nicBandwidthLimits(100, ['net0', 'net1'], { net0: 100, net1: 0 }), { net0: 50, net1: 50 });
  // A saved allocation for another set of interfaces no longer applies.
  assert.deepEqual(nicBandwidthLimits(100, ['net0', 'net1'], { net0: 60, net1: 40, net2: 0 }), { net0: 50, net1: 50 });
  assert.deepEqual(nicBandwidthLimits(100, ['net0', 'net1', 'net2'], { net0: 60, net1: 40 }), { net0: 33.333, net1: 33.333, net2: 33.333 });
  assert.deepEqual(nicBandwidthLimits(1, ['net0', 'net1']), { net0: 0.5, net1: 0.5 });
});
