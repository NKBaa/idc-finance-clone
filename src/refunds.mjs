import { createHash } from 'node:crypto';
import { addRow, log, now } from './store.mjs';
import { hasLegacyDdosCharge } from './pricing.mjs';

export const BILLING_MONTH = 30 * 86400000;
const no = reason => ({ eligible: false, reason });
const dates = value => Number.isFinite(Date.parse(value || '')) ? Date.parse(value) : null;
const instanceIdsOf = order => (order.instanceIds || []).map(Number);
const validTerm = order => Number.isSafeInteger(order.months) && order.months >= 1 && order.months <= 36;
export const isLegacyUpstreamProduct = product => Boolean(product?.providerId || product?.providerProductCode || product?.driverType === 'zmf');
export const isLegacyUpstreamInstance = instance => Boolean(instance?.provisionMode === 'upstream' || instance?.providerRemoteId
  || instance?.providerId || instance?.driverType === 'zmf' || isLegacyUpstreamProduct(instance?.product));

export function refundNodeFingerprint(driver) {
  return createHash('sha256').update(JSON.stringify([driver.nodeId, driver.nodeName, driver.client?.endpoint])).digest('hex');
}

export function isLegacyUpstreamOrder(db, order) {
  return Boolean(isLegacyUpstreamProduct(order.product) || isLegacyUpstreamProduct(db.products.find(row => row.id === order.productId)) || order.providerId
    || order.deliveryMode === 'upstream' || order.provisionMode === 'upstream' || order.upstreamNeedsReview || order.legacyUpstreamOrder
    || String(order.provisionStatus || '').startsWith('upstream_')
    || order.provisionResources?.some(row => row?.providerId || row?.remoteId || row?.invoiceId)
    || db.asyncJobs.some(row => row.type === 'provision_upstream_order' && Number(row.targetId) === order.id));
}

export function hasWalletDebit(db, order) {
  const rows = db.transactions.filter(row => Number(row.orderId) === order.id && row.type === order.type);
  const refunds = db.transactions.filter(row => Number(row.orderId) === order.id && row.type === '退款' && row.userId === order.userId)
    .reduce((sum,row)=>sum+row.amount,0);
  return rows.length === 1 && rows[0].userId === order.userId && rows[0].amount === -order.total
    && refunds === Number(order.refundedAmount || 0);
}

export function returnUnpaidOrderStock(product, order) {
  if (order.type !== '新订单') return;
  product.stock = Math.min(100000, Number(product.stock || 0) + Number(order.quantity || 0));
  for (const [key, amount] of Object.entries(order.resourceReservation || {})) {
    const resource = product.resources?.[key];
    if (Number.isSafeInteger(resource?.stock) && Number.isSafeInteger(resource.stock + amount)) resource.stock += amount;
  }
  product.revision = Number(product.revision || 0) + 1;
}

export function returnInstanceStock(db, instance) {
  if (instance.stockReturnedAt || instance.status !== 'deleted') return;
  const origin = instance.stockOriginInstanceId ? db.instances.find(row => row.id === instance.stockOriginInstanceId) : instance;
  if (!origin || origin.stockReturnedAt) return;
  const order = db.orders.find(row => row.id === origin.orderId);
  if (order?.type !== '新订单' || !['fulfilled', 'refunded'].includes(order.status)
    || (order.payment !== '钱包' && !order.createdByAdmin) || isLegacyUpstreamOrder(db, order)) return;
  const ids = instanceIdsOf(order);
  const index = ids.indexOf(origin.id);
  const product = db.products.find(row => row.id === order.productId);
  if (!product || index < 0 || ids.length !== order.quantity || new Set(ids).size !== ids.length
    || !Number.isSafeInteger(product.stock) || product.stock < 0) return;
  if (product.stock < 100000) product.stock += 1;
  for (const [key, amount] of Object.entries(order.resourceReservation || {})) {
    const resource = product.resources?.[key];
    if (!Number.isSafeInteger(resource?.stock) || !Number.isSafeInteger(amount) || amount < 0) continue;
    const share = Math.floor(amount / ids.length) + (index < amount % ids.length ? 1 : 0);
    if (Number.isSafeInteger(resource.stock + share)) resource.stock += share;
  }
  product.revision = (product.revision ?? 0) + 1;
  instance.stockReturnedAt = origin.stockReturnedAt = now();
}

