import { serviceNotices } from './service-notices.mjs';
import { addRow, log, now } from './store.mjs';
import { releaseAddressesForInstance } from './ipam.mjs';
import { deleteRemoteNatRule } from './nat-service.mjs';
import { requireLiveInstance, sameVmBinding, verifyVmBinding } from './instance-guard.mjs';
import { cancelPendingInstanceOperations, instanceBusy, withInstanceLock } from './snapshot-backup.mjs';
import { ensureManagedDiskIo } from './disk-io.mjs';
import { applyTrafficBandwidth, trafficExhausted } from './traffic-policy.mjs';
import { returnInstanceStock, returnUnpaidOrderStock, settleServiceRefund, isLegacyUpstreamInstance, refundNodeFingerprint } from './refunds.mjs';
import { upgradeUnitPrice } from './pricing.mjs';

const trafficStatuses = new Set(['active', 'running', 'stopped']);

const DAY = 86400000;

export function configuredTrafficWarnRatio() {
  const ratio = Number(process.env.LIFECYCLE_TRAFFIC_WARN_RATIO);
  return Number.isFinite(ratio) && ratio > 0 && ratio < 1 ? ratio : 0.8;
}

function dateValue(value) {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? time : null;
}

export function reconcileTrafficSuspension(instance) {
  const exhausted = trafficExhausted(instance);
  if (instance.lifecycleAction === 'suspend_traffic') {
    Object.assign(instance, { lifecycleAction: '', lifecycleActionAt: '', lifecycleError: '', lifecycleAttempts: 0,
      suspendReason: instance.status === 'suspended' ? instance.suspendReason : '' });
  }
  if (!instance.pve?.vmid || (instance.lifecycleAction && !['throttle_traffic', 'restore_traffic', 'start_traffic'].includes(instance.lifecycleAction))) return;
  const legacySuspended = instance.status === 'suspended' && instance.suspendReason === 'traffic_limit';
  const desired = legacySuspended ? 'start_traffic' : exhausted && !instance.trafficThrottledAt ? 'throttle_traffic'
    : !exhausted && (instance.trafficThrottledAt || instance.trafficBandwidthRestore) ? 'restore_traffic' : '';
  if (!trafficStatuses.has(instance.status) && !legacySuspended) return;
  if (instance.lifecycleAction !== desired) {
    Object.assign(instance, { lifecycleAction: desired, lifecycleActionAt: desired ? now() : '', lifecycleError: '', lifecycleAttempts: 0 });
  }
}

// Both purchase paths share the base quota and reset date. Only automatic purchases use the spending cap.
export function settleTrafficPackage(db, instance, user, packageGB, price, automatic) {
  const packageBytes = packageGB * 1024 ** 3;
  if (!Number.isSafeInteger(packageBytes) || packageBytes <= 0 || !Number.isSafeInteger(instance.trafficLimitBytes + packageBytes)
    || !Number.isSafeInteger(Number(instance.autoTrafficAddedBytes || 0) + packageBytes) || !(instance.trafficLimitBytes > 0)
    || !Number.isSafeInteger(price) || price < 0 || !Number.isSafeInteger(user?.balance) || user.balance < price) return null;
  user.balance -= price;
  const order = addRow(db, 'orders', {
    userId: user.id, type: '流量包订单', status: 'fulfilled', productId: instance.productId,
    product: { name: `${packageGB}GB 流量包`, traffic: packageGB, kind: instance.kind },
    quantity: 1, months: 0, total: price, payment: '钱包', instanceIds: [instance.id],
    trafficPurchase: { instanceId: instance.id, packageGB, resetAt: instance.trafficResetAt },
    createdAt: now(), deliveredAt: now(),
  });
  addRow(db, 'transactions', {
    userId: user.id, amount: -price, balance: user.balance, type: '流量包订单',
    note: `实例 #${instance.id} ${automatic ? '自动购买' : '购买'} ${packageGB}GB 流量包`, orderId: order.id, actorId: user.id,
  });
  if (!Number.isSafeInteger(Number(instance.autoTrafficAddedBytes || 0)) || !Number(instance.autoTrafficAddedBytes || 0)) {
    instance.autoTrafficBaseLimitBytes = instance.trafficLimitBytes;
  }
  instance.trafficLimitBytes += packageBytes;
  instance.autoTrafficAddedBytes = Number(instance.autoTrafficAddedBytes || 0) + packageBytes;
  if (automatic) {
    instance.trafficPurchaseSpentCents = Number(instance.trafficPurchaseSpentCents || 0) + price;
    instance.trafficPurchaseError = '';
    instance.trafficWarningAt = now();
  }
  instance.updatedAt = now();
  reconcileTrafficSuspension(instance);
  log(db, user, `实例 #${instance.id} ${automatic ? '自动购买' : '购买'} ${packageGB}GB 流量包`, { instanceId: instance.id, orderId: order.id, source: automatic ? 'lifecycle' : 'customer' });
  return order;
}

