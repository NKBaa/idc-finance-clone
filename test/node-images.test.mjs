import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeComputeNode } from '../src/node-management.mjs';
import { SecretVault } from '../src/vault.mjs';
import { createNodeComponentJobHandlers } from '../src/node-components.mjs';
import { PveDriver } from '../src/compute/pve-driver.mjs';
import {
  deleteNodeImage, downloadNodeImage, isActiveNodeDownload, listNodeImages,
  parseNodeImageDownload, requireNodeImageTarget,
} from '../src/node-images.mjs';

const vault = new SecretVault('node-image-test-vault-key-32-bytes');
function node(overrides = {}) {
  return normalizeComputeNode({
    id: 'pve-images', name: 'Image node', driverType: 'pve',
    pve: { endpoint: 'https://192.0.2.20:8006', nodeName: 'pve01' },
    pvePassword: 'pve-test-password',
    ssh: { enabled: true, host: '192.0.2.20', port: 22, username: 'root', authType: 'password' },
    sshPassword: 'ssh-test-password',
    ...overrides,
  }, null, { vault });
}
function inventory(nodeRow) {
  return { computeNodes: [nodeRow], products: [], instances: [], asyncJobs: [] };
}
const driverFactory = () => ({
  async listIsoStorages() { return [{ storage: 'local', content: 'iso', active: 1, avail: 1000, shared: 0 }]; },
  async backupContent() { return [
    { volid: 'local:iso/rescue.iso', content: 'iso', size: 20 },
    { volid: 'local:iso/readme.txt', content: 'iso', size: 8 },
  ]; },
  async deleteIsoVolume(storage, volid) { return { storage, volid, deleted: true }; },
});

test('remote image inputs accept only safe HTTPS URLs, filenames and storage IDs', () => {
  const iso = parseNodeImageDownload({ url: 'https://downloads.example.org/images/rescue.iso?token=private#fragment', storage: 'local' });
  assert.equal(iso.filename, 'rescue.iso');
  assert.equal(iso.volid, 'local:iso/rescue.iso');
  assert.equal(iso.url, 'https://downloads.example.org/images/rescue.iso?token=private');
  assert.equal(parseNodeImageDownload({ url: 'https://images.example.org/ubuntu.qcow2' }).group, 'library');
  for (const url of ['http://downloads.example.org/a.iso', 'file:///etc/passwd', 'https://127.0.0.1/a.iso', 'https://[::1]/a.iso']) {
    assert.throws(() => parseNodeImageDownload({ url, storage: 'local' }), { code: 'IMAGE_URL_INVALID' });
  }
  assert.throws(() => parseNodeImageDownload({ url: 'https://example.org/a.iso', filename: '../bad.iso', storage: 'local' }), { code: 'IMAGE_INVALID' });
  assert.throws(() => parseNodeImageDownload({ url: 'https://example.org/a.iso', storage: 'local;rm' }), { code: 'IMAGE_INVALID' });
});

test('active image protection includes every queued PVE download type', () => {
  for (const type of ['node_component_install', 'node_template_import', 'node_image_download']) {
    assert.equal(isActiveNodeDownload({ type, status: 'running' }), true);
    assert.equal(isActiveNodeDownload({ type, status: 'completed' }), false);
  }
  assert.equal(isActiveNodeDownload({ type: 'node_maintenance', status: 'running' }), false);
});

test('node image inventory enumerates active ISO storage and reports unreadable stores', async () => {
  const current = node();
  const data = await listNodeImages({
    node: current, vault, db: inventory(current), driverFactory,
    sshRunner: async (_credentials, _command, options) => {
      options.onLine({ type: 'result', result: { files: [
        { group: 'library', filename: 'ubuntu.qcow2', size: 1024, modifiedAt: 10 },
      ] } });
      return { stdout: '', stderr: '', exitCode: 0 };
    },
  });
  assert.deepEqual(data.images.map(row => row.filename), ['rescue.iso', 'ubuntu.qcow2']);
  assert.equal(data.images[0].blocked, '');
  assert.equal(data.images[1].group, 'library');
  assert.deepEqual(data.storages.map(row => row.id), ['local']);

  const failed = await listNodeImages({
    node: current, vault, db: inventory(current),
    driverFactory: () => ({ async listIsoStorages() { throw new Error('PVE unavailable'); } }),
    sshRunner: async () => { throw new Error('SSH unavailable'); },
  });
  assert.deepEqual(failed.images, []);
  assert.equal(failed.warnings.length, 2);
});

test('ISO target must exist in an enabled ISO storage and refuse name collisions', async () => {
  const current = node();
  const target = parseNodeImageDownload({ url: 'https://example.org/rescue.iso', storage: 'local' });
  await assert.rejects(requireNodeImageTarget(current, vault, target, () => ({
    async listIsoStorages() { return [{ storage: 'local', active: 0 }]; },
  })), { code: 'IMAGE_STORAGE_UNAVAILABLE' });
  await assert.rejects(requireNodeImageTarget(current, vault, target, driverFactory), { code: 'IMAGE_ALREADY_EXISTS' });
});

