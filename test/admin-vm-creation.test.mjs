import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { PveDriver } from '../src/compute/pve-driver.mjs';
import { runJobs } from '../src/jobs.mjs';
import { addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port;
}

test('administrators can queue a custom VM or clone a real PVE template and resume polling the PVE task', async t => {
  const writes = [];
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
    else if (path.includes('/tasks/')) data = settled ? { status: 'stopped', exitstatus: 'OK' } : { status: 'running' };
    else { res.writeHead(404).end(); return; }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data }));
  }));

  const store = await createTestStore();
  store.write(db => {
    addUser(db, { name: 'Admin', email: 'admin@example.test', role: 'admin', password: 'admin-password-123' });
    addUser(db, { name: 'Customer', email: 'customer@example.test', password: 'customer-password-123' });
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
  assert.deepEqual((await call(options, null, admin)).data, {
    storages: ['local-lvm'], bridges: ['vmbr1'], isos: ['local:iso/debian.iso'],
    templates: [{ vmid: '900', name: 'debian-template' }], isoListIncomplete: false,
    defaultBridge: 'vmbr1', defaultStorage: 'local-lvm', vmid: '100',
  });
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
  assert.equal(writes.length, 2);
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
  assert.equal(writes.length, 2, 'polling must only read the previous UPID');
  assert.deepEqual(getJob(cloneJob).result, { nodeId: 'direct', vmid: '101', name: 'vm-clone' });
  assert.equal(getJob(customJob).status, 'completed');
  assert.equal(store.read().orders.length, 0);
  assert.equal(store.read().instances.length, 0);
});