export function runLifecycle(store, opts = {}) {
  const currentTime = opts.currentTime ?? Date.now();
  const envWarn = Number(process.env.LIFECYCLE_WARNING_DAYS);
  const envGrace = Number(process.env.LIFECYCLE_GRACE_DAYS);
  const warningDays = opts.warningDays ?? (Number.isFinite(envWarn) && envWarn >= 0 ? Math.trunc(envWarn) : 7);
  const graceDays = opts.graceDays ?? (Number.isFinite(envGrace) && envGrace >= 0 ? Math.trunc(envGrace) : 7);
  const trafficWarnRatio = opts.trafficWarnRatio ?? configuredTrafficWarnRatio();
  return store.write((db) => {
    let expired = 0;
    let warned = 0;
    let trafficReset = 0;
    let expiredOrders = 0;
    let graceExpired = 0;
    let trafficWarnings = 0;
    let trafficPurchases = 0;
    for (const order of db.orders || []) {
      if (order.status !== 'unpaid' || !order.lockedUntil || Date.parse(order.lockedUntil) > currentTime) continue;
      const product = (db.products || []).find((row) => row.id === order.productId);
      if (product) returnUnpaidOrderStock(product, order);
      if (order.couponId) {
        const coupon = (db.coupons || []).find((row) => row.id === order.couponId);
        if (coupon && coupon.usedCount > 0) coupon.usedCount -= 1;
        db.couponUsages = (db.couponUsages || []).filter((row) => row.orderId !== order.id);
      }
      order.status = 'cancelled';
      if (db.orderCredentials) delete db.orderCredentials[order.id];
      order.cancelledAt = now();
      order.lockedUntil = '';
      const owner = db.users.find((user) => user.id === order.userId);
      if (owner) log(db, owner, `未支付订单 #${order.id} 超时取消`, { orderId: order.id });
      expiredOrders += 1;
    }
    for (const instance of db.instances) {
      if (instance.lifecycleAction === 'transfer_reprovision' || instanceBusy(store, instance.id, { includePending: false })) continue;
      const expires = dateValue(instance.expiresAt);
      const trafficAction = ['suspend_traffic', 'start_traffic', 'throttle_traffic', 'restore_traffic'].includes(instance.lifecycleAction);
      if (['active', 'running', 'stopped', 'suspended'].includes(instance.status) && expires !== null && expires <= currentTime && (!instance.lifecycleAction || trafficAction)) {
        instance.statusBeforeExpiry = instance.status;
        instance.status = 'expired';
        instance.expiredAt = now();
        instance.graceUntil = new Date(currentTime + graceDays * DAY).toISOString();
        instance.lifecycleAction = instance.pve?.vmid ? 'stop' : '';
        instance.lifecycleActionAt = instance.pve?.vmid ? now() : '';
        instance.updatedAt = now();
        const owner = db.users.find((user) => user.id === instance.userId);
        if (owner) log(db, owner, `实例 #${instance.id} 已到期，进入 ${graceDays} 天宽限期`, { instanceId: instance.id, orderId: instance.orderId, source: 'lifecycle' });
        expired += 1;
        continue;
      }
      if (instance.status === 'expired' && instance.expiresAt !== '' && !instance.lifecycleAction) {
        const grace = dateValue(instance.graceUntil) ?? ((dateValue(instance.expiredAt) ?? expires ?? currentTime) + graceDays * DAY);
        if (grace <= currentTime && instance.deletionLocked !== true && !isLegacyUpstreamInstance(instance) && !instance.pendingBillingChange && !instance.pendingNetworkChange) {
          instance.lifecycleAction = 'destroy';
          instance.lifecycleActionAt = now();
          instance.updatedAt = now();
          graceExpired += 1;
        }
        continue;
      }
      if (trafficStatuses.has(instance.status) && expires !== null && expires > currentTime && expires - currentTime <= warningDays * DAY && !instance.expiryWarningAt) {
        instance.expiryWarningAt = now();
        instance.updatedAt = now();
        warned += 1;
      }
      if (!trafficStatuses.has(instance.status) && !(instance.status === 'suspended' && instance.suspendReason === 'traffic_limit')) continue;
      if (instance.trafficLimitBytes == null && instance.product?.traffic != null) {
        instance.trafficLimitBytes = Number(instance.product.traffic) * 1024 ** 3;
      }
      if (instance.autoTrafficBaseLimitBytes === 0) instance.trafficLimitBytes = 0;
      let reset = dateValue(instance.trafficResetAt);
      if (reset === null && instance.trafficLimitBytes != null) {
        reset = (dateValue(instance.serviceStartedAt) ?? dateValue(instance.createdAt) ?? currentTime) + 30 * DAY;
        instance.trafficResetAt = new Date(reset).toISOString();
        instance.updatedAt = now();
      }
      if (reset !== null && reset <= currentTime) {
        instance.trafficUsedGB = 0;
        instance.trafficUsedBytes = 0;
        const purchasedTrafficBytes = Number(instance.autoTrafficAddedBytes || 0);
        if (Number.isSafeInteger(purchasedTrafficBytes) && purchasedTrafficBytes > 0) {
          const baseLimit = Number(instance.autoTrafficBaseLimitBytes);
          instance.trafficLimitBytes = Number.isSafeInteger(baseLimit)
            ? Math.max(0, baseLimit)
            : Math.max(0, Number(instance.trafficLimitBytes || 0) - purchasedTrafficBytes);
          instance.autoTrafficAddedBytes = 0;
          delete instance.autoTrafficBaseLimitBytes;
        }
        instance.trafficResetAt = new Date(currentTime + 30 * DAY).toISOString();
        instance.trafficWarningAt = '';
        instance.trafficPurchaseSpentCents = 0;
        instance.trafficPurchaseError = '';
        instance.updatedAt = now();
        trafficReset += 1;
      }
      reconcileTrafficSuspension(instance);
      const trafficLimit = Number(instance.trafficLimitBytes || 0);
      const trafficUsed = Number(instance.trafficUsedBytes || 0);
      if (trafficStatuses.has(instance.status) && trafficLimit > 0 && trafficUsed >= trafficLimit * trafficWarnRatio
        && instance.autoTrafficPurchase && Number.isSafeInteger(instance.autoTrafficPackageGB) && instance.autoTrafficPackageGB > 0
        && Number.isSafeInteger(instance.autoTrafficCycleLimitCents) && instance.autoTrafficCycleLimitCents > 0) {
        const product = (db.products || []).find(row => row.id === instance.productId) || instance.product;
        const unitPrice = upgradeUnitPrice(product, 'traffic');
        const price = unitPrice === null ? null : unitPrice * instance.autoTrafficPackageGB;
        const spent = Number(instance.trafficPurchaseSpentCents || 0);
        const user = db.users.find(row => row.id === instance.userId);
        if (spent + price <= instance.autoTrafficCycleLimitCents
          && settleTrafficPackage(db, instance, user, instance.autoTrafficPackageGB, price, true)) {
          trafficPurchases += 1;
          continue;
        }
        if (price === null) instance.trafficPurchaseError = '商品未配置流量单价，请联系管理员';
        else if (Number.isSafeInteger(price) && spent + price > instance.autoTrafficCycleLimitCents) instance.trafficPurchaseError = '已达到本周期自动购流消费上限';
        else if (user && Number.isSafeInteger(price) && user.balance < price) instance.trafficPurchaseError = '钱包余额不足';
      }
      if (trafficStatuses.has(instance.status) && instance.pve?.vmid && trafficLimit > 0 && trafficUsed >= trafficLimit && !instance.lifecycleAction) {
        reconcileTrafficSuspension(instance);
      } else if (trafficStatuses.has(instance.status) && trafficLimit > 0 && trafficUsed >= trafficLimit * trafficWarnRatio && !instance.trafficWarningAt) {
        instance.trafficWarningAt = now();
        instance.updatedAt = now();
        trafficWarnings += 1;
        const owner = db.users.find((user) => user.id === instance.userId);
        if (owner) log(db, owner, `实例 #${instance.id} 流量已达到 ${Math.round(trafficUsed / trafficLimit * 100)}%`, { instanceId: instance.id, source: 'lifecycle' });
      }
    }
    serviceNotices(db, { currentTime, warningDays, trafficWarnRatio, email: opts.email });
    return { expired, warned, trafficReset, expiredOrders, graceExpired, trafficWarnings, trafficPurchases };
  });
}

