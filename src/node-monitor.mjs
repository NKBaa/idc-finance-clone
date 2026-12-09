import { enqueueEmail } from './email-outbox.mjs';
import { createNodeDriver } from './node-management.mjs';

const SECOND = 1000;

function boundedInt(raw, fallback, min, max) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= min ? Math.min(max, Math.trunc(value)) : fallback;
}

export function nodeMonitorEnabled(env = process.env) {
  return env.NODE_MONITOR_ENABLED !== '0';
}

// 多久探测一次每个节点；到期与否按每个节点上次探测时间单独判断，因此修改后立即生效。
export function nodeMonitorIntervalSeconds(env = process.env) {
  return boundedInt(env.NODE_MONITOR_INTERVAL_SECONDS, 60, 10, 86400);
}

// 连续失败多少次才判定离线，避免单次网络抖动就发告警。
export function nodeMonitorFailures(env = process.env) {
  return boundedInt(env.NODE_MONITOR_FAILURES, 3, 1, 100);
}

// 同一节点两次告警之间的最短间隔。
export function nodeMonitorAlertCooldownSeconds(env = process.env) {
  return boundedInt(env.NODE_MONITOR_ALERT_COOLDOWN_SECONDS, 600, 0, 86400);
}

export function nodeMonitorAlertEnabled(env = process.env) {
  return env.NODE_MONITOR_ALERT_ENABLED !== '0';
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('探测超时')), ms); }),
  ]);
}

const stamp = value => new Date(value).toISOString();

// 探测到达时间的节点并写回结果；节点在离线与恢复之间切换时给管理员和运营收件人发邮件。
export async function runNodeMonitor(store, { email, vault, currentTime = Date.now(), env = process.env, probe, timeoutMs = 15000 } = {}) {
  if (!nodeMonitorEnabled(env)) return { skipped: true };
  const intervalMs = nodeMonitorIntervalSeconds(env) * SECOND;
  const threshold = nodeMonitorFailures(env);
  const cooldownMs = nodeMonitorAlertCooldownSeconds(env) * SECOND;
  const alerting = nodeMonitorAlertEnabled(env) && email;

  // 先在内存中并行探测，再把结果一次性写回，探测期间不占用写锁。
  const due = (store.read().computeNodes || []).filter((node) =>
    node.enabled && currentTime - (node.monitorCheckedAt ? Date.parse(node.monitorCheckedAt) : 0) >= intervalMs);
  const results = await Promise.all(due.map(async (node) => {
    const started = Date.now();
    try {
      const status = await withTimeout(probe ? probe(node) : createNodeDriver(node, vault).testConnection(), timeoutMs);
      if (!status?.ok) throw new Error(status?.message || '节点返回异常');
      return { id: node.id, ok: true, latencyMs: Date.now() - started };
    } catch (error) {
      return { id: node.id, ok: false, latencyMs: Date.now() - started, message: String(error?.message || error).slice(0, 300) };
    }
  }));
  if (!results.length) return { checked: 0, offline: 0, recovered: 0, alerted: 0 };
  return store.write((db) => {
    const summary = { checked: 0, offline: 0, recovered: 0, alerted: 0 };
    for (const result of results) {
      const node = (db.computeNodes || []).find((row) => row.id === result.id);
      if (!node) continue;
      summary.checked += 1;
      const checkedAt = stamp(currentTime);
      node.monitorCheckedAt = checkedAt;
      node.monitorLatencyMs = result.latencyMs;
      node.monitorFailures = result.ok ? 0 : (node.monitorFailures || 0) + 1;
      node.monitorError = result.ok ? '' : result.message;
      const wasOffline = node.monitorStatus === 'offline';
      const alert = (type) => {
        const lastAlertAt = Date.parse(node.monitorAlertedAt || '');
        if (!alerting || (Number.isFinite(lastAlertAt) && currentTime < lastAlertAt + cooldownMs)) return;
        node.monitorAlertedAt = checkedAt;
        summary.alerted += 1;
        // 事件号形如「节点编号@切换时间」，发信时用它反查节点。
        enqueueEmail(db, email, { type, eventId: `${node.id}@${currentTime}`, operatorCopy: true });
      };
      if (!result.ok) {
        if (!wasOffline && node.monitorFailures >= threshold) {
          node.monitorStatus = 'offline';
          node.monitorSince = checkedAt;
          summary.offline += 1;
          alert('node_offline');
        }
      } else if (node.monitorStatus !== 'online') {
        node.monitorStatus = 'online';
        node.monitorSince = checkedAt;
        if (wasOffline) {
          summary.recovered += 1;
          alert('node_recovery');
        }
      }
    }
    return summary;
  });
}
