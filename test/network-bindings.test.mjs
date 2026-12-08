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
import { SecretVault } from '../src/vault.mjs';

async function call(base, path, options = {}, state = {}) {
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

test('node network bindings and capacity are node-scoped', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-bindings-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const app = createApp({ store, vault: new SecretVault('test-vault-key-32-bytes-long-value'), pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    await call(base, '/admin/compute-nodes', { method: 'POST', body: { id: 'hk-1', name: 'HK', driverType: 'mock', capacity: { cpuBase: 16, cpuOvercommit: 2, memMbBase: 32768, memOvercommit: 1.5, diskGbBase: 500 } } }, admin);
    const binding = await call(base, '/admin/network-bindings', { method: 'PUT', body: { nodeId: 'hk-1', dedicatedBridge: 'vmbr1', dedicatedType: 'vlan-aware', dedicatedVlanTag: 100, natBridge: 'vmbr0', natType: 'linux-bridge' } }, admin);
    assert.equal(binding.data.data.natBridge, 'vmbr0');
    assert.equal(binding.data.data.dedicatedVlanTag, 100);
    const listed = await call(base, '/admin/network-bindings', {}, admin);
    assert.equal(listed.data.data.bindings.length, 1);
    const capacity = await call(base, '/admin/capacity', {}, admin);
    assert.equal(capacity.data.data[0].capacity.cpu, 32);
    assert.equal(capacity.data.data[0].available.diskGB, 500);
    const deleted = await call(base, '/admin/network-bindings/hk-1', { method: 'DELETE' }, admin);
    assert.equal(deleted.data.data.nodeId, 'hk-1');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('POST /admin/compute-nodes/:id/discover returns real/mock bridges and storage for binding UI autofill', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-bind-discover-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const app = createApp({ store, bootstrapAdmin: false, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    await call(base, '/admin/compute-nodes', { method: 'POST', body: { id: 'mock-disc', name: 'Mock Disc', driverType: 'mock' } }, admin);
    const disc = await call(base, '/admin/compute-nodes/mock-disc/discover', { method: 'POST', body: {} }, admin);
    assert.equal(disc.response.status, 200);
    assert.ok(disc.data.data.networks.some((n) => n.iface === 'vmbr0'));
    assert.ok(disc.data.data.networks.some((n) => n.iface === 'vmbr1' && n.vlanAware === true));
    assert.ok(disc.data.data.storage.some((s) => s.storage === 'local-lvm'));
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('POST /admin/compute-nodes/discover probes unsaved node credentials for new-node wizard autofill', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-new-discover-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const app = createApp({ store, bootstrapAdmin: false, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const disc = await call(base, '/admin/compute-nodes/discover', { method: 'POST', body: { id: 'unsaved-hk', name: 'Unsaved HK', driverType: 'mock' } }, admin);
    assert.equal(disc.response.status, 200);
    assert.ok(disc.data.data.networks.some((n) => n.iface === 'vmbr0'));
    assert.ok(disc.data.data.storage.some((s) => s.storage === 'local-lvm'));
    const list = await call(base, '/admin/compute-nodes', {}, admin);
    assert.equal(list.data.data.nodes.length, 0);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