export async function collectPveTraffic(store, driver, { limit = 50 } = {}) {
  if (!driver) return { checked: 0, updated: 0, errors: 0 };
  const driverFor = typeof driver === 'function' ? driver : () => driver;
  const state = store.read();
  const targets = state.instances.filter(instance => trafficStatuses.has(instance.status) && instance.pve?.vmid && !instance.lifecycleAction && !isLegacyUpstreamInstance(instance))
    .sort((a, b) => String(a.trafficAttemptAt || '').localeCompare(String(b.trafficAttemptAt || '')) || a.id - b.id)
    .slice(0, limit);
  let updated = 0;
  let errors = 0;
  for (const target of targets) {
    try {
      await withInstanceLock(store, target.id, async () => {
        const db = store.read();
        const instance = requireLiveInstance(db.instances.find(row => row.id === target.id));
        if (!sameVmBinding(instance, target)) return;
        store.write(next => { next.instances.find(row => row.id === instance.id).trafficAttemptAt = now(); });
        const instanceDriver = driverFor(instance);
        if (!instanceDriver) throw new Error('实例驱动未配置');
        await verifyVmBinding(db, instance, instanceDriver);
        const status = await instanceDriver.status(instance.pve.vmid);
        const rawIn = Number(status?.netin);
        const rawOut = Number(status?.netout);
        if (!Number.isSafeInteger(rawIn) || !Number.isSafeInteger(rawOut) || rawIn < 0 || rawOut < 0) throw new Error('节点未提供有效的流量计数');
        store.write(next => {
          const current = next.instances.find(row => row.id === instance.id);
          if (!sameVmBinding(instance, current) || !trafficStatuses.has(current.status) || current.lifecycleAction) return;
          const lastIn = Number(current.lastRawIn || 0);
          const lastOut = Number(current.lastRawOut || 0);
          const deltaIn = rawIn >= lastIn ? rawIn - lastIn : rawIn;
          const deltaOut = rawOut >= lastOut ? rawOut - lastOut : rawOut;
          current.trafficUsedBytes = Number(current.trafficUsedBytes || 0) + deltaIn + deltaOut;
          current.trafficUsedGB = current.trafficUsedBytes / 1024 ** 3;
          current.lastRawIn = rawIn;
          current.lastRawOut = rawOut;
          current.updatedAt = now();
          updated += 1;
        });
      }, { includePending: false });
    } catch (error) {
      if (error.code !== 'INSTANCE_BUSY') errors += 1;
    }
  }
  return { checked: targets.length, updated, errors };
}

