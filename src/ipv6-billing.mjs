import { BILLING_MONTH, hasWalletDebit, isLegacyUpstreamOrder } from './refunds.mjs';
import { canonicalIpAddress } from './ipam.mjs';

const cents = value => Number.isSafeInteger(value) && value > 0 ? value : 0;
const date = value => {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? time : null;
};
const originFor = (db, instance) => db.orders.find(order => order.id === Number(instance.orderId));
const started = instance => date(instance.serviceStartedAt || instance.pve?.startedAt || instance.createdAt);
const renewalsFor = (db, instance) => db.orders.filter(order => order.type === '续费订单' && order.status === 'fulfilled'
  && order.instanceIds?.includes(instance.id)).sort((a, b) => a.id - b.id);

function originalIpv6Monthly(instance, order) {
  if (!(Number(order?.options?.ipv6) > 0)) return 0;
  const price = cents(order.product?.addonPrices?.ipv6 ?? instance.product?.addonPrices?.ipv6);
  const net = cents(order.monthlyPrice);
  const gross = net + cents(order.discount);
  return gross && Number.isSafeInteger(gross) ? Number(BigInt(Math.min(price, gross)) * BigInt(net) / BigInt(gross)) : 0;
}

function addonFor(db, instance, origin, renewals) {
  if (instance.ipv6Addon || instance.ipv6RemovedAt || Number(origin?.options?.ipv6) > 0) return instance.ipv6Addon;
  // Older charges lacked an instance ID and did not distinguish the address family.
  if (!Number.isSafeInteger(origin?.id) || origin.instanceIds?.length !== 1 || origin.instanceIds[0] !== instance.id
    || Number(instance.options?.ipv6) !== 1 || instance.options?.ipv4 > 0) return null;
  const charges = db.transactions.filter(row => row.orderId === origin.id && row.type === '升降级订单'
    && row.note === '新增地址预留费用' && row.amount < 0);
  const monthlyCents = cents(instance.product?.addonPrices?.ipv6);
  if (charges.length !== 1 || -charges[0].amount > monthlyCents) return null;
  const start = date(charges[0].createdAt);
  if (start === null) return null;
  const nextRenewal = renewals.find(row => date(row.createdAt) > start);
  const originalStart = started(instance);
  const end = date(nextRenewal?.servicePeriod?.startAt)
    ?? (originalStart === null ? null : originalStart + Number(origin.months) * BILLING_MONTH);
  return { monthlyCents, chargedCents: -charges[0].amount, startAt: charges[0].createdAt,
    endAt: Number.isFinite(end) ? new Date(end).toISOString() : '', userId: charges[0].userId };
}

export function renewalIpv6MonthlyCents(db, instance) {
  const origin = originFor(db, instance);
  const addon = addonFor(db, instance, origin, renewalsFor(db, instance));
  const original = instance.ipv6RemovedAt ? 0 : originalIpv6Monthly(instance, origin);
  return Math.min(cents(instance.monthlyPrice), cents(addon?.monthlyCents) || original);
}

function unused(cash, start, end, time) {
  if (start === null || end === null || !(end > start && end > time) || !Number.isSafeInteger(end - start)) return 0;
  return Number(BigInt(cash) * BigInt(end - Math.max(start, time)) / BigInt(end - start));
}

