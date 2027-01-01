import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { MODERN_VM_PREFERENCES } from '../src/vm-preferences.mjs';
import test from 'node:test';
import { PveClient } from '../src/compute/pve-client.mjs';
import { PveDriver } from '../src/compute/pve-driver.mjs';
import { createComputeDriver } from '../src/compute/index.mjs';
import { createDirectPveDriver, directPveEnabled } from '../src/pve-direct.mjs';

test('PVE VM inventory retains per-node counters and distinguishes missing values from zero', async () => {
  const driver = new PveDriver({ nodeName: 'west' });
  driver.client.qemu = async node => {
    assert.equal(node, 'west');
    return [
      { vmid: 101, cpu: '0.25', mem: '2048', netin: 0, netout: '128', diskread: 1234, diskwrite: 56 },
      { vmid: 102, mem: -1, cpu: 'invalid', netin: '', netout: null },
    ];
  };
  const [vm, missing] = await driver.listVms();
  assert.ok(Number.isFinite(vm.sampledAt));
  assert.equal(vm.sampledAt, missing.sampledAt);
  const fields = ['cpu', 'mem', 'netin', 'netout', 'diskread', 'diskwrite'];
  assert.deepEqual(fields.map(key => vm[key]), [0.25, 2048, 0, 128, 1234, 56]);
  assert.deepEqual(fields.map(key => missing[key]), Array(6).fill(null));
});

test('PVE connectivity distinguishes a reachable API from an unavailable selected node', async () => {
  const driver = new PveDriver({ nodeName: 'west' });
  driver.client.nodes = async () => [{ node: 'east', status: 'online' }];
  assert.equal((await driver.testConnection()).code, 'PVE_NODE_NOT_FOUND');
  driver.client.nodes = async () => [{ node: 'west', status: 'offline' }, { node: 'east', status: 'online' }];
  const offline = await driver.testConnection();
  assert.equal(offline.ok, false);
  assert.equal(offline.code, 'PVE_NODE_OFFLINE');
  driver.client.nodes = async () => [{ node: 'west', status: 'online' }];
  assert.equal((await driver.testConnection()).ok, true);
});

async function mockPve() {
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    calls.push({ method: req.method, url: req.url, body: Object.fromEntries(body) });
    const send = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data }));
    };
    if (req.url === '/api2/json/access/ticket' && req.method === 'POST') return send({ ticket: 'ticket', CSRFPreventionToken: 'csrf' });
    if (req.url === '/api2/json/nodes') return send([{ node: 'pve', status: 'online' }]);
    if (req.url === '/api2/json/nodes/pve/qemu?full=1') return send([{ vmid:100, status:'running', diskread:'4096', diskwrite:0 }]);
    if (req.url === '/api2/json/nodes/pve/qemu' && req.method === 'GET') return send([{ vmid: 100, name: 'existing', status: 'running', cpus: 2, maxmem: 2048, maxdisk: 10240 }]);
    if (req.url === '/api2/json/cluster/nextid') return send('106');
    if (req.url === '/api2/json/nodes/pve/qemu' && req.method === 'POST') return send('UPID:create');
    if (req.url === '/api2/json/nodes/pve/qemu/9000/clone') return send('UPID:clone');
    if (req.url.startsWith('/api2/json/nodes/pve/tasks/') && req.url.endsWith('/status')) return send({ status: 'stopped', exitstatus: 'OK' });
    if (req.url === '/api2/json/nodes/pve/qemu/106/config' && req.method === 'GET') return send({ scsi0: 'local-lvm:vm-106-disk-0,size=10G' });
    if (req.url === '/api2/json/nodes/pve/qemu/107/config' && req.method === 'GET') return send({ virtio0: 'local-lvm:vm-107-disk-0,size=10G', scsi1: 'local-lvm:vm-107-disk-1,size=5G' });
    if (req.url === '/api2/json/nodes/pve/qemu/107/config' && req.method === 'POST') return send('UPID:configure107');
    if (req.url === '/api2/json/nodes/pve/qemu/107/resize' && req.method === 'PUT') return send('UPID:resize107');
    if (req.url === '/api2/json/nodes/pve/qemu/106/config' && req.method === 'POST') return send('UPID:configure');
    if (req.url === '/api2/json/nodes/pve/qemu/106/status/start') return send('UPID:start');
    if (req.url === '/api2/json/nodes/pve/qemu/106/status/current') return send({ status: 'running', vmid: 106 });
    if (req.url === '/api2/json/nodes/pve/qemu/106/status/stop') return send('UPID:stop');
    if (req.url.startsWith('/api2/json/nodes/pve/qemu/106?') && req.method === 'DELETE') return send('UPID:delete');
    if (req.url === '/api2/json/nodes/pve/qemu/106/vncproxy') return send({ ticket: 'vnc', port: 5900 });
    send({ message: 'not found' }, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, calls, endpoint: `http://127.0.0.1:${server.address().port}` };
}

test('only live PVE inventory opts in to QMP disk counters, with one request per node', async t => {
  const {server, endpoint, calls} = await mockPve();
  t.after(() => server.close());
  const driver = new PveDriver({ nodeName:'pve', endpoint, apiToken:'test' });
  const [basic] = await driver.listVms();
  const [live] = await driver.listVms({full:true});
  assert.equal(basic.diskread, null);
  assert.equal(live.diskread, 4096);
  assert.equal(live.diskwrite, 0);
  assert.deepEqual(calls.map(call => call.url), ['/api2/json/nodes/pve/qemu', '/api2/json/nodes/pve/qemu?full=1']);
});

test('PVE client authenticates with ticket, preserves CSRF and polls UPID', async () => {
  const env = await mockPve();
  try {
    const client = new PveClient({ endpoint: env.endpoint, username: 'root@pam', password: 'secret', tlsVerify: false });
    const nodes = await client.nodes();
    assert.equal(nodes[0].node, 'pve');
    const task = await client.startVm('pve', 106);
    assert.equal(task, 'UPID:start');
    const result = await client.waitForTask('pve', task, { intervalMs: 1 });
    assert.equal(result.exitstatus, 'OK');
    const ticketCall = env.calls.find((call) => call.url.endsWith('/access/ticket'));
    assert.equal(ticketCall.body.username, 'root@pam');
    const startCall = env.calls.find((call) => call.url.endsWith('/status/start'));
    assert.equal(startCall.method, 'POST');
  } finally { env.server.close(); }
});