function recordLifecycleFailure(store, candidate, error) {
  if (error.code === 'INSTANCE_BUSY') return;
  store.write(db => {
    const row = db.instances.find(item => item.id === candidate.id);
    if (row?.lifecycleAction !== candidate.lifecycleAction || row.lifecycleActionAt !== candidate.lifecycleActionAt) return;
    row.lifecycleError = String(error.message || error).slice(0, 1000);
    row.lifecycleAttempts = Number(row.lifecycleAttempts || 0) + 1;
    row.updatedAt = now();
    const owner = db.users.find(user => user.id === row.userId);
    if (owner) log(db, owner, `实例 #${row.id} 生命周期任务失败：${row.lifecycleError}`, { instanceId: row.id, source: 'lifecycle' });
  });
}

async function inspectRefundTarget(db, instance, order, driverFor) {
  if (order?.refundStatus !== 'processing' || order.id !== instance?.refundOrderId || order.userId !== instance.userId
    || !order.refundPlan?.instanceIds.includes(instance.id) || !instance.pve?.identity
    || instance.lifecycleAction !== 'refund_destroy' || isLegacyUpstreamInstance(instance) || instance.deletionLocked === true
    || instance.pendingBillingChange || instance.pendingNetworkChange) {
    throw new Error('退款目标的申请、身份或配置变更需要人工核对');
  }
  const driver = driverFor?.(instance);
  const vmid = instance.pve.vmid;
  if (!vmid || !driver || typeof driver.status !== 'function' || typeof driver.stop !== 'function'
    || typeof driver.destroy !== 'function') throw new Error('节点驱动无法确认退款目标');
  if (instance.refundNodeFingerprint !== refundNodeFingerprint(driver)) {
    throw new Error('退款目标节点的连接配置已变化，请核对原节点');
  }
  const exists = await verifyVmBinding(db, instance, driver, { allowMissing: true });
  if (!exists) await driver.confirmVmAbsent?.(vmid);
  return { driver, vmid, exists };
}

