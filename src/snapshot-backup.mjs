import { randomUUID } from 'node:crypto';
import { addRow, log, now } from './store.mjs';
import { createNodeDriver, resolveInstanceNode } from './node-management.mjs';
export { resolveInstanceNode } from './node-management.mjs';
import { createNodeTransfer, removeNodeFile, resolveStorageVolumePath } from './node-ssh.mjs';
import { addPendingJob, cancelJob, enqueueJob, wakeJobWorkers } from './jobs.mjs';
import { requireLiveInstance, verifyVmBinding } from './instance-guard.mjs';
import { ensureManagedDiskIo, instanceDiskIoLimits } from './disk-io.mjs';
import { applyTrafficBandwidth, captureTrafficBandwidth, trafficExhausted } from './traffic-policy.mjs';

const SNAPSHOT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;
const BACKUP_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/;
const ACTIVE_JOB = new Set(['pending', 'running']);
const BACKUP_JOB_TYPES = new Set(['backup_create', 'backup_upload', 'backup_restore', 'backup_delete']);
export const INSTANCE_QUEUE_JOB_TYPES = new Set([...BACKUP_JOB_TYPES, 'snapshot_create', 'snapshot_rollback', 'snapshot_delete', 'instance_reinstall']);
const INSTANCE_LOCKS = new WeakMap();
const BACKUP_UPLOAD_ABORTS = new WeakMap();
function ensureRestoreKeepsIpv6Removal(instance, capturedAt) {
  if (instance.pendingNetworkChange?.operation === 'ipv6-remove'
    || (instance.ipv6RemovedAt && !(Date.parse(capturedAt) > Date.parse(instance.ipv6RemovedAt)))) {
    throw fail(409, 'RESTORE_IPV6_REMOVED', '无法恢复可能包含已释放 IPv6 地址的快照或备份');
  }
}
function uploadAborters(store) {
  if (!BACKUP_UPLOAD_ABORTS.has(store)) BACKUP_UPLOAD_ABORTS.set(store, new Map());
  return BACKUP_UPLOAD_ABORTS.get(store);
}
export function forcePauseBackupUpload(store, backupId) {
  const db = store.read();
  const row = db.instanceBackups.find(item => item.id === backupId);
  if (row && ['pausing', 'paused'].includes(row.status)) return publicBackup(row);
  const job = db.asyncJobs.find(item => item.targetType === 'backup' && Number(item.targetId) === backupId
    && ['backup_create', 'backup_upload'].includes(item.type) && ACTIVE_JOB.has(item.status));
  if (!job || row?.status !== 'uploading') throw fail(409, 'BACKUP_NOT_PAUSABLE', '当前备份没有正在运行的上传任务');
  if (job.status === 'pending') {
    cancelJob(store, job.id, { reason: '上传已暂停', onCancel: (data) => {
      Object.assign(data.instanceBackups.find(item => item.id === backupId), { status: 'paused', errorMessage: '', updatedAt: now() });
    } });
    return publicBackup(store.read().instanceBackups.find(item => item.id === backupId));
  }
  store.write(data => {
    Object.assign(data.asyncJobs.find(item => item.id === job.id), { cancelRequested: true, updatedAt: now() });
    Object.assign(data.instanceBackups.find(item => item.id === backupId), { status: 'pausing', updatedAt: now() });
  });
  uploadAborters(store).get(job.id)?.abort(pausedUploadError());
  return publicBackup(store.read().instanceBackups.find(item => item.id === backupId));
}
const pausedUploadError = () => Object.assign(new Error('上传已暂停'), { code: 'BACKUP_PAUSED', retryable: false });
function locksFor(store) {
  if (!INSTANCE_LOCKS.has(store)) INSTANCE_LOCKS.set(store, new Set());
  return INSTANCE_LOCKS.get(store);
}
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

export function resolveSnapshotLimit(node, instance = null, db = null) {
  const instVal = instance?.maxSnapshots;
  if (instVal !== undefined && instVal !== null && instVal !== '' && Number.isFinite(Number(instVal)) && Number(instVal) >= 0) {
    return Math.trunc(Number(instVal));
  }
  const product = db?.products?.find((row) => row.id === instance?.productId) || instance?.product;
  const prodVal = product?.maxSnapshots;
  if (prodVal !== undefined && prodVal !== null && prodVal !== '' && Number.isFinite(Number(prodVal)) && Number(prodVal) >= 0) {
    return Math.trunc(Number(prodVal));
  }
  const nodeVal = node?.backup?.maxSnapshotsPerInstance;
  if (nodeVal !== undefined && nodeVal !== null && nodeVal !== '' && Number.isFinite(Number(nodeVal)) && Number(nodeVal) >= 0) {
    return Math.trunc(Number(nodeVal));
  }
  // 实例、商品、节点三层都没有设置时返回 null，由调用方提示「未配置」，而不是悄悄套用一个默认上限。
  return null;
}

export function resolveBackupLimit(node, instance = null, db = null) {
  const instVal = instance?.maxBackups;
  if (instVal !== undefined && instVal !== null && instVal !== '' && Number.isFinite(Number(instVal)) && Number(instVal) >= 0) {
    return Math.trunc(Number(instVal));
  }
  const product = db?.products?.find((row) => row.id === instance?.productId) || instance?.product;
  const prodVal = product?.maxBackups;
  if (prodVal !== undefined && prodVal !== null && prodVal !== '' && Number.isFinite(Number(prodVal)) && Number(prodVal) >= 0) {
    return Math.trunc(Number(prodVal));
  }
  const nodeVal = node?.backup?.maxBackupsPerInstance;
  if (nodeVal !== undefined && nodeVal !== null && nodeVal !== '' && Number.isFinite(Number(nodeVal)) && Number(nodeVal) >= 0) {
    return Math.trunc(Number(nodeVal));
  }
  return null;
}

function jobMatchesInstance(db, job, instanceId) {
  const id = Number(instanceId);
  if (Number(job.payload?.instanceId) === id) return true;
  if (job.targetType === 'instance' && Number(job.targetId) === id) return true;
  const backupId = Number(job.payload?.backupId || (job.targetType === 'backup' ? job.targetId : 0));
  if (backupId && (db.instanceBackups || []).some((row) => row.id === backupId && row.instanceId === id)) return true;
  return false;
}

export function instanceBusy(store, instanceId, { ignoreJobId = null, includePending = true } = {}) {
  const id = Number(instanceId);
  if (!Number.isFinite(id)) return false;
  if (locksFor(store).has(id)) return true;
  const db = store.read();
  if (db.transfers?.some(row => row.instanceId === id && row.status === 'review')) return true;
  return (db.asyncJobs || []).some((job) => {
    const matchStatus = includePending ? ACTIVE_JOB.has(job.status) : job.status === 'running';
    if (!matchStatus || (!INSTANCE_QUEUE_JOB_TYPES.has(job.type) && job.type !== 'instance_transfer_reprovision') || job.id === ignoreJobId) return false;
    return jobMatchesInstance(db, job, id);
  });
}

export async function withInstanceLock(store, instanceId, fn, options = {}) {
  const id = Number(instanceId);
  if (!Number.isFinite(id)) return fn();
  if (instanceBusy(store, id, options)) throw fail(409, 'INSTANCE_BUSY', '实例正在执行其他操作，请稍后重试');
  const locks = locksFor(store);
  locks.add(id);
  try { return await fn(); }
  finally { locks.delete(id); }
}