test('PVE driver imports a cloud image, configures network and runs lifecycle', async () => {
  const env = await mockPve();
  try {
    const client = new PveClient({ endpoint: env.endpoint, username: 'root@pam', password: 'secret', tlsVerify: false });
    const driver = new PveDriver({ nodeId: 'hk-1', nodeName: 'pve', storage: 'local-lvm', defaultBridge: 'vmbr0', client });
    const created = await driver.create({
      vmid: 106, name: 'idc-test', cores: 2, memoryMB: 2048, diskGB: 10,
      importFrom: '/var/lib/vz/template/iso/jammy-server-cloudimg-amd64.img',
      ipconfig0: 'ip=192.168.9.240/24,gw=192.168.9.1', password: 'test-password', sshPublicKey: 'ssh-ed25519 AAAATEST',
    });
    assert.equal(created.vmid, '106');
    const createCall = env.calls.find((call) => call.url === '/api2/json/nodes/pve/qemu' && call.method === 'POST');
    assert.match(createCall.body.scsi0, /import-from=/);
    assert.match(createCall.body.net0, /bridge=vmbr0/);
    const configureCall = env.calls.find((call) => call.url.endsWith('/qemu/106/config') && call.method === 'POST');
    assert.equal(configureCall.body.ipconfig0, 'ip=192.168.9.240/24,gw=192.168.9.1');
    const running = await driver.start(106);
    assert.equal(running.status, 'running');
    await driver.stop(106);
    await driver.destroy(106);
  } finally { env.server.close(); }
});

test('explicit PVE deletion clears protection with the current digest before deleting', async () => {
  const calls = [];
  const config = { protection: 1, digest: 'original' };
  const client = Object.assign(new PveClient(), {
    vmConfig: async () => { calls.push('config'); return { ...config }; },
    configureVm: async (node, vmid, patch) => {
      assert.equal(node, 'pve');
      assert.equal(vmid, '106');
      assert.deepEqual(patch, { digest: 'original', protection: 0 });
      calls.push('unprotect');
      Object.assign(config, { protection: 0, digest: 'updated' });
      return 'UPID:configure';
    },
    deleteVm: async () => { calls.push('delete'); return 'UPID:delete'; },
    waitForTask: async (_node, task) => { calls.push(task); },
  });
  const driver = new PveDriver({ nodeName: 'pve', client });
  assert.deepEqual(await driver.destroy('106', { removeProtection: true }), { vmid: '106', deleted: true });
  assert.deepEqual(calls, ['config', 'unprotect', 'UPID:configure', 'config', 'delete', 'UPID:delete']);
});

for (const scenario of ['unprotected', 'default', 'missing-digest', 'still-protected', 'read-failed', 'update-failed']) {
  test('PVE deletion protection handling ' + scenario, async () => {
    const calls = [];
    const config = { protection: scenario === 'unprotected' ? 0 : 1, digest: scenario === 'missing-digest' ? '' : 'original' };
    const client = Object.assign(new PveClient(), {
      vmConfig: async () => {
        calls.push('config');
        if (scenario === 'read-failed') throw new Error('config unavailable');
        return { ...config };
      },
      configureVm: async () => {
        calls.push('unprotect');
        if (scenario === 'update-failed') throw new Error('digest changed');
        return null;
      },
      deleteVm: async () => {
        calls.push('delete');
        if (config.protection) throw new Error('protection mode enabled');
        return 'UPID:delete';
      },
      waitForTask: async () => {},
    });
    const driver = new PveDriver({ nodeName: 'pve', client });
    const deletion = () => scenario === 'default' ? driver.destroy('106') : driver.destroy('106', { removeProtection: true });
    if (scenario === 'unprotected') {
      assert.equal((await deletion()).deleted, true);
      assert.deepEqual(calls, ['config', 'delete']);
    } else {
      const errors = { default: /protection mode enabled/, 'missing-digest': /配置版本/, 'still-protected': /删除保护尚未解除/,
        'read-failed': /config unavailable/, 'update-failed': /digest changed/ };
      await assert.rejects(deletion, errors[scenario]);
      assert.equal(calls.includes('delete'), scenario === 'default');
      if (scenario === 'default') assert.deepEqual(calls, ['delete']);
      if (scenario === 'missing-digest') assert.deepEqual(calls, ['config']);
    }
  });
}

test('PVE driver handles guest powerdown timeout without forcing a running VM off', async () => {
  const calls = [];
  let state = 'running';
  const client = new PveClient();
  client.rebootVm = async () => 'UPID:reboot';
  client.stopVm = async () => assert.fail('must not forcibly stop the VM');
  client.startVm = async () => { calls.push('start'); state = 'running'; return 'UPID:start'; };
  client.waitForTask = async (_node, task) => {
    if (task === 'UPID:reboot') throw Object.assign(new Error('VM quit/powerdown failed - got timeout'), { code: 'PVE_TASK_FAILED' });
    calls.push(task);
  };
  client.vmStatus = async () => ({ status: state, vmid: 106 });
  const driver = new PveDriver({ nodeId: 'hk-1', nodeName: 'pve', client });
  await assert.rejects(() => driver.reboot(106), { code: 'PVE_VM_REBOOT_TIMEOUT', status: 504 });
  assert.deepEqual(calls, []);
  state = 'stopped';
  const result = await driver.reboot(106);
  assert.equal(result.status, 'running');
  assert.deepEqual(calls, ['start', 'UPID:start']);
});

