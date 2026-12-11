import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { addRow, addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';
import { normalizeComputeNode } from '../src/node-management.mjs';
import { SecretVault } from '../src/vault.mjs';
import { MockDriver } from '../src/compute/mock-driver.mjs';
import { runJobs } from '../src/jobs.mjs';
import { createBackupRecord, createSnapshotBackupJobHandlers, cleanupInstanceBackups, enqueueBackup, forcePauseBackupUpload, listInstanceTasks } from '../src/snapshot-backup.mjs';

test('backup upload persists resume state and retries without re-running vzdump', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-backup-resume-'));
  const store = await createTestStore();
  const vault = new SecretVault('backup-resume-test-vault-key-32-bytes');
  const node = normalizeComputeNode({
    id: 'node-1', name: 'Node 1', driverType: 'mock',
    ssh: { enabled: true, host: '192.0.2.1', username: 'root', authType: 'password' },
    sshPassword: 'test-password',
    backup: { maxBackupsPerInstance: 10, storageMode: 'local_staging_cloud', localStorage: 'local', cloudProtocol: 's3', cloudConfig: { endpoint: 'https://s3.example.test', bucket: 'bucket' } },
    backupAccessKey: 'key', backupSecretKey: 'secret',
  }, null, { vault });
  const user = store.write(db => { const row = addUser(db, { email: 'backup@example.test', name: 'Backup', password: 'backup-password-123' }); db.computeNodes.push(node); return row; });
  const instance = store.write(db => addRow(db, 'instances', { userId: user.id, kind: 'cloud', name: 'VM 100', status: 'active', node: 'node-1', pve: { nodeId: 'node-1', node: 'pve', vmid: '100' }, product: { name: 'Test' }, expiresAt: new Date(Date.now() + 86400000).toISOString() }));
  const backup = createBackupRecord(store, { instance, node, user, name: 'backup-one' });
  let uploadCalls = 0;
  const transferFactory = (_node, _vault, { onEvent }) => ({
    upload: async () => {
      uploadCalls += 1;
      onEvent({ type: 'progress', bytes: uploadCalls === 1 ? 512 : 1024, total: 1024 });
      if (uploadCalls === 1) throw Object.assign(new Error('network interrupted'), { state: { uploadId: 'upload-1', parts: [{ partNumber: 1 }] } });
      return { location: 'https://s3.example.test/bucket/backup-one', size: 16 * 1024 * 1024, sha256: 'abc123', state: { uploadId: 'upload-1', completed: true } };
    },
    remove: async () => ({ removed: true }),
  });
  const driver = new MockDriver({ nodeId: 'node-1' });
  await driver.create({ vmid: '100' });
  const handlers = createSnapshotBackupJobHandlers({ store, vault, driverFactory: () => driver, transferFactory, pathResolver: async () => '/var/lib/vz/dump/backup-one' });
  const register = type => store.write(db => addRow(db, 'asyncJobs', { type, targetType: 'backup', targetId: String(backup.id), payload: { backupId: backup.id }, status: 'running' }));
  const mark = (id, status) => store.write(db => { db.asyncJobs.find(job => job.id === id).status = status; });
  const job = register('backup_create');
  const createArchive = driver.createBackup.bind(driver);
  driver.createBackup = async (...args) => {
    const task = listInstanceTasks(store, instance.id).find(item => item.id === job.id);
    assert.deepEqual(task.progress, { phase: 'backup_generating', bytes: 0, total: 0, percent: null });
    return createArchive(...args);
  };
  await assert.rejects(() => handlers.backup_create(job), /network interrupted/);
  let row = store.read().instanceBackups.find((item) => item.id === backup.id);
  assert.equal(row.status, 'failed');
  assert.equal(row.localVolid.startsWith('local:'), true);
  assert.equal(row.transferState.uploadId, 'upload-1');
  mark(job.id, 'failed');
  const retryJob = register('backup_upload');
  const result = await handlers.backup_upload(retryJob);
  mark(retryJob.id, 'completed');
  row = store.read().instanceBackups.find((item) => item.id === backup.id);
  assert.equal(result.status, 'completed');
  assert.equal(row.status, 'completed');
  assert.equal(row.localDeletedAt !== null, true);
  assert.equal(row.cloudLocation, 'https://s3.example.test/bucket/backup-one');
  assert.equal(uploadCalls, 2);
  const tasks = listInstanceTasks(store, instance.id);
  assert.deepEqual(tasks.find(item => item.id === job.id).progress, { phase: 'uploading', bytes: 512, total: 1024, percent: 50 });
  assert.deepEqual(tasks.find(item => item.id === retryJob.id).progress, { phase: 'backup_cleanup', bytes: row.sizeBytes, total: row.sizeBytes, percent: 100 });
  await rm(root, { recursive: true, force: true });
});

