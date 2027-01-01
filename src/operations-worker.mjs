import { addRow, now } from './store.mjs';
import { enqueueEmail } from './email-outbox.mjs';
import { resolveInstanceNode, createNodeDriver } from './node-management.mjs';
import { createAndEnqueueBackup, enqueueBackup } from './snapshot-backup.mjs';
import { beijingDay } from './daily-reconcile.mjs';
import { createHmac } from 'node:crypto';

function alert(db, email, content, at = Date.now()) {
  const row = addRow(db, 'alerts', { content, createdAt: new Date(at).toISOString() });
  db.alerts.length = Math.min(db.alerts.length, 500);
  if (email?.enabled && !(Date.parse(db.settings.mutedUntil) > at)) {
    enqueueEmail(db, email, { type: 'operations_alert', eventId: row.id, alertId: row.id, operatorCopy: true });
  }
}

export function updateAlerts(db, samples, email, at = Date.now()) {
  const prior = new Map((db.vmWatch || []).map(r => [r.key,r]));
  const threshold = db.settings.loadThreshold || 80;
  const minutes = db.settings.loadMinutes || 5;
  db.vmWatch = samples.map(vm => {
    const key = vm.nodeId + '/' + vm.vmid;
    const last = prior.get(key);
    const cpu = vm.cpu == null ? null : Math.round(vm.cpu * 1000) / 10;
    const memory = vm.mem != null && vm.maxmem > 0 ? Math.round(vm.mem / vm.maxmem * 1000) / 10 : null;
    const seconds = (at - last?.at) / 1000;
    const rate = k => seconds > 0 && seconds <= 150 && vm[k] >= last?.[k] ? (vm[k] - last[k]) * 8 / seconds / 1e6 : 0;
    const mbps = Math.round(Math.max(rate('netin'),rate('netout')) * 10) / 10;
    const missing = vm.missing || (vm.status === 'running' && cpu == null && memory == null);
    const high = !missing && vm.status === 'running' && (Math.max(cpu,memory) >= threshold || (db.settings.netMbps > 0 && mbps >= db.settings.netMbps));
    const state = missing ? '缺采样' : high ? '高负载' : '正常';
    const since = state === last?.state && seconds <= 150 ? last.since : at;
    let active = last?.active || '';
    if (state !== '正常' && active !== state && at - since >= minutes * 60000) {
      active = state;
      alert(db, email, key + ' 持续' + state + ' ' + minutes + ' 分钟' + (high ? ' · CPU ' + cpu + '% · 内存 ' + memory + '% · 网络 ' + mbps + ' Mbps' : ''), at);
    } else if (active && state === '正常') {
      alert(db,email,key + ' 已解除' + active + '告警',at);
      active = '';
    }
    return { key, at, since, state, active, cpu, memory, mbps, netin: vm.netin, netout: vm.netout };
  });
  for (const t of db.tickets) {
    if (t.status !== 'open' || t.messages.some(m => m.author === 'admin' && !m.internal)) continue;
    const left = Date.parse(t.slaDueAt) - at;
    if (left <= 0 && !t.escalatedAt) {
      t.escalatedAt = now(); t.priority = 'urgent';
      alert(db,email,'工单 #' + t.id + ' 已超过首次回复时限，已升级为紧急',at);
    } else if (left > 0 && left <= 1800000 && !t.remindedAt) {
      t.remindedAt = now(); alert(db,email,'工单 #' + t.id + ' 即将超过首次回复时限',at);
    }
  }
  for (const [name,task] of Object.entries(db.taskHealth || {})) {
    const overdue = at > task.next + Math.max(task.interval,120000);
    if ((overdue || task.failed) && !task.alerted) {
      task.alerted = true; alert(db,email,name + (overdue ? ' 调度延迟' : ' 执行失败'),at);
    } else if (!overdue && !task.failed && task.alerted) {
      task.alerted = false; alert(db,email,name + ' 调度已恢复',at);
    }
  }
}

export async function monitorFleet(app) {
  const samples = [];
  const observed = new Map();
  const nodes = app.store.read().computeNodes.filter(n => n.enabled && n.driverType === 'pve');
  const direct = app.getDirectPve ? app.getDirectPve() : app.directPve;
  if (direct) nodes.push(null);
  for (const node of nodes) {
    const nodeId = node?.id || 'direct';
    try {
      const driver = node ? createNodeDriver(node, app.vault) : direct;
      // Minute-level alerts need no QMP block statistics or per-guest requests.
      const ids = new Set();
      for (const vm of await driver.listVms()) {
        if (Number(vm.template)) continue;
        ids.add(String(vm.vmid));
        samples.push({ ...vm, nodeId });
      }
      observed.set(nodeId, ids);
    } catch { samples.push({ nodeId, vmid: '节点', missing: true }); }
  }
  app.store.write(db => {
    for (const vm of db.instances) {
      if (!vm.pve?.vmid || ['deleted','unclaimed'].includes(vm.status)) continue;
      const nodeId = vm.pve.nodeId || vm.node || 'direct';
      const ids = observed.get(nodeId);
      if (ids && !ids.has(String(vm.pve.vmid))) samples.push({ nodeId, vmid: vm.pve.vmid, missing: true });
    }
    for (const previous of db.vmWatch || []) {
      if (previous.active && previous.key.endsWith('/节点') && observed.has(previous.key.slice(0,-3))) {
        alert(db,app.email,previous.key + ' 已恢复采样');
      }
    }
    updateAlerts(db, samples, app.email);
  });
}