function reinstallFixture({ failStart = false, snapshots = [], extraDisk = false, windows = false } = {}) {
  const client = new PveClient();
  const driver = new PveDriver({ nodeName: 'pve', client });
  const originalDisk = 'local-lvm:vm-106-disk-0';
  const newDisk = 'local-lvm:vm-106-disk-1';
  const source = 'local-lvm:base-9000-disk-0';
  const stagingSlot = extraDisk ? 'scsi2' : 'scsi1';
  const hardware = windows ? { ostype: 'win11', citype: 'configdrive2', bios: 'ovmf', scsihw: 'virtio-scsi-single' } : {};
  const config = {
    digest: '1', description: 'idc-instance:reinstall-106', boot: 'order=scsi0;net0', ciuser: 'root',
    scsi0: originalDisk + ',size=32G,iothread=1', ide2: 'local-lvm:vm-106-cloudinit,media=cdrom',
    net0: 'virtio=BC:24:11:AA:BB:01,bridge=vmbr1,tag=42,firewall=1,rate=100',
    ipconfig0: 'ip=192.0.2.106/24,gw=192.0.2.1', memory: 4096, cores: 2,
    ...hardware, ...(extraDisk && { scsi1: 'local-lvm:vm-106-disk-2,size=10G' }),
  };
  const template = { template: 1, boot: 'order=scsi0', scsi0: source + ',size=8G', ide2: 'local-lvm:vm-9000-cloudinit,media=cdrom', ...hardware };
  const original = { ...config };
  let status = 'running';
  const events = [];
  const volume = value => value.split(',')[0];
  const retire = value => {
    const unused = ['unused0', 'unused1'].find(key => !config[key]);
    assert.ok(unused);
    config[unused] = volume(value);
  };
  const updateDigest = () => { config.digest = String(Number(config.digest) + 1); };
  client.vmConfig = async (_node, vmid) => ({ ...(String(vmid) === '9000' ? template : config) });
  client.listSnapshots = async () => [{ name: 'current' }, ...snapshots];
  client.vmStatus = async () => ({ status });
  client.waitForTask = async () => {};
  client.shutdownVm = async () => { events.push('shutdown'); status = 'stopped'; return 'UPID:shutdown'; };
  client.startVm = async () => {
    events.push('start');
    if (failStart && volume(config.scsi0) === newDisk) throw new Error('start failed');
    status = 'running';
    return 'UPID:start';
  };
  client.deleteVm = async () => assert.fail('reinstallation must preserve the VM');
  client.deleteStorageVolume = async (_node, storage, volid) => {
    assert.equal(storage, 'local-lvm');
    assert.equal(volid, originalDisk);
    events.push('delete-old-disk');
    return 'UPID:delete-old-disk';
  };
  client.configureVm = async (_node, vmid, { digest, delete: remove, ...patch }) => {
    assert.equal(String(vmid), '106');
    assert.equal(digest, config.digest);
    if (!remove?.startsWith('unused')) assert.equal(status, 'stopped');
    if (patch[stagingSlot]?.includes('import-from=')) {
      assert.equal(patch[stagingSlot], 'local-lvm:0,import-from=' + source);
      assert.equal(config.scsi0, original.scsi0);
      config[stagingSlot] = newDisk + ',size=8G';
      events.push('import');
    } else {
      for (const key of (remove || '').split(',').filter(Boolean)) {
        if (key === stagingSlot) retire(config[key]);
        delete config[key];
      }
      if (patch.scsi0 && volume(patch.scsi0) !== volume(config.scsi0)) {
        retire(config.scsi0);
        for (const key of ['unused0', 'unused1']) if (config[key] === volume(patch.scsi0)) delete config[key];
        events.push(volume(patch.scsi0) === newDisk ? 'switch' : 'restore');
      }
      Object.assign(config, patch);
    }
    updateDigest();
    return 'UPID:config';
  };
  client.resizeDisk = async (_node, _vmid, key, size, { digest }) => {
    assert.equal(key, stagingSlot);
    assert.equal(size, '32G');
    assert.equal(digest, config.digest);
    config[stagingSlot] = newDisk + ',size=' + size;
    updateDigest();
    events.push('resize');
    return 'UPID:resize';
  };
  const reinstall = (overrides = {}) => driver.reinstall('106', {
    templateVmid: '9000', diskGB: 32, password: 'Next-Password123!', previousPassword: 'Previous-Password123!',
    vmIdentity: 'reinstall-106', expectedDigest: original.digest, ...overrides,
  });
  return { reinstall, config, original, originalDisk, newDisk, events, client, template };
}

test('PVE reinstall imports and resizes a replacement before switching the original VM', async () => {
  const { reinstall, config, original, originalDisk, newDisk, events } = reinstallFixture();
  assert.equal(PveDriver.capabilities.reinstall, true);
  assert.deepEqual(await reinstall(), { guestOsFamily: 'linux', username: 'root', previousSystemDiskDeleted: true });
  assert.deepEqual(events, ['shutdown', 'import', 'resize', 'switch', 'start', 'delete-old-disk']);
  assert.equal(config.scsi0, newDisk + ',iothread=1');
  assert.equal(config.cipassword, 'Next-Password123!');
  assert.equal(config.unused1, undefined);
  assert.equal(config.scsi1, undefined);
  for (const key of ['description', 'net0', 'ipconfig0', 'ide2', 'memory', 'cores']) assert.equal(config[key], original[key]);
});

test('PVE reinstall restores the previous system disk and credentials if starting the replacement fails', async () => {
  const { reinstall, config, original, events } = reinstallFixture({ failStart: true });
  await assert.rejects(reinstall, /start failed/);
  assert.deepEqual(events, ['shutdown', 'import', 'resize', 'switch', 'start', 'restore', 'start']);
  assert.equal(config.scsi0, original.scsi0);
  assert.equal(config.boot, original.boot);
  assert.equal(config.cipassword, 'Previous-Password123!');
  assert.equal(Object.keys(config).some(key => key.startsWith('unused')), false);
});

test('PVE reinstall leaves concurrent edits intact when the disk switch conflicts', async () => {
  const { reinstall, config, original, client, events } = reinstallFixture();
  const configure = client.configureVm;
  client.configureVm = async (node, vmid, patch) => {
    if (patch.delete === 'scsi1' && patch.scsi0 !== original.scsi0) {
      config.boot = 'order=net0';
      config.ciuser = 'operator';
      config.digest = 'conflict';
      throw new Error('digest conflict');
    }
    return configure(node, vmid, patch);
  };
  await assert.rejects(reinstall, /digest conflict/);
  assert.deepEqual(events, ['shutdown', 'import', 'resize']);
  assert.equal(config.scsi0, original.scsi0);
  assert.equal(config.boot, 'order=net0');
  assert.equal(config.ciuser, 'operator');
  assert.equal(config.cipassword, undefined);
});

