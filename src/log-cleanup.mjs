import { createHash } from 'node:crypto';
import { rememberCleanedEmail } from './email-outbox.mjs';
import { NODE_DOWNLOAD_TYPES } from './node-images.mjs';
import { INSTANCE_QUEUE_JOB_TYPES } from './snapshot-backup.mjs';
import { log } from './store.mjs';
import { templateJobInUse } from './template-delivery.mjs';

export const LOG_RETENTION_DAY = 86400000;
export const LOG_CLEANUP_CATEGORIES = Object.freeze({
  'node-downloads': { label: '节点下载与导入', table: 'asyncJobs', types: NODE_DOWNLOAD_TYPES, nodeScoped: true },
  'node-maintenance': { label: '节点维护任务', table: 'asyncJobs', types: new Set(['node_maintenance']), nodeScoped: true },
  'instance-tasks': { label: '备份与快照任务', table: 'asyncJobs', types: INSTANCE_QUEUE_JOB_TYPES },
  'delivery-tasks': { label: '订单交付任务', table: 'asyncJobs', types: new Set(['provision_instance', 'provision_upstream_order']) },
  'system-tasks': { label: '系统后台任务', table: 'asyncJobs', types: new Set(['lifecycle_tick', 'traffic_collect', 'epay_reconcile']) },
  'other-tasks': { label: '其他异步任务', table: 'asyncJobs', types: null },
  lifecycle: { label: '生命周期日志', table: 'logs' },
  email: { label: '邮件投递日志', table: 'emailOutbox' },
});
const KNOWN_JOB_TYPES = new Set(Object.values(LOG_CLEANUP_CATEGORIES).flatMap(({ types }) => types ? [...types] : []));

function cleanupRows(db, category, { nodeId, before, includeFailed }) {
  const { table, types, nodeScoped } = LOG_CLEANUP_CATEGORIES[category];
  if (nodeId && !nodeScoped) return [];
  const pendingOrders = category === 'delivery-tasks'
    ? new Set(db.orders.filter(row => ['pending', 'provisioning'].includes(row.status)).map(row => String(row.id)))
    : null;
  const unfinishedBackups = category === 'instance-tasks' && includeFailed
    ? new Set(db.instanceBackups.filter(row => !['completed', 'deleted'].includes(row.status)).map(row => Number(row.id)))
    : null;
  return db[table].filter(row => {
    const timestamp = Date.parse(row.updatedAt || row.createdAt);
    if (!Number.isFinite(timestamp) || timestamp > before) return false;
    if (table === 'logs') return row.source === 'lifecycle' && !row.customerCopy && !row.transactionId;
    if (table === 'emailOutbox') {
      // The SMTP test cooldown also consults the outbox.
      if (row.type === 'smtp_test' && Date.parse(row.createdAt) > before - 60000) return false;
      return ['sent', 'skipped'].includes(row.status) || (includeFailed && row.status === 'failed');
    }
    if (types ? !types.has(row.type) : KNOWN_JOB_TYPES.has(row.type)) return false;
    if (nodeScoped && (row.targetType !== 'node' || (nodeId && row.targetId !== nodeId))) return false;
    if (row.reservedIpIds?.length) return false;
    if (row.type === 'node_component_install' && db.ipAddresses?.some(entry => entry.gatewayReservation === row.id
        && (!entry.gatewayTarget || !db.infraVms?.some(vm => vm.gatewayIdentity === entry.gatewayTarget.identity)))) return false;
    if (row.type === 'instance_transfer_reprovision' && db.transfers.some(transfer => transfer.jobId === row.id && transfer.status === 'review')) return false;
    if (category === 'node-downloads' && row.type === 'node_template_import') {
      if (templateJobInUse(db, row.id)) return false;
      if (row.payload?.archiveKind === 'multipart' && ['failed', 'cancelled'].includes(row.status)
        && !row.templateFilesCleanedAt) return false;
    }
    if (pendingOrders?.has(String(row.payload?.orderId || row.targetId))) return false;
    if (row.status === 'failed' && unfinishedBackups?.has(Number(row.payload?.backupId || (row.targetType === 'backup' ? row.targetId : 0)))) return false;
    return ['completed', 'cancelled'].includes(row.status) || (includeFailed && row.status === 'failed');
  });
}

function fingerprint(category, filter, rows) {
  const { nodeId, keepDays, includeFailed, before } = filter;
  return createHash('sha256')
    .update(JSON.stringify([category, nodeId, keepDays, includeFailed, before, rows.map(row => [row.id, row.status, row.updatedAt || row.createdAt])]))
    .digest('hex');
}

export function previewLogCleanup(db, filter, id) {
  const { label, nodeScoped } = LOG_CLEANUP_CATEGORIES[id];
  const rows = cleanupRows(db, id, filter);
  const scopeBlocked = Boolean(filter.nodeId && !nodeScoped);
  return { id, label, nodeScoped: Boolean(nodeScoped), scopeBlocked, count: rows.length, revision: fingerprint(id, filter, rows) };
}

export function clearLogHistory(db, actor, category, filter, revision) {
  const { label, table, nodeScoped } = LOG_CLEANUP_CATEGORIES[category];
  const rows = cleanupRows(db, category, filter);
  if (revision !== fingerprint(category, filter, rows)) {
    throw Object.assign(new Error('可清理范围已变化，请刷新预览后重试'), { status: 409, code: 'LOG_CLEANUP_CHANGED' });
  }
  if (!rows.length) return 0;
  if (table === 'emailOutbox') for (const row of rows) rememberCleanedEmail(db, row);
  const ids = new Set(rows.map(row => row.id));
  db[table] = db[table].filter(row => !ids.has(row.id));
  const scope = nodeScoped ? '，' + (filter.nodeId ? '节点 ' + filter.nodeId : '全部节点') : '';
  log(db, actor, `清理${label}${scope}（${rows.length} 条）`, {
    source: 'log-cleanup',
    meta: { category, nodeId: nodeScoped ? filter.nodeId : '', before: new Date(filter.before).toISOString(), includeFailed: filter.includeFailed, deleted: rows.length },
  });
  return rows.length;
}