async function ensureRefundTargetStopped({ driver, vmid, exists }) {
  if (!exists || (await driver.status(vmid))?.status === 'stopped') return;
  await driver.stop(vmid);
  if ((await driver.status(vmid))?.status !== 'stopped') throw new Error('节点尚未确认实例停机');
}

export async function processLifecycleActions(store, { driverFor, ikuaiFor = null, cleanupBackups = null, revokeConsole = null } = {}) {
  const state = store.read();
  const actions = state.instances.filter(instance => instance.lifecycleAction && instance.lifecycleAction !== 'transfer_reprovision')
    .sort((a, b) => Number(b.lifecycleAction === 'refund_destroy') - Number(a.lifecycleAction === 'refund_destroy')
      || (a.lifecycleAction === 'refund_destroy' ? a.id - b.id : 0));
  const results = [];
  const blockedRefundInstances = new Set();
  const refundRequests = state.orders.filter(order => order.refundStatus === 'processing' && order.refundPlan?.instanceIds?.length);
  for (const request of refundRequests) {
    let failed = false;
    const ids = request.refundPlan.instanceIds;
    for (let offset = 0; offset < ids.length; offset += 4) {
      const statuses = await Promise.all(ids.slice(offset, offset + 4).map(async id => {
        const candidate = store.read().instances.find(row => row.id === id);
        if (candidate?.status === 'deleted' && candidate.refundOrderId === request.id && candidate.userId === request.userId) return true;
        try {
          await withInstanceLock(store, id, async () => {
            const db = store.read();
            const instance = db.instances.find(row => row.id === id);
            const order = db.orders.find(row => row.id === request.id);
            const target = await inspectRefundTarget(db, instance, order, driverFor);
            await ensureRefundTargetStopped(target);
            revokeConsole?.(id);
          }, { includePending: false });
          return true;
        } catch (error) {
          if (candidate?.lifecycleAction === 'refund_destroy') recordLifecycleFailure(store, candidate, error);
          results.push({ instanceId: id, action: 'refund_destroy', status: 'failed', error: error.message });
          return false;
        }
      }));
      if (statuses.includes(false)) failed = true;
    }
    if (failed) for (const id of ids) blockedRefundInstances.add(id);
  }
  for (const candidate of actions) {
    const action = candidate.lifecycleAction;
    if (action === 'refund_destroy' && blockedRefundInstances.has(candidate.id)) continue;
    try {
      await withInstanceLock(store, candidate.id, async () => {
        const db = store.read();
        const instance = db.instances.find(row => row.id === candidate.id);
        if (instance?.lifecycleAction !== action || instance.lifecycleActionAt !== candidate.lifecycleActionAt) return;
        if (['suspend_traffic', 'throttle_traffic', 'restore_traffic', 'start_traffic'].includes(action)) {
          store.write(next => reconcileTrafficSuspension(next.instances.find(row => row.id === instance.id)));
          if (store.read().instances.find(row => row.id === instance.id)?.lifecycleAction !== action) return;
        }
        const refunding = action === 'refund_destroy';
        if (!refunding && (isLegacyUpstreamInstance(instance) || (action === 'destroy' && instance.deletionLocked === true))) {
          store.write(next => {
            const row = next.instances.find(item => item.id === instance.id);
            Object.assign(row, { lifecycleAction: '', lifecycleActionAt: '', lifecycleError: '', lifecycleAttempts: 0, updatedAt: now() });
          });
          return;
        }
        const vmid = instance.pve?.vmid;
        const driver = refunding ? null : driverFor?.(instance);
        if (!refunding && vmid && !driver) throw new Error('实例所属驱动未配置');
        const vmExists = !refunding && vmid && await verifyVmBinding(db, instance, driver, { allowMissing: action === 'destroy' || action === 'stop' });
        if (action === 'stop') {
          if (vmExists && typeof driver.stop !== 'function') throw new Error('实例所属驱动不支持停机');
          if (vmExists && (typeof driver.status !== 'function' || (await driver.status(vmid))?.status !== 'stopped')) await driver.stop(vmid);
          revokeConsole?.(instance.id);
          store.write((db) => {
            const row = db.instances.find((item) => item.id === instance.id);
            if (!row) return;
            row.status = 'expired';
            row.lifecycleAction = '';
            row.lifecycleActionAt = '';
            row.lifecycleError = '';
            row.lifecycleAttempts = 0;
            row.stoppedAt = now();
            row.updatedAt = now();
            const owner = db.users.find((user) => user.id === row.userId);
            if (owner) log(db, owner, `实例 #${row.id} 已自动停机`, { instanceId: row.id, source: 'lifecycle' });
          });
          results.push({ instanceId: instance.id, action, status: 'completed' });
        } else if (action === 'throttle_traffic' || action === 'restore_traffic' || action === 'start_traffic') {
          const exhausted = trafficExhausted(instance);
          await applyTrafficBandwidth(store, instance, driver, vmExists);
          if (action === 'start_traffic') {
            if (!vmExists || typeof driver.start !== 'function') throw new Error('实例所属驱动不支持开机');
            const io = await ensureManagedDiskIo(driver, instance);
            if (typeof driver.status !== 'function' || (await driver.status(vmid))?.status !== 'running') await driver.start(vmid);
            if (io?.status === 'pending') await ensureManagedDiskIo(driver, instance, { requireApplied: true });
          }
          store.write((db) => {
            const row = db.instances.find((item) => item.id === instance.id);
            if (!row) return;
            if (action === 'start_traffic') { row.status = 'active'; row.startedAt = now(); }
            row.trafficThrottledAt = exhausted ? now() : '';
            if (!exhausted) delete row.trafficBandwidthRestore;
            row.lifecycleAction = '';
            row.lifecycleActionAt = '';
            row.lifecycleError = '';
            row.lifecycleAttempts = 0;
            row.suspendReason = '';
            row.updatedAt = now();
            const owner = db.users.find((user) => user.id === row.userId);
            if (owner) log(db, owner, `实例 #${row.id} ${exhausted ? '流量已用尽，对外带宽合计限制为 5 Mbps' : '流量额度已恢复，恢复原带宽配置'}`, { instanceId: row.id, source: 'lifecycle' });
          });
          results.push({ instanceId: instance.id, action, status: 'completed' });
        } else if (action === 'destroy' || refunding) {
          if (instance.pendingBillingChange || instance.pendingNetworkChange) throw new Error('配置变更结果待核对，未执行自动销毁');
          revokeConsole?.(instance.id);
          for (const rule of db.natRules.filter(row => row.instanceId === instance.id)) {
            await deleteRemoteNatRule(ikuaiFor?.(rule.nodeId), rule);
            store.write(next => { next.natRules = next.natRules.filter(item => item.id !== rule.id); });
            await store.persist?.();
          }
          const cleanupResult = await cleanupBackups?.(instance.id, refunding ? 'refund_destroy' : 'lifecycle_destroy');
          if (cleanupResult?.errors?.length) throw new Error(cleanupResult.errors.map(item => item.message).join('；'));
          if (refunding) {
            const current = store.read();
            const row = current.instances.find(item => item.id === instance.id);
            const order = current.orders.find(item => item.id === instance.refundOrderId);
            const target = await inspectRefundTarget(current, row, order, driverFor);
            if (target.exists) {
              await ensureRefundTargetStopped(target);
              await target.driver.destroy(target.vmid);
              if (await verifyVmBinding(store.read(), row, target.driver, { allowMissing: true })) {
                throw new Error('节点的虚拟机仍存在，退款暂未入账');
              }
              await target.driver.confirmVmAbsent?.(target.vmid);
            }
          } else if (vmExists) {
            if (typeof driver.destroy !== 'function') throw new Error('实例所属驱动不支持销毁');
            await driver.destroy(vmid);
          }
          store.write((db) => {
            const row = db.instances.find((item) => item.id === instance.id);
            if (!row) return;
            row.status = 'deleted';
            row.deletedAt = now();
            row.lifecycleAction = '';
            row.lifecycleActionAt = '';
            row.lifecycleError = '';
            row.lifecycleAttempts = 0;
            row.updatedAt = now();
            row.backupCleanupError = '';
            row.backupCleanupAt = '';
            cancelPendingInstanceOperations(db, instance.id);
            db.natRules = db.natRules.filter((rule) => rule.instanceId !== instance.id);
            db.instanceSnapshots = (db.instanceSnapshots || []).filter((snapshot) => snapshot.instanceId !== instance.id);
            releaseAddressesForInstance(db, instance.id);
            returnInstanceStock(db, row);
            if (refunding) {
              delete row.refundNodeFingerprint;
              for (const request of [...db.transfers, ...db.ipChanges]) {
                if (request.instanceId === row.id && request.status === 'pending') {
                  Object.assign(request, { status: 'cancelled', processedAt: now() });
                }
              }
              settleServiceRefund(db, db.orders.find(order => order.id === row.refundOrderId));
            }
            const owner = db.users.find((user) => user.id === row.userId);
            if (owner) {
              log(db, owner, `实例 #${row.id} ${refunding ? '退款终止服务' : '宽限期结束'}，已自动销毁并释放 IP`, { instanceId: row.id, source: 'lifecycle' });
            }
          });
          if (refunding) await store.persist?.();
          results.push({ instanceId: instance.id, action, status: 'completed' });
        }
      }, { includePending: false });
    } catch (error) {
      if (error.code === 'INSTANCE_BUSY') continue;
      recordLifecycleFailure(store, candidate, error);
      results.push({ instanceId: candidate.id, action, status: 'failed', error: error.message });
    }
  }
  const final = store.read();
  const ready = final.orders.filter(order => order.refundStatus === 'processing' && order.refundPlan?.instanceIds?.length
    && order.refundPlan.instanceIds.every(id => final.instances.some(row => row.id === id && row.status === 'deleted'
      && row.refundOrderId === order.id && row.userId === order.userId)));
  if (ready.length) {
    store.write(db => {
      for (const { id } of ready) settleServiceRefund(db, db.orders.find(order => order.id === id));
    });
  }
  await store.persist?.();
  return results;
}