test('PVE reinstall never resizes or removes foreign or previously detached volumes', async () => {
  for (const volume of ['local-lvm:vm-107-disk-1', 'local-lvm:vm-106-disk-3']) {
    const { reinstall, config, client, events } = reinstallFixture();
    config.unused0 = 'local-lvm:vm-106-disk-3';
    const configure = client.configureVm;
    client.configureVm = async (...args) => {
      const task = await configure(...args);
      config.scsi1 = volume + ',size=8G';
      return task;
    };
    await assert.rejects(reinstall, /Unexpected PVE disk import/);
    assert.deepEqual(events, ['shutdown', 'import']);
    assert.equal(config.scsi1, volume + ',size=8G');
  }
});

test('PVE reinstall rejects oversized templates before shutdown', async () => {
  const { reinstall, template, events } = reinstallFixture();
  template.scsi0 = 'local-lvm:base-9000-disk-0,size=64G';
  await assert.rejects(reinstall, { code: 'PVE_REINSTALL_TEMPLATE_INCOMPATIBLE' });
  assert.deepEqual(events, []);
});

test('PVE reinstall preserves attached data disks and still blocks snapshots', async () => {
  const dataDisk = reinstallFixture({ extraDisk: true });
  assert.deepEqual(await dataDisk.reinstall(), { guestOsFamily: 'linux', username: 'root', previousSystemDiskDeleted: true });
  assert.deepEqual(dataDisk.events, ['shutdown', 'import', 'resize', 'switch', 'start', 'delete-old-disk']);
  assert.equal(dataDisk.config.scsi1, dataDisk.original.scsi1);
  assert.equal(dataDisk.config.scsi0, dataDisk.newDisk + ',iothread=1');
  assert.equal(dataDisk.config.unused1, undefined);
  assert.equal(dataDisk.config.scsi2, undefined);
  const snapshot = reinstallFixture({ snapshots: [{ name: 'before' }] });
  await assert.rejects(snapshot.reinstall, { code: 'PVE_REINSTALL_SNAPSHOTS' });
  assert.deepEqual(snapshot.events, []);
});

test('PVE reinstall uses the Windows administrator login and preserves ConfigDrive2', async () => {
  const { reinstall, config, events } = reinstallFixture({ windows: true });
  await assert.rejects(() => reinstall({ requestedSshKey: true }), { code: 'PVE_REINSTALL_WINDOWS_SSH' });
  assert.deepEqual(events, []);
  const result = await reinstall();
  assert.equal(result.guestOsFamily, 'windows');
  assert.equal(result.previousSystemDiskDeleted, true);
  assert.equal(config.ciuser, 'Administrator');
  assert.equal(config.citype, 'configdrive2');
  assert.equal(config.bios, 'ovmf');
});

test('PVE snapshot rollback preserves an already running VM', async () => {
  const client = new PveClient();
  const calls = [];
  let state = 'running';
  client.vmStatus = async () => ({ status: state });
  client.rollbackSnapshot = async (_node, _vmid, name) => {
    calls.push(name);
    state = 'stopped';
    return 'UPID:rollback';
  };
  client.startVm = async () => { state = 'running'; return 'UPID:start'; };
  client.waitForTask = async (_node, task) => { calls.push(task); };
  const driver = new PveDriver({ nodeName: 'pve', client });
  assert.equal((await driver.rollbackSnapshot(106, 'checkpoint')).status, 'running');
  state = 'stopped';
  assert.equal((await driver.rollbackSnapshot(106, 'checkpoint')).status, 'stopped');
  assert.deepEqual(calls, ['checkpoint', 'UPID:rollback', 'UPID:start', 'checkpoint', 'UPID:rollback']);
});

test('compute driver factory returns mock and pve drivers', async () => {
  const mock = createComputeDriver({ id: 'mock-1', driverType: 'mock' });
  const created = await mock.create({ name: 'demo', cores: 1, memoryMB: 512, diskGB: 5 });
  assert.equal(created.status, 'stopped');
  await mock.create({ vmid: '107', diskGB: 10, dataDiskGB: 25 });
  await mock.reinstall('107', { diskGB: 10 });
  assert.equal((await mock.status('107')).options.dataDiskGB, 25);
  const pve = createComputeDriver({ id: 'pve-1', driverType: 'pve', endpoint: 'https://127.0.0.1:8006', password: 'x', tlsVerify: false });
  assert.equal(pve.nodeId, 'pve-1');
  assert.equal(pve.client.tlsVerify, false);
});

test('direct PVE driver respects PVE_ENABLED toggle', () => {
  const baseEnv = { PVE_ENDPOINT: 'https://192.0.2.10:8006', PVE_PASSWORD: 'secret' };
  assert.equal(directPveEnabled({ ...baseEnv, PVE_ENABLED: '0' }), false);
  assert.equal(createDirectPveDriver({ ...baseEnv, PVE_ENABLED: '0' }), null);
  assert.equal(directPveEnabled(baseEnv), true);
  assert.equal(createDirectPveDriver(baseEnv).client.tlsVerify, true);
  assert.equal(createDirectPveDriver({ ...baseEnv, PVE_TLS_VERIFY: '0' }).client.tlsVerify, false);
  assert.equal(createDirectPveDriver({ ...baseEnv, PVE_TLS_VERIFY: '1' }).client.tlsVerify, true);
  assert.throws(() => createDirectPveDriver({ ...baseEnv, PVE_ENDPOINT: 'http://192.0.2.10:8006' }), /HTTPS/);
});

