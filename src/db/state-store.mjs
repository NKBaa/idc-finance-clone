import { recordMappings, trackChanges } from '../operations-state.mjs';
import { fileURLToPath } from 'node:url';
import { createEmptyState, normalizeBranding, now } from '../store.mjs';
import { openDatabase } from './index.mjs';
import { migrate } from './migrate.mjs';
import { syncRelationalState } from './relational-mirror.mjs';

export function normalizeState(value) {
  const base = createEmptyState();
  const state = value && typeof value === 'object' ? { ...base, ...value } : base;
  for (const key of Object.keys(base)) if (Array.isArray(base[key])) state[key] = Array.isArray(state[key]) ? state[key] : [];
  for (const user of state.users) {
    if (user.role === 'super_admin') user.role = 'admin';
  }
  for (const ticket of state.tickets) {
    for (const message of ticket.messages || []) {
      if (message.author === 'super_admin') message.author = 'admin';
    }
  }
  // Keep the historical gateway records and address holds until foreign routes are retired.
  for (const site of state.websites || []) {
    const instance = state.instances.find(row => row.id === site.instanceId);
    const gateway = state.infraVms.find(row => row.id === site.gatewayId && row.gatewayIdentity);
    if (!instance || !gateway || instance.pve?.nodeId !== gateway.nodeId) continue;
    for (const address of state.ipAddresses) {
      if (address.nodeId === gateway.nodeId && address.instanceId === instance.id && address.ip === (instance.ip || instance.ipv4)) address.websiteGatewayId ||= gateway.id;
    }
  }
  for (const key of ['websites', 'websiteAccounts', 'websiteCertificates', 'websiteReview']) delete state[key];
  for (const row of [...state.products, ...state.instances, ...state.orders]) {
    delete row.maxWebsites;
    if (row.product) delete row.product.maxWebsites;
  }
  for (const node of state.computeNodes) delete node.maxWebsitesPerInstance;
  for (const job of state.asyncJobs) {
    if (job.type?.startsWith('website_') || job.type === 'node_gateway_upgrade'
        || (job.type === 'node_component_install' && job.payload?.componentId?.startsWith('idc-web-gateway'))) {
      if (['pending', 'running', 'failed'].includes(job.status)) Object.assign(job, { status: 'cancelled', error: '旧托管功能已退役', lockedAt: '', lockedBy: '' });
      if (job.type?.startsWith('website_')) { job.payload = {}; delete job.result; }
    }
  }
  state.settings = state.settings && typeof state.settings === 'object' ? state.settings : {};
  state.branding = normalizeBranding(state.branding);
  if (!Array.isArray(value?.helpDocs)) state.helpDocs = base.helpDocs;
  return state;
}

const stateTableSql = (driver) => driver === 'mysql'
  ? 'CREATE TABLE IF NOT EXISTS state_documents (id BIGINT PRIMARY KEY, payload LONGTEXT NOT NULL, updated_at VARCHAR(40) NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
  : 'CREATE TABLE IF NOT EXISTS state_documents (id INTEGER PRIMARY KEY, payload TEXT NOT NULL, updated_at TEXT NOT NULL)';

export async function openApplicationStore({ initializeFreshState } = {}) {
  const db = await openDatabase();
  try {
    const directory = fileURLToPath(new URL(`./migrations/${db.driver}/`, import.meta.url));
    await migrate(db, { directory });
    return await createDatabaseStateStore({ db, mirror: true, initializeFreshState });
  } catch (error) {
    await db.close().catch(() => {});
    throw error;
  }
}

export async function createDatabaseStateStore({ db, mirror = false, initializeFreshState } = {}) {
  if (!db) throw new Error('数据库状态存储需要数据库连接');
  await db.exec(stateTableSql(db.driver));
  const row = await db.get('SELECT payload FROM state_documents WHERE id = 1');
  let state = normalizeState(row ? JSON.parse(row.payload) : null);
  if (!row) initializeFreshState?.(state);
  recordMappings(state, now(), true);
  let queue = Promise.resolve();
  let mirrorWork = null;
  let mirrorTimer = null;
  let mirrorSnapshot = null;
  let mirrorVersion = 0;
  let mirroredVersion = 0;
  const armMirror = () => {
    if (!mirrorSnapshot || mirrorWork || mirrorTimer) return;
    mirrorTimer = setTimeout(writeMirror, 50);
    mirrorTimer.unref?.();
  };
  const writeMirror = () => {
    if (mirrorTimer) clearTimeout(mirrorTimer);
    mirrorTimer = null;
    if (mirrorWork || !mirrorSnapshot) return mirrorWork;
    const payload = mirrorSnapshot;
    const version = mirrorVersion;
    mirrorSnapshot = null;
    // Keep at most one running mirror and the newest committed snapshot.
    mirrorWork = Promise.resolve()
      .then(() => syncRelationalState(db, JSON.parse(payload)))
      .catch((error) => console.error('[relational mirror]', error.message))
      .finally(() => {
        mirroredVersion = version;
        mirrorWork = null;
        armMirror();
      });
    return mirrorWork;
  };
  const scheduleMirror = (payload) => {
    if (!mirror) return;
    mirrorSnapshot = payload;
    mirrorVersion += 1;
    armMirror();
  };
  const persistSql = db.driver === 'mysql'
    ? 'INSERT INTO state_documents (id, payload, updated_at) VALUES (1, ?, ?) ON DUPLICATE KEY UPDATE payload = VALUES(payload), updated_at = VALUES(updated_at)'
    : 'INSERT INTO state_documents (id, payload, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at';
  const enqueue = (payload) => {
    const revision = { payload, failed: false };
    revision.done = queue.then(async () => {
      await db.run(persistSql, [payload, now()]);
      scheduleMirror(payload);
    });
    queue = revision.done.catch((error) => {
      revision.failed = true;
      console.error('[state persistence]', error.code || error.message);
    });
    return revision;
  };
  let latest = enqueue(JSON.stringify(state));
  await latest.done;

  // A full snapshot also covers changes from earlier failed writes. Retry the
  // latest one only, so a gateway retry can never restore an older wallet state.
  const persist = () => {
    if (latest.failed) latest = enqueue(latest.payload);
    return latest.done;
  };
  const flush = async () => {
    await persist();
    const target = mirrorVersion;
    while (mirroredVersion < target) await writeMirror();
  };
  return {
    driver: db.driver,
    database: db,
    read: () => state,
    write(fn) {
      const next = structuredClone(state);
      const result = fn(next);
      trackChanges(state, next);
      const payload = JSON.stringify(next);
      state = next;
      if (payload !== latest.payload) latest = enqueue(payload);
      return result;
    },
    persist,
    flush,
    backupTo: async (file) => {
      if (!db.backupTo) throw new Error('当前数据库不支持本地备份接口');
      await flush();
      return db.backupTo(file);
    },
    close: async () => {
      try { await flush(); }
      finally { await db.close(); }
    },
  };
}
