import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WINDOWS_RELEASE_TEMPLATES, normalizeMultipartAsset, registeredMultipartAsset } from '../src/windows-release-templates.mjs';
import { approvedCloudTemplates, resolveDeliveryTemplate, templateNodeScope, verifiedReleaseAsset } from '../src/template-delivery.mjs';

test('Windows Core and Desktop manifests independently match immutable Release metadata', async () => {
  const assets = WINDOWS_RELEASE_TEMPLATES.map(item => normalizeMultipartAsset(item));
  assert.equal(assets.length, 2);
  assert.notEqual(assets[0].key, assets[1].key);
  assert.notEqual(assets[0].manifestUrl, assets[1].manifestUrl);
  assert.equal(registeredMultipartAsset(assets[0].id, assets[1].url), null);
  const previousCore = registeredMultipartAsset('windows-2022-core',
    'https://github.com/NKBaa/pve-vm-templates/releases/download/windows-server-2022-templates-2026-12-08/vzdump-qemu-9307-windows-server-2022-standard-core-amd64.vma.zst.parts.json');
  const previousDesktop = registeredMultipartAsset('windows-2022-desktop',
    'https://github.com/NKBaa/pve-vm-templates/releases/download/windows-server-2022-templates-2026-12-08/vzdump-qemu-9308-windows-server-2022-standard-desktop-amd64.vma.zst.parts.json');
  assert.equal(previousCore.tag, 'windows-server-2022-templates-2026-12-08');
  assert.equal(previousCore.sha256, '892de22f5240e56201a370b5c5ad93edf596ec46019442fe822750e4a0a28236');
  assert.equal(previousDesktop.tag, 'windows-server-2022-templates-2026-12-08');
  assert.equal(previousDesktop.sha256, 'f08344a2dc9cd12633b61e9d42fd8c7261a778dd03d9ac55de5aa218b33bf411');
  assert.deepEqual(verifiedReleaseAsset(previousCore), previousCore);
  assert.deepEqual(verifiedReleaseAsset(previousDesktop), previousDesktop);
  assert.deepEqual(approvedCloudTemplates({}).filter(asset => asset.osFamily === 'windows'), assets);
  const node = { id: 'west', enabled: true, driverType: 'pve', pve: { nodeName: 'pve' },
    ssh: { enabled: true, hostKeyFingerprint: 'SHA256:host-a' }, sshAuthEnc: 'vault' };
  for (const asset of [previousCore, previousDesktop]) {
    const pinned = { asset, nodeId: node.id, nodeScope: templateNodeScope(node) };
    assert.deepEqual(resolveDeliveryTemplate({}, { image: asset.alias, node, pinned }).remoteTemplate, asset);
  }
  for (const asset of assets) {
    assert.equal(asset.tag, 'windows-server-2022-templates-2026-12-16-rdp');
    const file = await readFile(new URL('./fixtures/windows-release/' + asset.filename + '.parts.json', import.meta.url));
    assert.equal(createHash('sha256').update(file).digest('hex'), asset.manifestSha256);
    assert.equal(new URL(asset.manifestUrl).pathname.split('/').at(-2), asset.tag);
    const manifest = JSON.parse(file);
    assert.equal(manifest.version, 1);
    assert.deepEqual(manifest.archive, { name: asset.filename, size: asset.sizeBytes, sha256: asset.sha256 });
    assert.ok(manifest.parts.length >= 2);
    assert.equal(manifest.parts.reduce((sum, part) => sum + part.size, 0), asset.sizeBytes);
    for (const [index, part] of manifest.parts.entries()) {
      assert.ok(part.name.startsWith(asset.filename + '.part-'));
      assert.equal(part.name.slice(-3), String(index + 1).padStart(3, '0'));
      assert.match(part.sha256, /^[a-f0-9]{64}$/);
    }
    const pinned = { asset, nodeId: node.id, nodeScope: templateNodeScope(node) };
    const db = { templateCatalog: { templates: [{ ...asset, tag: 'new-release', sha256: '0'.repeat(64) }] } };
    assert.deepEqual(resolveDeliveryTemplate(db, { image: asset.alias, node, pinned }).remoteTemplate, asset);
    assert.equal(resolveDeliveryTemplate(db, { image: asset.alias, node: { ...node, id: 'east' }, pinned }).remoteTemplate, undefined);
    assert.equal(resolveDeliveryTemplate(db, { image: asset.alias, overrideImportFrom: '/tmp/wrong.img' }).importFrom, undefined);
  }
});

test('the actual PVE node program enforces download, integrity, restore and cancellation rules', () => {
  const args = ['-B', fileURLToPath(new URL('./node-template-import-test.py', import.meta.url))];
  const commands = process.env.IDC_TEST_PYTHON ? [process.env.IDC_TEST_PYTHON] : process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
  let result;
  for (const command of commands) {
    result = spawnSync(command, args, { encoding: 'utf8' });
    if (result.error?.code !== 'ENOENT') break;
  }
  assert.ifError(result.error);
  assert.equal(result.status, 0, (result.stderr || '') + (result.stdout || ''));
});