export function calculateServiceRefund(db, order, currentTime = Date.now(), targetId = null) {
  if (order.status !== 'fulfilled' || !['新订单', '续费订单'].includes(order.type) || order.payment !== '钱包'
    || !Number.isSafeInteger(order.total) || order.total < (targetId === null ? 1 : 0)
    || isLegacyUpstreamOrder(db, order)) return no('该订单当前不支持自助退款');
  const linked = instanceIdsOf(order);
  const targets = linked.filter(id => (targetId === null || id === targetId) && !order.refundedInstanceIds?.includes(id));
  if (linked.length !== order.quantity || new Set(linked).size !== linked.length || !targets.length) return no('订单的服务记录不完整，请联系管理员核对');
  const lines = new Map();
  const bindings = [];
  for (const id of targets) {
    const instance = db.instances.find(row => row.id === id);
    if (!instance || instance.userId !== order.userId) return no('服务归属已变更，请联系管理员核对');
    if (instance.deletionLocked === true) return no('关联虚拟机已开启销毁保护，请联系管理员');
    if (!instance.pve?.vmid || !instance.pve?.identity || isLegacyUpstreamInstance(instance)) return no('此服务需要由管理员确认终止后退款');
    if (!['active', 'running', 'stopped', 'suspended', ...(targetId === null ? [] : ['expired'])].includes(instance.status) || instance.lifecycleAction
      || instance.pendingBillingChange || instance.pendingNetworkChange) return no('关联服务已停用或有操作待核对，请联系管理员');
    const origin = db.orders.find(row => Number(instance.orderId) === row.id);
    const start = dates(instance.serviceStartedAt || instance.pve.startedAt || instance.createdAt);
    if (!origin || !['新订单', '人工订单'].includes(origin.type) || origin.status !== 'fulfilled' || !instanceIdsOf(origin).includes(id)
      || isLegacyUpstreamOrder(db, origin) || hasLegacyDdosCharge(origin) || !validTerm(origin) || start === null) return no('原始订单需由管理员核对');
    const renewals = db.orders.filter(row => row.type === '续费订单' && ['fulfilled', 'refunded'].includes(row.status)
      && instanceIdsOf(row).includes(id)).sort((a, b) => a.id - b.id);
    const downgrades = db.orders.filter(row => row.type === '升降级订单' && row.status === 'fulfilled'
      && row.upgradeQuote?.proratedCents < 0 && instanceIdsOf(row).includes(id));
    let end = start;
    for (const row of [origin, ...renewals]) {
      if (!validTerm(row)) return no('计费周期数据不完整，请联系管理员核对');
      const explicitStart = dates(row.servicePeriod?.startAt);
      const explicitEnd = dates(row.servicePeriod?.endAt);
      const periodStart = explicitStart ?? (row === origin ? start : Math.max(end, dates(row.createdAt) ?? end));
      const periodEnd = explicitEnd ?? periodStart + row.months * BILLING_MONTH;
      if (periodStart < end || periodEnd - periodStart !== row.months * BILLING_MONTH
        || (row !== origin && row.status === 'refunded' && !row.refundedInstanceIds?.includes(id))) return no('计费周期存在冲突，请联系管理员核对');
      end = periodEnd;
      if ((periodEnd <= currentTime && (targetId === null || row !== origin)) || row.refundedInstanceIds?.includes(id)) continue;
      if (row.type === '人工订单') continue;
      if (periodEnd > currentTime && downgrades.some(change => {
        const changedAt = dates(change.createdAt);
        return changedAt === null || changedAt < periodEnd && changedAt + BILLING_MONTH > periodStart;
      })) {
        return no('关联实例曾退回降配差价，请联系管理员核对实际支付金额');
      }
      if (row.payment !== '钱包') return no('存在非钱包支付的关联账单，需联系管理员核对');
      if (row.userId !== order.userId || hasLegacyDdosCharge(row) || isLegacyUpstreamOrder(db,row)
        || !Number.isSafeInteger(row.total) || row.total < 0 || !hasWalletDebit(db,row) || row.refundStatus === 'processing') return no('存在需由管理员处理的关联订单');
      const ids = instanceIdsOf(row), index = ids.indexOf(id);
      if (ids.length !== row.quantity || index < 0 || new Set(ids).size !== ids.length) return no('账单关联的实例数量有误，请联系管理员核对');
      const share = Math.floor(row.total / ids.length) + (index < row.total % ids.length ? 1 : 0);
      const remaining = Math.max(0, Math.min(periodEnd-periodStart, periodEnd-currentTime));
      const ipv6Paid = Math.min(share, instance.ipv6RefundOffsets?.find(offset => offset.orderId === row.id)?.paidCents || 0);
      const prorate = cents => BigInt(cents) * BigInt(remaining) / BigInt(periodEnd-periodStart);
      const amount = Number(prorate(share) - prorate(ipv6Paid));
      const line = lines.get(row.id) || { orderId: row.id, amount: 0, items: [] };
      line.items.push({ instanceId: id, startAt: new Date(periodStart).toISOString(), endAt: new Date(periodEnd).toISOString(), amount, share, ipv6Paid });
      line.amount += amount;
      lines.set(row.id, line);
    }
    // 管理员免费延长的时段不产生退款金额，但会影响实例实际到期时间。
    if (Math.max(end, dates(instance.adminExtendedUntil) ?? end) !== dates(instance.expiresAt)) {
      return no('历史计费周期与实际到期时间不一致，请联系管理员核对');
    }
    bindings.push([id, instance.pve.nodeId || instance.node || instance.pve.node, instance.pve.vmid, instance.pve.identity]);
  }
  const entries = [...lines.values()].sort((a,b)=>a.orderId-b.orderId);
  if (targetId === null && !(lines.get(order.id)?.amount > 0)) return no('该订单已无可退款的剩余有效期');
  const amount = entries.reduce((sum,row)=>sum+row.amount,0), user = db.users.find(row=>row.id===order.userId);
  if (!user || !Number.isSafeInteger(amount) || !Number.isSafeInteger(user.balance + amount)) return no('钱包余额超出支持范围');
  const key = createHash('sha256').update(JSON.stringify([order.id, bindings, entries.map(line => [
    line.orderId, line.items.map(({ instanceId, startAt, endAt, share, ipv6Paid }) => [instanceId, startAt, endAt, share, ipv6Paid]),
  ])])).digest('hex');
  return { eligible: true, kind: 'prorated', amount, instanceIds: targets, entries: entries.map(line => ({ ...line,
    items: line.items.map(({ share, ipv6Paid, ...item }) => item),
  })), key };
}

