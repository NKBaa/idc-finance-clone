import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeComputeNode, publicComputeNode, nodeBackupCredentials, nodeSshCredentials } from '../src/node-management.mjs';
import { SecretVault } from '../src/vault.mjs';
import { buildNodeTransferScript } from '../src/node-transfer-script.mjs';

test('node backup configuration validates modes, encrypts credentials and masks public output', () => {
  const vault = new SecretVault('node-backup-test-vault-key-32-bytes');
  const node = normalizeComputeNode({
    id: 'hk-backup', name: 'HK Backup', driverType: 'mock',
    ssh: { enabled: true, host: '192.0.2.10', port: 22, username: 'root', authType: 'password', hostKeyFingerprint: '' },
    sshPassword: 'ssh-secret',
    backup: {
      storageMode: 'local_staging_cloud', localStorage: 'local', cloudProtocol: 's3', chunkSizeMB: 8,
      cloudConfig: { endpoint: 'https://s3.example.test', bucket: 'idc-backup', region: 'ap-east-1', prefix: 'nodes/hk' },
      keepLocalAfterUpload: false, deleteCloudBackupsOnDestroy: true,
    },
    backupAccessKey: 'access-key', backupSecretKey: 'secret-key',
  }, null, { vault });
  const publicNode = publicComputeNode(node);
  assert.equal(publicNode.hasSshAuth, true);
  assert.equal(publicNode.hasBackupAuth, true);
  assert.equal(publicNode.sshAuthEnc, undefined);
  assert.equal(publicNode.backupAuthEnc, undefined);
  assert.equal(publicNode.ssh.password, undefined);
  assert.equal(publicNode.backup.accessKey, undefined);
  assert.equal(nodeSshCredentials(node, vault).auth.password, 'ssh-secret');
  assert.equal(nodeBackupCredentials(node, vault).auth.secretKey, 'secret-key');
  assert.equal(node.backup.chunkSizeMB, 8);
  assert.throws(() => normalizeComputeNode({ id: 'bad-1', driverType: 'mock', backup: { storageMode: 'cloud', cloudProtocol: 's3', cloudStorageId: 'x' } }, null, { vault }), /仅云端直写/);
  assert.throws(() => normalizeComputeNode({ id: 'bad-2', driverType: 'mock', backup: { storageMode: 'local_staging_cloud', cloudProtocol: 'sftp', cloudConfig: { host: 'sftp.example.test' } } }, null, { vault }), /启用节点 SSH/);
});

test('cloud direct-write mode accepts only PVE native PBS, NFS and CIFS storage', () => {
  const vault = new SecretVault('node-backup-cloud-vault-key-32-bytes');
  for (const protocol of ['pbs', 'nfs', 'cifs']) {
    const node = normalizeComputeNode({
      id: 'cloud-' + protocol, driverType: 'mock',
      backup: { storageMode: 'cloud', cloudProtocol: protocol, cloudStorageId: protocol + '-backup', cloudConfig: { server: 'storage.example.test' } },
    }, null, { vault });
    assert.equal(node.backup.cloudProtocol, protocol);
    assert.equal(node.backup.cloudStorageId, protocol + '-backup');
  }
  for (const protocol of ['s3', 'webdav', 'sftp', 'ftp', 'none']) {
    assert.throws(() => normalizeComputeNode({
      id: 'bad-cloud-' + protocol, driverType: 'mock',
      backup: { storageMode: 'cloud', cloudProtocol: protocol, cloudStorageId: 'backup-store' },
    }, null, { vault }), /仅云端直写/);
  }
});

test('node limits, cooldown and switches preserve explicit zero or false and can return to inheritance', () => {
  const node = normalizeComputeNode({
    id: 'regional', driverType: 'mock', maxNatRulesPerInstance: 0, ipCooldownMinutes: 0,
    bandwidth: { maxMbps: 240 }, autoProvision: false, availabilityProbe: false,
    backup: { maxSnapshotsPerInstance: null, maxBackupsPerInstance: 0, deleteCloudBackupsOnDestroy: false },
  });
  assert.equal(node.maxNatRulesPerInstance, 0);
  assert.equal(node.ipCooldownMinutes, 0);
  assert.equal(node.backup.maxSnapshotsPerInstance, null);
  assert.equal(node.backup.maxBackupsPerInstance, 0);
  const reset = normalizeComputeNode({ maxNatRulesPerInstance: null, ipCooldownMinutes: null, bandwidth: { maxMbps: null }, backup: { deleteCloudBackupsOnDestroy: null } }, node);
  assert.equal(reset.maxNatRulesPerInstance, null);
  assert.equal(reset.ipCooldownMinutes, null);
  assert.equal(reset.bandwidth.maxMbps, null);
  assert.equal(reset.autoProvision, false);
  assert.equal(reset.availabilityProbe, false);
  assert.equal(reset.backup.deleteCloudBackupsOnDestroy, null);
  assert.throws(() => normalizeComputeNode({ maxNatRulesPerInstance: 1.5 }, node), { status: 400 });
});