test('force-pausing an active cloud upload preserves the archive and enables a continuation job', async () => {
  const store = await createTestStore();
  const vault = new SecretVault('backup-pause-test-vault-key-32-bytes');
  const node = normalizeComputeNode({
    id: 'pause-node', name: 'Pause node', driverType: 'mock',
    ssh: { enabled: true, host: '192.0.2.2', username: 'root', authType: 'password' }, sshPassword: 'secret',
    backup: { maxBackupsPerInstance: 10, storageMode: 'local_staging_cloud', localStorage: 'local', cloudProtocol: 's3', cloudConfig: { endpoint: 'https://s3.example.test', bucket: 'bucket' } },
    backupAccessKey: 'key', backupSecretKey: 'secret',
  }, null, { vault });
  const { user, instance } = store.write(db => {
    db.computeNodes.push(node);
    const user = addUser(db, { email: 'pause@example.test', name: 'Pause', password: 'pause-password-123' });
    return { user, instance: addRow(db, 'instances', { userId: user.id, kind: 'cloud', name: 'VM 102', status: 'active', node: node.id, pve: { nodeId: node.id, node: 'pve', vmid: '102' } }) };
  });
  const backup = createBackupRecord(store, { instance, node, user, name: 'pause-upload' });
  store.write(db => {
    Object.assign(db.instanceBackups.find(row => row.id === backup.id), { localVolid: 'local:backup/archive.vma.zst', localPath: '/tmp/archive.vma.zst', sizeBytes: 2048 });
  });
  const job = enqueueBackup(store, backup.id, 'backup_create');
  const driver = new MockDriver({ nodeId: node.id });
  await driver.create({ vmid: '102' });
  driver.createBackup = () => assert.fail('the existing backup volume must be reused');
  let reachedUpload;
  const atUpload = new Promise(resolve => { reachedUpload = resolve; });
  const checkpoint = { uploadId: 'remote-id', parts: [{ partNumber: 1 }] };
  let uploadAttempts = 0;
  const handlers = createSnapshotBackupJobHandlers({
    store, vault, driverFactory: () => driver, pathResolver: async () => '/tmp/archive.vma.zst',
    transferFactory: (_node, _vault, { onEvent }) => ({
      async upload({ source, state, signal }) {
        assert.equal(source, '/tmp/archive.vma.zst');
        if (uploadAttempts++ > 0) {
          assert.deepEqual(state, checkpoint);
          return { size: 2048, location: 's3://bucket/archive.vma.zst' };
        }
        return new Promise((_resolve, reject) => {
          onEvent({ type: 'progress', bytes: 1024, total: 2048, state: checkpoint });
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          reachedUpload();
        });
      },
    }),
  });
  const running = runJobs(store, handlers);
  await atUpload;
  assert.equal(forcePauseBackupUpload(store, backup.id).status, 'pausing');
  await running;
  assert.equal(store.read().asyncJobs.find(item => item.id === job.id).status, 'cancelled');
  let row = store.read().instanceBackups.find(item => item.id === backup.id);
  assert.equal(row.status, 'paused');
  assert.equal(row.localVolid, 'local:backup/archive.vma.zst');
  assert.equal(row.transferState.uploadId, 'remote-id');
  assert.equal(row.progressBytes, 1024);
  const continuation = enqueueBackup(store, backup.id, 'backup_upload');
  assert.equal(continuation.type, 'backup_upload');
  row = store.read().instanceBackups.find(item => item.id === backup.id);
  assert.equal(row.status, 'queued');
  await runJobs(store, handlers);
  assert.equal(store.read().instanceBackups.find(item => item.id === backup.id).status, 'completed');
  assert.equal(uploadAttempts, 2);
});

