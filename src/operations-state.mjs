import { addRow, now } from './store.mjs';
import { createHash } from 'node:crypto';

// Only store the gateway fingerprint. Router endpoints may contain private connection details.
function mapping(rule, gateways) {
  const { id, nodeId, wanInterface, publicIp, publicPort, publicPortEnd, protocol, privateIp,
    privatePort, privatePortEnd, instanceId, userId, ikuaiRuleId, status } = rule;
  return { ruleId: id, gateway: gateways.get(nodeId) || nodeId, nodeId, wanInterface, publicIp, publicPort,
    publicPortEnd, protocol, privateIp, privatePort, privatePortEnd, instanceId, userId, ikuaiRuleId, status };
}

export function recordMappings(db, at = now(), initial = false) {
  if (!db.natRules.length && !db.natHistory.length) return;
  const gateways = new Map(db.computeNodes.map(node => [node.id, node.ikuai?.endpoint ?
    createHash('sha256').update(node.ikuai.endpoint).digest('hex').slice(0,16) : node.id]));
  const open = new Map(db.natHistory.filter(r => !r.until).map(r => [r.ruleId, r]));
  for (const rule of db.natRules) {
    const row = mapping(rule, gateways);
    const old = open.get(rule.id);
    open.delete(rule.id);
    if (old && Object.keys(row).every(k => old[k] === row[k])) continue;
    if (old) old.until = at;
    const source = initial ? '首次观察' : old && old.userId !== row.userId ? '归属变更' : rule.importedDnat ? '导入' : '面板变更';
    db.natHistory.unshift({ ...row, source, since: at, until: null });
  }
  for (const row of open.values()) row.until = at;
  const retention = Number(process.env.NAT_HISTORY_DAYS);
  if (Number.isSafeInteger(retention) && retention > 0) {
    const cutoff = Date.parse(at) - retention * 86400000;
    db.natHistory = db.natHistory.filter(row => !row.until || Date.parse(row.until) >= cutoff);
  }
}

export function lookupMappings(db, { ip, port, protocol, at, node, gateway }) {
  return db.natHistory.filter(row => (!ip || ip === row.publicIp) && (!node || String(row.nodeId) === node)
    && (!gateway || gateway === row.gateway) && (!port || (port >= row.publicPort && port <= (row.publicPortEnd ?? row.publicPort)))
    && (!protocol || protocol === row.protocol || row.protocol === 'tcp+udp')
    && (!at || (Date.parse(row.since) <= Date.parse(at) && (!row.until || Date.parse(at) < Date.parse(row.until)))));
}

export const resources = ['cpu','memory','disk','bandwidth','traffic','ports'];
export function usage(db, userId) {
  const totals = { cpu: 0, memory: 0, disk: 0, bandwidth: 0, traffic: 0, ports: 0 };
  const count = (row, n) => {
    for (const k of resources.slice(0,-1)) totals[k] += n * Number(row[k] ?? row.product?.[k] ?? 0);
    totals.disk += Number(row.options?.dataDisk || 0) * n;
  };
  for (const vm of db.instances) if (vm.userId === userId && !['deleted','unclaimed'].includes(vm.status)) count(vm, 1);
  for (const o of db.orders) if (o.userId === userId && o.type === '新订单' && ['unpaid','pending','provisioning'].includes(o.status)) {
    count(o, Math.max(0, o.quantity - (o.instanceIds?.length || 0)));
  }
  for (const o of db.orders) if (o.userId === userId && o.type === '升降级订单' && ['unpaid','provisioning'].includes(o.status)) {
    const q = o.upgradeQuote;
    if (q?.target && q.current) for (const k of ['cpu','memory','bandwidth','traffic']) totals[k] += Math.max(0,(q.target[k] || 0) - (q.current[k] || 0));
    totals.disk += o.quotaDiskDelta || 0;
  }
  for (const transfer of db.transfers) if (transfer.recipientId === userId && ['processing','review'].includes(transfer.status)) {
    const vm = db.instances.find(v => v.id === transfer.instanceId);
    if (!vm || vm.userId === userId) continue;
    count(vm,1);
    for (const r of db.natRules) if (r.instanceId === vm.id && r.status !== 'failed') totals.ports += (r.publicPortEnd ?? r.publicPort) - r.publicPort + 1;
  }
  for (const r of db.natRules) if (r.userId === userId && r.status !== 'failed') totals.ports += (r.publicPortEnd ?? r.publicPort) - r.publicPort + 1;
  return totals;
}

export function enforceLimit(db, userId, keys = resources) {
  const limit = db.accountLimits?.find(l => l.userId === userId);
  if (!limit) return;
  const totals = usage(db, userId);
  for (const k of keys) if (limit[k] > 0 && totals[k] > limit[k]) {
    throw Object.assign(new Error('账户资源超出配额 ' + k + ' ' + totals[k] + '/' + limit[k]), { status: 409, code: 'ACCOUNT_QUOTA' });
  }
}

// Keep events and attribution in the same snapshot as the change that caused them.
export function trackChanges(before, db) {
  recordMappings(db);
  for (const plan of db.backupPlans) if (plan.enabled && !db.instances.some(v => v.id === plan.instanceId && v.userId === plan.userId && !['unclaimed','deleted'].includes(v.status))) {
    plan.enabled = false;
    plan.error = '原实例归属已变更';
  }
  const keys = db.apiKeys.filter(k => !k.revokedAt && k.webhook);
  const old = keys.length ? new Map(before.instances.map(vm => [vm.id, vm])) : null;
  if (keys.length) for (const vm of db.instances) {
    const prev = old.get(vm.id);
    if (!vm.userId || (prev?.status === vm.status && prev?.expiresAt === vm.expiresAt && prev?.userId === vm.userId)) continue;
    const event = !prev || prev.userId !== vm.userId ? 'assigned' : prev.expiresAt !== vm.expiresAt ? 'expiry_changed' : 'status_changed';
    for (const key of keys) if (key.userId === vm.userId && (!key.instanceId || key.instanceId === vm.id)) {
      addRow(db, 'webhookEvents', { keyId: key.id, instanceId: vm.id, event, status: vm.status, expiresAt: vm.expiresAt, attempts: 0, state: 'queued' });
    }
  }
  const live = db.operationsNotices.filter(n => n.serviceKey && !n.withdrawnAt);
  if (!live.length) return;
  const instances = new Map(db.instances.map(v => [v.id,v]));
  for (const n of live) {
    const vm = instances.get(n.instanceId);
    if (!vm || vm.userId !== n.userId || ['deleted','unclaimed'].includes(vm.status) || (n.traffic && n.limit !== vm.trafficLimitBytes) || (n.traffic ? (vm.trafficResetAt || '') : vm.expiresAt) !== n.deadline) n.withdrawnAt = now();
  }
}
