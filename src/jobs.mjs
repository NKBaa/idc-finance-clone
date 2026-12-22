import { addRow, now } from './store.mjs';

const WORKER_NOTIFY = new WeakMap();
const anyJob = () => true;

// Jobs for one instance share a lane. Different instances can run independently.
export function jobConflictKey(job) {
  const instanceId = job?.payload?.instanceId ?? (job?.targetType === 'instance' ? job.targetId : null);
  if (instanceId !== null && instanceId !== undefined && instanceId !== '') return `instance:${instanceId}`;
  if (job?.targetType && job?.targetId !== null && job?.targetId !== undefined && job.targetId !== '') {
    return `target:${job.targetType}:${job.targetId}`;
  }
  return `type:${job?.type || 'unknown'}`;
}

function registerJobNotifier(store, tickFn) {
  if (!store || typeof tickFn !== 'function') return;
  let set = WORKER_NOTIFY.get(store);
  if (!set) {
    set = new Set();
    WORKER_NOTIFY.set(store, set);
  }
  set.add(tickFn);
  return () => set.delete(tickFn);
}

export function wakeJobWorkers(store) {
  const set = WORKER_NOTIFY.get(store);
  if (!set) return;
  for (const fn of set) {
    try { void fn(); } catch { /* ignore */ }
  }
}

export function enqueueJob(store, { type, targetType = '', targetId = '', payload = {}, nextRunAt = now(), autoWake = true }) {
  const job = store.write(db => addPendingJob(db, { type, targetType, targetId, payload, nextRunAt }));
  if (autoWake && Date.parse(nextRunAt || 0) <= Date.now()) {
    queueMicrotask(() => wakeJobWorkers(store));
  }
  return job;
}

export function queueWebsites(db, gatewayId) {
  if (db.asyncJobs.some(job => job.type === 'website_sync' && job.targetId === String(gatewayId) && job.status === 'pending')) return;
  addPendingJob(db, { type: 'website_sync', targetType: 'web_gateway', targetId: String(gatewayId) });
}

export function addPendingJob(db, { type, targetType = '', targetId = '', payload = {}, nextRunAt = now() }) {
  if (!type) throw new Error('任务类型不能为空');
  return addRow(db, 'asyncJobs', {
    type, targetType, targetId, payload, status: 'pending', attempts: 0,
    maxAttempts: 3, nextRunAt, lockedBy: '', lockedAt: '', error: '', createdAt: now(), updatedAt: now(),
  });
}

export function cancelJob(store, jobId, { reason = '用户取消', onCancel } = {}) {
  return store.write((db) => {
    const job = (db.asyncJobs || []).find((row) => row.id === Number(jobId));
    if (!job) return null;
    if (job.status !== 'pending') {
      const err = new Error(job.status === 'running' ? '任务正在执行中，无法取消' : '仅未执行的排队任务可以取消');
      err.status = 409;
      err.code = 'JOB_NOT_CANCELLABLE';
      throw err;
    }
    job.status = 'cancelled';
    job.error = String(reason || '已取消').slice(0, 200);
    job.lockedBy = '';
    job.lockedAt = '';
    job.updatedAt = now();
    onCancel?.(db, job);
    return { ...job };
  });
}

export function recoverJobs(store, matches = anyJob) {
  if (!store.read().asyncJobs?.some(job => job.status === 'running' && matches(job))) return 0;
  return store.write((db) => {
    let recovered = 0;
    for (const job of db.asyncJobs || []) {
      if (job.status !== 'running' || !matches(job)) continue;
      job.status = 'pending';
      job.lockedBy = '';
      job.lockedAt = '';
      job.nextRunAt = now();
      job.error = 'worker interrupted before completion';
      job.updatedAt = now();
      recovered += 1;
    }
    return recovered;
  });
}