test('backup lookup refuses to adopt another VM archive on shared PVE storage', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-backup-vmid-isolation-'));
  try {
    const store = await createTestStore();
    const node = normalizeComputeNode({ id: 'node-vmid', name: 'Node VMID', driverType: 'mock', backup: { maxBackupsPerInstance: 10, storageMode: 'local', localStorage: 'local' } });
    const { user, instance } = store.write(db => {
      db.computeNodes.push(node);
      const user = addUser(db, { email: 'vmid@example.test', name: 'VMID', password: 'vmid-test-password' });
      const instance = addRow(db, 'instances', { userId: user.id, kind: 'cloud', name: 'VM 101', status: 'active', node: node.id, pve: { nodeId: node.id, node: 'pve', vmid: '101' }, product: { name: 'Test' } });
      return { user, instance };
    });
    const backup = createBackupRecord(store, { instance, node, user, name: 'must-not-cross-vmid' });
    const driver = {
      createBackup: async () => ({ upid: 'UPID:test' }),
      backupContent: async () => [{ volid: 'local:backup/vzdump-qemu-999-foreign.vma.zst', vmid: '999', ctime: 9999999999 }],
      deleteBackupVolume: async () => assert.fail('must never delete a foreign VM archive'),
    };
    const handlers = createSnapshotBackupJobHandlers({ store, driverFactory: () => driver });
    await assert.rejects(() => handlers.backup_create({ targetId: String(backup.id), payload: { backupId: backup.id } }), error => error.code === 'BACKUP_CONTENT_NOT_FOUND');
    const row = store.read().instanceBackups.find(item => item.id === backup.id);
    assert.equal(row.status, 'failed');
    assert.equal(row.localVolid, '');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('destroy cleanup respects deleteCloudBackupsOnDestroy', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-backup-cleanup-'));
  const store = await createTestStore();
  const node = normalizeComputeNode({ id: 'node-2', name: 'Node 2', driverType: 'mock', backup: { maxBackupsPerInstance: 10, storageMode: 'local', localStorage: 'local', deleteCloudBackupsOnDestroy: false } });
  const user = store.write(db => { const row = addUser(db, { email: 'cleanup@example.test', name: 'Cleanup', password: 'cleanup-password-123' }); db.computeNodes.push(node); return row; });
  const instance = store.write(db => addRow(db, 'instances', { userId: user.id, kind: 'cloud', name: 'VM 101', status: 'active', node: 'node-2', pve: { nodeId: 'node-2', node: 'pve', vmid: '101' }, product: { name: 'Test' }, expiresAt: new Date().toISOString() }));
  const backup = createBackupRecord(store, { instance, node, user, name: 'backup-retain' });
  store.write(db => { const row = db.instanceBackups.find((item) => item.id === backup.id); row.localVolid = 'local:backup/retain.vma.zst'; row.status = 'completed'; });
  const result = await cleanupInstanceBackups({ store, driverFactory: () => new MockDriver({ nodeId: 'node-2' }) }, instance.id);
  assert.equal(result.retained, 1);
  assert.equal(store.read().instanceBackups.find((item) => item.id === backup.id).retainedAt !== undefined, true);
  store.write(db => { const current = db.computeNodes.find((item) => item.id === 'node-2'); current.backup.deleteCloudBackupsOnDestroy = true; });
  const removed = await cleanupInstanceBackups({ store, driverFactory: () => new MockDriver({ nodeId: 'node-2' }) }, instance.id);
  assert.equal(removed.deleted, 1);
  assert.equal(store.read().instanceBackups.find((item) => item.id === backup.id).status, 'deleted');
  await rm(root, { recursive: true, force: true });
});

test('destroy retention removes restore partials without touching retained backup copies', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-backup-retain-restore-temp-'));
  try {
    const store = await createTestStore();
    const vault = new SecretVault('backup-retain-restore-temp-test-key-32');
    const node = normalizeComputeNode({
      id: 'node-retain-temp', name: 'Retain Temp', driverType: 'mock',
      ssh: { enabled: true, host: '192.0.2.11', username: 'root', authType: 'password' },
      sshPassword: 'test-password',
      backup: { maxBackupsPerInstance: 10, storageMode: 'local_staging_cloud', localStorage: 'local', localDumpDir: '/var/lib/vz/dump', deleteCloudBackupsOnDestroy: false, cloudProtocol: 'webdav', cloudConfig: { endpoint: 'https://dav.example.test' } },
      backupPassword: 'test-webdav-password',
    }, null, { vault });
    const { user, instance } = store.write(db => {
      db.computeNodes.push(node);
      const user = addUser(db, { email: 'retain-temp@example.test', name: 'Retain Temp', password: 'retain-temp-password-123' });
      return { user, instance: addRow(db, 'instances', { userId: user.id, kind: 'cloud', name: 'VM 111', status: 'active', node: node.id, pve: { nodeId: node.id, vmid: '111' } }) };
    });
    const backup = createBackupRecord(store, { instance, node, user, name: 'retain-partial' });
    const temp = '/var/lib/vz/dump/vzdump-qemu-111-idc-restore-' + backup.id + '-12345678-1234-1234-1234-123456789abc.vma.zst';
    store.write(db => Object.assign(db.instanceBackups.find(row => row.id === backup.id), {
      status: 'failed', localVolid: 'local:backup/original.vma.zst', cloudLocation: 'https://dav.example.test/original.vma.zst',
      restoreTempPath: temp, restoreDownloadComplete: false,
    }));
    const removed = [];
    let cloudTouched = false;
    const result = await cleanupInstanceBackups({
      store, vault, removeLocalFile: async (_node, _vault, path) => { removed.push(path); },
      transferFactory: () => { cloudTouched = true; throw new Error('retained cloud object must not be touched'); },
    }, instance.id);
    assert.deepEqual(result, { retained: 1, deleted: 0, errors: [] });
    assert.deepEqual(removed, [temp, temp + '.part']);
    assert.equal(cloudTouched, false);
    const row = store.read().instanceBackups.find(item => item.id === backup.id);
    assert.equal(row.status, 'failed');
    assert.ok(row.retainedAt);
    assert.equal(row.restoreTempPath, '');
    assert.equal(row.cloudLocation, 'https://dav.example.test/original.vma.zst');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('restore downloads the exact remote archive name and removes the node temp file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-backup-restore-'));
  const store = await createTestStore();
  const vault = new SecretVault('backup-restore-test-vault-key-32-bytes');
  const node = normalizeComputeNode({
    id: 'node-restore', name: 'Restore Node', driverType: 'mock',
    ssh: { enabled: true, host: '192.0.2.2', username: 'root', authType: 'password' },
    sshPassword: 'test-password',
    backup: { maxBackupsPerInstance: 10, storageMode: 'local_staging_cloud', localStorage: 'local', localDumpDir: '/var/lib/vz/dump', cloudProtocol: 's3', cloudConfig: { endpoint: 'https://s3.example.test', bucket: 'bucket' } },
    backupAccessKey: 'key', backupSecretKey: 'secret',
  }, null, { vault });
  const user = store.write(db => { const row = addUser(db, { email: 'restore@example.test', name: 'Restore', password: 'restore-password-123' }); db.computeNodes.push(node); return row; });
  const instance = store.write(db => addRow(db, 'instances', { userId: user.id, kind: 'cloud', name: 'VM 100', status: 'active', node: 'node-restore', pve: { nodeId: 'node-restore', node: 'pve', vmid: '100' }, product: { name: 'Test' }, expiresAt: new Date(Date.now() + 86400000).toISOString() }));
  const backup = createBackupRecord(store, { instance, node, user, name: 'restore-one' });
  store.write(db => Object.assign(db.instanceBackups.find((row) => row.id === backup.id), { status: 'completed', localVolid: 'local:backup/vzdump-qemu-100-2026.vma.zst', cloudLocation: 'https://s3.example.test/bucket/vzdump-qemu-100-2026.vma.zst', transferState: { uploadId: 'upload-1' } }));
  let downloadedSource = '', downloadedTarget = '', restoredArchive = '';
  const removedPaths = [];
  let digest = 'wrong';
  let nodeError = null;
  const seenProgress = [];
  let interrupt = false;
  const fakeDriver = { restoreBackup: async (options) => { restoredArchive = options.archive; if (nodeError) throw nodeError; return { restored: true }; } };
  const handlers = createSnapshotBackupJobHandlers({
    store, vault, driverFactory: () => fakeDriver,
    transferFactory: (_node, _vault, { onEvent } = {}) => ({
      download: async ({ source, target }) => {
        downloadedSource = source;
        downloadedTarget = target;
        seenProgress.push(store.read().instanceBackups.find(row => row.id === backup.id).progressBytes);
        onEvent?.({ type: 'progress', bytes: 512, total: 1024 });
        seenProgress.push(store.read().instanceBackups.find(row => row.id === backup.id).progressBytes);
        if (interrupt) throw new Error('transfer interrupted');
        return { size: 1024, sha256: digest, state: {} };
      },
    }),
    removeLocalFile: async (_node, _vault, path) => { removedPaths.push(path); },
  });
  store.write(db => Object.assign(db.instanceBackups.find(row => row.id === backup.id), { progressBytes: 999999, sha256: 'abc', sizeBytes: 1024 }));
  const job = { targetId: String(backup.id), payload: { backupId: backup.id } };
  await assert.rejects(() => handlers.backup_restore(job), error => error.code === 'BACKUP_CHECKSUM_MISMATCH');
  assert.equal(restoredArchive, '', 'corrupt cloud archive cannot overwrite the VM');
  assert.deepEqual(removedPaths.splice(0), [downloadedTarget, downloadedTarget + '.part']);
  seenProgress.length = 0;
  interrupt = true;
  await assert.rejects(() => handlers.backup_restore(job), /transfer interrupted/);
  const mostRecentPartial = downloadedTarget;
  assert.deepEqual(removedPaths, [], 'an interrupted transfer keeps its partial file');
  assert.notEqual(mostRecentPartial, '');
  interrupt = false;
  digest = 'abc';
  await handlers.backup_restore(job);
  assert.deepEqual(seenProgress, [0, 512, 512, 512]);
  assert.equal(downloadedTarget, mostRecentPartial, 'the transfer retries the same target path');
  assert.equal(downloadedSource, 'vzdump-qemu-100-2026.vma.zst');
  assert.match(downloadedTarget, /\/var\/lib\/vz\/dump\/vzdump-qemu-100-idc-restore-\d+-[a-f0-9-]{36}\.vma\.zst$/);
  assert.equal(restoredArchive, 'local:backup/' + downloadedTarget.split('/').at(-1));
  assert.deepEqual(removedPaths.splice(0), [downloadedTarget, downloadedTarget + '.part']);
  const successfulTarget = downloadedTarget;
  nodeError = Object.assign(new Error('node restore failed'), { code: 'PVE_TASK_FAILED' });
  await assert.rejects(() => handlers.backup_restore(job), error => error === nodeError);
  assert.notEqual(downloadedTarget, successfulTarget, 'restore must not replace another file');
  assert.deepEqual(removedPaths.splice(0), [downloadedTarget, downloadedTarget + '.part'], 'a confirmed restore failure clears the temporary archive');
  nodeError = Object.assign(new Error('node restore timed out'), { code: 'PVE_TASK_TIMEOUT' });
  await assert.rejects(() => handlers.backup_restore(job), error => error === nodeError);
  assert.deepEqual(removedPaths, [], 'the node may still be reading the archive');
  assert.match(store.read().instanceBackups.find(row => row.id === backup.id).errorMessage, /节点任务结果未确认/);
  await rm(root, { recursive: true, force: true });
});