test('PVE driver clones template VM with non-scsi0 primary disk (virtio0) and defaults ciuser to root', async () => {
  const env = await mockPve();
  try {
    const client = new PveClient({ endpoint: env.endpoint, username: 'root@pam', password: 'secret', tlsVerify: false });
    const driver = new PveDriver({ nodeId: 'hk-1', nodeName: 'pve', storage: 'local-lvm', defaultBridge: 'vmbr0', client });
    const created = await driver.create({
      vmid: 107, name: 'tpl-vm', cores: 2, memoryMB: 2048, diskGB: 32, dataDiskGB: 100, templateVmid: '9000',
      ipconfig0: 'ip=192.168.9.241/24,gw=192.168.9.1', password: 'root-password-123',
    });
    assert.equal(created.source, 'template');
    const resizeCall = env.calls.find((call) => call.url === '/api2/json/nodes/pve/qemu/107/resize');
    assert.ok(resizeCall);
    assert.equal(resizeCall.body.disk, 'virtio0');
    assert.equal(resizeCall.body.size, '32G');
    const configCall = env.calls.find((call) => call.url === '/api2/json/nodes/pve/qemu/107/config' && call.method === 'POST');
    assert.equal(configCall.body.ciuser, 'root');
    assert.equal(configCall.body.scsi1, undefined);
    assert.equal(configCall.body.scsi2, 'local-lvm:100,discard=on');
  } finally { env.server.close(); }
});

test('Windows clone keeps ConfigDrive2 and template hardware and grows the boot disk to 50 GiB', async () => {
  const client = new PveClient();
  const cfg = { ostype: 'win11', citype: 'configdrive2', bios: 'ovmf', machine: 'pc-q35-11.1',
    net0: 'e1000=BC:24:11:01:02:03,bridge=vmbr0', boot: 'order=ide2;virtio1;scsi0',
    ide2: 'local-lvm:vm-108-cloudinit,media=cdrom', virtio1: 'local-lvm:vm-108-disk-1,size=32G',
    scsi0: 'local-lvm:vm-108-disk-0,size=10G', tpmstate0: 'local-lvm:vm-108-disk-2,version=v2.0',
    cicustom: 'user=local:snippets/linux.yml' };
  const calls = [];
  client.vmConfig = async (_node, vmid) => { calls.push(['config', String(vmid)]); return cfg; };
  client.cloneVm = async (_node, vmid) => { calls.push(['clone', String(vmid)]); return 'UPID:clone'; };
  client.waitForTask = async (_node, task, options) => { calls.push(['wait', task, options]); };
  client.configureVm = async (_node, _vmid, body) => { calls.push(['update', body]); };
  client.resizeDisk = async (_node, _vmid, disk, size) => { calls.push(['resize', disk, size]); };
  const driver = new PveDriver({ nodeName: 'pve', client });
  const password = 'Separate#22Password';
  await driver.create({ vmid: 108, templateVmid: 9000, diskGB: 50, guestOsFamily: 'windows', cloudUser: 'root',
    cloudInitCustom: 'user=local:snippets/linux.yml', password, vmPreferences: { bios: 'seabios', machine: 'i440fx' } });
  const body = calls.find(([op]) => op === 'update')[1];
  assert.equal(body.ciuser, 'Administrator');
  assert.equal(body.cipassword, password);
  assert.equal(body.citype, 'configdrive2');
  assert.equal(body.ostype, 'win11');
  assert.match(body.net0, /^e1000/);
  assert.equal(body.delete, 'cicustom');
  for (const key of ['bios', 'machine', 'tpmstate0', 'virtio1', 'cicustom']) assert.equal(body[key], undefined);
  assert.deepEqual(calls.find(([op]) => op === 'wait'), ['wait', 'UPID:clone', { timeoutMs: 21600000, intervalMs: 3000 }]);
  assert.deepEqual(calls.find(([op]) => op === 'resize'), ['resize', 'virtio1', '50G']);
});

test('a replacement clone strips inherited credentials and network settings and keeps autostart off', async () => {
  const client = new PveClient();
  const identity = '856a47c2-673b-421c-9a02-8c3423306750';
  client.cloneVm = async (_node, vmid, options) => {
    assert.equal(String(vmid), '38500');
    assert.equal(String(options.vmid), '38501');
    assert.equal(options.full, true);
    return 'UPID:new-clone';
  };
  client.waitForTask = async () => {};
  client.vmConfig = async () => ({
    description: 'idc-instance:' + identity, scsi0: 'local-lvm:vm-38501-disk-0,size=32G',
    sshkeys: 'inherited', cicustom: 'user=local:snippets/fixture.yml', nameserver: '10.10.2.3',
    net0: 'virtio,bridge=vmbr2,rate=10', net1: 'virtio,bridge=vmbr3,rate=10',
    ipconfig0: 'ip=dhcp', ipconfig1: 'ip6=auto', onboot: 1, digest: 'fixture-digest',
  });
  let body;
  client.configureVm = async (_node, _vmid, patch) => { body = patch; };
  const driver = new PveDriver({ client });
  await driver.create({ vmid: '38501', vmIdentity: identity, templateVmid: '38500', cleanTemplateClone: true,
    diskGB: 32, ipconfig0: 'ip=192.0.2.44/24',
    networkConfig: 'virtio=02:00:00:00:00:44,bridge=vmbr-public,link_down=1,trunks=200;201,firewall=0,mtu=1450,rate=5',
    password: 'test-only-password', bandwidthMbps: 80,
    nicBandwidthAllocation: { net0: 80 }, sockets: 1, cpuUnits: 100, cpuLimit: 2 });
  assert.deepEqual(body.delete.split(',').sort(), ['cicustom', 'ipconfig1', 'nameserver', 'net1', 'sshkeys']);
  assert.equal(body.net1, undefined);
  assert.equal(body.net0, 'virtio=02:00:00:00:00:44,bridge=vmbr-public,link_down=1,trunks=200;201,firewall=0,mtu=1450,rate=10');
  assert.equal(body.ipconfig0, 'ip=192.0.2.44/24');
  assert.equal(body.cipassword, 'test-only-password');
  assert.equal(body.digest, 'fixture-digest');
  assert.equal(body.onboot, 0);
  assert.equal(body.cpuunits, 100);
  assert.equal(body.cpulimit, 2);
});