export async function runJobs(store, handlers = {}, { workerId = 'worker', limit = 10, concurrency = 1, shouldStop = () => false, matches = anyJob } = {}) {
  const results = [];
  const findDue = (blockedKeys = new Set()) => {
    const time = Date.now();
    return store.read().asyncJobs?.findIndex(job => {
      const key = jobConflictKey(job);
      return job.status === 'pending' && Date.parse(job.nextRunAt || 0) <= time && matches(job)
        && (key === null || !blockedKeys.has(key));
    }) ?? -1;
  };
  const process = async job => {
    try {
      const handler = handlers[job.type];
      if (!handler) throw new Error(`未注册任务处理器：${job.type}`);
      const result = await handler(job);
      store.write((db) => {
        const current = db.asyncJobs.find((row) => row.id === job.id);
        if (!current) return;
        if (result?.deferred === true) {
          current.status = 'pending';
          current.attempts = 0;
          current.result = result;
          current.error = String(result.message || '等待远端任务完成').slice(0, 1000);
          current.nextRunAt = new Date(Date.now() + Math.max(5000, Math.min(300000, Number(result.retryAfterMs) || 30000))).toISOString();
          current.lockedBy = '';
          current.lockedAt = '';
          current.updatedAt = now();
          return;
        }
        current.status = 'completed';
        current.result = result ?? null;
        current.error = '';
        current.lockedBy = '';
        current.lockedAt = '';
        current.updatedAt = now();
      });
      const completed = store.read().asyncJobs.find(row => row.id === job.id);
      return { id: job.id, status: completed?.status || 'completed', ...(completed?.status === 'pending' ? { nextRunAt: completed.nextRunAt } : {}) };
    } catch (error) {
      store.write((db) => {
        const current = db.asyncJobs.find((row) => row.id === job.id);
        if (!current) return;
        const attempts = Number(current.attempts || 0);
        current.status = error.code === 'TEMPLATE_CANCELLED' || current.cancelRequested ? 'cancelled'
          : error.retryable === false || attempts >= Number(current.maxAttempts || 3) ? 'failed' : 'pending';
        current.error = String(error.message || error).slice(0, 1000);
        current.nextRunAt = new Date(Date.now() + Math.min(60000, attempts * 10000)).toISOString();
        current.lockedBy = '';
        current.lockedAt = '';
        current.updatedAt = now();
      });
      return { id: job.id, status: 'failed', error: error.message };
    }
  };
  while (results.length < limit && !shouldStop()) {
    if (findDue() < 0) break;
    await store.persist?.();
    if (shouldStop()) break;
    const claimed = [], blockedKeys = new Set();
    const batchLimit = Math.max(1, Math.min(Number(concurrency) || 1, limit - results.length));
    while (claimed.length < batchLimit) {
      const index = findDue(blockedKeys);
      if (index < 0) break;
      const job = store.write((db) => {
        const current = db.asyncJobs[index];
        current.status = 'running';
        current.attempts = Number(current.attempts || 0) + 1;
        current.error = '';
        current.lockedBy = workerId;
        current.lockedAt = now();
        current.updatedAt = now();
        return { ...current };
      });
      claimed.push(job);
      const key = jobConflictKey(job);
      if (key !== null) blockedKeys.add(key);
    }
    if (!claimed.length) break;
    await store.persist?.();
    results.push(...await Promise.all(claimed.map(process)));
    await store.persist?.();
  }
  return results;
}

export function startJobWorker(store, handlers, { intervalMs = 5000, workerId = `worker-${process.pid}`, concurrency = 4, matches = anyJob } = {}) {
  try { recoverJobs(store, matches); } catch (error) { console.error('[jobs recover]', error.message); }
  let running = false;
  let stopped = false;
  let rerunRequested = false;
  let activeTick = Promise.resolve();
  const tick = async () => {
    if (stopped) return;
    if (running) { rerunRequested = true; return activeTick; }
    running = true;
    activeTick = (async () => {
      do {
        rerunRequested = false;
        await runJobs(store, handlers, { workerId, concurrency, shouldStop: () => stopped, matches });
      } while (rerunRequested && !stopped);
    })()
      .catch((error) => console.error('[jobs]', error.message))
      .finally(() => { running = false; });
    return activeTick;
  };
  const unregister = registerJobNotifier(store, tick);
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  void tick();
  return {
    stop: async () => {
      stopped = true;
      unregister?.();
      clearInterval(timer);
      await activeTick;
    },
    tick,
  };
}