export function settleServiceRefund(db, request) {
  const plan = request?.refundPlan;
  if (request?.refundStatus !== 'processing' || !plan
    || !plan.instanceIds.length || !plan.instanceIds.every(id => db.instances.some(row => row.id === id
      && row.status === 'deleted' && row.refundOrderId === request.id && row.userId === request.userId))) return false;
  const user = db.users.find(row => row.id === request.userId);
  const targets = plan.entries.map(line => ({ line, order: db.orders.find(row => row.id === line.orderId && row.userId === request.userId) }));
  if (!user || !Number.isSafeInteger(user.balance + plan.amount) || targets.some(({ line, order }) => !order
    || !hasWalletDebit(db, order) || (order.refundedAmount || 0) + line.amount > order.total
    || line.items.some(item => order.refundedInstanceIds?.includes(item.instanceId)))) {
    if (!request.refundNeedsReview) {
      request.refundNeedsReview = true;
      if (user) log(db, user, `订单 #${request.id} 退款入账待人工核对`, { orderId: request.id, source: 'lifecycle' });
    }
    return false;
  }
  for (const { line, order } of targets) {
    order.refundedInstanceIds = [...(order.refundedInstanceIds || []), ...line.items.map(item => item.instanceId)];
    order.refundedAmount = (order.refundedAmount || 0) + line.amount;
    order.refundedAt = now();
    if (instanceIdsOf(order).every(id => order.refundedInstanceIds.includes(id))) order.status = 'refunded';
    if (!line.amount) continue;
    user.balance += line.amount;
    const txn = addRow(db, 'transactions', { userId: user.id, amount: line.amount, balance: user.balance,
      type: '退款', note: '订单剩余有效期比例退款', orderId: order.id, actorId: user.id });
    log(db, user, `订单 #${order.id} 剩余有效期退款已入账`, { orderId: order.id, transactionId: txn.id, amount: line.amount });
  }
  request.refundStatus = 'completed';
  delete request.refundNeedsReview;
  return true;
}