test('PVE driver attaches new data disk on free slot and resizes existing data disk', async () => {
  const env = await mockPve();
  try {
    const client = new PveClient({ endpoint: env.endpoint, username: 'root@pam', password: 'secret', tlsVerify: false });
    const driver = new PveDriver({ nodeId: 'hk-1', nodeName: 'pve', storage: 'local-lvm', defaultBridge: 'vmbr0', client });
    // VM 106 only has scsi0=10G -> should attach scsi1=100G
    const attached = await driver.resizeOrAttachDataDisk(106, { targetSizeGB: 100 });
    assert.equal(attached.action, 'attached');
    assert.equal(attached.disk, 'scsi1');
    const cfgCall = env.calls.find((call) => call.url === '/api2/json/nodes/pve/qemu/106/config' && call.method === 'POST');
    assert.equal(cfgCall.body.scsi1, 'local-lvm:100,discard=on');
    // VM 107 has virtio0=10G and scsi1=5G -> should resize scsi1 to 200G
    const separate = await driver.resizeOrAttachDataDisk(107, { targetSizeGB: 100 });
    assert.equal(separate.disk, 'scsi2'); // Template's scsi1 is not managed.
    await assert.rejects(driver.resizeOrAttachDataDisk(107, { targetSizeGB: 200, existingSizeGB: 5 }), { code: 'PVE_DATA_DISK_UNVERIFIED' });
    const resized = await driver.resizeOrAttachDataDisk(107, { targetSizeGB: 200, dataDiskSlot: 'scsi1', existingSizeGB: 5 });
    assert.equal(resized.action, 'resized');
    assert.equal(resized.disk, 'scsi1');
    const resizeCall = env.calls.find((call) => call.url === '/api2/json/nodes/pve/qemu/107/resize' && call.body.disk === 'scsi1');
    assert.ok(resizeCall);
    assert.equal(resizeCall.body.size, '200G');
  } finally { env.server.close(); }
});

test('PveDriver.rescue stops running VM, mounts rescue ISO sequentially before setting boot order, preserves cloudinit ide2, and restores on exit', async () => {
  const calls = [];
  let vmState = 'running';
  let vmConfig = { scsi0: 'local-lvm:vm-108-disk-0,size=20G', ide2: 'local-lvm:vm-108-cloudinit,media=cdrom', boot: 'order=scsi0' };
  const client = new PveClient();
  client.vmConfig = async () => ({ ...vmConfig });
  client.storageContent = async (_node, storage, type) => {
    assert.equal(storage, 'local');
    assert.equal(type, 'iso');
    return [{ volid: 'local:iso/WePE_64.iso' }];
  };
  client.configureVm = async (_node, vmid, body) => {
    calls.push(['config', String(vmid), body]);
    if (body.delete) delete vmConfig[body.delete];
    else Object.assign(vmConfig, body);
    return 'UPID:cfg';
  };
  client.vmStatus = async (_node, vmid) => ({ status: vmState, vmid: String(vmid) });
  client.stopVm = async (_node, vmid) => { calls.push(['stop', String(vmid)]); vmState = 'stopped'; return 'UPID:stop'; };
  client.startVm = async (_node, vmid) => { calls.push(['start', String(vmid)]); vmState = 'running'; return 'UPID:start'; };
  client.waitForTask = async () => ({ status: 'stopped', exitstatus: 'OK' });
  const driver = new PveDriver({ nodeId: 'hk-1', nodeName: 'pve', client });
  await assert.rejects(driver.rescue('108', { mode: 'enter', iso: 'local:iso/missing.iso' }), { code: 'PVE_RESCUE_ISO_MISSING' });
  assert.deepEqual(calls, []);
  let plan;
  const entered = await driver.rescue('108', { mode: 'enter', iso: 'local:iso/WePE_64.iso', onPrepared: next => {
    assert.deepEqual(calls, []);
    plan = next;
  } });
  assert.equal(entered.restarted, true);
  assert.equal(entered.cdSlot, 'ide0');
  assert.equal(entered.boot, 'order=ide0;scsi0');
  assert.equal(vmConfig.ide2, 'local-lvm:vm-108-cloudinit,media=cdrom');
  assert.deepEqual(calls, [
    ['stop', '108'],
    ['config', '108', { ide0: 'local:iso/WePE_64.iso,media=cdrom' }],
    ['config', '108', { boot: 'order=ide0;scsi0' }],
    ['start', '108'],
  ]);
  calls.length = 0;
  const exited = await driver.rescue('108', { mode: 'exit', plan: { ...plan, phase: 'active' } });
  assert.equal(exited.restarted, true);
  assert.deepEqual(calls, [
    ['stop', '108'],
    ['config', '108', { delete: 'ide0' }],
    ['config', '108', { boot: 'order=scsi0' }],
    ['start', '108'],
  ]);
  assert.equal(vmConfig.ide0, undefined);
  assert.equal(vmConfig.ide2, 'local-lvm:vm-108-cloudinit,media=cdrom');
  calls.length = 0;
  for (const slot of ['ide0', 'ide1', 'ide3', 'sata0', 'sata1', 'sata2', 'sata3', 'sata4', 'sata5']) {
    vmConfig[slot] = 'local:iso/in-use.iso,media=cdrom';
  }
  await assert.rejects(driver.rescue('108', { mode: 'enter', iso: 'local:iso/WePE_64.iso' }), { code: 'PVE_RESCUE_CONFIG_UNSAFE' });
  assert.deepEqual(calls, []);
  vmConfig.ide0 = 'none,media=cdrom';
  const configureVm = client.configureVm;
  client.configureVm = async (node, vmid, body) => {
    if (body.boot) throw new Error('simulated outage');
    return configureVm(node, vmid, body);
  };
  await assert.rejects(driver.rescue('108', { mode: 'enter', iso: 'local:iso/WePE_64.iso', onPrepared: next => { plan = next; } }), /simulated outage/);
  assert.equal(vmConfig.ide0, 'local:iso/WePE_64.iso,media=cdrom');
  assert.equal(plan.phase, 'entering');
  client.configureVm = configureVm;
  vmConfig.smbios1 = 'uuid=11111111-2222-3333-4444-555555555555';
  await assert.rejects(driver.rescue('108', { mode: 'exit', plan }), { code: 'PVE_RESCUE_CONFIG_UNSAFE' });
  delete vmConfig.smbios1;
  await driver.rescue('108', { mode: 'exit', plan });
  assert.equal(vmConfig.ide0, 'none,media=cdrom');
  assert.equal(vmConfig.boot, 'order=scsi0');
  assert.equal(vmState, 'running');
});