export function ipv6RemovalBilling(db, instance, time = Date.now(), selected = null) {
  const origin = originFor(db, instance);
  const renewals = renewalsFor(db, instance);
  const addon = addonFor(db, instance, origin, renewals);
  const original = instance.ipv6RemovedAt ? 0 : originalIpv6Monthly(instance, origin);
  const monthlyDelta = Math.min(cents(instance.monthlyPrice), cents(addon?.monthlyCents) || original);
  if (selected?.address) {
    const addonSelected = addon && (addon.ip ? canonicalIpAddress(addon.ip) === canonicalIpAddress(selected.address) : selected.remainingCount === 0);
    const selectedMonthlyDelta = addonSelected ? Math.min(cents(instance.monthlyPrice), cents(addon.monthlyCents)) : original;
    if (instance.expiresAt === '') return { monthlyDelta: selectedMonthlyDelta, refundCents: 0, offsets: [] };
    const offsets = [];
    let refundCents = addonSelected && addon.userId === instance.userId
      ? unused(cents(addon.chargedCents), date(addon.startAt), date(addon.endAt), time) : 0;
    let end = started(instance);
    for (const order of [origin, ...renewals].filter(Boolean)) {
      if (!Number.isSafeInteger(order.months) || order.months < 1 || order.months > 36) continue;
      const start = date(order.servicePeriod?.startAt) ?? (order === origin ? end : Math.max(end ?? -Infinity, date(order.createdAt) ?? -Infinity));
      if (!Number.isFinite(start)) continue;
      const periodEnd = date(order.servicePeriod?.endAt) ?? start + order.months * BILLING_MONTH;
      if ((end !== null && start < end) || periodEnd - start !== order.months * BILLING_MONTH) continue;
      end = periodEnd;
      if (order.userId !== instance.userId || order.payment !== '钱包' || order.status !== 'fulfilled'
        || order.refundedInstanceIds?.includes(instance.id) || !order.instanceIds?.includes(instance.id)
        || order.refundStatus === 'processing' || isLegacyUpstreamOrder(db, order) || !hasWalletDebit(db, order)) continue;
      const unitMonthly = order === origin ? original
        : order.ipv6MonthlyCents === undefined && !instance.ipv6RemovedAt ? original : cents(order.ipv6MonthlyCents);
      const quantity = order.instanceIds.length;
      if (!Number.isSafeInteger(order.total) || order.total < 0 || quantity !== order.quantity
        || new Set(order.instanceIds).size !== quantity) continue;
      const share = Math.floor(order.total / quantity) + (order.instanceIds.indexOf(instance.id) < order.total % quantity ? 1 : 0);
      const priorPaid = (instance.ipv6RefundOffsets || []).filter(offset => offset.orderId === order.id)
        .reduce((sum, offset) => sum + cents(offset.paidCents), 0);
      const paidCents = Math.min(Math.max(0, share - priorPaid), unitMonthly * order.months);
      const amount = unused(paidCents, start, periodEnd, time);
      if (!amount) continue;
      offsets.push({ orderId: order.id, amount, paidCents });
      refundCents += amount;
    }
    return { monthlyDelta: selectedMonthlyDelta, refundCents, offsets };
  }
  if (instance.expiresAt === '') return { monthlyDelta, refundCents: 0, offsets: [] };
  const offsets = [];
  let refundCents = addon?.userId === instance.userId
    ? unused(cents(addon.chargedCents), date(addon.startAt), date(addon.endAt), time) : 0;
  let end = started(instance);
  for (const order of [origin, ...renewals].filter(Boolean)) {
    if (!Number.isSafeInteger(order.months) || order.months < 1 || order.months > 36) continue;
    const start = date(order.servicePeriod?.startAt) ?? (order === origin ? end : Math.max(end ?? -Infinity, date(order.createdAt) ?? -Infinity));
    if (!Number.isFinite(start)) continue;
    const periodEnd = date(order.servicePeriod?.endAt) ?? start + order.months * BILLING_MONTH;
    if ((end !== null && start < end) || periodEnd - start !== order.months * BILLING_MONTH) continue;
    end = periodEnd;
    if (order.userId !== instance.userId || order.payment !== '钱包' || order.status !== 'fulfilled'
      || order.refundedInstanceIds?.includes(instance.id) || !order.instanceIds?.includes(instance.id)
      || order.refundStatus === 'processing' || isLegacyUpstreamOrder(db, order) || !hasWalletDebit(db, order)
      || instance.ipv6RefundOffsets?.some(offset => offset.orderId === order.id)) continue;
    const addonStart = date(addon?.startAt);
    const historicalMonthly = addonStart !== null && addonStart <= (date(order.createdAt) ?? -Infinity)
      ? cents(addon.monthlyCents) : original;
    const paidMonthly = order === origin ? original
      : order.ipv6MonthlyCents === undefined && !instance.ipv6RemovedAt ? historicalMonthly : cents(order.ipv6MonthlyCents);
    const quantity = order.instanceIds.length;
    if (!Number.isSafeInteger(order.total) || order.total < 0 || quantity !== order.quantity
      || new Set(order.instanceIds).size !== quantity) continue;
    const share = Math.floor(order.total / quantity) + (order.instanceIds.indexOf(instance.id) < order.total % quantity ? 1 : 0);
    const paidCents = Math.min(share, paidMonthly * order.months);
    const amount = unused(paidCents, start, end, time);
    if (!amount) continue;
    offsets.push({ orderId: order.id, amount, paidCents });
    refundCents += amount;
  }
  return { monthlyDelta, refundCents, offsets };
}
