import { EXHAUSTED_TRAFFIC_MBPS } from './traffic-policy.mjs';
import { addRow, now } from './store.mjs';
import { enqueueEmail } from './email-outbox.mjs';

const day = 86400000;
const time = date => Number.isFinite(Date.parse(date)) ? new Date(Date.parse(date) + 8 * 3600000).toISOString().slice(0,16).replace('T', ' ') + ' UTC+8' : '—';
const gb = n => (n / 1073741824).toFixed(2) + ' GB';

export function serviceNotices(db, { currentTime, warningDays, trafficWarnRatio, email }) {
  const users = new Map(db.users.map(u => [u.id, u]));
  const live = new Set();
  const existing = new Map((db.operationsNotices ||= []).filter(n => n.serviceKey && !n.withdrawnAt).map(n => [n.serviceKey,n]));
  for (const vm of db.instances) {
    const owner = users.get(vm.userId);
    if (!owner || !['running','active','stopped','suspended','expired'].includes(vm.status) || ['destroy','refund_destroy','transfer_reprovision'].includes(vm.lifecycleAction)) continue;
    const en = owner.language === 'en';
    const send = (stage, deadline, title, details, traffic = false) => {
      const serviceKey = [vm.id, vm.userId, stage, deadline].join('/');
      live.add(serviceKey);
      if (existing.has(serviceKey)) return;
      const content = '#' + vm.id + ' · ' + details;
      const notice = addRow(db, 'operationsNotices', { serviceKey, userId: vm.userId, title, content, actorId: null,
        instanceId: vm.id, instanceKind: vm.kind, traffic, deadline, ...(traffic && { limit: vm.trafficLimitBytes }), withdrawnAt: null });
      if (email?.enabled) enqueueEmail(db, email, { type: 'service_notice', userId: vm.userId, eventId: notice.id, noticeId: notice.id });
    };
    const left = Date.parse(vm.expiresAt) - currentTime;
    const price = Number.isFinite(vm.monthlyPrice) ? (en ? ' · Monthly ¥' : ' · 月费 ¥') + (vm.monthlyPrice / 100).toFixed(2) : '';
    if (vm.status === 'expired') {
      const remaining = Date.parse(vm.graceUntil) - currentTime;
      if (remaining <= 0 || !Number.isFinite(remaining)) continue;
      const closing = remaining <= day && !vm.deletionLocked && !vm.pendingBillingChange && !vm.pendingNetworkChange;
      send(closing ? 'final' : 'expired', vm.expiresAt, closing ? (en ? 'Grace period ending' : '宽限期即将结束，请及时续费') : (en ? 'Service expired' : '实例已到期，进入宽限期'),
        (en ? 'Grace period ends ' : '宽限期结束后可能回收实例，请在此时间前续费 ') + time(vm.graceUntil) + price);
      continue;
    }
    if (left > 0 && left <= warningDays * day) {
      const stage = [1,3,7,warningDays].find(n => n <= warningDays && left <= n * day);
      send('due' + stage, vm.expiresAt, en ? 'Renewal reminder' : '实例即将到期', (en ? 'Expires ' : '到期时间 ') + time(vm.expiresAt) + price);
    }
    const used = vm.trafficUsedBytes, limit = vm.trafficLimitBytes;
    if (limit > 0 && used >= limit * trafficWarnRatio) {
      send(used >= limit ? 'limit' : 'traffic', vm.trafficResetAt || '', en ? 'Traffic usage alert' : (used >= limit ? '流量已用尽' : '流量即将用尽'),
        gb(used) + ' / ' + gb(limit) + (en ? ' · Reset ' : ' · 重置时间 ') + time(vm.trafficResetAt) + (vm.pve?.vmid ? (en ? ' · After quota exhaustion, uplink capped at ' : ' · 超额后上行最高 ') + EXHAUSTED_TRAFFIC_MBPS + ' Mbps' : '') + (en ? ' · Check your plan or add data.' : ' · 请查看套餐或增购流量。'), true);
    }
  }
  for (const [key, notice] of existing) if (!live.has(key)) notice.withdrawnAt = now();
}