test('restore stops a running target VM and updates the saved instance status before PVE restore', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-backup-restore-running-'));
  try {
    const store = await createTestStore();
    const vault = new SecretVault('backup-restore-running-test-vault-key');
    const node = normalizeComputeNode({
      id: 'node-restore-running', name: 'Node restore running', driverType: 'mock',
      ssh: { enabled: true, host: '192.0.2.3', username: 'root', authType: 'password' },
      sshPassword: 'test-password',
      backup: { maxBackupsPerInstance: 10, storageMode: 'local_staging_cloud', localStorage: 'local', localDumpDir: '/var/lib/vz/dump', cloudProtocol: 'webdav', cloudConfig: { endpoint: 'https://webdav.example.test/root' } },
      backupPassword: 'webdav-password',
    }, null, { vault });
    const user = store.write(db => {
      const row = addUser(db, { email: 'restore-running@example.test', name: 'Restore Running', password: 'restore-running-password' });
      db.computeNodes.push(node);
      return row;
    });
    const instance = store.write(db => addRow(db, 'instances', {
      userId: user.id, kind: 'cloud', name: 'VM 101', status: 'active', node: node.id,
      diskIoPolicy: { writeMiB: 25 },
      pve: { nodeId: node.id, node: 'pve', vmid: '101' }, product: { name: 'Test' },
    }));
    const backup = createBackupRecord(store, { instance, node, user, name: 'restore-running' });
    store.write(db => Object.assign(db.instanceBackups.find(row => row.id === backup.id), {
      status: 'completed', localVolid: 'local:backup/vzdump-qemu-101-restore-running.vma.zst',
      cloudLocation: 'https://webdav.example.test/root/vzdump-qemu-101-restore-running.vma.zst',
    }));
    let state = 'running';
    const calls = [];
    const driver = {
      status: async vmid => { calls.push(['status', String(vmid), state]); return { status: state }; },
      stop: async vmid => { calls.push(['stop', String(vmid)]); state = 'stopped'; return { status: state }; },
      restoreBackup: async options => {
        calls.push(['restore', String(options.vmid), state, options.archive]);
        assert.equal(store.read().instances.find(row => row.id === instance.id).status, 'stopped');
      },
      setDiskIoLimits: async (vmid, limits) => { calls.push(['disk-io', vmid, limits.writeMiB, state]); return { status: 'applied' }; },
      start: async vmid => { calls.push(['start', String(vmid)]); state = 'running'; return { status: state }; },
    };
    const handlers = createSnapshotBackupJobHandlers({
      store, vault, driverFactory: () => driver,
      transferFactory: () => ({
        download: async ({ source }) => ({ size: 10, sha256: 'abc', source }),
        remove: async () => ({ removed: true }),
      }),
      removeLocalFile: async () => true,
    });
    await handlers.backup_restore({ targetId: String(backup.id), payload: { backupId: backup.id } });
    const restoreArchive = calls.find(([action]) => action === 'restore')?.[3];
    assert.match(restoreArchive, /^local:backup\/vzdump-qemu-101-idc-restore-.*\.vma\.zst$/);
    assert.deepEqual(calls.filter(([action]) => action !== 'status'), [
      ['stop', '101'],
      ['restore', '101', 'stopped', restoreArchive],
      ['disk-io', '101', 25, 'stopped'],
      ['start', '101'],
    ]);
    assert.equal(store.read().instances.find(row => row.id === instance.id).status, 'running');
    assert.equal(store.read().instanceBackups.find(row => row.id === backup.id).status, 'completed');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('restore task progress reports the active stage and does not borrow the backup row stage', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-backup-task-progress-'));
  try {
    const store = await createTestStore();
    const vault = new SecretVault('backup-task-progress-test-key-32-bytes');
    const node = normalizeComputeNode({
      id: 'node-task-progress', name: 'Progress Node', driverType: 'mock',
      ssh: { enabled: true, host: '192.0.2.12', username: 'root', authType: 'password' }, sshPassword: 'test-password',
      backup: { maxBackupsPerInstance: 10, storageMode: 'local_staging_cloud', localStorage: 'local', localDumpDir: '/var/lib/vz/dump', cloudProtocol: 'webdav', cloudConfig: { endpoint: 'https://dav.example.test/root' } },
      backupPassword: 'webdav-password',
    }, null, { vault });
    const { user, instance } = store.write(db => {
      db.computeNodes.push(node);
      const user = addUser(db, { email: 'task-progress@example.test', name: 'Progress', password: 'progress-password-123' });
      return { user, instance: addRow(db, 'instances', { userId: user.id, kind: 'cloud', name: 'VM 112', status: 'active', node: node.id, pve: { nodeId: node.id, node: 'pve', vmid: '112' } }) };
    });
    const backup = createBackupRecord(store, { instance, node, user, name: 'progress-archive' });
    const digest = 'a'.repeat(64);
    store.write(db => Object.assign(db.instanceBackups.find(row => row.id === backup.id), {
      status: 'completed', cloudLocation: 'https://dav.example.test/root/progress-archive.vma.zst',
      cloudObject: 'progress-archive.vma.zst', sizeBytes: 1024, sha256: digest,
    }));
    const task = store.write(db => addRow(db, 'asyncJobs', {
      type: 'backup_restore', targetType: 'backup', targetId: String(backup.id),
      payload: { backupId: backup.id, instanceId: instance.id }, status: 'running',
    }));
    const phases = [];
    const driver = { restoreBackup: async () => {
      phases.push(listInstanceTasks(store, instance.id).find(row => row.id === task.id).progress.phase);
      return { restored: true };
    } };
    const handlers = createSnapshotBackupJobHandlers({
      store, vault, driverFactory: () => driver,
      transferFactory: (_node, _vault, { onEvent }) => ({ download: async ({ target }) => {
        onEvent({ type: 'progress', bytes: 768, total: 1024 });
        phases.push(listInstanceTasks(store, instance.id).find(row => row.id === task.id).progress.phase);
        return { path: target, size: 1024, sha256: digest };
      } }),
      removeLocalFile: async () => {},
    });
    await handlers.backup_restore(task);
    assert.deepEqual(phases, ['downloading', 'restoring']);
    store.write(db => { db.asyncJobs.find(row => row.id === task.id).status = 'completed'; });
    assert.deepEqual(listInstanceTasks(store, instance.id).find(row => row.id === task.id).progress, {
      phase: 'restoring', bytes: 1024, total: 1024, percent: 100,
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('an active backup job creates an instance-level concurrency guard', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-backup-lock-'));
  const store = await createTestStore();
  const node = normalizeComputeNode({ id: 'node-lock', name: 'Lock Node', driverType: 'mock', backup: { maxBackupsPerInstance: 10, storageMode: 'local', localStorage: 'local' } });
  const user = store.write(db => { const row = addUser(db, { email: 'lock@example.test', name: 'Lock', password: 'lock-password-123' }); db.computeNodes.push(node); return row; });
  const instance = store.write(db => addRow(db, 'instances', { userId: user.id, kind: 'cloud', name: 'VM 100', status: 'active', node: 'node-lock', pve: { nodeId: 'node-lock', node: 'pve', vmid: '100' }, product: { name: 'Test' }, expiresAt: new Date(Date.now() + 86400000).toISOString() }));
  const backup = createBackupRecord(store, { instance, node, user, name: 'lock-one' });
  enqueueBackup(store, backup.id, 'backup_create');
  assert.throws(() => createBackupRecord(store, { instance, node, user, name: 'lock-two' }), (error) => error.code === 'INSTANCE_BUSY');
  await rm(root, { recursive: true, force: true });
});

test('backup cleanup uses the original storage and retries only the unconfirmed copy', async t => {
  const root = await mkdtemp(join(tmpdir(), 'idc-backup-cleanup-retry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await createTestStore();
  const vault = new SecretVault('original-storage-backup-test-key');
  const original = 'https://old-backup.example.test';
  const node = normalizeComputeNode({
    id: 'node-cleanup', name: 'Backup node', driverType: 'mock',
    ssh: { enabled: true, host: '192.0.2.7', username: 'root', authType: 'password' }, sshPassword: 'test-password',
    backup: { maxBackupsPerInstance: 10, storageMode: 'local_staging_cloud', localStorage: 'local', cloudProtocol: 'webdav', cloudConfig: { endpoint: original } }, backupPassword: 'test-webdav-password',
  }, null, { vault });
  const { user, instance } = store.write(db => {
    db.computeNodes.push(node);
    const user = addUser(db, { email: 'backup-retry@example.test', name: 'Backup', password: 'backup-password-123' });
    return { user, instance: addRow(db, 'instances', { userId: user.id, kind: 'cloud', name: 'VM 106', status: 'active', node: node.id, pve: { nodeId: node.id, vmid: '106' } }) };
  });
  const backup = createBackupRecord(store, { instance, node, user, name: 'archive' });
  store.write(db => {
    db.computeNodes[0].backup.cloudConfig.endpoint = 'https://new-backup.example.test';
    Object.assign(db.instanceBackups[0], { status: 'completed', localVolid: 'local:backup/archive.vma.zst', cloudObject: 'exact.vma.zst', cloudLocation: original + '/exact.vma.zst' });
  });
  let local = 0;
  let cloud = 0;
  const cleanup = () => cleanupInstanceBackups({
    store, vault, driverFactory: () => ({ deleteBackupVolume: async () => { local += 1; } }),
    transferFactory: target => ({ remove: async ({ target: filename }) => {
      assert.equal(target.backup.cloudConfig.endpoint, original);
      assert.equal(filename, 'exact.vma.zst');
      if (++cloud === 1) throw new Error('temporary cloud failure');
    } }),
  }, instance.id);
  assert.equal((await cleanup()).errors.length, 1);
  let row = store.read().instanceBackups.find(item => item.id === backup.id);
  assert.ok(row.localDeletedAt);
  assert.ok(!row.cloudDeletedAt);
  assert.equal((await cleanup()).deleted, 1);
  row = store.read().instanceBackups.find(item => item.id === backup.id);
  assert.equal(row.status, 'deleted');
  assert.deepEqual([local, cloud], [1, 2]);
});
