import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeComputeNode, normalizeNameservers, publicComputeNode, nodeBackupCredentials, nodeSshCredentials } from '../src/node-management.mjs';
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
  const publicNode = publicComputeNode(node, vault);
  assert.equal(publicNode.hasSshAuth, true);
  assert.equal(publicNode.hasBackupAuth, true);
  assert.deepEqual(publicNode.savedCredentials, {
    sshPassword: true, backupAccessKey: true, backupSecretKey: true,
  });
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

test('FTP and SFTP require credentials usable by the selected backup protocol', () => {
  const vault = new SecretVault('node-backup-test-vault-key-32-bytes');
  const existing = normalizeComputeNode({
    id: 'backup-auth', driverType: 'mock', ssh: { enabled: true, host: '192.0.2.10', username: 'root' },
    sshPassword: 'node-password', backupAccessKey: 'previous-s3-key',
  }, null, { vault });
  const configure = (protocol, credentials, previous = existing) => normalizeComputeNode({
    backup: { storageMode: 'local_staging_cloud', cloudProtocol: protocol, cloudConfig: { host: 'backup.example.test' } },
    ...credentials,
  }, previous, { vault });
  assert.throws(() => configure('sftp', { backupUsername: 'operator' }), { code: 'SFTP_BACKUP_CREDENTIALS_REQUIRED' });
  assert.throws(() => configure('sftp', { backupPassword: 'password' }), { code: 'SFTP_BACKUP_USERNAME_REQUIRED' });
  assert.throws(() => configure('sftp', { backupUsername: ' ', backupPrivateKey: 'key' }), { code: 'SFTP_BACKUP_USERNAME_REQUIRED' });
  assert.throws(() => configure('ftp', { backupPrivateKey: 'key-from-sftp' }), { code: 'FTP_BACKUP_CREDENTIALS_REQUIRED' });
  const sftp = configure('sftp', { backupUsername: 'operator', backupPrivateKey: 'saved-key' });
  assert.equal(configure('sftp', {}, sftp).backupAuthEnc, sftp.backupAuthEnc);
  assert.equal(nodeBackupCredentials(configure('sftp', { backupUsername: 'operator', backupPassword: 'password' }), vault).auth.username, 'operator');
  const ftp = configure('ftp', { backupUsername: 'anonymous' });
  assert.equal(configure('ftp', {}, ftp).backupAuthEnc, ftp.backupAuthEnc);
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
    backupUsername: 'backup-user', backupPrivateKey: backupKey, backupPassphrase: 'backup-passphrase-secret',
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


test('the default DNS accepts several addresses and normalises them for PVE', () => {
  const vault = new SecretVault('node-backup-test-vault-key-32-bytes');
  // PVE's nameserver parameter takes space-separated addresses; the form also accepts commas.
  assert.equal(normalizeNameservers(''), '');
  assert.equal(normalizeNameservers('223.5.5.5'), '223.5.5.5');
  assert.equal(normalizeNameservers('223.5.5.5, 8.8.8.8'), '223.5.5.5 8.8.8.8');
  assert.equal(normalizeNameservers(' 223.5.5.5  8.8.8.8,240e::1 '), '223.5.5.5 8.8.8.8 240e::1');
  assert.throws(() => normalizeNameservers('1.1.1.1 2.2.2.2 3.3.3.3 4.4.4.4'), error => error.status === 400 && /最多填写 3 个/.test(error.message));
  assert.throws(() => normalizeNameservers('223.5.5.5,not-an-address'), error => error.status === 400 && /有效的 IPv4 或 IPv6/.test(error.message));

  const node = normalizeComputeNode({ id: 'dns-node', name: 'DNS', driverType: 'mock', pve: { nameserver: '223.5.5.5,8.8.8.8' } }, null, { vault });
  assert.equal(node.pve.nameserver, '223.5.5.5 8.8.8.8');
  // Editing a node that never set a DNS leaves it empty.
  assert.equal(normalizeComputeNode({ id: 'dns-node', name: 'DNS', driverType: 'mock' }, node, { vault }).pve.nameserver, '223.5.5.5 8.8.8.8');
});

test('switching the authentication method keeps only the credentials of that method', () => {
  const vault = new SecretVault('node-backup-test-vault-key-32-bytes');
  const read = node => node.pveAuthEnc ? JSON.parse(vault.decrypt(node.pveAuthEnc)) : {};
  const base = { id: 'auth-method', name: 'Auth method', driverType: 'mock', pve: { endpoint: 'https://pve.example.test:8006' } };
  // A token is saved and the password that may have been typed alongside it is dropped.
  const withToken = normalizeComputeNode({ ...base, pveAuthMethod: 'token', pveToken: 'root@pam!idc=secret', pvePassword: 'typed-but-unused' }, null, { vault });
  assert.deepEqual(read(withToken), { token: 'root@pam!idc=secret', password: '' });
  assert.equal(withToken.pve.authMethod, 'token');
  // Switching to a password clears the saved token, so it can no longer be used to connect.
  const withPassword = normalizeComputeNode({ pveAuthMethod: 'password', pvePassword: 'new-password' }, withToken, { vault });
  assert.deepEqual(read(withPassword), { token: '', password: 'new-password' });
  assert.equal(withPassword.pve.authMethod, 'password');
  // Keeping the method and leaving the field blank keeps the saved password.
  const unchanged = normalizeComputeNode({ pveAuthMethod: 'password' }, withPassword, { vault });
  assert.deepEqual(read(unchanged), { token: '', password: 'new-password' });
  // Older records may have credentials but no recorded auth method. Editing unrelated settings must preserve them.
  const legacyPassword = { ...withPassword, pve: { ...withPassword.pve } };
  delete legacyPassword.pve.authMethod;
  const legacyUnchanged = normalizeComputeNode({ name: 'Edited without changing authentication' }, legacyPassword, { vault });
  assert.deepEqual(read(legacyUnchanged), { token: '', password: 'new-password' });
  assert.equal(legacyUnchanged.pve.authMethod, undefined);
  // Requests that do not name a method behave as before.
  const legacy = normalizeComputeNode({ ...base, pveToken: 'token-only' }, null, { vault });
  assert.deepEqual(read(legacy), { token: 'token-only', password: '' });
  assert.equal(legacy.pve.authMethod, undefined);
});

test('the iKuai authentication method selects the interface version and its credentials', () => {
  const vault = new SecretVault('node-backup-test-vault-key-32-bytes');
  const read = node => node.ikuaiAuthEnc ? JSON.parse(vault.decrypt(node.ikuaiAuthEnc)) : {};
  const base = { id: 'ikuai-method', name: 'iKuai method', driverType: 'mock' };
  const byToken = normalizeComputeNode({ ...base, ikuai: { endpoint: 'https://ikuai.example.test' }, ikuaiAuthMethod: 'token', ikuaiToken: 'token-value', ikuaiPassword: 'unused' }, null, { vault });
  assert.equal(byToken.ikuai.mode, 'v4');
  assert.deepEqual(read(byToken), { token: 'token-value', username: '', password: '' });
  const byPassword = normalizeComputeNode({ ikuai: { endpoint: 'https://ikuai.example.test' }, ikuaiAuthMethod: 'password', ikuaiUsername: 'admin', ikuaiPassword: 'router-password' }, byToken, { vault });
  assert.equal(byPassword.ikuai.mode, 'legacy');
  assert.deepEqual(read(byPassword), { token: '', username: 'admin', password: 'router-password' });
  // API callers that store the method beside the iKuai settings get the same normalization as the wizard.
  const nestedMethod = normalizeComputeNode({ ikuai: { endpoint: 'https://ikuai.example.test', authMethod: 'token' }, ikuaiToken: 'nested-token' }, byPassword, { vault });
  assert.equal(nestedMethod.ikuai.mode, 'v4');
  assert.deepEqual(read(nestedMethod), { token: 'nested-token', username: '', password: '' });
  // The simulated router needs no credentials and keeps the saved ones out of the way.
  const simulated = normalizeComputeNode({ ikuai: { endpoint: '' }, ikuaiAuthMethod: 'mock' }, byPassword, { vault });
  assert.equal(simulated.ikuai.mode, 'mock');
});