test('private key credentials are encrypted, decryptable and never exposed by public node output', () => {
  const vault = new SecretVault('node-backup-key-vault-key-32-bytes');
  const sshKey = 'ssh-private-key-secret';
  const backupKey = 'backup-private-key-secret';
  const node = normalizeComputeNode({
    id: 'key-node', name: 'Key Node', driverType: 'mock',
    ssh: { enabled: true, host: '192.0.2.20', username: 'root', authType: 'key' },
    sshPrivateKey: sshKey, sshPassphrase: 'ssh-passphrase-secret',
    backup: { storageMode: 'local_staging_cloud', localStorage: 'local', cloudProtocol: 'sftp', cloudConfig: { host: 'sftp.example.test', basePath: '/backups' } },
    backupPrivateKey: backupKey, backupPassphrase: 'backup-passphrase-secret',
  }, null, { vault });
  const publicNode = publicComputeNode(node);
  const publicJson = JSON.stringify(publicNode);
  assert.equal(publicNode.hasSshAuth, true);
  assert.equal(publicNode.hasBackupAuth, true);
  assert.equal(publicJson.includes(sshKey), false);
  assert.equal(publicJson.includes(backupKey), false);
  assert.equal(publicJson.includes('passphrase-secret'), false);
  assert.equal(nodeSshCredentials(node, vault).auth.privateKey, sshKey);
  assert.equal(nodeSshCredentials(node, vault).auth.passphrase, 'ssh-passphrase-secret');
  assert.equal(nodeBackupCredentials(node, vault).auth.privateKey, backupKey);
  assert.equal(nodeBackupCredentials(node, vault).auth.passphrase, 'backup-passphrase-secret');
});

test('transfer script uses double-slash SFTP URL for absolute basePath', () => {
  const script = buildNodeTransferScript();
  assert.match(script, /is_abs = raw_base\.startswith\('\/'\)/);
  assert.match(script, /prefix = '\/\/' if \(protocol == 'sftp' and is_abs\) else '\/'/);
});

test('compute node stores node-specific PVE username, cloud image, nameserver, cicustom and timeoutMs', () => {
  const vault = new SecretVault('node-pve-test-vault-key-32-bytes');
  const node = normalizeComputeNode({
    id: 'pve-node-2', name: 'PVE Node 2', driverType: 'pve',
    pve: {
      endpoint: 'https://192.168.9.101:8006',
      username: 'ops@pve',
      nodeName: 'pve2',
      storage: 'nvme-thin',
      bridge: 'vmbr1',
      importFrom: '/var/lib/vz/template/iso/debian-12.img',
      cloudUser: 'debian',
      nameserver: '1.1.1.1',
      cicustom: 'user=local:snippets/node2.yaml',
      timeoutMs: 45000,
    },
    pveToken: 'ops@pve!auto=secret-token',
  }, null, { vault });
  assert.equal(node.pve.username, 'ops@pve');
  assert.equal(node.pve.importFrom, '/var/lib/vz/template/iso/debian-12.img');
  assert.equal(node.pve.cloudUser, 'debian');
  assert.equal(node.pve.nameserver, '1.1.1.1');
  assert.equal(node.pve.cicustom, 'user=local:snippets/node2.yaml');
  assert.equal(node.pve.timeoutMs, 45000);
});
test('a rejected node configuration reports its reason instead of a generic server error', () => {
  // The API layer answers 500 with a generic message for errors that carry no status.
  const base = {
    id: 'ssh-required', name: 'SSH required', driverType: 'mock',
    ssh: { enabled: false, host: '', port: 22, username: '', authType: 'password', hostKeyFingerprint: '' },
    backup: { storageMode: 'local_staging_cloud', cloudProtocol: 's3', cloudConfig: { endpoint: 'https://s3.example.test', bucket: 'idc-backup' } },
  };
  assert.throws(
    () => normalizeComputeNode(base, null, { vault: new SecretVault('node-backup-test-vault-key-32-bytes') }),
    error => error.status === 400 && error.code === 'VALIDATION_ERROR' && /启用节点 SSH/.test(error.message)
  );
  assert.throws(
    () => normalizeComputeNode({ ...base, id: 'bad ID', backup: { storageMode: 'local', cloudProtocol: 'none' } }, null, { vault: new SecretVault('node-backup-test-vault-key-32-bytes') }),
    error => error.status === 400 && /节点编号/.test(error.message)
  );
  // A missing vault key is a server configuration problem, not a client error.
  assert.throws(
    () => normalizeComputeNode({ ...base, backup: { storageMode: 'local', cloudProtocol: 'none' }, pvePassword: 'secret' }, null, { vault: null }),
    error => error.status === 503 && error.code === 'VAULT_NOT_CONFIGURED'
  );
});