test('deletion re-checks VM image usage before SSH or storage removal', async () => {
  const current = node({ pve: { endpoint: 'https://192.0.2.20:8006', nodeName: 'pve01', rescueIso: 'local:iso/rescue.iso' } });
  let sshCalls = 0;
  await assert.rejects(deleteNodeImage({
    store: { read: () => inventory(current) }, node: current, vault, group: 'iso', filename: 'rescue.iso', storage: 'local', driverFactory,
    sshRunner: async () => { sshCalls += 1; return { stdout: '' }; },
  }), { code: 'IMAGE_IN_USE' });
  assert.equal(sshCalls, 0);

  const freeNode = node();
  let deleted = 0;
  const result = await deleteNodeImage({
    store: { read: () => inventory(freeNode) }, node: freeNode, vault, group: 'iso', filename: 'rescue.iso', storage: 'local',
    driverFactory: () => ({ ...driverFactory(), async deleteIsoVolume() { deleted += 1; return { deleted: true }; } }),
    sshRunner: async (_credentials, _command, options) => {
      const input = JSON.parse(options.input);
      assert.equal(input.action, 'check');
      assert.equal(input.shared, false);
      options.onLine({ type: 'result', result: { ok: true } });
      return { stdout: '', stderr: '', exitCode: 0 };
    },
  });
  assert.equal(result.deleted, true);
  assert.equal(deleted, 1);
});

test('the CD volume restored after rescue is protected even while unmounted', async () => {
  const current = node();
  const db = inventory(current);
  db.instances.push({ pve: { nodeId: current.id }, rescueMode: true, rescuePrevSlotVal: 'local:iso/rescue.iso,media=cdrom' });
  const listed = await listNodeImages({ node: current, vault, db, driverFactory,
    sshRunner: async (_credentials, _command, options) => options.onLine({ type: 'result', result: { files: [] } }),
  });
  assert.match(listed.images[0].blocked, /救援配置正在引用/);
  await assert.rejects(deleteNodeImage({ store: { read: () => db }, node: current, vault, group: 'iso',
    filename: 'rescue.iso', storage: 'local', driverFactory, sshRunner: async () => assert.fail('must block before SSH'),
  }), { code: 'IMAGE_IN_USE' });
});

test('unknown storage scope is conservative and API flags distinguish local and shared ISO', async () => {
  const storages = ['local', 'shared-dir', 'nfs', 'unknown'].map(storage => ({ storage, active: 1, content: 'iso' }));
  const driver = new PveDriver({ nodeName: 'pve01', endpoint: 'https://192.0.2.20:8006', username: 'root@pam', password: 'test' });
  driver.client = {
    async storage() { return [{ ...storages[0], shared: 0 }, storages[1], { ...storages[2], type: 'nfs' }, storages[3]]; },
    async storageConfigs() { return [{ storage: 'shared-dir', type: 'dir', shared: 1 }]; },
  };
  assert.deepEqual((await driver.listIsoStorages()).map(row => row.shared), [false, true, true, null]);
  driver.client.storageConfigs = async () => { throw new Error('not permitted'); };
  assert.deepEqual((await driver.listIsoStorages()).map(row => row.shared), [false, null, true, null]);
});

test('retry checks online ISO storage and sends the same publication ID after losing the SSH result', async () => {
  const current = node();
  const active = { id: 17, type: 'node_image_download', targetId: current.id, createdAt: '2026-12-07T00:00:00Z',
    payload: { url: 'https://example.org/rescue.iso', storage: 'local', filename: 'rescue.iso' } };
  const ids = [];
  let online = true;
  const db = inventory(current);
  db.asyncJobs.push(active);
  const handlers = createNodeComponentJobHandlers({
    store: { read: () => db, write: callback => callback(db) }, vault,
    driverFactory: () => ({ async listIsoStorages() { return [{ storage: 'local', active: Number(online) }]; },
      async backupContent() { assert.fail('worker must let the node prove ownership of an existing ISO'); } }),
    sshRunner: async (_credentials, _command, options) => {
      ids.push(JSON.parse(options.input).publicationId);
      if (ids.length === 1) throw new Error('connection closed before the result');
      options.onLine({ type: 'result', result: { size: 128, recovered: true } });
    },
  });
  await assert.rejects(handlers.node_image_download(active), { code: 'IMAGE_SSH_ERROR' });
  online = false;
  await assert.rejects(handlers.node_image_download(active), { code: 'IMAGE_STORAGE_UNAVAILABLE' });
  online = true;
  const result = await handlers.node_image_download({ ...active, attempts: 2 });
  assert.equal(result.size, 128);
  assert.equal(ids.length, 2);
  assert.match(ids[0], /^[a-f0-9]{64}$/);
  assert.equal(ids[0], ids[1]);
});

test('remote downloads keep credentials out of the SSH command and report node progress', async () => {
  const current = node();
  let commandText = '';
  let progress = null;
  const result = await downloadNodeImage({
    node: current, vault,
    target: { url: 'https://downloads.example.org/ubuntu.qcow2', filename: '', storage: '' },
    driverFactory,
    sshRunner: async (_credentials, command, options) => {
      commandText = command;
      assert.equal(JSON.parse(options.input).url, 'https://downloads.example.org/ubuntu.qcow2');
      options.onLine({ type: 'progress', phase: 'downloading', bytes: 8, total: 16 });
      options.onLine({ type: 'result', result: { size: 16 } });
      return { stdout: '', stderr: '', exitCode: 0 };
    },
    onProgress: event => { progress = event; },
  });
  assert.equal(result.size, 16);
  assert.equal(result.filename, 'ubuntu.qcow2');
  assert.equal(progress.bytes, 8);
  assert.equal(progress.total, 16);
  assert.equal(commandText.includes('downloads.example.org'), false);
  assert.match(commandText, /base64\.b64decode/);
});