test('PveDriver applies node-scoped vmPreferences (onboot, machine, bios, tpm, secureBoot, cpuType, disk flags) and enforces agent & net firewall', async () => {
  const env = await mockPve();
  try {
    const client = new PveClient({ endpoint: env.endpoint, username: 'root@pam', password: 'secret', tlsVerify: false });
    const driver = new PveDriver({
      nodeId: 'hk-pref',
      nodeName: 'pve',
      storage: 'local-lvm',
      defaultBridge: 'vmbr0',
      client,
      vmPreferences: {
        onboot: true,
        machine: 'q35',
        bios: 'ovmf',
        cpuType: 'host',
        scsihw: 'virtio-scsi-single',
        vga: 'std',
        osType: 'win11',
        netModel: 'e1000',
        balloon: false,
        numa: true,
        kvm: true,
        tablet: true,
        tpm: true,
        secureBoot: true,
        ssd: true,
        discard: true,
        iothread: true,
        cache: 'writeback',
        backupOnCreate: false,
      },
    });
    await driver.create({
      vmid: 106,
      name: 'pref-vm',
      cores: 4,
      memoryMB: 4096,
      diskGB: 10,
      dataDiskGB: 100,
      templateVmid: '9000',
      ipconfig0: 'ip=192.168.9.242/24,gw=192.168.9.1',
      password: 'root-password-123',
    });
    const cfgCall = env.calls.find((call) => call.url === '/api2/json/nodes/pve/qemu/106/config' && call.method === 'POST');
    assert.ok(cfgCall);
    assert.equal(cfgCall.body.onboot, '1');
    assert.equal(cfgCall.body.machine, 'q35');
    assert.equal(cfgCall.body.bios, 'ovmf');
    assert.equal(cfgCall.body.cpu, 'host');
    assert.equal(cfgCall.body.scsihw, 'virtio-scsi-single');
    assert.equal(cfgCall.body.vga, 'std');
    assert.equal(cfgCall.body.ostype, 'win11');
    assert.equal(cfgCall.body.balloon, '0');
    assert.equal(cfgCall.body.numa, '1');
    assert.equal(cfgCall.body.agent, 'enabled=1,fstrim_cloned_disks=1');
    assert.match(cfgCall.body.net0, /^e1000,bridge=vmbr0,firewall=1/);
    assert.match(cfgCall.body.efidisk0, /pre-enrolled-keys=1/);
    assert.match(cfgCall.body.tpmstate0, /version=v2.0/);
    assert.match(cfgCall.body.scsi0, /ssd=1/);
    assert.match(cfgCall.body.scsi0, /iothread=1/);
    assert.match(cfgCall.body.scsi0, /cache=writeback/);
    assert.match(cfgCall.body.scsi0, /backup=0/);
    assert.match(cfgCall.body.scsi1, /cache=writeback/);
    assert.match(cfgCall.body.scsi1, /backup=0/);
  } finally { env.server.close(); }
});

test('PVE clone guards inherited hardware and preserves the template EFI variable disk', async () => {
  const client = new PveClient();
  client.cloneVm = async () => 'UPID:clone';
  client.waitForTask = async () => {};
  const efi = 'local-lvm:vm-106-disk-1,efitype=4m,pre-enrolled-keys=1,size=4M';
  let config = {
    bios: 'ovmf', efidisk0: efi, cpu: 'cputype=host,flags=+pcid', vga: 'type=serial1',
    scsihw: 'virtio-scsi-pci', scsi0: 'local-lvm:vm-106-disk-0,iothread=1,size=10G',
  };
  let saved;
  client.vmConfig = async () => config;
  client.configureVm = async (_node, _vmid, body) => { saved = body; };
  const driver = new PveDriver({ client });
  const create = vmPreferences => driver.create({ vmid: 106, templateVmid: 9000, diskGB: 10, dataDiskGB: 25, vmPreferences });

  await create({ bios: 'inherit', secureBoot: false, kvm: false, cpuType: 'inherit', tablet: true, iothread: true });
  assert.equal(saved.efidisk0, undefined);
  assert.equal(saved.cpu, 'qemu64');
  assert.equal(saved.kvm, 0);
  assert.equal(saved.tablet, 0);
  assert.doesNotMatch(saved.scsi0, /iothread=/);
  assert.doesNotMatch(saved.scsi1, /iothread=/);

  await create({ bios: 'ovmf', secureBoot: false });
  assert.equal(saved.efidisk0, undefined);
  config.efidisk0 = efi.replace('pre-enrolled-keys=1', 'pre-enrolled-keys=0');
  await create({ bios: 'ovmf', secureBoot: true });
  assert.equal(saved.efidisk0, undefined); // Changing only the property does not enroll keys.

  config = { bios: 'ovmf', virtio0: 'local-lvm:vm-106-disk-0,ssd=1,size=10G' };
  await create({ bios: 'inherit', secureBoot: true, scsihw: 'inherit', iothread: true });
  assert.match(saved.efidisk0, /pre-enrolled-keys=0/);
  assert.doesNotMatch(saved.virtio0, /ssd=/);
  assert.match(saved.virtio0, /iothread=1/);
  assert.doesNotMatch(saved.scsi1, /iothread=/);

  await create({ bios: 'seabios', secureBoot: true, vga: 'serial0', tpm: true });
  assert.equal(saved.efidisk0, undefined);
  assert.match(saved.tpmstate0, /version=v2.0/);
  assert.equal(saved.serial0, 'socket');
  assert.equal(saved.tablet, 0);
});

test('PVE disks only request IO threads when the actual SCSI controller supports them', async () => {
  const client = new PveClient();
  let created, configured;
  client.request = async (_path, { body }) => { created = body; };
  client.vmConfig = async () => ({ scsihw: 'virtio-scsi-pci', scsi0: 'local-lvm:vm-106-disk-0,size=10G' });
  client.configureVm = async (_node, _vmid, body) => { configured = body; };
  const driver = new PveDriver({ client, vmPreferences: { iothread: true, scsihw: 'virtio-scsi-single' } });

  await driver.create({ vmid: 106, importFrom: 'local:import/test.qcow2', vmPreferences: { bios: 'seabios', secureBoot: true, scsihw: 'virtio-scsi-pci' } });
  assert.equal(created.efidisk0, undefined);
  assert.doesNotMatch(created.scsi0, /iothread=/);
  await driver.resizeOrAttachDataDisk(106, { targetSizeGB: 25 });
  assert.doesNotMatch(configured.scsi1, /iothread=/);
});