export function cancelPendingInstanceOperations(db, instanceId) {
  for (const job of db.asyncJobs || []) {
    if (job.status !== 'pending' || !INSTANCE_QUEUE_JOB_TYPES.has(job.type) || job.type === 'backup_delete' || !jobMatchesInstance(db, job, instanceId)) continue;
    Object.assign(job, { status: 'cancelled', error: '实例销毁时取消', updatedAt: now() });
    if (job.type === 'backup_create' || job.type === 'backup_upload') {
      const row = db.instanceBackups.find(item => item.id === Number(job.payload?.backupId || job.targetId));
      if (row && row.status !== 'completed' && row.status !== 'deleted') {
        Object.assign(row, { status: 'failed', errorMessage: '实例销毁时取消', lastOperation: job.type, updatedAt: now() });
      }
    }
  }
}

function text(value, fallback = '') { return value === undefined || value === null ? fallback : String(value).trim(); }
function backupName(vmid, requested) {
  const value = text(requested);
  if (value) {
    if (!BACKUP_NAME.test(value)) throw fail(400, 'BACKUP_NAME_INVALID', '备份名称只能包含字母、数字、点、下划线和短横线');
    return value;
  }
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  return `vzdump-qemu-${vmid}-${stamp}`;
}

function snapshotName(value) {
  const name = text(value);
  if (!SNAPSHOT_NAME.test(name)) throw fail(400, 'SNAPSHOT_NAME_INVALID', '快照名称只能包含字母、数字、点、下划线和短横线');
  return name;
}

function publicSnapshot(row) { return { ...row }; }

export function publicBackup(row) {
  const { transferState, backupConfig, backupAuthEnc, vmIdentity, restoreTempPath, restoreTempOrphans, restoreDownloadComplete, restoreArchiveInUse, ...safe } = row;
  const state = transferState && typeof transferState === 'object' ? transferState : {};
  return {
    ...safe,
    transferState: {
      ...(state.uploadId ? { uploadId: state.uploadId } : {}),
      ...(Number.isSafeInteger(state.completedParts) ? { completedParts: state.completedParts }
        : Array.isArray(state.parts) ? { completedParts: state.parts.length } : {}),
      ...(Array.isArray(state.completed) ? { completedChunks: state.completed.length } : {}),
      ...(state.manifest ? { manifest: state.manifest } : {}),
    },
  };
}

export function instanceDriver({ store, vault, directPve = null, driverFactory = createNodeDriver }, instance) {
  const node = resolveInstanceNode(store.read(), instance);
  if (node) return { node, driver: driverFactory(node, vault) };
  const direct = typeof directPve === 'function' ? directPve() : directPve;
  if (direct && (!instance?.pve?.nodeId || instance.pve.nodeId === 'direct')) return { node: null, driver: direct };
  throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '实例所属 PVE 驱动未配置');
}

