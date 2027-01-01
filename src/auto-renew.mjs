import { addRow, log, now } from './store.mjs';
import { BILLING_MONTH, isLegacyUpstreamInstance } from './refunds.mjs';
import { hasLegacyDdosCharge } from './pricing.mjs';
import { enqueueEmail } from './email-outbox.mjs';
import { renewalIpv6MonthlyCents } from './ipv6-billing.mjs';

// 自动续费沿用 POST /instances/:id/renew 的计价、状态与账期语义：
// startAt = max(当前时间, 原到期时间)，每期固定 BILLING_MONTH（30 天）。
const DAY = 86400000;
const RENEWABLE_STATUSES = new Set(['active', 'running', 'stopped', 'expired', 'suspended']);

export function autoRenewEnabled(env = process.env) {
  return env.AUTO_RENEW_ENABLED !== '0';
}

function autoRenewNotifyEnabled(env = process.env) {
  return env.AUTO_RENEW_NOTIFY_ENABLED !== '0';
}

// 同一实例在同一个到期时间点上只通知一次；事件号形如「实例编号@原到期时间戳」，
// 发件箱不保存实例字段，发信时用它反查实例。
const renewalEvent = (instance, expires) => `${instance.id}@${expires}`;

// 续费窗口必须短于一个账期，否则同一实例会在同一账期内被重复扣款。
export function autoRenewDaysBefore(env = process.env) {
  const raw = env.AUTO_RENEW_DAYS_BEFORE;
  if (raw === undefined || raw === null || String(raw).trim() === '') return 3;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return 3;
  return Math.min(29, Math.trunc(value));
}

// 与 api.mjs 的 money() 保持相同语义，但把余额不足降级为“跳过”而不是抛错，
// 以便单次任务继续处理其余实例。
function charge(db, user, amount, orderId) {
  if (user.balance + amount < 0) return false;
  if (!Number.isSafeInteger(user.balance + amount)) return false;
  user.balance += amount;
  addRow(db, 'transactions', {
    userId: user.id, amount, balance: user.balance, type: '续费订单', note: '自动续费扣款', orderId, actorId: user.id,
  });
  return true;
}

export function runAutoRenew(store, opts = {}) {
  const currentTime = opts.currentTime ?? Date.now();
  const daysBefore = Math.min(29, Math.max(0, opts.daysBefore ?? autoRenewDaysBefore(opts.env ?? process.env)));
  const windowEnd = currentTime + daysBefore * DAY;
  const email = opts.notify ?? autoRenewNotifyEnabled(opts.env ?? process.env) ? opts.email : null;
  const summary = { renewed: 0, skipped: 0, insufficient: 0, blocked: 0 };
  return store.write((db) => {
    for (const instance of db.instances || []) {
      if (instance.autoRenew !== true) { summary.skipped += 1; continue; }
      if (!RENEWABLE_STATUSES.has(instance.status)) { summary.skipped += 1; continue; }
      if (instance.lifecycleAction || instance.pendingBillingChange || instance.pendingNetworkChange) { summary.blocked += 1; continue; }
      const expires = Date.parse(instance.expiresAt || '');
      if (!Number.isFinite(expires) || expires > windowEnd) { summary.skipped += 1; continue; }
      const owner = (db.users || []).find((row) => row.id === instance.userId);
      if (!owner) { summary.blocked += 1; continue; }
      const eventId = renewalEvent(instance, expires);
      const notify = (type, extra = {}) => email ? enqueueEmail(db, email, { type, eventId, userId: owner.id, ...extra }) : null;
      const originalOrder = (db.orders || []).find((row) => Number(row.id) === Number(instance.orderId));
      if (hasLegacyDdosCharge(originalOrder) || isLegacyUpstreamInstance(instance)) {
        instance.autoRenewError = '历史账单需人工核对，自动续费已跳过';
        instance.autoRenewErrorAt = now();
        notify('auto_renew_skipped');
        summary.blocked += 1;
        continue;
      }
      const total = Number(instance.monthlyPrice);
      if (!Number.isSafeInteger(total) || total < 0) {
        instance.autoRenewError = '实例缺少有效续费单价';
        instance.autoRenewErrorAt = now();
        notify('auto_renew_skipped');
        summary.blocked += 1;
        continue;
      }
      const createdAt = now();
      const startAt = new Date(Math.max(currentTime, expires)).toISOString();
      const endAt = new Date(Date.parse(startAt) + BILLING_MONTH).toISOString();
      if (owner.balance - total < 0) {
        instance.autoRenewError = '钱包余额不足，自动续费未执行';
        instance.autoRenewErrorAt = createdAt;
        notify('auto_renew_skipped');
        summary.insufficient += 1;
        continue;
      }
      const order = addRow(db, 'orders', {
        createdAt, previousExpiry: instance.expiresAt, servicePeriod: { startAt, endAt }, userId: owner.id, type: '续费订单', status: 'fulfilled',
        productId: instance.productId, product: instance.product, image: instance.image,
        months: 1, quantity: 1, total, payment: '钱包', instanceIds: [instance.id],
        ipv6MonthlyCents: renewalIpv6MonthlyCents(db, instance),
      });
      if (!charge(db, owner, -total, order.id)) {
        db.orders.splice(db.orders.indexOf(order), 1);
        instance.autoRenewError = '钱包余额不足，自动续费未执行';
        instance.autoRenewErrorAt = createdAt;
        notify('auto_renew_skipped');
        summary.insufficient += 1;
        continue;
      }
      instance.expiresAt = endAt;
      if (instance.status === 'expired') {
        instance.status = instance.stoppedAt ? 'stopped' : 'active';
        Object.assign(instance, { expiredAt: '', graceUntil: '', lifecycleAction: '', lifecycleActionAt: '', lifecycleError: '', lifecycleAttempts: 0 });
        delete instance.statusBeforeExpiry;
      }
      instance.expiryWarningAt = '';
      instance.autoRenewedAt = createdAt;
      instance.autoRenewError = '';
      instance.autoRenewErrorAt = '';
      instance.updatedAt = createdAt;
      log(db, owner, `自动续费实例 #${instance.id}`, { instanceId: instance.id, orderId: order.id, source: 'auto-renew' });
      notify('auto_renewed', { orderId: order.id });
      summary.renewed += 1;
    }
    return summary;
  });
}