export function tracked(store, name, interval, fn) {
  return async () => {
    const start = Date.now();
    const record = patch => store.write(db => {
      const tasks = db.taskHealth ||= {};
      tasks[name] = { ...tasks[name], interval, start, next: start + interval, ...patch };
    });
    record({ running: true });
    try {
      const result = await fn();
      record({ running: false, failed: false, success: Date.now(), skipped: !!result?.skipped });
      return result;
    } catch (error) {
      record({ running: false, failed: true });
      throw error;
    }
  };
}

export async function scheduleBackups({ store, email }, at = Date.now()) {
  const day = beijingDay(at);
  const hour = new Date(at + 28800000).getUTCHours();
  for (const plan of store.read().backupPlans.filter(p => p.enabled)) {
    const db = store.read();
    if (!db.backupPlans.some(p => p.id === plan.id && p.enabled && p.keep === plan.keep && p.hour === plan.hour)) continue;
    const instance = db.instances.find(v => v.id === plan.instanceId);
    const user = db.users.find(u => u.id === plan.userId);
    if (!user || !instance || instance.userId !== plan.userId || !instance.pve?.vmid || instance.lifecycleAction || !['active','running','stopped'].includes(instance.status)) continue;
    const node = resolveInstanceNode(db, instance);
    const records = db.instanceBackups.filter(r => r.instanceId === instance.id && r.userId === user.id && r.requestId?.startsWith('plan-' + plan.id + '-') && r.status !== 'deleted');
    const complete = records.filter(r => r.status === 'completed').sort((a,b) => b.id - a.id);
    const save = (patch, error) => store.write(next => {
      const current = next.backupPlans.find(p => p.id === plan.id);
      if (!current) return;
      if (error && error !== current.error) alert(next, email, '实例 #' + instance.id + ' 计划备份异常 · ' + error);
      Object.assign(current, patch, { error: error || '' });
    });
    try {
      if (records.some(r => r.status === 'failed')) { save({},'有失败副本，请重试或处理后再排程'); continue; }
      if (records.some(r => r.status !== 'completed')) continue;
      if (complete.length > plan.keep) {
        enqueueBackup(store, complete.at(-1).id, 'backup_delete', { allowLocked: false });
        continue;
      }
      if (plan.lastDay === day || hour !== plan.hour) continue;
      if (!node) { save({},'未找到备份节点'); continue; }
      const name = 'plan-' + plan.id + '-' + day;
      if (!records.some(r => r.requestId === name)) await createAndEnqueueBackup(store, { instance, node, user, name, requestId: name });
      save({ lastDay: day });
    } catch (err) { save({}, err.message); }
  }
}

// Outbound destinations are provisioned by the operator, never taken from a customer URL.
export async function deliverEvents({ store, vault }, send = fetch) {
  for (const item of store.read().webhookEvents.filter(e => e.state === 'queued' && !(e.next > Date.now())).slice(-10)) {
    const db = store.read();
    const key = db.apiKeys.find(k => k.id === item.keyId && !k.revokedAt);
    if (!key || !db.users.some(u => !u.disabled && u.id === key.userId)) {
      store.write(next => { const row = next.webhookEvents.find(e => e.id === item.id); if (row) row.state = 'cancelled'; });
      continue;
    }
    let ok = false;
    try {
      const { id, instanceId, event, status, expiresAt, createdAt } = item;
      const body = JSON.stringify({ id, instanceId, event, status, expiresAt, createdAt });
      const signature = createHmac('sha256',vault.decrypt(key.signingEnc)).update(body).digest('hex');
      const res = await send(key.webhook, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000), body,
        headers: { 'Content-Type': 'application/json', 'X-IDC-Signature': signature } });
      ok = res.ok; await res.body?.cancel();
    } catch { /* The event remains available for retry. */ }
    store.write(next => {
      const row = next.webhookEvents.find(e => e.id === item.id);
      if (!row || row.state !== 'queued') return;
      row.attempts++;
      row.state = ok ? 'sent' : row.attempts >= 5 ? 'failed' : 'queued';
      row.next = Date.now() + 60000 * 2 ** (row.attempts - 1);
    });
  }
}