export async function listSnapshots({ store, vault, directPve = null, driverFactory = createNodeDriver }, instance) {
  const local = (store.read().instanceSnapshots || []).filter((row) => row.instanceId === instance.id).map(publicSnapshot);
  let remote = [];
  try {
    requireLiveInstance(instance);
    const { driver } = instanceDriver({ store, vault, directPve, driverFactory }, instance);
    await verifyVmBinding(store.read(), instance, driver);
    if (typeof driver.listSnapshots === 'function') remote = await driver.listSnapshots(instance.pve?.vmid);
  } catch { /* Local records remain visible when PVE is temporarily unavailable. */ }
  const byName = new Map(local.map((row) => [row.snapName, row]));
  for (const row of remote) {
    const existing = byName.get(row.name);
    if (existing) Object.assign(existing, { description: row.description || existing.description, vmstate: row.vmstate, status: 'completed' });
    else byName.set(row.name, { snapName: row.name, description: row.description || '', vmstate: Boolean(row.vmstate), status: 'completed', source: 'pve', createdAt: row.createdAt || '' });
  }
  return [...byName.values()].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export async function createSnapshot(options, instance, payload = {}) {
  if (!instance || instance.status === 'deleted') throw fail(409, 'INSTANCE_NOT_OPERABLE', '实例已删除，不能创建快照');
  return withInstanceLock(options.store, instance.id, () => createSnapshotUnlocked(options, instance, payload));
}
async function createSnapshotUnlocked({ store, vault, directPve = null, driverFactory = createNodeDriver, user }, instance, { name, description = '', vmstate = false } = {}) {
  requireLiveInstance(instance);
  const snapName = snapshotName(name);
  if (!instance.pve?.vmid) throw fail(409, 'PVE_VM_REQUIRED', '实例没有可用的 PVE 虚拟机');
  const db = store.read();
  const node = resolveInstanceNode(db, instance);
  const limit = resolveSnapshotLimit(node, instance, db);
  if (limit === null) throw fail(409, 'SNAPSHOT_LIMIT_NOT_CONFIGURED', '未配置快照上限，请先在实例、商品或节点中设置');
  const existing = limit > 0 ? (await listSnapshots({ store, vault, directPve, driverFactory }, instance)).filter((row) => row.status !== 'deleted') : [];
  if (limit > 0 && existing.length >= limit) throw fail(409, 'SNAPSHOT_LIMIT_REACHED', `每个实例最多保留 ${limit} 个快照`);
  const { driver } = instanceDriver({ store, vault, directPve, driverFactory }, instance);
  await verifyVmBinding(store.read(), instance, driver);
  const row = store.write((db) => addRow(db, 'instanceSnapshots', {
    instanceId: instance.id, userId: user.id, nodeId: node?.id || instance.pve?.nodeId || instance.node || null,
    vmid: String(instance.pve.vmid), snapName, description: text(description).slice(0, 300), vmstate: Boolean(vmstate), status: 'creating', errorMessage: '',
  }));
  try {
    await store.persist?.();
    await driver.createSnapshot(instance.pve.vmid, { name: snapName, description: row.description, vmstate: row.vmstate });
    return store.write((db) => {
      const target = db.instanceSnapshots.find((item) => item.id === row.id);
      if (target) Object.assign(target, { status: 'completed', updatedAt: now() });
      log(db, user, `创建实例 #${instance.id} 快照 ${snapName}`, { instanceId: instance.id });
      return publicSnapshot(target || row);
    });
  } catch (error) {
    store.write((db) => {
      const target = db.instanceSnapshots.find((item) => item.id === row.id);
      if (target) Object.assign(target, { status: 'failed', lastOperation: 'backup_delete', errorMessage: String(error.message || error).slice(0, 1000), updatedAt: now() });
    });
    throw error;
  }
}

export async function rollbackSnapshot(options, instance, name) {
  if (!instance || instance.status === 'deleted') throw fail(409, 'INSTANCE_NOT_OPERABLE', '实例已删除，不能回滚快照');
  return withInstanceLock(options.store, instance.id, () => rollbackSnapshotUnlocked(options, instance, name));
}
async function rollbackSnapshotUnlocked({ store, vault, directPve = null, driverFactory = createNodeDriver, user }, instance, name) {
  requireLiveInstance(instance);
  const snapName = snapshotName(name);
  const { driver } = instanceDriver({ store, vault, directPve, driverFactory }, instance);
  await verifyVmBinding(store.read(), instance, driver);
  if (instance.ipv6RemovedAt || instance.pendingNetworkChange?.operation === 'ipv6-remove') {
    const snapshots = await driver.listSnapshots?.(instance.pve.vmid);
    ensureRestoreKeepsIpv6Removal(instance, snapshots?.find(snapshot => snapshot.name === snapName)?.createdAt);
  }
  await prepareTrafficRestore(store, instance, driver);
  const diskIoLimits = instanceDiskIoLimits(instance);
  const result = await driver.rollbackSnapshot(instance.pve.vmid, snapName,
    diskIoLimits ? { diskIoLimits, vmIdentity: instance.pve.identity } : undefined);
  store.write((db) => {
    const row = (db.instanceSnapshots || []).find((item) => item.instanceId === instance.id && item.snapName === snapName);
    if (row) Object.assign(row, { status: 'completed', updatedAt: now(), errorMessage: '' });
    const target = db.instances.find((item) => item.id === instance.id);
    if (target && ['active', 'running', 'stopped'].includes(target.status) && ['running', 'stopped'].includes(result?.status)) {
      Object.assign(target, { status: result.status, updatedAt: now() });
    }
    log(db, user, `回滚实例 #${instance.id} 到快照 ${snapName}`, { instanceId: instance.id });
  });
  await restoreTrafficBandwidth(store, instance.id, driver);
  return { name: snapName, rolledBack: true };
}

// Persist the retry before the remote restore, including when its result is unknown.
async function prepareTrafficRestore(store, instance, driver) {
  const exhausted = trafficExhausted(instance);
  if (!exhausted && !instance.trafficThrottledAt && !instance.trafficBandwidthRestore) return;
  const config = await verifyVmBinding(store.read(), instance, driver);
  await captureTrafficBandwidth(store, instance, config);
  store.write(db => {
    const row = db.instances.find(item => item.id === instance.id);
    Object.assign(row, { trafficThrottledAt: '', lifecycleAction: exhausted ? 'throttle_traffic' : 'restore_traffic',
      lifecycleActionAt: now(), lifecycleError: '', lifecycleAttempts: 0 });
  });
  await store.persist?.();
}

async function restoreTrafficBandwidth(store, instanceId, driver) {
  const instance = store.read().instances.find(item => item.id === instanceId);
  if (!['throttle_traffic', 'restore_traffic'].includes(instance?.lifecycleAction)) return;
  try {
    const config = await verifyVmBinding(store.read(), instance, driver);
    await applyTrafficBandwidth(store, instance, driver, config);
    store.write(db => {
      const row = db.instances.find(item => item.id === instanceId);
      const exhausted = trafficExhausted(row);
      Object.assign(row, { trafficThrottledAt: exhausted ? now() : '', lifecycleAction: '', lifecycleActionAt: '', lifecycleError: '', lifecycleAttempts: 0 });
      if (!exhausted) delete row.trafficBandwidthRestore;
    });
  } catch (error) {
    store.write(db => {
      db.instances.find(item => item.id === instanceId).lifecycleError = String(error.message || error).slice(0, 1000);
    });
    throw error;
  }
}

export async function deleteSnapshot(options, instance, name) {
  return withInstanceLock(options.store, instance.id, () => deleteSnapshotUnlocked(options, instance, name));
}
async function deleteSnapshotUnlocked({ store, vault, directPve = null, driverFactory = createNodeDriver, user }, instance, name) {
  requireLiveInstance(instance);
  const snapName = snapshotName(name);
  const { driver } = instanceDriver({ store, vault, directPve, driverFactory }, instance);
  await verifyVmBinding(store.read(), instance, driver);
  await driver.deleteSnapshot(instance.pve.vmid, snapName);
  store.write((db) => {
    db.instanceSnapshots = (db.instanceSnapshots || []).filter((row) => !(row.instanceId === instance.id && row.snapName === snapName));
    log(db, user, `删除实例 #${instance.id} 快照 ${snapName}`, { instanceId: instance.id });
  });
  return { name: snapName, deleted: true };
}

function createBackupRecordUnlocked(store, { instance, node, user, name, requestId = '' }) {
  requireLiveInstance(instance);
  const config = node?.backup || {};
  const storageMode = ['local', 'cloud', 'local_staging_cloud'].includes(config.storageMode) ? config.storageMode : 'local';
  const cloudProtocol = config.cloudProtocol || 'none';
  const rowName = backupName(instance.pve?.vmid, name);
  return store.write((db) => {
    if ((db.instanceBackups || []).some((row) => row.instanceId === instance.id && row.name === rowName && row.status !== 'deleted')) throw fail(409, 'BACKUP_NAME_EXISTS', '备份名称已存在');
    const limit = resolveBackupLimit(node, instance, db);
    if (limit === null) throw fail(409, 'BACKUP_LIMIT_NOT_CONFIGURED', '未配置备份上限，请先在实例、商品或节点中设置');
    const current = (db.instanceBackups || []).filter((row) => row.instanceId === instance.id && row.status !== 'deleted');
    if (limit > 0 && current.length >= limit) throw fail(409, 'BACKUP_LIMIT_REACHED', `每个实例最多保留 ${limit} 个备份`);
    const row = addRow(db, 'instanceBackups', {
      instanceId: instance.id, userId: user.id, nodeId: node?.id || instance.pve?.nodeId || instance.node || null,
      vmid: String(instance.pve?.vmid || ''), name: rowName, storageMode, cloudProtocol,
      vmIdentity: instance.pve?.identity || '', cloudStorageId: storageMode === 'cloud' ? config.cloudStorageId : '',
      backupConfig: structuredClone(config), backupAuthEnc: node?.backupAuthEnc || '',
      localStorage: storageMode === 'cloud' ? '' : (config.localStorage || 'local'),
      localVolid: '', localPath: '', cloudLocation: '', sizeBytes: 0, progressBytes: 0, sha256: '',
      transferState: {}, status: 'queued', localDeletedAt: null, errorMessage: '', requestId,
      restoreTempPath: '', restoreTempOrphans: [], restoreDownloadComplete: false,
    });
    return publicBackup(row);
  });
}

export function createBackupRecord(store, options) {
  const { instance } = options;
  if (instance.status === 'deleted') throw fail(409, 'INSTANCE_NOT_OPERABLE', '实例已删除，不能创建备份');
  if (instanceBusy(store, instance.id)) throw fail(409, 'INSTANCE_BUSY', '实例正在执行快照或备份任务，请稍后重试');
  return createBackupRecordUnlocked(store, options);
}

export async function createAndEnqueueBackup(store, options) {
  const { instance } = options;
  if (instance.status === 'deleted') throw fail(409, 'INSTANCE_NOT_OPERABLE', '实例已删除，不能创建备份');
  const queued = instanceBusy(store, instance.id);
  const backup = createBackupRecordUnlocked(store, options);
  const job = enqueueBackup(store, backup.id, 'backup_create', { allowLocked: true });
  return { backup, job, queued };
}

export function enqueueBackup(store, backupId, type = 'backup_create', { allowLocked = true } = {}) {
  const row = (store.read().instanceBackups || []).find((item) => item.id === backupId);
  if (!row) throw fail(404, 'BACKUP_NOT_FOUND', '备份不存在');
  if (type !== 'backup_delete') {
    const instance = requireLiveInstance(store.read().instances.find(item => item.id === row.instanceId));
    if (type === 'backup_restore') ensureRestoreKeepsIpv6Removal(instance, row.createdAt);
  }
  const existing = (store.read().asyncJobs || []).find((job) => job.targetType === 'backup' && job.targetId === String(backupId) && ACTIVE_JOB.has(job.status) && BACKUP_JOB_TYPES.has(job.type));
  if (existing) {
    if (existing.type === type) return existing;
    throw fail(409, 'BACKUP_BUSY', '该备份已有任务正在执行或排队，请稍后重试');
  }
  if (!allowLocked && instanceBusy(store, row.instanceId)) throw fail(409, 'INSTANCE_BUSY', '实例正在执行快照或备份任务，请稍后重试');
  const spec = { type, targetType: 'backup', targetId: String(backupId), payload: { backupId, instanceId: row.instanceId, backupName: row.name } };
  if (type !== 'backup_upload' || row.status !== 'paused') return enqueueJob(store, spec);
  const job = store.write(db => {
    Object.assign(db.instanceBackups.find(item => item.id === backupId), { status: 'queued', updatedAt: now() });
    return addPendingJob(db, spec);
  });
  queueMicrotask(() => wakeJobWorkers(store));
  return job;
}

function updateBackup(store, id, patch) {
  return store.write((db) => {
    const row = (db.instanceBackups || []).find((item) => item.id === id);
    if (!row) return null;
    Object.assign(row, patch, { updatedAt: now() });
    return publicBackup(row);
  });
}

function updateBackupJobProgress(store, jobId, phase, event = {}) {
  if (!jobId) return;
  const bytes = Math.max(0, Number(event.bytes || 0));
  const total = Math.max(0, Number(event.total || 0));
  const progress = {
    phase,
    bytes,
    total,
    percent: total > 0 ? Math.min(100, Math.round(bytes / total * 100)) : null,
  };
  store.write((db) => {
    const job = (db.asyncJobs || []).find((item) => item.id === jobId);
    if (job) Object.assign(job, { progress, updatedAt: now() });
  });
}

function backupNode(store, row) {
  const instance = store.read().instances.find((item) => item.id === row.instanceId);
  const node = resolveInstanceNode(store.read(), instance);
  return { instance, node };
}

const usesTransfer = row => row.storageMode === 'local_staging_cloud' && ['s3', 'webdav', 'sftp', 'ftp'].includes(row.cloudProtocol);
function transferNodeForBackup(node, row) {
  if (!node?.ssh?.enabled) throw fail(409, 'SSH_REQUIRED', '节点 SSH 不可用，无法访问备份存储');
  if (row.backupConfig) {
    const config = row.backupConfig;
    const sameDestination = config.cloudProtocol === node.backup?.cloudProtocol
      && JSON.stringify(config.cloudConfig || {}) === JSON.stringify(node.backup?.cloudConfig || {});
    return { ...node, backup: config, backupAuthEnc: sameDestination ? node.backupAuthEnc : row.backupAuthEnc };
  }
  if (node.backup?.cloudProtocol !== row.cloudProtocol) throw fail(409, 'BACKUP_STORAGE_CHANGED', '旧备份没有原云端连接记录，请核对节点的原备份配置');
  return node;
}

function sourceStorage(row, node) {
  if (row.localVolid?.includes(':')) return row.localVolid.split(':', 1)[0];
  return row.storageMode === 'cloud' ? row.cloudStorageId || node?.backup?.cloudStorageId : row.localStorage || node?.backup?.localStorage || 'local';
}

async function deleteArchiveCopies({ store, vault, driver, node, row, transferFactory, removeLocalFile }) {
  if (row.restoreArchiveInUse) throw fail(409, 'BACKUP_RESTORE_UNCONFIRMED', '节点恢复任务结果未确认，请核对后清理暂存归档');
  await removeRestoreTempFiles(row, node, vault, removeLocalFile);
  if (row.localVolid && !row.localDeletedAt) {
    try { await driver.deleteBackupVolume(sourceStorage(row, node), row.localVolid); }
    catch (error) { if (error.status !== 404) throw error; }
    updateBackup(store, row.id, { localDeletedAt: now() });
    await store.persist?.();
  }
  if (usesTransfer(row) && (row.cloudObject || row.cloudLocation || Object.keys(row.transferState || {}).length) && !row.cloudDeletedAt) {
    const transfer = await transferFactory(transferNodeForBackup(node, row), vault);
    await transfer.remove({ target: row.cloudObject || backupFilename(row, null), state: row.transferState || {} });
    updateBackup(store, row.id, { cloudDeletedAt: now() });
    await store.persist?.();
  }
  updateBackup(store, row.id, { status: 'deleted', cloudLocation: '', errorMessage: '', restoreTempPath: '', restoreTempOrphans: [], restoreDownloadComplete: false });
}

function latestBackupContent(contents, vmid) {
  const sorted = [...contents].sort((a, b) => Number(b.ctime || 0) - Number(a.ctime || 0));
  // Never adopt another VM's archive just because it is the newest item in a
  // shared backup storage. A missing VMID match is an error for the caller.
  if (!vmid) return null;
  return sorted.find((row) => String(row.vmid || '') === String(vmid)) || null;
}

function backupFilename(row, content) {
  const volid = String(content?.volid || row.localVolid || '');
  const filename = volid.split('/').pop() || `${row.name}.vma.zst`;
  return filename.replace(/[^A-Za-z0-9_.-]/g, '_');
}

function safeRestoreTempPaths(row) {
  const prefix = 'vzdump-qemu-' + row.vmid + '-idc-restore-' + row.id + '-';
  return [...new Set([row.restoreTempPath, ...(Array.isArray(row.restoreTempOrphans) ? row.restoreTempOrphans : [])])]
    .filter((path) => {
      if (typeof path !== 'string' || !path.startsWith('/') || /[\r\n\0]/.test(path) || path.split('/').includes('..')) return false;
      const name = path.split('/').pop();
      return name.startsWith(prefix) && /^[a-f0-9-]{36}\.vma(?:\.(?:zst|lzo|gz|gzip))?$/i.test(name.slice(prefix.length));
    });
}

async function removeRestoreTempFiles(row, node, vault, removeLocalFile = removeNodeFile) {
  const paths = safeRestoreTempPaths(row);
  for (const path of paths) {
    await removeLocalFile(node, vault, path);
    await removeLocalFile(node, vault, path + '.part');
  }
  return paths;
}

async function transferForNode(node, vault, transferFactory, onEvent) {
  return transferFactory(node, vault, { onEvent });
}

export function createSnapshotBackupJobHandlers({ store, vault = null, directPve = null, driverFactory = createNodeDriver, transferFactory = createNodeTransfer, pathResolver = resolveStorageVolumePath, removeLocalFile = removeNodeFile, logger = console } = {}) {
  async function runCreate(job) {
    const backupId = Number(job.payload?.backupId || job.targetId);
    let row = (store.read().instanceBackups || []).find((item) => item.id === backupId);
    if (!row) throw fail(404, 'BACKUP_NOT_FOUND', '备份不存在');
    if (row.status === 'deleted') return { backupId, skipped: true };
    try {
      if (store.read().asyncJobs?.find(item => item.id === job.id)?.cancelRequested) throw pausedUploadError();
      updateBackup(store, row.id, { status: 'running', lastOperation: job.type || 'backup_create', errorMessage: '' });
      updateBackupJobProgress(store, job.id, 'backup_preparing');
      const { instance, node } = backupNode(store, row);
      requireLiveInstance(instance);
      ensureRestoreKeepsIpv6Removal(instance, row.createdAt);
      if (!instance.pve?.vmid || String(instance.pve.vmid) !== String(row.vmid) || (row.nodeId && row.nodeId !== (node?.id || instance.pve.nodeId || instance.node))) {
        throw fail(409, 'BACKUP_BINDING_MISMATCH', '备份记录与当前实例的节点或虚拟机编号不一致');
      }
      const { driver } = instanceDriver({ store, vault, directPve, driverFactory }, instance);
      await verifyVmBinding(store.read(), instance, driver);
      const config = row.backupConfig || node?.backup || {};
      const storage = sourceStorage(row, node);
      let content = null;
      if (!row.localVolid && !(row.storageMode === 'cloud' && row.cloudLocation)) {
        const existingVolumes = typeof driver.backupContent === 'function'
          ? new Set((await driver.backupContent(storage)).map((item) => item.volid))
          : null;
        updateBackupJobProgress(store, job.id, 'backup_generating');
        const result = await driver.createBackup(row.vmid, {
          storage, compression: config.compression || 'zstd', mode: config.mode || 'snapshot', timeoutMs: config.backupTimeoutMs,
        });
        if (result?.volid) content = { volid: result.volid, size: Number(result.size || 0), vmid: row.vmid, ctime: Math.floor(Date.now() / 1000) };
        else if (existingVolumes) content = latestBackupContent((await driver.backupContent(storage)).filter((item) => !existingVolumes.has(item.volid)), row.vmid);
        if (!content?.volid) throw fail(502, 'BACKUP_CONTENT_NOT_FOUND', 'PVE 未返回备份卷，请检查 vzdump 权限和存储');
        updateBackup(store, row.id, { localVolid: content.volid, sizeBytes: Number(content.size || 0), progressBytes: 0 });
        updateBackupJobProgress(store, job.id, 'backup_preparing');
        row = (store.read().instanceBackups || []).find((item) => item.id === backupId);
      }
      if (row.storageMode === 'cloud') {
        updateBackup(store, row.id, { status: 'completed', progressBytes: Number(row.sizeBytes || 0), cloudLocation: `${storage}:${row.localVolid || ''}` });
        updateBackupJobProgress(store, job.id, 'completed', { bytes: row.sizeBytes, total: row.sizeBytes });
        return { backupId, status: 'completed', mode: 'cloud' };
      }
      if (row.storageMode === 'local') {
        updateBackup(store, row.id, { status: 'completed', progressBytes: Number(row.sizeBytes || 0) });
        updateBackupJobProgress(store, job.id, 'completed', { bytes: row.sizeBytes, total: row.sizeBytes });
        return { backupId, status: 'completed', mode: 'local' };
      }
      if (row.storageMode !== 'local_staging_cloud') throw fail(409, 'BACKUP_MODE_INVALID', '备份存储模式无效');
      if (!node?.ssh?.enabled) throw fail(409, 'SSH_REQUIRED', '本地暂存+云端模式需要启用节点 SSH');
      if (!['s3', 'webdav', 'sftp', 'ftp'].includes(row.cloudProtocol)) throw fail(409, 'BACKUP_PROTOCOL_INVALID', '本地暂存+云端模式需要通用协议');
      const localPath = row.localPath || await pathResolver(node, vault, row.localStorage, row.localVolid, { timeoutMs: 60000 });
      const transfer = await transferForNode(transferNodeForBackup(node, row), vault, transferFactory, (event) => {
        if (event?.type === 'progress') {
          updateBackup(store, row.id, { progressBytes: Number(event.bytes || 0), transferState: event.state || {} });
          updateBackupJobProgress(store, job.id, 'uploading', event);
        }
      });
      const target = row.cloudObject || (row.backupConfig && !Object.keys(row.transferState || {}).length ? row.id + '-' + backupFilename(row, content) : backupFilename(row, content));
      const controller = new AbortController();
      uploadAborters(store).set(job.id, controller);
      let uploaded;
      try {
        updateBackup(store, row.id, { localPath, cloudObject: target, status: 'uploading' });
        updateBackupJobProgress(store, job.id, 'uploading', { bytes: row.progressBytes, total: row.sizeBytes });
        await store.persist?.();
        controller.signal.throwIfAborted();
        uploaded = await transfer.upload({ source: localPath, target, state: row.transferState || {}, signal: controller.signal });
        controller.signal.throwIfAborted();
      } finally {
        uploadAborters(store).delete(job.id);
      }
      const size = Number(uploaded.size || row.sizeBytes || 0);
      updateBackup(store, row.id, {
        status: 'completed', progressBytes: size, sizeBytes: size,
        sha256: uploaded.sha256 || '', cloudLocation: uploaded.location || '', transferState: uploaded.state || {}, errorMessage: '',
      });
      updateBackupJobProgress(store, job.id, config.keepLocalAfterUpload === true ? 'completed' : 'backup_cleanup', { bytes: size, total: size });
      await store.persist?.();
      if (config.keepLocalAfterUpload !== true) {
        try {
          await driver.deleteBackupVolume(row.localStorage, row.localVolid);
          updateBackup(store, row.id, { localDeletedAt: now() });
        } catch (error) {
          updateBackup(store, row.id, { errorMessage: `云端已完成，本地暂存清理失败：${error.message}` });
        }
      }
      return { backupId, status: 'completed', mode: 'local_staging_cloud' };
    } catch (error) {
      const current = (store.read().instanceBackups || []).find((item) => item.id === row.id);
      if (error.code === 'BACKUP_PAUSED' || current?.status === 'pausing') {
        updateBackup(store, row.id, { status: 'paused', errorMessage: '' });
        throw pausedUploadError();
      }
      const transferState = Object.keys(error.state || {}).length ? error.state : current?.transferState || row.transferState || {};
      updateBackup(store, row.id, { status: 'failed', errorMessage: String(error.message || error).slice(0, 1000), transferState });
      throw error;
    }
  }

  async function runRestore(job) {
    const backupId = Number(job.payload?.backupId || job.targetId);
    const row = (store.read().instanceBackups || []).find((item) => item.id === backupId);
    if (!row) throw fail(404, 'BACKUP_NOT_FOUND', '备份不存在');
    if (row.status === 'deleted' || row.cloudDeletedAt) throw fail(409, 'BACKUP_NOT_READY', '备份已删除或正在清理');
    const resumable = Boolean(row.restoreTempPath && !row.restoreDownloadComplete);
    updateBackup(store, row.id, { status: 'restoring', lastOperation: 'backup_restore', progressBytes: resumable ? Number(row.progressBytes || 0) : 0, errorMessage: '' });
    updateBackupJobProgress(store, job.id, 'backup_preparing');
    let stagingNode = null;
    let downloadedPath = '';
    let downloadCompleted = false;
    let restoreMayUseArchive = false;
    try {
      const { instance, node } = backupNode(store, row);
      requireLiveInstance(instance);
      if (!instance.pve?.vmid || String(instance.pve.vmid) !== String(row.vmid) || (row.nodeId && row.nodeId !== (node?.id || instance.pve.nodeId || instance.node))) {
        throw fail(409, 'BACKUP_BINDING_MISMATCH', '备份记录与当前实例的节点或虚拟机编号不一致');
      }
      const { driver } = instanceDriver({ store, vault, directPve, driverFactory }, instance);
      if ((row.vmIdentity || '') !== (instance.pve.identity || '')) throw fail(409, 'BACKUP_BINDING_MISMATCH', '备份不是该虚拟机身份创建的，禁止覆盖恢复');
      await verifyVmBinding(store.read(), instance, driver);
      let archive = row.localVolid;
      if (row.storageMode === 'local_staging_cloud') {
        if (!row.cloudLocation) throw fail(409, 'BACKUP_NOT_READY', '云端备份尚未完成');
        const transfer = await transferForNode(transferNodeForBackup(node, row), vault, transferFactory, (event) => {
          if (event?.type === 'progress') {
            updateBackup(store, row.id, { progressBytes: Number(event.bytes || 0) });
            updateBackupJobProgress(store, job.id, 'downloading', event);
          }
        });
        const dir = (row.backupConfig || node?.backup)?.localDumpDir || '/var/lib/vz/dump';
        const filename = backupFilename(row, null);
        const extension = filename.match(/\.vma(?:\.(?:zst|lzo|gz|gzip))?$/i)?.[0];
        if (!extension) throw fail(409, 'BACKUP_ARCHIVE_INVALID', '备份文件格式无效');
        // PVE requires a vzdump-qemu prefix to recognize VMA archives. Use a
        // unique name rather than overwriting an existing vzdump of this VM.
        if (row.restoreArchiveInUse) throw fail(409, 'BACKUP_RESTORE_UNCONFIRMED', '上次节点恢复任务结果未确认，禁止重复覆盖');
        const existingPath = row.restoreDownloadComplete ? '' : row.restoreTempPath;
        const reusable = safeRestoreTempPaths({ ...row, restoreTempPath: existingPath, restoreTempOrphans: [] }).length > 0
          && existingPath === dir.replace(/\/$/, '') + '/' + existingPath.split('/').pop();
        const restoreTempOrphans = safeRestoreTempPaths(row).filter(path => !reusable || path !== existingPath);
        const stagingName = reusable ? existingPath.split('/').pop() : 'vzdump-qemu-' + row.vmid + '-idc-restore-' + row.id + '-' + randomUUID() + extension;
        stagingNode = node;
        downloadedPath = dir.replace(/\/$/, '') + '/' + stagingName;
        updateBackup(store, row.id, {
          restoreTempPath: downloadedPath, restoreTempOrphans,
          restoreDownloadComplete: false,
          progressBytes: reusable ? Number(row.progressBytes || 0) : 0,
        });
        updateBackupJobProgress(store, job.id, 'downloading', { bytes: reusable ? row.progressBytes : 0, total: row.sizeBytes });
        await store.persist?.();
        const downloaded = await transfer.download({ source: row.cloudObject || filename, target: downloadedPath, state: row.transferState || {} });
        downloadCompleted = true;
        updateBackup(store, row.id, { restoreTempPath: downloadedPath, restoreDownloadComplete: true, progressBytes: Number(downloaded?.size || row.sizeBytes || 0) });
        updateBackupJobProgress(store, job.id, 'downloaded', { bytes: Number(downloaded?.size || row.sizeBytes || 0), total: row.sizeBytes });
        await store.persist?.();
        const mismatch = (row.sha256 && row.sha256 !== downloaded?.sha256) || (row.sizeBytes > 0 && row.sizeBytes !== downloaded?.size);
        if (mismatch) {
          throw fail(409, 'BACKUP_CHECKSUM_MISMATCH', '下载备份的大小或校验和不匹配，未执行恢复');
        }
        archive = row.localStorage + ':backup/' + stagingName;
      }
      if (!archive) throw fail(409, 'BACKUP_ARCHIVE_MISSING', '备份缺少可恢复的存储卷');
      // PVE refuses to restore over a running VM.
      let resumeAfterRestore = false;
      if (typeof driver.status === 'function' && typeof driver.stop === 'function') {
        let status = await driver.status(instance.pve?.vmid);
        if (status?.status && status.status !== 'stopped') {
          resumeAfterRestore = status.status === 'running';
          await driver.stop(instance.pve.vmid);
          for (let attempt = 0; attempt < 60; attempt += 1) {
            status = await driver.status(instance.pve.vmid);
            if (status?.status === 'stopped') break;
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
          if (status?.status !== 'stopped') throw fail(504, 'PVE_VM_STOP_TIMEOUT', '等待实例关机超时，备份尚未恢复');
        }
        if (status?.status === 'stopped') store.write((db) => {
          const target = db.instances.find((item) => item.id === instance.id);
          if (target && ['active', 'running'].includes(target.status)) Object.assign(target, { status: 'stopped', updatedAt: now() });
        });
      }
      await prepareTrafficRestore(store, instance, driver);
      restoreMayUseArchive = true;
      updateBackupJobProgress(store, job.id, 'restoring', { bytes: Number(row.sizeBytes || 0), total: Number(row.sizeBytes || 0) });
      if (downloadedPath) {
        updateBackup(store, row.id, { restoreArchiveInUse: true });
        await store.persist?.();
      }
      await driver.restoreBackup({ archive, vmid: instance.pve?.vmid, storage: node?.pve?.storage, force: true });
      restoreMayUseArchive = false;
      if (downloadedPath) updateBackup(store, row.id, { restoreArchiveInUse: false });
      if (instance.pve.identity) await verifyVmBinding(store.read(), instance, driver);
      await restoreTrafficBandwidth(store, instance.id, driver);
      const io = await ensureManagedDiskIo(driver, instance);
      if (resumeAfterRestore) {
        await driver.start(instance.pve.vmid);
        if (io?.status === 'pending') await ensureManagedDiskIo(driver, instance, { requireApplied: true });
        const restoredStatus = await driver.status(instance.pve.vmid);
        if (restoredStatus?.status !== 'running') throw fail(502, 'PVE_RESTORE_START_FAILED', '备份已恢复，但实例未能恢复到原运行状态');
        store.write((db) => {
          const target = db.instances.find((item) => item.id === instance.id);
          if (target && !['deleted', 'expired', 'suspended'].includes(target.status)) Object.assign(target, { status: 'running', updatedAt: now() });
        });
      }
      updateBackup(store, row.id, { status: 'completed', errorMessage: '' });
      store.write((db) => {
        const owner = db.users.find((user) => user.id === row.userId);
        if (owner) log(db, owner, `恢复实例 #${instance.id} 备份 ${row.name}`, { instanceId: instance.id });
      });
      return { backupId, status: 'restored' };
    } catch (error) {
      if (error.code === 'PVE_TASK_FAILED') {
        restoreMayUseArchive = false;
        if (downloadedPath) updateBackup(store, row.id, { restoreArchiveInUse: false });
      }
      const archiveWarning = downloadedPath && restoreMayUseArchive ? '；节点任务结果未确认，已保留临时归档' : '';
      updateBackup(store, row.id, { status: 'failed', errorMessage: String(error.message || error).slice(0, 900) + archiveWarning });
      throw error;
    } finally {
      // Only remove an archive if no remote restore can still be reading it.
      if (downloadedPath && stagingNode && !restoreMayUseArchive && downloadCompleted) {
        const current = (store.read().instanceBackups || []).find((item) => item.id === row.id);
        const paths = safeRestoreTempPaths(current || row);
        const failedPaths = [];
        for (const path of paths) {
          try {
            await removeLocalFile(stagingNode, vault, path);
            await removeLocalFile(stagingNode, vault, path + '.part');
          }
          catch (error) {
            failedPaths.push(path);
            const current = (store.read().instanceBackups || []).find((item) => item.id === row.id);
            const message = `临时恢复归档清理失败：${String(error.message || error).slice(0, 200)}`;
            updateBackup(store, row.id, { errorMessage: [current?.errorMessage, message].filter(Boolean).join('；').slice(0, 1000) });
            logger.error?.('[backup restore cleanup]', { backupId: row.id, code: error.code || 'NODE_FILE_CLEANUP_FAILED' });
          }
        }
        updateBackup(store, row.id, { restoreTempPath: '', restoreTempOrphans: failedPaths, restoreDownloadComplete: false });
        await store.persist?.();
      }
    }
  }

  async function runDelete(job) {
    const backupId = Number(job.payload?.backupId || job.targetId);
    const row = (store.read().instanceBackups || []).find((item) => item.id === backupId);
    if (!row) return { backupId, deleted: true };
    const { instance, node } = backupNode(store, row);
    if (!instance) throw fail(409, 'BACKUP_BINDING_MISMATCH', '备份所属实例记录不存在，请联系管理员');
    if (row.nodeId && row.nodeId !== (node?.id || instance.pve?.nodeId || instance.node)) throw fail(409, 'BACKUP_BINDING_MISMATCH', '备份所属节点与当前节点不匹配');
    const { driver } = instanceDriver({ store, vault, directPve, driverFactory }, instance);
    updateBackup(store, row.id, { status: 'deleting', lastOperation: 'backup_delete', errorMessage: '' });
    updateBackupJobProgress(store, job.id, 'backup_deleting');
    try {
      await deleteArchiveCopies({ store, vault, driver, node, row, transferFactory, removeLocalFile });
      return { backupId, deleted: true };
    } catch (error) {
      updateBackup(store, row.id, { status: 'failed', errorMessage: String(error.message || error).slice(0, 1000) });
      throw error;
    }
  }

  async function processCreate(job) {
    const row = (store.read().instanceBackups || []).find((item) => item.id === Number(job.payload?.backupId || job.targetId));
    if (!row) return runCreate(job);
    return withInstanceLock(store, row.instanceId, () => runCreate(job), { ignoreJobId: job.id, includePending: false });
  }

  async function processRestore(job) {
    const row = (store.read().instanceBackups || []).find((item) => item.id === Number(job.payload?.backupId || job.targetId));
    if (!row) return runRestore(job);
    return withInstanceLock(store, row.instanceId, () => runRestore(job), { ignoreJobId: job.id, includePending: false });
  }

  async function processDelete(job) {
    const row = (store.read().instanceBackups || []).find((item) => item.id === Number(job.payload?.backupId || job.targetId));
    if (!row) return runDelete(job);
    return withInstanceLock(store, row.instanceId, () => runDelete(job), { ignoreJobId: job.id, includePending: false });
  }

  async function processSnapshotCreate(job) {
    const db = store.read();
    const instance = (db.instances || []).find((row) => row.id === Number(job.payload?.instanceId || job.targetId));
    if (!instance || instance.status === 'deleted') throw fail(404, 'INSTANCE_NOT_FOUND', '实例不存在或已删除');
    const actor = (db.users || []).find(user => user.id === Number(job.payload?.userId) && !user.disabled);
    if (!actor || (actor.id !== instance.userId && actor.role !== 'admin')
        || (job.payload.ownerId && (job.payload.ownerId !== instance.userId || String(job.payload.vmid) !== String(instance.pve?.vmid) || job.payload.vmIdentity !== (instance.pve?.identity || '')))) {
      throw fail(409, 'SNAPSHOT_BINDING_CHANGED', '快照任务的实例归属或虚拟机身份已变化');
    }
    return withInstanceLock(store, instance.id, () => createSnapshotUnlocked({ store, vault, directPve, driverFactory, user: actor }, instance, {
      name: job.payload?.name,
      description: job.payload?.description || '',
      vmstate: job.payload?.vmstate === true,
    }), { ignoreJobId: job.id, includePending: false });
  }

  async function processSnapshotRollback(job) {
    const db = store.read();
    const instance = (db.instances || []).find((row) => row.id === Number(job.payload?.instanceId || job.targetId));
    if (!instance || instance.status === 'deleted') throw fail(404, 'INSTANCE_NOT_FOUND', '实例不存在或已删除');
    const actor = (db.users || []).find(user => user.id === Number(job.payload?.userId) && !user.disabled);
    if (!actor || (actor.id !== instance.userId && actor.role !== 'admin')
        || (job.payload.ownerId && (job.payload.ownerId !== instance.userId || String(job.payload.vmid) !== String(instance.pve?.vmid) || job.payload.vmIdentity !== (instance.pve?.identity || '')))) {
      throw fail(409, 'SNAPSHOT_BINDING_CHANGED', '快照任务的实例归属或虚拟机身份已变化');
    }
    return withInstanceLock(store, instance.id, () => rollbackSnapshotUnlocked({ store, vault, directPve, driverFactory, user: actor }, instance, job.payload?.snapName), { ignoreJobId: job.id, includePending: false });
  }

  async function processSnapshotDelete(job) {
    const db = store.read();
    const instance = (db.instances || []).find((row) => row.id === Number(job.payload?.instanceId || job.targetId));
    if (!instance || instance.status === 'deleted') return { deleted: true };
    const actor = (db.users || []).find(user => user.id === Number(job.payload?.userId) && !user.disabled);
    if (!actor || (actor.id !== instance.userId && actor.role !== 'admin')
        || (job.payload.ownerId && (job.payload.ownerId !== instance.userId || String(job.payload.vmid) !== String(instance.pve?.vmid) || job.payload.vmIdentity !== (instance.pve?.identity || '')))) {
      throw fail(409, 'SNAPSHOT_BINDING_CHANGED', '快照任务的实例归属或虚拟机身份已变化');
    }
    return withInstanceLock(store, instance.id, () => deleteSnapshotUnlocked({ store, vault, directPve, driverFactory, user: actor }, instance, job.payload?.snapName), { ignoreJobId: job.id, includePending: false });
  }

  return {
    backup_create: processCreate,
    backup_upload: processCreate,
    backup_restore: processRestore,
    backup_delete: processDelete,
    snapshot_create: processSnapshotCreate,
    snapshot_rollback: processSnapshotRollback,
    snapshot_delete: processSnapshotDelete,
  };
}

export function enqueueSnapshotOperation(store, { type, instance, user, payload = {} }) {
  if (!['snapshot_create', 'snapshot_rollback', 'snapshot_delete'].includes(type)) throw fail(400, 'JOB_TYPE_INVALID', '无效的快照任务类型');
  requireLiveInstance(instance);
  if (!instance.pve?.vmid) throw fail(409, 'PVE_VM_REQUIRED', '实例没有可用的虚拟机');
  if (type === 'snapshot_create') {
    const snapName = snapshotName(payload.name);
    const db = store.read();
    const node = resolveInstanceNode(db, instance);
    const limit = resolveSnapshotLimit(node, instance, db);
    if (limit === null) throw fail(409, 'SNAPSHOT_LIMIT_NOT_CONFIGURED', '未配置快照上限，请先在实例、商品或节点中设置');
    const pendingCreates = (db.asyncJobs || []).filter((j) => j.type === 'snapshot_create' && ACTIVE_JOB.has(j.status) && jobMatchesInstance(db, j, instance.id));
    const existingLocal = (db.instanceSnapshots || []).filter((r) => r.instanceId === instance.id && r.status !== 'deleted');
    if (limit > 0 && existingLocal.length + pendingCreates.length >= limit) {
      throw fail(409, 'SNAPSHOT_LIMIT_REACHED', `每个实例最多保留 ${limit} 个快照`);
    }
    payload = { ...payload, name: snapName };
  } else {
    payload = { ...payload, snapName: snapshotName(payload.snapName) };
  }
  return enqueueJob(store, {
    type,
    targetType: 'instance',
    targetId: String(instance.id),
    payload: { instanceId: instance.id, userId: user.id, ownerId: instance.userId, vmid: instance.pve?.vmid, vmIdentity: instance.pve?.identity || '', ...payload },
  });
}

export function listInstanceTasks(store, instanceId, { db = store.read(), includeAllActive = false, paginate } = {}) {
  const id = Number(instanceId);
  const jobs = (db.asyncJobs || [])
    .filter((job) => INSTANCE_QUEUE_JOB_TYPES.has(job.type) && jobMatchesInstance(db, job, id))
    .sort((a, b) => b.id - a.id);
  const publicTask = job => {
    const backupId = Number(job.payload?.backupId || (job.targetType === 'backup' ? job.targetId : 0));
    const backup = backupId ? (db.instanceBackups || []).find((b) => b.id === backupId) : null;
    let progress = job.progress || null;
    if (backup?.status === 'pausing' && job.status === 'running') {
      progress = { phase: 'backup_pausing', bytes: backup.progressBytes || 0, total: backup.sizeBytes || 0 };
    } else if (!progress?.phase && backup && job.status === 'running') {
      // Jobs started by earlier versions may have backup state without a recorded phase.
      if (backup.status === 'uploading') progress = { phase: 'uploading', bytes: backup.progressBytes || 0, total: backup.sizeBytes || 0 };
      else if (job.type === 'backup_delete') progress = { phase: 'backup_deleting' };
      else if (job.type === 'backup_create' && !backup.localVolid) progress = { phase: 'backup_generating' };
      else progress = { phase: 'backup_preparing' };
    }
    return {
      id: job.id,
      type: job.type,
      status: job.status,
      ...(backupId && { backupId }),
      targetName: job.payload?.name || job.payload?.snapName || job.payload?.backupName || backup?.name || (backupId ? `备份 #${backupId}` : `实例 #${id}`),
      progress,
      error: job.error || '',
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
  };
  if (paginate) {
    const { rows, pagination } = paginate(jobs);
    // Polling and backup progress must also cover active jobs outside the visible page.
    const activeTasks = jobs.filter(job => ACTIVE_JOB.has(job.status)).map(publicTask);
    return { tasks: rows.map(publicTask), pagination, activeTasks };
  }
  return jobs.filter((job, index) => index < 30 || (includeAllActive && ACTIVE_JOB.has(job.status))).map(publicTask);
}

export function cancelInstanceTask(store, instanceId, jobId, user) {
  const db = store.read();
  const id = Number(instanceId);
  const job = (db.asyncJobs || []).find((row) => row.id === Number(jobId) && INSTANCE_QUEUE_JOB_TYPES.has(row.type) && jobMatchesInstance(db, row, id));
  if (!job) throw fail(404, 'TASK_NOT_FOUND', '任务不存在');
  return cancelJob(store, job.id, { reason: '已由用户取消', onCancel: (next, cancelled) => recordInstanceTaskCancellation(next, cancelled, user, id) });
}

export function recordInstanceTaskCancellation(db, job, user, instanceId) {
  if (!INSTANCE_QUEUE_JOB_TYPES.has(job.type)) return;
  const backupId = Number(job.payload?.backupId || (job.targetType === 'backup' ? job.targetId : 0));
  const backup = backupId ? (db.instanceBackups || []).find(row => row.id === backupId) : null;
  const id = instanceId ?? (backup?.instanceId || Number(job.payload?.instanceId || (job.targetType === 'instance' ? job.targetId : 0)));
  if (backup && !['completed', 'deleted', 'failed'].includes(backup.status)) {
    const neverStarted = job.type === 'backup_create' && backup.status === 'queued' && !job.attempts
      && !backup.localVolid && !backup.localPath && !backup.cloudLocation && !backup.cloudObject;
    Object.assign(backup, {
      status: neverStarted ? 'deleted' : 'failed', lastOperation: job.type,
      errorMessage: neverStarted ? '已取消创建' : '任务已取消，现有备份文件与传输进度已保留',
      updatedAt: now(),
    });
  }
  if (user && id) log(db, user, `取消实例 #${id} 任务 #${job.id} (${job.type})`, { instanceId: id });
}

export async function cleanupInstanceBackups({ store, vault = null, directPve = null, driverFactory = createNodeDriver, transferFactory = createNodeTransfer, removeLocalFile = removeNodeFile }, instanceId, { reason = 'destroy', lockHeld = false, forceDelete = false } = {}) {
  const cleanup = async () => {
    const db = store.read();
    const instance = db.instances.find((row) => row.id === instanceId);
    if (!instance) return { retained: 0, deleted: 0, errors: [{ message: '实例不存在' }] };
    const node = resolveInstanceNode(db, instance);
    const shouldDelete = forceDelete || (node?.backup?.deleteCloudBackupsOnDestroy ?? (process.env.DELETE_BACKUPS_ON_DESTROY !== '0'));
    const rows = (db.instanceBackups || []).filter((row) => row.instanceId === instanceId && row.status !== 'deleted');
    if (!shouldDelete) {
      const errors = [];
      for (const row of rows) {
        try {
          if (row.restoreArchiveInUse) throw fail(409, 'BACKUP_RESTORE_UNCONFIRMED', '节点恢复任务结果未确认，保留恢复暂存归档');
          if (row.nodeId && row.nodeId !== (node?.id || instance.pve?.nodeId || instance.node)) throw fail(409, 'BACKUP_BINDING_MISMATCH', '备份所属节点与当前节点不匹配');
          await removeRestoreTempFiles(row, node, vault, removeLocalFile);
          store.write((next) => {
            const target = (next.instanceBackups || []).find((item) => item.id === row.id);
            if (target) Object.assign(target, { retainedAt: now(), retentionReason: reason, restoreTempPath: '', restoreTempOrphans: [], restoreDownloadComplete: false, updatedAt: now() });
          });
        } catch (error) {
          const message = String(error.message || error).slice(0, 1000);
          errors.push({ backupId: row.id, message });
          store.write((next) => {
            const target = (next.instanceBackups || []).find((item) => item.id === row.id);
            if (target) Object.assign(target, { retainedAt: now(), retentionReason: reason, errorMessage: `保留备份暂存清理失败：${message}`, updatedAt: now() });
          });
        }
      }
      return { retained: rows.length, deleted: 0, errors };
    }
    let deleted = 0;
    const errors = [];
    for (const row of rows) {
      try {
        const { driver } = instanceDriver({ store, vault, directPve, driverFactory }, instance);
        if (row.nodeId && row.nodeId !== (node?.id || instance.pve?.nodeId || instance.node)) throw fail(409, 'BACKUP_BINDING_MISMATCH', '备份所属节点与当前节点不匹配');
        await deleteArchiveCopies({ store, vault, driver, node, row, transferFactory, removeLocalFile });
        deleted += 1;
      } catch (error) {
        const message = String(error.message || error).slice(0, 1000);
        errors.push({ backupId: row.id, message });
        store.write((next) => {
          const target = (next.instanceBackups || []).find((item) => item.id === row.id);
          if (target) Object.assign(target, { status: 'failed', errorMessage: `${forceDelete ? '转移清理失败' : '销毁清理失败'}：${message}`, updatedAt: now() });
        });
      }
    }
    return { retained: 0, deleted, errors };
  };
  return lockHeld ? cleanup() : withInstanceLock(store, instanceId, cleanup);
}


