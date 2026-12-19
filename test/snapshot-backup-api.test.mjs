import { createNodeDriver } from '../src/node-management.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';
import { SecretVault } from '../src/vault.mjs';

async function call(base, path, options = {}, state = {}) {
  const headers = { ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

function createFakePve() {
  const snapshots = new Map();
  return {
    async createSnapshot(vmid, options = {}) {
      const list = snapshots.get(String(vmid)) || new Map();
      list.set(options.name, { name: options.name, description: options.description || '', vmstate: Boolean(options.vmstate), createdAt: new Date().toISOString() });
      snapshots.set(String(vmid), list);
      return { vmid: String(vmid), name: options.name, created: true };
    },
    async listSnapshots(vmid) {
      return [...(snapshots.get(String(vmid)) || new Map()).values()].map((row) => ({ ...row }));
    },
    async rollbackSnapshot(vmid, name) {
      if (!(snapshots.get(String(vmid)) || new Map()).has(name)) throw new Error('snapshot not found');
      return { vmid: String(vmid), name, rolledBack: true };
    },
    async deleteSnapshot(vmid, name) {
      (snapshots.get(String(vmid)) || new Map()).delete(name);
      return { vmid: String(vmid), name, deleted: true };
    },
  };
}

async function executeJob(app, store, job, type) {
  await app.jobHandlers[type](job);
  store.write((db) => {
    const current = db.asyncJobs.find((item) => item.id === job.id);
    if (current) current.status = 'completed';
  });
}

test('snapshot and backup API covers ownership, lifecycle, retries, concurrency and admin tests', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-backup-api-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'owner@example.test', name: 'Owner', password: 'owner-password-123' }));
  store.write(db => addUser(db, { email: 'other@example.test', name: 'Other', password: 'other-password-123' }));
  const vault = new SecretVault('snapshot-backup-api-vault-key-32-bytes');
  const app = createApp({ store, vault, pve: {}, directPve: createFakePve(), epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, owner = {}, other = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    await call(base, '/login', { method: 'POST', body: { email: 'owner@example.test', password: 'owner-password-123' } }, owner);
    await call(base, '/login', { method: 'POST', body: { email: 'other@example.test', password: 'other-password-123' } }, other);
    const deniedDraftTest = await call(base, '/admin/compute-nodes/backup-storage/test-config', { method: 'POST', body: {} }, owner);
    assert.equal(deniedDraftTest.response.status, 403);
    const node = await call(base, '/admin/compute-nodes', { method: 'POST', body: { id: 'api-node', name: 'API Node', driverType: 'mock', backup: { storageMode: 'local', localStorage: 'local', maxBackupsPerInstance: 10, maxSnapshotsPerInstance: 5 } } }, admin);
    assert.equal(node.response.status, 200);
    const sshTest = await call(base, '/admin/compute-nodes/api-node/ssh/test', { method: 'POST', body: {} }, admin);
    assert.equal(sshTest.response.status, 200);
    assert.equal(sshTest.data.data.ok, false);
    const storageTest = await call(base, '/admin/compute-nodes/api-node/backup-storage/test', { method: 'POST', body: {} }, admin);
    assert.equal(storageTest.response.status, 200);
    assert.equal(storageTest.data.data.ok, true);
    const storagePath = '/admin/compute-nodes/api-node/backup-storage';
    const nodePath = '/admin/compute-nodes/api-node';
    const setBackup = backup => call(base, nodePath, { method: 'PATCH', body: { backup } }, admin);
    const testBackup = () => call(base, storagePath + '/test', { method: 'POST', body: {} }, admin);
    const syncBackup = () => call(base, storagePath + '/sync', { method: 'POST', body: {} }, admin);
    await setBackup({ localStorage: 'not-present' });
    assert.equal((await testBackup()).data.data.code, 'BACKUP_STORAGE_INACTIVE');
    await setBackup({ localStorage: 'local-lvm' });
    assert.equal((await testBackup()).data.data.code, 'BACKUP_STORAGE_CONTENT_UNSUPPORTED');
    const cloudBackup = { storageMode: 'cloud', cloudProtocol: 'nfs', cloudStorageId: 'native-test', cloudConfig: { server: '192.0.2.5', export: '/backup' } };
    assert.equal((await setBackup(cloudBackup)).response.status, 200);
    assert.equal((await testBackup()).data.data.ok, false);
    assert.equal((await syncBackup()).data.data.updated, false);
    assert.equal((await testBackup()).data.data.ok, true);
    assert.equal((await syncBackup()).data.data.updated, true);
    const simulated = createNodeDriver(store.read().computeNodes[0], vault);
    await simulated.updateStorageConfig('native-test', { nodes: 'pve,other' });
    assert.equal((await syncBackup()).data.error.code, 'PVE_STORAGE_SCOPE_CONFLICT');
    await simulated.updateStorageConfig('native-test', { nodes: 'pve', disable: 1 });
    assert.equal((await testBackup()).data.data.code, 'BACKUP_STORAGE_INACTIVE');
    assert.equal((await syncBackup()).data.data.updated, true);
    await setBackup({ ...cloudBackup, cloudConfig: { export: '/other' } });
    assert.equal((await syncBackup()).data.error.code, 'PVE_STORAGE_TARGET_CONFLICT');
    await setBackup({ storageMode: 'local', cloudProtocol: 'none', localStorage: 'local' });
    await createNodeDriver(store.read().computeNodes.find(row => row.id === 'api-node'), vault).create({ vmid: '100' });
    const ownerId = store.read().users.find((user) => user.email === 'owner@example.test').id;
    const instance = store.write(db => addRow(db, 'instances', { userId: ownerId, kind: 'cloud', name: 'API VM', status: 'active', node: 'api-node', pve: { nodeId: 'api-node', node: 'pve', vmid: '100' }, product: { name: 'API Product', cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 0 }, region: 'test', monthlyPrice: 100, expiresAt: new Date(Date.now() + 86400000).toISOString() }));
    const snapshotInstance = store.write(db => addRow(db, 'instances', { userId: ownerId, kind: 'cloud', name: 'Snapshot VM', status: 'active', node: 'direct', pve: { nodeId: 'direct', node: 'pve', vmid: '101' }, product: { name: 'Snapshot Product' }, region: 'test', monthlyPrice: 100, expiresAt: new Date(Date.now() + 86400000).toISOString() }));
    const missingNodeInstance = store.write(db => addRow(db, 'instances', { userId: ownerId, kind: 'cloud', name: 'Missing Node', maxSnapshots: 5, status: 'active', node: 'missing-node', pve: { nodeId: 'missing-node', node: 'pve', vmid: '101' } }));
    const missingNode = await call(base, `/instances/${missingNodeInstance.id}/snapshots`, { method: 'POST', body: { name: 'must-not-touch-other-node' } }, owner);
    assert.equal(missingNode.response.status, 503);

    const noSnapshotLimit = await call(base, '/instances/' + snapshotInstance.id + '/snapshots', { method: 'POST', body: { name: 'needs-limit' } }, owner);
    assert.equal(noSnapshotLimit.response.status, 409);
    assert.equal(noSnapshotLimit.data.error.code, 'SNAPSHOT_LIMIT_NOT_CONFIGURED');
    store.write(db => { db.instances.find(row => row.id === snapshotInstance.id).maxSnapshots = 0; });
    const snapshot = await call(base, `/instances/${snapshotInstance.id}/snapshots`, { method: 'POST', body: { name: 'before-test', description: 'test' } }, owner);
    assert.equal(snapshot.response.status, 200);
    const snapshots = await call(base, `/instances/${snapshotInstance.id}/snapshots`, {}, owner);
    assert.equal(snapshots.data.data.snapshots.length, 1);
    const denied = await call(base, `/instances/${snapshotInstance.id}/snapshots`, {}, other);
    assert.equal(denied.response.status, 404);
    const rolledBack = await call(base, `/instances/${snapshotInstance.id}/snapshots/before-test/rollback`, { method: 'POST', body: {} }, owner);
    assert.equal(rolledBack.response.status, 200);
    assert.equal(rolledBack.data.data.rolledBack, true);
    const deletedSnapshot = await call(base, `/instances/${snapshotInstance.id}/snapshots/before-test`, { method: 'DELETE' }, owner);
    assert.equal(deletedSnapshot.response.status, 200);
    assert.equal((await call(base, `/instances/${snapshotInstance.id}/snapshots`, {}, owner)).data.data.snapshots.length, 0);

    const createBackup = async (name) => {
      const created = await call(base, `/instances/${instance.id}/backups`, { method: 'POST', body: { name } }, owner);
      assert.equal(created.response.status, 200);
      return created.data.data;
    };
    const a = await createBackup('api-backup-a');
    await executeJob(app, store, a.job, 'backup_create');
    assert.equal(store.read().instanceBackups.find((row) => row.id === a.backup.id).status, 'completed');
    const adminBackups = await call(base, '/admin/backups', {}, admin);
    assert.equal(adminBackups.data.data[0].instanceName, 'API VM');
    const restore = await call(base, `/instances/${instance.id}/backups/${a.backup.id}/restore`, { method: 'POST', body: {} }, owner);
    assert.equal(restore.response.status, 200);
    await executeJob(app, store, restore.data.data.job, 'backup_restore');
    assert.equal(store.read().instanceBackups.find((row) => row.id === a.backup.id).status, 'completed');
    const notRetryable = await call(base, `/instances/${instance.id}/backups/${a.backup.id}/retry`, { method: 'POST', body: {} }, owner);
    assert.equal(notRetryable.response.status, 409);
    assert.equal(notRetryable.data.error.code, 'BACKUP_NOT_RETRYABLE');
    store.write((db) => { const row = db.instanceBackups.find((item) => item.id === a.backup.id); row.status = 'failed'; });
    const customerRetry = await call(base, `/instances/${instance.id}/backups/${a.backup.id}/retry`, { method: 'POST', body: {} }, owner);
    assert.equal(customerRetry.response.status, 200);
    await executeJob(app, store, customerRetry.data.data.job, 'backup_create');
    store.write((db) => { const row = db.instanceBackups.find((item) => item.id === a.backup.id); row.status = 'failed'; });
    const adminRetry = await call(base, `/admin/backups/${a.backup.id}/retry`, { method: 'POST', body: {} }, admin);
    assert.equal(adminRetry.response.status, 200);
    await executeJob(app, store, adminRetry.data.data.job, 'backup_create');
    const adminDelete = await call(base, `/admin/backups/${a.backup.id}`, { method: 'DELETE' }, admin);
    assert.equal(adminDelete.response.status, 200);
    await executeJob(app, store, adminDelete.data.data.job, 'backup_delete');
    assert.equal(store.read().instanceBackups.find((row) => row.id === a.backup.id).status, 'deleted');

    const b = await createBackup('api-backup-b');
    await executeJob(app, store, b.job, 'backup_create');
    const customerDelete = await call(base, `/instances/${instance.id}/backups/${b.backup.id}`, { method: 'DELETE' }, owner);
    assert.equal(customerDelete.response.status, 200);
    await executeJob(app, store, customerDelete.data.data.job, 'backup_delete');
    assert.equal(store.read().instanceBackups.find((row) => row.id === b.backup.id).status, 'deleted');

    const c = await createBackup('api-backup-c');
    const queuedBackup = await call(base, `/instances/${instance.id}/backups`, { method: 'POST', body: { name: 'api-backup-d' } }, owner);
    assert.equal(queuedBackup.response.status, 200);
    assert.equal(queuedBackup.data.data.queued, true);
    const queuedSnap = await call(base, `/instances/${instance.id}/snapshots`, { method: 'POST', body: { name: 'queued-snap-1', description: 'auto-queued' } }, owner);
    assert.equal(queuedSnap.response.status, 200);
    assert.equal(queuedSnap.data.data.queued, true);
    const taskList = await call(base, `/instances/${instance.id}/tasks`, {}, owner);
    assert.equal(taskList.response.status, 200);
    assert.ok(taskList.data.data.tasks.some((t) => t.id === queuedSnap.data.data.job.id && t.status === 'pending'));
    assert.equal(taskList.data.data.backups, undefined);
    store.write(db => {
      db.asyncJobs.find(row => row.id === c.job.id).status = 'running';
      db.instanceBackups.find(row => row.id === c.backup.id).status = 'running';
    });
    const progressPath = `/instances/${instance.id}/tasks?includeBackups=1`;
    const progress = (await call(base, progressPath, {}, owner)).data.data;
    const runningTask = progress.tasks.find(row => row.id === c.job.id);
    assert.equal(runningTask.backupId, c.backup.id);
    assert.equal(runningTask.progress.phase, 'backup_generating');
    assert.equal(progress.backups.find(row => row.id === runningTask.backupId).status, 'running');
    assert.equal(progress.maxBackups, 10);
    assert.equal((await call(base, progressPath, {}, other)).response.status, 404);
    const cancelQueued = await call(base, `/instances/${instance.id}/tasks/${queuedSnap.data.data.job.id}/cancel`, { method: 'POST', body: {} }, owner);
    assert.equal(cancelQueued.response.status, 200);
    assert.equal(cancelQueued.data.data.task.status, 'cancelled');
    const cancelPendingBackup = await call(base, `/admin/jobs/${queuedBackup.data.data.job.id}/cancel`, { method: 'POST', body: {} }, admin);
    assert.equal(cancelPendingBackup.response.status, 200);
    assert.equal(store.read().instanceBackups.find(row => row.id === queuedBackup.data.data.backup.id).status, 'deleted');
    await executeJob(app, store, c.job, 'backup_create');
    assert.equal(store.read().instanceBackups.find((row) => row.id === c.backup.id).status, 'completed');
    const cancelCompleted = await call(base, `/instances/${instance.id}/tasks/${c.job.id}/cancel`, { method: 'POST', body: {} }, owner);
    assert.equal(cancelCompleted.response.status, 409);

    const pausePath = `/instances/${instance.id}/backups/${c.backup.id}/pause`;
    const post = (path, actor) => call(base, path, { method: 'POST', body: {} }, actor);
    assert.equal((await post(pausePath, owner)).data.error.code, 'BACKUP_NOT_PAUSABLE');
    store.write(db => {
      const backup = db.instanceBackups.find(row => row.id === c.backup.id);
      const job = db.asyncJobs.find(row => row.id === c.job.id);
      Object.assign(backup, { storageMode: 'local_staging_cloud', status: 'uploading' });
      job.status = 'pending'; // Upload awaiting worker recovery.
    });
    assert.equal((await post(pausePath, other)).response.status, 404);
    assert.equal((await post(`/admin/backups/${c.backup.id}/pause`, owner)).response.status, 403);
    assert.equal((await post(pausePath, owner)).data.data.backup.status, 'paused');
    assert.equal((await post(`/admin/backups/${c.backup.id}/pause`, admin)).data.data.backup.status, 'paused');
    const resume = await post(`/admin/backups/${c.backup.id}/retry`, admin);
    assert.equal(resume.data.data.backup.status, 'queued');
    assert.equal(resume.data.data.job.type, 'backup_upload');

    const history = store.write(db => {
      const logIds = [], jobIds = [];
      for (let i = 0; i < 56; i++) {
        logIds.push(addRow(db, 'logs', { instanceId: snapshotInstance.id, userId: ownerId, description: `event ${i}` }).id);
        jobIds.push(addRow(db, 'asyncJobs', {
          type: 'snapshot_create', targetType: 'instance', targetId: String(snapshotInstance.id),
          status: i === 0 ? 'pending' : 'completed', payload: { name: `snapshot-${i}` },
        }).id);
      }
      addRow(db, 'logs', { instanceId: snapshotInstance.id, userId: null, description: 'system' });
      return { logIds, jobIds };
    });
    const path = `/instances/${snapshotInstance.id}`;
    const detail = (await call(base, path, {}, owner)).data.data;
    assert.equal(detail.activity.length, 50);
    assert.ok(detail.activityTotal >= 56);
    const activity = (await call(base, path + '/activity?page=11&pageSize=5', {}, owner)).data.data;
    assert.deepEqual(activity.pagination, { page: 11, pageSize: 5, total: detail.activityTotal });
    assert.deepEqual(activity.activity.map(row => row.id), history.logIds.slice(1, 6).reverse());
    assert.equal((await call(base, path + '/activity', {}, admin)).data.data.activity[0].description, 'system');
    assert.equal((await call(base, path + '/activity?page=2', {}, other)).response.status, 404);
    assert.equal((await call(base, path + '/activity?pageSize=51', {}, owner)).response.status, 400);
    assert.equal((await call(base, path + '/tasks?page=0', {}, owner)).response.status, 400);
    assert.equal((await call(base, path + '/tasks', {}, owner)).data.data.tasks.length, 30);
    const first = (await call(base, path + '/tasks?includeBackups=1&page=1', {}, owner)).data.data;
    assert.deepEqual(first.pagination, { page: 1, pageSize: 5, total: 56 });
    assert.deepEqual(first.tasks.map(row => row.id), history.jobIds.slice(-5).reverse());
    assert.deepEqual(first.activeTasks.map(row => row.id), [history.jobIds[0]]);
    assert.deepEqual(first.backups, []);
    const last = (await call(base, path + '/tasks?page=99&pageSize=5', {}, owner)).data.data;
    assert.deepEqual(last.pagination, { page: 12, pageSize: 5, total: 56 });
    assert.deepEqual(last.tasks.map(row => row.id), [history.jobIds[0]]);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('backup storage connectivity checks the selected PVE node instead of only reading saved configuration', async (t) => {
  const calls = [];
  const pveToken = 'api@pve!test=sample-api-token';
  let liveStorages = [{ storage: 'backups', content: 'backup,iso', type: 'dir', active: 1, enabled: 1 }];
  const nodeServer = createServer((req, res) => {
    calls.push(req.url);
    res.setHeader('content-type', 'application/json');
    const actual = req.url === '/api2/json/nodes/pve-west/storage' && req.headers.authorization === `PVEAPIToken=${pveToken}`;
    res.statusCode = actual ? 200 : 404;
    res.end(JSON.stringify({ data: actual ? liveStorages : null }));
  });
  nodeServer.listen(0, '127.0.0.1');
  await once(nodeServer, 'listening');
  t.after(() => nodeServer.close());
  const root = await mkdtemp(join(tmpdir(), 'idc-backup-node-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const vault = new SecretVault('snapshot-backup-node-vault-key-32-bytes');
  const app = createApp({ store, vault, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`, admin = {};
  const post = (path, body = {}) => call(base, path, { method: 'POST', body }, admin);
  await post('/login', { email: 'admin@example.test', password: 'admin-password-123' });
  const add = await post('/admin/compute-nodes', {
    id: 'west', name: 'West', driverType: 'pve',
    pve: { nodeName: 'pve-west', endpoint: `http://127.0.0.1:${nodeServer.address().port}` },
    pveToken,
    backup: { storageMode: 'local', localStorage: 'backups' },
  });
  assert.equal(add.response.status, 200, JSON.stringify(add.data));
  const path = '/admin/compute-nodes/west/backup-storage/test';
  assert.equal((await post(path)).data.data.ok, true);
  const draftTestPath = '/admin/compute-nodes/backup-storage/test-config';
  liveStorages = [{ ...liveStorages[0], type: 'nfs' }];
  const draftConfig = {
    nodeId: 'west', driverType: 'pve',
    pve: { nodeName: 'pve-west', endpoint: `http://127.0.0.1:${nodeServer.address().port}` },
    pveAuthMethod: 'keep',
    backup: { storageMode: 'cloud', cloudProtocol: 'nfs', cloudStorageId: 'backups', cloudConfig: { server: '192.0.2.10', export: '/archive' } },
  };
  const draftTest = await post(draftTestPath, draftConfig);
  assert.equal(draftTest.data.data.ok, true, JSON.stringify(draftTest.data));
  assert.equal(draftTest.data.data.protocol, 'nfs');
  const newNodeTest = await post(draftTestPath, { ...draftConfig, nodeId: undefined, pveAuthMethod: 'token', pveToken });
  assert.equal(newNodeTest.data.data.ok, true, JSON.stringify(newNodeTest.data));
  assert.deepEqual(store.read().computeNodes.map(node => [node.id, node.backup.storageMode]), [['west', 'local']], 'testing drafts does not save them');
  assert.equal((await call(base, draftTestPath, { method: 'POST', body: draftConfig })).response.status, 401, 'only admins may test storage');
  const missingDraftStorage = await post(draftTestPath, { ...draftConfig, backup: { ...draftConfig.backup, cloudStorageId: 'not-mounted' } });
  assert.equal(missingDraftStorage.data.data.ok, false);
  assert.equal(missingDraftStorage.data.data.code, 'BACKUP_STORAGE_INACTIVE');
  liveStorages = [{ ...liveStorages[0], type: 'dir', active: 0 }];
  assert.equal((await post(path)).data.data.code, 'BACKUP_STORAGE_INACTIVE');
  assert.deepEqual(calls, Array(5).fill('/api2/json/nodes/pve-west/storage'));
});