test('modern PVE defaults preserve template boot hardware and use native modern hardware for imports', async () => {
  const client = new PveClient();
  const driver = new PveDriver({ client, vmPreferences: MODERN_VM_PREFERENCES });
  const legacy = {
    machine: 'pc', bios: 'seabios', scsihw: 'lsi', vga: 'std', startup: '2,down=180',
    scsi0: 'local-lvm:vm-106-disk-0,aio=threads,size=10G',
  };
  client.cloneVm = async () => 'UPID:clone';
  client.waitForTask = async () => {};
  let saved, imported;
  client.vmConfig = async () => imported || legacy;
  client.configureVm = async (_node, _vmid, body) => { saved = body; };
  client.request = async (_path, { body }) => { imported = body; };

  await driver.create({ vmid: 106, templateVmid: 9000, cores: 4, bridge1: 'vmbr1' });
  for (const key of ['machine', 'bios', 'scsihw', 'vga', 'efidisk0', 'tpmstate0', 'startup']) {
    assert.equal(saved[key], undefined, key);
  }
  assert.equal(saved.cpu, 'x86-64-v2-AES');
  assert.equal(saved.cpuunits, 100);
  assert.equal(saved.hotplug, 'network,disk,usb');
  assert.match(saved.net0, /firewall=1,queues=4/);
  assert.match(saved.net1, /firewall=1,queues=4/);
  assert.doesNotMatch(saved.scsi0, /aio=|iothread=/);

  await driver.create({ vmid: 106, importFrom: 'local:import/test.qcow2' });
  assert.deepEqual([imported.machine, imported.bios, imported.scsihw, imported.vga], ['q35', 'ovmf', 'virtio-scsi-single', 'std']);
  assert.match(imported.efidisk0, /pre-enrolled-keys=0/);
  assert.match(imported.scsi0, /discard=on,ssd=1,iothread=1/);
  assert.equal(saved.efidisk0, undefined);
  assert.doesNotMatch(saved.net0, /queues=/);
});

test('advanced preferences set startup, hotplug and disk flags on the cloned virtual machine', async () => {
  const client = new PveClient();
  const config = {
    bios: 'ovmf', startup: '3,down=120', virtiofs0: 'share', scsihw: 'virtio-scsi-single',
    scsi0: 'local-lvm:vm-106-disk-0,size=10G',
  };
  client.vmConfig = async () => config;
  client.cloneVm = async () => 'UPID:clone';
  client.waitForTask = async () => {};
  const calls = [];
  client.configureVm = async (_node, _vmid, body) => calls.push(body);
  client.resizeDisk = async (_node, _vmid, disk, size) => calls.push({ disk, size });
  const driver = new PveDriver({ client, vmPreferences: {
    ...MODERN_VM_PREFERENCES, bios: 'ovmf', onboot: true, startupUpDelay: 15, startupOrder: 0,
    memory: 4096, balloonMinMB: 2048, acpi: 'off', rtc: 'utc', numa: true, hotplug: 'disk,cpu,memory',
    netQueues: 8, diskAio: 'threads',
  } });
  await driver.create({ vmid: 106, templateVmid: 9000, cores: 2, memoryMB: 1024, diskGB: 20, dataDiskGB: 50 });
  const [saved, resize] = calls;
  assert.deepEqual(resize, { disk: 'scsi0', size: '20G' });
  assert.equal(saved.startup, 'order=0,up=15,down=120');
  assert.equal(saved.balloon, 1024);
  assert.equal(saved.acpi, 0);
  assert.equal(saved.localtime, 0);
  assert.equal(saved.hotplug, 'disk');
  assert.match(saved.net0, /queues=2/);
  assert.match(saved.efidisk0, /pre-enrolled-keys=0/);
  for (const key of ['scsi0', 'scsi1']) assert.match(saved[key], /aio=threads/);
});

// A plan's bandwidth is a total for the VM. With two interfaces each one gets half of it, so the two together
// cannot exceed what the customer bought. The interfaces are written by the configure step after the create.
test('a VM with two network interfaces gets the plan bandwidth split between them', async () => {
  const env = await mockPve();
  try {
  const client = new PveClient({ endpoint: env.endpoint, username: 'root@pam', password: 'secret', tlsVerify: false });
  const driver = new PveDriver({ nodeId: 'hk-1', nodeName: 'pve', storage: 'local-lvm', defaultBridge: 'vmbr0', client });
  // Create one VM and return the interface lines it was configured with.
  const configured = async (vmid, options) => {
  env.calls.length = 0;
  await driver.create({
  vmid, cores: 2, memoryMB: 2048, diskGB: 10, importFrom: '/var/lib/vz/template/iso/jammy-server-cloudimg-amd64.img',
  ipconfig0: 'ip=192.168.9.241/24,gw=192.168.9.1', password: 'test-password', sshPublicKey: 'ssh-ed25519 AAAATEST',
  bridge: 'vmbr0', bandwidthMbps: 100, ...options,
  });
  const call = env.calls.filter(item => item.url.endsWith('/qemu/' + vmid + '/config') && item.method === 'POST').at(-1);
  return { net0: call.body.net0, net1: call.body.net1 };
  };
  // IPv6 on a second bridge is what gives the VM a second interface.
  const dual = await configured(107, { name: 'idc-dual', ipconfig1: 'ip6=2001:db8::7/64', bridge1: 'vmbr1' });
  // PVE's rate is in MB/s: 50 Mbps is 6.25 MB/s on each interface.
  assert.match(dual.net0, /(?:^|,)rate=6\.25(?:,|$)/);
  assert.match(dual.net1, /bridge=vmbr1/);
  assert.match(dual.net1, /(?:^|,)rate=6\.25(?:,|$)/);
  // With one interface the whole plan goes to it.
  // 107 is one of the two VM numbers the fake PVE answers for; the calls of the first VM were cleared above.
  const single = await configured(107, { name: 'idc-single' });
  assert.match(single.net0, /(?:^|,)rate=12\.5(?:,|$)/);
  assert.equal(single.net1, undefined);
  } finally { env.server.close(); }
});
