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
import { MODERN_VM_PREFERENCES } from '../src/vm-preferences.mjs';

async function call(base, path, options = {}, state = {}) {
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

test('admin compute node CRUD encrypts credentials and tests mock nodes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-nodes-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const vault = new SecretVault('test-vault-key-32-bytes-long-value');
  const app = createApp({ store, vault, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const created = await call(base, '/admin/compute-nodes', { method: 'POST', body: { id: 'hk-1', name: 'HK 1', driverType: 'mock', pve: { endpoint: 'https://192.0.2.1:8006', nodeName: 'pve', storage: 'local-lvm', bridge: 'vmbr0' }, capacity: { cpuBase: 16, memMbBase: 32768 }, pveToken: 'secret-token' } }, admin);
    assert.equal(created.response.status, 200);
    assert.equal(created.data.data.id, 'hk-1');
    assert.equal(created.data.data.hasPveAuth, true);
    assert.equal(created.data.data.pveToken, undefined);
    assert.equal(created.data.data.pveAuthEnc, undefined);
    assert.deepEqual(created.data.data.pve.vmPreferences, MODERN_VM_PREFERENCES);
    const list = await call(base, '/admin/compute-nodes', {}, admin);
    assert.equal(list.data.data.nodes.length, 1);
    assert.deepEqual(list.data.data.vmPreferencePreset, created.data.data.pve.vmPreferences);
    const tested = await call(base, '/admin/compute-nodes/hk-1/test', { method: 'POST', body: {} }, admin);
    assert.equal(tested.data.data.ok, true);
    const updated = await call(base, '/admin/compute-nodes/hk-1', { method: 'PATCH', body: { name: 'HK 1 Updated', bandwidth: { maxMbps: 100 } } }, admin);
    assert.equal(updated.data.data.name, 'HK 1 Updated');
    const prefUpd = await call(base, '/admin/compute-nodes/hk-1', { method: 'PATCH', body: { pve: { vmPreferences: { onboot: true, machine: 'q35', bios: 'ovmf', tpm: true, secureBoot: true, cpuType: 'host', ssd: true, discard: true, cache: 'writeback' } } } }, admin);
    assert.equal(prefUpd.response.status, 200);
    assert.equal(prefUpd.data.data.pve.vmPreferences.onboot, true);
    assert.equal(prefUpd.data.data.pve.vmPreferences.machine, 'q35');
    assert.equal(prefUpd.data.data.pve.vmPreferences.bios, 'ovmf');
    assert.equal(prefUpd.data.data.pve.vmPreferences.tpm, true);
    assert.equal(prefUpd.data.data.pve.vmPreferences.secureBoot, true);
    assert.equal(prefUpd.data.data.pve.vmPreferences.cpuType, 'host');
    assert.equal(prefUpd.data.data.pve.vmPreferences.cache, 'writeback');
    const preferencePatch = vmPreferences => call(base, '/admin/compute-nodes/hk-1', { method: 'PATCH', body: { pve: { vmPreferences } } }, admin);
    const legacyBios = await preferencePatch({
      bios: 'seabios', secureBoot: true, kvm: false, vga: 'serial0', tablet: true, scsihw: 'lsi', iothread: true,
    });
    assert.equal(legacyBios.response.status, 200);
    const prefs = legacyBios.data.data.pve.vmPreferences;
    assert.equal(prefs.bios, 'seabios');
    assert.equal(prefs.secureBoot, false);
    assert.equal(prefs.tpm, true); // vTPM is separate from the UEFI key option.
    assert.equal(prefs.cpuType, 'qemu64');
    assert.equal(prefs.tablet, false);
    assert.equal(prefs.iothread, false);
    const templateBios = await preferencePatch({ bios: 'inherit', secureBoot: true });
    assert.equal(templateBios.data.data.pve.vmPreferences.secureBoot, false);
    const backToUefi = await preferencePatch({ bios: 'ovmf' });
    assert.equal(backToUefi.data.data.pve.vmPreferences.secureBoot, false);
    const advanced = await preferencePatch({
      numa: true, hotplug: 'disk,network,memory,network', balloonMinMB: 512, cpuUnits: 300,
      startupOrder: 0, startupUpDelay: 15, startupDownDelay: 120, rtc: 'utc', acpi: 'off', diskAio: 'threads', netQueues: 4,
    });
    assert.equal(advanced.response.status, 200);
    let readPrefs = (await call(base, '/admin/compute-nodes', {}, admin)).data.data.nodes[0].pve.vmPreferences;
    assert.equal(readPrefs.hotplug, 'network,disk');
    assert.equal(readPrefs.balloonMinMB, 512);
    assert.equal(readPrefs.cpuUnits, 300);
    assert.deepEqual([readPrefs.startupOrder, readPrefs.startupUpDelay, readPrefs.startupDownDelay], [0, 15, 120]);
    const incompatible = await preferencePatch({ numa: false, balloon: false, netModel: 'e1000e', cpuUnits: 10001, diskAio: 'native' });
    readPrefs = incompatible.data.data.pve.vmPreferences;
    assert.deepEqual([readPrefs.hotplug, readPrefs.balloonMinMB, readPrefs.netQueues, readPrefs.cpuUnits, readPrefs.diskAio],
      ['network,disk', null, null, null, 'auto']);
    const product = await call(base, '/admin/products', { method: 'POST', body: {
      name: '节点带宽测试', kind: 'cloud', region: 'HK', family: 'General', nodeId: 'hk-1', monthlyPrice: 1000, stock: 1,
      cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 1000, images: ['Debian'], maxNatRules: 0, maxSnapshots: 0, maxBackups: 0, active: true,
    } }, admin);
    assert.equal(product.response.status, 200);
    await call(base, '/admin/compute-nodes/hk-1', { method: 'PATCH', body: { bandwidth: { maxMbps: 50 } } }, admin);
    const quote = await call(base, '/quote', { method: 'POST', body: { productId: product.data.data.id, months: 1, quantity: 1 } });
    assert.equal(quote.response.status, 409);
    assert.equal(quote.data.error.code, 'NODE_BANDWIDTH_LIMIT_EXCEEDED');
    await call(base, `/admin/products/${product.data.data.id}`, { method: 'PATCH', body: { nodeId: null } }, admin);
    const deleted = await call(base, '/admin/compute-nodes/hk-1', { method: 'DELETE' }, admin);
    assert.equal(deleted.data.data.id, 'hk-1');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
