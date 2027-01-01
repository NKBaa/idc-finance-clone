import { isIP } from 'node:net';
import { configuration, hasLegacyDdosCharge, normalizeOptions, normalizePricing, normalizeDdosProtectionLevel, optionPrice, legacyDdosRefundError, upgradeUnitPrice } from './pricing.mjs';
import { nicAllocationProblem, NIC_BANDWIDTH_MAX_MBPS } from '../public/nic-allocation.js';
import { proratedAddonCents, systemDiskQuote } from '../public/disk-pricing.js';
import { createHash } from 'node:crypto';
import { ipv6RemovalBilling, renewalIpv6MonthlyCents } from './ipv6-billing.mjs';
import { createEpay, notifyPath, parseEpayMoney } from './epay.mjs';
import { autoRenewDaysBefore, autoRenewEnabled } from './auto-renew.mjs';
import { createEmailService, mailbox } from './email.mjs';
import { emailSummary, enqueueEmail } from './email-outbox.mjs';
import { createEmailVerifier } from './email-verification.mjs';
import { createLoginEmailVerifier, loginEmailEnabled } from './login-email-verification.mjs';
import { normalizeComputeNode, normalizeIkuaiEndpoint, publicComputeNode, createNodeDriver, createIkuaiClient, nodeBandwidthLimit, resolvePveImageSource, resolveInstanceNode as instanceNodeFor } from './node-management.mjs';
import { MODERN_VM_PREFERENCES } from './vm-preferences.mjs';
import { isNetworkInterfaceName, networkInterfaceTotals, nodeBandwidthSummary, nodeNetworkIdentity, readNodeNetwork } from './node-network-metrics.mjs';
import { bindNodeTemplate, unbindNodeTemplate, removeNodeTemplateBindings, selectNodeRescueIso, DEFAULT_GITHUB_TEMPLATE_REPO, gatewayImageComponent, importGitHubTemplate, inspectNodeComponents, installNodeComponent, listGitHubTemplates, runNodeMaintenance } from './node-components.mjs';
import { deleteNodeImage, isActiveNodeDownload, listNodeImages, NODE_DOWNLOAD_TYPES, parseNodeImageDownload, requireNodeImageTarget } from './node-images.mjs';
import { checkGatewayRemoval, confirmGatewayAbsent, gatewayAgentVersion, gatewayComponent, gatewayNetwork, gatewayNetworkChoices, gatewayReleaseTarget, productionGatewayNetwork, productionGatewayResources, recoverGateway, releaseGatewayAddress } from './web-gateway.mjs';
import { websiteAgent } from './website-agent.mjs';
import { registerWebsiteRoutes, resolveWebsiteLimit } from './website-routes.mjs';
import { detectedPveNetworkMode, extractPveVmSpecs, hasNodeMetrics, hasPveSerialConsole, pveBandwidthNicSlots, pveNetworkInterfaces, pveNicBandwidthPatch, pvePlanBandwidthPatch, pveVmDisks } from './compute/pve-driver.mjs';
import { normalizeIpEntry, parseIpRanges, normalizeNatRule, allocateAddress, canonicalIpAddress, isAddressAvailable, isPublicIpv4, releaseAddress, releaseAddressesForInstance } from './ipam.mjs';
import { normalizeCoupon, couponAvailable } from './coupons.mjs';
import { addPendingJob, enqueueJob, runJobs, wakeJobWorkers } from './jobs.mjs';
import { clearLogHistory, LOG_CLEANUP_CATEGORIES, LOG_RETENTION_DAY, previewLogCleanup } from './log-cleanup.mjs';
import { activeProvisionJobs, addPveProvisionJobs, automaticProvisionEnabled, isProvisionJob, orderHasProvisionResources, provisionResourceNeedsReview, pveProvisionNeedsReview, resolveProvisionNode, queueAutomaticProvision, nodeBandwidthError } from './provisioning.mjs';
import { WINDOWS_RELEASE_MIN_DISK_GIB, registeredMultipartAsset, guestFamily, guestUsername, validWindowsPassword } from './windows-release-templates.mjs';
import { runMultipartTemplate } from './multipart-template-import.mjs';
import { approvedCloudTemplates, cacheKeyFor, canDownloadTemplate, clearTemplateCacheForVm, cloudBindingName, confirmedTemplate, hasDeliverySource, imageKey, importedTemplateName, matchesTemplateNodeScope, nodeCloudBinding, nodeProductTemplates, orderTemplateProgress, prepareDeliveryTemplate, rememberTemplateCatalog, resolveDeliveryTemplate, templateJobInUse, templateNodeScope, verifiedReleaseAsset, verifiedTemplateCache } from './template-delivery.mjs';
import { generateTotpSecret, verifyTotp, totpUri } from './totp.mjs';
import { realnameView, registerIdentityRoutes } from './identity-routes.mjs';
import { normalizeNetworkBinding, resolveNodeNetwork } from './network-bindings.mjs';
import { createNatMapping, NAT_SYNC_JOB, natPortInUse, natRulesOverlap, normalizeImportedDnat, queueInstanceNat, removeNatMapping, resolveNatRuleLimit, sameNatRouter, syncInstanceNat } from './nat-service.mjs';
import { configuredTrafficWarnRatio, reconcileTrafficSuspension, settleTrafficPackage } from './lifecycle.mjs';
import { trafficExhausted, trafficNicLimits } from './traffic-policy.mjs';
import { nodeCapacity, canFitNode } from './capacity.mjs';
import { addRow, addUser, asUser, DEFAULT_BRANDING, hashPassword, INITIAL_ADMIN_PASSWORD, INITIAL_ADMIN_USERNAME, log, normalizeBranding, normalizeUsername, now, secret, verifyPassword } from './store.mjs';
import { adminAuthSettingsView, buildOAuthAuthorizeUrl, DEFAULT_AUTH_SETTINGS, exchangeOAuthUser, findOrCreateOAuthUser, normalizeAuthSettings, OAUTH_PROVIDERS, publicAuthOptions, validateRegistrationPolicy, verifyTurnstileToken } from './auth-settings.mjs';
import { adminBillingSettingsView, billingDiscountForAmount, DEFAULT_BILLING_SETTINGS, normalizeBillingSettings, publicRechargeOptions } from './billing-settings.mjs';
import { adminLlmSettingsView, DEFAULT_LLM_SETTINGS, executeAssistantActions, normalizeLlmSettings, runLlmAssistantChat, testLlmConnection } from './llm-assistant.mjs';
import { registerBackupRoutes } from './backup-routes.mjs';
import { assignableOwner, isAdminVmAddressReserved, publicAdminVmJob, registerAdminVmCreationRoutes, releaseAdminVmAddresses, VM_CREATE_JOB } from './admin-vm-creation.mjs';
import { cancelPendingInstanceOperations, cleanupInstanceBackups, instanceBusy, resolveBackupLimit, resolveSnapshotLimit, withInstanceLock } from './snapshot-backup.mjs';
import { appendVmIdentity, matchesVmIdentity, requireLiveInstance, verifyVmBinding, vmIdentityDescription } from './instance-guard.mjs';
import { directPveEnabled } from './pve-direct.mjs';
import { diskIoConfigMatches, ensureManagedDiskIo, instanceDiskIoDefault, instanceDiskIoLimits, nicBandwidthLimits, normalizeDiskIoLimits, pveDataDisks, pveDiskParts, pveNicSlots, readPveNicBandwidth, UNLIMITED_DISK_IO } from './disk-io.mjs';
import { BILLING_MONTH, calculateServiceRefund, hasWalletDebit, isLegacyUpstreamOrder, isLegacyUpstreamProduct, isLegacyUpstreamInstance, refundNodeFingerprint, returnInstanceStock, returnUnpaidOrderStock } from './refunds.mjs';
import { createLoginGuard, loginPolicy } from './login-guard.mjs';
import { buildReconcileReport, beijingDay, beijingDayStart, saveReconcileReport } from './daily-reconcile.mjs';
import { INSTANCE_TRANSFER_JOB, TRANSFER_LIFECYCLE, assertTransferEligible, canConfirmTransfer, publicTransfer, queueInstanceTransfer, transferBlocker, transferBlocksNode, transferReservesVm } from './instance-transfer.mjs';

const DAY = 86400000;
const MONTH = BILLING_MONTH;
const CATEGORIES = ['售前咨询', '技术支持', '订单财务', '服务投诉'];
const TICKET_SLA_HOURS = { low: 24, normal: 8, high: 2, urgent: 0.5 };
const ticketSlaDue = (priority, from = Date.now()) => new Date(from + (TICKET_SLA_HOURS[priority] ?? TICKET_SLA_HOURS.normal) * 3600000).toISOString();
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const invalid = (field, message = `字段 ${field} 无效`) => {
  throw Object.assign(fail(400, 'INVALID_INPUT', message), { field });
};
const notFound = () => { throw fail(404, 'NOT_FOUND', '记录不存在'); };
const forbidden = () => { throw fail(403, 'FORBIDDEN', '没有操作权限'); };
const conflict = (message, field) => { throw Object.assign(fail(409, 'CONFLICT', message), { field }); };
const text = (value, field, min = 1, max = 120) => {
  if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max) invalid(field);
  return value.trim();
};
const integer = (value, field, min = 0, max = 100000000) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid(field);
  return value;
};
const choose = (value, field, values) => values.includes(value) ? value : invalid(field);
// 与 integer 相同，但允许小数；用于以核心为单位的取值，最多两位小数。
const decimal = (value, field, min = 0, max, digits = 2) => {
  const number = Number(value);
  if (value === "" || value === null || value === undefined || typeof value === "boolean" || !Number.isFinite(number)
    || number < min || number > max || Number(number.toFixed(digits)) !== number) invalid(field);
  return number;
};
const optionalLimit = (value, field, max = 1000) => value == null || value === '' ? null : integer(Number(value), field, 0, max);
const securityPort = value => {
  const port = String(value ?? '').trim();
  if (!port) return '';
  if (!/^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/.test(port)) invalid('port');
  for (const item of port.split(',')) {
    const [start, end] = item.split('-').map(Number);
    if (start < 1 || start > 65535 || (end !== undefined && (end < start || end > 65535))) invalid('port');
  }
  return port;
};
const securitySource = value => {
  const source = text(value, 'source', 1, 80);
  if (['any', '*'].includes(source)) return source;
  const [address, prefix, extra] = source.split('/');
  if (extra !== undefined || !isIP(address)) invalid('source');
  if (prefix !== undefined && (!/^\d+$/.test(prefix) || Number(prefix) < 0 || Number(prefix) > (isIP(address) === 6 ? 128 : 32))) invalid('source');
  return source;
};
const address = value => {
  const result = text(value, 'email', 3, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) invalid('email');
  return result;
};
const validPasswordLength = value => typeof value === 'string' && value.length >= 12 && value.length <= 128;
const password = value => {
  if (!validPasswordLength(value)) invalid('password');
  return value;
};
function assignableUsername(db, value, ownId) {
  const username = normalizeUsername(value);
  if (!username) invalid('username');
  if (db.users.some(user => user.id === ownId && user.username === username)) return username;
  if (username === INITIAL_ADMIN_USERNAME || db.users.some(user => user.username === username)) conflict('用户名已被使用');
  return username;
}
const ownerRows = (db, table, user) => db[table].filter(row => row.userId === user.id);
function get(db, table, id, userId) {
  const row = db[table].find(item => item.id === id && (userId === undefined || item.userId === userId));
  if (!row) notFound();
  if (table === 'instances' && row.status === 'unclaimed' && userId !== undefined) notFound();
  return row;
}
function remove(db, table, id, userId) {
  const row = get(db, table, id, userId);
  db[table].splice(db[table].indexOf(row), 1);
  return { id };
}
function money(db, user, amount, type, note, orderId = null, actorId = user.id) {
  if (user.balance + amount < 0) throw fail(409, 'INSUFFICIENT_FUNDS', '钱包余额不足');
  if (!Number.isSafeInteger(user.balance + amount)) conflict('钱包余额超出支持范围');
  user.balance += amount;
  return addRow(db, 'transactions', { userId: user.id, amount, balance: user.balance, type, note, orderId, actorId });
}
function productInput(body, old = {}) {
  const value = { ...old, ...body };
  if (body.providerId || body.providerProductCode) conflict('上游供应商接入已移除');
  if (isLegacyUpstreamProduct(old) && value.active !== false) conflict('历史上游商品仅可下架');
  const billingMode = choose(value.billingMode ?? 'fixed', 'billingMode', ['fixed', 'dynamic']);
  if (billingMode === 'dynamic' && value.kind !== 'cloud') invalid('billingMode');
  const addonSource = value.addonPrices && typeof value.addonPrices === 'object' && !Array.isArray(value.addonPrices) ? value.addonPrices : {};
  const upgradeSource = { ...old.upgradeUnitPrices, ...(body.upgradeUnitPrices || {}) };
  const product = {
    billingMode, resources: normalizePricing(value.resources, billingMode, integer, invalid),
    autoProvision: value.autoProvision == null || value.autoProvision === '' ? null : choose(value.autoProvision, 'autoProvision', [true, false]),
    upgradeUnitPrices: Object.fromEntries(['cpu', 'memory', 'bandwidth', 'traffic', 'unlimitedTraffic'].map((key) =>
      [key, optionalLimit(upgradeSource[key], `upgradeUnitPrices.${key}`, 100000000)])),
    addonPrices: {
      dataDisk: integer(addonSource.dataDisk ?? 0, 'addonPrices.dataDisk', 0),
      ipv4: integer(addonSource.ipv4 ?? 0, 'addonPrices.ipv4', 0),
      ipv6: integer(addonSource.ipv6 ?? 0, 'addonPrices.ipv6', 0),
    },
    ddosProtectionLevel: normalizeDdosProtectionLevel(value.ddosProtectionLevel, integer, invalid),
    nodeId: value.nodeId == null || value.nodeId === '' ? null : text(value.nodeId, 'nodeId', 1, 64).toLowerCase(),
    networkMode: value.networkMode == null || value.networkMode === '' ? 'nat' : choose(value.networkMode, 'networkMode', ['nat', 'dedicated']),
    allowDedicatedSwitch: choose(value.allowDedicatedSwitch ?? false, 'allowDedicatedSwitch', [true, false]),
    maxNatRules: optionalLimit(value.maxNatRules, 'maxNatRules'),
    maxWebsites: optionalLimit(value.maxWebsites, 'maxWebsites'),
    maxSnapshots: optionalLimit(value.maxSnapshots, 'maxSnapshots'),
    maxBackups: optionalLimit(value.maxBackups, 'maxBackups'),
    diskIoLimits: normalizeDiskIoLimits(value.diskIoLimits),
    name: text(value.name, 'name'), kind: choose(value.kind, 'kind', ['cloud', 'dedicated']),
    region: text(value.region, 'region', 1, 40), family: text(value.family, 'family', 1, 40),
    cpuVendor: value.cpuVendor == null ? '' : choose(value.cpuVendor, 'cpuVendor', ['', 'AMD', 'Intel', 'Other']),
    cpuModel: text(value.cpuModel ?? '', 'cpuModel', 0, 120),
    cpuFrequency: text(value.cpuFrequency ?? '', 'cpuFrequency', 0, 40), deliveryTime: text(value.deliveryTime ?? '', 'deliveryTime', 0, 40),
    ssd: integer(value.ssd ?? 0, 'ssd', 0, 1048576), hdd: integer(value.hdd ?? 0, 'hdd', 0, 1048576),
    description: text(value.description ?? '', 'description', 0, 1000), monthlyPrice: integer(value.monthlyPrice, 'monthlyPrice', 1),
    stock: integer(value.stock, 'stock', 0, 100000), cpu: integer(value.cpu, 'cpu', 1, 1024), memory: integer(value.memory, 'memory', 1, 1048576),
    disk: integer(value.disk, 'disk', 1, 1048576),
    bandwidth: integer(value.bandwidth, 'bandwidth', 1, 1000000),
    traffic: integer(value.traffic, 'traffic'),
    images: Array.isArray(value.images) && value.images.length > 0 && value.images.length <= 30 ? [...new Set(value.images.map(item => text(item, 'images', 1, 80)))] : invalid('images'),
    active: choose(value.active ?? false, 'active', [true, false])
  };
  for (const [key, limit] of Object.entries(resourceSafetyCaps())) {
    const max = product.resources?.[key]?.max;
    if (!limit) continue;
    if (product[key] > limit && product[key] !== old[key]) throw Object.assign(resourceCapError(key, limit), { field: key });
    if (max > limit && max !== old.resources?.[key]?.max) throw Object.assign(resourceCapError(key, limit), { field: `${key}.max` });
  }
  configuration(product, null, integer, invalid);
  if (billingMode === 'dynamic') configuration(product, Object.fromEntries(Object.entries(product.resources).map(([key, rule]) => [key, rule.max])), integer, invalid);
  return product;
}
function assertProductNodeBandwidth(db, product, previous = {}) {
  if (!product.nodeId || isLegacyUpstreamProduct(product)) return;
  const node = (db.computeNodes || []).find(row => row.id === product.nodeId);
  const configuredMax = product.resources?.bandwidth?.max ?? product.bandwidth;
  const previousMax = previous.resources?.bandwidth?.max ?? previous.bandwidth;
  if (product.nodeId === previous.nodeId && !previous.providerId && configuredMax === previousMax && product.bandwidth === previous.bandwidth) return;
  const bandwidthError = nodeBandwidthError(node, configuredMax);
  if (bandwidthError) throw Object.assign(bandwidthError, { field: product.resources ? 'bandwidth.max' : 'bandwidth' });
}
function assertProductResourceLimits(db, product, previous = null, importIndex = null) {
  if (product.kind !== 'cloud' || !product.active) return;
  if (previous?.active && previous.kind === product.kind && (previous.networkMode || 'nat') === product.networkMode
    && (previous.nodeId || null) === product.nodeId && ['maxNatRules', 'maxSnapshots', 'maxBackups']
      .every(key => (previous[key] ?? null) === product[key])) return;
  const node = (db.computeNodes || []).find(row => row.id === product.nodeId);
  const source = { product };
  const checks = [
    ...(product.networkMode === 'nat' ? [
      ['maxNatRules', resolveNatRuleLimit(source, node), '商品上架前请在商品或计算节点中设置 NAT 端口映射上限'],
    ] : []),
    ['maxSnapshots', resolveSnapshotLimit(node, source), '商品上架前请在商品或计算节点中设置快照上限'],
    ['maxBackups', resolveBackupLimit(node, source), '商品上架前请在商品或计算节点中设置备份上限'],
  ];
  const missing = checks.find(([, limit]) => limit === null);
  if (!missing) return;
  const [field, , message] = missing;
  const detail = importIndex === null ? message : `第 ${importIndex + 1} 项：${message}`;
  throw Object.assign(fail(409, 'PRODUCT_RESOURCE_LIMIT_REQUIRED', detail), { field });
}
function assertProductStock(db, product, productId) {
  const orders = db.orders.filter(order => order.productId === productId && order.type === '新订单'
    && ['unpaid', 'pending', 'provisioning'].includes(order.status));
  const reservedUnits = orders.reduce((total, order) => total + order.quantity, 0);
  if (product.stock + reservedUnits > 100000) conflict('现有待处理订单的库存预留会使退款库存超过上限');
  const reserved = {};
  for (const order of orders) {
    for (const [key, amount] of Object.entries(order.resourceReservation ?? {})) {
      if (product.resources?.[key]?.stock == null) conflict('存在待交付订单，不能取消已预留的资源库存限制');
      reserved[key] = (reserved[key] ?? 0) + amount;
    }
  }
  for (const [key, amount] of Object.entries(reserved)) {
    if (!Number.isSafeInteger(product.resources[key].stock + amount)) conflict('可用资源库存与待交付预留之和超出范围');
  }
}
function productImage(product, value) {
  const selected = typeof value === 'string' && product.images.find(image => imageKey(image) === imageKey(value));
  return selected || choose(value, 'image', product.images);
}
function quote(db, body) {
  const product = get(db, 'products', integer(body.productId, 'productId'));
  if (!product.active || isLegacyUpstreamProduct(product)) notFound();
  const months = integer(body.months, 'months', 1, 36);
  const quantity = integer(body.quantity, 'quantity', 1, 20);
  const { config, monthlyPrice: baseMonthlyPrice, reservedResources } = configuration(product, body.config, integer, invalid);
  for (const [key, limit] of Object.entries(resourceSafetyCaps())) {
    if (limit && config[key] > limit) throw resourceCapError(key, limit);
  }
  if (product.nodeId) {
    const node = (db.computeNodes || []).find(row => row.id === product.nodeId);
    const bandwidthError = nodeBandwidthError(node, config.bandwidth);
    if (bandwidthError) throw bandwidthError;
  }
  const options = normalizeOptions(body.options, integer, invalid, product.ddosProtectionLevel);
  if (options.dataDisk) {
    const node = localCheckoutNode(db, product, body.image ?? product.images?.[0]);
    if (!node) throw fail(409, 'DATA_DISK_UNSUPPORTED', '所选商品镜像尚不支持购买附加数据盘');
    if (!canFitNode(db, node.id, { cpu: config.cpu * quantity, memoryMB: config.memory * 1024 * quantity, diskGB: config.disk * quantity, dataDiskGB: options.dataDisk * quantity })) {
      throw fail(409, 'NODE_CAPACITY_INSUFFICIENT', '节点剩余容量不足，请减少数据盘容量或购买数量');
    }
  }
  if ((product.networkMode || 'nat') === 'nat' && options.ipv4 > 1) {
    throw fail(400, 'NAT_IPV4_ADDON_UNSUPPORTED', 'NAT 模式下不支持增购独立 IPv4 地址');
  }
  if (options.ipv4 > 1 || options.ipv6 > 1) {
    throw fail(400, 'MULTIPLE_IPS_UNSUPPORTED', '当前模板每台实例只支持一个 IPv4 和一个 IPv6');
  }
  if (options.ipv6 && product.nodeId && resolveNodeNetwork(db, product.nodeId, product.networkMode || 'nat').ipv6Mode !== 'pool') {
    throw fail(409, 'IPV6_NOT_CONFIGURED', '当前节点未启用独立 IPv6 地址库');
  }
  const { monthly: optionMonthlyPrice, discountRate: legacyDiscountRate } = optionPrice(product, options, invalid);
  const beforeDiscount = baseMonthlyPrice + optionMonthlyPrice;
  let discount = Math.trunc(beforeDiscount * legacyDiscountRate / 100);
  let couponId = null;
  if (options.discountCode) {
    const coupon = (db.coupons || []).find((row) => row.code === options.discountCode);
    if (coupon) {
      if (!couponAvailable(coupon, { amount: beforeDiscount })) throw fail(400, 'COUPON_INVALID', '优惠码无效、已过期或未达到最低消费');
      couponId = coupon.id;
      discount = coupon.discountType === 'percent'
        ? Math.trunc(beforeDiscount * coupon.discountValue / 100)
        : Math.min(beforeDiscount, coupon.discountValue);
    } else if (!legacyDiscountRate) {
      throw fail(400, 'COUPON_INVALID', '优惠码无效');
    }
  }
  const monthlyPrice = beforeDiscount - discount;
  const image = body.image === undefined ? null : productImage(product, body.image);
  const selection = image && validateCheckoutTemplate(db, product, image, { quantity, diskGB: config.disk });
  const resourceReservation = Object.fromEntries(Object.entries(reservedResources).map(([key, amount]) => [key, amount * quantity]));
  const available = product.stock >= quantity && Object.entries(resourceReservation).every(([key, amount]) => product.resources[key].stock >= amount);
  const total = monthlyPrice * months * quantity;
  if (!Number.isSafeInteger(total) || total <= 0) invalid('total');
  const quoteKey = createHash('sha256').update(JSON.stringify([product.id, product.name, product.kind, product.region, product.family, product.billingMode ?? 'fixed', image, config, options, months, quantity, monthlyPrice, discount, couponId, ...(selection && [selection.nodeId, selection.asset.key, selection.nodeScope] || [])])).digest('hex');
  return { productId: product.id, months, quantity, monthlyPrice, optionMonthlyPrice, discount, couponId, total, config, options, resourceReservation, available, quoteKey };
}
const noticeAudience = (row, user) => row.userId === null || row.userId === user.id;
function historyPage(rows, params) {
  const requested = integer(Number(params.get('page') ?? 1), 'page', 1);
  const pageSize = integer(Number(params.get('pageSize') ?? 5), 'pageSize', 1, 50);
  const page = Math.min(requested, Math.max(1, Math.ceil(rows.length / pageSize)));
  const start = (page - 1) * pageSize;
  return { rows: rows.slice(start, start + pageSize), pagination: { page, pageSize, total: rows.length } };
}
function serviceActivity(db, instance, user, params) {
  const operator = canManageInstanceAsOperator(instance, user);
  const logs = db.logs.filter(row => row.instanceId === instance.id && (operator || row.userId === user.id));
  const publicLog = ({ id, createdAt, description }) => ({ id, createdAt, description });
  if (!params) return { activity: logs.slice(0, 50).map(publicLog), activityTotal: logs.length };
  const { rows, pagination } = historyPage(logs, params);
  return { activity: rows.map(publicLog), pagination };
}
const isOperator = user => user?.role === 'admin';
const canManageInstanceAsOperator = (instance, actor) => isOperator(actor) && instance.userId !== actor.id;
const canManageUserVmOwner = (actor, owner) => isOperator(actor) && Boolean(owner);
const instanceForActor = (db, id, user) => {
  const instance = get(db, 'instances', id, isOperator(user) ? undefined : user.id);
  if (instance.status === 'unclaimed') notFound();
  return instance;
};
const isProductlessVm = instance => instance.productId === 0 && Boolean(instance.pve?.vmid);
const isClaimedVm = (db, instance) => instance.provisionMode === 'pve'
  && (!instance.orderId || db.orders.some(order => order.id === instance.orderId && order.type === '人工订单'));
const canEditVmClaim = (db, instance, actor, owner) => Boolean(canManageUserVmOwner(actor, owner)
  && instance.pve?.vmid && instance.status !== 'deleted' && instance.status !== 'unclaimed' && !instance.recordRemovedAt && isClaimedVm(db, instance));
const hasUnlimitedTerm = instance => instance.expiresAt === '';
const ipv6RemovalOperation = 'ipv6-remove';
const unlimitedTermBilling = () => conflict('无限期实例无需续费，按剩余有效期计费的配置变更请联系管理员');
const canEditInstanceConfig = (instance, actor) => !isProductlessVm(instance) || canManageInstanceAsOperator(instance, actor);
const canManageInstanceNatRules = (instance, actor) => canEditInstanceConfig(instance, actor)
  || (instance.userId === actor.id && instance.networkMode === 'nat');
const requireInstanceConfigAccess = (instance, actor) => {
  if (!canEditInstanceConfig(instance, actor)) throw fail(403, 'INSTANCE_CONFIG_ADMIN_ONLY', '未关联商品的虚拟机仅管理员可更改配置');
};
const canAdjustSuspendedTraffic = instance => instance.suspendReason === 'traffic_limit'
  && (!instance.lifecycleAction || instance.lifecycleAction === 'suspend_traffic')
  && ['active', 'running', 'stopped', 'suspended'].includes(instance.status)
  && Date.parse(instance.expiresAt) > Date.now();
function canBuyTraffic(instance, user) {
  return instance.userId === user.id && instance.kind === 'cloud' && !isProductlessVm(instance)
    && !hasUnlimitedTerm(instance) && !isLegacyUpstreamInstance(instance) && Date.parse(instance.expiresAt) > Date.now()
    && !instance.pendingBillingChange && !instance.pendingNetworkChange && instance.trafficLimitBytes > 0
    && (canAdjustSuspendedTraffic(instance) || (!instance.lifecycleAction && ['active', 'running', 'stopped'].includes(instance.status)));
}
const instanceConfigRoute = /^\/instances\/:id(?:$|\/(?:resize-disk|data-disk|nat-rules|ipv4|ipv6|network-bandwidth|network-mode|upgrade|traffic-packages)(?:\/|$))/;
const backupAndSnapshotRoute = /^\/instances\/:id\/(?:snapshots|backups|tasks)(?:\/|$)/;
const vmOperationRoute = /^\/instances\/:id\/(?:power|vnc|serial|password|metrics|resize-disk|data-disk|rescue|nat-rules|ipv4|ipv6|network-mode|reinstall|security-group|firewall)(?:\/|$)/;
const customerInstance = ({ pve, initialPasswordEnc, pendingNetworkChange, pendingBillingChange, rescuePlan, rescueCdSlot, rescueBoot, rescuePrevSlotVal, natSyncError, ipv6Addon, ipv6RefundOffsets, stockOriginInstanceId, ...instance }) => ({ ...instance, ...(rescuePlan && { rescueMode: true, rescueRecoveryPending: rescuePlan.phase !== 'active' }), ...(pendingNetworkChange ? { networkChangePending: true } : {}), ...(pendingBillingChange ? { billingChangePending: true } : {}), hasInitialPassword: Boolean(initialPasswordEnc), ...(pve ? { deliveryMode: 'pve' } : {}) });
const customerTicket = ticket => ({ ...ticket, messages: (ticket.messages || []).filter(message => !message.internal) });
const usesManagedSlaac = instance => instance.networkProfile?.ipv6Mode === 'slaac'
  || (!instance.ipv6RemovedAt && Number(instance.options?.ipv6) > 0 && !instance.ipv6);
const isAllocatedIpv6 = row => row.poolType === 'ipv6' && row.status === 'allocated';
function ipv6RemovalBlocker(db, instance, allocatedInstanceIds) {
  if (!instance.pve?.vmid || instance.recordRemovedAt
    || !['active', 'running', 'stopped', 'expired', 'suspended'].includes(instance.status)) {
    return { code: 'IPV6_REMOVAL_UNAVAILABLE', message: '当前实例状态不支持移除 IPv6，请刷新页面确认' };
  }
  if (instance.lifecycleAction) return { code: 'INSTANCE_LIFECYCLE_PENDING', message: '实例正在执行生命周期任务，请待任务完成后重试' };
  if (instance.pendingBillingChange) return { code: 'INSTANCE_BILLING_PENDING', message: '实例有待核对的费用变更，请联系管理员处理后再移除 IPv6' };
  if (instance.pendingNetworkChange && instance.pendingNetworkChange.operation !== ipv6RemovalOperation) {
    return { code: 'NETWORK_CHANGE_PENDING', message: '实例有待核对的网络变更，请联系管理员' };
  }
  if (instance.pendingNetworkChange || [instance.ipv6, instance.ip, ...(instance.ipv6Addresses || [])].some(ip => isIP(ip || '') === 6)
    || usesManagedSlaac(instance)
    || (allocatedInstanceIds ? allocatedInstanceIds.has(instance.id) : db.ipAddresses.some(row => row.instanceId === instance.id && isAllocatedIpv6(row)))) return null;
  return { code: 'IPV6_NOT_ASSIGNED', message: '当前实例没有平台托管的 IPv6 配置，无需移除' };
}
const canRemoveInstanceIpv6 = (db, instance, actor, allocatedInstanceIds) => Boolean(canEditInstanceConfig(instance, actor)
  && (instance.userId === actor.id || (isOperator(actor) && db.users.some(owner => owner.id === instance.userId && canManageUserVmOwner(actor, owner))))
  && !ipv6RemovalBlocker(db, instance, allocatedInstanceIds));
function productlessReinstallImages(db, node) {
  return nodeProductTemplates(node).filter(option => {
    if (option.source === 'local') return true;
    const asset = nodeCloudBinding(node, option.alias);
    return asset && (verifiedTemplateCache(db, node, asset) || canDownloadTemplate(node));
  }).map(option => option.alias);
}
const visibleInstance = async (c, instance) => {
  if (instance.recordRemovedAt) notFound();
  const { db, user } = c;
  const latestProduct = (db.products || []).find(p => p.id === instance.productId) || instance.product;
  const trafficUnitCents = upgradeUnitPrice(latestProduct, 'traffic');
  const legacyDdosRenewalReview = hasLegacyDdosCharge(db.orders.find(order => Number(order.id) === Number(instance.orderId)));
  const driver = instance.pve?.vmid ? instanceDriverFor(c, instance) : null;
  const canOperate = !instance.lifecycleAction && ['active', 'running', 'stopped'].includes(instance.status);
  const productless = isProductlessVm(instance);
  const hasTermBilling = !productless && !hasUnlimitedTerm(instance);
  const config = canEditInstanceConfig(instance, user);
  const owner = instance.userId === user.id;
  const limitsTarget = canManageInstanceAsOperator(instance, user) && instanceResourceLimitsTarget(c, instance);
  const originalOrder = owner && db.orders.find(row => row.id === instance.orderId && row.userId === user.id);
  const live = canOperate && typeof driver?.config === 'function'
    ? await verifyVmBinding(db, instance, driver).catch(() => null) : null;
  const hasLiveConfig = live && typeof live === 'object';
  const nics = hasLiveConfig ? pveNetworkInterfaces(live) : instance.networkNics || [];
  const detectedDisks = hasLiveConfig && isClaimedVm(db, instance) ? extractPveVmSpecs(live) : null;
  const nicsWithPurpose = nics.map((nic, index) => ({ ...nic, purpose: nic.bandwidthManaged === false ? 'private'
    : index === 0 && instance.networkMode === 'nat' ? 'nat'
    : isPublicIpv4(nic.ip) || nic.publicIpv6 || nic.gateway || nic.ipv6Gateway || nic.dns ? 'public'
    : nic.bandwidthManaged !== true && index > 0 ? 'private' : '' }));
  const reinstallImages = productless ? productlessReinstallImages(db, instanceNodeFor(db, instance)) : null;
  const autoTrafficConfigured = Number.isSafeInteger(instance.autoTrafficPackageGB) && instance.autoTrafficPackageGB > 0
    && Number.isSafeInteger(instance.autoTrafficCycleLimitCents) && instance.autoTrafficCycleLimitCents > 0;
  return {
    ...customerInstance(instance),
    ...(canManageInstanceAsOperator(instance, user) && {
      canEditClaim: canEditVmClaim(db, instance, user, db.users.find(row => row.id === instance.userId)),
    }),
    ...(limitsTarget && { resourceLimitsTarget: limitsTarget, resourceLimitsVmid: instance.pve.vmid, diskIoAvailable: diskIoAvailable(c, instance) }),
    ...((hasLiveConfig || nics.length) && { networkNics: nicsWithPurpose, dualNic: nics.length > 1 }),
    ...(detectedDisks && { options: { ...instance.options, dataDisk: detectedDisks.dataDiskGB } }),
    productless,
    ...(productless && { reinstallImages }),
    autoTrafficPurchase: Boolean(instance.autoTrafficPurchase && autoTrafficConfigured),
    autoTrafficThreshold: configuredTrafficWarnRatio(),
    autoTrafficUnitPriceCents: trafficUnitCents,
    autoTrafficPackagePriceCents: trafficUnitCents !== null && Number.isSafeInteger(trafficUnitCents * Number(instance.autoTrafficPackageGB || 0))
      ? trafficUnitCents * Number(instance.autoTrafficPackageGB || 0) : null,
    allowDedicatedSwitch: Boolean(latestProduct?.allowDedicatedSwitch),
    capabilities: {
      power: canOperate && Boolean(driver || instance.provisionMode === 'mock'),
      password: canOperate && typeof driver?.agentSetPassword === 'function',
      console: canOperate && Boolean(c.vncBroker) && typeof driver?.vnc === 'function',
      serial: canOperate && Boolean(c.vncBroker) && typeof driver?.serial === 'function'
        && hasPveSerialConsole(live) && instance.guestOsFamily !== 'windows' && guestFamily(live) !== 'windows',
      nodeControls: canOperate && Boolean(driver),
      securityGroup: canOperate && Boolean(driver) && (owner || canManageInstanceAsOperator(instance, user)),
      config,
      natRules: instance.networkMode === 'nat' && canOperate && Boolean(driver) && canManageInstanceNatRules(instance, user),
      resize: config && canOperate && !instance.pendingBillingChange && typeof driver?.resizeSystemDisk === 'function',
      dataDisk: canOperate && owner && instance.kind === 'cloud' && typeof driver?.resizeOrAttachDataDisk === 'function',
      nicBandwidth: canOperate && owner && !instance.pendingBillingChange && !instance.pendingNetworkChange
        && Number(instance.product?.bandwidth) > 0
        && (hasLiveConfig || nics.length ? nicsWithPurpose.filter(nic => nic.purpose !== 'private').length > 1 : instance.dualNic === true)
        && typeof driver?.config === 'function' && typeof driver.configure === 'function',
      terminate: Boolean(originalOrder && isLocalWalletPurchase(db, originalOrder) && originalOrder.status === 'fulfilled'
        && instance.pve?.identity && !instance.deletionLocked && !instance.lifecycleAction
        && ['active', 'running', 'stopped', 'suspended', 'expired'].includes(instance.status)),
      buyTraffic: canBuyTraffic(instance, user),
      upgrade: hasTermBilling && canOperate
        && instance.userId === user.id && typeof driver?.configure === 'function',
      rescue: canOperate && typeof driver?.rescue === 'function',
      reinstall: canOperate && canReinstall(driver) && !reinstallBusy(instance)
        && (!productless || reinstallImages.length > 0),
      renew: hasTermBilling && !isLegacyUpstreamInstance(instance) && instance.userId === user.id && !instance.lifecycleAction && !instance.pendingBillingChange && !instance.pendingNetworkChange
        && !legacyDdosRenewalReview && ['active', 'running', 'stopped', 'expired', 'suspended'].includes(instance.status),
      removeIpv6: typeof driver?.configure === 'function' && canRemoveInstanceIpv6(db, instance, user),
    },
    legacyDdosRenewalReview,
    ...serviceActivity(db, instance, user),
    orderAccessible: db.orders.some(row => row.id === instance.orderId && row.userId === user.id)
  };
};
function route(method, path, access, contract, handler) { return { method, path, access, contract, parts: path.split('/').filter(Boolean), handler }; }
const routes = [];
const routesByLength = new Map();
function addRoute(...args) {
  const item = route(...args);
  const count = item.parts.length;
  if (!routesByLength.has(count)) routesByLength.set(count, []);
  routesByLength.get(count).push(item);
  routes.push(item);
}
function pruneExpiringMap(map, nowMs, maxEntries) {
  for (const [key, value] of map) {
    if (value?.expiresAt !== undefined && value.expiresAt <= nowMs) map.delete(key);
  }
  while (map.size >= maxEntries) map.delete(map.keys().next().value);
}
const same = (a, b) => a.every((part, index) => part === b[index] || part.startsWith(':'));
const locate = (candidates, parts, method) => {
  const item = candidates.find(item => item.method === method && same(item.parts, parts));
  return item ? { item, params: Object.fromEntries(item.parts.flatMap((part, index) => {
    if (!part.startsWith(':')) return [];
    const raw = parts[index];
    return [[part.slice(1), part !== ':iface' && /^\d+$/.test(raw) ? integer(Number(raw), part, 1) : raw]];
  })) } : null;
};
export const contracts = () => routes.map(({ method, path, access, contract }) => ({ method, path: `/api/v1${path}`, access, contract }));

const socialTelegramEnabled = () => process.env.SOCIAL_TELEGRAM_ENABLED === '1';
const loginEmailSettings = (db, email) => ({
  enabled: loginEmailEnabled(db), smtpConfigured: email.configured,
  missingEmailCount: db.users.filter(user => !mailbox(user.email)).length
});

const passwordChangeRoutes = new Set(['GET /session', 'POST /account/password', 'POST /logout']);
function sessionUser(user) {
  if (!user) return null;
  if (!user.mustChangePassword) return asUser(user);
  const { id, username, name, role } = user;
  return { id, username, name, role, mustChangePassword: true };
}

const publicBranding = db => normalizeBranding(db?.branding || DEFAULT_BRANDING);
addRoute('GET', '/session', 'public', '无 → Session', c => ({ user: sessionUser(c.user), csrf: c.session?.csrf ?? null }));
addRoute('GET', '/branding', 'public', '无 → Branding', c => ({ ...publicBranding(c.db), displayCurrency: 'CNY', billingConfig: publicRechargeOptions(c.epay, c.db.billingSettings),
  // 用户端据此展示自动续费开关的真实行为：全局关闭时开关只记录偏好、不扣款。
  autoRenew: { enabled: autoRenewEnabled(), daysBefore: autoRenewDaysBefore() } }));
addRoute('GET', '/auth/options', 'public', '无 → PublicAuthOptions', c => publicAuthOptions(c.db.authSettings));
addRoute('GET', '/admin/auth-settings', 'admin', '无 → AuthSettingsView', c => ({
  ...adminAuthSettingsView(c.db.authSettings),
  providers: OAUTH_PROVIDERS,
  baseUrl: publicBranding(c.db).serverUrl || currentRequestOrigin(c) || '',
}));
addRoute('PUT', '/admin/auth-settings', 'admin', 'AuthSettingsInput → AuthSettingsView', c => c.write(db => {
  db.authSettings = normalizeAuthSettings(c.body || {}, db.authSettings || DEFAULT_AUTH_SETTINGS, { vault: c.vault });
  log(db, c.user, '更新身份验证与安全策略');
  return adminAuthSettingsView(db.authSettings);
}));
addRoute('GET', '/wallet/billing-config', 'customer', '无 → PublicBillingConfig', c => ({
  ...publicRechargeOptions(c.epay, c.db.billingSettings),
  rawEpay: c.epay.options,
}));
addRoute('GET', '/admin/billing-settings', 'admin', '无 → BillingSettingsView', c => adminBillingSettingsView(c.db.billingSettings));
addRoute('GET', '/admin/llm-settings', 'admin', '无 → LlmSettingsView', c => adminLlmSettingsView(c.db.llmSettings));
addRoute('PUT', '/admin/llm-settings', 'admin', 'LlmSettingsInput → LlmSettingsView', c => c.write(db => {
  db.llmSettings = normalizeLlmSettings(c.body || {}, db.llmSettings || DEFAULT_LLM_SETTINGS, { vault: c.vault });
  log(db, c.user, '更新大模型配置助手设置');
  return adminLlmSettingsView(db.llmSettings);
}));
addRoute('POST', '/admin/llm-settings/test', 'admin', 'LlmSettingsInput → LlmConnectionTest', async c => {
  const settings = normalizeLlmSettings(c.body || {}, c.db.llmSettings || DEFAULT_LLM_SETTINGS, { vault: c.vault });
  let url;
  try { url = new URL(settings.baseUrl); } catch {
    throw Object.assign(new Error('请检查大模型接口地址'), { status: 400, code: 'LLM_INVALID_URL' });
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw Object.assign(new Error('大模型接口必须使用 HTTPS 地址，且不能包含账号、密码或查询参数'), { status: 400, code: 'LLM_INVALID_URL' });
  }
  return await testLlmConnection({ settings, vault: c.vault });
});
addRoute('POST', '/admin/assistant/chat', 'admin', '{ messages } → { reply, actions, mode, model }', async c => {
  const messages = Array.isArray(c.body.messages) ? c.body.messages : [];
  if (!messages.length) invalid('messages');
  const inventory = [];
  for (const node of (c.db.computeNodes || []).filter((n) => n.enabled && ['pve', 'mock'].includes(n.driverType))) {
    try {
      const driver = createNodeDriver(node, c.vault);
      const list = await driver.listVms();
      for (const vm of list) {
        if (vm.template) continue;
        inventory.push({ nodeId: node.id, nodeName: node.name, vmid: String(vm.vmid), name: vm.name || `VM ${vm.vmid}`, status: vm.status || 'stopped', cpus: Number(vm.cpus || 0) });
      }
    } catch { /* ignore unreachable node */ }
  }
  return await runLlmAssistantChat({
    settings: c.db.llmSettings,
    vault: c.vault,
    db: c.db,
    inventory,
    messages,
  });
});
addRoute('POST', '/admin/assistant/execute', 'admin', '{ actions } → { results }', async c => {
  const actions = Array.isArray(c.body.actions) ? c.body.actions : [];
  if (!actions.length) invalid('actions');
  const results = await executeAssistantActions({
    store: c.store,
    vault: c.vault,
    directPve: c.directPve,
    actor: c.user,
    actions,
    productInputFn: productInput,
    revokeSessions: c.revoke,
  });
  return { results };
});
addRoute('POST', '/admin/users/batch', 'admin', '{ userIds, disabled?, creditYuan?, note? } → { count, ids }', async c => {
  const userIds = Array.isArray(c.body.userIds) ? c.body.userIds.map((id) => integer(Number(id), 'userIds', 1)) : [];
  if (!userIds.length) invalid('userIds');
  const act = {
    type: 'batch_users',
    userIds,
    set: {
      ...(c.body.disabled !== undefined ? { disabled: choose(c.body.disabled, 'disabled', [true, false]) } : {}),
    },
    ...(c.body.creditYuan ? { creditYuan: Number(c.body.creditYuan), note: text(c.body.note ?? '批量调整余额', 'note', 1, 200) } : {}),
  };
  const [result] = await executeAssistantActions({ store: c.store, actor: c.user, actions: [act],
    includeAdministrators: true, revokeSessions: c.revoke });
  return result;
});
addRoute('POST', '/admin/pve/vms/batch-power', 'admin', '{ action, targets } → { action, count, results }', async c => {
  const action = choose(c.body.action, 'action', ['start', 'stop', 'shutdown', 'reboot']);
  const targets = Array.isArray(c.body.targets) ? c.body.targets.filter((t) => t && t.vmid) : [];
  if (!targets.length) invalid('targets');
  const res = await executeAssistantActions({
    store: c.store,
    vault: c.vault,
    directPve: c.directPve,
    actor: c.user,
    actions: [{ type: 'batch_vms_power', action, targets }],
  });
  return res[0];
});
addRoute('PUT', '/admin/billing-settings', 'admin', 'BillingSettingsInput → BillingSettingsView', async c => {
  const saved = c.write(db => {
    db.billingSettings = normalizeBillingSettings(c.body || {}, db.billingSettings || DEFAULT_BILLING_SETTINGS, {
      vault: c.vault,
      actorId: c.user.id,
    });
    log(db, c.user, '更新货币展示与支付网关设置');
    return db.billingSettings;
  });
  const ep = saved.gateways?.epay || {};
  if (c.configCenter) {
    const epayPatch = {
      EPAY_ENABLED: ep.enabled ? '1' : '0',
      EPAY_URL: ep.url || '',
      EPAY_QUERY_URL: ep.queryUrl || '',
      EPAY_PUBLIC_URL: ep.publicUrl || '',
      EPAY_PID: ep.pid || '',
      EPAY_TYPES: ep.types || 'alipay,wxpay',
    };
    if (ep.keyEnc && c.vault) epayPatch.EPAY_KEY = c.vault.decrypt(ep.keyEnc);
    else if (c.body?.gateways?.epay?.clearKey) epayPatch.EPAY_KEY = '__CLEAR__';
    await c.configCenter.save(epayPatch);
    await c.configCenter.applyToEnv();
    await c.reloadConfig?.();
  }
  return adminBillingSettingsView(saved);
});
const oauthCookie = req => /(?:^|;\s*)idc_oauth=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
addRoute('GET', '/oauth/:provider/start', 'public', '?returnTo= → { url, provider, widgetMode?, botUsername?, stateToken? }', c => {
  const provider = choose(c.params.provider, 'provider', OAUTH_PROVIDERS.map(p => p.id));
  const origin = publicBranding(c.db).serverUrl || currentRequestOrigin(c);
  if (!origin) throw fail(400, 'PUBLIC_ORIGIN_REQUIRED', '请先在站点与品牌配置服务器地址');
  pruneExpiringMap(c.oauthStates, Date.now(), 5000);
  const stateToken = secret(16);
  const returnTo = typeof c.url.searchParams.get('returnTo') === 'string' && c.url.searchParams.get('returnTo').startsWith('/') ? c.url.searchParams.get('returnTo') : '/';
  const browserToken = oauthCookie(c.req) || secret();
  const callbackUrl = `${origin.replace(/\/+$/, '')}/oauth/${provider}`;
  const target = buildOAuthAuthorizeUrl({ provider, settings: c.db.authSettings, callbackUrl, stateToken });
  c.oauthStates.set(stateToken, { provider, browserToken, returnTo, expiresAt: Date.now() + 10 * 60_000 });
  c.setOAuthCookie(browserToken);
  if (typeof target === 'object') {
    const widgetCallback = new URL(target.callbackUrl);
    widgetCallback.searchParams.set('state', stateToken);
    return { provider, ...target, callbackUrl: widgetCallback.href };
  }
  return { provider, url: target };
});
addRoute('POST', '/oauth/:provider/callback', 'guest', '{ code?, state?, ... } → Session|TotpChallenge', async c => {
  const provider = choose(c.params.provider, 'provider', OAUTH_PROVIDERS.map(p => p.id));
  const { state, ...query } = c.body || {};
  const stateToken = text(state || '', 'state', 8, 256);
  const saved = c.oauthStates.get(stateToken);
  if (!saved || saved.provider !== provider || saved.expiresAt <= Date.now() || saved.browserToken !== oauthCookie(c.req)) {
    throw fail(400, 'OAUTH_STATE_INVALID', 'OAuth 登录状态已失效，请在发起登录的浏览器重新授权');
  }
  c.oauthStates.delete(stateToken);
  const origin = publicBranding(c.db).serverUrl || currentRequestOrigin(c);
  const callbackUrl = `${String(origin || 'http://localhost').replace(/\/+$/, '')}/oauth/${provider}`;
  const profile = await exchangeOAuthUser({ provider, query, settings: c.db.authSettings, callbackUrl, vault: c.vault });
  const user = c.write(db => findOrCreateOAuthUser(db, profile, { ip: c.ip }));
  const totpChallenge = c.issueTotpChallenge(user);
  if (totpChallenge) return totpChallenge;
  const sess = await c.login(user);
  return { ...sess, provider };
});
addRoute('GET', '/availability-status', 'public', '无 → AvailabilityStatus', async c => {
  const b = publicBranding(c.db);
  if (!b.availabilityEnabled) return { enabled: false, checkedAt: now(), note: b.availabilityNote || '', nodes: [] };
  const signature = JSON.stringify([b.availabilityNote, b.availabilityProbeNodes,
    (c.db.computeNodes || []).map(row => [row.id, row.updatedAt, row.enabled, row.availabilityProbe])]);
  const cache = c.availabilityCache;
  if (cache.signature === signature && (cache.pending || cache.until > Date.now())) return cache.promise;
  const pending = { signature, pending: true, until: 0 };
  pending.promise = probeAvailability(c, b).finally(() => {
    pending.pending = false;
    pending.until = Date.now() + 30_000;
    if (cache.promise === pending.promise) Object.assign(cache, pending);
  });
  Object.assign(cache, pending);
  return pending.promise;
});

async function probeAvailability(c, b) {
  const nodeResults = [];
  const nodes = (c.db.computeNodes || []).filter((row) => row.enabled && (row.availabilityProbe ?? b.availabilityProbeNodes));
  if (nodes.length) {
    for (const node of nodes) {
      const started = Date.now();
      try {
        const driver = createNodeDriver(node, c.vault);
        const status = await driver.testConnection();
        nodeResults.push({ id: node.id, name: node.name, driverType: node.driverType, ok: Boolean(status?.ok), latencyMs: Date.now() - started });
      } catch {
        nodeResults.push({ id: node.id, name: node.name, driverType: node.driverType, ok: false, latencyMs: Date.now() - started, message: '节点不可达' });
      }
    }
  }
  return { enabled: true, checkedAt: now(), note: b.availabilityNote || '', probeNodes: b.availabilityProbeNodes || nodes.length > 0, nodes: nodeResults };
}
addRoute('GET', '/admin/branding', 'admin', '无 → Branding', c => publicBranding(c.db));
addRoute('PUT', '/admin/branding', 'admin', 'BrandingInput → Branding', c => c.write(db => {
  const src = c.body && typeof c.body === 'object' ? c.body : {};
  const checkHttpUrl = (val, name) => {
    if (!val) return '';
    if (val.startsWith('/')) return val;
    let parsed;
    try { parsed = new URL(val); } catch { invalid(name); }
    if (!['http:', 'https:'].includes(parsed.protocol)) invalid(name);
    return val;
  };
  const next = normalizeBranding({ ...publicBranding(db), ...src });
  next.serverUrl = checkHttpUrl(next.serverUrl, 'serverUrl');
  next.asyncTaskUrl = checkHttpUrl(next.asyncTaskUrl, 'asyncTaskUrl');
  next.docsUrl = checkHttpUrl(next.docsUrl, 'docsUrl');
  if (src.logoUrl && !next.logoUrl) invalid('logoUrl');
  db.branding = next;
  log(db, c.user, '更新站点与品牌配置');
  return next;
}));
addRoute('POST', '/register', 'guest', '{ email, name, password, username?, turnstileToken? } → Session|{ requiresLogin: true }', async c => {
  await verifyTurnstileToken({ settings: c.db.authSettings, token: c.body.turnstileToken, ip: c.ip, vault: c.vault });
  const fields = { email: address(c.body.email), name: text(c.body.name, 'name', 1, 60), password: password(c.body.password) };
  const authCfg = validateRegistrationPolicy(c.db, { email: fields.email, ip: c.ip });
  if ((loginEmailEnabled(c.db) || authCfg.requireEmailVerificationOnRegister) && !mailbox(fields.email)) invalid('email');
  const user = c.write(db => {
    if (db.users.some(row => row.email === fields.email)) conflict('邮箱已注册');
    if (Object.hasOwn(c.body, 'username')) fields.username = assignableUsername(db, c.body.username);
    const created = addUser(db, fields);
    if (c.ip) created.registeredIp = c.ip;
    return created;
  });
  return (loginEmailEnabled(c.db) || authCfg.requireEmailVerificationOnRegister) ? { requiresLogin: true } : c.login(user);
});
addRoute('POST', '/login', 'guest', '{ account, password, turnstileToken? } 或 { email, password, turnstileToken? } → Session|LoginEmailChallenge|TotpChallenge', async c => {
  await verifyTurnstileToken({ settings: c.db.authSettings, token: c.body.turnstileToken, ip: c.ip, vault: c.vault });
  const authCfg = normalizeAuthSettings(c.db.authSettings);
  const field = Object.hasOwn(c.body, 'account') ? 'account' : 'email';
  const value = text(c.body[field], field, 3, 254);
  const byEmail = value.includes('@');
  const identifier = byEmail ? address(value) : normalizeUsername(value);
  if (!identifier) invalid(field);
  // 账号锁按「账号 + 来源 IP」计数，用户名和邮箱两种登录方式共用同一把锁；
  // 不存在的账号按输入的标识计数，锁定与失败提示保持一致，避免被用来探测账号。
  // 另有按来源 IP 的总数锁，轮换账号也逃不过。
  const candidate = c.db.users.find(row => byEmail ? row.email === identifier : row.username === identifier);
  const loginKey = candidate ? `id:${candidate.id}` : (byEmail ? 'email:' : 'user:') + identifier;
  const policy = loginPolicy(c.db.authSettings);
  const lockedSeconds = c.loginGuard.lockedFor(loginKey, policy, c.ip);
  if (lockedSeconds) {
    throw fail(423, 'LOGIN_LOCKED', `密码错误次数过多，登录已临时锁定，请约 ${Math.max(1, Math.ceil(lockedSeconds / 60))} 分钟后再试`);
  }
  const pass = c.body.password;
  const usingInitialPassword = !byEmail && identifier === INITIAL_ADMIN_USERNAME && pass === INITIAL_ADMIN_PASSWORD;
  if (!usingInitialPassword && !validPasswordLength(pass)) throw fail(400, 'INVALID_INPUT', '密码错误');
  const verified = verifyPassword(pass, candidate?.passwordHash || c.dummyHash);
  if (candidate?.disabled) throw fail(403, 'ACCOUNT_DISABLED', '该账户已被禁用，请联系管理员');
  if (!authCfg.passwordLoginEnabled && candidate?.role !== 'admin') {
    throw fail(403, 'PASSWORD_LOGIN_DISABLED', '平台已关闭密码登录，请使用 OAuth 第三方登录');
  }
  if (!verified || !candidate || (usingInitialPassword && (candidate.role !== 'admin' || !candidate.mustChangePassword))) {
    // 账号锁只针对当前来源；别的 IP 猜错不会累计到这里，因此不会把真正的用户锁在门外。
    // 通知邮件只在账号锁触发时发一次，来源 IP 锁不发（与具体用户无关）。
    const { account: lockedUntil } = c.loginGuard.recordFailure(loginKey, policy, c.ip);
    if (lockedUntil && candidate) {
      c.write(db => enqueueEmail(db, c.email, { type: 'login_locked', eventId: `${candidate.id}:${lockedUntil}`, userId: candidate.id }));
    }
    throw fail(401, 'INVALID_CREDENTIALS', '密码错误');
  }
  c.loginGuard.reset(loginKey, c.ip);
  if (loginEmailEnabled(c.db)) return c.loginEmailVerifier.issue(candidate, c.ip, c.read);
  const totpChallenge = c.issueTotpChallenge(candidate);
  if (totpChallenge) return totpChallenge;
  c.write(db => log(db, candidate, '登录系统'));
  return c.login(candidate);
});
addRoute('POST', '/login/verification/confirm', 'guest', '{ challengeId, code } → Session|TotpChallenge', c => {
  const user = c.loginEmailVerifier.confirm(c.body.challengeId, c.body.code, c.ip, c.db);
  const totpChallenge = c.issueTotpChallenge(user);
  if (totpChallenge) return totpChallenge;
  c.write(db => log(db, user, '登录系统'));
  return c.login(user);
});
addRoute('POST', '/login/totp/confirm', 'guest', '{ challengeId, code } → Session', c => {
  const challenge = c.totpChallenges.get(c.body.challengeId);
  if (!challenge || challenge.expiresAt <= Date.now() || challenge.attempts >= 5) throw fail(400, 'TOTP_CHALLENGE_EXPIRED', 'TOTP 验证已失效');
  challenge.attempts += 1;
  const user = c.db.users.find((row) => row.id === challenge.userId);
  if (!user || user.disabled || !user.totpEnabled || user.passwordHash !== challenge.passwordHash
    || user.role !== challenge.role || user.totpSecretEnc !== challenge.secretEnc) {
    c.totpChallenges.delete(c.body.challengeId);
    throw fail(400, 'TOTP_CHALLENGE_EXPIRED', 'TOTP 验证已失效');
  }
  if (!c.vault) throw fail(400, 'TOTP_INVALID', 'TOTP 未配置或账号不可用');
  const secretValue = c.vault.decrypt(user.totpSecretEnc);
  if (!verifyTotp(secretValue, c.body.code)) {
    if (challenge.attempts >= 5) {
      c.totpChallenges.delete(c.body.challengeId);
      throw fail(400, 'TOTP_CHALLENGE_EXPIRED', 'TOTP 验证已失效');
    }
    throw fail(400, 'TOTP_INVALID', 'TOTP 验证码错误');
  }
  c.totpChallenges.delete(c.body.challengeId);
  c.write(db => log(db, user, 'TOTP 登录验证通过'));
  return c.login(user);
});
addRoute('POST', '/account/totp/setup', 'customer', '{} → { secret, otpauth }', c => {
  if (!c.vault) throw fail(503, 'VAULT_NOT_CONFIGURED', '配置加密密钥未配置');
  const secretValue = generateTotpSecret();
  c.write(db => {
    const user = db.users.find((row) => row.id === c.user.id);
    user.totpPendingEnc = c.vault.encrypt(secretValue);
    user.updatedAt = now();
  });
  return { secret: secretValue, otpauth: totpUri(secretValue, c.user.email || c.user.username || String(c.user.id)) };
});
addRoute('POST', '/account/totp/enable', 'customer', '{ code } → User', c => {
  if (!c.vault) throw fail(503, 'VAULT_NOT_CONFIGURED', '配置加密密钥未配置');
  const user = c.db.users.find((row) => row.id === c.user.id);
  if (!user.totpPendingEnc) throw fail(409, 'TOTP_SETUP_REQUIRED', '请先发起 TOTP 设置');
  const secretValue = c.vault.decrypt(user.totpPendingEnc);
  if (!verifyTotp(secretValue, c.body.code)) throw fail(400, 'TOTP_INVALID', 'TOTP 验证码错误');
  const saved = c.write(db => {
    const row = db.users.find((item) => item.id === c.user.id);
    row.totpSecretEnc = c.vault.encrypt(secretValue);
    row.totpPendingEnc = '';
    row.totpEnabled = true;
    row.updatedAt = now();
    log(db, row, '启用 TOTP');
    return asUser(row);
  });
  return saved;
});
addRoute('POST', '/account/totp/disable', 'customer', '{ code } → User', c => {
  if (!c.vault) throw fail(503, 'VAULT_NOT_CONFIGURED', '配置加密密钥未配置');
  const user = c.db.users.find((row) => row.id === c.user.id);
  if (user.totpEnabled && (!user.totpSecretEnc || !verifyTotp(c.vault.decrypt(user.totpSecretEnc), c.body.code))) throw fail(400, 'TOTP_INVALID', 'TOTP 验证码错误');
  return c.write(db => {
    const row = db.users.find((item) => item.id === c.user.id);
    row.totpEnabled = false;
    row.totpSecretEnc = '';
    row.totpPendingEnc = '';
    row.updatedAt = now();
    log(db, row, '关闭 TOTP');
    return asUser(row);
  });
});
registerIdentityRoutes(addRoute, { fail, invalid, conflict, text, choose, get, now, log });
registerBackupRoutes(addRoute, { fail, notFound, text, now, log, instanceForActor, canManageInstanceAsOperator, adminCheckoutOwner, historyPage });
registerAdminVmCreationRoutes(addRoute, { invalid, text, choose, integer, decimal });
registerWebsiteRoutes(addRoute);
addRoute('POST', '/logout', 'customer', '{} → { ok: true }', async c => { await c.logout(); return { ok: true }; });
function localCheckoutNode(db, product, image) {
  if (isLegacyUpstreamProduct(product) || product.kind !== 'cloud') return null;
  const node = resolveProvisionNode(db, { product });
  const source = resolveDeliveryTemplate(db, { image, product, node });
  return node && (source.templateVmid || source.remoteTemplate) ? node : null;
}
function checkoutNeedsTemplate(db, product, node, source, automatic) {
  if (source.cloudTemplate) return true;
  const configuredNode = node || (db.computeNodes || []).find(row => row.id === product.nodeId);
  return Boolean(configuredNode?.pve?.cloudTemplateBindings
    || (automatic && (configuredNode?.driverType === 'pve' || (!node && product.nodeId))));
}
function validateCheckoutTemplate(db, product, image, { pinned, pinnedAt, nodeId, quantity = 1, diskGB = product.disk } = {}) {
  if (isLegacyUpstreamProduct(product) || product.kind !== 'cloud') return null;
  const node = resolveProvisionNode(db, { product, nodeId });
  const source = resolveDeliveryTemplate(db, { image, product, node, pinned, pinnedAt });
  const liveProduct = db.products.find(row => row.id === product.id);
  const auto = automaticProvisionEnabled(liveProduct || product, node);
  if ((pinned?.asset || checkoutNeedsTemplate(db, product, node, source, auto)) && (!node || !hasDeliverySource(source))) {
    throw fail(409, 'PVE_TEMPLATE_UNAVAILABLE', '所选系统在该计算节点没有可用模板，请更换系统或联系管理员');
  }
  if (source.fixedTemplate && Number(diskGB) < WINDOWS_RELEASE_MIN_DISK_GIB) {
    throw fail(409, 'WINDOWS_SYSTEM_DISK_TOO_SMALL', `所选 Windows 模板的系统盘至少需要 ${WINDOWS_RELEASE_MIN_DISK_GIB} GiB`);
  }
  if (source.remoteTemplate && auto && quantity > 10) {
    throw fail(409, 'PVE_ORDER_UNSUPPORTED', '云节点单笔自动开通最多 10 台，请减少数量');
  }
  return source.remoteTemplate ? { asset: source.remoteTemplate, ...(source.bindingAlias && { bindingAlias: source.bindingAlias }),
    nodeId: node.id, nodeScope: templateNodeScope(node) } : null;
}
function checkoutProducts(c, kind, admin = false) {
  return c.db.products.filter(p => p.active && !isLegacyUpstreamProduct(p) && (!kind || p.kind === kind)).map(p => {
    if (p.kind !== 'cloud') return p;
    const node = resolveProvisionNode(c.db, { product: p });
    if (admin && node?.driverType !== 'pve') return null;
    const sources = (p.images || []).map(image => [image, resolveDeliveryTemplate(c.db, { image, product: p, node })]);
    const displayAliases = new Map(nodeProductTemplates(node).map(item => [imageKey(item.alias), item.alias]));
    const displayImage = image => displayAliases.get(imageKey(image)) || image;
    const auto = automaticProvisionEnabled(p, node);
    const images = sources.filter(([, source]) => (node && hasDeliverySource(source))
      || (!admin && !checkoutNeedsTemplate(c.db, p, node, source, auto))).map(([image]) => displayImage(image));
    if (admin && !images.length) return null;
    const templateImages = sources.filter(([, source]) => node && (source.templateVmid || source.remoteTemplate)).map(([image]) => displayImage(image));
    const onDemandImages = sources.filter(([, source]) => source.remoteTemplate).map(([image]) => displayImage(image));
    const imageOsNames = Object.fromEntries(sources.filter(([, source]) => source.bindingAlias && source.remoteTemplate)
      .map(([image, source]) => [displayImage(image), source.remoteTemplate.alias]));
    const ipv6Enabled = Boolean(node && resolveNodeNetwork(c.db, node.id, p.networkMode || 'nat').ipv6Mode === 'pool');
    return { ...p, images, checkout: { passwordImages: c.vault ? templateImages : [], dataDiskImages: templateImages,
      ...(onDemandImages.length && { onDemandImages }), ...(Object.keys(imageOsNames).length && { imageOsNames }), ...(ipv6Enabled && { ipv6Enabled }) } };
  }).filter(Boolean);
}
addRoute('GET', '/products', 'public', '?kind=cloud|dedicated → Product[]', c => {
  const kind = c.url.searchParams.get('kind');
  if (kind) choose(kind, 'kind', ['cloud', 'dedicated']);
  return checkoutProducts(c, kind);
});
function adminCheckoutOwner(db, actor, userId, { existingOrder = false } = {}) {
  const user = db.users.find(row => row.id === userId
    && (existingOrder ? canManageUserVmOwner(actor, row) : assignableOwner(actor, row)));
  if (!user) throw fail(404, 'USER_NOT_FOUND', '请选择有效的实例归属用户');
  return user;
}
addRoute('GET', '/admin/pve/checkout-options', 'admin', '?userId? → { products, users, groups } 或 { groups }', c => {
  const ownerId = c.url.searchParams.get('userId');
  const owner = adminCheckoutOwner(c.db, c.user, ownerId === null ? c.user.id : integer(Number(ownerId), 'userId', 1));
  const groups = ownerRows(c.db, 'groups', owner).map(({ id, name, rules }) => ({ id, name, ruleCount: rules?.length || 0 }));
  if (ownerId !== null) return { groups };
  const users = c.db.users.filter(row => assignableOwner(c.user, row)).map(({ id, name, email }) => ({ id, name, email }));
  return { products: checkoutProducts(c, 'cloud', true), users, groups };
});
addRoute('POST', '/quote', 'public', '{ productId, months, quantity, config?, image?, options? } → Quote', c => quote(c.db, c.body));
const publicNotice = notice => ({ ...notice, content: notice.content ?? notice.body ?? '' });
const announcements = db => [...db.notices].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.id - a.id).map(publicNotice);
addRoute('GET', '/notices', 'public', '无 → Notice[]', c => announcements(c.db));
addRoute('GET', '/notices/:id', 'public', '路径 id → Notice', c => publicNotice(get(c.db, 'notices', c.params.id)));
function helpDocInput(body, old = {}) {
  const value = { ...old, ...body };
  return {
    category: text(value.category ?? '操作指南', 'category', 1, 40),
    icon: text(value.icon ?? '📘', 'icon', 1, 8),
    title: text(value.title, 'title', 1, 120),
    summary: text(value.summary ?? '', 'summary', 0, 240),
    content: text(value.content, 'content', 1, 20000),
    sortOrder: integer(value.sortOrder ?? 10, 'sortOrder', 0, 9999),
    published: choose(value.published ?? true, 'published', [true, false]),
  };
}
addRoute('GET', '/help-docs', 'public', '无 → { enabled, intro, showApiDocs, docsUrl, docs }', c => {
  const b = publicBranding(c.db);
  const docs = (c.db.helpDocs || [])
    .filter((d) => d.published !== false)
    .slice()
    .sort((a, bDoc) => (a.sortOrder ?? 10) - (bDoc.sortOrder ?? 10) || a.id - bDoc.id);
  return { enabled: b.helpEnabled !== false, intro: b.helpIntro || '', showApiDocs: b.helpShowApiDocs !== false, docsUrl: b.docsUrl || '/api-docs.md', docs };
});
addRoute('GET', '/admin/help-docs', 'admin', '无 → { enabled, intro, showApiDocs, docsUrl, docs }', c => {
  const b = publicBranding(c.db);
  const docs = (c.db.helpDocs || [])
    .slice()
    .sort((a, bDoc) => (a.sortOrder ?? 10) - (bDoc.sortOrder ?? 10) || a.id - bDoc.id);
  return { enabled: b.helpEnabled !== false, intro: b.helpIntro || '', showApiDocs: b.helpShowApiDocs !== false, docsUrl: b.docsUrl || '/api-docs.md', docs };
});
addRoute('POST', '/admin/help-docs', 'admin', 'HelpDocInput → HelpDoc', c => c.write(db => {
  db.helpDocs ||= [];
  const row = addRow(db, 'helpDocs', helpDocInput(c.body));
  log(db, c.user, `新增帮助文档 #${row.id} · ${row.title}`);
  return row;
}));
addRoute('PATCH', '/admin/help-docs/:id', 'admin', 'Partial<HelpDocInput> → HelpDoc', c => c.write(db => {
  db.helpDocs ||= [];
  const row = get(db, 'helpDocs', c.params.id);
  Object.assign(row, helpDocInput(c.body, row), { updatedAt: now() });
  log(db, c.user, `更新帮助文档 #${row.id} · ${row.title}`);
  return row;
}));
addRoute('DELETE', '/admin/help-docs/:id', 'admin', '路径 id → { id }', c => c.write(db => {
  db.helpDocs ||= [];
  const row = remove(db, 'helpDocs', c.params.id);
  log(db, c.user, `删除帮助文档 #${row.id}`);
  return row;
}));


// 侧边栏角标：各入口的待处理数量。客户只统计自己的记录，管理员统计全平台。
addRoute('GET', '/nav-counts', 'customer', '无 → { orders?, tickets, withdrawals?, ipChanges?, realnames? }', c => {
  const admin = c.user.role === 'admin';
  const mine = table => (c.db[table] || []).filter(row => row.userId === c.user.id);
  const all = table => c.db[table] || [];
  const count = (rows, test) => rows.filter(test).length;
  return admin ? {
    orders: count(all('orders'), row => row.status === 'pending'),
    tickets: count(all('tickets'), row => row.status === 'open'),
    withdrawals: count(all('withdrawals'), row => row.status === 'pending'),
    ipChanges: count(all('ipChanges') || [], row => row.status === 'pending'),
    realnames: count(all('users'), row => row.realnameStatus === 'pending'),
  } : {
    orders: count(mine('orders'), row => ['unpaid', 'pending'].includes(row.status)),
    tickets: count(mine('tickets'), row => row.status === 'open'),
    withdrawals: count(mine('withdrawals'), row => row.status === 'pending'),
    ipChanges: count(mine('ipChanges') || [], row => row.status === 'pending'),
  };
});
addRoute('GET', '/dashboard', 'customer', '无 → Dashboard', c => {
  const instances = ownerRows(c.db, 'instances', c.user).filter(instance => !instance.recordRemovedAt);
  const now = Date.now();
  const expiringInstances = instances.filter(instance => {
    const expires = Date.parse(instance.expiresAt);
    return ['active', 'running', 'stopped', 'suspended'].includes(instance.status)
      && instance.lifecycleAction !== 'refund_destroy' && expires > now && expires <= now + 7 * DAY;
  }).sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt))
    .map(({ id, kind, name, product, expiresAt }) => ({ id, kind, name: name || product?.name, expiresAt }));
  return {
    user: asUser(c.user),
    instances: instances.slice(0, 5).map(customerInstance),
    expiringInstances,
    pendingOrders: ownerRows(c.db, 'orders', c.user).filter(o => ['unpaid', 'pending', 'provisioning'].includes(o.status) && (!o.instanceIds || o.instanceIds.length === 0))
      .slice(0, 5),
    tickets: ownerRows(c.db, 'tickets', c.user).slice(0, 5).map(customerTicket),
    notices: announcements(c.db).slice(0, 5)
  };
});
addRoute('GET', '/account', 'customer', '无 → User', c => ({ ...asUser(c.user), features: { telegramLinking: socialTelegramEnabled() } }));
addRoute('PATCH', '/account', 'customer', '{ name?, username?, email?, emailNotifications?, language?, currentPassword?, organization?, country?, address?, telegram? } → User', c => c.write(db => {
  const user = get(db, 'users', c.user.id);
  if (Object.hasOwn(c.body, 'username')) {
    if (user.username === INITIAL_ADMIN_USERNAME && !user.email && normalizeUsername(c.body.username) !== INITIAL_ADMIN_USERNAME) {
      conflict('测试管理员用户名固定为 admin');
    }
    user.username = assignableUsername(db, c.body.username, user.id);
  }
  if (Object.hasOwn(c.body, 'email')) {
    if (typeof c.body.email !== 'string') invalid('email');
    const email = c.body.email.trim() ? address(c.body.email) : '';
    if (email !== user.email) {
      if (loginEmailEnabled(db) && !email) throw fail(409, 'LOGIN_EMAIL_REQUIRED', '全站登录邮箱验证已开启，账户必须保留邮箱');
      if ((c.email.enabled || loginEmailEnabled(db)) && email) throw fail(409, 'EMAIL_VERIFICATION_REQUIRED', '请通过邮箱验证码完成绑定或更换');
      if (!email) c.emailVerifier.currentPassword(user, c.body.currentPassword);
      if (!email && !user.username) conflict('请先设置用户名，再解绑邮箱');
      if (email && db.users.some(row => row.id !== user.id && row.email?.toLowerCase() === email)) conflict('邮箱已注册');
      user.email = email;
      user.emailVerifiedAt = null;
    }
  }
  if (Object.hasOwn(c.body, 'emailNotifications')) {
    user.emailNotifications = choose(c.body.emailNotifications, 'emailNotifications', [true, false]);
  }
  // 界面语言：用于决定通知邮件用中文还是英文，只接受 zh / en。
  if (Object.hasOwn(c.body, 'language')) user.language = choose(c.body.language, 'language', ['zh', 'en']);
  if (Object.hasOwn(c.body, 'telegram') && !socialTelegramEnabled() && text(c.body.telegram, 'telegram', 0, 64)) throw fail(409, 'SOCIAL_LINKING_DISABLED', '平台未启用社交账户关联');
  for (const [field, min, max] of [['name', 1, 60], ['organization', 0, 120], ['country', 0, 60], ['address', 0, 250], ['telegram', 0, 64]]) if (Object.hasOwn(c.body, field)) user[field] = text(c.body[field], field, min, max);
  log(db, user, '更新账户资料'); return { ...asUser(user), features: { telegramLinking: socialTelegramEnabled() } };
}));
addRoute('GET', '/account/email', 'customer', '无 → { enabled, configured, loginEmailVerification }', c => ({ enabled: c.email.enabled, configured: c.email.configured, loginEmailVerification: loginEmailEnabled(c.db) }));
addRoute('POST', '/account/email/verification/request', 'customer', '{ email, currentPassword } → { resendAfter }', c => c.emailVerifier.request(c));
addRoute('POST', '/account/email/verification/confirm', 'customer', '{ email, code } → User', c => c.emailVerifier.confirm(c));
addRoute('POST', '/account/password', 'customer', '{ currentPassword, password } → Session', async c => {
  const current = c.body.currentPassword;
  const initialPassword = c.user.mustChangePassword && c.user.username === INITIAL_ADMIN_USERNAME && current === INITIAL_ADMIN_PASSWORD;
  if (!verifyPassword(initialPassword ? current : password(current), c.user.passwordHash)) forbidden();
  const next = password(c.body.password);
  const user = c.write(db => {
    const row = get(db, 'users', c.user.id);
    row.passwordHash = hashPassword(next);
    row.mustChangePassword = false;
    log(db, row, '修改密码');
    return row;
  });
  await c.revoke(user.id); return c.login(user);
});



function parseEnvNonNegInt(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
}

function resourceSafetyCaps() {
  const cap = (raw, max) => {
    const value = Number(raw);
    return Number.isSafeInteger(value) && value > 0 && value <= max ? value : 0;
  };
  return { cpu: cap(process.env.GLOBAL_MAX_CPU_CORES, 1024), memory: cap(process.env.GLOBAL_MAX_MEMORY_GB, 1048576) };
}

function resourceCapError(key, limit) {
  const label = key === 'cpu' ? `CPU 安全上限 ${limit} 核` : `内存安全上限 ${limit} GB`;
  return fail(409, 'GLOBAL_RESOURCE_CAP_EXCEEDED', `所选规格超过平台${label}`);
}

function resolveUpgradeRules(product, instance, node = null) {
  const curCpu = Number(instance.product?.cpu ?? product?.cpu ?? 1);
  const curMem = Number(instance.product?.memory ?? product?.memory ?? 1);
  const curBw = Number(instance.product?.bandwidth ?? product?.bandwidth ?? 0);
  const maxBandwidth = Math.min(nodeBandwidthLimit(node) || NIC_BANDWIDTH_MAX_MBPS,
    parseEnvNonNegInt(process.env.GLOBAL_MAX_BANDWIDTH_MBPS, 0) || NIC_BANDWIDTH_MAX_MBPS);
  const curTraffic = Number(instance.product?.traffic ?? product?.traffic ?? 0);
  const curDataDisk = Number(instance.options?.dataDisk ?? 0);

  const uniqSorted = (arr) => [...new Set(arr.filter((v) => Number.isFinite(v) && v >= 0).map(Number))].sort((a, b) => a - b);

  let cpuChoices = uniqSorted([curCpu, product?.cpu, 1, 2, 4, 8, 16, 32]);
  let memoryChoices = uniqSorted([curMem, product?.memory, 1, 2, 4, 8, 16, 32, 64]);
  let bwRule = {
    type: 'step',
    min: 1,
    max: maxBandwidth,
    step: 1,
    base: 1,
    choices: null,
  };
  let trafficChoices = uniqSorted([curTraffic, product?.traffic, 500, 1024, 2048, 4096, 8192, 10240].filter((v) => v > 0));

  if (product?.billingMode === 'dynamic' && product?.resources) {
    const r = product.resources;
    if (r.cpu) {
      cpuChoices = r.cpu.choices ? uniqSorted([curCpu, ...r.cpu.choices]) : uniqSorted([curCpu, ...Array.from({ length: Math.min(12, Math.floor((r.cpu.max - r.cpu.min) / r.cpu.step) + 1) }, (_, i) => r.cpu.min + i * r.cpu.step)]);
    }
    if (r.memory) {
      memoryChoices = r.memory.choices ? uniqSorted([curMem, ...r.memory.choices]) : uniqSorted([curMem, ...Array.from({ length: Math.min(12, Math.floor((r.memory.max - r.memory.min) / r.memory.step) + 1) }, (_, i) => r.memory.min + i * r.memory.step)]);
    }
    if (r.bandwidth) {
      const capMax = Math.min(r.bandwidth.max, maxBandwidth);
      bwRule = {
        type: r.bandwidth.choices ? 'radio' : 'step',
        min: r.bandwidth.min,
        max: capMax,
        step: r.bandwidth.step,
        base: r.bandwidth.min,
        choices: r.bandwidth.choices ? uniqSorted([curBw, ...r.bandwidth.choices.filter(v => v <= capMax)]) : null,
      };
    }
    if (r.traffic) {
      const rawTraffic = r.traffic.choices ? r.traffic.choices : Array.from({ length: Math.min(10, Math.floor((r.traffic.max - r.traffic.min) / Math.max(1, r.traffic.step)) + 1) }, (_, i) => r.traffic.min + i * Math.max(1, r.traffic.step));
      trafficChoices = uniqSorted([curTraffic, ...rawTraffic].filter((v) => v > 0));
    }
  }

  if (!bwRule.choices) {
    const first = bwRule.base + Math.ceil((bwRule.min - bwRule.base) / bwRule.step) * bwRule.step;
    const last = bwRule.base + Math.floor((bwRule.max - bwRule.base) / bwRule.step) * bwRule.step;
    bwRule.min = first;
    bwRule.max = last;
    if (first > last) bwRule.choices = [curBw];
  }
  const caps = resourceSafetyCaps();
  return {
    current: { cpu: curCpu, memory: curMem, bandwidth: curBw, traffic: curTraffic, dataDisk: curDataDisk },
    options: {
      cpu: caps.cpu ? cpuChoices.filter(value => value <= Math.max(caps.cpu, curCpu)) : cpuChoices,
      memory: caps.memory ? memoryChoices.filter(value => value <= Math.max(caps.memory, curMem)) : memoryChoices,
      bandwidth: bwRule,
      traffic: [...trafficChoices, 0],
    },
  };
}

function computeUpgradePricing(db, instance, input = {}) {
  const latestProduct = (db.products || []).find((p) => p.id === instance.productId) || instance.product || {};
  const rules = resolveUpgradeRules(latestProduct, instance, instanceNodeFor(db, instance));
  const cur = rules.current;

  const targetCpu = input.cpu != null ? integer(Number(input.cpu), 'cpu', 1, 1024) : cur.cpu;
  const targetMem = input.memory != null ? integer(Number(input.memory), 'memory', 1, 1048576) : cur.memory;
  const targetBw = input.bandwidth != null ? integer(Number(input.bandwidth), 'bandwidth', 1, 1000000) : cur.bandwidth;
  const targetTraffic = input.traffic != null ? integer(Number(input.traffic), 'traffic', 0, 100000000) : cur.traffic;
  if (canAdjustSuspendedTraffic(instance) && (targetCpu !== cur.cpu || targetMem !== cur.memory || targetBw !== cur.bandwidth)) {
    throw fail(409, 'INSTANCE_NOT_OPERABLE', '实例尚未交付、已停用或正在执行生命周期任务');
  }

  const caps = resourceSafetyCaps();
  if (caps.cpu && targetCpu > Math.max(caps.cpu, cur.cpu)) throw resourceCapError('cpu', caps.cpu);
  if (caps.memory && targetMem > Math.max(caps.memory, cur.memory)) throw resourceCapError('memory', caps.memory);
  if (!rules.options.cpu.includes(targetCpu)) invalid('cpu');
  if (!rules.options.memory.includes(targetMem)) invalid('memory');
  const bandwidthRule = rules.options.bandwidth;
  if (targetBw !== cur.bandwidth && (bandwidthRule.choices ? !bandwidthRule.choices.includes(targetBw) :
    targetBw < bandwidthRule.min || targetBw > bandwidthRule.max || (targetBw - bandwidthRule.base) % bandwidthRule.step !== 0)) invalid('bandwidth');
  if (!rules.options.traffic.includes(targetTraffic)) invalid('traffic');

  const priced = (key, amount) => {
    if (!amount) return 0;
    const price = upgradeUnitPrice(latestProduct, key);
    if (price === null) throw fail(409, 'UPGRADE_PRICE_NOT_CONFIGURED', '商品未配置对应的升降级单价，请联系管理员');
    return price * amount;
  };
  const trafficDelta = targetTraffic === cur.traffic ? 0
    : targetTraffic && cur.traffic ? priced('traffic', targetTraffic - cur.traffic)
    : priced(targetTraffic ? 'traffic' : 'unlimitedTraffic', targetTraffic || 1)
      - priced(cur.traffic ? 'traffic' : 'unlimitedTraffic', cur.traffic || 1);
  const curMonthly = Number(instance.monthlyPrice ?? latestProduct.monthlyPrice ?? 0);
  const monthlyDelta = priced('cpu', targetCpu - cur.cpu) + priced('memory', targetMem - cur.memory)
    + priced('bandwidth', targetBw - cur.bandwidth) + trafficDelta;
  const newMonthly = Math.max(Math.min(100, curMonthly), curMonthly + monthlyDelta);
  const actualMonthlyDelta = newMonthly - curMonthly;

  const remainMs = Math.max(0, Date.parse(instance.expiresAt || '') - Date.now());
  const ratio = Math.min(1, Math.max(0.05, remainMs / (30 * 86400000)));
  const proratedCents = actualMonthlyDelta === 0
    ? 0
    : actualMonthlyDelta > 0
      ? Math.max(1, Math.round(actualMonthlyDelta * ratio))
      : -Math.max(1, Math.round(Math.abs(actualMonthlyDelta) * ratio));

  return {
    current: cur,
    target: { cpu: targetCpu, memory: targetMem, bandwidth: targetBw, traffic: targetTraffic },
    currentMonthlyPrice: curMonthly,
    newMonthlyPrice: newMonthly,
    monthlyDelta: actualMonthlyDelta,
    proratedCents,
    changed: targetCpu !== cur.cpu || targetMem !== cur.memory || targetBw !== cur.bandwidth || targetTraffic !== cur.traffic,
  };
}

function buildIpConfig0(ip, prefix = 24, gateway = '', ipv6Part = '') {
  if (!ip && !ipv6Part) return undefined;
  const parts = [];
  if (ip) {
    parts.push(`ip=${ip}/${prefix || 24}`);
    if (gateway) parts.push(`gw=${gateway}`);
  }
  if (ipv6Part) parts.push(ipv6Part);
  return parts.join(',');
}

function netString(bridge, vlanTag) {
  const parts = ['virtio', 'firewall=1'];
  if (bridge) parts.push(`bridge=${bridge}`);
  if (vlanTag) parts.push(`tag=${Number(vlanTag)}`);
  return parts.join(',');
}

function unitAddonMonthlyPrice(instance, key) {
  const addons = instance?.product?.addonPrices || {};
  const p = Number(addons[key] || 0);
  return Number.isSafeInteger(p) && p >= 0 ? p : 0;
}

function remainingProratedCents(instance, monthlyCents) {
  if (!monthlyCents || monthlyCents <= 0) return 0;
  if (hasUnlimitedTerm(instance)) unlimitedTermBilling();
  return proratedAddonCents(monthlyCents, instance.expiresAt);
}

function instanceDriverFor(c, instance) {
  if (isLegacyUpstreamInstance(instance)) return null;
  const node = instanceNodeFor(c.db, instance);
  if (node) return createNodeDriver(node, c.vault);
  if (instance?.pve?.nodeId && instance.pve.nodeId !== 'direct') return null;
  return c.directPve && instance?.pve?.vmid ? c.directPve : null;
}

async function observedPowerStatus(driver, vmid) {
  try {
    const status = (await driver?.status?.(vmid))?.status;
    return status === 'running' || status === 'stopped' ? status : null;
  } catch {
    return null;
  }
}

const canReinstall = (driver, unmanaged = false) => typeof driver?.reinstall === 'function'
  && driver.constructor?.capabilities?.reinstall !== false
  && (!unmanaged || driver.constructor?.capabilities?.reinstallUnmanaged !== false);
const reinstallBusy = instance => instance.rescueMode || instance.rescuePlan || instance.pendingBillingChange || instance.pendingNetworkChange;
const safeReinstallUnavailable = () => fail(409, 'PVE_SAFE_REINSTALL_UNAVAILABLE', '此节点暂不支持安全重装');
export const INSTANCE_REINSTALL_JOB = 'instance_reinstall';

async function executeInstanceReinstall({ store, vault, instance, actor, driver, node, image, requestedPwd, requestedSshKey, source, live }) {
  const product = instance.product || {};
  const vmid = instance.pve.vmid;
  const specs = extractPveVmSpecs(live);
  const profile = instance.networkProfile || {};
  const cloudUser = instance.initialUser || node?.pve?.cloudUser || 'root';
  let previousPassword;
  if (instance.initialPasswordEnc) {
    try { previousPassword = vault.decrypt(instance.initialPasswordEnc); } catch { /* Replace an unreadable old secret with a fresh credential. */ }
  }
  const nextPassword = requestedPwd || previousPassword || `Idc-${secret(18)}-9a`;
  const encryptedPassword = vault.encrypt(nextPassword);
  const ipv6 = isIP(instance.ipv6 || '') === 6
    ? `ip6=${instance.ipv6}/${profile.ipv6Prefix || 64}${profile.ipv6Gateway ? `,gw6=${profile.ipv6Gateway}` : ''}`
    : (profile.ipv6Mode === 'slaac' ? 'ip6=auto' : '');
  const bridge1 = specs.bridge1 || (instance.dualNic && instance.bridge1) || '';
  const ipconfig0 = live.ipconfig0 || [
    instance.ip ? `ip=${instance.ip}/${profile.prefix || 24}${profile.gateway ? `,gw=${profile.gateway}` : ''}` : 'ip=dhcp',
    !bridge1 ? ipv6 : '',
  ].filter(Boolean).join(',');
  const nicMac = value => String(value || '').match(/(?:^|,|=)([0-9a-f]{2}(?::[0-9a-f]{2}){5})(?:,|$)/i)?.[1];
  const templateVmid = source.templateVmid;
  const importFrom = templateVmid ? undefined : source.importFrom;
  if (!templateVmid && !importFrom) throw fail(503, 'PVE_SOURCE_NOT_CONFIGURED', '该重装模板尚未在实例节点准备好，请联系管理员');
  if (String(templateVmid) === String(instance.pve.vmid)) throw fail(409, 'PVE_TEMPLATE_INSTANCE_CONFLICT', '不能使用当前实例本身作为重装模板');
  let result;
  try {
    result = await driver.reinstall(vmid, {
      name: live.name || instance.pve.name || instance.name,
      cores: live.cores ? specs.cpus : (product.cpu || 1), memoryMB: Number(live.memory || Number(product.memory || 1) * 1024),
      diskGB: Math.max(Number(product.disk || 10), specs.diskGB), templateVmid, importFrom,
      ...(instance.diskIoPolicy ? { diskIoLimits: instanceDiskIoLimits(instance) } : {}),
      cloudUser, vmIdentity: instance.pve.identity, expectedDigest: live.digest, password: nextPassword, previousPassword,
      requestedSshKey: Boolean(requestedSshKey), sshPublicKey: requestedSshKey || (live.sshkeys ? decodeURIComponent(live.sshkeys) : undefined),
      nameserver: live.nameserver || node?.pve?.nameserver || undefined,
      cloudInitCustom: live.cicustom || node?.pve?.cicustom || undefined,
      bridge: specs.bridge || profile.bridge || node?.pve?.bridge || 'vmbr0',
      vlanTag: specs.vlanTag ?? profile.vlanTag, mac: nicMac(live.net0),
      bandwidthMbps: trafficExhausted(instance) ? Math.min(Number(product.bandwidth) || 5, 5) : product.bandwidth || specs.bandwidthMbps,
      nicBandwidthAllocation: trafficNicLimits(instance, pveBandwidthNicSlots(live)),
      ...(bridge1 ? { bridge1, vlanTag1: profile.vlanTag1, mac1: nicMac(live.net1), ipconfig1: live.ipconfig1 || ipv6 } : {}),
      ipconfig0,
    });
  } catch (error) {
    if (['PVE_SAFE_REINSTALL_UNAVAILABLE', 'PVE_REINSTALL_TEMPLATE_INCOMPATIBLE', 'PVE_REINSTALL_SNAPSHOTS',
      'PVE_REINSTALL_WINDOWS_SSH', 'INVALID_WINDOWS_PASSWORD'].includes(error.code)) throw error;
    throw fail(502, 'PVE_REINSTALL_FAILED', 'PVE 重装未完成，请检查节点任务与实例状态');
  }
  return store.write(db => {
    const row = db.instances.find(item => item.id === instance.id);
    if (!row) throw fail(404, 'NOT_FOUND', '记录不存在');
    row.initialUser = result?.username || cloudUser; row.initialPasswordEnc = encryptedPassword; row.rootPasswordSet = true;
    if (result?.guestOsFamily) row.guestOsFamily = result.guestOsFamily;
    row.image = image; row.reinstalledAt = now(); row.status = 'active'; row.updatedAt = now();
    if (actor) log(db, actor, `实例 #${row.id} 已重装系统`, { instanceId: row.id });
    return customerInstance(row);
  });
}

export function createInstanceReinstallJobHandlers({ store, vault, directPve = null } = {}) {
  return {
    [INSTANCE_REINSTALL_JOB]: async job => {
      const db = store.read();
      const instance = db.instances.find(row => row.id === Number(job.payload?.instanceId || job.targetId));
      if (!instance || instance.status === 'deleted') throw Object.assign(new Error('实例不存在或已删除'), { retryable: false });
      if (!vault) throw Object.assign(new Error('无法安全保存重装后的登录凭据'), { retryable: false });
      const node = instanceNodeFor(db, instance);
      const driver = node ? createNodeDriver(node, vault) : (typeof directPve === 'function' ? directPve() : directPve);
      if (!driver || !canReinstall(driver)) throw Object.assign(safeReinstallUnavailable(), { retryable: false });
      const product = instance.product || {};
      const productless = isProductlessVm(instance);
      const choices = productless ? productlessReinstallImages(db, node) : product.images || [];
      const image = text(job.payload?.image || instance.image, 'image', 1, 80);
      if (productless && !choices.length) throw Object.assign(new Error('该重装模板尚未在实例节点准备好，请联系管理员'), { retryable: false });
      if (!choices.includes(image) && (productless || image !== instance.image)) throw Object.assign(new Error('所选镜像不在可用列表中'), { retryable: false });
      const cloudBinding = nodeCloudBinding(node, image, { includePrevious: true });
      let source = resolveDeliveryTemplate(db, { image: cloudBinding ? cloudBindingName(cloudBinding) : image, product, node });
      let templateVmid = source.templateVmid;
      if (node?.driverType === 'pve' && !(templateVmid && await confirmedTemplate(driver, templateVmid))) {
        const cache = source.remoteTemplate && verifiedTemplateCache(db, node, source.remoteTemplate);
        templateVmid = cache && await confirmedTemplate(driver, cache.vmid, importedTemplateName(cacheKeyFor(node, source.remoteTemplate))) ? cache.vmid : '';
      }
      if (!templateVmid && source.remoteTemplate) {
        source = await prepareDeliveryTemplate(store, job, node, driver, source);
        if (source.deferred) return source;
        templateVmid = source.templateVmid;
      }
      source = { ...source, templateVmid };
      const live = await verifyVmBinding(store.read(), instance, driver);
      let requestedPwd = '';
      if (job.payload?.passwordEnc) {
        try { requestedPwd = vault.decrypt(job.payload.passwordEnc); }
        catch { throw Object.assign(new Error('无法读取重装凭据，请重新提交重装任务'), { retryable: false }); }
      }
      let requestedSshKey = '';
      if (job.payload?.sshKeyId) {
        const keyRow = (db.keys || []).find(k => k.id === Number(job.payload.sshKeyId) && k.userId === instance.userId);
        if (!keyRow) throw Object.assign(new Error('指定的 SSH 密钥不存在'), { retryable: false });
        requestedSshKey = keyRow.publicKey || '';
      }
      const actor = (db.users || []).find(row => row.id === Number(job.payload?.actorId));
      return executeInstanceReinstall({ store, vault, instance, actor, driver, node, image, requestedPwd, requestedSshKey, source, live });
    },
  };
}

async function setGuestPassword(driver, vmid, username, password, verifiedConfig, windows) {
  try {
    await driver.agentSetPassword(vmid, username, password);
    return 'guest-agent';
  } catch (agentError) {
    if (windows) {
      throw fail(502, 'INSTANCE_PASSWORD_NOT_CONFIRMED', '来宾代理未确认 Administrator 密码已修改，请确认实例已启动并检查来宾代理');
    }
    const config = verifiedConfig && typeof verifiedConfig === 'object' ? verifiedConfig
      : await driver.config?.(vmid).catch(() => null);
    if (typeof driver.configure !== 'function' || !Object.entries(config || {}).some(([key, value]) =>
      /^(ide|sata|scsi|virtio)\d+$/.test(key) && /[:/-]cloudinit(?:[,.]|$)/i.test(String(value)))) {
      throw fail(502, 'INSTANCE_PASSWORD_NOT_CONFIRMED', '节点未确认密码已修改，请检查虚拟机是否运行及来宾代理是否可用');
    }
    try {
      await driver.configure(vmid, { ciuser: username, cipassword: password, ...(config.digest && { digest: config.digest }) });
      return 'cloud-init';
    } catch {
      throw Object.assign(fail(502, 'INSTANCE_PASSWORD_NOT_CONFIRMED', '节点未确认密码已修改，请检查虚拟机是否运行及来宾代理是否可用'), { cause: agentError });
    }
  }
}

function publicOrder(order, operator = false, db = null) {
  const { provisionResources, provisionError, provisionErrorCode, hardwareVerification, templateSelection, refundPlan, upgradeBaseline, ...visible } = order;
  const templateProgress = db && orderTemplateProgress(db, order);
  if (templateProgress) visible.templateProgress = templateProgress;
  if (db && order.status === 'provisioning') {
    const jobs = activeProvisionJobs(db, order.id);
    visible.deliveryActive = jobs.length > 0;
    if (visible.deliveryActive) {
      visible.deliveryStage = order.provisionStatus === 'waiting_guest' ? 'waiting_guest'
        : order.provisionStatus === 'retrying' ? 'retrying'
        : jobs.some(job => job.status === 'running' || provisionResources?.[job.payload?.index]?.vmid) ? 'creating' : 'queued';
    }
  }
  if (operator) {
    return { ...visible, provisionError, canReconcileHardware: Boolean(hardwareVerification), ...(Array.isArray(provisionResources) && {
      provisionResources: provisionResources.map(resource => resource && {
        vmid: resource.vmid, nodeId: resource.nodeId, status: resource.status, instanceId: resource.instanceId,
        ...(resource.providerId && { providerId: resource.providerId, hostname: resource.hostname, invoiceId: resource.invoiceId, remoteId: resource.remoteId }),
      }),
    }) };
  }
  return { ...visible, ...(provisionError && { provisionError: provisionErrorCode === 'PVE_TEMPLATE_IMPORT_FAILED'
    ? '系统模板准备失败，请联系管理员重试' : '节点未确认订单处理结果，请联系管理员' }) };
}

function canReleasePaidOrder(db, order, jobActive = activeProvisionJobs(db, order.id).length > 0) {
  return ['pending', 'provisioning'].includes(order.status) && !jobActive
    && !orderHasProvisionResources(order) && !order.provisionResources?.some(provisionResourceNeedsReview)
    && order.provisionStatus !== 'reconciliation_required' && !order.hardwareVerification
    && !db.instances.some(instance => Number(instance.orderId) === order.id)
    && !(db.ipAddresses || []).some(entry => Number(entry.orderId) === order.id);
}

function isLocalWalletPurchase(db, order) {
  return order.type === '新订单' && order.payment === '钱包' && !isLegacyUpstreamOrder(db, order);
}

function refundableProduct(db, order) {
  const product = db.products.find(row => row.id === order.productId);
  if (!product || !Number.isSafeInteger(order.quantity) || order.quantity < 1 || !Number.isSafeInteger(product.stock)
    || !Number.isSafeInteger(product.stock + order.quantity) || product.stock + order.quantity > 100000) return null;
  for (const [key, amount] of Object.entries(order.resourceReservation ?? {})) {
    const stock = product.resources?.[key]?.stock;
    if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isSafeInteger(stock) || !Number.isSafeInteger(stock + amount)) return null;
  }
  return product;
}

function customerRefundPlan(db, order, store = null) {
  const legacyError = legacyDdosRefundError(order);
  if (legacyError) return { eligible: false, error: legacyError, reason: legacyError.message };
  if (pendingRefundRequests(db).has(order.id)) return { eligible: false, reason: '服务销毁确认后，退款会自动退回钱包' };
  if (order.status === 'refunded') return { eligible: false, reason: '该订单已退款' };
  if (isLocalWalletPurchase(db, order) && canReleasePaidOrder(db, order) && refundableProduct(db, order)
    && Number.isSafeInteger(order.total) && order.total > 0) {
    const owner = db.users.find(row => row.id === order.userId);
    const forOrder = row => row.userId === order.userId && Number(row.orderId) === order.id;
    if (Number.isSafeInteger(owner?.balance + order.total)
      && hasWalletDebit(db, order)
      && !db.transactions.some(row => forOrder(row) && row.type === '退款')) return { eligible: true, amount: order.total, kind: 'full', instanceIds: [] };
  }
  const service = calculateServiceRefund(db, order);
  if (service.eligible) {
    if (!store || !service.instanceIds.some(id => instanceBusy(store, id)) && !activeProvisionJobs(db, order.id).length) return service;
    return { eligible: false, reason: '关联服务有任务正在执行，请稍后再申请' };
  }
  return { ...service, eligible: false, reason: service.reason || '仅本地钱包订单可自助退款；未交付订单可全额退款，已开通订单按剩余有效期计算' };
}

function legacyDdosRefundLimit(order) {
  if (!hasLegacyDdosCharge(order) || !Number.isSafeInteger(order.total) || order.total <= 0) return 0;
  const { months, quantity, optionMonthlyPrice, discount = 0, monthlyPrice } = order;
  const level = order.options?.ddos, unit = order.product?.addonPrices?.ddos;
  const refunded = order.refundedAmount ?? 0, ddosRefunded = order.legacyDdosRefundedAmount ?? 0;
  if (![level, unit, months, quantity, optionMonthlyPrice, discount, monthlyPrice, refunded, ddosRefunded].every(Number.isSafeInteger)
    || level <= 10 || unit <= 0 || months < 1 || quantity < 1 || discount < 0 || monthlyPrice <= 0
    || refunded < 0 || ddosRefunded < 0 || ddosRefunded > refunded) return 0;
  const monthlyCharge = (level - 10) * unit;
  const undiscountedMonthly = monthlyPrice + discount;
  if (!Number.isSafeInteger(monthlyCharge) || !Number.isSafeInteger(undiscountedMonthly) || monthlyCharge > optionMonthlyPrice
    || optionMonthlyPrice > undiscountedMonthly || monthlyPrice * months * quantity !== order.total) return 0;
  // Allocate a proportional share of the historic discount, rounding up
  // the allocation so the manually refundable amount stays conservative.
  const allocatedDiscount = Number((BigInt(discount) * BigInt(monthlyCharge) + BigInt(undiscountedMonthly) - 1n) / BigInt(undiscountedMonthly));
  const netCharge = Math.max(0, monthlyCharge - allocatedDiscount) * months * quantity;
  return Number.isSafeInteger(netCharge) ? Math.max(0, Math.min(order.total - refunded, netCharge - ddosRefunded)) : 0;
}

function canRefundLegacyDdos(db, order, actor, pending = pendingRefundRequests(db)) {
  const owner = db.users.find(user => user.id === order.userId);
  const limit = legacyDdosRefundLimit(order);
  return order.status === 'fulfilled' && ['新订单', '续费订单'].includes(order.type) && order.payment === '钱包'
    && limit > 0 && owner && canManageUserVmOwner(actor, owner)
    && !pending.has(order.id) && order.refundStatus !== 'processing'
    && Number.isSafeInteger(owner.balance + limit) && hasWalletDebit(db, order);
}

function customerOrderDetail(db, order, userId, store = null) {
  const related = new Set((order.instanceIds || []).map(Number));
  const refund = customerRefundPlan(db, order, store);
  const request = pendingRefundRequests(db).get(order.id);
  const delayed = request?.refundNeedsReview || request?.refundPlan?.instanceIds.some(id => db.instances.find(row => row.id === id)?.lifecycleError);
  return { ...orderWithRefundState(db, order, request), visibleInstanceIds: related.size ? db.instances.filter(row => row.userId === userId && row.status !== 'deleted' && related.has(row.id)).map(row => row.id).reverse() : [],
    canRefundToWallet: refund.eligible, refundQuote: refund.eligible ? { amount: refund.amount, kind: refund.kind, instanceIds: refund.instanceIds, entries: refund.entries, key: refund.key } : null,
    refundDelayed: Boolean(delayed),
    refundUnavailableReason: refund.reason || '', legacyDdosRefundRequired: hasLegacyDdosCharge(order) };
}

function pendingRefundRequests(db) {
  const pending = new Map();
  for (const order of db.orders) {
    if (order.refundStatus !== 'processing') continue;
    pending.set(order.id, order);
    for (const line of order.refundPlan?.entries || []) pending.set(line.orderId, order);
  }
  return pending;
}

function orderWithRefundState(db, order, request, operator = false) {
  return { ...publicOrder(order, operator, db), legacyUpstreamOrder: isLegacyUpstreamOrder(db, order),
    refundStatus: request ? 'processing' : (order.refundStatus || ''),
    refundedAmount: Number(order.refundedAmount ?? (order.status === 'refunded' && ['新订单', '续费订单'].includes(order.type) ? order.total : 0)) };
}

function refundPaidOrder(db, order, actor, { selfService = false } = {}) {
  const product = refundableProduct(db, order);
  if (!product) conflict('无法恢复商品库存，请核对当前商品和资源库存');
  if (!Number.isSafeInteger(order.total) || order.total <= 0 || !hasWalletDebit(db, order)
    || db.transactions.some(row => row.orderId === order.id && row.userId === order.userId && row.type === '退款')) conflict('未找到匹配的原始钱包扣款');
  const txn = money(db, get(db, 'users', order.userId), order.total, '退款', selfService ? '自助退款至余额' : '订单退款', order.id, actor.id);
  if (order.couponId) {
    const coupon = (db.coupons || []).find(item => item.id === order.couponId);
    if (coupon && coupon.usedCount > 0) coupon.usedCount -= 1;
    db.couponUsages = (db.couponUsages || []).filter(item => item.orderId !== order.id);
  }
  product.stock += order.quantity;
  for (const [key, amount] of Object.entries(order.resourceReservation ?? {})) product.resources[key].stock += amount;
  product.revision = (product.revision ?? 0) + 1;
  Object.assign(order, { status: 'refunded', refundStatus: 'completed', refundedAmount: order.total, refundedAt: now(), lockedUntil: '', provisionStatus: '', provisionError: '', provisionErrorCode: '' });
  if (db.orderCredentials) delete db.orderCredentials[order.id];
  log(db, actor, `${selfService ? '自助退款' : '处理订单退款'} #${order.id}`, { orderId: order.id, transactionId: txn.id, actorId: actor.id });
}

function customerDeliveryOrders(c, kind) {
  const pending = pendingRefundRequests(c.db);
  return ownerRows(c.db, 'orders', c.user).filter(row => row.type === '新订单' && (!kind || row.product?.kind === kind)
    && ['unpaid', 'pending', 'provisioning'].includes(row.status)
    && (row.instanceIds || []).filter(Boolean).length < Number(row.quantity || 1))
    .map(row => orderWithRefundState(c.db, row, pending.get(row.id))).sort((a, b) => b.id - a.id);
}

addRoute('GET', '/orders', 'customer', '?deliveryKind=cloud|dedicated|all（可选，仅查未交付新订单）→ (Order|RechargeOrderSummary)[]', c => {
  const deliveryKind = c.url.searchParams.get('deliveryKind');
  if (deliveryKind === 'all') return customerDeliveryOrders(c, null);
  if (deliveryKind != null) return customerDeliveryOrders(c, choose(deliveryKind, 'deliveryKind', ['cloud', 'dedicated']));
  const pending = pendingRefundRequests(c.db);
  return [...ownerRows(c.db, 'orders', c.user).map(row => orderWithRefundState(c.db, row, pending.get(row.id))),
    ...ownerRows(c.db, 'rechargeOrders', c.user).map(rechargeSummary)].sort((a, b) => b.id - a.id);
});
addRoute('GET', '/orders/:id', 'customer', '路径 id → Order 含退款资格与可见实例 ID，或 RechargeOrderDetail', c => {
  const recharge = c.db.rechargeOrders.find(row => row.id === c.params.id && row.userId === c.user.id);
  if (recharge) return { ...rechargeSummary(recharge), recharge: publicRecharge(recharge) };
  const order = get(c.db, 'orders', c.params.id, c.user.id);
  return customerOrderDetail(c.db, order, c.user.id, c.store);
});
function submitCheckout(c, admin = false) {
  const order = c.write(db => {
    const user = admin ? adminCheckoutOwner(db, c.user, integer(c.body.userId, 'userId', 1)) : get(db, 'users', c.user.id);
    const requestId = text(c.body.requestId, 'requestId', 12, 100);
    const key = admin ? 'admin-vm:' + createHash('sha256').update(requestId).digest('hex') : requestId;
    if (!admin && process.env.IDENTITY_REQUIRED === '1' && user.realnameStatus !== 'approved') throw fail(409, 'REALNAME_REQUIRED', '购买前请先完成实名认证');
    const permanent = admin && choose(c.body.expiryMode, 'expiryMode', ['fixed', 'permanent']) === 'permanent';
    if (admin && (c.body.deferPayment || c.body.options?.discountCode || c.body.autoRenew || (permanent && c.body.months !== 1))) invalid('expiryMode');
    if (c.body.config != null && (typeof c.body.config !== 'object' || Array.isArray(c.body.config))) invalid('config');
    const initialPassword = c.body.initialPassword ?? '';
    if (typeof initialPassword !== 'string' || (initialPassword && !/^[!-~]{12,64}$/.test(initialPassword))) {
      throw fail(400, 'INVALID_VM_PASSWORD', '登录密码需为 12–64 位可见 ASCII 字符，不含空格');
    }
    if (initialPassword && !c.vault) throw fail(503, 'VAULT_UNAVAILABLE', '暂时无法安全保存登录密码');
    const basePayload = [c.body.productId, c.body.months, c.body.quantity, c.body.image, c.body.hostname ?? '', c.body.autoRenew ?? false, c.body.options ?? null, c.body.deferPayment === true];
    if (admin) basePayload.push({ userId: user.id, permanent });
    if (initialPassword) basePayload.push({ passwordFingerprint: c.vault.fingerprint([user.id, requestId, initialPassword]) });
    const payload = JSON.stringify(c.body.config === undefined && c.body.quoteKey === undefined ? basePayload : [
      ...basePayload, c.body.config == null ? null : Object.entries(c.body.config).sort(([a], [b]) => a.localeCompare(b)), c.body.quoteKey ?? null
    ]);
    const prior = db.idempotency.find(row => row.userId === c.user.id && row.key === key);
    if (prior) { if (prior.payload !== payload) conflict('请求编号已用于其他订单'); return get(db, 'orders', prior.orderId, user.id); }
    const q = quote(db, c.body); if (!q.available) throw fail(409, 'OUT_OF_STOCK', '库存不足');
    if (q.options?.securityGroup) {
      const ownedSg = (db.groups || []).find((g) => g.id === q.options.securityGroupId && g.userId === user.id);
      if (!ownedSg) throw fail(400, 'SECURITY_GROUP_NOT_FOUND', '请选择自己已有的安全组');
    }
    if ((admin || c.body.quoteKey !== undefined) && q.quoteKey !== c.body.quoteKey) throw fail(409, 'QUOTE_CHANGED', '报价已变化，请重新确认配置和金额');
    const product = get(db, 'products', q.productId), image = productImage(product, c.body.image);
    const checkoutNode = admin ? resolveProvisionNode(db, { product }) : null;
    if (admin && (product.kind !== 'cloud' || checkoutNode?.driverType !== 'pve')) {
      throw fail(409, 'VM_CREATE_NODE_UNAVAILABLE', '请选择已启用的 PVE 节点');
    }
    const bandwidthError = nodeBandwidthError(checkoutNode, q.config.bandwidth);
    if (bandwidthError) throw bandwidthError;
    const templateSelection = validateCheckoutTemplate(db, product, image, { quantity: q.quantity, diskGB: q.config.disk });
    if (initialPassword && templateSelection?.asset?.osFamily === 'windows' && !validWindowsPassword(initialPassword)) {
      throw fail(400, 'INVALID_WINDOWS_PASSWORD', 'Windows 密码须包含至少三类字符（大写字母、小写字母、数字、符号），且不能包含 Administrator');
    }
    if (initialPassword && !localCheckoutNode(db, product, image)) throw fail(409, 'VM_PASSWORD_UNSUPPORTED', '此模板不支持在购买时自定义登录密码');
    const deferred = !admin && c.body.deferPayment === true;
    const order = addRow(db, 'orders', { userId: user.id, type: '新订单', status: deferred ? 'unpaid' : 'pending', lockedUntil: deferred ? new Date(Date.now() + Math.max(1, parseEnvNonNegInt(process.env.UNPAID_ORDER_LOCK_MINUTES, 15)) * 60000).toISOString() : '', ...q, ddosPricingMode: 'label-only', nodeId: product.nodeId || null, product: { ...structuredClone(product), ...q.config, monthlyPrice: q.monthlyPrice }, image, options: q.options,
      ...(templateSelection && { templateSelection, nodeId: templateSelection.nodeId }),
      hostname: text(c.body.hostname ?? '', 'hostname', 0, 63), autoRenew: choose(c.body.autoRenew ?? false, 'autoRenew', [true, false]), instanceIds: [], payment: '钱包',
      ...(admin && { total: 0, payment: '管理员开通', createdByAdmin: c.user.id, permanent, nodeId: checkoutNode.id }) });
    if (initialPassword) (db.orderCredentials ||= {})[order.id] = c.vault.encrypt(initialPassword);
    if (!admin && !deferred) money(db, user, -q.total, '新订单', '订单扣款', order.id);
    if (q.couponId) {
      const coupon = (db.coupons || []).find((row) => row.id === q.couponId);
      if (coupon) coupon.usedCount = Number(coupon.usedCount || 0) + 1;
      addRow(db, 'couponUsages', { couponId: q.couponId, userId: user.id, orderId: order.id, amount: q.discount });
    }
    product.stock -= q.quantity;
    for (const [key, amount] of Object.entries(q.resourceReservation)) product.resources[key].stock -= amount;
    product.revision = (product.revision ?? 0) + 1;
    db.idempotency.push({ userId: c.user.id, key, payload, orderId: order.id });
    log(db, c.user, admin ? `为用户 #${user.id} 提交开通订单 #${order.id}` : `提交订单 #${order.id}`, { orderId: order.id });
    if (!deferred) {
      const { jobs, skipped } = queueAutomaticProvision(db, order.id, { actorId: c.user.id, force: admin });
      if (admin && !jobs.length) {
        if (skipped === 'NODE_CAPACITY_INSUFFICIENT') throw fail(409, skipped, '节点容量不足');
        if (skipped === 'PVE_ORDER_UNSUPPORTED') conflict('单次 PVE 自动开通最多 10 台');
        throw fail(409, 'PVE_TEMPLATE_UNAVAILABLE', '所选系统在该计算节点没有可用模板，请更换系统或联系管理员');
      }
    }
    return order;
  });
  if (order.status === 'provisioning') queueMicrotask(() => wakeJobWorkers(c.store));
  return publicOrder(order);
}
addRoute('POST', '/orders', 'customer', '{ productId, months, quantity, image, config?, options?, quoteKey?, hostname?, initialPassword?, autoRenew?, deferPayment?, requestId } → Order', c => submitCheckout(c));
addRoute('POST', '/admin/pve/checkout', 'admin', '{ userId, expiryMode, productId, months, quantity, image, config?, options?, quoteKey, hostname?, initialPassword?, requestId } → Order', c => submitCheckout(c, true));
addRoute('POST', '/orders/:id/pay', 'customer', '{} → Order', async c => {
  const requested = get(c.db, 'orders', c.params.id, c.user.id);
  if (requested.type === '升降级订单' && requested.upgradeQuote && requested.upgradeBaseline) {
    return withInstanceLock(c.store, requested.instanceIds[0], () => payUpgradeOrder(c, requested.id));
  }
  const order = c.write(db => {
  const order = get(db, 'orders', c.params.id, c.user.id);
  if (order.status !== 'unpaid') conflict('订单当前状态不可支付');
  if (isLegacyUpstreamOrder(db, order)) throw fail(409, 'UPSTREAM_INTEGRATION_REMOVED', '历史上游订单无法在线支付，可取消未支付订单');
  if (order.lockedUntil && Date.parse(order.lockedUntil) <= Date.now()) conflict('订单已超时，请重新下单');
  const legacyDdosError = legacyDdosRefundError(order);
  if (legacyDdosError) throw legacyDdosError;
  if (order.image) {
    const templateSelection = validateCheckoutTemplate(db, order.product, order.image, {
      pinned: order.templateSelection, pinnedAt: order.createdAt, nodeId: order.nodeId, quantity: order.quantity,
    });
    if (templateSelection) {
      order.templateSelection = templateSelection;
      order.nodeId = templateSelection.nodeId;
    }
  }
  const user = get(db, 'users', c.user.id);
  if (Number(user.balance || 0) < Number(order.total || 0)) throw fail(409, 'INSUFFICIENT_FUNDS', '钱包余额不足');
  money(db, user, -Number(order.total), '新订单', '延迟支付订单扣款', order.id);
  order.status = 'pending';
  order.paidAt = now();
  order.lockedUntil = '';
  log(db, user, `支付订单 #${order.id}`, { orderId: order.id });
  queueAutomaticProvision(db, order.id, { actorId: c.user.id });
  return order;
  });
  if (order.status === 'provisioning') queueMicrotask(() => wakeJobWorkers(c.store));
  return publicOrder(order);
});
addRoute('POST', '/orders/:id/cancel', 'customer', '{} → Order', c => c.write(db => {
  const order = get(db, 'orders', c.params.id, c.user.id);
  if (order.status !== 'unpaid') conflict('仅未支付订单可以取消');
  if (order.type === '新订单') {
    const product = get(db, 'products', order.productId);
    returnUnpaidOrderStock(product, order);
  }
  if (order.couponId) {
    const coupon = (db.coupons || []).find((row) => row.id === order.couponId);
    if (coupon && coupon.usedCount > 0) coupon.usedCount -= 1;
    db.couponUsages = (db.couponUsages || []).filter((row) => row.orderId !== order.id);
  }
  order.status = 'cancelled';
  if (db.orderCredentials) delete db.orderCredentials[order.id];
  order.cancelledAt = now();
  order.lockedUntil = '';
  log(db, c.user, `取消未支付订单 #${order.id}`, { orderId: order.id });
  return publicOrder(order);
}));
async function withInstanceLocks(store, instanceIds, fn, index = 0) {
  if (index >= instanceIds.length) return fn();
  return withInstanceLock(store, instanceIds[index], () => withInstanceLocks(store, instanceIds, fn, index + 1));
}

function instanceRefundPlan(c, instance, order) {
  if (!order || order.userId !== c.user.id || !isLocalWalletPurchase(c.db, order) || instance.userId !== c.user.id) {
    return { eligible: false, reason: '仅本地钱包购买的实例支持自助删除' };
  }
  if (pendingRefundRequests(c.db).has(order.id) || instanceBusy(c.store, instance.id) || activeProvisionJobs(c.db, order.id).length) {
    return { eligible: false, reason: '关联服务有任务正在执行，请稍后再申请' };
  }
  return calculateServiceRefund(c.db, order, Date.now(), instance.id);
}

addRoute('POST', '/orders/:id/refund', 'customer', '{ quoteKey? } → Order（已开通和续费单须确认报价）', async c => {
  const snapshot = get(c.db, 'orders', c.params.id, c.user.id);
  if (snapshot.status === 'refunded' && !hasLegacyDdosCharge(snapshot)) return customerOrderDetail(c.db, snapshot, c.user.id, c.store);
  if (snapshot.refundStatus === 'processing') return customerOrderDetail(c.db, snapshot, c.user.id, c.store);
  const initial = customerRefundPlan(c.db, snapshot, c.store);
  if (!initial.eligible) throw initial.error || fail(409, 'ORDER_REFUND_UNAVAILABLE', initial.reason);
  if (initial.kind === 'full') {
    return c.write(db => {
      const order = get(db, 'orders', c.params.id, c.user.id);
      if (order.status === 'refunded') return customerOrderDetail(db, order, c.user.id, c.store);
      const current = customerRefundPlan(db, order, c.store);
      if (!current.eligible || current.kind !== 'full') throw fail(409, 'ORDER_REFUND_UNAVAILABLE', current.reason);
      refundPaidOrder(db, order, c.user, { selfService: true });
      return customerOrderDetail(db, order, c.user.id, c.store);
    });
  }
  return requestServiceRefund(c, snapshot, initial);
});

async function requestServiceRefund(c, snapshot, initial, targetId = null) {
  if (c.body.quoteKey !== initial.key) throw fail(409, 'ORDER_REFUND_CHANGED', '请刷新退款报价并确认受影响的服务和账单');
  const instanceIds = initial.instanceIds.toSorted((a, b) => a - b);
  const response = await withInstanceLocks(c.store, instanceIds, async () => {
    const state = c.store.read();
    const request = get(state, 'orders', snapshot.id, c.user.id);
    if (request.status === 'refunded' || request.refundStatus === 'processing'
      || (targetId !== null && request.refundedInstanceIds?.includes(targetId))) {
      if (targetId === null || request.refundedInstanceIds?.includes(targetId) || request.refundPlan?.instanceIds.includes(targetId)) {
        return customerOrderDetail(state, request, c.user.id, c.store);
      }
      conflict('关联服务有任务正在执行，请稍后再申请');
    }
    const nodeFingerprints = new Map();
    for (const id of instanceIds) {
      const db = c.store.read();
      const instance = get(db, 'instances', id, c.user.id);
      const driver = instanceDriverFor({ ...c, db }, instance);
      if (!instance.pve?.identity || typeof driver?.status !== 'function' || typeof driver.stop !== 'function' || typeof driver.destroy !== 'function') {
        throw fail(409, 'ORDER_REFUND_NODE_UNAVAILABLE', '实例身份或节点驱动无法确认，请联系管理员处理');
      }
      await verifyVmBinding(db, instance, driver);
      nodeFingerprints.set(id, refundNodeFingerprint(driver));
    }
    return c.write(db => {
      const order = get(db, 'orders', snapshot.id, c.user.id);
      if (order.status === 'refunded' || order.refundStatus === 'processing') {
        if (targetId === null || order.refundPlan?.instanceIds.includes(targetId)) return customerOrderDetail(db, order, c.user.id, c.store);
        conflict('关联服务有任务正在执行，请稍后再申请');
      }
      const plan = calculateServiceRefund(db, order, Date.now(), targetId);
      if (!plan.eligible) throw fail(409, 'ORDER_REFUND_UNAVAILABLE', plan.reason);
      if (plan.key !== initial.key) {
        throw fail(409, 'ORDER_REFUND_CHANGED', '退款账单或计费周期已变化，请刷新订单后重新确认');
      }
      const timestamp = now();
      for (const id of plan.instanceIds) {
        const instance = get(db, 'instances', id, order.userId);
        Object.assign(instance, { lifecycleAction: 'refund_destroy', lifecycleActionAt: timestamp, refundOrderId: order.id,
          refundNodeFingerprint: nodeFingerprints.get(id), lifecycleError: '', lifecycleAttempts: 0, autoRenew: false, updatedAt: timestamp });
      }
      Object.assign(order, { refundStatus: 'processing', refundRequestedAt: timestamp,
        refundPlan: { amount: plan.amount, instanceIds: plan.instanceIds, entries: plan.entries } });
      log(db, c.user, `申请订单 #${order.id} 剩余有效期退款`, { orderId: order.id, amount: plan.amount,
        instanceIds: plan.instanceIds });
      addPendingJob(db, { type: 'lifecycle_tick', targetType: 'order_refund', targetId: String(order.id) });
      return customerOrderDetail(db, order, c.user.id, c.store);
    });
  });
  await c.store.persist?.();
  for (const id of instanceIds) c.vncBroker?.revokeInstance(id);
  wakeJobWorkers(c.store);
  return response;
}

addRoute('GET', '/instances/:id/termination', 'customer', '路径 id → 实例退款报价', c => {
  const instance = get(c.db, 'instances', c.params.id, c.user.id);
  const order = c.db.orders.find(row => row.id === instance.orderId);
  return instanceRefundPlan(c, instance, order);
});
addRoute('POST', '/instances/:id/termination', 'customer', '{ quoteKey } → 退款订单', c => {
  const instance = get(c.db, 'instances', c.params.id, c.user.id);
  const order = c.db.orders.find(row => row.id === instance.orderId);
  if (order?.userId === c.user.id && instance.refundOrderId === order.id && (instance.status === 'deleted'
    || (order.refundStatus === 'processing' && order.refundPlan?.instanceIds.includes(instance.id)))) {
    return customerOrderDetail(c.db, order, c.user.id, c.store);
  }
  const plan = instanceRefundPlan(c, instance, order);
  if (!plan.eligible) throw fail(409, 'ORDER_REFUND_UNAVAILABLE', plan.reason);
  return requestServiceRefund(c, order, plan, instance.id);
});
addRoute('GET', '/instances', 'customer', '?kind=cloud|dedicated&includeDelivery=1（可选）→ Instance[] 或 { instances, pendingOrders }', c => {
  const kind = c.url.searchParams.get('kind'); if (kind) choose(kind, 'kind', ['cloud', 'dedicated']);
  const instances = ownerRows(c.db, 'instances', c.user).filter(item => !item.recordRemovedAt && (!kind || item.kind === kind)).map(customerInstance);
  return c.url.searchParams.get('includeDelivery') === '1' ? { instances, pendingOrders: customerDeliveryOrders(c, kind) } : instances;
});
addRoute('GET', '/instances/power-status', 'customer', '无 → { id, powerStatus }[]', async c => {
  const instances = ownerRows(c.db, 'instances', c.user).filter(instance => instance.kind === 'cloud'
    && instance.pve?.vmid && !instance.recordRemovedAt && !isLegacyUpstreamInstance(instance)
    && !instance.lifecycleAction && ['active', 'running', 'stopped'].includes(instance.status));
  const statuses = [];
  for (let offset = 0; offset < instances.length; offset += 6) {
    const batch = await Promise.all(instances.slice(offset, offset + 6).map(async instance => {
      try {
        const driver = instanceDriverFor(c, instance);
        if (!driver) return { id: instance.id, powerStatus: null };
        await verifyVmBinding(c.db, instance, driver);
        return { id: instance.id, powerStatus: await observedPowerStatus(driver, instance.pve.vmid) };
      } catch { /* The node could not confirm the status of this VM. */ }
      return { id: instance.id, powerStatus: null };
    }));
    statuses.push(...batch);
  }
  return statuses;
});
addRoute('GET', '/instances/:id', 'customer', '路径 id → Instance 含活动与操作能力', c => visibleInstance(c, instanceForActor(c.db, c.params.id, c.user)));
addRoute('GET', '/instances/:id/activity', 'customer', 'page?, pageSize? → { activity, pagination }', c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  if (instance.recordRemovedAt) notFound();
  return serviceActivity(c.db, instance, c.user, c.url.searchParams);
});
addRoute('PATCH', '/instances/:id', 'customer', '{ name?, autoRenew?, autoTrafficPurchase?, autoTrafficPackageGB?, autoTrafficCycleLimitCents? } → Instance', c => c.write(db => {
  const instance = instanceForActor(db, c.params.id, c.user);
  if (isProductlessVm(instance) && (c.body.autoRenew === true || c.body.autoTrafficPurchase === true)) {
    conflict('未关联商品的虚拟机不参与在线计费');
  }
  if (c.body.autoRenew === true && hasUnlimitedTerm(instance)) unlimitedTermBilling();
  if (c.body.name !== undefined) instance.name = text(c.body.name, 'name');
  if (c.body.remark !== undefined) instance.remark = text(c.body.remark, 'remark', 0, 120);
  if (c.body.autoRenew !== undefined) { if (typeof c.body.autoRenew !== 'boolean') invalid('autoRenew'); instance.autoRenew = c.body.autoRenew; }
  if (c.body.autoTrafficPurchase !== undefined) { if (typeof c.body.autoTrafficPurchase !== 'boolean') invalid('autoTrafficPurchase'); instance.autoTrafficPurchase = c.body.autoTrafficPurchase; }
  if (c.body.autoTrafficPackageGB !== undefined) instance.autoTrafficPackageGB = integer(c.body.autoTrafficPackageGB, 'autoTrafficPackageGB', 1, 10000);
  if (c.body.autoTrafficCycleLimitCents !== undefined) instance.autoTrafficCycleLimitCents = integer(c.body.autoTrafficCycleLimitCents, 'autoTrafficCycleLimitCents', 1, 100000000);
  if (instance.autoTrafficPurchase && (!instance.autoTrafficPackageGB || !instance.autoTrafficCycleLimitCents)) conflict('请先设置每次购买流量和周期消费上限，再启用自动购流');
  if (c.body.autoTrafficPurchase === true && upgradeUnitPrice(
    db.products.find(product => product.id === instance.productId) || instance.product, 'traffic',
  ) === null) conflict('商品未配置流量单价，请联系管理员');
  if (c.body.autoTrafficPurchase !== undefined || c.body.autoTrafficPackageGB !== undefined || c.body.autoTrafficCycleLimitCents !== undefined) {
    delete instance.trafficPurchaseError;
  }
  log(db, c.user, `更新实例 #${instance.id} 设置`, { instanceId: instance.id }); return customerInstance(instance);
}));
addRoute('POST', '/instances/:id/power', 'customer', '{ action: start|stop|reboot } → Instance', async c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  const action = choose(c.body.action, 'action', ['start', 'stop', 'reboot']);
  let state = action === 'stop' ? 'stopped' : 'running';
  if (instance.pve?.vmid || instance.provisionMode !== 'mock') {
    if (!instance.pve?.vmid) throw fail(409, 'INSTANCE_POWER_UNAVAILABLE', '当前实例没有可用的电源管理接口');
    const driver = instanceDriverFor(c, instance);
    if (!driver) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '实例所属计算节点驱动未配置');
    const ioBeforePowerOn = action === 'start' ? await ensureManagedDiskIo(driver, instance) : null;
    const observed = await driver[action](instance.pve.vmid);
    if (ioBeforePowerOn?.status === 'pending') await ensureManagedDiskIo(driver, instance, { requireApplied: true });
    if (['running', 'stopped'].includes(observed?.status)) state = observed.status;
  }
  return c.write(db => {
    const row = instanceForActor(db, instance.id, c.user);
    row.status = state;
    row.updatedAt = now();
    log(db, c.user, `${instance.provisionMode === 'mock' ? '模拟' : ''}实例 #${row.id} ${action}`, { instanceId: row.id });
    return customerInstance(row);
  });
});
addRoute('POST', '/instances/:id/vnc', 'customer', '{} → { token, wsUrl, password?, expiresIn }', async c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  if (!instance.pve?.vmid) throw fail(409, 'INSTANCE_CONSOLE_UNAVAILABLE', '当前实例没有可用的 PVE 控制台');
  const driver = instanceDriverFor(c, instance);
  if (!driver) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '实例所属 PVE 驱动未配置');
  if (!c.vncBroker) throw fail(503, 'VNC_BROKER_NOT_CONFIGURED', '控制台代理未启用');
  const proxy = await driver.vnc(instance.pve.vmid);
  const token = c.vncBroker.issue({ userId: c.user.id, instanceId: instance.id, driver, proxy });
  const password = proxy?.password || proxy?.ticket || '';
  return { token, wsUrl: '/api/pve/ws?token=' + encodeURIComponent(token), ...(password ? { password } : {}), expiresIn: 60 };
});
// 串口终端与 VNC 控制台共用同一个 WebSocket 代理通道，票据同样一次性且绑定用户。
async function serialTicket(c, driver, vmid, instanceId) {
  let proxy;
  try {
    proxy = await driver.serial(vmid);
  } catch (error) {
    if (/serial/i.test(String(error?.message || ''))) {
      throw fail(409, 'INSTANCE_SERIAL_UNAVAILABLE', '该实例没有配置串行端口或系统未在串口上启用登录');
    }
    throw error;
  }
  const token = c.vncBroker.issue({ userId: c.user.id, instanceId, driver, proxy, serial: true });
  return { token, wsUrl: '/api/pve/ws?token=' + encodeURIComponent(token), expiresIn: 60 };
}
addRoute('POST', '/instances/:id/serial', 'customer', '{} → { token, wsUrl, expiresIn }', async c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  if (!instance.pve?.vmid) throw fail(409, 'INSTANCE_SERIAL_UNAVAILABLE', '当前实例没有可用的串口终端');
  const driver = instanceDriverFor(c, instance);
  if (!driver) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '实例所属 PVE 驱动未配置');
  if (!c.vncBroker) throw fail(503, 'VNC_BROKER_NOT_CONFIGURED', '控制台代理未启用');
  return serialTicket(c, driver, instance.pve.vmid, instance.id);
});
addRoute('POST', '/instances/:id/password', 'customer', '{ password } → Instance', async c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  const password = String(c.body.password || '');
  if (password.length < 10 || password.length > 128) invalid('password');
  const encryptedPassword = c.vault?.encrypt(password);
  const driver = instanceDriverFor(c, instance);
  if (!instance.pve?.vmid || typeof driver?.agentSetPassword !== 'function') throw fail(409, 'INSTANCE_PASSWORD_UNAVAILABLE', '当前实例没有可用的密码重置接口');
  const windows = instance.guestOsFamily === 'windows' || guestFamily(c.liveVmConfig) === 'windows';
  if (windows && !validWindowsPassword(password)) throw fail(400, 'INVALID_WINDOWS_PASSWORD', 'Windows 密码须包含至少三类字符（大写字母、小写字母、数字、符号），且不能包含 Administrator');
  const username = windows ? 'Administrator' : (instance.initialUser || 'root');
  const method = await setGuestPassword(driver, instance.pve.vmid, username, password, c.liveVmConfig, windows);
  return c.write(db => {
    const row = instanceForActor(db, instance.id, c.user);
    if (method !== 'cloud-init') {
      if (windows) Object.assign(row, { initialUser: username, guestOsFamily: 'windows' });
      row.rootPasswordSet = true;
      if (encryptedPassword) row.initialPasswordEnc = encryptedPassword;
      row.passwordUpdatedAt = now();
    }
    row.passwordMethod = method;
    row.updatedAt = now();
    log(db, c.user, `实例 #${row.id} ${method === 'cloud-init' ? '已写入引导密码配置，未确认生效' : '重置登录密码'}`, { instanceId: row.id });
    return customerInstance(row);
  });
});
const vmMetricTimeframes = ['hour', 'day', 'week', 'month', 'year'];
function vmMetricValue(raw, scale, precision = 2) {
  if (raw == null || raw === '' || !Number.isFinite(Number(raw))) return null;
  return Number((Number(raw) * scale).toFixed(precision));
}
function vmMetricPoints(rrd) {
  if (!Array.isArray(rrd)) return [];
  const points = rrd.filter(p => p?.time && Number.isFinite(Number(p.time))).map(p => ({
    time: Number(p.time) * 1000,
    cpu: vmMetricValue(p.cpu, 100),
    memUsedGB: vmMetricValue(p.mem, 1 / 1024 ** 3),
    memTotalGB: vmMetricValue(p.maxmem, 1 / 1024 ** 3),
    netInMbps: vmMetricValue(p.netin, 8 / 1e6, 3),
    netOutMbps: vmMetricValue(p.netout, 8 / 1e6, 3),
    diskReadMBps: vmMetricValue(p.diskread, 1 / 1024 ** 2),
    diskWriteMBps: vmMetricValue(p.diskwrite, 1 / 1024 ** 2),
  }));
  // Omit empty buckets at the edges but retain gaps between actual samples.
  const hasValues = ({ time, ...values }) => Object.values(values).some(value => value !== null);
  const first = points.findIndex(hasValues);
  return first === -1 ? [] : points.slice(first, points.findLastIndex(hasValues) + 1);
}

addRoute('GET', '/instances/:id/metrics', 'customer', '?timeframe=hour|day|week|month|year → InstanceMetrics', async c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  const timeframe = choose(c.url.searchParams.get('timeframe') || 'hour', 'timeframe', vmMetricTimeframes);
  const driver = instanceDriverFor(c, instance);
  let points = [];
  let source = 'none';
  let live = null;
  if (driver && instance.pve?.vmid) {
    try {
      const [rrd, st] = await Promise.all([
        typeof driver.metrics === 'function' ? driver.metrics(instance.pve.vmid, timeframe).catch(() => []) : [],
        typeof driver.status === 'function' ? driver.status(instance.pve.vmid).catch(() => null) : null,
      ]);
      if (st) {
        live = {
          status: st.status || 'running',
          cpu: Number(st.cpu || 0),
          mem: Number(st.mem || 0),
          maxmem: Number(st.maxmem || (instance.product?.memory || 1) * 1024 ** 3),
          uptime: Number(st.uptime || 0),
          netin: Number(st.netin || 0),
          netout: Number(st.netout || 0),
        };
      }
      points = vmMetricPoints(rrd);
      if (points.length) source = 'pve';
    } catch { /* fallback below */ }
  }
  return { timeframe, source, live, points };
});
addRoute('GET', '/instances/:id/credentials', 'customer', '无 → { username, password }', c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  requireLiveInstance(instance);
  let initialPassword = '';
  if (instance.initialPasswordEnc && c.vault) {
    try { initialPassword = c.vault.decrypt(instance.initialPasswordEnc); } catch { initialPassword = ''; }
  }
  return { username: instance.initialUser || 'root', password: initialPassword };
});
// Keep the instance lock across the disk change and the confirmed power operation.
async function restartAfterDiskChange(c, instanceId, driver, orderId) {
  if (c.body.restartConfirmed !== true) return {};
  await c.store.persist?.();
  const db = c.store.read();
  const instance = instanceForActor(db, instanceId, c.user);
  const vmid = instance.pve.vmid;
  let restartStatus = 'unknown';
  try {
    requireLiveInstance(instance);
    const config = await verifyVmBinding(db, instance, driver);
    const power = await observedPowerStatus(driver, vmid);
    if (power && !config.lock && !(Date.parse(instance.expiresAt) <= Date.now())) {
      if (power === 'stopped') await ensureManagedDiskIo(driver, instance);
      await driver[power === 'running' ? 'reboot' : 'start'](vmid);
      for (let attempt = 0; attempt < 10; attempt++) {
        if (attempt) await new Promise(resolve => setTimeout(resolve, 500));
        if (await observedPowerStatus(driver, vmid) !== 'running') continue;
        await ensureManagedDiskIo(driver, instance, { requireApplied: true });
        restartStatus = power === 'running' ? 'restarted' : 'started';
        break;
      }
    }
  } catch {
    // The disk change is already committed. Report a partial result, never retry the purchase.
    restartStatus = 'failed';
  }
  return c.write(next => {
    const row = get(next, 'instances', instanceId);
    if (orderId) get(next, 'orders', orderId).restartStatus = restartStatus;
    if (['restarted', 'started'].includes(restartStatus) && !row.lifecycleAction) row.status = 'running';
    log(next, c.user, `实例 #${instanceId} 磁盘变更后电源操作：${restartStatus}`, { instanceId });
    return { restartStatus };
  });
}

async function reserveDiskChange(c, instance, { sizeGB, curSizeGB, reqKey, payload, chargedCents, monthlyDelta, systemPlan, node }) {
  const system = Boolean(systemPlan);
  const diskName = system ? '系统盘' : '数据盘';
  const newMonthlyPrice = Number(instance.monthlyPrice || 0) + monthlyDelta;
  if (!Number.isSafeInteger(newMonthlyPrice)) conflict('续费月价超出支持范围');
  // Reserve funds and persist the intent before the node receives a write.
  const orderId = c.write((db) => {
    const row = instanceForActor(db, instance.id, c.user);
    if (reqKey && db.idempotency.some(item => item.userId === c.user.id && item.key === reqKey)) conflict('请求编号已用于其他操作');
    if (system && node && !canFitNode(db, node.id, { cpu: 0, memoryMB: 0, diskGB: sizeGB - curSizeGB })) {
      throw fail(409, 'NODE_CAPACITY_INSUFFICIENT', '节点剩余存储容量不足，无法扩容系统盘');
    }
    const owner = get(db, 'users', row.userId);
    if (chargedCents > 0 && owner.balance < chargedCents) {
      throw fail(409, 'INSUFFICIENT_FUNDS', system ? '钱包余额不足以支付系统盘费用' : '钱包余额不足以支付数据盘费用');
    }
    const order = addRow(db, 'orders', {
      userId: owner.id,
      type: '升降级订单',
      status: 'provisioning',
      productId: row.productId,
      product: {
        ...(row.product || {}),
        monthlyPrice: newMonthlyPrice,
        ...(system ? { disk: sizeGB } : {
          addonPrices: { ...row.product?.addonPrices, dataDiskDelta: monthlyDelta, dataDiskAction: curSizeGB > 0 ? 'resized' : 'attached' },
        }),
      },
      months: 1,
      quantity: 1,
      image: row.image || '',
      monthlyPrice: newMonthlyPrice,
      total: chargedCents,
      instanceIds: [row.id],
      payment: '钱包',
      ...(system ? {
        requestedSystemDiskGB: sizeGB, monthlyDelta, hardwareVerification: { disk: systemPlan },
        nodeId: node?.id, reservedDiskGB: sizeGB - curSizeGB,
      } : { requestedDataDiskGB: sizeGB }),
      deliveryMode: row.deliveryMode || (row.pve ? 'pve' : ''),
    });
    row.pendingBillingChange = { orderId: order.id, operation: system ? 'resize-disk' : 'data-disk', requestedAt: now() };
    if (chargedCents > 0) {
      money(db, owner, -chargedCents, '升降级订单', `实例 #${row.id} ${curSizeGB > 0 ? '扩容' : '添加'}${diskName}至 ${sizeGB}GB`, order.id, c.user.id);
    }
    if (reqKey) {
      db.idempotency.push({ userId: c.user.id, key: reqKey, payload, orderId: order.id });
    }
    return order.id;
  });

  await c.store.persist?.();
  return orderId;
}

function systemDiskResponse(db, instanceId, orderId) {
  const order = get(db, 'orders', orderId);
  return {
    ...customerInstance(get(db, 'instances', instanceId)), order: publicOrder(order),
    chargedCents: order.total, monthlyDelta: order.monthlyDelta, restartStatus: order.restartStatus,
  };
}

addRoute('POST', '/instances/:id/resize-disk', 'customer', '{ sizeGB, requestId?, restartConfirmed?, maxChargeCents?, monthlyDelta? } → Instance + { order?, chargedCents?, monthlyDelta? }', async c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  const sizeGB = integer(c.body.sizeGB, 'sizeGB', 1, 4096);
  const reqKey = c.body.requestId ? text(c.body.requestId, 'requestId', 8, 100) : '';
  const payload = JSON.stringify({ operation: 'resize-disk', instanceId: instance.id, sizeGB });
  const prior = reqKey && c.db.idempotency.find(row => row.userId === c.user.id && row.key === reqKey);
  if (prior) {
    if (prior.payload !== payload) conflict('请求编号已用于其他操作');
    const order = get(c.db, 'orders', prior.orderId, instance.userId);
    if (order.status !== 'fulfilled') throw fail(409, 'INSTANCE_BILLING_PENDING', '系统盘变更待核对，未重复提交或扣款');
    return systemDiskResponse(c.db, instance.id, order.id);
  }
  if (instance.pendingBillingChange) throw fail(409, 'INSTANCE_BILLING_PENDING', '实例有待核对的费用变更，暂不能再次提交');
  const curSizeGB = Number(instance.product?.disk || 0);
  if (sizeGB <= curSizeGB) conflict('新磁盘容量必须大于当前容量');
  const driver = instanceDriverFor(c, instance);
  if (typeof driver?.resizeSystemDisk !== 'function' || !instance.pve?.vmid) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '实例所属 PVE 驱动未配置');
  // Operators managing someone else's VM must never debit the owner's wallet.
  if (canManageInstanceAsOperator(instance, c.user)) {
    await driver.resizeSystemDisk(instance.pve.vmid, sizeGB);
    c.write(db => applySystemDiskSize(db, instanceForActor(db, instance.id, c.user), sizeGB, c.user));
    const restart = await restartAfterDiskChange(c, instance.id, driver);
    return { ...customerInstance(get(c.store.read(), 'instances', instance.id)), ...restart };
  }

  const deltaGB = sizeGB - curSizeGB;
  const unit = unitAddonMonthlyPrice(instance, 'dataDisk');
  if (!unit) throw fail(409, 'SYSTEM_DISK_PRICE_UNAVAILABLE', '未配置系统盘扩容单价，请联系管理员');
  const quote = systemDiskQuote(unit, deltaGB, instance.expiresAt);
  if (!quote) conflict('请先核对实例有效期和系统盘配置');
  if ((c.body.maxChargeCents != null && quote.chargedCents > integer(c.body.maxChargeCents, 'maxChargeCents', 0, Number.MAX_SAFE_INTEGER))
    || (c.body.monthlyDelta != null && quote.monthlyDelta !== c.body.monthlyDelta)) conflict('扩容费用已变更，请刷新后重新确认');
  const node = instanceNodeFor(c.db, instance);
  const config = c.liveVmConfig;
  const disk = pveVmDisks(config).find(item => item.system);
  if (config?.lock || !disk || !curSizeGB || disk.sizeGB !== curSizeGB) conflict('无法确认系统盘当前容量，请联系管理员核对');
  const systemPlan = { disk: disk.slot, volume: pveDiskParts(config[disk.slot]).volume, action: 'resized' };
  const orderId = await reserveDiskChange(c, instance, { sizeGB, curSizeGB, reqKey, payload, ...quote, systemPlan, node });
  try {
    await driver.resizeSystemDisk(instance.pve.vmid, sizeGB, config);
    const applied = await verifyVmBinding(c.store.read(), instance, driver, { current: typeof driver.currentConfig === 'function' });
    if (applied.lock || !matchesHardwareDisk(applied, get(c.store.read(), 'orders', orderId), systemPlan, instance.pve.vmid)) {
      conflict('节点尚未确认系统盘目标容量');
    }
  } catch (error) { await recordPendingHardwareError(c, orderId, error); }
  c.write(db => settleDiskChange(db, instanceForActor(db, instance.id, c.user), get(db, 'orders', orderId), systemPlan, c.user));
  await restartAfterDiskChange(c, instance.id, driver, orderId);
  return systemDiskResponse(c.store.read(), instance.id, orderId);
});
addRoute('POST', '/instances/:id/data-disk', 'customer', '{ sizeGB, requestId?, restartConfirmed? } → { instance, order, chargedCents, monthlyDelta, action, disk }', async c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  if (instance.userId !== c.user.id) forbidden();
  if (instance.status === 'deleted') conflict('已删除实例不可操作');
  if (instance.kind !== 'cloud') conflict('仅云服务器支持添加或升级数据盘');

  const disks = c.liveVmConfig && extractPveVmSpecs(c.liveVmConfig);
  const dataDiskSlot = instance.pve?.dataDiskSlot || disks?.dataDiskSlot || '';
  const curSizeGB = Number((isClaimedVm(c.db, instance) ? disks?.dataDiskGB : instance.options?.dataDisk) ?? instance.options?.dataDisk ?? 0);
  const sizeGB = integer(Number(c.body?.sizeGB), 'sizeGB', 100, 4096);
  if (sizeGB % 100 !== 0) invalid('sizeGB');

  const reqKey = c.body?.requestId ? text(c.body.requestId, 'requestId', 8, 100) : '';
  if (reqKey) {
    const prior = (c.db.idempotency || []).find((row) => row.userId === c.user.id && row.key === reqKey);
    if (prior) {
      if (prior.payload !== JSON.stringify({ instanceId: instance.id, sizeGB })) conflict('请求编号已用于其他操作');
      const latestInst = get(c.db, 'instances', instance.id);
      const existingOrder = get(c.db, 'orders', prior.orderId, instance.userId);
      if (existingOrder.status !== 'fulfilled') throw fail(409, 'INSTANCE_BILLING_PENDING', '数据盘变更待核对，未重复提交或扣款');
      return {
        instance: customerInstance(latestInst),
        order: existingOrder,
        restartStatus: existingOrder.restartStatus,
        chargedCents: Number(existingOrder.total || 0),
        monthlyDelta: Number(existingOrder.product?.addonPrices?.dataDiskDelta || 0),
        action: existingOrder.product?.addonPrices?.dataDiskAction || (curSizeGB > 0 ? 'resized' : 'attached'),
        disk: existingOrder.product?.addonPrices?.dataDiskSlot || 'scsi1',
      };
    }
  }

  if (instance.pendingBillingChange) throw fail(409, 'INSTANCE_BILLING_PENDING', '实例有待核对的费用变更，暂不能再次提交');
  if (sizeGB <= curSizeGB) conflict('目标数据盘容量必须大于当前容量，且每档 100GB');

  const deltaGB = sizeGB - curSizeGB;
  const node = instanceNodeFor(c.db, instance);
  if (node && !canFitNode(c.db, node.id, { cpu: 0, memoryMB: 0, diskGB: 0, dataDiskGB: deltaGB })) {
    throw fail(409, 'NODE_CAPACITY_INSUFFICIENT', `节点 ${node.id} 剩余存储容量不足，无法分配 ${deltaGB}GB 数据盘`);
  }

  const unitPer100GB = unitAddonMonthlyPrice(instance, 'dataDisk');
  const addonCost = Math.ceil(deltaGB / 100) * unitPer100GB;
  const oneTime = hasUnlimitedTerm(instance) || isProductlessVm(instance);
  const monthlyDelta = oneTime ? 0 : addonCost;
  const chargedCents = oneTime ? addonCost : remainingProratedCents(instance, monthlyDelta);
  const driver = instanceDriverFor(c, instance);
  if (!driver || !instance.pve?.vmid || typeof driver.resizeOrAttachDataDisk !== 'function') {
    throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '实例所属节点驱动未配置或不支持在线挂载数据盘');
  }

  const orderId = await reserveDiskChange(c, instance, {
    sizeGB, curSizeGB, reqKey, payload: JSON.stringify({ instanceId: instance.id, sizeGB }), chargedCents, monthlyDelta,
  });
  let diskResult;
  try {
    diskResult = await driver.resizeOrAttachDataDisk(instance.pve.vmid, {
      targetSizeGB: sizeGB, dataDiskSlot, existingSizeGB: curSizeGB,
      storage: node?.pve?.storage || undefined,
      diskIoLimits: instanceDiskIoLimits(instance),
      onPrepared: async plan => {
        c.write(db => { get(db, 'orders', orderId).hardwareVerification = { disk: plan }; });
        await c.store.persist?.();
      },
    });
  } catch (error) {
    if (['PVE_DATA_DISK_UNVERIFIED', 'PVE_DATA_DISK_SLOT_UNAVAILABLE', 'PVE_DATA_DISK_INVALID'].includes(error.code)) {
      c.write(db => {
        const row = instanceForActor(db, instance.id, c.user);
        const order = get(db, 'orders', orderId);
        Object.assign(order, { status: 'refunded', refundedAt: now() });
        delete row.pendingBillingChange;
        if (chargedCents > 0) money(db, get(db, 'users', row.userId), chargedCents, '退款', '数据盘配置校验未通过，退回预留金额', order.id, c.user.id);
        db.idempotency = db.idempotency.filter(item => item.orderId !== order.id || item.userId !== c.user.id);
      });
      await c.store.persist?.();
      throw error;
    }
    await recordPendingHardwareError(c, orderId, error);
  }

  c.write(db => {
    const row = instanceForActor(db, instance.id, c.user);
    settleDiskChange(db, row, get(db, 'orders', orderId), diskResult, c.user);
  });
  const restart = await restartAfterDiskChange(c, instance.id, driver, orderId);
  return {
    ...restart,
    instance: customerInstance(get(c.store.read(), 'instances', instance.id)),
    order: get(c.store.read(), 'orders', orderId),
    chargedCents,
    monthlyDelta,
    action: diskResult.action,
    disk: diskResult.disk,
    ...(diskResult.diskIoStatus ? { diskIoStatus: diskResult.diskIoStatus } : {}),
  };
});
const rawVmLocks = new WeakMap();
async function withRawVmLock(store, nodeId, vmid, operation) {
  let locks = rawVmLocks.get(store);
  if (!locks) rawVmLocks.set(store, locks = new Set());
  const key = `${nodeId}:${vmid}`;
  const deletingGateway = store.read().asyncJobs.some(job => job.type === 'node_component_delete' && job.targetId === nodeId
    && ['pending', 'running'].includes(job.status) && String(job.payload?.gateway?.vmid) === String(vmid));
  if (locks.has(key) || deletingGateway || transferReservesVm(store.read(), nodeId, vmid)) throw fail(409, 'PVE_VM_BUSY', '该虚拟机正在执行其他管理操作，请稍后重试');
  locks.add(key);
  try { return await operation(); }
  finally { locks.delete(key); }
}
async function changeVmRescue(c, { instance, driver, vmid, nodeId, node }) {
  const mode = choose(c.body.mode, 'mode', ['enter', 'exit']);
  const rawKey = `${nodeId}:${vmid}`;
  const plan = instance ? instance.rescuePlan : c.db.unmanagedVmRescue?.[rawKey];
  if (mode === 'enter' && (plan || instance?.rescueMode)) conflict('请先恢复原引导，再进入救援模式');
  if (mode === 'exit' && !plan && !instance?.rescueMode) conflict('没有该虚拟机的救援恢复记录');
  const requestedOs = c.body.osType ? choose(c.body.osType, 'osType', ['linux', 'windows', 'auto']) : 'auto';
  const config = c.liveVmConfig || (requestedOs === 'auto' && !instance ? await driver.config?.(vmid) : null);
  const osHint = instance?.image || config?.ostype || '';
  const rescueOs = mode === 'exit' && instance?.rescueOs ? instance.rescueOs
    : requestedOs === 'auto' ? (/win/i.test(osHint) ? 'windows' : 'linux') : requestedOs;
  const iso = rescueOs === 'windows' ? (node?.pve?.winRescueIso || '') : (node?.pve?.rescueIso || (!node && process.env.PVE_RESCUE_ISO) || '');
  const savePlan = (db, next) => {
    if (instance) {
      const row = get(db, 'instances', instance.id);
      if (next) row.rescuePlan = next;
      else delete row.rescuePlan;
    } else {
      db.unmanagedVmRescue ||= {};
      if (next) db.unmanagedVmRescue[rawKey] = next;
      else delete db.unmanagedVmRescue[rawKey];
    }
  };
  let prepared;
  const result = await driver.rescue(vmid, {
    mode,
    iso,
    plan,
    boot: instance?.rescueBoot || '',
    cdSlot: instance?.rescueCdSlot || '',
    previousSlotValue: instance?.rescuePrevSlotVal || '',
    requireIdentity: !instance?.pve?.identity,
    autoRestart: true,
    onPrepared: async next => {
      prepared = next;
      c.write(db => savePlan(db, next));
      await c.store.persist?.();
    },
  });
  return c.write(db => {
    savePlan(db, mode === 'enter' && prepared ? { ...prepared, phase: 'active' } : null);
    if (!instance) {
      log(db, c.user, `虚拟机 ${nodeId}/${vmid} ${mode === 'enter' ? '进入' : '退出'}救援模式并自动重启`);
      return { vmid, mode, restarted: Boolean(result?.restarted) };
    }
    const row = get(db, 'instances', instance.id);
    row.rescueMode = mode === 'enter';
    row.rescueOs = mode === 'enter' ? rescueOs : '';
    delete row.rescueCdSlot;
    delete row.rescueBoot;
    delete row.rescuePrevSlotVal;
    if (row.status === 'stopped') row.status = 'active';
    row.updatedAt = now();
    log(db, c.user, `实例 #${row.id} ${mode === 'enter' ? '进入' : '退出'}救援模式并自动重启`, { instanceId: row.id });
    return customerInstance(row);
  });
}
addRoute('POST', '/instances/:id/rescue', 'customer', '{ mode: enter|exit, osType?: linux|windows|auto } → Instance', async c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  const driver = instanceDriverFor(c, instance);
  if (typeof driver?.rescue !== 'function') throw fail(409, 'PVE_RESCUE_UNAVAILABLE', '实例没有可用的救援接口');
  return changeVmRescue(c, { instance, driver, vmid: instance.pve.vmid, node: instanceNodeFor(c.db, instance) });
});
addRoute('GET', '/instances/:id/nat-rules', 'customer', '无 → { maxRules, rules }', c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  const node = instanceNodeFor(c.db, instance);
  const instanceId = Number(c.params.id);
  const canManage = canManageInstanceAsOperator(instance, c.user);
  const rules = (c.db.natRules || [])
    .filter(row => Number(row.instanceId) === instanceId && (canManage || row.userId === c.user.id))
    .map(({ importedDnat, ...rule }) => rule);
  return { maxRules: resolveNatRuleLimit(instance, node, c.db), rules };
});
addRoute('POST', '/instances/:id/nat-rules', 'customer', '{ publicPort?, privatePort?, privateIp?, protocol? } → NatRule', async c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  if (!instance.pve?.vmid) conflict('实例没有可用的 PVE 虚拟机');
  if (instance.networkMode === 'dedicated') conflict('独立公网实例无需配置爱快 NAT 映射');
  const node = instanceNodeFor(c.db, instance);
  if (!node) throw fail(503, 'COMPUTE_NODE_NOT_FOUND', '实例所属计算节点不存在');
  const rule = await createNatMapping(c.store, (target) => createIkuaiClient(target, c.vault), node, instance, c.body);
  return rule;
});
addRoute('DELETE', '/instances/:id/nat-rules/:ruleId', 'customer', '路径 ruleId → { id }', async c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  const rule = (c.db.natRules || []).find((row) => row.id === c.params.ruleId && row.instanceId === instance.id && (canManageInstanceAsOperator(instance, c.user) || row.userId === c.user.id));
  if (!rule) notFound();
  return removeNatMapping(c.store, (node) => createIkuaiClient(node, c.vault), rule);
});
function configuredNetworkDriver(c, instance, operation) {
  if (instance.pendingBillingChange) conflict('实例有配置操作待核对');
  if (instance.pendingNetworkChange && instance.pendingNetworkChange.operation !== operation) throw fail(409, 'NETWORK_CHANGE_PENDING', '实例有待核对的网络变更，请联系管理员');
  const driver = instanceDriverFor(c, instance);
  if (!instance.pve?.vmid || typeof driver?.configure !== 'function') throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '节点驱动未配置或不支持下发网络设置');
  return driver;
}

function reserveInstanceAddress(c, instance, node, poolType, operation, chargeCents = 0, monthlyDelta = 0, validate = () => {}) {
  return c.write(db => {
    const row = instanceForActor(db, instance.id, c.user);
    const pending = row.pendingNetworkChange;
    if (pending) {
      const existing = db.ipAddresses.find(item => item.id === pending.entryId && item.instanceId === row.id && item.status === 'reserved' && item.nodeId === node.id && item.poolType === poolType);
      if (pending.operation !== operation || !existing) throw fail(409, 'NETWORK_CHANGE_PENDING', '无法核对上次保留的地址，请联系管理员');
      validate(existing);
      return { ...existing, chargeCents: pending.chargeCents, monthlyDelta: pending.monthlyDelta };
    }
    const owner = get(db, 'users', row.userId);
    if (chargeCents > 0 && owner.balance < chargeCents) throw fail(409, 'INSUFFICIENT_FUNDS', '钱包余额不足以支付新增地址费用');
    const entry = allocateAddress(db, { nodeId: node.id, poolType });
    if (!entry) throw fail(409, 'IP_POOL_EXHAUSTED', '节点地址库暂无可用地址');
    validate(entry);
    Object.assign(entry, { instanceId: row.id, orderId: row.orderId || null, updatedAt: now() });
    row.pendingNetworkChange = { operation, entryId: entry.id, chargeCents, monthlyDelta, requestedAt: now() };
    if (chargeCents > 0) money(db, owner, -chargeCents, '升降级订单', '新增地址预留费用', row.orderId || null, c.user.id);
    return { ...entry, chargeCents, monthlyDelta };
  });
}

async function applyNetworkChange(c, instance, driver, patch, afterConfigure) {
  await c.store.persist?.();
  try {
    await driver.configure(instance.pve.vmid, patch);
    await afterConfigure?.();
  } catch (error) {
    c.write(db => log(db, c.user, '实例 #' + instance.id + ' 网络下发结果待核对（' + String(error.code || 'UNKNOWN').slice(0, 80) + '）', { instanceId: instance.id }));
    await c.store.persist?.();
    throw fail(502, 'NETWORK_CHANGE_RECONCILIATION_REQUIRED', '网络变更待核对。重试同一操作会继续使用原地址和预留费用');
  }
}

function completeNetworkChange(db, row, entry) {
  Object.assign(db.ipAddresses.find(item => item.id === entry.id), { status: 'allocated', updatedAt: now() });
  delete row.pendingNetworkChange;
  row.updatedAt = now();
}

function clearSupersededNicAllocation(instance, appliedNetwork) {
  if (trafficExhausted(instance) || instance.trafficThrottledAt) return;
  const saved = instance.nicBandwidthAllocation;
  if (!saved) return;
  const slots = pveNicSlots(appliedNetwork);
  const limitedSlots = slots.filter(slot => readPveNicBandwidth(appliedNetwork[slot]) > 0);
  if (slots.length && (limitedSlots.length !== Object.keys(saved).length
      || limitedSlots.some(slot => readPveNicBandwidth(appliedNetwork[slot]) !== saved[slot]))) {
    delete instance.nicBandwidthAllocation;
  }
}

async function assignInstanceAddress(c, family) {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  const v6 = family === 6;
  const key = v6 ? 'ipv6' : 'ipv4';
  if (!v6 && instance.networkMode !== 'dedicated') conflict('NAT 模式下不允许添加独立 IPv4，请先切换为独立公网 IP 模式');
  const count = integer(c.body?.count ?? 1, 'count', 1, 16);
  if (count !== 1 || instance[key + 'Addresses']?.length || isIP(instance[key] || '') === family || isIP(instance.ip || '') === family) {
    throw fail(409, 'MULTIPLE_IPS_UNSUPPORTED', '当前模板每台实例只支持一个 IPv4 和一个 IPv6');
  }
  const node = instanceNodeFor(c.db, instance);
  if (!node) throw fail(503, 'COMPUTE_NODE_NOT_FOUND', '实例所属计算节点不存在');
  const resolved = resolveNodeNetwork(c.db, node.id, instance.networkMode === 'dedicated' ? 'dedicated' : 'nat');
  if (v6 && resolved.ipv6Mode !== 'pool') throw fail(409, 'IPV6_DISABLED_ON_NODE', '当前节点未启用独立 IPv6 地址库');
  const driver = configuredNetworkDriver(c, instance, key);
  const live = c.liveVmConfig || {};
  const monthlyDelta = unitAddonMonthlyPrice(instance, key);
  const chargedCents = remainingProratedCents(instance, monthlyDelta);
  const existingSlots = pveNicSlots(live);
  const primarySlot = existingSlots[0] || 'net0';
  const nics = pveNetworkInterfaces(live);
  const primaryBridge = nics[0]?.bridge || instance.bridge || resolved.bridge;
  const primaryVlan = nics.length ? nics[0].vlanTag : instance.networkProfile?.vlanTag;
  const ipv6Vlan = resolved.ipv6VlanTag || null;
  const addressBridge = entry => entry.bridgeOverride || resolved.ipv6Bridge || resolved.bridge;
  const needsSecondNic = entry => v6 && Boolean(addressBridge(entry) && (instance.networkMode === 'nat'
    || addressBridge(entry) !== primaryBridge || ipv6Vlan !== (primaryVlan || null)));
  const ipv6SlotFor = entry => nics.find(nic => nic.slot !== primarySlot && nic.bridge === addressBridge(entry)
    && nic.vlanTag === (ipv6Vlan || null) && nic.ipv6 === entry.ip)?.slot
    || Array.from({ length: 32 }, (_, index) => `net${index}`).find(slot => slot !== primarySlot && !live[slot]);
  const entry = reserveInstanceAddress(c, instance, node, v6 ? 'ipv6' : 'public', key, chargedCents, monthlyDelta, address => {
    if (needsSecondNic(address) && !ipv6SlotFor(address)) conflict('没有可用网卡槽位，请联系管理员');
  });
  const bridge = addressBridge(entry);
  const useDualNic = needsSecondNic(entry);
  const v6Part = v6 ? 'ip6=' + entry.ip + '/' + (entry.prefix || 64) + (entry.gateway ? ',gw6=' + entry.gateway : '') : '';
  const patch = live.digest ? { digest: live.digest } : {};
  if (useDualNic) {
    const ipv6Slot = ipv6SlotFor(entry);
    patch[`ipconfig${ipv6Slot.slice(3)}`] = v6Part;
    if (!live[ipv6Slot]) patch[ipv6Slot] = netString(bridge, resolved.ipv6VlanTag);
  } else {
    const configKey = `ipconfig${primarySlot.slice(3)}`;
    const ipv4 = instance.ipv4 || (isIP(instance.ip || '') === 4 ? instance.ip : '');
    const old = String(live[configKey] || buildIpConfig0(ipv4, instance.networkProfile?.prefix, instance.networkProfile?.gateway) || '').split(',').filter(Boolean);
    const unchanged = old.filter(part => !(v6 ? /^(ip6|gw6)=/ : /^(ip|gw)=/).test(part));
    patch[configKey] = [...unchanged, v6 ? v6Part : buildIpConfig0(entry.ip, entry.prefix, entry.gateway)].join(',');
  }
  const nextNetwork = { ...live, ...patch };
  const previousRateSlots = pveBandwidthNicSlots(live);
  const nextRateSlots = pveBandwidthNicSlots(nextNetwork);
  const topologyChanged = nextRateSlots.length !== previousRateSlots.length
    || nextRateSlots.some((slot, index) => slot !== previousRateSlots[index]);
  Object.assign(patch, topologyChanged && (instance.product?.bandwidth != null || trafficExhausted(instance))
    ? pveNicBandwidthPatch(nextNetwork, trafficNicLimits(instance, nextRateSlots))
    : pveNicBandwidthPatch(nextNetwork, {}));
  await applyNetworkChange(c, instance, driver, patch);
  const updated = c.write(db => {
    const row = instanceForActor(db, instance.id, c.user);
    const requestedAt = row.pendingNetworkChange?.requestedAt;
    completeNetworkChange(db, row, entry);
    row[key] = entry.ip;
    row[key + 'Addresses'] = [entry.ip];
    row.monthlyPrice = Number(row.monthlyPrice || 0) + Number(entry.monthlyDelta || 0);
    row.options = { ...(row.options || {}), [key]: 1 };
    row.networkProfile ||= {};
    clearSupersededNicAllocation(row, { ...live, ...patch });
    if (v6) {
      row.ipv6Addon = { ip: entry.ip, chargedCents: entry.chargeCents, monthlyCents: entry.monthlyDelta,
        startAt: requestedAt, endAt: row.expiresAt, userId: row.userId, slot: useDualNic ? ipv6SlotFor(entry) : null };
      if (!row.ip) row.ip = entry.ip;
      Object.assign(row.networkProfile, { ipv6Mode: 'pool', ipv6Prefix: entry.prefix || 64, ipv6Gateway: entry.gateway || '' });
      if (useDualNic) {
        row.dualNic = true;
        row.bridge1 ||= bridge;
        Object.assign(row.networkProfile, { bridge1: row.bridge1, vlanTag1: resolved.ipv6VlanTag });
      }
    } else {
      row.ip = entry.ip;
      row.sshEndpoint = entry.ip + ':22';
      Object.assign(row.networkProfile, { prefix: entry.prefix || 24, gateway: entry.gateway || '' });
    }
    log(db, c.user, '实例 #' + row.id + ' 分配独立 IPv' + family + ' ' + entry.ip, { instanceId: row.id });
    return customerInstance(row);
  });
  const powerStatus = await observedPowerStatus(driver, instance.pve.vmid);
  return { instance: updated, added: [entry.ip], chargedCents: entry.chargeCents, powerStatus };
}

addRoute('POST', '/instances/:id/ipv4', 'customer', '{ count?: number } → { instance, added, chargedCents, powerStatus }', c => assignInstanceAddress(c, 4));
addRoute('POST', '/instances/:id/ipv6', 'customer', '{ count?: number } → { instance, added, chargedCents, powerStatus }', c => assignInstanceAddress(c, 6));

function ipv6RemovalTargets(instance, live, addresses) {
  const slots = pveNicSlots(live);
  const automatic = !addresses.size && usesManagedSlaac(instance);
  const targets = pveNetworkInterfaces(live).filter(nic => addresses.has(canonicalIpAddress(nic.ipv6)) || (automatic && nic.ipv6Auto));
  if (addresses.size ? [...addresses].some(ip => !targets.some(nic => canonicalIpAddress(nic.ipv6) === ip)) : !targets.length) {
    throw fail(409, 'IPV6_CONFIG_UNVERIFIED', '未能在虚拟机网卡配置中核对 IPv6，请联系管理员');
  }
  return targets.map(nic => ({ slot: nic.slot, ip6: nic.ipv6 ? canonicalIpAddress(nic.ipv6) : '',
    removeNic: nic.slot !== slots[0] && !nic.ip && !nic.ipv4Auto
      && (instance.ipv6Addon?.slot === nic.slot || (nic.slot === 'net1' && nic.bridge === instance.networkProfile?.bridge1)) }));
}

function ipv6RemovalPatch(instance, live, change) {
  const next = { ...live };
  const patch = {};
  const deleted = [];
  for (const { slot, ip6, removeNic } of change.targets) {
    const key = `ipconfig${slot.slice(3)}`;
    const fields = String(live[key] || '').split(',').filter(Boolean);
    const applied = fields.find(field => field.startsWith('ip6='))?.slice(4).split('/')[0];
    if (applied && (ip6 ? canonicalIpAddress(applied) !== ip6 : !['auto', 'dhcp'].includes(applied))) {
      throw fail(409, 'IPV6_CONFIG_UNVERIFIED', '未能在虚拟机网卡配置中核对 IPv6，请联系管理员');
    }
    const remaining = fields.filter(field => !/^(?:ip6|gw6)=/.test(field)).join(',');
    if (remaining) {
      if (live[key] !== remaining) patch[key] = next[key] = remaining;
    } else if (live[key]) {
      deleted.push(key);
      delete next[key];
    }
    if (removeNic && live[slot] && !remaining) {
      deleted.push(slot);
      delete next[slot];
    }
  }
  if (deleted.length) patch.delete = deleted.join(',');
  const oldSlots = pveBandwidthNicSlots(live);
  const newSlots = pveBandwidthNicSlots(next);
  if (oldSlots.join(',') !== newSlots.join(',') && instance.product?.bandwidth != null && !isProductlessVm(instance)) {
    Object.assign(patch, pveNicBandwidthPatch(next, trafficNicLimits(instance, newSlots)));
  }
  return patch;
}

async function removeInstanceIpv6(c) {
  const instance = firewallInstanceForActor(c.db, c.params.id, c.user);
  requireInstanceConfigAccess(instance, c.user);
  const blocker = ipv6RemovalBlocker(c.db, instance);
  if (blocker) {
    // A lost response or stale page must not turn an already settled removal into an error.
    if (blocker.code === 'IPV6_NOT_ASSIGNED' && instance.ipv6RemovedAt) {
      return { instance: customerInstance(instance), removed: [], refundCents: 0, powerStatus: null, restartRequired: false, alreadyRemoved: true };
    }
    throw fail(409, blocker.code, blocker.message);
  }
  const driver = configuredNetworkDriver(c, instance, ipv6RemovalOperation);
  let live = await verifyVmBinding(c.db, instance, driver);
  if (typeof live !== 'object' || !live || /(?:^|,)network=/.test(live.cicustom || '')) {
    throw fail(409, 'IPV6_CONFIG_UNVERIFIED', '未能在虚拟机网卡配置中核对 IPv6，请联系管理员');
  }
  if (live.lock) conflict('虚拟机正在执行其他任务，请稍后重试');
  const vmStatus = typeof driver.status === 'function' ? (await driver.status(instance.pve.vmid))?.status : live.status;
  if (!['running', 'stopped'].includes(vmStatus)) throw fail(409, 'IPV6_POWER_UNVERIFIED', '无法确认虚拟机电源状态，请稍后重试');
  if ((vmStatus === 'running' || instance.pendingNetworkChange?.restartAfterRemoval)
    && (typeof driver.shutdown !== 'function' || typeof driver.start !== 'function' || typeof driver.status !== 'function')) {
    throw fail(409, 'IPV6_AUTO_RESTART_UNAVAILABLE', '节点不支持自动关机和开机，请联系管理员');
  }
  const retry = Boolean(instance.pendingNetworkChange);
  let change = instance.pendingNetworkChange;
  if (!change) {
    const entries = c.db.ipAddresses.filter(row => row.instanceId === instance.id && isAllocatedIpv6(row));
    const byAddress = new Map([instance.ipv6, ...(instance.ipv6Addresses || []), instance.ip, ...entries.map(row => row.ip)]
      .filter(value => isIP(value || '') === 6).map(value => [canonicalIpAddress(value), value]));
    const requestedAddress = c.url.searchParams.get('address') || (c.body.address == null ? '' : text(c.body.address, 'address', 2, 64));
    const selectedAddress = requestedAddress ? canonicalIpAddress(requestedAddress) : '';
    if (selectedAddress && !byAddress.has(selectedAddress)) throw fail(400, 'IPV6_NOT_ASSIGNED', '所选 IPv6 地址不属于此实例');
    const addresses = selectedAddress ? [byAddress.get(selectedAddress)] : [...byAddress.values()];
    const selectedEntryIds = entries.filter(entry => !selectedAddress || canonicalIpAddress(entry.ip) === selectedAddress).map(entry => entry.id);
    const targets = ipv6RemovalTargets(instance, live, new Set(addresses.map(canonicalIpAddress)));
    const billing = selectedAddress
      ? ipv6RemovalBilling(c.db, instance, Date.now(), { address: byAddress.get(selectedAddress), remainingCount: byAddress.size - 1 })
      : ipv6RemovalBilling(c.db, instance);
    const owner = get(c.db, 'users', instance.userId);
    if (!Number.isSafeInteger(owner.balance + billing.refundCents)) conflict('退款金额超出账户余额支持范围，请联系管理员核对');
    change = { operation: ipv6RemovalOperation, addresses, entryIds: selectedEntryIds, targets, selectedAddress, ...billing };
  } else if ((c.url.searchParams.get('address') || c.body.address) && change.selectedAddress
    && canonicalIpAddress(c.url.searchParams.get('address') || c.body.address) !== change.selectedAddress) {
    conflict('上次 IPv6 删除任务尚未核对，请重试原地址');
  }
  if (change.restartAfterRemoval == null || vmStatus === 'running') {
    change = { ...change, restartAfterRemoval: change.restartAfterRemoval || vmStatus === 'running' };
  }
  const patchNeeded = Object.keys(ipv6RemovalPatch(instance, live, change)).length > 0;
  c.write(db => { get(db, 'instances', instance.id).pendingNetworkChange = change; });
  await c.store.persist?.();
  let configured;
  let powerStatus = vmStatus;
  const vmid = instance.pve.vmid;
  const currentIpv6Removed = async () => {
    if (typeof driver.currentConfig !== 'function') return true;
    const current = await driver.currentConfig(vmid);
    return current && !current.lock && (!instance.pve.identity || matchesVmIdentity(current, instance.pve.identity))
      && Object.keys(ipv6RemovalPatch(instance, current, change)).length === 0;
  };
  try {
    // A previous request may have successfully restarted the VM but lost the settlement response.
    if (vmStatus === 'running' && (!retry || (change.restartAfterRemoval && !change.restartConfirmed) || patchNeeded || !await currentIpv6Removed())) {
      await driver.shutdown(vmid);
      if (await observedPowerStatus(driver, vmid) !== 'stopped') throw Error('VM shutdown was not confirmed');
      powerStatus = 'stopped';
      live = await verifyVmBinding(c.store.read(), instance, driver);
    }
    if (live.lock || /(?:^|,)network=/.test(live.cicustom || '')) throw Error('VM network configuration is no longer editable');
    const patch = ipv6RemovalPatch(instance, live, change);
    if (Object.keys(patch).length) {
      if (powerStatus !== 'stopped') throw Error('VM network configuration changed while running');
      await driver.configure(vmid, { ...patch, ...(live.digest && { digest: live.digest }) });
    }
    configured = await verifyVmBinding(c.store.read(), instance, driver);
    if (Object.keys(ipv6RemovalPatch(instance, configured, change)).length) throw Error('IPv6 removal was not confirmed');
    if (!await currentIpv6Removed()) throw Error('IPv6 removal has not taken effect');
  } catch {
    c.write(db => log(db, c.user, `实例 #${instance.id} IPv6 移除结果待核对`, { instanceId: instance.id }));
    await c.store.persist?.();
    throw fail(502, 'NETWORK_CHANGE_RECONCILIATION_REQUIRED', 'IPv6 移除结果待核对，重试可继续完成退款与地址释放');
  }
  let restartRequired = false;
  const latestInstance = get(c.store.read(), 'instances', instance.id);
  const canRestart = !latestInstance.lifecycleAction && ['active', 'running', 'stopped'].includes(latestInstance.status)
    && (hasUnlimitedTerm(latestInstance) || Date.parse(latestInstance.expiresAt) > Date.now());
  if (change.restartAfterRemoval && canRestart && powerStatus === 'stopped' && !change.restartConfirmed) {
    try {
      const ioBeforePowerOn = await ensureManagedDiskIo(driver, instance);
      await driver.start(instance.pve.vmid);
      if (ioBeforePowerOn?.status === 'pending') await ensureManagedDiskIo(driver, instance, { requireApplied: true });
      powerStatus = await observedPowerStatus(driver, instance.pve.vmid);
      restartRequired = powerStatus !== 'running';
    } catch {
      try { powerStatus = await observedPowerStatus(driver, instance.pve.vmid); } catch { powerStatus = 'unknown'; }
      restartRequired = true;
    }
  }
  if (change.restartAfterRemoval && canRestart && !change.restartConfirmed && powerStatus !== 'running') {
    throw fail(502, 'IPV6_RESTART_UNCONFIRMED', 'IPv6 配置已移除，但重启尚未确认，地址仍保留。重试可继续完成开机、退款与地址释放');
  }
  if (change.restartAfterRemoval && canRestart && !change.restartConfirmed) {
    change = { ...change, restartConfirmed: true };
    c.write(db => { get(db, 'instances', instance.id).pendingNetworkChange = change; });
    await c.store.persist?.();
  }
  return c.write(db => {
    const row = get(db, 'instances', instance.id);
    if (powerStatus && !row.lifecycleAction && ['active', 'running', 'stopped'].includes(row.status)) row.status = powerStatus;
    for (const entry of db.ipAddresses) {
      if (change.entryIds.includes(entry.id) && entry.instanceId === row.id && entry.poolType === 'ipv6') releaseAddress(db, entry);
    }
    const removedAddresses = new Set(change.addresses.map(canonicalIpAddress));
    const remainingAddresses = [...new Set([...(row.ipv6Addresses || []), row.ipv6, row.ip,
      ...db.ipAddresses.filter(entry => entry.instanceId === row.id && isAllocatedIpv6(entry)).map(entry => entry.ip)]
      .filter(value => isIP(value || '') === 6 && !removedAddresses.has(canonicalIpAddress(value))))];
    row.ipv6 = remainingAddresses[0] || '';
    if (remainingAddresses.length) row.ipv6Addresses = remainingAddresses;
    else delete row.ipv6Addresses;
    if (isIP(row.ip || '') === 6 && removedAddresses.has(canonicalIpAddress(row.ip))) row.ip = row.ipv4 || row.ipv4Addresses?.[0] || '';
    const sshIpv6 = row.sshEndpoint?.match(/^\[([^\]]+)\]/)?.[1];
    if (sshIpv6 && change.addresses.some(ip => canonicalIpAddress(ip) === canonicalIpAddress(sshIpv6))) {
      row.sshEndpoint = row.ip ? `${row.ip}:22` : '';
    }
    row.networkNics = pveNetworkInterfaces(configured);
    row.dualNic = row.networkNics.length > 1;
    row.bridge1 = row.networkNics[1]?.bridge || '';
    row.networkProfile ||= {};
    Object.assign(row.networkProfile, { ipv6Mode: remainingAddresses.length ? (row.networkProfile.ipv6Mode || 'pool') : 'none', bridge1: row.bridge1, vlanTag1: row.networkNics[1]?.vlanTag ?? null });
    if (!remainingAddresses.length) {
      delete row.networkProfile.ipv6Prefix;
      delete row.networkProfile.ipv6Gateway;
    }
    clearSupersededNicAllocation(row, configured);
    row.monthlyPrice = Math.max(0, Number(row.monthlyPrice || 0) - Number(change.monthlyDelta || 0));
    if (row.product) row.product = { ...row.product, monthlyPrice: row.monthlyPrice };
    const removedCount = change.addresses.length || (remainingAddresses.length ? 0 : Number(row.options?.ipv6 || 0));
    row.options = { ...row.options, ipv6: Math.max(0, Number(row.options?.ipv6 || 0) - removedCount) };
    if (!remainingAddresses.length) row.ipv6RemovedAt = now();
    row.updatedAt = now();
    if (change.offsets.length) (row.ipv6RefundOffsets ||= []).push(...change.offsets);
    if (!remainingAddresses.length) delete row.ipv6Addon;
    delete row.pendingNetworkChange;
    const { refundCents, addresses } = change;
    const txn = refundCents ? money(db, get(db, 'users', row.userId), refundCents, '退款', `移除实例 #${row.id} 的 IPv6，退回剩余费用`, null, c.user.id) : null;
    log(db, c.user, `移除实例 #${row.id} 的 IPv6 配置`, { instanceId: row.id, amount: refundCents, ...(txn && { transactionId: txn.id }) });
    if (restartRequired) log(db, c.user, `实例 #${row.id} IPv6 已移除，自动开机待核对`, { instanceId: row.id });
    return { instance: customerInstance(row), removed: addresses, refundCents, powerStatus, restartRequired };
  });
}

addRoute('DELETE', '/instances/:id/ipv6', 'customer', '无 → { instance, removed, refundCents, powerStatus, restartRequired, alreadyRemoved? }', removeInstanceIpv6);
addRoute('DELETE', '/admin/instances/:id/ipv6', 'admin', '无 → { instance, removed, refundCents, powerStatus, restartRequired, alreadyRemoved? }', removeInstanceIpv6);

function validateNicAllocation(allocation, totalMbps, exceedPlan = false) {
  const bounded = !exceedPlan && Number(totalMbps) > 0;
  const problem = nicAllocationProblem(allocation, bounded ? totalMbps : Infinity, { requirePositive: bounded });
  if (problem === 'NIC_BANDWIDTH_EXCEEDS_PLAN') throw fail(400, problem, '各网卡带宽之和不能超过套餐上限');
  if (problem === 'NIC_BANDWIDTH_UNLIMITED') throw fail(400, problem, '受套餐带宽限制的网卡必须设置大于 0 的限速');
  if (problem) invalid('bandwidthMbps');
}

async function nicAllocationTarget(c) {
  const instance = requireLiveInstance(instanceForActor(c.db, c.params.id, c.user));
  if (instance.userId !== c.user.id) forbidden();
  const totalMbps = Number(instance.product?.bandwidth);
  const driver = instanceDriverFor(c, instance);
  if (!Number.isSafeInteger(totalMbps) || totalMbps <= 0 || !instance.pve?.vmid || !driver?.config || !driver.configure) {
    throw fail(409, 'NIC_ALLOCATION_UNAVAILABLE', '当前实例不支持分配网卡带宽');
  }
  const config = c.liveVmConfig || await verifyVmBinding(c.db, instance, driver);
  const slots = pveBandwidthNicSlots(config);
  if (slots.length < 2) throw fail(409, 'NIC_ALLOCATION_UNAVAILABLE', '当前实例不支持分配网卡带宽');
  return { instance, totalMbps, config, slots, driver };
}

addRoute('GET', '/instances/:id/network-bandwidth', 'customer', '无 → { totalMbps, nics }', async c => {
  const { instance, totalMbps, config, slots } = await nicAllocationTarget(c);
  const live = Object.fromEntries(slots.map(slot => [slot, readPveNicBandwidth(config[slot])]));
  const proposed = nicBandwidthLimits(totalMbps, slots, instance.nicBandwidthAllocation || instance.trafficBandwidthRestore || live);
  return { totalMbps, nics: slots.map(slot => ({ slot, bandwidthMbps: proposed[slot], currentMbps: live[slot] })) };
});

addRoute('PATCH', '/instances/:id/network-bandwidth', 'customer', '{ allocation: { [slot]: Mbps } } → { totalMbps, allocation }', async c => {
  const { instance, totalMbps, config, slots, driver } = await nicAllocationTarget(c);
  if (instance.pendingBillingChange || instance.pendingNetworkChange) conflict('实例有配置操作待核对');
  const requested = c.body?.allocation;
  if (!requested || typeof requested !== 'object' || Array.isArray(requested)
      || Object.keys(requested).length !== slots.length || slots.some(slot => !Object.hasOwn(requested, slot))) invalid('allocation');
  const allocation = Object.fromEntries(slots.map(slot => [slot, requested[slot]]));
  validateNicAllocation(allocation, totalMbps);
  const patch = pveNicBandwidthPatch(config, trafficNicLimits(instance, slots, allocation));
  if (Object.keys(patch).length) {
    await driver.configure(instance.pve.vmid, { ...patch, ...(config.digest ? { digest: config.digest } : {}) });
  }
  c.write(db => {
    const row = instanceForActor(db, instance.id, c.user);
    row.nicBandwidthAllocation = allocation;
    if (trafficExhausted(row) || row.trafficBandwidthRestore) row.trafficBandwidthRestore = allocation;
    log(db, c.user, `实例 #${instance.id} 调整网卡带宽分配`, { instanceId: instance.id });
  });
  return { totalMbps, allocation };
});

addRoute('POST', '/instances/:id/traffic-packages', 'customer', '{ packageGB, totalCents, resetAt, requestId } → { instance, order }', c => c.write(db => {
  const instance = instanceForActor(db, c.params.id, c.user);
  if (instance.userId !== c.user.id) forbidden();
  const key = text(c.body.requestId, 'requestId', 8, 100);
  const packageGB = integer(c.body.packageGB, 'packageGB', 1, 10000);
  const total = integer(c.body.totalCents, 'totalCents', 0, Number.MAX_SAFE_INTEGER);
  const resetAt = text(c.body.resetAt, 'resetAt', 1, 64);
  const payload = JSON.stringify(['traffic-package', instance.id, packageGB, total, resetAt]);
  const prior = db.idempotency.find(row => row.userId === c.user.id && row.key === key);
  if (prior) {
    if (prior.payload !== payload) conflict('请求编号已用于其他操作');
    return { instance: customerInstance(instance), order: publicOrder(get(db, 'orders', prior.orderId, c.user.id)) };
  }
  if (!canBuyTraffic(instance, c.user)) conflict('当前实例无法购买流量包');
  if (resetAt !== instance.trafficResetAt || !(Date.parse(resetAt) > Date.now())) conflict('流量周期已变化，请刷新后重试');
  const product = db.products.find(row => row.id === instance.productId) || instance.product;
  const unitPrice = upgradeUnitPrice(product, 'traffic');
  if (unitPrice === null) conflict('商品未配置流量单价，请联系管理员');
  if (total !== unitPrice * packageGB) conflict('流量单价已变化，请刷新后重试');
  const owner = get(db, 'users', c.user.id);
  if (owner.balance < total) throw fail(409, 'INSUFFICIENT_FUNDS', '钱包余额不足');
  const order = settleTrafficPackage(db, instance, owner, packageGB, total, false);
  if (!order) conflict('流量包超出支持范围');
  db.idempotency.push({ userId: c.user.id, key, payload, orderId: order.id });
  return { instance: customerInstance(instance), order: publicOrder(order) };
}));

addRoute('GET', '/instances/:id/upgrade-options', 'customer', '无 → { current, options, currentMonthlyPrice }', c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  const product = (c.db.products || []).find((p) => p.id === instance.productId) || instance.product || {};
  const rules = resolveUpgradeRules(product, instance, instanceNodeFor(c.db, instance));
  if (canAdjustSuspendedTraffic(instance)) {
    rules.options.cpu = [rules.current.cpu];
    rules.options.memory = [rules.current.memory];
    rules.options.bandwidth = { choices: [rules.current.bandwidth] };
  }
  return {
    ...rules,
    currentMonthlyPrice: Number(instance.monthlyPrice ?? product.monthlyPrice ?? 0),
    expiresAt: instance.expiresAt,
  };
});

addRoute('POST', '/instances/:id/upgrade/quote', 'customer', '{ cpu?, memory?, bandwidth?, traffic? } → UpgradeQuote', c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  if (instance.status === 'deleted') conflict('已删除实例不可升降级');
  if (isLegacyUpstreamInstance(instance)) throw fail(409, 'UPSTREAM_UPGRADE_UNAVAILABLE', '该实例不支持在线升降级，请联系管理员');
  return computeUpgradePricing(c.db, instance, c.body || {});
});

async function recordPendingHardwareError(c, orderId, error) {
  c.write(db => {
    const order = get(db, 'orders', orderId);
    order.provisionStatus = 'reconciliation_required';
    order.provisionError = '节点未确认操作结果，请核对实际配置后处理订单。';
    order.updatedAt = now();
    log(db, c.user, '订单 #' + order.id + ' 节点下发结果待核对（' + String(error.code || 'UNKNOWN').slice(0, 80) + '）', { orderId });
  });
  await c.store.persist?.();
  throw fail(502, 'INSTANCE_BILLING_RECONCILIATION_REQUIRED', '节点未确认配置变更；已保留订单和预留款，请联系管理员，勿重复提交');
}

addRoute('POST', '/instances/:id/upgrade', 'customer', '{ cpu?, memory?, bandwidth?, traffic?, requestId? } → { instance, order, quote }', async c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  if (instance.status === 'deleted') conflict('已删除实例不可升降级');
  if (instance.kind !== 'cloud') conflict('仅云服务器支持在线升降级');

  const reqKey = c.body?.requestId ? text(c.body.requestId, 'requestId', 8, 100) : '';
  const signatureFields = ['upgrade', instance.id, ...['cpu', 'memory', 'bandwidth', 'traffic'].map(key => c.body?.[key] ?? null)];
  const signature = JSON.stringify(signatureFields);
  const prior = reqKey && c.db.idempotency.find(row => row.userId === c.user.id && row.key === reqKey);
  if (prior) {
    // A retry of a completed pre-change request never re-applies billing.
    if (prior.payload !== signature && prior.payload !== JSON.stringify([...signatureFields, c.body?.ddos ?? null])) conflict('请求编号已用于其他操作');
    const order = get(c.db, 'orders', prior.orderId, instance.userId);
    if (!order.upgradeBaseline && order.status !== 'fulfilled') throw fail(409, 'INSTANCE_BILLING_PENDING', '升降级变更待核对，未重复提交或扣款');
    return { instance: customerInstance(instance), order: publicOrder(order), quote: order.upgradeQuote };
  }
  if (instance.userId !== c.user.id) forbidden();
  if (instance.pendingBillingChange) throw fail(409, 'INSTANCE_BILLING_PENDING', '实例有待核对的费用变更，暂不能再次提交');
  if (instance.pendingNetworkChange) conflict('实例有配置操作待核对');
  if (isLegacyUpstreamInstance(instance)) throw fail(409, 'UPSTREAM_UPGRADE_UNAVAILABLE', '该实例不支持在线升降级，请联系管理员');
  if (!canAdjustSuspendedTraffic(instance)) requireLiveInstance(instance);
  const q = computeUpgradePricing(c.db, instance, c.body || {});
  if (!q.changed) conflict('未修改任何配置参数');
  const existing = c.db.orders.find(order => order.userId === c.user.id && order.type === '升降级订单'
    && order.status === 'unpaid' && Date.parse(order.lockedUntil) > Date.now() && order.instanceIds?.includes(instance.id));
  if (existing) {
    if (JSON.stringify(existing.upgradeQuote.target) !== JSON.stringify(q.target)) conflict('已有待支付的升降级订单，请先支付或取消');
    if (reqKey) c.write(db => db.idempotency.push({ userId: c.user.id, key: reqKey, payload: signature, orderId: existing.id }));
    return { instance: customerInstance(instance), order: publicOrder(existing), quote: existing.upgradeQuote };
  }

  const order = c.write(db => {
    const row = instanceForActor(db, instance.id, c.user);
    const order = addRow(db, 'orders', {
      userId: row.userId, type: '升降级订单', status: 'unpaid', upgradeQuote: q,
      upgradeBaseline: upgradeBaseline(row),
      lockedUntil: new Date(Date.now() + Math.max(1, parseEnvNonNegInt(process.env.UNPAID_ORDER_LOCK_MINUTES, 15)) * 60000).toISOString(),
      productId: row.productId, nodeId: instanceNodeFor(db, row)?.id || null,
      product: { ...(row.product || {}), ...q.target, monthlyPrice: q.newMonthlyPrice },
      months: 1, quantity: 1, image: row.image || '', monthlyPrice: q.newMonthlyPrice,
      total: Math.max(0, q.proratedCents), instanceIds: [row.id], payment: '钱包',
      deliveryMode: row.deliveryMode || (row.pve ? 'pve' : ''),
    });
    if (reqKey) db.idempotency.push({ userId: c.user.id, key: reqKey, payload: signature, orderId: order.id });
    log(db, c.user, `创建实例 #${row.id} 升降级订单 #${order.id}`, { orderId: order.id, instanceId: row.id });
    return structuredClone(order);
  });
  return { instance: customerInstance(instance), order: publicOrder(order), quote: q };
});

function upgradeBaseline(instance) {
  return JSON.stringify([instance.userId, instance.productId, instance.node,
    [instance.pve?.nodeId, instance.pve?.node, instance.pve?.vmid, instance.pve?.identity], instance.expiresAt,
    instance.monthlyPrice, instance.product, instance.spec, instance.nicBandwidthAllocation, instance.networkMode, instance.options]);
}

async function payUpgradeOrder(c, orderId) {
  c.db = c.store.read();
  const order = get(c.db, 'orders', orderId, c.user.id);
  if (['fulfilled', 'provisioning'].includes(order.status)) return publicOrder(order);
  if (order.status !== 'unpaid') conflict('订单当前状态不可支付');
  if (Date.parse(order.lockedUntil) <= Date.now()) conflict('订单已超时，请重新下单');
  const instance = instanceForActor(c.db, order.instanceIds[0], c.user);
  if (instance.userId !== c.user.id) forbidden();
  requireInstanceConfigAccess(instance, c.user);
  if (!canAdjustSuspendedTraffic(instance)) requireLiveInstance(instance);
  if (isProductlessVm(instance)) conflict('未关联商品的虚拟机不参与在线计费');
  if (hasUnlimitedTerm(instance)) unlimitedTermBilling();
  if (instance.pendingBillingChange || instance.pendingNetworkChange) conflict('实例有配置操作待核对');
  if (upgradeBaseline(instance) !== order.upgradeBaseline) conflict('实例配置或有效期已变更，请取消订单后重新下单');
  if (Date.parse(instance.expiresAt) <= Date.now()) conflict('实例已到期，请先续费');
  if (isLegacyUpstreamInstance(instance)) throw fail(409, 'UPSTREAM_UPGRADE_UNAVAILABLE', '该实例不支持在线升降级，请联系管理员');
  const q = order.upgradeQuote;
  // Revalidate current product options and resource caps; the short-lived order locks its price.
  computeUpgradePricing(c.db, instance, q.target);

  const node = instanceNodeFor(c.db, instance);
  const cpuDiff = q.target.cpu - q.current.cpu;
  const memDiff = q.target.memory - q.current.memory;
  if (node && (cpuDiff > 0 || memDiff > 0)) {
    if (!canFitNode(c.db, node.id, { cpu: Math.max(0, cpuDiff), memoryMB: Math.max(0, memDiff) * 1024, diskGB: 0 })) {
      throw fail(409, 'NODE_CAPACITY_INSUFFICIENT', `节点 ${node.id} 剩余 CPU/内存容量不足，无法完成升级`);
    }
  }

  const hardwareChanged = ['cpu', 'memory', 'bandwidth'].some(key => q.current[key] !== q.target[key]);
  const driver = hardwareChanged ? instanceDriverFor(c, instance) : null;
  if (hardwareChanged && (!instance.pve?.vmid || typeof driver?.configure !== 'function')) {
    throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '节点不支持下发规格变更');
  }

  const cfg = hardwareChanged ? await verifyVmBinding(c.db, instance, driver) : {};
  const powerStatus = hardwareChanged ? await observedPowerStatus(driver, instance.pve.vmid) : null;
  if (cfg.lock) conflict('虚拟机正在执行其他任务，请稍后重试');
  if (hardwareChanged && (!powerStatus || typeof driver.currentConfig !== 'function'
    || (powerStatus === 'running' && (typeof driver.shutdown !== 'function' || typeof driver.start !== 'function')))) {
    conflict('无法确认节点支持自动应用配置和恢复开机，请联系管理员');
  }
  const expected = {};
  if (q.current.cpu !== q.target.cpu) {
    expected.cores = q.target.cpu;
    if (Number(cfg.sockets) > 1) expected.sockets = 1;
    if (Number(cfg.vcpus) > 0) expected.vcpus = q.target.cpu;
  }
  if (q.current.memory !== q.target.memory) expected.memory = q.target.memory * 1024;
  if (q.current.bandwidth !== q.target.bandwidth) {
    const upgradeNicSlots = pveBandwidthNicSlots(cfg);
    if (!upgradeNicSlots.length) conflict('未识别到虚拟网卡，无法安全下发带宽变更');
    const upgradedTrafficLimit = Number(q.target.traffic || 0) * 1024 ** 3;
    const upgraded = { ...instance, trafficLimitBytes: upgradedTrafficLimit > 0 ? upgradedTrafficLimit + Number(instance.autoTrafficAddedBytes || 0) : 0 };
    const upgradeNicRates = trafficNicLimits(upgraded, upgradeNicSlots, undefined, q.target.bandwidth);
    Object.assign(expected, pveNicBandwidthPatch(cfg, upgradeNicRates, { includeUnchanged: true }));
  }
  const plan = hardwareChanged ? {
    config: expected,
    previousConfig: Object.fromEntries(Object.keys(expected).map(key => [key, cfg[key] ?? null])),
    restartAfterApply: powerStatus === 'running',
  } : null;
  // Reserve funds before changing node configuration. Downgrade credits are applied after success.
  c.write((db) => {
    const pending = get(db, 'orders', order.id, c.user.id);
    if (pending.status !== 'unpaid' || Date.parse(pending.lockedUntil) <= Date.now()) conflict('订单当前状态不可支付');
    const row = instanceForActor(db, instance.id, c.user);
    if (upgradeBaseline(row) !== pending.upgradeBaseline || row.pendingBillingChange || row.pendingNetworkChange) conflict('实例配置或有效期已变更，请取消订单后重新下单');
    if (!canAdjustSuspendedTraffic(row)) requireLiveInstance(row);
    if (Date.parse(row.expiresAt) <= Date.now()) conflict('实例已到期，请先续费');
    if (node && (cpuDiff > 0 || memDiff > 0) && !canFitNode(db, node.id,
      { cpu: Math.max(0, cpuDiff), memoryMB: Math.max(0, memDiff) * 1024, diskGB: 0 })) {
      throw fail(409, 'NODE_CAPACITY_INSUFFICIENT', '节点容量不足');
    }
    const owner = get(db, 'users', row.userId);
    if (q.proratedCents > 0 && owner.balance < q.proratedCents) {
      throw fail(409, 'INSUFFICIENT_FUNDS', '钱包余额不足以支付升降级差价');
    }
    if (q.proratedCents < 0 && !Number.isSafeInteger(owner.balance - q.proratedCents)) conflict('钱包余额超出支持范围');
    Object.assign(pending, { status: 'provisioning', paidAt: now(), lockedUntil: '', nodeId: node?.id || null,
      ...(plan && { hardwareVerification: plan }),
    });
    row.pendingBillingChange = { orderId: order.id, operation: 'upgrade', requestedAt: now() };
    if (q.proratedCents > 0) {
      money(db, owner, -q.proratedCents, '升降级订单', `实例 #${row.id} 规格升降级`, order.id, c.user.id);
    }
    if (!hardwareChanged) settleUpgrade(db, row, pending, c.user);
  });

  if (!hardwareChanged) return publicOrder(get(c.store.read(), 'orders', order.id));
  await c.store.persist?.();
  try {
    await applyUpgradeHardware(c, instance, driver, plan);
    const confirmedPower = await confirmUpgradeHardware(c, instance, driver, plan);
    return c.write(db => {
      const row = instanceForActor(db, instance.id, c.user);
      if (confirmedPower && !row.lifecycleAction && ['active', 'running', 'stopped'].includes(row.status)) row.status = confirmedPower;
      settleUpgrade(db, row, get(db, 'orders', order.id), c.user);
      return publicOrder(get(db, 'orders', order.id));
    });
  } catch (error) { await recordPendingHardwareError(c, order.id, error); }
}

async function applyUpgradeHardware(c, instance, driver, plan) {
  const vmid = instance.pve.vmid;
  let cfg = await verifyVmBinding(c.store.read(), instance, driver);
  const matchesPrevious = config => !config.lock && matchesHardwareConfig(config, plan.previousConfig);
  if (!matchesPrevious(cfg)) conflict('虚拟机配置已变更，请核对订单');
  const power = await observedPowerStatus(driver, vmid);
  if (power === 'running' && plan.restartAfterApply) {
    await driver.shutdown(vmid);
    if (await observedPowerStatus(driver, vmid) !== 'stopped') throw Error('VM shutdown was not confirmed');
    cfg = await verifyVmBinding(c.store.read(), instance, driver);
  } else if (power !== 'stopped') {
    conflict('无法确认节点支持自动应用配置和恢复开机，请联系管理员');
  }
  if (!matchesPrevious(cfg)) conflict('虚拟机配置已变更，请核对订单');
  await driver.configure(vmid, { ...plan.config, ...(cfg.digest ? { digest: cfg.digest } : {}) });
}

async function confirmUpgradeHardware(c, instance, driver, plan) {
  instance = get(c.store.read(), 'instances', instance.id);
  const bound = await verifyVmBinding(c.store.read(), instance, driver);
  if (bound.lock || !matchesHardwareConfig(bound, plan.config)) conflict('节点尚未确认目标配置，请继续核对订单');
  const vmid = instance.pve.vmid;
  let power = await observedPowerStatus(driver, vmid);
  const shouldRestart = plan.restartAfterApply && Date.parse(instance.expiresAt) > Date.now()
    && ['active', 'running', 'stopped'].includes(instance.status) && !instance.lifecycleAction;
  if (shouldRestart && power !== 'running') {
    if (power !== 'stopped') throw Error('VM power status was not confirmed');
    await ensureManagedDiskIo(driver, instance);
    await driver.start(vmid);
    power = await observedPowerStatus(driver, vmid);
    if (power !== 'running') throw Error('VM restart was not confirmed');
  }
  if (shouldRestart) await ensureManagedDiskIo(driver, instance, { requireApplied: true });
  const applied = await driver.currentConfig(vmid);
  if (!applied || applied.lock || !matchesHardwareConfig(applied, plan.config)
    || (instance.pve.identity && !matchesVmIdentity(applied, instance.pve.identity))) conflict('节点尚未确认目标配置，请继续核对订单');
  return power;
}

function applySystemDiskSize(db, row, sizeGB, actor, orderId) {
  row.product = { ...row.product, disk: sizeGB };
  if (row.spec) row.spec = { ...row.spec, disk: sizeGB };
  row.diskGB = sizeGB;
  row.updatedAt = now();
  log(db, actor, `实例 #${row.id} 系统盘扩容至 ${sizeGB}GB`, { instanceId: row.id, orderId });
}

function settleDiskChange(db, row, order, diskResult, actor) {
  if (order.requestedSystemDiskGB) {
    applySystemDiskSize(db, row, order.requestedSystemDiskGB, actor, order.id);
  } else {
    const sizeGB = order.requestedDataDiskGB;
    const curSizeGB = Number(row.options?.dataDisk || 0);
    row.options = { ...(row.options || {}), dataDisk: sizeGB };
    row.pve.dataDiskSlot = diskResult.disk;
    Object.assign(order.product.addonPrices, { dataDiskSlot: diskResult.disk, dataDiskAction: diskResult.action });
    log(db, actor, `实例 #${row.id} ${curSizeGB > 0 ? '数据盘扩容' : '新增数据盘'}至 ${sizeGB}GB（槽位 ${diskResult.disk}）`, { instanceId: row.id, orderId: order.id });
  }
  Object.assign(order, { status: 'fulfilled', deliveredAt: now(), provisionStatus: 'completed', provisionError: '' });
  delete order.hardwareVerification;
  delete order.reservedDiskGB;
  delete row.pendingBillingChange;
  row.monthlyPrice = order.monthlyPrice;
  if (row.product) row.product.monthlyPrice = order.monthlyPrice;
  row.updatedAt = now();
}

function settleUpgrade(db, row, order, actor) {
  const q = order.upgradeQuote;
  clearSupersededNicAllocation(row, order.hardwareVerification?.config);
  row.product = {
    ...(row.product || {}),
    cpu: q.target.cpu,
    memory: q.target.memory,
    bandwidth: q.target.bandwidth,
    traffic: q.target.traffic,
    monthlyPrice: q.newMonthlyPrice,
  };
  row.spec = { ...(row.spec || {}), cpu: q.target.cpu, memory: q.target.memory, bandwidth: q.target.bandwidth };
  if (q.target.bandwidth !== q.current.bandwidth) {
    delete row.planBandwidthOverridden;
    if (row.trafficBandwidthRestore) {
      const slots = pveBandwidthNicSlots(order.hardwareVerification?.config);
      row.trafficBandwidthRestore = nicBandwidthLimits(q.target.bandwidth, slots.length ? slots : Object.keys(row.trafficBandwidthRestore), row.nicBandwidthAllocation);
      row.nicBandwidthAllocation = { ...row.trafficBandwidthRestore };
    }
  }
  row.monthlyPrice = q.newMonthlyPrice;
  const upgradedTrafficLimit = Number(q.target.traffic || 0) * 1024 ** 3;
  const autoTrafficAddedBytes = Number(row.autoTrafficAddedBytes || 0);
  row.trafficLimitBytes = upgradedTrafficLimit > 0 ? upgradedTrafficLimit + autoTrafficAddedBytes : 0;
  if (autoTrafficAddedBytes > 0) row.autoTrafficBaseLimitBytes = upgradedTrafficLimit;
  else delete row.autoTrafficBaseLimitBytes;
  reconcileTrafficSuspension(row);
  Object.assign(order, { status: 'fulfilled', deliveredAt: now(), provisionStatus: 'completed', provisionError: '' });
  delete order.hardwareVerification;
  if (q.proratedCents < 0) money(db, get(db, 'users', row.userId), -q.proratedCents, '升降级订单', '降配退回差价', order.id, actor.id);
  delete row.pendingBillingChange;
  if (row.pve) {
    row.pve.cpus = q.target.cpu;
    row.pve.maxmem = q.target.memory * 1024 ** 3;
  }
  row.updatedAt = now();
  log(db, actor, `实例 #${row.id} 升降级完成：${q.current.cpu}C${q.current.memory}G/${q.current.bandwidth}Mbps → ${q.target.cpu}C${q.target.memory}G/${q.target.bandwidth}Mbps`, { instanceId: row.id, orderId: order.id });
}

addRoute('POST', '/instances/:id/network-mode', 'customer', '{ networkMode: dedicated } → { instance, releasedNatRules }', async c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  if (instance.status === 'deleted') conflict('已删除实例不可操作');
  const targetMode = choose(c.body?.networkMode || 'dedicated', 'networkMode', ['dedicated']);
  if (instance.networkMode === targetMode) conflict('实例当前已是独立公网 IP 模式');
  const product = c.db.products.find((row) => row.id === instance.productId) || instance.product;
  if (!canManageInstanceAsOperator(instance, c.user) && !product?.allowDedicatedSwitch) {
    throw fail(403, 'DEDICATED_SWITCH_DISABLED', '当前商品未开放切换为独立公网 IP 模式');
  }
  const node = instanceNodeFor(c.db, instance);
  if (!node) throw fail(503, 'COMPUTE_NODE_NOT_FOUND', '实例所属计算节点不存在');
  const resolvedDed = resolveNodeNetwork(c.db, node.id, 'dedicated');

  const driver = configuredNetworkDriver(c, instance, 'dedicated');
  const oldNatRules = c.db.natRules.filter(rule => rule.instanceId === instance.id);
  const pubEntry = reserveInstanceAddress(c, instance, node, 'public', 'dedicated');
  const targetBridge = pubEntry.bridgeOverride || resolvedDed.bridge;
  const live = c.liveVmConfig || {};
  const sameNicV6 = String(live.ipconfig0 || '').split(',').filter(part => /^(ip6|gw6)=/.test(part)).join(',');
  const patch = {
    net0: live.net0
      ? [String(live.net0).split(',').filter(part => !/^(bridge|tag|firewall)=/.test(part)).join(','), 'bridge=' + targetBridge,
          ...(resolvedDed.vlanTag ? ['tag=' + resolvedDed.vlanTag] : []), 'firewall=1'].join(',')
      : netString(targetBridge, resolvedDed.vlanTag),
    ipconfig0: buildIpConfig0(pubEntry.ip, pubEntry.prefix || 24, pubEntry.gateway || '', sameNicV6),
    ...(live.digest ? { digest: live.digest } : {}),
  };
  if (instance.product?.bandwidth != null || trafficExhausted(instance)) {
    const next = { ...live, ...patch };
    Object.assign(patch, pveNicBandwidthPatch(next, trafficNicLimits(instance, pveBandwidthNicSlots(next))));
  }
  await applyNetworkChange(c, instance, driver, patch, async () => {
    for (const rule of oldNatRules) await removeNatMapping(c.store, target => createIkuaiClient(target, c.vault), rule);
  });

  const updated = c.write((db) => {
    for (const ipRow of db.ipAddresses || []) {
      if (ipRow.instanceId === instance.id && ipRow.poolType === 'nat') {
        releaseAddress(db, ipRow);
      }
    }
    db.natRules = (db.natRules || []).filter((r) => r.instanceId !== instance.id);
    const row = instanceForActor(db, instance.id, c.user);
    completeNetworkChange(db, row, pubEntry);
    clearSupersededNicAllocation(row, { ...live, ...patch });
    row.networkMode = 'dedicated';
    row.ip = pubEntry.ip;
    row.ipv4 = pubEntry.ip;
    row.ipv4Addresses = [pubEntry.ip];
    row.bridge = targetBridge;
    row.sshEndpoint = `${pubEntry.ip}:22`;
    row.networkProfile = {
      ...(row.networkProfile || {}),
      bridge: targetBridge,
      vlanTag: resolvedDed.vlanTag,
      type: resolvedDed.type,
      mode: 'dedicated',
      prefix: pubEntry.prefix || 24,
      gateway: pubEntry.gateway || '',
    };
    row.options = { ...(row.options || {}), ipv4: 1 };
    row.updatedAt = now();
    log(db, c.user, `实例 #${row.id} 已切换为独立公网 IP 模式：${pubEntry.ip}`, { instanceId: row.id });
    return customerInstance(row);
  });

  return { instance: updated, releasedNatRules: oldNatRules.length };
});

addRoute('POST', '/instances/:id/reinstall', 'customer', '{ image?, password?, sshKeyId? } → Instance', async c => {
  const instance = instanceForActor(c.db, c.params.id, c.user);
  if (reinstallBusy(instance)) throw fail(409, 'INSTANCE_BUSY', '请先退出救援模式并完成待处理的配置变更，再重装系统');
  if (!instance.pve?.vmid) throw fail(409, 'INSTANCE_REINSTALL_UNAVAILABLE', '当前实例没有可重装的 PVE 虚拟机');
  const driver = instanceDriverFor(c, instance);
  if (!driver) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '实例所属 PVE 驱动未配置');
  if (!canReinstall(driver)) throw safeReinstallUnavailable();
  const product = instance.product || {};
  const node = instanceNodeFor(c.db, instance);
  const productless = isProductlessVm(instance);
  const choices = productless ? productlessReinstallImages(c.db, node) : product.images || [];
  const image = c.body.image == null ? (productless && !choices.includes(instance.image) ? choices[0] : instance.image)
    : text(c.body.image, 'image', 1, 80);
  const activeReinstall = (c.db.asyncJobs || []).find(row => row.type === INSTANCE_REINSTALL_JOB
    && String(row.targetId) === String(instance.id) && ['pending', 'running'].includes(row.status));
  if (activeReinstall && activeReinstall.payload?.image !== image) throw fail(409, 'INSTANCE_BUSY', '实例已有重装任务正在执行，请等待完成');
  if (productless && !choices.length) throw fail(503, 'PVE_SOURCE_NOT_CONFIGURED', '该重装模板尚未在实例节点准备好，请联系管理员');
  if (!choices.includes(image) && (productless || image !== instance.image)) throw fail(400, 'VM_IMAGE_NOT_AVAILABLE', '所选镜像不在可用列表中');
  const requestedPwd = c.body.password == null || c.body.password === '' ? '' : String(c.body.password);
  if (requestedPwd && (requestedPwd.length < 10 || requestedPwd.length > 128)) invalid('password');
  let requestedSshKey = '';
  if (c.body.sshKeyId) {
    const keyRow = (c.db.keys || []).find(k => k.id === Number(c.body.sshKeyId) && k.userId === instance.userId);
    if (!keyRow) throw fail(404, 'SSH_KEY_NOT_FOUND', '指定的 SSH 密钥不存在');
    requestedSshKey = keyRow.publicKey || '';
  }
  const cloudBinding = nodeCloudBinding(node, image, { includePrevious: true });
  const source = resolveDeliveryTemplate(c.db, { image: cloudBinding ? cloudBindingName(cloudBinding) : image, product, node });
  let templateVmid = source.templateVmid;
  if (node?.driverType === 'pve' && !(templateVmid && await confirmedTemplate(driver, templateVmid))) {
    const cache = source.remoteTemplate && verifiedTemplateCache(c.db, node, source.remoteTemplate);
    templateVmid = cache && await confirmedTemplate(driver, cache.vmid, importedTemplateName(cacheKeyFor(node, source.remoteTemplate))) ? cache.vmid : '';
  }
  if (!templateVmid && source.remoteTemplate && source.canDownload) {
    if (!c.vault) throw fail(503, 'VAULT_UNAVAILABLE', '无法安全保存重装后的登录凭据');
    const existing = (c.db.asyncJobs || []).find(row => row.type === INSTANCE_REINSTALL_JOB
      && String(row.targetId) === String(instance.id) && ['pending', 'running'].includes(row.status));
    const job = existing || enqueueJob(c.store, {
      type: INSTANCE_REINSTALL_JOB, targetType: 'instance', targetId: String(instance.id),
      payload: { instanceId: instance.id, image, passwordEnc: requestedPwd ? c.vault.encrypt(requestedPwd) : '', sshKeyId: c.body.sshKeyId ? Number(c.body.sshKeyId) : null, actorId: c.user.id },
    });
    c.write(db => log(db, c.user, `实例 #${instance.id} 重装已排队，等待下载系统模板（任务 #${job.id}）`, { instanceId: instance.id, jobId: job.id }));
    return { queued: true, job: { id: job.id, type: job.type, status: job.status, createdAt: job.createdAt, updatedAt: job.updatedAt }, instance: customerInstance(instance) };
  }
  const importFrom = templateVmid ? undefined : source.importFrom;
  if (!templateVmid && !importFrom) throw fail(503, 'PVE_SOURCE_NOT_CONFIGURED', '该重装模板尚未在实例节点准备好，请联系管理员');
  if (String(templateVmid) === String(instance.pve.vmid)) throw fail(409, 'PVE_TEMPLATE_INSTANCE_CONFLICT', '不能使用当前实例本身作为重装模板');
  if (!c.vault) throw fail(503, 'VAULT_UNAVAILABLE', '无法安全保存重装后的登录凭据');
  const vmid = instance.pve.vmid;
  const live = typeof c.liveVmConfig === 'object' ? c.liveVmConfig : {};
  const specs = extractPveVmSpecs(live);
  const profile = instance.networkProfile || {};
  const cloudUser = instance.initialUser || node?.pve?.cloudUser || 'root';
  let previousPassword;
  if (instance.initialPasswordEnc) {
    try { previousPassword = c.vault.decrypt(instance.initialPasswordEnc); } catch { /* Replace an unreadable old secret with a fresh credential. */ }
  }
  const nextPassword = requestedPwd || previousPassword || `Idc-${secret(18)}-9a`;
  const encryptedPassword = c.vault.encrypt(nextPassword);
  const ipv6 = isIP(instance.ipv6 || '') === 6
    ? `ip6=${instance.ipv6}/${profile.ipv6Prefix || 64}${profile.ipv6Gateway ? `,gw6=${profile.ipv6Gateway}` : ''}`
    : (profile.ipv6Mode === 'slaac' ? 'ip6=auto' : '');
  const bridge1 = specs.bridge1 || (instance.dualNic && instance.bridge1) || '';
  const ipconfig0 = live.ipconfig0 || [
    instance.ip ? `ip=${instance.ip}/${profile.prefix || 24}${profile.gateway ? `,gw=${profile.gateway}` : ''}` : 'ip=dhcp',
    !bridge1 ? ipv6 : '',
  ].filter(Boolean).join(',');
  const nicMac = value => String(value || '').match(/(?:^|,|=)([0-9a-f]{2}(?::[0-9a-f]{2}){5})(?:,|$)/i)?.[1];
  let result;
  try {
    result = await driver.reinstall(vmid, {
      name: live.name || instance.pve.name || instance.name,
      cores: live.cores ? specs.cpus : (product.cpu || 1), memoryMB: Number(live.memory || Number(product.memory || 1) * 1024),
      diskGB: Math.max(Number(product.disk || 10), specs.diskGB), templateVmid, importFrom,
      ...(instance.diskIoPolicy ? { diskIoLimits: instanceDiskIoLimits(instance) } : {}),
      cloudUser, vmIdentity: instance.pve.identity, expectedDigest: live.digest, password: nextPassword, previousPassword,
      requestedSshKey: Boolean(requestedSshKey), sshPublicKey: requestedSshKey || (live.sshkeys ? decodeURIComponent(live.sshkeys) : undefined),
      nameserver: live.nameserver || node?.pve?.nameserver || undefined,
      cloudInitCustom: live.cicustom || node?.pve?.cicustom || undefined,
      bridge: specs.bridge || profile.bridge || node?.pve?.bridge || 'vmbr0',
      vlanTag: specs.vlanTag ?? profile.vlanTag, mac: nicMac(live.net0),
      bandwidthMbps: trafficExhausted(instance) ? Math.min(Number(product.bandwidth) || 5, 5) : product.bandwidth || specs.bandwidthMbps,
      nicBandwidthAllocation: trafficNicLimits(instance, pveBandwidthNicSlots(live)),
      ...(bridge1 ? { bridge1, vlanTag1: profile.vlanTag1, mac1: nicMac(live.net1), ipconfig1: live.ipconfig1 || ipv6 } : {}),
      ipconfig0,
    });
  } catch (error) {
    if (['PVE_SAFE_REINSTALL_UNAVAILABLE', 'PVE_REINSTALL_TEMPLATE_INCOMPATIBLE', 'PVE_REINSTALL_SNAPSHOTS',
      'PVE_REINSTALL_WINDOWS_SSH', 'INVALID_WINDOWS_PASSWORD'].includes(error.code)) throw error;
    throw fail(502, 'PVE_REINSTALL_FAILED', 'PVE 重装未完成，请检查节点任务与实例状态');
  }
  return c.write(db => {
    const row = instanceForActor(db, instance.id, c.user);
    row.initialUser = result?.username || cloudUser; row.initialPasswordEnc = encryptedPassword; row.rootPasswordSet = true;
    if (result?.guestOsFamily) row.guestOsFamily = result.guestOsFamily;
    row.image = image; row.reinstalledAt = now(); row.status = 'active'; row.updatedAt = now();
    log(db, c.user, `实例 #${row.id} 已重装系统`, { instanceId: row.id });
    return customerInstance(row);
  });
});
function firewallInstanceForActor(db, id, actor) {
  const instance = instanceForActor(db, id, actor);
  if (instance.userId !== actor.id) assertUserVmRole(actor, get(db, 'users', instance.userId));
  return instance;
}
addRoute('GET', '/instances/:id/security-groups', 'customer', '路径 id → 实例所有者的可选安全组', c => {
  const instance = firewallInstanceForActor(c.db, c.params.id, c.user);
  return c.db.groups.filter(group => group.userId === instance.userId).map(({ id, name }) => ({ id, name }));
});
addRoute('POST', '/instances/:id/security-group', 'customer', '{ groupId } → Instance', async c => {
  const instance = firewallInstanceForActor(c.db, c.params.id, c.user);
  const groupId = c.body.groupId == null ? null : integer(c.body.groupId, 'groupId', 1);
  if (!instance.pve?.vmid) throw fail(409, 'INSTANCE_FIREWALL_UNAVAILABLE', '当前实例没有可用的安全组同步接口');
  const driver = instanceDriverFor(c, instance);
  if (!driver) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '实例所属计算节点驱动未配置');
  if (groupId == null) {
    const { clearManagedFirewallRules } = await import('./firewall.mjs');
    try { await clearManagedFirewallRules(driver, instance.pve.vmid); }
    catch {
      c.write(db => {
        const row = get(db, 'instances', instance.id);
        Object.assign(row, { firewallSyncStatus: 'failed', firewallSyncError: '节点未确认安全组规则已清除，可重试解除关联', updatedAt: now() });
      });
      await c.store.persist?.();
      throw fail(502, 'FIREWALL_SYNC_FAILED', '节点未确认安全组规则已清除，可重试解除关联');
    }
  }
  const updated = c.write(db => {
    const row = instanceForActor(db, instance.id, c.user);
    const group = groupId == null ? null : get(db, 'groups', groupId, row.userId);
    row.securityGroupId = group?.id ?? null;
    row.firewallSyncStatus = group ? 'pending' : 'disabled';
    Object.assign(row, { firewallSyncError: '', firewallRuleCount: 0, firewallRulesHash: '' });
    row.updatedAt = now();
    log(db, c.user, group ? `实例 #${row.id} 绑定安全组 ${group.name}` : `实例 #${row.id} 解除安全组`, { instanceId: row.id });
    return row;
  });
  if (groupId != null) {
    await c.store.persist?.();
    const { syncInstanceFirewall } = await import('./firewall.mjs');
    try { await syncInstanceFirewall(c.store, updated.id, driver, instanceNodeFor(c.db, updated)); }
    catch { /* Return the saved association with its failed sync status. */ }
  }
  return customerInstance(instanceForActor(c.store.read(), updated.id, c.user));
});
addRoute('POST', '/instances/:id/firewall/sync', 'customer', '{} → Instance', async c => {
  const instance = firewallInstanceForActor(c.db, c.params.id, c.user);
  if (!instance.securityGroupId) conflict('实例尚未绑定安全组');
  if (!instance.pve?.vmid) conflict('实例没有可用的 PVE 虚拟机');
  const driver = instanceDriverFor(c, instance);
  if (!driver) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '实例所属 PVE 驱动未配置');
  const { syncInstanceFirewall } = await import('./firewall.mjs');
  await syncInstanceFirewall(c.store, instance.id, driver, instanceNodeFor(c.db, instance));
  return customerInstance(instanceForActor(c.store.read(), instance.id, c.user));
});
addRoute('POST', '/instances/:id/renew', 'customer', '{ months, requestId } → { order, instance }', c => c.write(db => {
  const instance = get(db, 'instances', c.params.id, c.user.id), user = get(db, 'users', c.user.id);
  if (isProductlessVm(instance)) conflict('未关联商品的虚拟机不参与在线计费');
  if (hasUnlimitedTerm(instance)) unlimitedTermBilling();
  const months = integer(c.body.months, 'months', 1, 36);
  const requestId = text(c.body.requestId, 'requestId', 12, 100), prior = db.idempotency.find(row => row.userId === user.id && row.key === requestId);
  if (prior) { if (prior.payload !== `renew:${instance.id}:${months}`) conflict('请求编号已使用'); return { order: get(db, 'orders', prior.orderId, user.id), instance: customerInstance(instance) }; }
  const originalOrder = db.orders.find(row => Number(row.id) === Number(instance.orderId));
  if (hasLegacyDdosCharge(originalOrder)) throw fail(409, 'LEGACY_DDOS_RENEWAL_REVIEW_REQUIRED', '该实例来自包含旧 DDoS 附加费的历史订单，续费已暂停，请联系管理员人工核对账务');
  if (isLegacyUpstreamInstance(instance)) throw fail(409, 'UPSTREAM_RENEW_UNAVAILABLE', '该实例不支持在线续费，请联系管理员');
  if (!['active', 'running', 'stopped', 'expired', 'suspended'].includes(instance.status) || instance.lifecycleAction || instance.pendingBillingChange || instance.pendingNetworkChange) conflict('当前实例状态无法续费或有操作待核对');
  const createdAt = now();
  const startAt = new Date(Math.max(Date.parse(createdAt), Date.parse(instance.expiresAt) || 0)).toISOString();
  const endAt = new Date(Date.parse(startAt) + months * MONTH).toISOString();
  const order = addRow(db, 'orders', { createdAt, servicePeriod: { startAt, endAt }, userId: user.id, type: '续费订单', status: 'fulfilled', productId: instance.productId, product: instance.product,
    image: instance.image, months, quantity: 1, total: instance.monthlyPrice * months, payment: '钱包', instanceIds: [instance.id],
    ipv6MonthlyCents: renewalIpv6MonthlyCents(db, instance) });
  money(db, user, -order.total, '续费订单', '续费扣款', order.id); instance.expiresAt = endAt;
  if (instance.status === 'expired') {
    instance.status = instance.stoppedAt ? 'stopped' : 'active';
    Object.assign(instance, { expiredAt: '', graceUntil: '', lifecycleAction: '', lifecycleActionAt: '', lifecycleError: '', lifecycleAttempts: 0 });
    delete instance.statusBeforeExpiry;
  }
  instance.expiryWarningAt = '';
  instance.updatedAt = now();
  db.idempotency.push({ userId: user.id, key: requestId, payload: `renew:${instance.id}:${months}`, orderId: order.id }); log(db, user, `续费实例 #${instance.id}`, { instanceId: instance.id, orderId: order.id }); return { order, instance: customerInstance(instance) };
}));

addRoute('GET', '/wallet', 'customer', '无 → Wallet', c => ({ balance: c.user.balance, transactions: ownerRows(c.db, 'transactions', c.user), withdrawals: ownerRows(c.db, 'withdrawals', c.user) }));
function publicRecharge({ gatewayAccount, requestId, ...order }) {
  return order;
}
function rechargeSummary(row) {
  const { id, userId, createdAt, amount, status } = row;
  return { id, userId, createdAt, type: '充值订单', status, product: { name: '钱包充值' }, payment: '易支付', total: amount, instanceIds: [] };
}
function checkoutUrl(epay, row) {
  if (!epay.options.enabled) throw fail(503, 'EPAY_DISABLED', '在线充值暂未开放');
  if (row.gatewayAccount !== epay.account || !epay.options.channels.some(({ id }) => id === row.channel)) {
    conflict('该充值单的支付渠道当前不可用，请联系平台核对');
  }
  return epay.checkout(row);
}

addRoute('GET', '/wallet/recharge-options', 'customer', '无 → RechargeOptions', c => c.epay.options);
addRoute('GET', '/wallet/recharges', 'customer', '无 → RechargeOrder[]（仅本人）', c => ownerRows(c.db, 'rechargeOrders', c.user).map(publicRecharge));
addRoute('GET', '/wallet/recharges/:id', 'customer', '路径 id → RechargeOrder（仅本人）', c => publicRecharge(get(c.db, 'rechargeOrders', c.params.id, c.user.id)));
addRoute('POST', '/wallet/recharges', 'customer', '{ amount, channel, requestId } → { order, checkoutUrl }', c => {
  const { minAmount, maxAmount, channels, enabled } = c.epay.options;
  const pubOpts = publicRechargeOptions(c.epay, c.db.billingSettings);
  const chCfg = pubOpts.channels.find(({ id }) => id === c.body.channel);
  const effMin = Math.max(minAmount, chCfg?.minAmount || 0, c.db.billingSettings ? pubOpts.minAmount : minAmount);
  const effMax = c.db.billingSettings ? Math.min(maxAmount, pubOpts.maxAmount) : maxAmount;
  const amount = integer(c.body.amount, 'amount', minAmount, maxAmount);
  const channel = text(c.body.channel, 'channel', 1, 32);
  const requestId = text(c.body.requestId, 'requestId', 12, 100);
  const prior = c.db.rechargeOrders.find(row => row.userId === c.user.id && row.requestId === requestId);
  if (prior) {
    if (prior.amount !== amount || prior.channel !== channel) conflict('请求编号已使用');
    return { order: publicRecharge(prior), checkoutUrl: prior.status === 'credited' ? null : checkoutUrl(c.epay, prior) };
  }
  if (!enabled) throw fail(503, 'EPAY_DISABLED', '在线充值暂未开放');
  if (!channels.some(({ id }) => id === channel)) invalid('channel');
  if (amount < effMin || amount > effMax) throw fail(400, 'INVALID_AMOUNT', `当前渠道充值金额需在 ${(effMin / 100).toFixed(2)} - ${(effMax / 100).toFixed(2)} 元之间`);
  const pricing = billingDiscountForAmount(c.db.billingSettings, amount);
  return c.write(db => {
    const order = addRow(db, 'rechargeOrders', {
      userId: c.user.id, outTradeNo: `R${secret(14)}`, gatewayAccount: c.epay.account, requestId, amount,
      ...(pricing.payCents !== amount ? { payAmount: pricing.payCents, discountPercent: pricing.discountPercent } : {}),
      channel, currency: c.epay.options.currency, status: 'awaiting_payment', tradeNo: null, paidAt: null, transactionId: null
    });
    const url = checkoutUrl(c.epay, order);
    return { order: publicRecharge(order), checkoutUrl: url };
  });
});
addRoute('POST', '/wallet/recharges/:id/checkout', 'customer', '{} → { order, checkoutUrl }', c => {
  const order = get(c.db, 'rechargeOrders', c.params.id, c.user.id);
  return { order: publicRecharge(order), checkoutUrl: order.status === 'credited' ? null : checkoutUrl(c.epay, order) };
});

function recordEpayPayment(c) {
  const { out_trade_no: outTradeNo, trade_no: tradeNo, trade_status: tradeStatus, type, money: rawAmount, currency } = c.body;
  if (!c.epay.options.enabled || !c.epay.verify(c.body) || tradeStatus !== 'TRADE_SUCCESS' ||
      !/^R[a-f0-9]{28}$/.test(outTradeNo ?? '') || !/^[A-Za-z0-9_.-]{1,100}$/.test(tradeNo ?? '')) return false;
  const order = c.db.rechargeOrders.find(row => row.outTradeNo === outTradeNo && row.gatewayAccount === c.epay.account);
  if (!order || order.channel !== type || (order.payAmount ?? order.amount) !== parseEpayMoney(rawAmount) || (currency !== undefined && order.currency !== currency)) return false;
  if (order.status === 'credited') return order.tradeNo === tradeNo;
  if (order.status !== 'awaiting_payment' || c.db.rechargeOrders.some(row => row.gatewayAccount === c.epay.account && row.tradeNo === tradeNo)) return false;

  // State mutations run synchronously in the single server process.
  return c.write(db => {
    const row = get(db, 'rechargeOrders', order.id), user = get(db, 'users', row.userId);
    const ledger = money(db, user, row.amount, '在线充值', '易支付充值到账', row.id, null);
    ledger.payment = '易支付';
    ledger.tradeNo = tradeNo;
    row.status = 'credited';
    row.tradeNo = tradeNo;
    row.transactionId = ledger.id;
    row.paidAt = ledger.createdAt;
    const emailJob = enqueueEmail(db, c.email, { type: 'recharge_credited', eventId: ledger.id, userId: user.id, orderId: row.id, transactionId: ledger.id });
    log(db, user, `钱包充值单 #${row.id} 已到账`, { orderId: row.id, transactionId: ledger.id, source: 'epay', ...(emailJob ? { emailJobId: emailJob.id } : {}) });
    return true;
  });
}
for (const method of ['GET', 'POST']) {
  addRoute(method, notifyPath.slice('/api/v1'.length), 'gateway', '易支付签名参数 → 纯文本 success|fail', recordEpayPayment);
}

addRoute('POST', '/wallet/withdrawals', 'customer', '{ amount, destination, requestId } → Withdrawal', c => c.write(db => {
  const user = get(db, 'users', c.user.id);
  const amount = integer(c.body.amount, 'amount', 1), destination = text(c.body.destination, 'destination'), requestId = text(c.body.requestId, 'requestId', 12, 100);
  const prior = db.withdrawals.find(row => row.userId === user.id && row.requestId === requestId);
  if (prior) {
    if (prior.amount !== amount || prior.destination !== destination) conflict('请求编号已使用');
    return prior;
  }
  const row = addRow(db, 'withdrawals', { userId: user.id, amount, destination, requestId, status: 'pending' });
  money(db, user, -amount, '提现', `提现 #${row.id} 预留`);
  log(db, user, `申请提现 #${row.id}`);
  return row;
}));
addRoute('GET', '/logbook', 'customer', '无 → Log[]', c => ownerRows(c.db, 'logs', c.user).map(({ actorId, customerCopy, ...row }) => row));
addRoute('GET', '/tickets', 'customer', '无 → Ticket[]', c => ownerRows(c.db, 'tickets', c.user).map(customerTicket));
addRoute('GET', '/tickets/:id', 'customer', '路径 id → Ticket', c => {
  const ticket = get(c.db, 'tickets', c.params.id, c.user.id);
  return customerTicket(ticket);
});
addRoute('POST', '/tickets', 'customer', '{ title, category, content, instanceId? } → Ticket', c => c.write(db => {
  const instanceId = c.body.instanceId == null ? null : get(db, 'instances', integer(c.body.instanceId, 'instanceId', 1), c.user.id).id;
  const priority = choose(c.body.priority ?? 'normal', 'priority', ['low', 'normal', 'high', 'urgent']);
  const row = addRow(db, 'tickets', { userId: c.user.id, instanceId, status: 'open', updatedAt: now(), title: text(c.body.title, 'title'),
    category: choose(c.body.category, 'category', CATEGORIES), priority, slaDueAt: ticketSlaDue(priority), assignedTo: null, messages: [{ author: 'customer', content: text(c.body.content, 'content', 1, 10000), createdAt: now() }] });
  log(db, c.user, `创建工单 #${row.id}`);
  return customerTicket(row);
}));
function reply(db, id, owner, actor, content, email, internal = false) {
  const ticket = get(db, 'tickets', id, owner);
  if (ticket.status === 'closed') conflict('工单已关闭');
  ticket.messages.push({ author: actor.role, content: text(content, 'content', 1, 10000), internal: internal === true, createdAt: now() });
  ticket.updatedAt = now();
  let emailJob;
  if (!internal && owner === undefined && actor.role === 'admin' && actor.id !== ticket.userId) {
    emailJob = enqueueEmail(db, email, { type: 'ticket_reply', eventId: `${id}:${ticket.messages.length}`, userId: ticket.userId, ticketId: id });
  }
  log(db, actor, `回复工单 #${id}`, { ticketId: id, ...(emailJob ? { emailJobId: emailJob.id } : {}) });
  return ticket;
}
addRoute('POST', '/tickets/:id/replies', 'customer', '{ content } → Ticket', c => c.write(db => customerTicket(reply(db, c.params.id, c.user.id, c.user, c.body.content, c.email))));
addRoute('POST', '/tickets/:id/close', 'customer', '{} → Ticket', c => c.write(db => {
  const row = get(db, 'tickets', c.params.id, c.user.id);
  if (row.status !== 'closed') { row.status = 'closed'; row.updatedAt = now(); log(db, c.user, `关闭工单 #${row.id}`); }
  return customerTicket(row);
}));
addRoute('GET', '/security/groups', 'customer', '无 → Group[]', c => ownerRows(c.db, 'groups', c.user));
addRoute('POST', '/security/groups', 'customer', '{ name, description? } → Group', c => c.write(db => addRow(db, 'groups', {
  userId: c.user.id, name: text(c.body.name, 'name'), description: text(c.body.description ?? '', 'description', 0, 300), rules: []
})));
addRoute('GET', '/security/groups/:id', 'customer', '路径 id → Group', c => get(c.db, 'groups', c.params.id, c.user.id));
addRoute('PATCH', '/security/groups/:id', 'customer', '{ name?, description?, rules? } → Group', async c => {
  const row = c.write(db => {
    const target = get(db, 'groups', c.params.id, c.user.id);
    if (Object.hasOwn(c.body, 'rules') && db.instances.some(instance => instance.securityGroupId === target.id
      && instance.lifecycleAction === TRANSFER_LIFECYCLE)) {
      conflict('实例转移正在处理或待核对');
    }
    if (Object.hasOwn(c.body, 'name')) target.name = text(c.body.name, 'name');
    if (Object.hasOwn(c.body, 'description')) target.description = text(c.body.description, 'description', 0, 300);
    if (Object.hasOwn(c.body, 'rules')) {
      if (!Array.isArray(c.body.rules) || c.body.rules.length > 50) invalid('rules');
      target.rules = c.body.rules.map(r => {
        if (!r || typeof r !== 'object') invalid('rules');
        const protocol = choose(r.protocol, 'protocol', ['tcp', 'udp', 'icmp', 'all']);
        const port = securityPort(r.port);
        if (port && !['tcp', 'udp'].includes(protocol)) invalid('port');
        return { direction: choose(r.direction, 'direction', ['in', 'out']), protocol, port,
          source: securitySource(r.source), action: choose(r.action, 'action', ['allow', 'deny']) };
      });
    }
    target.updatedAt = now();
    return target;
  });
  if (!Object.hasOwn(c.body, 'rules')) return row;
  const bound = c.store.read().instances.filter(instance => instance.userId === c.user.id && instance.securityGroupId === row.id && instance.pve?.vmid && instance.status !== 'deleted');
  const firewallSync = { synced: 0, failed: 0 };
  const { syncInstanceFirewall } = await import('./firewall.mjs');
  for (const candidate of bound) {
    try {
      await withInstanceLock(c.store, candidate.id, async () => {
        const db = c.store.read();
        const instance = db.instances.find(item => item.id === candidate.id);
        if (!instance || instance.userId !== c.user.id || instance.securityGroupId !== row.id) return;
        requireLiveInstance(instance);
        const driver = instanceDriverFor({ ...c, db }, instance);
        if (!driver) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '实例节点驱动不可用');
        await verifyVmBinding(db, instance, driver);
        await syncInstanceFirewall(c.store, instance.id, driver, instanceNodeFor(db, instance));
        firewallSync.synced += 1;
      });
    } catch (error) {
      firewallSync.failed += 1;
      c.write(db => {
        const instance = db.instances.find(item => item.id === candidate.id && item.userId === c.user.id && item.securityGroupId === row.id);
        if (instance) Object.assign(instance, { firewallSyncStatus: 'failed', firewallSyncError: String(error.message).slice(0, 300), updatedAt: now() });
      });
    }
  }
  return { ...row, firewallSync };
});
addRoute('DELETE', '/security/groups/:id', 'customer', '路径 id → { id }', c => c.write(db => {
  const group = get(db, 'groups', c.params.id, c.user.id);
  if (db.instances.some((row) => row.securityGroupId === group.id && row.status !== 'deleted')) conflict('安全组仍有关联实例，请先解绑');
  if (db.orders.some(row => row.userId === c.user.id && ['unpaid', 'pending', 'provisioning'].includes(row.status)
    && row.options?.securityGroup && row.options.securityGroupId === group.id)) conflict('安全组仍被未完成订单使用');
  return remove(db, 'groups', group.id, c.user.id);
}));
addRoute('GET', '/security/ssh-keys', 'customer', '无 → SshKey[]', c => ownerRows(c.db, 'keys', c.user));
addRoute('POST', '/security/ssh-keys', 'customer', '{ name, publicKey } → SshKey', c => c.write(db => {
  const publicKey = text(c.body.publicKey, 'publicKey', 16, 12000);
  const parts = publicKey.split(/[ \t]+/);
  if (!/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521))$/.test(parts[0]) || !/^[A-Za-z0-9+/]+={0,2}$/.test(parts[1] || '') || /[\r\n]/.test(publicKey)) invalid('publicKey');
  const blob = Buffer.from(parts[1], 'base64');
  if (blob.length < 16 || blob.toString('base64').replace(/=+$/, '') !== parts[1].replace(/=+$/, '')) invalid('publicKey');
  const length = blob.readUInt32BE();
  if (length + 4 >= blob.length || blob.subarray(4, length + 4).toString() !== parts[0]) invalid('publicKey');
  const fingerprint = 'SHA256:' + createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
  if (db.keys.some(key => key.userId === c.user.id && key.fingerprint === fingerprint)) conflict('密钥已存在');
  return addRow(db, 'keys', { userId: c.user.id, name: text(c.body.name, 'name'), publicKey, fingerprint });
}));
addRoute('DELETE', '/security/ssh-keys/:id', 'customer', '路径 id → { id }', c => c.write(db => remove(db, 'keys', c.params.id, c.user.id)));
addRoute('GET', '/transfers', 'customer', '无 → { code, transfers, availableInstances }', c => {
  const transfers = c.db.transfers.filter(row => row.userId === c.user.id || row.recipientId === c.user.id);
  const reserved = new Set(transfers.filter(row => ['pending', 'processing', 'review'].includes(row.status)).map(row => row.instanceId));
  return {
    code: c.user.transferCode,
    transfers: transfers.map(publicTransfer),
    availableInstances: c.db.instances.filter(row => c.vault && row.userId === c.user.id && !reserved.has(row.id)
      && !transferBlocker(c.db, row) && !instanceBusy(c.store, row.id))
      .map(({ id, name, ip, monthlyPrice, expiresAt }) => ({ id, name, ip, monthlyPrice, expiresAt })),
  };
});
addRoute('POST', '/transfers', 'customer', '{ instanceId, code, confirmRebuild: true } → Transfer', c => c.write(db => {
  const instance = get(db, 'instances', integer(c.body.instanceId, 'instanceId', 1), c.user.id);
  assertTransferEligible(c.store, db, instance);
  if (!c.vault) throw fail(503, 'VAULT_UNAVAILABLE', '无法安全保存新登录凭据');
  const rawCode = String(c.body.code ?? '').trim().toUpperCase();
  if (rawCode.length !== 24) throw fail(400, 'TRANSFER_CODE_INVALID', '接收方转移码格式不正确，请输入 24 位有效转移码');
  const recipient = db.users.find(user => user.transferCode === rawCode);
  if (!recipient) throw fail(400, 'TRANSFER_CODE_NOT_FOUND', '接收方转移码不存在，请核对后重试');
  if (recipient.id === c.user.id) throw fail(400, 'TRANSFER_SELF_FORBIDDEN', '不能将实例转移给自己');
  if (recipient.disabled) conflict('接收账户不可用');
  if (db.transfers.some(t => t.instanceId === instance.id && ['pending', 'processing'].includes(t.status))) conflict('实例已有待处理转移');
  if (c.body.confirmRebuild !== true) conflict('请确认实例转移会重建系统并永久删除旧数据、快照及备份');
  const row = addRow(db, 'transfers', { userId: c.user.id, recipientId: recipient.id, instanceId: instance.id, name: instance.name, mode: 'rebuild', status: 'pending' });
  log(db, c.user, `申请转移实例 #${instance.id}`, { instanceId: instance.id });
  return publicTransfer(row);
}));
addRoute('POST', '/transfers/:id/decision', 'customer', '{ action: accept|reject|cancel, confirmRebuild? } → Transfer', async c => {
  const accepted = c.write(db => {
    const row = get(db, 'transfers', c.params.id), action = choose(c.body.action, 'action', ['accept', 'reject', 'cancel']);
    if ((action === 'cancel' ? row.userId : row.recipientId) !== c.user.id) notFound();
    if (action === 'accept' && ['processing', 'accepted', 'review'].includes(row.status)) return row;
    if (row.status !== 'pending') conflict('转移已处理');
    if (action === 'accept') {
      if (row.mode !== 'rebuild') conflict('该转移申请来自旧版本，请取消后重新发起，以确认重建和清理规则');
      if (c.body.confirmRebuild !== true) conflict('请确认实例转移会重建系统并永久删除旧数据、快照及备份');
      const instance = get(db, 'instances', row.instanceId, row.userId);
      const recipient = get(db, 'users', row.recipientId);
      if (recipient.disabled || recipient.id === instance.userId) conflict('接收账户不可用');
      assertTransferEligible(c.store, db, instance);
      if (!c.vault) throw fail(503, 'VAULT_UNAVAILABLE', '无法安全保存新登录凭据');
      queueInstanceTransfer(db, instance, recipient, c.user.id, row);
      log(db, c.user, `开始重建并转移实例 #${instance.id}`, { instanceId: instance.id, transferId: row.id });
    } else Object.assign(row, { status: action === 'reject' ? 'rejected' : 'cancelled', processedAt: now() });
    log(db, c.user, `处理实例转移 #${row.id}：${action}`, { instanceId: row.instanceId });
    return row;
  });
  if (accepted.status === 'processing') {
    await c.store.persist?.();
    c.vncBroker?.revokeInstance(accepted.instanceId);
    wakeJobWorkers(c.store);
  }
  return publicTransfer(accepted);
});
addRoute('GET', '/ip-changes', 'customer', '无 → IpChange[] 含 orderAccessible', c => {
  const orderIds = new Set(ownerRows(c.db, 'orders', c.user).map(row => row.id));
  return ownerRows(c.db, 'ipChanges', c.user).map(row => ({ ...row, orderAccessible: orderIds.has(row.orderId) }));
});
addRoute('POST', '/ip-changes', 'customer', '{ instanceId, requestId } → IpChange', c => c.write(db => {
  const user = c.user, instance = get(db, 'instances', integer(c.body.instanceId, 'instanceId', 1), user.id);
  requireInstanceConfigAccess(instance, user);
  const requestId = text(c.body.requestId, 'requestId', 12, 100);
  const prior = db.ipChanges.find(row => row.userId === user.id && row.requestId === requestId);
  if (prior) {
    if (prior.instanceId !== instance.id) conflict('请求编号已用于其他实例');
    return prior;
  }
  if (instance.kind !== 'cloud') conflict('仅云服务器可申请更换 IP');
  if (instance.lifecycleAction === TRANSFER_LIFECYCLE) conflict('实例转移正在处理或待核对');
  if (instance.status === 'deleted' || instance.lifecycleAction === 'refund_destroy') conflict('实例已删除或正在退款');
  if (db.ipChanges.some(row => row.instanceId === instance.id && row.userId === user.id && row.status === 'pending')) conflict('该实例已有待处理的 IP 更换申请');
  const row = addRow(db, 'ipChanges', { userId: user.id, requestId, instanceId: instance.id, instanceName: instance.name, orderId: instance.orderId, status: 'pending', refundProgress: '—', amount: 0 });
  row.requestNumber = `IP${String(row.id).padStart(6, '0')}`;
  log(db, user, `提交 IP 更换申请 #${row.id}`, { instanceId: instance.id, orderId: instance.orderId, ipChangeId: row.id });
  return row;
}));
const ipChangeInstance = (db, change) => db.instances.find(instance =>
  instance.id === change.instanceId && instance.userId === change.userId && instance.kind === 'cloud' && instance.status !== 'deleted');

function ipChangeNetwork(instance) {
  const ipv4 = instance.ipv4 || instance.ipv4Addresses?.[0] || (isIP(instance.ip) === 4 ? instance.ip : '');
  const ipv6 = [instance.ipv6, ...(instance.ipv6Addresses || []), instance.ip].find(ip => isIP(ip) === 6) || '';
  const poolTypes = new Set();
  if (ipv4 || !ipv6) poolTypes.add((instance.networkMode || instance.product?.networkMode) === 'dedicated' ? 'public' : 'nat');
  if (ipv6) poolTypes.add('ipv6');
  return { ipv4, ipv6, poolTypes, current: new Set([instance.ip, ipv4, ipv6, ...(instance.ipv4Addresses || []), ...(instance.ipv6Addresses || [])]) };
}

addRoute('GET', '/admin/ip-changes', 'admin', '无 → AdminIpChange[]', c => {
  const users = new Map(c.db.users.map(user => [user.id, user.name]));
  const cloudOwners = new Map(c.db.instances.filter(instance => instance.kind === 'cloud' && instance.status !== 'deleted'
    && instance.lifecycleAction !== TRANSFER_LIFECYCLE).map(instance => [instance.id, instance.userId]));
  return c.db.ipChanges.map(row => ({ ...row, ownerName: users.get(row.userId) ?? '',
    canApprove: row.status === 'pending' && cloudOwners.get(row.instanceId) === row.userId }));
});
addRoute('GET', '/admin/ip-changes/:id/addresses', 'admin', '无 → { addresses: IpChangeAddress[] }', c => {
  const row = get(c.db, 'ipChanges', c.params.id);
  if (row.status !== 'pending') conflict('IP 更换申请已处理');
  const instance = ipChangeInstance(c.db, row);
  if (!instance) conflict('实例归属、状态或类型已不符合条件，请拒绝此申请');
  if (instance.lifecycleAction === TRANSFER_LIFECYCLE) conflict('实例转移正在处理或待核对');
  const node = instanceNodeFor(c.db, instance);
  if (!node) return { addresses: [] };
  const { poolTypes, current } = ipChangeNetwork(instance);
  const time = Date.now();
  const addresses = (c.db.ipAddresses || []).filter(entry => entry.nodeId === node.id
    && poolTypes.has(entry.poolType)
    && !current.has(entry.ip)
    && isAddressAvailable(entry, time))
    .map(({ id, ip, poolType }) => ({ id, ip, poolType }));
  return { addresses };
});
addRoute('POST', '/admin/ip-changes/:id/decision', 'admin', '{ action: approve|reject, ipEntryId?, ip? } → IpChange', c => c.write(db => {
  const row = get(db, 'ipChanges', c.params.id);
  const action = choose(c.body.action, 'action', ['approve', 'reject']);
  const target = action === 'approve' ? 'approved' : 'rejected';
  const ipEntryId = action === 'approve' && c.body.ipEntryId != null ? text(c.body.ipEntryId, 'ipEntryId', 1, 64) : '';
  const requestedIp = action === 'approve' && !ipEntryId ? text(c.body.ip, 'ip', 1, 45) : null;
  if (requestedIp && !isIP(requestedIp)) invalid('ip');
  const instance = ipChangeInstance(db, row);
  const node = instanceNodeFor(db, instance);
  const selectedEntry = ipEntryId
    ? (db.ipAddresses || []).find(entry => entry.id === ipEntryId)
    : requestedIp && node
      ? (db.ipAddresses || []).find(entry => entry.nodeId === node.id && entry.ip === requestedIp)
      : null;
  const ip = selectedEntry?.ip || requestedIp;
  if (row.status === target && (action === 'reject' || (ipEntryId ? row.ipEntryId === ipEntryId : row.ip === ip))) return row;
  if (row.status !== 'pending') conflict('IP 更换申请已处理');
  if (action === 'approve') {
    if (instance?.lifecycleAction === TRANSFER_LIFECYCLE) conflict('实例转移正在处理或待核对');
    if (!instance || instance.lifecycleAction === 'refund_destroy') conflict('实例归属、状态或类型已不符合条件，请拒绝此申请');
    if (ipEntryId && (!selectedEntry || selectedEntry.nodeId !== node?.id)) conflict('所选地址已不可用，请重新打开登记窗口');
    const network = ipChangeNetwork(instance);
    if (network.current.has(ip)) conflict('请选择与实例现有地址不同的 IP');
    if (selectedEntry) {
      if (!network.poolTypes.has(selectedEntry.poolType)) conflict('所选地址类型与实例网络模式不匹配');
      const ipv6 = selectedEntry.poolType === 'ipv6';
      if (isIP(ip) !== (ipv6 ? 6 : 4)) conflict('地址库类型与 IP 地址格式不匹配');
      if (!isAddressAvailable(selectedEntry)) conflict('所选地址已不可用，请重新打开登记窗口');
      const prior = ipv6 ? network.ipv6 : network.ipv4;
      const previous = db.ipAddresses.find(entry => entry.nodeId === node.id && entry.poolType === selectedEntry.poolType
        && entry.instanceId === instance.id && entry.ip === prior && ['allocated', 'reserved'].includes(entry.status));
      if (previous) releaseAddress(db, previous);
      Object.assign(selectedEntry, { status: 'allocated', instanceId: instance.id, orderId: instance.orderId || null, cooldownUntil: '', updatedAt: now() });
      const addressField = ipv6 ? 'ipv6' : 'ipv4';
      const listField = ipv6 ? 'ipv6Addresses' : 'ipv4Addresses';
      instance[addressField] = ip;
      instance[listField] = [ip, ...(instance[listField] || []).filter(address => address !== prior)];
      if (!ipv6 || !network.ipv4) instance.ip = ip;
      if (selectedEntry.poolType === 'public' && instance.sshEndpoint?.startsWith(`${prior}:`)) {
        instance.sshEndpoint = ip + instance.sshEndpoint.slice(prior.length);
      }
      row.ipEntryId = selectedEntry.id;
    } else {
      const elsewhere = (db.ipAddresses || []).some(entry => entry.ip === ip && entry.nodeId !== node?.id);
      if (elsewhere) conflict('该地址属于其他节点，请选择实例所属节点地址库中的 IP');
      instance.ip = ip;
    }
    row.ip = ip;
  }
  row.status = target;
  row.processedAt = now();
  row.processedBy = c.user.id;
  const related = { instanceId: row.instanceId, orderId: row.orderId, ipChangeId: row.id, actorId: c.user.id };
  const description = `IP 更换申请 #${row.id} 已${ip ? '登记更换' : '拒绝'}`;
  log(db, c.user, description, related);
  if (row.userId !== c.user.id) log(db, get(db, 'users', row.userId), description, { ...related, customerCopy: true });
  return row;
}));
function assertProductImages(db, product, previous = {}) {
  if (product.kind !== 'cloud') return;
  if (previous.kind === 'cloud' && previous.nodeId === product.nodeId
    && JSON.stringify(previous.images) === JSON.stringify(product.images)) return;
  const node = (db.computeNodes || []).find(row => row.id === product.nodeId);
  const options = new Set(nodeProductTemplates(node).map(item => imageKey(item.alias)));
  for (const image of product.images) {
    const isCloud = approvedCloudTemplates(db).some(item => imageKey(item.alias) === imageKey(image));
    if ((isCloud || node?.pve?.cloudTemplateBindings) && (!product.nodeId || !options.has(imageKey(image)))) {
      throw Object.assign(fail(409, 'PVE_TEMPLATE_UNAVAILABLE', `「${image}」尚未绑定到该计算节点，请在节点模板管理中绑定后再添加`), { field: 'images' });
    }
  }
}
addRoute('GET', '/admin/product-template-options', 'admin', '?nodeId= → { templates }', c => {
  const id = c.url.searchParams.get('nodeId');
  const node = id && (c.db.computeNodes || []).find(row => row.id === id);
  if (id && !node) notFound();
  return { templates: nodeProductTemplates(node), managed: Boolean(node?.pve?.cloudTemplateBindings) };
});
addRoute('GET', '/admin/products', 'admin', '无 → Product[]（含下架）', c => c.db.products.filter(row => !row.catalogDeletedAt));
addRoute('POST', '/admin/products', 'admin', 'ProductInput → Product', c => c.write(db => {
  const input = productInput(c.body);
  if (input.nodeId && !(db.computeNodes || []).some((node) => node.id === input.nodeId)) conflict('商品绑定的计算节点不存在', 'nodeId');
  assertProductNodeBandwidth(db, input);
  assertProductResourceLimits(db, input);
  assertProductImages(db, input);
  const row = addRow(db, 'products', { ...input, revision: 0 });
  log(db, c.user, `创建商品 #${row.id}`);
  return row;
}));
addRoute('PATCH', '/admin/products/:id', 'admin', 'Partial<ProductInput> & { expectedRevision? } → Product', c => c.write(db => {
  const row = get(db, 'products', c.params.id), revision = row.revision ?? 0;
  if (row.catalogDeletedAt) notFound();
  if (c.body.expectedRevision !== undefined && integer(c.body.expectedRevision, 'expectedRevision', 0, Number.MAX_SAFE_INTEGER) !== revision) {
    conflict('商品或可用库存已有变化，请重新打开编辑表单');
  }
  if (c.body.active === false && Object.keys(c.body).every(key => key === 'active' || key === 'expectedRevision')) {
    if (row.active !== false) {
      Object.assign(row, { active: false, revision: revision + 1 });
      log(db, c.user, `下架商品 #${row.id}`);
    }
    return row;
  }
  const update = productInput(c.body, row);
  if (update.nodeId && !(db.computeNodes || []).some((node) => node.id === update.nodeId)) conflict('商品绑定的计算节点不存在', 'nodeId');
  assertProductNodeBandwidth(db, update, row);
  assertProductResourceLimits(db, update, row);
  assertProductImages(db, update, row);
  if (update.kind !== row.kind && db.orders.some(order => order.productId === row.id)) conflict('已有订单，不能变更商品类型');
  assertProductStock(db, update, row.id);
  Object.assign(row, update, { revision: revision + 1 });
  log(db, c.user, `更新商品 #${row.id}`);
  return row;
}));
addRoute('DELETE', '/admin/products/:id', 'admin', '路径 id，?force=1 可强制删除已下架商品 → { id }', c => c.write(db => {
  const index = db.products.findIndex(row => row.id === c.params.id);
  const product = db.products[index];
  if (!product || product.catalogDeletedAt) notFound();
  const { id } = product;
  const force = c.url.searchParams.get('force') === '1';
  if (force && product.active) conflict('请先下架商品，再强制删除');
  const referencesProduct = row => Number(row.productId ?? row.product?.id) === id;
  const hasReferences = db.orders.some(referencesProduct) || db.instances.some(referencesProduct)
    || db.asyncJobs.some(job => job.type === VM_CREATE_JOB && Number(job.payload?.assignment?.productId) === id
      && (['pending', 'running'].includes(job.status) || job.status === 'failed' && job.submissionStarted));
  if (hasReferences) {
    if (!force) throw fail(409, 'PRODUCT_IN_USE', product.active
      ? '商品已有订单、实例或创建任务，请下架商品' : '商品仍有关联订单、实例或创建任务');
    // Keep the product configuration for existing services and outstanding orders.
    Object.assign(product, { catalogDeletedAt: now(), revision: (product.revision ?? 0) + 1 });
  } else {
    db.products.splice(index, 1);
  }
  log(db, c.user, force ? `强制删除商品 #${id}` : `删除商品 #${id}`);
  return { id };
}));
addRoute('POST', '/admin/products/import', 'admin', '{ products: ProductInput[], mode?: create|upsert } → { created, updated, count, products }', c => c.write(db => {
  const rawList = Array.isArray(c.body?.products) ? c.body.products : (Array.isArray(c.body) ? c.body : null);
  if (!rawList || !rawList.length || rawList.length > 200) throw fail(400, 'INVALID_PRODUCTS_IMPORT', '请提供 1–200 条商品配置数组');
  const mode = choose(c.body?.mode || 'create', 'mode', ['create', 'upsert']);
  let created = 0, updated = 0;
  const results = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw fail(400, 'INVALID_PRODUCT_ITEM', `第 ${i + 1} 项不是有效的商品对象`);
    const existing = mode === 'upsert'
      ? (item.id != null ? db.products.find(p => !p.catalogDeletedAt && p.id === Number(item.id)) : null)
        || (item.name ? db.products.find(p => !p.catalogDeletedAt && p.name === String(item.name).trim() && p.region === String(item.region || '').trim()) : null)
      : null;
    if (existing) {
      const patch = productInput(item, existing);
      if (patch.nodeId && !(db.computeNodes || []).some((node) => node.id === patch.nodeId)) conflict(`第 ${i + 1} 项：计算节点 ${patch.nodeId} 不存在`);
      assertProductNodeBandwidth(db, patch, existing);
      assertProductResourceLimits(db, patch, existing, i);
      assertProductImages(db, patch, existing);
      if (patch.kind !== existing.kind && db.orders.some(order => order.productId === existing.id)) conflict(`第 ${i + 1} 项：已有订单不能变更商品类型`);
      assertProductStock(db, patch, existing.id);
      Object.assign(existing, patch, { revision: (existing.revision ?? 0) + 1 });
      updated += 1;
      results.push(existing);
    } else {
      const { id: _dropId, createdAt: _dropCa, updatedAt: _dropUa, revision: _dropRev, ...cleanItem } = item;
      const input = productInput(cleanItem);
      if (input.nodeId && !(db.computeNodes || []).some((node) => node.id === input.nodeId)) conflict(`第 ${i + 1} 项：计算节点 ${input.nodeId} 不存在`);
      assertProductNodeBandwidth(db, input);
      assertProductResourceLimits(db, input, null, i);
      assertProductImages(db, input);
      const row = addRow(db, 'products', { ...input, revision: 0 });
      created += 1;
      results.push(row);
    }
  }
  log(db, c.user, `JSON 批量导入商品：新增 ${created} 条，更新 ${updated} 条`);
  return { created, updated, count: results.length, products: results };
}));
addRoute('GET', '/admin/orders', 'admin', '无 → Order[]（全平台）', c => {
  const activeOrders = new Set(c.db.asyncJobs.filter(job => isProvisionJob(job) && ['pending', 'running'].includes(job.status)).map(job => Number(job.targetId)));
  const pending = pendingRefundRequests(c.db);
  const checkoutOwners = new Set(c.db.users.filter(user => canManageUserVmOwner(c.user, user)).map(user => user.id));
  return c.db.orders.map(row => ({ ...orderWithRefundState(c.db, row, pending.get(row.id), true), provisionJobActive: activeOrders.has(row.id),
    canReconcileHardware: Boolean(row.hardwareVerification && checkoutOwners.has(row.userId)),
    canViewAdminCheckout: Boolean(row.createdByAdmin && checkoutOwners.has(row.userId)),
    canRefundProvision: row.type === '新订单' && !row.createdByAdmin && canReleasePaidOrder(c.db, row, activeOrders.has(row.id)),
    legacyDdosRefundRequired: hasLegacyDdosCharge(row),
    canRefundLegacyDdos: canRefundLegacyDdos(c.db, row, c.user, pending),
    legacyDdosRefundMax: legacyDdosRefundLimit(row),
    pveProvisionNeedsReview: Boolean(row.provisionResources?.some(provisionResourceNeedsReview)),
  }));
});
addRoute('GET', '/admin/orders/:id', 'admin', '路径 id → 管理员开通订单与交付进度', c => {
  const order = get(c.db, 'orders', c.params.id);
  if (!order.createdByAdmin) throw fail(404, 'ORDER_NOT_FOUND', '订单不存在');
  const owner = adminCheckoutOwner(c.db, c.user, order.userId, { existingOrder: true });
  const related = new Set((order.instanceIds || []).map(Number));
  const jobActive = activeProvisionJobs(c.db, order.id).length > 0;
  return {
    ...publicOrder(order, true, c.db), ownerName: owner.name,
    visibleInstanceIds: c.db.instances.filter(row => row.userId === owner.id && row.status !== 'deleted' && related.has(row.id)).map(row => row.id),
    canCancelProvision: canReleasePaidOrder(c.db, order, jobActive),
    canRetryProvision: assignableOwner(c.user, owner) && ['pending', 'provisioning'].includes(order.status) && !jobActive
      && order.provisionStatus !== 'reconciliation_required' && !order.provisionResources?.some(provisionResourceNeedsReview),
  };
});
addRoute('GET', '/admin/config-center', 'admin', '无 → ConfigCenter', async c => {
  if (!c.configCenter) throw fail(503, 'CONFIG_CENTER_NOT_CONFIGURED', '配置中心未启用');
  return c.configCenter.describe();
});
addRoute('GET', '/admin/config-center/env-export', 'admin', '无 → { env }（含敏感字段，导出后按需写入 .env）', async c => {
  if (!c.configCenter) throw fail(503, 'CONFIG_CENTER_NOT_CONFIGURED', '配置中心未启用');
  c.write(db => log(db, c.user, '导出配置中心环境变量模板'));
  return { env: await c.configCenter.exportEnvSnippet() };
});
addRoute('PUT', '/admin/config-center', 'admin', '{ values } → ConfigCenter', async c => {
  if (!c.configCenter) throw fail(503, 'CONFIG_CENTER_NOT_CONFIGURED', '配置中心未启用');
  const changed = await c.configCenter.save(c.body.values || {});
  await c.configCenter.applyToEnv();
  await c.reloadConfig?.();
  c.write(db => log(db, c.user, `更新配置中心：${changed.join(', ') || '无变更'}`));
  return c.configCenter.describe();
});
addRoute('GET', '/admin/lifecycle-logs', 'admin', '无 → LifecycleLog[]', c => c.db.logs.filter((row) => row.source === 'lifecycle').slice(0, 200));
function logCleanupFilter(db, { keepDays, nodeId, includeFailed }) {
  integer(keepDays, 'keepDays', 0, 3650);
  if (typeof nodeId !== 'string' || nodeId.length > 64) invalid('nodeId');
  if (nodeId && !db.computeNodes.some(node => node.id === nodeId)) notFound();
  choose(includeFailed, 'includeFailed', [true, false]);
  return { keepDays, nodeId, includeFailed };
}
addRoute('GET', '/admin/log-cleanup', 'admin', '?keepDays=&nodeId=&includeFailed= → LogCleanupPreview', c => {
  const query = c.url.searchParams;
  const retention = query.get('keepDays') ?? '30';
  if (!/^\d{1,4}$/.test(retention)) invalid('keepDays');
  const filter = logCleanupFilter(c.db, {
    keepDays: Number(retention),
    nodeId: query.get('nodeId') ?? '',
    includeFailed: choose(query.get('includeFailed') ?? 'false', 'includeFailed', ['true', 'false']) === 'true',
  });
  const before = Date.now() - filter.keepDays * LOG_RETENTION_DAY;
  const categories = Object.keys(LOG_CLEANUP_CATEGORIES).map(id => previewLogCleanup(c.db, { ...filter, before }, id));
  return { ...filter, before, categories, nodes: c.db.computeNodes.map(({ id, name }) => ({ id, name })) };
});
addRoute('POST', '/admin/log-cleanup', 'admin', '{ category, keepDays, nodeId, includeFailed, before, revision, confirm: true } → { deleted }', c => {
  const category = choose(c.body.category, 'category', Object.keys(LOG_CLEANUP_CATEGORIES));
  if (c.body.confirm !== true) invalid('confirm');
  if (typeof c.body.revision !== 'string' || !/^[a-f0-9]{64}$/.test(c.body.revision)) invalid('revision');
  return c.write(db => {
    const filter = logCleanupFilter(db, c.body);
    if (filter.nodeId && !LOG_CLEANUP_CATEGORIES[category].nodeScoped) invalid('nodeId');
    const latestCutoff = Date.now() - filter.keepDays * LOG_RETENTION_DAY;
    const before = integer(c.body.before, 'before', 1, latestCutoff);
    if (before < latestCutoff - 30 * 60000) throw fail(409, 'LOG_CLEANUP_PREVIEW_EXPIRED', '预览已过期，请刷新预览后重试');
    const deleted = clearLogHistory(db, c.user, category, { ...filter, before }, c.body.revision);
    return { deleted };
  });
});
// Retained for old clients; new cleanup controls live only in the log cleanup center.
addRoute('DELETE', '/admin/compute-nodes/:id/jobs', 'admin', '无 → { deleted }', c => c.write(db => {
  const nodeId = String(c.params.id);
  if (!db.computeNodes.some(node => node.id === nodeId)) notFound();
  const before = Date.now();
  const filter = { keepDays: 0, nodeId, includeFailed: true, before };
  const { revision } = previewLogCleanup(db, filter, 'node-downloads');
  return { deleted: clearLogHistory(db, c.user, 'node-downloads', filter, revision) };
}));
addRoute('GET', '/admin/jobs', 'admin', '无 → AsyncJob[]', c => {
  const byId = new Map(c.db.asyncJobs.map(job => [job.id, job]));
  const jobs = c.db.asyncJobs.slice().sort((a, b) => b.id - a.id).slice(0, 200).map(row => {
    if (row.type === INSTANCE_TRANSFER_JOB) {
      const transfer = c.db.transfers.find(item => item.id === row.payload?.transferId);
      return { ...row, transfer: transfer && { phase: transfer.phase, status: transfer.status,
        canConfirm: canConfirmTransfer(transfer),
        reviewAction: transfer.work?.destroySubmitted ? 'check_destroy'
          : transfer.work?.cleanupStarted ? 'resume_cleanup' : 'check_clone',
        oldVmid: transfer.source?.vmid, newVmid: transfer.work?.newVmid || transfer.result?.newVmid,
        nodeId: transfer.nodeId } };
    }
    if (row.type !== VM_CREATE_JOB) return row;
    const job = publicAdminVmJob(row);
    if (job.submissionStarted || !['pending', 'running'].includes(job.status)) return job;
    const dependency = byId.get(job.payload?.templateJobId);
    if (dependency?.type !== 'node_template_import' || !['pending', 'running'].includes(dependency.status)) return job;
    return { ...job, templatePreparation: {
      status: dependency.status, progress: dependency.progress, cancelRequested: dependency.cancelRequested,
      payload: { archiveKind: dependency.payload.archiveKind, sizeBytes: dependency.payload.sizeBytes },
    } };
  });
  return { jobs };
});
addRoute('POST', '/admin/jobs', 'admin', '{ type: lifecycle_tick|traffic_collect|epay_reconcile } → AsyncJob', c => {
  const type = choose(c.body.type, 'type', ['lifecycle_tick', 'traffic_collect', 'epay_reconcile']);
  return enqueueJob(c.store, { type });
});
addRoute('POST', '/admin/jobs/:id/retry', 'admin', '{} → AsyncJob', async c => {
  const job = c.write(db => {
    const row = db.asyncJobs.find(item => item.id === c.params.id);
    if (!row) notFound();
    if (row.type === 'provision_upstream_order') conflict('历史上游任务已停用');
    if (row.type === INSTANCE_TRANSFER_JOB) {
      const transfer = db.transfers.find(item => item.id === row.payload?.transferId && item.jobId === row.id);
      if (row.status !== 'failed' || !canConfirmTransfer(transfer)) conflict('转移任务不能从任务列表重试');
      const instance = get(db, 'instances', transfer.instanceId);
      assertUserVmRole(c.user, get(db, 'users', instance.userId));
      assertUserVmRole(c.user, get(db, 'users', transfer.recipientId));
      Object.assign(transfer, { status: 'processing', recheckRequested: true, error: '', updatedAt: now() });
      Object.assign(row, { status: 'pending', attempts: 0, nextRunAt: now(), error: '', lockedBy: '', lockedAt: '', updatedAt: now() });
      return row;
    }
    if (row.type === VM_CREATE_JOB && row.submissionStarted && !row.remoteUpid) {
      conflict('创建结果待核对，请在 PVE 检查该 VMID');
    }
    if (row.status !== 'failed' && !(row.status === 'cancelled' && row.payload?.archiveKind === 'multipart')) conflict('仅失败或已取消的分卷任务可以重试');
    if (row.type === 'node_gateway_upgrade') {
      if (db.asyncJobs.some(other => other.id !== row.id && other.targetId === row.targetId
          && other.payload?.componentId?.startsWith(gatewayComponent.id) && ['pending', 'running'].includes(other.status))) {
        conflict('请等待网关任务结束后再升级');
      }
      return addPendingJob(db, { type: row.type, targetType: row.targetType, targetId: row.targetId, payload: { ...row.payload } });
    }
    if (row.type === 'node_component_install' && row.payload?.componentId === gatewayComponent.id) {
      const node = db.computeNodes.find(item => item.id === row.targetId);
      if (!node || templateNodeScope(node) !== row.payload.nodeScope || row.payload.gatewayMode !== 'public') {
        conflict('网关部署节点或网络配置已变化，请重新提交部署任务');
      }
      if (db.asyncJobs.some(other => other.id !== row.id && other.targetId === row.targetId
          && other.payload?.componentId === gatewayComponent.id && ['pending', 'running'].includes(other.status))) {
        conflict('该节点已有网关部署任务正在执行');
      }
    }
    if (row.payload?.archiveKind === 'multipart') {
      if (db.asyncJobs.some(other => other.id !== row.id && other.payload?.cacheKey === row.payload.cacheKey && ['pending','running'].includes(other.status))) conflict('相同版本已有导入任务');
      if (row.status === 'cancelled') {
        if (!row.payload.manual && !templateJobInUse(db, row.id)) conflict('按需模板请从订单页重新开通');
        const retry = addPendingJob(db, { type: row.type, targetType: row.targetType, targetId: row.targetId, payload: { ...row.payload } });
        for (const other of db.asyncJobs) if (other.payload?.templateJobId === row.id && ['pending', 'running'].includes(other.status)) other.payload.templateJobId = retry.id;
        return retry;
      }
    }
    if (isProvisionJob(row)) {
      const order = get(db, 'orders', Number(row.targetId));
      if (order.createdByAdmin) adminCheckoutOwner(db, c.user, order.userId);
      if (!['pending', 'provisioning'].includes(order.status)) conflict('订单当前状态不可开通');
      const addonError = legacyDdosRefundError(order);
      if (addonError) throw addonError;
      if (isLegacyUpstreamOrder(db, order)) conflict('历史上游订单已停止在线开通');
      if (activeProvisionJobs(db, order.id).some(other => other.type !== 'provision_instance' || row.type !== 'provision_instance'
        || Number(other.payload?.index) === Number(row.payload?.index))) conflict('此订单已有对应的开通任务');
      if (row.type === 'provision_instance' && order.instanceIds?.[Number(row.payload?.index)]) conflict('该虚拟机已交付');
      if (row.type === 'provision_instance' && provisionResourceNeedsReview(order.provisionResources?.[Number(row.payload?.index)])) throw pveProvisionNeedsReview();
      if (row.type === 'provision_instance' && order.provisionNodeId && order.provisionNodeId !== (row.payload?.nodeId || 'direct')) conflict('订单的开通节点已变化，请从订单交付页重新排队');
      delete row.payload?.templateJobId;
      Object.assign(order, { status: 'provisioning', provisionStatus: 'queued', provisionError: '', provisionErrorCode: '' });
    }
    if (row.type === 'node_template_import' && row.payload?.cacheKey && !row.payload?.manual && !templateJobInUse(db, row.id)) {
      conflict('按需模板请从订单页重新开通，避免无订单时下载');
    }
    delete row.templateFilesCleanedAt;
    delete row.cancelRequested;
    if (row.type === VM_CREATE_JOB && !row.submissionStarted) {
      delete row.payload.templateJobId;
      delete row.result;
    }
    if (row.payload?.archiveKind === 'multipart') delete row.progress;
    Object.assign(row, { status: 'pending', attempts: 0, nextRunAt: now(), error: '', lockedBy: '', lockedAt: '', updatedAt: now() });
    return row;
  });
  await c.store.persist?.();
  wakeJobWorkers(c.store);
  return job.type === VM_CREATE_JOB ? publicAdminVmJob(job) : job;
});
addRoute('POST', '/admin/jobs/enqueue-lifecycle', 'admin', '{} → AsyncJob', c => enqueueJob(c.store || store, { type: 'lifecycle_tick' }));
addRoute('POST', '/admin/jobs/enqueue-traffic', 'admin', '{} → AsyncJob', c => enqueueJob(c.store || store, { type: 'traffic_collect' }));
addRoute('POST', '/admin/jobs/enqueue-epay', 'admin', '{} → AsyncJob', c => enqueueJob(c.store || store, { type: 'epay_reconcile' }));
addRoute('GET', '/admin/system-status', 'admin', '无 → SystemStatus', c => ({
  database: c.store.driver,
  vault: Boolean(c.vault),
  nodes: (c.db.computeNodes || []).length,
  enabledNodes: (c.db.computeNodes || []).filter((row) => row.enabled).length,
  ipAddresses: (c.db.ipAddresses || []).length,
  availableIps: (c.db.ipAddresses || []).filter((row) => row.status === 'available' && isAddressAvailable(row)).length,
  natRules: (c.db.natRules || []).length,
  coupons: (c.db.coupons || []).length,
  asyncJobs: (c.db.asyncJobs || []).length,
  instances: (c.db.instances || []).filter((row) => row.status !== 'deleted').length,
  expiredInstances: (c.db.instances || []).filter((row) => row.status === 'expired').length
}));
addRoute('POST', '/admin/backup', 'admin', '{} → { file }', async c => {
  if (!c.store.backupTo) throw fail(503, 'BACKUP_UNAVAILABLE', '当前存储不支持在线备份');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = `runtime/backups/idc-${stamp}.sqlite`;
  try { await c.store.backupTo(file); } catch (error) { throw fail(503, 'BACKUP_FAILED', error.message); }
  c.write(db => log(db, c.user, `创建数据库备份 ${file}`));
  return { file };
});
addRoute('GET', '/admin/coupons', 'admin', '无 → Coupon[]', c => ({ coupons: c.db.coupons || [] }));
addRoute('POST', '/admin/coupons', 'admin', 'CouponInput → Coupon', c => c.write(db => {
  const coupon = normalizeCoupon(c.body);
  if (db.coupons.some((row) => row.code === coupon.code)) conflict('优惠码已存在');
  db.coupons.push(coupon);
  log(db, c.user, `创建优惠码 ${coupon.code}`);
  return coupon;
}));
addRoute('PATCH', '/admin/coupons/:id', 'admin', 'Partial<CouponInput> → Coupon', c => c.write(db => {
  const index = db.coupons.findIndex((row) => row.id === c.params.id);
  if (index < 0) notFound();
  const coupon = normalizeCoupon({ ...db.coupons[index], ...c.body }, db.coupons[index]);
  if (db.coupons.some((row) => row.id !== coupon.id && row.code === coupon.code)) conflict('优惠码已存在');
  db.coupons[index] = coupon;
  log(db, c.user, `更新优惠码 ${coupon.code}`);
  return coupon;
}));
addRoute('DELETE', '/admin/coupons/:id', 'admin', '路径 id → { id }', c => c.write(db => {
  const index = db.coupons.findIndex((row) => row.id === c.params.id);
  if (index < 0) notFound();
  if (db.coupons[index].usedCount > 0) conflict('优惠码已有使用记录，不能删除');
  const [coupon] = db.coupons.splice(index, 1);
  log(db, c.user, `删除优惠码 ${coupon.code}`);
  return { id: coupon.id };
}));
addRoute('GET', '/admin/ip-addresses', 'admin', '?pool=public|nat&node= → IpAddress[]', c => {
  const pool = c.url.searchParams.get('pool');
  if (pool && !['public', 'nat', 'ipv6'].includes(pool)) invalid('pool');
  const node = c.url.searchParams.get('node');
  const gatewayOwner = vm => ({ id: vm.id, name: vm.name, vmid: vm.vmid });
  const gatewayById = new Map((c.db.infraVms || [])
    .filter(vm => vm.id != null)
    .map(vm => [String(vm.id), gatewayOwner(vm)]));
  const gatewayByAddress = new Map((c.db.infraVms || [])
    .filter(vm => vm.gatewayNetwork?.addressId)
    .map(vm => [String(vm.gatewayNetwork.addressId), gatewayOwner(vm)]));
  const gatewayJobByAddress = new Map((c.db.asyncJobs || [])
    .filter(job => job.payload?.componentId === gatewayComponent.id && job.payload?.network?.addressId)
    .map(job => [String(job.payload.network.addressId), job]));
  const decorateGatewayOwner = row => {
    const gateway = gatewayByAddress.get(String(row.id)) || gatewayById.get(String(row.websiteGatewayId));
    if (gateway) return { ...row, gatewayOwner: gateway };
    const job = gatewayJobByAddress.get(String(row.id));
    if (job && String(row.gatewayReservation) === String(job.id)) {
      return { ...row, gatewayOwner: { vmid: job.payload.vmid, pending: true } };
    }
    return row;
  };
  return {
    addresses: (c.db.ipAddresses || []).filter((row) => (!pool || row.poolType === pool) && (!node || row.nodeId === node))
      .map(row => {
        if (row.gatewayReservation) {
          const { gatewayTarget, ...address } = row;
          return decorateGatewayOwner({ ...address, status: 'reserved', canReleaseGateway: Boolean(gatewayReleaseTarget(c.db, row)) });
        }
        return decorateGatewayOwner(row.websiteGatewayId && !row.instanceId ? { ...row, status: 'gateway' } : row);
      }),
    nodes: (c.db.computeNodes || []).map((row) => ({ id: row.id, name: row.name }))
  };
});
addRoute('POST', '/admin/ip-addresses', 'admin', '{ nodeId, poolType, addresses, gateway?, prefix?, bridgeOverride? } → IpAddress[]', c => c.write(db => {
  const nodeId = text(c.body.nodeId, 'nodeId');
  if (!db.computeNodes.some((row) => row.id === nodeId)) conflict('节点不存在');
  const addresses = Array.isArray(c.body.addresses) ? c.body.addresses : parseIpRanges(c.body.addresses);
  const created = [];
  for (const ip of addresses) {
    const exists = db.ipAddresses.some(row => row.nodeId === nodeId && row.ip === String(ip).trim()
      && (row.poolType === (c.body.poolType || 'nat') || row.gatewayReservation));
    if (exists) continue;
    const entry = normalizeIpEntry({ nodeId, poolType: c.body.poolType || 'nat', ip, gateway: c.body.gateway, prefix: c.body.prefix, bridgeOverride: c.body.bridgeOverride });
    db.ipAddresses.push(entry);
    created.push(entry);
  }
  log(db, c.user, `导入 IP 地址 ${created.length} 个`);
  return created;
}));
addRoute('POST', '/admin/ip-addresses/:id/recover-gateway', 'admin', '{ reservation } → { id, vmid }', async c => {
  const address = c.db.ipAddresses.find(row => row.id === c.params.id);
  const target = gatewayReleaseTarget(c.db, address);
  if (!target || address.gatewayReservation !== c.body.reservation) conflict('网站网关正在使用该地址');
  return withRawVmLock(c.store, address.nodeId, target.vmid, () => recoverGateway({
    store: c.store, addressId: address.id, reservation: address.gatewayReservation, actor: c.user,
    verify: async (node, gateway) => websiteAgent(node, gateway, c.vault).status({ recover: true }),
  }));
});
addRoute('POST', '/admin/ip-addresses/:id/release-gateway', 'admin', '{ reservation } → IpAddress', async c => {
  const address = c.db.ipAddresses.find(row => row.id === c.params.id);
  const target = gatewayReleaseTarget(c.db, address);
  if (!target || address.gatewayReservation !== c.body.reservation) conflict('网站网关正在使用该地址');
  return withRawVmLock(c.store, address.nodeId, target.vmid, async () => {
    if (!await confirmGatewayAbsent(target, c.vault).catch(() => false)) conflict('无法确认网关虚拟机已移除，地址仍保留');
    return c.write(db => {
      const entry = db.ipAddresses.find(row => row.id === c.params.id);
      const latest = gatewayReleaseTarget(db, entry);
      if (latest?.identity !== target.identity || latest.scope !== target.scope || latest.vmid !== target.vmid
          || entry.gatewayReservation !== c.body.reservation) conflict('网站网关正在使用该地址');
      releaseGatewayAddress(db, entry);
      log(db, c.user, `核对网关 ${entry.nodeId}/${target.vmid} 后释放预留地址 ${entry.ip}`);
      return entry;
    });
  });
});
addRoute('PATCH', '/admin/ip-addresses/:id', 'admin', 'Partial<IpAddressInput> → IpAddress', c => c.write(db => {
  const index = db.ipAddresses.findIndex((row) => row.id === c.params.id);
  if (index < 0) notFound();
  if (isAdminVmAddressReserved(db, c.params.id)) conflict('地址已被虚拟机创建任务预留');
  if (db.ipAddresses[index].gatewayReservation) conflict('网站网关正在使用该地址');
  if (db.ipAddresses[index].websiteGatewayId) conflict('请先停用网站并等待网关清理完成');
  const entry = normalizeIpEntry({ ...db.ipAddresses[index], ...c.body }, db.ipAddresses[index]);
  if (db.ipAddresses.some(row => row.nodeId === entry.nodeId && row.ip === entry.ip && row.gatewayReservation)) conflict('网站网关正在使用该地址');
  db.ipAddresses[index] = entry;
  log(db, c.user, `更新 IP 地址 ${entry.ip}`);
  return entry;
}));
// 批量删除 IP 地址：只删除可用的地址，已分配或预留的地址跳过并返回数量。全部地址在同一次写入里处理。
addRoute('POST', '/admin/ip-addresses/batch-delete', 'admin', '{ ids: string[] } → { deleted, deletedIds, skipped, count }', c => c.write(db => {
  const ids = Array.isArray(c.body?.ids) ? [...new Set(c.body.ids.map(String))] : [];
  if (!ids.length) throw fail(400, 'IP_IDS_REQUIRED', '请先选择要删除的 IP 地址');
  if (ids.length > 1000) throw fail(400, 'IP_IDS_TOO_MANY', '一次最多删除 1000 个 IP 地址');
  const deletedIps = [];
  const deletedIds = [];
  for (const id of ids) {
    const index = db.ipAddresses.findIndex(row => row.id === id);
    const entry = db.ipAddresses[index];
    // 与列表一致：只有「可用」的地址可以删除，其余状态（已预留、已分配、冷却中、已停用）跳过。
    if (!entry || entry.status !== 'available' || entry.websiteGatewayId || entry.gatewayReservation) continue;
    db.ipAddresses.splice(index, 1);
    deletedIps.push(entry.ip);
    deletedIds.push(entry.id);
  }
  const deleted = deletedIds.length;
  if (deleted) log(db, c.user, `批量删除 ${deleted} 个 IP 地址：${deletedIps.slice(0, 20).join('、')}${deleted > 20 ? ' 等' : ''}`);
  return { deleted, deletedIds, skipped: ids.length - deleted, count: deleted };
}));
addRoute('DELETE', '/admin/ip-addresses/:id', 'admin', '路径 id → { id }', c => c.write(db => {
  const index = db.ipAddresses.findIndex((row) => row.id === c.params.id);
  if (index < 0) notFound();
  if (db.ipAddresses[index].gatewayReservation) conflict('网站网关正在使用该地址');
  if (db.ipAddresses[index].websiteGatewayId) conflict('请先停用网站并等待网关清理完成');
  if (['reserved', 'allocated'].includes(db.ipAddresses[index].status)) conflict('地址已分配，不能删除');
  const [entry] = db.ipAddresses.splice(index, 1);
  log(db, c.user, `删除 IP 地址 ${entry.ip}`);
  return { id: entry.id };
}));
const pendingNatSubmissions = new Set();
addRoute('GET', '/admin/nat-rules', 'admin', '无 → NatRule[]', c => ({ rules: c.db.natRules || [] }));
addRoute('POST', '/admin/nat-rules', 'admin', 'NatRuleInput → NatRule', async c => {
  let rule;
  try { rule = normalizeNatRule({ ...c.body, ikuaiRuleId: null, userId: null, automaticSsh: false, status: 'pending' }); }
  catch (error) { throw fail(400, 'NAT_RULE_INVALID', error.message); }
  const node = c.db.computeNodes.find(row => row.id === rule.nodeId);
  if (!node) conflict('节点不存在');
  const routerFor = target => createIkuaiClient(target, c.vault);
  if (rule.instanceId != null) {
    const instanceId = integer(Number(rule.instanceId), 'instanceId', 1, Number.MAX_SAFE_INTEGER);
    return withInstanceLock(c.store, instanceId, async () => {
      c.db = c.store.read();
      const instance = requireLiveInstance(instanceForActor(c.db, instanceId, c.user));
      if (instance.pendingNetworkChange || instanceNodeFor(c.db, instance)?.id !== node.id) conflict('实例节点或网络状态与映射不匹配');
      const driver = instanceDriverFor(c, instance);
      if (!driver || !instance.pve?.vmid) conflict('实例没有可用的节点虚拟机');
      await verifyVmBinding(c.db, instance, driver);
      return createNatMapping(c.store, routerFor, node, instance, rule);
    });
  }
  rule.routerComment = 'NATP-' + rule.id.slice(0, 8);
  c.write(db => {
    const routerNodes = new Set(db.computeNodes.filter(target => sameNatRouter(node, target)).map(target => target.id));
    if (db.natRules.some(row => routerNodes.has(row.nodeId) && row.wanInterface === rule.wanInterface
      && natPortInUse(row, rule.publicPort, rule.protocol))) conflict('该节点公网端口已存在');
    db.natRules.push(rule);
  });
  pendingNatSubmissions.add(rule.id);
  try {
    await c.store.persist?.();
    const created = await routerFor(node).addDnat({
      interfaceName: rule.wanInterface, srcAddr: node.ikuai?.srcAddr || '', lanAddr: rule.privateIp,
      lanPort: rule.privatePort, wanPort: rule.publicPort, protocol: rule.protocol, comment: rule.routerComment,
    });
    return c.write(db => {
      const current = db.natRules.find(row => row.id === rule.id);
      Object.assign(current, { ikuaiRuleId: created.id, status: 'active', updatedAt: now() });
      log(db, c.user, '创建 NAT 规则 ' + rule.publicIp + ':' + rule.publicPort);
      return current;
    });
  } catch (error) {
    c.write(db => {
      const current = db.natRules.find(row => row.id === rule.id);
      if (current) Object.assign(current, { status: 'failed', error: error.message, updatedAt: now() });
    });
    await c.store.persist?.();
    throw fail(502, 'IKUAI_CREATE_FAILED', '节点未确认映射创建结果，已保留规则记录供核对');
  } finally {
    pendingNatSubmissions.delete(rule.id);
  }
});
addRoute('DELETE', '/admin/nat-rules/:id', 'admin', '路径 id → { id }', async c => {
  const rule = c.db.natRules.find(row => row.id === c.params.id);
  if (!rule) notFound();
  const remove = async () => {
    const current = c.store.read().natRules.find(row => row.id === rule.id);
    if (!current) return { id: rule.id };
    if (pendingNatSubmissions.has(current.id)) conflict('规则正在下发，请稍后重试');
    const result = await removeNatMapping(c.store, node => createIkuaiClient(node, c.vault), current);
    c.write(db => log(db, c.user, '删除 NAT 规则 ' + rule.publicIp + ':' + rule.publicPort));
    return result;
  };
  return rule.instanceId ? withInstanceLock(c.store, rule.instanceId, remove) : remove();
});
addRoute('GET', '/admin/network-bindings', 'admin', '无 → { bindings, nodes }', c => ({
  bindings: c.db.nodeNetworkBindings || [],
  nodes: (c.db.computeNodes || []).map((row) => ({ id: row.id, name: row.name }))
}));
addRoute('PUT', '/admin/network-bindings', 'admin', 'NetworkBindingInput → NetworkBinding', c => c.write(db => {
  const binding = normalizeNetworkBinding(c.body, db.nodeNetworkBindings.find((row) => row.nodeId === c.body.nodeId));
  if (!db.computeNodes.some((row) => row.id === binding.nodeId)) conflict('节点不存在');
  const index = db.nodeNetworkBindings.findIndex((row) => row.nodeId === binding.nodeId);
  if (index >= 0) db.nodeNetworkBindings[index] = binding; else db.nodeNetworkBindings.push(binding);
  log(db, c.user, `更新节点 ${binding.nodeId} 网卡绑定`);
  return binding;
}));
addRoute('DELETE', '/admin/network-bindings/:nodeId', 'admin', '路径 nodeId → { nodeId }', c => c.write(db => {
  const index = db.nodeNetworkBindings.findIndex((row) => row.nodeId === c.params.nodeId);
  if (index < 0) notFound();
  db.nodeNetworkBindings.splice(index, 1);
  log(db, c.user, `删除节点 ${c.params.nodeId} 网卡绑定`);
  return { nodeId: c.params.nodeId };
}));
addRoute('GET', '/admin/capacity', 'admin', '无 → NodeCapacity[]', c => (c.db.computeNodes || []).map((node) => nodeCapacity(c.db, node.id)).filter(Boolean));
const nodeMetricsIdentity = node => JSON.stringify([
  nodeNetworkIdentity(node), node.pve?.username, node.pve?.timeoutMs, node.pve?.tlsVerify, node.pve?.proxyViaSsh, node.pveAuthEnc,
]);
const nodeMetricsInfo = (node, identity = nodeMetricsIdentity(node)) => ({
  enabled: node.enabled,
  metricsSupported: node.driverType === 'pve' || node.driverType === 'mock',
  configVersion: createHash('sha256')
    .update(JSON.stringify([identity, node.name, node.enabled, node.updatedAt]))
    .digest('base64url'),
});
const readNodeMetricsNetwork = async (node, vault, { summary = false } = {}) => {
  const raw = await readNodeNetwork(node, vault);
  return summary ? nodeBandwidthSummary(raw, node.bandwidth) : raw;
};
addRoute('GET', '/admin/compute-nodes', 'admin', '?view=metrics 可选 → { nodes, bindings?, vmPreferencePreset? }', c => {
  const nodes = c.db.computeNodes || [];
  if (c.url.searchParams.get('view') === 'metrics') {
    return { nodes: nodes.map(node => ({
      id: node.id, name: node.name, driverType: node.driverType, ...nodeMetricsInfo(node),
    })) };
  }
  return {
    nodes: nodes.map(node => publicComputeNode(node, c.vault)),
    bindings: c.db.nodeNetworkBindings || [],
    vmPreferencePreset: MODERN_VM_PREFERENCES,
  };
});
addRoute('POST', '/admin/compute-nodes', 'admin', 'ComputeNodeInput → ComputeNode', c => c.write(db => {
  const node = normalizeComputeNode(c.body, null, { vault: c.vault });
  if (db.computeNodes.some((row) => row.id === node.id)) conflict('节点编号已存在');
  db.computeNodes.push(node);
  log(db, c.user, `创建计算节点 ${node.id}`);
  return publicComputeNode(node, c.vault);
}));
addRoute('PATCH', '/admin/compute-nodes/:id', 'admin', 'Partial<ComputeNodeInput> → ComputeNode', c => c.write(db => {
  if (transferBlocksNode(db, c.params.id)) conflict('节点有实例转移正在处理或待核对');
  const index = db.computeNodes.findIndex((row) => row.id === c.params.id);
  if (index < 0) notFound();
  const node = normalizeComputeNode(c.body, db.computeNodes[index], { vault: c.vault });
  db.computeNodes[index] = node;
  log(db, c.user, `更新计算节点 ${node.id}`);
  return publicComputeNode(node, c.vault);
}));
addRoute('DELETE', '/admin/compute-nodes/:id', 'admin', '路径 id → { id }', c => c.write(db => {
  if (transferBlocksNode(db, c.params.id)) conflict('节点有实例转移正在处理或待核对');
  const index = db.computeNodes.findIndex((row) => row.id === c.params.id);
  if (index < 0) notFound();
  if (db.instances.some((row) => (row.node === c.params.id || row.pve?.nodeId === c.params.id) && row.status !== 'deleted'
    && (row.status !== 'unclaimed' || row.pve?.vmid))) conflict('节点仍有关联实例，不能删除');
  const id = c.params.id;
  const hasRefs = (rows, predicate) => (rows || []).some(predicate);
  if (hasRefs(db.products, row => row.nodeId === id)
      || hasRefs(db.orders, row => ['unpaid', 'pending', 'provisioning'].includes(row.status) &&
        (row.nodeId === id || row.provisionNodeId === id || row.product?.nodeId === id || row.provisionResources?.some(item => item?.nodeId === id)))
      || hasRefs(db.asyncJobs, row => ['pending', 'running'].includes(row.status) && (row.payload?.nodeId === id || row.targetId === id))
      || [db.ipAddresses, db.natRules, db.infraVms].some(rows => hasRefs(rows, row => row.nodeId === id))
      || hasRefs(db.instanceBackups, row => row.nodeId === id && row.status !== 'deleted')) {
    conflict('节点仍有关联商品、未完成任务、网络资源、基础设施或保留备份，不能删除');
  }
  const [node] = db.computeNodes.splice(index, 1);
  for (const [key, entry] of Object.entries(db.nodeTemplateCache || {})) {
    if (entry.nodeId === node.id) delete db.nodeTemplateCache[key];
  }
  db.nodeNetworkBindings = (db.nodeNetworkBindings || []).filter((row) => row.nodeId !== node.id);
  log(db, c.user, `删除计算节点 ${node.id}`);
  return { id: node.id };
}));
addRoute('POST', '/admin/compute-nodes/discover', 'admin', 'ComputeNodeProbeInput → NodeDiscovery', async c => {
  const existing = c.body.nodeId ? (c.db.computeNodes || []).find(row => row.id === c.body.nodeId) : null;
  if (c.body.nodeId && !existing) notFound();
  const probe = normalizeComputeNode({
    id: existing?.id || text(c.body.id || 'probe-preview', 'id', 1, 64).toLowerCase().replace(/[^a-z0-9-]/g, '-') || 'probe-preview',
    name: c.body.name || 'probe-preview',
    driverType: c.body.driverType || existing?.driverType || 'pve',
    pve: c.body.pve || {},
    pveAuthMethod: c.body.pveAuthMethod,
    pveToken: c.body.pveToken,
    pvePassword: c.body.pvePassword,
    ssh: c.body.ssh,
    sshPassword: c.body.sshPassword,
    sshPrivateKey: c.body.sshPrivateKey,
    sshPassphrase: c.body.sshPassphrase,
  }, existing && { createdAt: existing.createdAt, pve: existing.pve, pveAuthEnc: existing.pveAuthEnc, ssh: existing.ssh, sshAuthEnc: existing.sshAuthEnc },
  { vault: c.vault, preview: true });
  const driver = createNodeDriver(probe, c.vault);
  if (typeof driver.discover !== 'function') throw fail(409, 'NODE_DISCOVERY_UNSUPPORTED', '当前节点驱动不支持探测');
  return driver.discover();
});
addRoute('POST', '/admin/compute-nodes/:id/discover', 'admin', '{} → NodeDiscovery', async c => {
  const node = (c.db.computeNodes || []).find((row) => row.id === c.params.id);
  if (!node) notFound();
  const driver = createNodeDriver(node, c.vault);
  if (typeof driver.discover !== 'function') throw fail(409, 'NODE_DISCOVERY_UNSUPPORTED', '当前节点驱动不支持探测');
  const discovery = await driver.discover();
  if (c.body.applyCapacity === true) {
    const storage = (discovery.storage || []).find((row) => row.storage === node.pve.storage) || (discovery.storage || [])[0];
    const capacity = {
      ...node.capacity,
      cpuBase: Number(discovery.status?.cpuinfo?.cpus || node.capacity?.cpuBase || 0),
      memMbBase: Math.floor(Number(discovery.status?.memory?.total || 0) / 1024 ** 2),
      diskGbBase: Math.floor(Number(storage?.total || 0) / 1024 ** 3),
    };
    c.write(db => {
      const row = db.computeNodes.find((item) => item.id === node.id);
      if (!row) return;
      row.capacity = capacity;
      row.updatedAt = now();
      log(db, c.user, `同步计算节点 ${node.id} 容量`);
    });
    return { ...discovery, appliedCapacity: capacity };
  }
  return discovery;
});
addRoute('POST', '/admin/compute-nodes/:id/test', 'admin', '{} → NodeTestResult', async c => {
  const node = (c.db.computeNodes || []).find((row) => row.id === c.params.id);
  if (!node) notFound();
  try {
    const driver = createNodeDriver(node, c.vault);
    const status = await driver.testConnection();
    return { ...driver.safeInfo(), ...status };
  } catch (error) {
    return { ok: false, message: error.message };
  }
});
const nodeJobs = (db, id, includeMaintenance = false) => (db.asyncJobs || [])
  .filter(job => job.targetId === id && (NODE_DOWNLOAD_TYPES.has(job.type) || ['node_component_install', 'node_component_delete', 'node_gateway_upgrade'].includes(job.type) || (includeMaintenance && job.type === 'node_maintenance')))
  .sort((a, b) => Number(['pending', 'running'].includes(b.status)) - Number(['pending', 'running'].includes(a.status)) || b.id - a.id)
  .slice(0, 20);
addRoute('GET', '/admin/compute-nodes/:id/images', 'admin', '无 → { images, storages, sshEnabled, warnings }', c => {
  const node = (c.db.computeNodes || []).find(row => row.id === c.params.id);
  if (!node) notFound();
  return listNodeImages({ node, vault: c.vault, db: c.db });
});
addRoute('POST', '/admin/compute-nodes/:id/images', 'admin', '{ url, filename?, storage? } → { job }', async c => {
  const node = (c.db.computeNodes || []).find(row => row.id === c.params.id);
  if (!node) notFound();
  const target = parseNodeImageDownload({ url: text(c.body.url, 'url', 8, 4096),
    filename: text(c.body.filename ?? '', 'filename', 0, 200), storage: text(c.body.storage ?? '', 'storage', 0, 64) });
  await requireNodeImageTarget(node, c.vault, target);
  const existing = (c.store.read().asyncJobs || []).find(job => job.type === 'node_image_download' && job.targetId === node.id
    && isActiveNodeDownload(job) && job.payload?.filename === target.filename && job.payload?.storage === target.storage);
  if (existing) {
    if (existing.payload.url === target.url) return { job: existing };
    throw fail(409, 'IMAGE_JOB_ACTIVE', '已有同名镜像正在下载');
  }
  const job = enqueueJob(c.store, { type: 'node_image_download', targetType: 'node', targetId: node.id,
    payload: { ...target, actorId: c.user.id } });
  c.write(db => log(db, c.user, '节点 ' + node.id + ' 提交镜像下载任务 #' + job.id + ' (' + target.filename + ')'));
  return { job };
});
addRoute('DELETE', '/admin/compute-nodes/:id/images', 'admin', '?group=&filename=&storage= → { deleted, filename }', async c => {
  const node = (c.db.computeNodes || []).find(row => row.id === c.params.id);
  if (!node) notFound();
  const group = choose(c.url.searchParams.get('group'), 'group', ['iso', 'library', 'legacy-iso', 'legacy-dump']);
  const filename = text(c.url.searchParams.get('filename'), 'filename', 1, 200);
  const storage = text(c.url.searchParams.get('storage') ?? '', 'storage', 0, 64);
  const result = await deleteNodeImage({ store: c.store, node, vault: c.vault, group, filename, storage });
  c.write(db => log(db, c.user, '节点 ' + node.id + ' 删除镜像 ' + (storage ? storage + '/' : '') + filename));
  return result;
});
addRoute('GET', '/admin/compute-nodes/:id/components', 'admin', '无 → NodeComponentsStatus', async c => {
  const node = (c.db.computeNodes || []).find((row) => row.id === c.params.id);
  if (!node) notFound();
  const status = await inspectNodeComponents(node, c.vault);
  const db = c.store.read();
  const current = get(db, 'computeNodes', node.id);
  const jobs = nodeJobs(db, node.id);
  if (status.gateway) {
    const wanName = current.ikuai?.wanInterface || 'wan1';
    const wan = current.ikuai && typeof createIkuaiClient(current, c.vault).getWanInterfaces === 'function'
      ? await createIkuaiClient(current, c.vault).getWanInterfaces().catch(() => [])
      : [];
    status.gateway.publicIngress = wan.find(row => row.name === wanName && row.enabled)?.publicAddress
      || current.ikuai?.publicHost || '';
    status.gateway.network = gatewayNetwork(db, current, { interfaces: status.pve.bridges });
    status.gateway.networkOptions = gatewayNetworkChoices(db, current, { interfaces: status.pve.bridges });
    status.gateway.instances = db.infraVms.filter(row => row.nodeId === node.id && row.gatewayIdentity)
      .map(({ id, vmid, name, gatewayVersion, gatewayNetwork, gatewayUpgradeRecovery }) => ({
        id, vmid, name, version: gatewayVersion, ip: gatewayNetwork?.ip,
        needsUpgrade: gatewayVersion !== gatewayAgentVersion, upgradeRecovery: gatewayUpgradeRecovery || '',
      }));
  }
  const aliases = new Map(Object.entries(db.nodeTemplateCache || {})
    .filter(([key, cache]) => cache.nodeId === node.id && status.templates?.some(vm =>
      vm.vmid === cache.vmid && vm.name === importedTemplateName(key))).map(([, cache]) => [cache.vmid, cache.alias]));
  const cloudBindings = Object.values(current.pve?.cloudTemplateBindings || {}).map(asset => {
    const cache = verifiedTemplateCache(db, current, asset);
    const cacheKey = cacheKeyFor(current, asset);
    const cachedVmid = cache && status.templates?.some(vm => vm.vmid === cache.vmid && vm.name === importedTemplateName(cacheKey)) ? cache.vmid : '';
    return { ...asset, cachedVmid, cacheKey };
  });
  return { ...status, canPrefetchCloud: current.enabled && canDownloadTemplate(current),
    templates: status.templates?.map(template => ({ ...template, cachedAlias: aliases.get(template.vmid) })),
    cloudBindings, jobs };
});
addRoute('GET', '/admin/compute-nodes/:id/jobs', 'admin', '无 → { jobs }', c => {
  const node = (c.db.computeNodes || []).find((row) => row.id === c.params.id);
  if (!node) notFound();
  const jobs = nodeJobs(c.db, node.id, true);
  return { jobs };
});
addRoute('POST', '/admin/compute-nodes/:id/gateways/:gatewayId/upgrade', 'admin', '无 → { job }', c => {
  const db = c.store.read();
  const node = get(db, 'computeNodes', c.params.id);
  const gateway = get(db, 'infraVms', Number(c.params.gatewayId));
  if (gateway.role !== 'gateway' || gateway.nodeId !== node.id) notFound();
  if (!node.enabled || node.driverType !== 'pve' || !node.ssh?.enabled) conflict('请先启用节点并确认 SSH 连接');
  if (gateway.gatewayScope !== templateNodeScope(node) || !gateway.gatewayIdentity) conflict('网关虚拟机身份未确认，请先核对上次恢复结果');
  if (gateway.gatewayVersion === gatewayAgentVersion) return { job: null, upToDate: true, version: gateway.gatewayVersion };
  const active = db.asyncJobs.find(job => job.targetId === node.id && ['pending', 'running'].includes(job.status)
    && job.payload?.componentId?.startsWith(gatewayComponent.id)
    && (job.type === 'node_gateway_upgrade' || job.type === 'node_component_install' || job.type === 'node_component_delete'));
  if (active?.type === 'node_gateway_upgrade' && active.payload?.gatewayId === gateway.id) return { job: active };
  if (active) conflict('请等待网关任务结束后再升级');
  const job = enqueueJob(c.store, { type: 'node_gateway_upgrade', targetType: 'node', targetId: node.id,
    payload: { nodeId: node.id, gatewayId: gateway.id, componentId: gatewayComponent.id,
      identity: gateway.gatewayIdentity, vmid: String(gateway.vmid), nodeScope: templateNodeScope(node),
      actorId: c.user.id, fromVersion: gateway.gatewayVersion, toVersion: gatewayAgentVersion } });
  c.write(state => log(state, c.user, `提交网关升级任务 #${job.id} (${node.id}/${gateway.vmid})`));
  return { job };
});
addRoute('DELETE', '/admin/compute-nodes/:id/components/:componentId', 'admin', '?gatewayId= 可选，force=1 一并删除关联网站配置 → { job }', c => {
  const db = c.store.read();
  const node = get(db, 'computeNodes', c.params.id);
  const componentId = choose(c.params.componentId, 'componentId', [gatewayComponent.id, gatewayImageComponent.id]);
  const gateway = componentId === gatewayComponent.id ? get(db, 'infraVms', Number(c.url.searchParams.get('gatewayId'))) : null;
  const force = Boolean(gateway) && c.url.searchParams.get('force') === '1';
  if (gateway && (!gateway.gatewayIdentity || gateway.nodeId !== node.id)) conflict('网关虚拟机身份未确认，请先核对上次恢复结果');
  const duplicate = db.asyncJobs.find(job => job.type === 'node_component_delete' && job.targetId === node.id
    && job.payload?.componentId === componentId && job.payload.gateway?.id === gateway?.id
    && (!gateway || Boolean(job.payload?.force) === force) && ['pending', 'running'].includes(job.status));
  if (duplicate) return { job: duplicate };
  const queueRemoval = () => c.write(state => {
    checkGatewayRemoval(state, node, gateway, undefined, { force });
    const job = addPendingJob(state, { type: 'node_component_delete', targetType: 'node', targetId: node.id,
      payload: { componentId, nodeScope: templateNodeScope(node), actorId: c.user.id, ...(gateway && { gateway: structuredClone(gateway), force }) } });
    if (gateway) get(state, 'infraVms', gateway.id).gatewayDeleting = job.id;
    log(state, c.user, (force ? '提交网关强制删除任务 #' : '提交服务组件删除任务 #') + job.id);
    queueMicrotask(() => wakeJobWorkers(c.store));
    return { job };
  });
  return gateway ? withRawVmLock(c.store, c.params.id, String(gateway.vmid), queueRemoval) : queueRemoval();
});
addRoute('POST', '/admin/compute-nodes/:id/components/install', 'admin', '{ componentId, customUrl?, filename?, kind?, applyToNode?, async? } → { job }|{ result }', async c => {
  const node = (c.db.computeNodes || []).find((row) => row.id === c.params.id);
  if (!node) notFound();
  if (!node.ssh?.enabled) throw fail(409, 'NODE_SSH_DISABLED', '请先开启该计算节点的「节点 SSH 直传」并填写 SSH 凭据');
  const componentId = text(c.body.componentId || 'custom', 'componentId', 1, 80);
  const gateway = componentId === gatewayComponent.id;
  const gatewayDownload = componentId === gatewayImageComponent.id;
  if ((gateway || gatewayDownload) && c.db.asyncJobs.some(job => job.type === 'node_gateway_upgrade'
      && job.targetId === node.id && ['pending', 'running'].includes(job.status))) conflict('请等待网关升级结束后再操作');
  if ((gateway || gatewayDownload) && c.db.asyncJobs.some(job => job.type === 'node_component_delete'
      && job.targetId === node.id && ['pending', 'running'].includes(job.status))) conflict('网关删除任务正在执行，请稍后重试');
  if (gatewayDownload && (node.driverType !== 'pve' || !node.enabled || c.body.async === false
      || c.body.customUrl || c.body.filename || c.body.kind)) {
    throw fail(409, 'GATEWAY_DOWNLOAD_INVALID', '请核对节点及隔离网关模板版本');
  }
  if (gateway && (node.driverType !== 'pve' || !node.enabled || c.body.async === false || c.body.customUrl
      || c.body.mode !== 'public' || c.body.sha256 !== gatewayComponent.sha256)) {
    throw fail(409, 'GATEWAY_DEPLOY_INVALID', '请核对节点及生产网关模板版本');
  }
  const customUrl = text(c.body.customUrl ?? '', 'customUrl', 0, 500);
  const filename = text(c.body.filename ?? '', 'filename', 0, 120);
  const kind = text(c.body.kind ?? '', 'kind', 0, 32);
  const applyToNode = !gatewayDownload && c.body.applyToNode !== false;
  if (c.body.async === false) {
    const result = await installNodeComponent({ store: c.store, node, vault: c.vault, componentId, customUrl, filename, kind, applyToNode });
    c.write(db => log(db, c.user, `节点 ${node.id} 安装组件 ${componentId}`));
    return { result };
  }
  const duplicate = (c.db.asyncJobs || []).find((j) => j.type === 'node_component_install' && j.targetId === node.id && j.payload?.componentId === componentId && ['pending', 'running'].includes(j.status));
  if (duplicate) return { job: duplicate };
  let requestedNetwork = c.body.network;
  if (gateway && !String(requestedNetwork?.publicIngress || '').trim()) {
    const wanName = node.ikuai?.wanInterface || 'wan1';
    const wan = node.ikuai ? await createIkuaiClient(node, c.vault).getWanInterfaces().catch(() => []) : [];
    requestedNetwork = { ...requestedNetwork, publicIngress: wan.find(row => row.name === wanName && row.enabled)?.publicAddress
      || node.ikuai?.publicHost || '' };
  }
  const network = gateway && productionGatewayNetwork(c.db, node, requestedNetwork, { invalid });
  const resources = gateway && productionGatewayResources(c.body.resources, invalid);
  const job = enqueueJob(c.store, {
    type: 'node_component_install',
    targetType: 'node',
    targetId: node.id,
    payload: gateway
      ? { nodeId: node.id, componentId, gatewayMode: 'public', network, resources, nodeScope: templateNodeScope(node), storage: node.pve.storage, sha256: gatewayComponent.sha256, actorId: c.user.id }
      : { nodeId: node.id, componentId, customUrl, filename, kind, applyToNode, actorId: c.user.id,
        ...(gatewayDownload && { nodeScope: templateNodeScope(node) }) },
  });
  c.write(db => log(db, c.user, `节点 ${node.id} 提交组件下载任务 #${job.id} (${componentId})`));
  return { job };
});
addRoute('POST', '/admin/compute-nodes/:id/rescue-iso', 'admin', '{ osType: linux|windows, volid } → ComputeNode', c => {
  const node = (c.db.computeNodes || []).find((row) => row.id === c.params.id);
  if (!node) notFound();
  const osType = choose(c.body.osType || 'linux', 'osType', ['linux', 'windows']);
  const volid = text(c.body.volid, 'volid', 3, 300);
  const updated = selectNodeRescueIso({ store: c.store, nodeId: node.id, osType, volid });
  c.write(db => log(db, c.user, `节点 ${node.id} 切换${osType === 'windows' ? ' Windows PE ' : ' Linux '}救援镜像为 ${volid}`));
  return publicComputeNode(updated, c.vault);
});
addRoute('POST', '/admin/compute-nodes/:id/templates/bind', 'admin', '{ vmid, alias?, asDefault? } → ComputeNode', c => {
  const node = (c.db.computeNodes || []).find((row) => row.id === c.params.id);
  if (!node) notFound();
  if (nodeCloudBinding(node, c.body.alias, { includePrevious: true })) conflict('该系统已有云端绑定，请先解除绑定');
  const updated = bindNodeTemplate({
    store: c.store,
    nodeId: node.id,
    vmid: c.body.vmid,
    alias: c.body.alias,
    asDefault: c.body.asDefault === true,
  });
  c.write(db => log(db, c.user, `节点 ${node.id} 绑定模板 VM #${c.body.vmid}${c.body.alias ? ` (${c.body.alias})` : ''}`));
  return publicComputeNode(updated, c.vault);
});
addRoute('POST', '/admin/compute-nodes/:id/templates/unbind', 'admin', '{ vmid?, alias? } → ComputeNode', c => {
  const node = (c.db.computeNodes || []).find((row) => row.id === c.params.id);
  if (!node) notFound();
  const updated = unbindNodeTemplate({
    store: c.store,
    nodeId: node.id,
    vmid: c.body.vmid,
    alias: c.body.alias,
  });
  c.write(db => log(db, c.user, `节点 ${node.id} 解除模板映射 ${c.body.alias || ('#' + c.body.vmid)}`));
  return publicComputeNode(updated, c.vault);
});
function queueCloudTemplateDownload(db, node, asset, actorId) {
  const cacheKey = cacheKeyFor(node, asset);
  const existing = db.asyncJobs.find(job => job.type === 'node_template_import' && job.targetId === node.id
    && job.payload?.cacheKey === cacheKey && ['pending', 'running'].includes(job.status));
  if (existing) {
    existing.payload.manual = true;
    return existing;
  }
  return addPendingJob(db, { type: 'node_template_import', targetType: 'node', targetId: node.id,
    payload: { ...asset, cacheKey, nodeScope: templateNodeScope(node), nodeId: node.id, manual: true, cacheOnly: true, actorId } });
}
addRoute('POST', '/admin/compute-nodes/:id/templates/bind-cloud', 'admin', '{ key, bindingAlias?, previousKey? } → { binding, job? }', c => {
  const key = text(c.body.key, 'key', 64, 64);
  const result = c.write(db => {
    const node = get(db, 'computeNodes', c.params.id);
    if (node.driverType !== 'pve') conflict('此节点不支持云端模板');
    const bindings = node.pve.cloudTemplateBindings ||= {};
    const saved = Object.values(bindings).find(item => item.key === key);
    const asset = approvedCloudTemplates(db).find(item => item.key === key) || verifiedReleaseAsset(saved);
    if (asset?.key !== key) throw fail(409, 'CLOUD_TEMPLATE_UNAVAILABLE', '模板版本不可用，请刷新 GitHub Release 目录');
    const mappingKey = imageKey(asset.alias);
    const previous = Object.hasOwn(bindings, mappingKey) ? bindings[mappingKey] : null;
    if (c.body.previousKey !== undefined && previous?.key !== c.body.previousKey) conflict('云端绑定已变更，请刷新后重试');
    const bindingAlias = text(c.body.bindingAlias ?? (previous && cloudBindingName(previous)) ?? asset.alias, 'bindingAlias', 1, 80);
    const nameKey = imageKey(bindingAlias);
    const collision = nodeCloudBinding(node, bindingAlias, { includePrevious: true });
    if (collision && collision !== previous) conflict('自定义名称已被其他云端模板使用');
    const localAlias = Object.keys(node.pve.imageSources || {}).filter(alias => imageKey(alias) === nameKey);
    if (localAlias.length && (previous || nameKey !== mappingKey)) conflict('自定义名称已被本地模板使用');
    for (const alias of localAlias) delete node.pve.imageSources[alias];
    const previousAliases = [
      ...(previous?.previousAliases || []),
      ...(previous ? [cloudBindingName(previous)] : []),
    ].filter(alias => imageKey(alias) !== nameKey);
    const binding = {
      ...asset,
      ...(bindingAlias !== asset.alias && { bindingAlias }),
      ...(previousAliases.length && { previousAliases: [...new Set(previousAliases)] }),
    };
    bindings[mappingKey] = binding;
    if (previous && cloudBindingName(previous) !== bindingAlias) {
      const previousName = imageKey(cloudBindingName(previous));
      for (const product of db.products.filter(product => product.nodeId === node.id && product.kind === 'cloud' && !isLegacyUpstreamProduct(product))) {
        if (!product.images?.some(image => imageKey(image) === previousName)) continue;
        product.images = [...new Set(product.images.map(image => imageKey(image) === previousName ? bindingAlias : image))];
        product.updatedAt = now();
        product.revision = (product.revision ?? 0) + 1;
      }
    }
    node.updatedAt = now();
    const shouldPrefetch = asset.osFamily !== 'windows' && previous?.key !== asset.key && node.enabled && canDownloadTemplate(node);
    const job = shouldPrefetch ? queueCloudTemplateDownload(db, node, asset, c.user.id) : null;
    log(db, c.user, `节点 ${node.id} 绑定云端模板 ${bindingAlias} (${asset.tag})${job ? `，自动下载任务 #${job.id}` : ''}`);
    return { binding, ...(job && { job }) };
  });
  if (result.job) queueMicrotask(() => wakeJobWorkers(c.store));
  return result;
});
addRoute('POST', '/admin/compute-nodes/:id/templates/unbind-cloud', 'admin', '{ alias, key } → { ok }', c => c.write(db => {
  const node = get(db, 'computeNodes', c.params.id);
  const alias = text(c.body.alias, 'alias', 1, 80);
  const asset = nodeCloudBinding(node, alias);
  if (!asset || asset.key !== c.body.key) conflict('云端绑定已变更，请刷新后重试');
  delete node.pve.cloudTemplateBindings[imageKey(asset.alias)];
  node.updatedAt = now();
  log(db, c.user, `节点 ${node.id} 解除云端模板映射 ${cloudBindingName(asset)}`);
  return { ok: true };
}));
addRoute('POST', '/admin/compute-nodes/:id/templates/prefetch', 'admin', '{ alias, key } → { job }', c => {
  const alias = text(c.body.alias, 'alias', 1, 80);
  const job = c.write(db => {
    const node = get(db, 'computeNodes', c.params.id);
    const binding = nodeCloudBinding(node, alias);
    if (!binding || binding.key !== c.body.key) conflict('请先绑定这个模板版本');
    if (!node.enabled || node.driverType !== 'pve' || !canDownloadTemplate(node)) conflict('请配置已启用的计算节点与可信 SSH 凭据');
    const asset = verifiedReleaseAsset(binding);
    if (asset?.key !== binding.key) conflict('请先绑定这个模板版本');
    const job = queueCloudTemplateDownload(db, node, asset, c.user.id);
    log(db, c.user, `节点 ${node.id} 提交云端模板提前下载任务 #${job.id}`);
    return job;
  });
  queueMicrotask(() => wakeJobWorkers(c.store));
  return { job };
});
addRoute('GET', '/admin/compute-nodes/:id/github-templates', 'admin', '?repo=&branch= → GitHubTemplateCatalog', async c => {
    const node = (c.db.computeNodes || []).find((row) => row.id === c.params.id);
    if (!node) notFound();
    const repo = text(c.url.searchParams.get('repo') || DEFAULT_GITHUB_TEMPLATE_REPO, 'repo', 1, 200);
    const branch = text(c.url.searchParams.get('branch') || 'main', 'branch', 1, 80);
    const catalog = await listGitHubTemplates({ repo, branch });
    if (catalog.repo.toLowerCase() === DEFAULT_GITHUB_TEMPLATE_REPO.toLowerCase() && branch === 'main') {
      rememberTemplateCatalog(c.store, catalog);
      await c.store.persist?.();
    }
    const approved = new Map(approvedCloudTemplates(c.store.read()).map(asset => [asset.url, asset]));
    return { ...catalog, templates: catalog.templates.map(item => {
      const asset = approved.get(item.url);
      return asset && asset.sha256 === item.sha256 && asset.sizeBytes === item.sizeBytes && asset.tag === item.tag
        ? { ...item, ...asset, name: asset.alias, bindingKey: asset.key } : item;
    }) };
  });
  addRoute('POST', '/admin/compute-nodes/:id/templates/import-github', 'admin', '{ url, assetId?, filename?, alias?, vmid?, asDefault?, ostype?, sizeBytes?, async? } → { job }|{ result }', async c => {
    const node = (c.db.computeNodes || []).find((row) => row.id === c.params.id);
    if (!node) notFound();
    if (!node.ssh?.enabled) throw fail(409, 'NODE_SSH_DISABLED', '请先开启该计算节点的「节点 SSH 直传」并填写 SSH 凭据');
    const url = text(c.body.url, 'url', 8, 1000);
    const filename = text(c.body.filename ?? '', 'filename', 0, 200);
    const alias = text(c.body.alias ?? '', 'alias', 0, 80);
    const multipart = registeredMultipartAsset(c.body.assetId, url);
    if (multipart || c.body.assetId || c.body.archiveKind === 'multipart' || /\.parts\.json$/i.test(url)) {
      if (!multipart || (filename && filename !== multipart.filename)) invalid('template');
      if (!node.enabled || node.driverType !== 'pve' || !node.ssh?.hostKeyFingerprint || !node.sshAuthEnc) conflict('请先配置已启用的计算节点与可信 SSH 凭据');
      const vmid = String(c.body.vmid || '').trim();
      if (vmid && !/^[1-9]\d{2,8}$/.test(vmid)) invalid('vmid');
      const cacheKey = cacheKeyFor(node, multipart);
      const existing = c.db.asyncJobs.find(j => j.type === 'node_template_import' && j.targetId === node.id && j.payload?.cacheKey === cacheKey && ['pending','running'].includes(j.status));
      if (existing) {
        if ((vmid && existing.payload.vmid !== vmid) || (c.body.asDefault === true && !existing.payload.asDefault)) {
          conflict('同一版本已有导入任务，请完成后从节点模板列表调整映射或默认模板');
        }
        return { job: existing };
      }
      const job = enqueueJob(c.store, { type: 'node_template_import', targetType: 'node', targetId: node.id,
        payload: { ...multipart, cacheKey, nodeScope: templateNodeScope(node), nodeId: node.id, vmid,
          manual: true, asDefault: c.body.asDefault === true, actorId: c.user.id } });
      c.write(db => log(db, c.user, `节点 ${node.id} 提交 GitHub 模板导入任务 #${job.id}`));
      return { job };
    }
    const vmid = c.body.vmid === undefined || c.body.vmid === null ? '' : String(c.body.vmid).trim();
    const asDefault = c.body.asDefault === true;
    const ostype = text(c.body.ostype ?? 'l26', 'ostype', 1, 16);
    const trusted = c.db.templateCatalog?.templates?.find(item => item.url === url && item.archiveKind !== 'multipart');
    const sizeBytes = trusted?.sizeBytes || Math.max(0, Number(c.body.sizeBytes || 0)) || 0;
    const sha256 = trusted?.sha256 || '';
    const duplicate = (c.db.asyncJobs || []).find((j) => j.type === 'node_template_import' && j.targetId === node.id && j.payload?.url === url && ['pending', 'running'].includes(j.status));
    if (duplicate) return { job: duplicate };
    if (c.body.async === false) {
      const result = await importGitHubTemplate({ store: c.store, node, vault: c.vault, url, filename, alias, vmid, asDefault, ostype, sizeBytes, sha256 });
      c.write(db => log(db, c.user, `节点 ${node.id} 从 GitHub 导入模板 #${result.vmid} (${result.alias})`));
      return { result };
    }
    const job = enqueueJob(c.store, {
      type: 'node_template_import',
      targetType: 'node',
      targetId: node.id,
      payload: { nodeId: node.id, nodeScope: templateNodeScope(node), url, filename, alias, vmid, asDefault, ostype, sizeBytes, sha256, tag: trusted?.tag || '', actorId: c.user.id },
    });
    c.write(db => log(db, c.user, `节点 ${node.id} 提交 GitHub 模板导入任务 #${job.id}`));
    return { job };
  });
  addRoute('POST', '/admin/jobs/:id/template-cleanup', 'admin', '{} → { deleted }', async c => {
    const job = c.db.asyncJobs.find(row => row.id === c.params.id);
    if (!job || job.type !== 'node_template_import' || job.payload?.archiveKind !== 'multipart') notFound();
    if (['pending', 'running'].includes(job.status) || templateJobInUse(c.db, job.id)) conflict('模板任务正在使用中');
    const node = c.db.computeNodes.find(row => row.id === job.targetId);
    if (!node || templateNodeScope(node) !== job.payload.nodeScope) conflict('计算节点连接已变更');
    if (c.db.asyncJobs.some(row => row.id !== job.id && row.payload?.cacheKey === job.payload.cacheKey && ['pending', 'running'].includes(row.status))) conflict('同一模板仍有任务运行');
    const result = await runMultipartTemplate(node, c.vault, job.payload, { op: 'cleanup', runId: job.id });
    c.write(db => {
      for (const row of db.asyncJobs) {
        if (row.payload?.cacheKey === job.payload.cacheKey && ['failed', 'cancelled'].includes(row.status)) row.templateFilesCleanedAt = now();
      }
      log(db, c.user, `清理模板任务 #${job.id} 的节点暂存文件`);
    });
    return result;
  });
addRoute('GET', '/admin/compute-nodes/metrics', 'admin', '?nodeId= & view=network 可选 → { nodeId, enabled, metricsSupported, configVersion, status?, storage?, storageUnavailable?, network?, sampledAt? }', async c => {
  const node = get(c.db, 'computeNodes', c.url.searchParams.get('nodeId'));
  const identity = nodeMetricsIdentity(node);
  const result = { nodeId: node.id, ...nodeMetricsInfo(node, identity) };
  const cache = c.nodeMetricsCache;
  if (!result.enabled || !result.metricsSupported) {
    cache.delete(node.id);
    return result;
  }
  const time = Date.now();
  pruneExpiringMap(cache, time, 5000);
  let entry = cache.get(node.id);
  if (entry?.identity !== identity) {
    entry = { identity, driver: createNodeDriver(node, c.vault), pending: null, networkPending: null, networkSample: null, networkSampleAt: 0 };
    cache.set(node.id, entry);
  }
  entry.expiresAt = time + 55 * 60_000;
  const networkProbe = () => {
    if (entry.networkSample && time - entry.networkSampleAt < 500) return Promise.resolve(entry.networkSample);
    entry.networkPending ??= readNodeMetricsNetwork(node, c.vault, { summary: true })
      .then(network => { entry.networkSample = network; entry.networkSampleAt = Date.now(); return network; })
      .finally(() => { entry.networkPending = null; });
    return entry.networkPending;
  };
  const probe = networkProbe().catch(() => ({ status: 'unavailable' }));
  try {
    if (c.url.searchParams.get('view') === 'network') {
      return { ...result, network: await probe };
    }
    entry.pending ??= entry.driver.nodeHostStatus({ live: true }).then(({ status, storage, storageUnavailable }) => {
      if (!hasNodeMetrics(status)) throw fail(502, 'NODE_STATUS_UNAVAILABLE', '暂时无法读取节点状态');
      return { status, storage, ...(storageUnavailable && { storageUnavailable }), sampledAt: now() };
    }).finally(() => { entry.pending = null; });
    const sample = await entry.pending;
    // Return host metrics immediately. The network-only request waits for the SSH sample.
    const network = node.driverType === 'mock' ? await probe : await Promise.race([probe, { status: 'pending' }]);
    return { ...result, ...sample, network };
  } finally {
    const current = c.store.read().computeNodes.find(row => row.id === node.id);
    if (!current || nodeMetricsInfo(current).configVersion !== result.configVersion) {
      throw fail(409, 'NODE_METRICS_CONFIG_CHANGED', '节点连接配置已变更，请刷新后重试');
    }
  }
});
addRoute('GET', '/admin/compute-nodes/:id/control', 'admin', '?live=1 → NodeHostControl', async c => {
  const node = get(c.db, 'computeNodes', c.params.id);
  const live = c.url.searchParams.get('live') === '1';
  const driver = createNodeDriver(node, c.vault);
  const [host, network] = await Promise.all([driver.nodeHostStatus({ live }), readNodeMetricsNetwork(node, c.vault)]);
  const latestNode = get(c.store.read(), 'computeNodes', node.id);
  if (nodeNetworkIdentity(latestNode) !== nodeNetworkIdentity(node)) conflict('节点连接配置已变更，请刷新后重试');
  const interfaceNames = network.interfaces.map(({ name }) => name);
  const jobs = (c.db.asyncJobs || []).filter((j) => j.type === 'node_maintenance' && j.targetId === node.id).slice(0, 15);
  return {
    nodeId: node.id,
    nodeName: node.name,
    driverType: node.driverType,
    sshEnabled: Boolean(node.ssh?.enabled),
    defaultStorage: node.pve?.storage || '',
    ...host,
    network: { ...network, interfaces: network.interfaces.map((port) => ({
      ...port, ...networkInterfaceTotals(latestNode.bandwidth, interfaceNames, port.name),
    })) },
    jobs,
  };
});
addRoute('PATCH', '/admin/compute-nodes/:id/network-interfaces/:iface/bandwidth', 'admin', '{ totalMbps?: number|null, totalInMbps?: number|null } → { name, totalMbps, totalInMbps }', async c => {
  const node = get(c.db, 'computeNodes', c.params.id);
  const name = c.params.iface;
  if (!isNetworkInterfaceName(name)) invalid('iface');
  const fields = ['totalMbps', 'totalInMbps'].filter((key) => Object.hasOwn(c.body || {}, key));
  if (!fields.length) invalid('bandwidth');
  const changes = Object.fromEntries(fields.map((key) => [key, c.body[key] === null ? null : integer(c.body[key], key, 1, 1000000)]));
  const network = await readNodeMetricsNetwork(node, c.vault);
  if (!['ok', 'simulated', 'no_interfaces'].includes(network.status)) conflict('暂时无法确认物理网卡，请检查节点 SSH 后重试');
  const interfaceNames = network.interfaces.map((port) => port.name);
  if (!interfaceNames.includes(name)) throw fail(404, 'NODE_INTERFACE_NOT_FOUND', '该节点没有此物理网卡');
  const saved = c.write((db) => {
    const row = get(db, 'computeNodes', node.id);
    if (nodeNetworkIdentity(row) !== nodeNetworkIdentity(node)) conflict('节点连接配置已变更，请刷新后重试');
    const limits = { ...networkInterfaceTotals(row.bandwidth, interfaceNames, name), ...changes };
    row.bandwidth = { ...row.bandwidth, interfaces: { ...row.bandwidth?.interfaces, [name]: limits } };
    row.updatedAt = now();
    log(db, c.user, `设置节点 ${row.id} 网口 ${name} 总带宽（Mbps）：出口 ${limits.totalMbps ?? '未设置'} / 入口 ${limits.totalInMbps ?? '同出口'}`);
    return { name, ...limits };
  });
  const metricsEntry = c.nodeMetricsCache?.get(node.id);
  if (metricsEntry) { metricsEntry.networkSample = null; metricsEntry.networkSampleAt = 0; }
  return saved;
});
addRoute('PATCH', '/admin/compute-nodes/:id/bandwidth-total', 'admin', 'Deprecated: { totalMbps?: number|null, totalInMbps?: number|null } → legacy node bandwidth totals', c => {
  const hasOut = Object.hasOwn(c.body || {}, 'totalMbps');
  const hasIn = Object.hasOwn(c.body || {}, 'totalInMbps');
  if (!hasOut && !hasIn) invalid('bandwidth');
  const parseOpt = (raw, field) => raw === null || raw === '' || raw === undefined ? null : integer(Number(raw), field, 1, 1000000);
  return c.write(db => {
    const row = get(db, 'computeNodes', c.params.id);
    row.bandwidth = {
      ...(row.bandwidth || {}),
      ...(hasOut ? { totalMbps: parseOpt(c.body.totalMbps, 'totalMbps') } : {}),
      ...(hasIn ? { totalInMbps: parseOpt(c.body.totalInMbps, 'totalInMbps') } : {}),
    };
    row.updatedAt = now();
    log(db, c.user, `更新节点 ${row.id} 旧版全节点带宽配置；多网卡请改用逐网口配置`);
    return { nodeId: row.id, totalBandwidthMbps: row.bandwidth.totalMbps ?? null, totalInboundBandwidthMbps: row.bandwidth.totalInMbps ?? null };
  });
  const metricsEntry = c.nodeMetricsCache?.get(c.params.id);
  if (metricsEntry) { metricsEntry.networkSample = null; metricsEntry.networkSampleAt = 0; }
  return saved;
});
addRoute('POST', '/admin/compute-nodes/:id/control', 'admin', '{ action: reboot|shutdown|apt_refresh|pve_upgrade|restart_pve_services, async? } → { job }|{ result }', async c => {
  const node = (c.db.computeNodes || []).find((row) => row.id === c.params.id);
  if (!node) notFound();
  const action = choose(c.body.action, 'action', ['reboot', 'shutdown', 'apt_refresh', 'pve_upgrade', 'restart_pve_services']);
  if (action === 'pve_upgrade' && c.body.async !== false) {
    if (!node.ssh?.enabled) throw fail(409, 'NODE_SSH_DISABLED', '更新 PVE 版本需要先启用节点 SSH 直传');
    const duplicate = (c.db.asyncJobs || []).find((j) => j.type === 'node_maintenance' && j.targetId === node.id && j.payload?.action === 'pve_upgrade' && ['pending', 'running'].includes(j.status));
    if (duplicate) return { job: duplicate };
    const job = enqueueJob(c.store, { type: 'node_maintenance', targetType: 'node', targetId: node.id, payload: { nodeId: node.id, action, actorId: c.user.id } });
    c.write(db => log(db, c.user, `节点 ${node.id} PVE 升级任务已入队`));
    return { job };
  }
  const result = await runNodeMaintenance({ node, vault: c.vault, action });
  c.write(db => log(db, c.user, `节点 ${node.id} 执行控制操作：${action}`));
  return { result };
});
addRoute('GET', '/admin/pve/direct-status', 'admin', '无 → PveDirectStatus', async c => {
  const enabled = directPveEnabled();
  const hasCredentials = Boolean(String(process.env.PVE_ENDPOINT || '').trim() && (String(process.env.PVE_API_TOKEN || '').trim() || String(process.env.PVE_PASSWORD || '')));
  const directPve = c.directPve;
  if (!enabled && !directPve) return { enabled: false, configured: hasCredentials, ok: false, message: 'PVE 直连开关已关闭，可在系统配置或本页开关中启用。' };
  if (!directPve) return { enabled, configured: false, ok: false, message: '未配置 PVE_ENDPOINT 与 PVE_API_TOKEN/PVE_PASSWORD。' };
  try {
    const status = await directPve.testConnection();
    if (!status.ok) return { ...status, enabled: true, configured: true, vms: [] };
    const vms = await directPve.listVms();
    return { enabled: true, configured: true, ...status, vms: vms.slice(0, 200) };
  } catch (error) {
    return { enabled: true, configured: true, ok: false, message: error.message, ...directPve.safeInfo() };
  }
});
addRoute('GET', '/admin/pve/inventory', 'admin', '无 → { nodes, vms }', async c => {
  const rows = [];
  const nodes = [];
  const seen = new Set();
  const collect = async (node, driver) => {
    if (!driver || typeof driver.listVms !== 'function') return;
    const nodeName = node?.pve?.nodeName || driver.nodeName || 'pve';
    try {
      const vms = await driver.listVms();
      nodes.push({ nodeId: node?.id || 'direct', nodeName, count: vms.length, ok: true,
        canCreate: Boolean(driver.vmCreationOptions && driver.submitVmCreation) });
      for (const vm of vms) {
        const key = `${node?.id || 'direct'}:${vm.vmid}`;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push({ ...vm, nodeId: node?.id || 'direct', nodeName: vm.node || nodeName });
      }
    } catch (error) {
      nodes.push({ nodeId: node?.id || 'direct', nodeName, count: 0, ok: false, error: error.message });
    }
  };
  for (const node of (c.db.computeNodes || []).filter((row) => row.enabled && row.driverType === 'pve')) {
    try { await collect(node, createNodeDriver(node, c.vault)); } catch (error) { nodes.push({ nodeId: node.id, nodeName: node.pve?.nodeName || 'pve', count: 0, ok: false, error: error.message }); }
  }
  if (c.directPve) await collect(null, c.directPve);
  const computeNodesById = new Map((c.db.computeNodes || []).map((row) => [row.id, row]));
  const bindings = (c.db.instances || []).filter(row => row.status !== 'deleted' && row.status !== 'unclaimed' && row.pve?.vmid);
  const bound = new Map(bindings.map(row => [`${row.pve.nodeId || row.node || 'direct'}:${row.pve.vmid}`, row]));
  const legacyBound = new Map(bindings.filter(row => !row.pve.nodeId && row.pve.node).map(row => [`${row.pve.node}:${row.pve.vmid}`, row]));
  const detachedRows = c.db.instances.filter(row => row.status === 'unclaimed' && row.pve?.vmid);
  const detached = new Map(detachedRows.map(row => [`${row.pve.nodeId || row.node || 'direct'}:${row.pve.vmid}`, row]));
  const legacyDetached = new Map(detachedRows.filter(row => !row.pve.nodeId && row.pve.node).map(row => [`${row.pve.node}:${row.pve.vmid}`, row]));
  const infraBound = new Map((c.db.infraVms || []).map((row) => [`${row.nodeId || 'direct'}:${row.vmid}`, row]));
  const usersById = new Map((c.db.users || []).map((u) => [u.id, u]));
  const nodeTemplateMap = new Map();
  for (const node of (c.db.computeNodes || [])) {
    const map = new Map();
    if (node.pve?.defaultTemplateVmid) map.set(String(node.pve.defaultTemplateVmid), ['默认模板']);
    for (const [alias, target] of Object.entries(node.pve?.imageSources || {})) {
      const m = String(target || '').match(/^(?:template:)?(\d+)$/);
      if (m) {
        const list = map.get(m[1]) || [];
        list.push(alias);
        map.set(m[1], list);
      }
    }
    nodeTemplateMap.set(node.id, map);
  }
  return {
    nodes,
    vms: rows.map((vm) => {
      const key = `${vm.nodeId}:${vm.vmid}`;
      const instance = bound.get(key) || legacyBound.get(`${vm.nodeName}:${vm.vmid}`);
      const detachedInstance = detached.get(key) || legacyDetached.get(`${vm.nodeName}:${vm.vmid}`);
      const registered = instance || detachedInstance;
      const infra = infraBound.get(key);
      const owner = instance ? usersById.get(instance.userId) : null;
      const templateAliases = nodeTemplateMap.get(vm.nodeId)?.get(String(vm.vmid)) || [];
      return {
        ...vm,
        instanceId: instance?.id || null,
        instanceName: instance?.name || '',
        planBandwidthMbps: instance?.product?.bandwidth ?? null,
        resourceLimitsAvailable: Boolean((computeNodesById.get(vm.nodeId)?.driverType === 'pve' || (vm.nodeId === 'direct' && c.directPve?.setResourceLimits))
          && (!instance || (owner && canManageUserVmOwner(c.user, owner) && resourceLimitsInstanceActive(instance))) && !vm.template && !templateAliases.length),
        diskIoAvailable: Boolean(instance && owner && canManageUserVmOwner(c.user, owner) && !infra && !vm.template
          && !templateAliases.length && diskIoAvailable(c, instance)),
        userId: instance?.userId || null,
        ownerName: owner?.name || '',
        canEditClaim: Boolean(instance && !infra && !vm.template && !templateAliases.length && canEditVmClaim(c.db, instance, c.user, owner)),
        canReassignUser: Boolean(instance && owner && c.vault && !transferBlocker(c.db, instance) && !infra && !vm.template
          && !templateAliases.length && canManageUserVmOwner(c.user, owner)),
        canRevokeOwnership: Boolean(instance && owner && isUserVm(instance) && !infra && !vm.template
          && !templateAliases.length && canManageUserVmOwner(c.user, owner)),
        ip: registered?.ip || infra?.managementIp || '',
        ipv6: registered?.ipv6 || '',
        sshEndpoint: registered?.sshEndpoint || '',
        networkMode: registered?.networkMode || '',
        bridge: registered?.bridge || '',
        infraId: infra?.id || null,
        infraRole: infra?.role || '',
        infraName: infra?.name || '',
        infraProtected: Boolean(infra && infra.protected !== false),
        deletionLocked: registered?.deletionLocked === true,
        canSetDeletionLock: Boolean(instance && owner && canManageUserVmOwner(c.user, owner) || detachedInstance),
        deletionLockTargetId: registered?.id ?? null,
        infraNodeId: infra?.boundNodeId || '',
        templateAliases,
      };
    }),
  };
});
addRoute('GET', '/admin/pve/vms/:nodeId/:vmid', 'admin', '路径 nodeId, vmid → VmDetail', async c => {
  const nodeId = text(c.params.nodeId, 'nodeId', 1, 64);
  const vmid = String(c.params.vmid || '');
  if (!/^[1-9]\d{2,8}$/.test(vmid)) invalid('vmid');
  if (transferReservesVm(c.db, nodeId, vmid)) conflict('实例转移正在处理或待核对');
  const node = nodeId !== 'direct' ? (c.db.computeNodes || []).find((row) => row.id === nodeId) : null;
  if (nodeId !== 'direct' && !node) notFound();
  const driver = node ? createNodeDriver(node, c.vault) : c.directPve;
  if (!driver) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', 'PVE 驱动未配置');
  const [vmList, vmStatus, vmConfig] = await Promise.all([
    driver.listVms?.().catch(() => []) || [],
    driver.status?.(vmid).catch(() => null) || null,
    driver.config?.(vmid).catch(() => null) || null,
  ]);
  const summary = vmList.find((row) => String(row.vmid) === vmid) || null;
  if (!summary && !vmStatus && !vmConfig) notFound();
  const instance = (c.db.instances || []).find((row) => row.status !== 'deleted' && row.status !== 'unclaimed' && String(row.pve?.vmid) === vmid && (row.pve?.nodeId === nodeId || (!row.pve?.nodeId && row.pve?.node === (summary?.node || driver.nodeName))));
  const detached = !instance && detachedInstanceForVm(c.db, nodeId, vmid, summary?.node || driver.nodeName);
  const infra = (c.db.infraVms || []).find((row) => String(row.vmid) === vmid && (row.nodeId || 'direct') === nodeId) || null;
  let managementUrl = '';
  if (infra?.managementUrl) {
    try { managementUrl = normalizeIkuaiEndpoint(infra.managementUrl); } catch { /* Ignore invalid legacy entries. */ }
  }
  const owner = instance ? (c.db.users || []).find((u) => u.id === instance.userId) : null;
  const natRules = (instance || detached) ? c.db.natRules.filter(r => r.instanceId === (instance || detached).id) : [];
  const requestedTimeframe = c.url.searchParams.get('timeframe');
  const timeframe = requestedTimeframe && choose(requestedTimeframe, 'timeframe', vmMetricTimeframes);
  const rrd = timeframe && !instance ? await driver.metrics?.(vmid, timeframe).catch(() => []) : [];
  const natNetwork = node ? resolveNodeNetwork(c.db, nodeId) : null;
  const networkInterfaces = vmConfig ? pveNetworkInterfaces(vmConfig).map(nic => {
    const publicIpv4 = isPublicIpv4(nic.ip);
    const hasAddress = nic.ip || nic.ipv6 || nic.ipv4Auto || nic.ipv6Auto;
    const nat = !publicIpv4 && (nic.ipv4Auto || (nic.ip && (nic.gateway || nic.dns)))
      && nic.bridge === natNetwork?.bridge && nic.vlanTag === natNetwork.vlanTag;
    const purpose = !nic.bandwidthManaged ? 'private' : nat ? (nic.publicIpv6 ? 'nat-public-v6' : 'nat')
      : publicIpv4 || nic.publicIpv6 ? 'public' : nic.routed ? 'routed' : hasAddress ? 'private' : '';
    return { ...nic, purpose };
  }) : [];
  return {
    nodeId,
    nodeName: node?.name || summary?.node || driver.nodeName || 'pve',
    vmid,
    summary,
    status: vmStatus,
    config: vmConfig,
    networkInterfaces,
    disks: vmConfig ? pveVmDisks(vmConfig, summary || {}) : [],
    ...(timeframe && !instance && { metrics: vmMetricPoints(rrd) }),
    instance: instance ? { ...customerInstance(instance), ownerName: owner?.name || '' } : null,
    resourceLimitsAvailable: Boolean(vmConfig && driver.setResourceLimits && !summary?.template && !Number(vmConfig.template)
      && !isNodeTemplateVm(node, vmid) && (!instance || instanceResourceLimitsTarget(c, instance, node))),
    infra: infra && { ...infra, managementUrl },
    natRules,
    rescueMode: Boolean(instance?.rescueMode || instance?.rescuePlan || c.db.unmanagedVmRescue?.[`${nodeId}:${vmid}`]),
    rescueRecoveryPending: /^(entering|exiting)$/.test(String((instance?.rescuePlan || c.db.unmanagedVmRescue?.[`${nodeId}:${vmid}`])?.phase || '')),
    imageChoices: Object.keys(node?.pve?.imageSources || {}),
    capabilities: {
      reinstall: canReinstall(driver, true),
      serial: Boolean(c.vncBroker) && typeof driver.serial === 'function'
        && !summary?.template && !Number(vmConfig?.template)
        && hasPveSerialConsole(vmConfig) && guestFamily(vmConfig) !== 'windows' && instance?.guestOsFamily !== 'windows',
    },
    cloudUser: vmConfig ? guestUsername(guestFamily(vmConfig)) : instance?.initialUser || 'root',
  };
});
function resolveAdminPveVm(c) {
  const nodeId = text(c.params.nodeId, 'nodeId', 1, 64);
  const vmid = String(c.params.vmid || '');
  if (!/^[1-9]\d{2,8}$/.test(vmid)) invalid('vmid');
  const node = nodeId !== 'direct' ? (c.db.computeNodes || []).find((row) => row.id === nodeId) : null;
  if (nodeId !== 'direct' && !node) notFound();
  const driver = node ? createNodeDriver(node, c.vault) : c.directPve;
  if (!driver) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', 'PVE 驱动未配置');
  return { nodeId, vmid, node, driver };
}
addRoute('POST', '/admin/pve/vms/:nodeId/:vmid/vnc', 'admin', '路径 nodeId, vmid → { token, wsUrl, password?, expiresIn }', async c => {
  const { vmid, driver } = resolveAdminPveVm(c);
  if (!c.vncBroker) throw fail(503, 'VNC_BROKER_NOT_CONFIGURED', '控制台代理未启用');
  const proxy = await driver.vnc(vmid);
  const token = c.vncBroker.issue({ userId: c.user.id, instanceId: c.linkedInstanceId, driver, proxy });
  const password = proxy?.password || proxy?.ticket || '';
  return { token, wsUrl: '/api/pve/ws?token=' + encodeURIComponent(token), ...(password ? { password } : {}), expiresIn: 60 };
});
addRoute('POST', '/admin/pve/vms/:nodeId/:vmid/serial', 'admin', '路径 nodeId, vmid → { token, wsUrl, expiresIn }', async c => {
  const { vmid, driver } = resolveAdminPveVm(c);
  if (!c.vncBroker) throw fail(503, 'VNC_BROKER_NOT_CONFIGURED', '控制台代理未启用');
  return serialTicket(c, driver, vmid, c.linkedInstanceId);
});
addRoute('POST', '/admin/pve/vms/:nodeId/:vmid/password', 'admin', '{ password, username? } → { vmid, method }', async c => {
  const { nodeId, vmid, driver } = resolveAdminPveVm(c);
  const pass = String(c.body.password || '');
  if (pass.length < 10 || pass.length > 128) invalid('password');
  const targetUser = text(c.body.username || guestUsername(guestFamily(c.liveVmConfig || await driver.config(vmid))), 'username', 1, 32);
  const method = await setGuestPassword(driver, vmid, targetUser, pass, c.liveVmConfig);
  c.write(db => log(db, c.user, `PVE 虚拟机 ${nodeId}/${vmid} 重置 ${targetUser} 密码`));
  return { vmid, username: targetUser, method };
});
addRoute('POST', '/admin/pve/vms/:nodeId/:vmid/resize-disk', 'admin', '{ sizeGB } → { vmid, sizeGB }', async c => {
  const { nodeId, vmid, driver } = resolveAdminPveVm(c);
  const sizeGB = integer(c.body.sizeGB, 'sizeGB', 1, 4096);
  const result = await driver.resizeSystemDisk(vmid, sizeGB);
  c.write(db => log(db, c.user, `PVE 虚拟机 ${nodeId}/${vmid} 扩容系统盘至 ${sizeGB}GB`));
  return result;
});
addRoute('POST', '/admin/pve/vms/:nodeId/:vmid/rescue', 'admin', '{ mode: enter|exit } → { vmid, mode }', async c => {
  const { nodeId, vmid, node, driver } = resolveAdminPveVm(c);
  if (typeof driver.rescue !== 'function') throw fail(409, 'PVE_RESCUE_UNAVAILABLE', '虚拟机没有可用的救援接口');
  const instance = c.linkedInstanceId ? get(c.db, 'instances', c.linkedInstanceId) : null;
  return changeVmRescue(c, { instance, driver, vmid, nodeId, node });
});
addRoute('POST', '/admin/pve/vms/:nodeId/:vmid/reinstall', 'admin', '{ image?, cores?, memoryMB?, diskGB? } → { vmid, reinstalled }', async c => {
  const { nodeId, vmid, node, driver } = resolveAdminPveVm(c);
  if (!canReinstall(driver, true)) throw safeReinstallUnavailable();
  const cfg = await driver.config?.(vmid).catch(() => ({})) || {};
  const diskIoLimits = c.linkedInstanceId ? instanceDiskIoLimits(get(c.db, 'instances', c.linkedInstanceId)) : null;
  const image = text(c.body.image ?? '', 'image', 0, 80);
  const source = resolvePveImageSource({ image, node });
  if (!source.importFrom && !source.templateVmid) throw fail(503, 'PVE_SOURCE_NOT_CONFIGURED', '请先在计算节点配置默认模板 VMID 或系统映射');
  await driver.reinstall(vmid, {
    name: cfg.name || `vm-${vmid}`,
    cores: integer(c.body.cores ?? Number(cfg.cores || 1), 'cores', 1, 128),
    memoryMB: integer(c.body.memoryMB ?? Number(cfg.memory || 1024), 'memoryMB', 256, 1048576),
    diskGB: integer(c.body.diskGB ?? 20, 'diskGB', 1, 4096),
    importFrom: source.importFrom,
    templateVmid: source.templateVmid,
    ...(diskIoLimits ? { diskIoLimits } : {}),
    cloudUser: node?.pve?.cloudUser || 'root',
    nameserver: node?.pve?.nameserver || undefined,
    cloudInitCustom: node?.pve?.cicustom || undefined,
    bridge: node?.pve?.bridge || 'vmbr0',
  });
  c.write(db => log(db, c.user, `PVE 虚拟机 ${nodeId}/${vmid} 重装系统`));
  return { vmid, reinstalled: true };
});
addRoute('GET', '/admin/pve/vms/:nodeId/:vmid/snapshots', 'admin', '无 → { snapshots }', async c => {
  const { vmid, driver } = resolveAdminPveVm(c);
  return { snapshots: typeof driver.listSnapshots === 'function' ? await driver.listSnapshots(vmid) : [] };
});
addRoute('POST', '/admin/pve/vms/:nodeId/:vmid/snapshots', 'admin', '{ name, description?, vmstate? } → Snapshot', async c => {
  const { nodeId, vmid, driver } = resolveAdminPveVm(c);
  const name = text(c.body.name, 'name', 1, 40);
  if (!/^[A-Za-z][A-Za-z0-9_.-]{0,39}$/.test(name)) invalid('name');
  const result = await driver.createSnapshot(vmid, { name, description: text(c.body.description ?? '', 'description', 0, 300), vmstate: c.body.vmstate === true });
  c.write(db => log(db, c.user, `PVE 虚拟机 ${nodeId}/${vmid} 创建快照 ${name}`));
  return result;
});
addRoute('POST', '/admin/pve/vms/:nodeId/:vmid/snapshots/:snapName/rollback', 'admin', '{} → { rolledBack }', async c => {
  const { nodeId, vmid, driver } = resolveAdminPveVm(c);
  const instance = c.linkedInstanceId ? get(c.db, 'instances', c.linkedInstanceId) : null;
  const diskIoLimits = instanceDiskIoLimits(instance);
  const result = await driver.rollbackSnapshot(vmid, c.params.snapName,
    diskIoLimits ? { diskIoLimits, vmIdentity: instance.pve.identity } : undefined);
  c.write(db => log(db, c.user, `PVE 虚拟机 ${nodeId}/${vmid} 回滚快照 ${c.params.snapName}`));
  return result;
});
addRoute('DELETE', '/admin/pve/vms/:nodeId/:vmid/snapshots/:snapName', 'admin', '路径 snapName → { deleted }', async c => {
  const { nodeId, vmid, driver } = resolveAdminPveVm(c);
  const result = await driver.deleteSnapshot(vmid, c.params.snapName);
  c.write(db => log(db, c.user, `PVE 虚拟机 ${nodeId}/${vmid} 删除快照 ${c.params.snapName}`));
  return result;
});
addRoute('POST', '/admin/pve/vms/:nodeId/:vmid/power', 'admin', '{ action: start|stop|shutdown|reboot } → { vmid, status }', async c => {
  const nodeId = text(c.params.nodeId, 'nodeId', 1, 64);
  const vmid = String(c.params.vmid || '');
  if (!/^[1-9]\d{2,8}$/.test(vmid)) invalid('vmid');
  const action = choose(c.body.action, 'action', ['start', 'stop', 'shutdown', 'reboot']);
  const node = nodeId !== 'direct' ? (c.db.computeNodes || []).find((row) => row.id === nodeId) : null;
  if (nodeId !== 'direct' && !node) notFound();
  const driver = node ? createNodeDriver(node, c.vault) : c.directPve;
  if (!driver) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', 'PVE 驱动未配置');
  if (action === 'start') {
    const instance = c.linkedInstanceId ? get(c.db, 'instances', c.linkedInstanceId) : null;
    const io = instance ? await ensureManagedDiskIo(driver, instance) : null;
    await driver.start(vmid);
    if (io?.status === 'pending') await ensureManagedDiskIo(driver, instance, { requireApplied: true });
  }
  if (action === 'stop') await driver.stop(vmid);
  if (action === 'shutdown') await driver.shutdown(vmid);
  if (action === 'reboot') await driver.reboot(vmid);
  const status = await driver.status?.(vmid).catch(() => ({ status: action === 'stop' || action === 'shutdown' ? 'stopped' : 'running' }));
  c.write(db => {
    const inst = (db.instances || []).find((row) => row.status !== 'deleted' && String(row.pve?.vmid) === vmid && (row.pve?.nodeId === nodeId || (!row.pve?.nodeId && row.pve?.node === (node?.pve?.nodeName || driver.nodeName))));
    if (inst && inst.status !== 'unclaimed') {
      inst.status = status?.status === 'running' ? 'active' : 'stopped';
      inst.updatedAt = now();
    }
    log(db, c.user, `PVE 虚拟机 ${nodeId}/${vmid} 执行 ${action}`, ...(inst ? [{ instanceId: inst.id }] : []));
  });
  return { vmid, status: status?.status || (action === 'stop' || action === 'shutdown' ? 'stopped' : 'running') };
});
function removeInfraVm(db, infra) {
  if (db.websites?.some(site => site.gatewayId === infra.id)) conflict('请先清理网关上的网站');
  db.infraVms = db.infraVms.filter(row => row.id !== infra.id);
  unlinkInfraVm(db, infra);
}

function infraVmLink(node, infra) {
  return node.ikuai && (String(node.ikuai.infraVmId) === String(infra.id)
    || (!node.ikuai.infraVmId && node.id === infra.boundNodeId && String(node.ikuai.vmid || '') === String(infra.vmid)));
}

function unlinkInfraVm(db, infra, keepNodeId) {
  for (const node of db.computeNodes || []) {
    if (node.id === keepNodeId || !infraVmLink(node, infra)) continue;
    delete node.ikuai.infraVmId;
    if (String(node.ikuai.vmid || '') === String(infra.vmid)) delete node.ikuai.vmid;
    node.updatedAt = now();
  }
}

function checkAdminInstanceDeletion(db, instance, { forceDelete = false, forcePendingChanges = false } = {}) {
  if (instance.lifecycleAction === TRANSFER_LIFECYCLE) conflict('实例转移正在处理或待核对');
  if (activeProvisionJobs(db, instance.orderId).length
      || db.orders.some(order => order.refundStatus === 'processing' && (order.instanceIds?.includes(instance.id) || order.refundPlan?.instanceIds?.includes(instance.id)))) {
    conflict('实例开通或退款正在处理，请等待完成后再删除');
  }
  if (instance.deletionLocked === true && !forceDelete) throw fail(409, 'VM_DELETION_LOCKED', '虚拟机已锁定，请先解除销毁保护或选择强制删除');
  if (!forceDelete && !forcePendingChanges && (instance.pendingBillingChange || instance.pendingNetworkChange)) {
    throw fail(409, 'INSTANCE_BUSY', '仍有需要核对的配置变更，暂不能销毁');
  }
}

async function cleanupAdminInstanceResources(c, instance, purgeBackups = true) {
  c.vncBroker?.revokeInstance(instance.id);
  const rules = c.store.read().natRules.filter(rule => rule.instanceId === instance.id);
  for (const rule of rules) await removeNatMapping(c.store, target => createIkuaiClient(target, c.vault), rule);
  if (purgeBackups) {
    const cleanup = await cleanupInstanceBackups({ store: c.store, vault: c.vault, directPve: c.directPve }, instance.id, { reason: 'admin_delete_vm', lockHeld: true });
    if (cleanup.errors.length) throw fail(502, 'BACKUP_CLEANUP_FAILED', cleanup.errors.map(item => item.message).join('；').slice(0, 1000));
  }
  await c.store.persist?.();
}

function finalizeAdminInstanceDeletion(db, instanceId, { removeRecord = false, forceDelete = false } = {}) {
  const row = get(db, 'instances', instanceId);
  cancelPendingInstanceOperations(db, row.id);
  Object.assign(row, { status: 'deleted', deletedAt: row.deletedAt || now(), lifecycleAction: '', lifecycleActionAt: '',
    lifecycleError: '', autoRenew: false, autoTrafficPurchase: false, updatedAt: now() });
  delete row.pendingBillingChange;
  delete row.pendingNetworkChange;
  if (forceDelete) row.deletionLocked = false;
  if (removeRecord) row.recordRemovedAt ||= now();
  for (const request of [...db.transfers, ...db.ipChanges]) {
    if (request.instanceId === row.id && request.status === 'pending') Object.assign(request, { status: 'cancelled', processedAt: now() });
  }
  returnInstanceStock(db, row);
  db.natRules = db.natRules.filter(rule => rule.instanceId !== row.id);
  db.instanceSnapshots = db.instanceSnapshots.filter(snapshot => snapshot.instanceId !== row.id);
  releaseAddressesForInstance(db, row.id);
}

async function destroyAdminPveVm(c, { nodeId, vmid, purgeBackups = true, templateOnly = false, forcePendingChanges = false, forceDelete = false, removeRecord = false, expectedInstanceId = null }) {
  c = { ...c, db: c.store.read() };
  if (c.db.asyncJobs.some(job => job.type === VM_CREATE_JOB && job.targetId === nodeId
      && job.payload?.vmid === vmid && ['pending', 'running'].includes(job.status))) {
    conflict('虚拟机正在创建，请等待任务结束');
  }
  if (c.db.asyncJobs.some(job => job.type === 'provision_instance' && job.status === 'running'
    && (job.payload?.nodeId || 'direct') === nodeId && job.payload?.cloneTemplateVmid === vmid)) {
    throw fail(409, 'PVE_TEMPLATE_IN_USE', '正在使用该模板开通实例，请稍后删除');
  }
  const infraEntry = (c.db.infraVms || []).find((row) => String(row.vmid) === vmid && (row.nodeId || 'direct') === nodeId);
  if (infraEntry && c.db.websites?.some(site => site.gatewayId === infraEntry.id)) conflict('请先清理网关上的网站');
  if (infraEntry && infraEntry.protected !== false && !c.body?.forceInfra) {
    throw fail(409, 'INFRA_VM_PROTECTED', `虚拟机 #${vmid} 已认领为基础设施（${infraEntry.name || infraEntry.role}），受销毁保护；如需删除请先解除基础设施认领`);
  }
  const node = nodeId !== 'direct' ? (c.db.computeNodes || []).find((row) => row.id === nodeId) : null;
  if (nodeId !== 'direct' && !node) notFound();
  const driver = node ? createNodeDriver(node, c.vault) : c.directPve;
  if (!driver) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', 'PVE 驱动未配置');
  const linkedInst = (c.db.instances || []).find((row) =>
    row.status !== 'deleted' &&
    String(row.pve?.vmid) === vmid &&
    (row.pve?.nodeId === nodeId || (!row.pve?.nodeId && row.pve?.node === (node?.pve?.nodeName || driver.nodeName)))
  );
  if (expectedInstanceId !== null && linkedInst?.id !== expectedInstanceId) conflict('实例关联虚拟机已变更，请刷新后重试');
  const destroy = async () => {
    const creationJobs = c.store.read().asyncJobs.filter(job => job.type === VM_CREATE_JOB && job.targetId === nodeId
      && job.payload?.vmid === vmid && job.reservedIpIds?.length);
    const creationConfig = creationJobs.length ? await driver.config?.(vmid).catch(() => null) : null;
    const matchingJobs = new Set(creationJobs.filter(job => {
      const identity = job.payload.assignment?.identity;
      return identity && matchesVmIdentity(creationConfig, identity);
    }).map(job => job.id));
    let vmExists = true;
    if (linkedInst) {
      const current = get(c.store.read(), 'instances', linkedInst.id);
      if (current.status === 'deleted') return { nodeId, vmid, deleted: true, instanceId: linkedInst.id };
      checkAdminInstanceDeletion(c.store.read(), current, { forceDelete, forcePendingChanges });
      vmExists = Boolean(await verifyVmBinding(c.store.read(), current, driver, { allowMissing: forceDelete }));
      if (!vmExists) await driver.confirmVmAbsent?.(vmid);
    }
    if (templateOnly) {
      if (linkedInst || infraEntry) {
        throw fail(409, 'PVE_TEMPLATE_IN_USE', `#${vmid} 已关联实例或基础设施，无法从模板管理删除`);
      }
      const vm = (await driver.listVms()).find(row => String(row.vmid) === vmid);
      if (!vm) throw fail(404, 'PVE_TEMPLATE_NOT_FOUND', `该节点上找不到模板 #${vmid}，请刷新列表`);
      if (!vm.template) throw fail(409, 'PVE_VM_NOT_TEMPLATE', `#${vmid} 当前不是模板，请刷新列表`);
    }
    if (linkedInst) {
      await cleanupAdminInstanceResources(c, linkedInst, purgeBackups);
    }
    const st = templateOnly || !vmExists ? null : await driver.status?.(vmid).catch(() => null);
    if (st?.status === 'running' && typeof driver.stop === 'function') {
      await driver.stop(vmid);
      let next;
      for (let i = 0; i < 20; i += 1) {
        next = await driver.status?.(vmid);
        if (next?.status === 'stopped') break;
        await new Promise(r => setTimeout(r, 500));
      }
      if (next?.status !== 'stopped') throw fail(409, 'PVE_STOP_NOT_CONFIRMED', '无法确认虚拟机已关机，已阻止销毁');
    }
    if (vmExists) {
      if (typeof driver.destroy !== 'function') throw fail(503, 'PVE_DESTROY_UNSUPPORTED', '当前驱动不支持销毁虚拟机');
      await driver.destroy(vmid, { removeProtection: true });
    }

    c.write((db) => {
      for (const job of db.asyncJobs) {
        if (matchingJobs.has(job.id)) {
          releaseAdminVmAddresses(db, job, { cooldown: true });
        }
      }
      if (db.unmanagedVmRescue) delete db.unmanagedVmRescue[`${nodeId}:${vmid}`];
      if (infraEntry) {
        removeInfraVm(db, infraEntry);
        const address = db.ipAddresses.find(row => row.id === infraEntry.gatewayNetwork?.addressId);
        if (address?.gatewayReservation && address.status === 'reserved') {
          releaseGatewayAddress(db, address);
        }
      }
      const nodeRow = node && (db.computeNodes || []).find(row => row.id === node.id);
      clearTemplateCacheForVm(db, nodeId, vmid);
      if (removeNodeTemplateBindings(nodeRow?.pve, vmid)) nodeRow.updatedAt = now();
      if (templateOnly && node) {
        for (const product of db.products || []) {
          if (product.nodeId !== node.id) continue;
          let bindingsChanged = false;
          for (const [alias, target] of Object.entries(product.pveImageSources || {})) {
            const source = String(target).trim().toLowerCase();
            if (source === `template:${vmid}` || source === vmid) {
              delete product.pveImageSources[alias];
              bindingsChanged = true;
            }
          }
          if (String(product.pveTemplateVmid || '') === vmid) {
            product.pveTemplateVmid = '';
            bindingsChanged = true;
          }
          if (bindingsChanged) {
            product.revision = (product.revision || 0) + 1;
            product.updatedAt = now();
          }
        }
      }
      if (linkedInst) {
        finalizeAdminInstanceDeletion(db, linkedInst.id, { removeRecord, forceDelete });
        log(db, c.user, `管理员${forceDelete ? '强制' : ''}销毁虚拟机 ${nodeId}/${vmid}（同步释放关联实例 #${linkedInst.id}、NAT 与 IP）`, { instanceId: linkedInst.id });
      } else if (templateOnly) {
        log(db, c.user, `管理员删除节点模板 ${nodeId}/${vmid}`);
      } else if (infraEntry) {
        log(db, c.user, `管理员销毁基础设施虚拟机 ${nodeId}/${vmid}（同步解除认领 #${infraEntry.id}）`);
      } else {
        log(db, c.user, `管理员销毁未认领虚拟机 ${nodeId}/${vmid}`);
      }
    });

    return { nodeId, vmid, deleted: true, instanceId: linkedInst?.id || null };
  };
  return linkedInst ? withInstanceLock(c.store, linkedInst.id, destroy, { includePending: !forceDelete }) : destroy();
}

addRoute('DELETE', '/admin/pve/vms/:nodeId/:vmid', 'admin', '路径 nodeId, vmid，查询 templateOnly=1 可选 → { nodeId, vmid, deleted, instanceId }', async c => {
  const nodeId = text(c.params.nodeId, 'nodeId', 1, 64);
  const vmid = String(c.params.vmid || '');
  if (!/^[1-9]\d{2,8}$/.test(vmid)) invalid('vmid');
  return withRawVmLock(c.store, nodeId, vmid, () => destroyAdminPveVm(c, { nodeId, vmid,
    templateOnly: c.url.searchParams.get('templateOnly') === '1', forcePendingChanges: c.url.searchParams.get('forcePendingChanges') === '1' }));
});

addRoute('POST', '/admin/pve/vms/batch-delete', 'admin', '{ targets: [{ nodeId, vmid }] } → { count, results }', async c => {
  const targets = Array.isArray(c.body?.targets) ? c.body.targets.filter((t) => t && t.nodeId && /^[1-9]\d{2,8}$/.test(String(t.vmid || ''))) : [];
  if (!targets.length || targets.length > 50) invalid('targets');
  const results = [];
  for (const t of targets) {
    try {
      const nodeId = String(t.nodeId), vmid = String(t.vmid);
      const res = await withRawVmLock(c.store, nodeId, vmid, () => destroyAdminPveVm(c, { nodeId, vmid }));
      results.push({ ok: true, ...res });
    } catch (err) {
      results.push({ ok: false, nodeId: t.nodeId, vmid: String(t.vmid), code: err.code, error: err.message });
    }
  }
  return { count: results.filter((r) => r.ok).length, results };
});


const infraVmView = (db, row) => ({ ...row, syncToNode: db.computeNodes.some(node => infraVmLink(node, row)) });
addRoute('GET', '/admin/infra-vms', 'admin', '无 → InfraVm[]', c => c.db.infraVms.map(row => infraVmView(c.db, row)));
addRoute('GET', '/admin/infra-vms/:id', 'admin', '路径 id → InfraVm', c => infraVmView(c.db, get(c.db, 'infraVms', c.params.id)));
addRoute('PATCH', '/admin/infra-vms/:id', 'admin', '{ name?, role?, managementIp?, managementUrl?, boundNodeId?, notes?, protected?, syncToNode? } → InfraVm', c => {
  const row = get(c.db, 'infraVms', c.params.id);
  return withRawVmLock(c.store, row.nodeId || 'direct', String(row.vmid), () => c.write(db => {
    const infra = get(db, 'infraVms', c.params.id);
    const next = infraClaimFields(c.body, infra);
    syncInfraClaim(db, { ...infra, ...next }, infra);
    const { syncToNode, ...fields } = next;
    Object.assign(infra, fields, { updatedAt: now() });
    log(db, c.user, `编辑基础设施认领资料 #${infra.id}`);
    return infraVmView(db, infra);
  }));
});
addRoute('DELETE', '/admin/infra-vms/:id', 'admin', '路径 id → { deleted: true }', c => {
  const row = (c.db.infraVms || []).find(item => item.id === Number(c.params.id));
  if (!row) notFound();
  return withRawVmLock(c.store, row.nodeId || 'direct', String(row.vmid), () => c.write(db => {
    if (!db.infraVms.some(item => item.id === row.id)) notFound();
    removeInfraVm(db, row);
    log(db, c.user, `解除基础设施认领 #${row.id} (${row.nodeId}/${row.vmid} · ${row.name})`);
    return { id: row.id, deleted: true };
  }));
});

addRoute('GET', '/admin/pve/claim-options', 'admin', '?nodeId=&vmid= → { ikuaiConfigured, ikuaiMode, addresses, dnatRules, detectedSpecs }', async c => {
  const nodeId = text(c.url.searchParams.get('nodeId') || '', 'nodeId', 0, 64);
  const vmid = text(c.url.searchParams.get('vmid') || '', 'vmid', 0, 20);
  const node = nodeId && nodeId !== 'direct' ? (c.db.computeNodes || []).find((row) => row.id === nodeId) : null;
  const driver = node ? createNodeDriver(node, c.vault) : (nodeId === 'direct' ? c.directPve : null);
  let detectedSpecs = null;
  if (driver && /^[1-9]\d{1,8}$/.test(vmid)) {
    try {
      const [vmList, vmConfig] = await Promise.all([
        driver.listVms?.().catch(() => []) || [],
        driver.config?.(vmid).catch(() => null) || null,
      ]);
      const summary = vmList.find((row) => String(row.vmid) === vmid) || {};
      if (vmConfig || summary.vmid) {
        detectedSpecs = extractPveVmSpecs(vmConfig || {}, summary);
        detectedSpecs.networkMode = detectedPveNetworkMode(detectedSpecs, node && resolveNodeNetwork(c.db, node.id, 'nat').bridge);
      }
    } catch { /* ignore */ }
  }
  const detached = detachedInstanceForVm(c.db, nodeId || 'direct', vmid, driver?.nodeName);
  const reclaiming = Boolean(detached);
  if (detached && detectedSpecs) {
    const ipv4 = detached.ipv4 || (isIP(detached.ip) === 4 ? detached.ip : '');
    if (ipv4) {
      if (detached.networkMode === 'dedicated') detectedSpecs.publicIpv4 = ipv4;
      else detectedSpecs.ip = ipv4;
    }
    if (detached.ipv6) detectedSpecs.ipv6 = detached.ipv6;
    detectedSpecs.networkMode = detached.networkMode || detectedSpecs.networkMode;
  }
  if (!node) return { ikuaiConfigured: false, ikuaiMode: 'none', addresses: [], dnatRules: [], detectedSpecs, reclaiming };
  const client = createIkuaiClient(node, c.vault);
  let addresses = [];
  let dnatRules = [];
  let error = '';
  try {
    const [usage, rules] = await Promise.all([
      client.getNetworkAddressUsage().catch(() => ({ addresses: [] })),
      client.getDnatRules().catch(() => []),
    ]);
    addresses = usage.addresses || [];
    const registered = new Set(c.db.natRules.filter(rule => c.db.computeNodes.some(target => target.id === rule.nodeId && sameNatRouter(node, target)))
      .map(rule => Number(rule.ikuaiRuleId)));
    dnatRules = (rules || []).filter(rule => !registered.has(Number(rule.id)));
  } catch (err) {
    error = err.message;
  }
  return {
    nodeId: node.id,
    ikuaiConfigured: Boolean(node.ikuai?.mode && node.ikuai.mode !== 'mock' ? client.configured : true),
    ikuaiMode: node.ikuai?.mode || 'mock',
    publicHost: node.ikuai?.publicHost || '',
    wanInterface: node.ikuai?.wanInterface || 'wan1',
    addresses,
    dnatRules,
    detectedSpecs,
    reclaiming,
    error,
  };
});
// 管理地址列表：用空格、逗号或换行分隔，最多 20 个，IPv4 和 IPv6 均可。
function parseManagementIps(value) {
  const raw = Array.isArray(value) ? value.join(' ') : String(value ?? '');
  if (raw.length > 500) invalid('managementIp');
  const list = [...new Set(raw.split(/[\s,]+/).filter(Boolean))];
  if (list.length > 20) throw fail(400, 'MANAGEMENT_IP_TOO_MANY', '管理地址最多填写 20 个');
  if (list.some(address => !isIP(address))) throw fail(400, 'MANAGEMENT_IP_INVALID', '管理地址须为有效的 IPv4 或 IPv6 地址，多个地址用空格、逗号或换行分隔');
  return list.join(' ');
}

function infraClaimFields(body, defaults = {}) {
  const role = choose(body.role ?? defaults.role ?? 'ikuai', 'role', ['ikuai', 'router', 'gateway', 'dns', 'storage', 'monitor', 'control', 'other']);
  const boundNodeId = text(body.boundNodeId ?? defaults.boundNodeId ?? '', 'boundNodeId', 0, 64);
  const rawUrl = text(body.managementUrl ?? defaults.managementUrl ?? '', 'managementUrl', 0, 300);
  let managementUrl;
  try { managementUrl = normalizeIkuaiEndpoint(rawUrl); }
  catch { invalid('managementUrl', '管理入口须为有效的 HTTP(S) 地址'); }
  for (const key of ['protected', 'syncToNode']) {
    if (Object.hasOwn(body, key) && typeof body[key] !== 'boolean') invalid(key);
  }
  return {
    role, boundNodeId, managementUrl,
    name: text(body.name ?? defaults.name, 'name', 1, 120),
    managementIp: parseManagementIps(body.managementIp ?? body.ip ?? defaults.managementIp),
    notes: text(body.notes ?? defaults.notes ?? '', 'notes', 0, 500),
    protected: body.protected ?? defaults.protected ?? true,
    syncToNode: body.syncToNode,
  };
}

function syncInfraClaim(db, next, previous) {
  const node = next.boundNodeId && db.computeNodes.find(row => row.id === next.boundNodeId);
  if (next.boundNodeId && !node && next.boundNodeId !== previous?.boundNodeId) invalid('boundNodeId');
  const wasLinked = previous && db.computeNodes.some(row => infraVmLink(row, previous));
  const sync = next.syncToNode ?? wasLinked;
  const target = sync && next.role === 'ikuai' && node;
  if (next.syncToNode === true && !target) invalid('syncToNode');
  if (target) {
    const existingLink = target.ikuai?.infraVmId;
    if ((existingLink && String(existingLink) !== String(next.id))
      || db.infraVms.some(row => row.id !== next.id && infraVmLink(target, row))) {
      conflict('所选节点已关联其他爱快基础设施', 'boundNodeId');
    }
    const fallbackIp = next.managementIp.split(' ')[0];
    const previousIp = previous?.managementIp?.split(' ')[0];
    let previousUrl = '';
    try { previousUrl = normalizeIkuaiEndpoint(previous?.managementUrl); } catch { /* Retain legacy node endpoints unless explicitly changed. */ }
    const oldEndpoint = previousUrl || (previousIp && normalizeIkuaiEndpoint(previousIp));
    target.ikuai ||= {};
    const canReplaceFallback = !target.ikuai.endpoint || (infraVmLink(target, previous || next) && target.ikuai.endpoint === oldEndpoint);
    if (next.managementUrl) {
      if (!previous || previous.boundNodeId !== next.boundNodeId || !wasLinked
        || next.managementUrl !== previousUrl || !target.ikuai.endpoint) target.ikuai.endpoint = next.managementUrl;
    } else if (canReplaceFallback && fallbackIp) target.ikuai.endpoint = normalizeIkuaiEndpoint(fallbackIp);
    Object.assign(target.ikuai, { infraVmId: next.id, vmid: next.vmid });
    target.updatedAt = now();
  }
  if (previous) unlinkInfraVm(db, previous, target?.id);
}

function claimAddressEntries(db, nodeId, addressesByPool, reusableInstanceId) {
  const entries = (db.ipAddresses || []).filter(row => row.nodeId === nodeId && row.ip
    && addressesByPool.get(row.poolType) === canonicalIpAddress(row.ip));
  if (entries.some(entry => isAdminVmAddressReserved(db, entry.id))) {
    conflict('地址已被虚拟机创建任务预留');
  }
  const reusable = row => reusableInstanceId != null && row.instanceId === reusableInstanceId;
  if (entries.some(row => row.gatewayReservation || (row.websiteGatewayId && !reusable(row)))) conflict('网站网关正在使用该地址');
  const occupied = entries.find(row => !reusable(row)
    && (row.instanceId != null || row.orderId != null || row.status === 'allocated'));
  if (occupied) conflict(`IP 地址 ${occupied.ip} 已关联其他订单或实例`);
  return entries.filter(row => reusable(row) || ['available', 'reserved', 'cooldown'].includes(row.status));
}
addRoute('POST', '/admin/pve/claim', 'admin', '{ claimType?: instance|infra, nodeId?, vmid, userId?, productId?, currentPassword?, expiryMode?: fixed|unlimited, months?, deletionLocked?, ikuaiRuleIds?, role?, managementIp?, managementUrl?, boundNodeId?, syncToNode?, ... } → { instance?, order?, natRule?, natRules?, natJobId?, infra? }', async c => {
  const vmid = String(c.body.vmid || '');
  if (!/^[1-9]\d{2,8}$/.test(vmid)) invalid('vmid');
  return withRawVmLock(c.store, String(c.body.nodeId || 'direct'), vmid, () => claimAdminVm(c, vmid));
});
async function claimAdminVm(c, vmid) {
  const claimType = choose(c.body.claimType || 'instance', 'claimType', ['instance', 'infra']);
  const node = c.body.nodeId && c.body.nodeId !== 'direct' ? (c.db.computeNodes || []).find((row) => row.id === c.body.nodeId) : null;
  if (c.body.nodeId && c.body.nodeId !== 'direct' && !node) notFound();
  const driver = node ? createNodeDriver(node, c.vault) : c.directPve;
  if (!driver || typeof driver.listVms !== 'function') throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', 'PVE 驱动未配置');
  const vm = (await driver.listVms()).find((row) => String(row.vmid) === vmid);
  if (!vm) notFound();
  const vmConfig = typeof driver.config === 'function' ? await driver.config(vmid).catch(() => null) : null;
  const detected = extractPveVmSpecs(vmConfig || {}, vm);
  const nodeId = node?.id || 'direct';
  const detached = detachedInstanceForVm(c.db, nodeId, vmid, vm.node || driver.nodeName);
  if (c.db.unmanagedVmRescue?.[`${nodeId}:${vmid}`]) conflict('此虚拟机有救援恢复记录，请先退出救援模式再认领');
  const identityLine = detached?.pve?.identity ? vmIdentityDescription(detached.pve.identity) : '';
  const descriptionLines = String(vmConfig?.description || '').split(/\r?\n/);
  const detachedIdentityMatches = Boolean(identityLine && descriptionLines.includes(identityLine)
    && !descriptionLines.some(line => /^idc-(?:instance|infrastructure):/.test(line) && line !== identityLine));
  if (detached && !detachedIdentityMatches) {
    throw fail(409, 'VM_IDENTITY_MISMATCH', '无法核对已撤销归属的虚拟机身份，请检查 PVE 后再重新认领');
  }
  if (!detachedIdentityMatches && (identityLine || descriptionLines.some(line => /^idc-(?:instance|infrastructure):/.test(line)))) {
    throw fail(409, 'PVE_VM_ALREADY_IDENTIFIED', '此虚拟机已有平台身份标记，不能重复认领');
  }

  if ((c.db.instances || []).some((row) => row.status !== 'deleted' && row.status !== 'unclaimed' && String(row.pve?.vmid) === vmid && (row.pve?.nodeId === nodeId || (!row.pve?.nodeId && row.pve?.node === (vm.node || driver.nodeName))))) {
    conflict('该虚拟机已绑定平台实例');
  }
  if ((c.db.infraVms || []).some((row) => String(row.vmid) === vmid && (row.nodeId || 'direct') === nodeId)) {
    conflict('该虚拟机已认领为基础设施');
  }

  if (claimType === 'infra') {
    if (detached) conflict('该虚拟机曾撤销用户归属，请先按业务实例重新认领');
    const { syncToNode, ...fields } = infraClaimFields(c.body, {
      name: vm.name || `${c.body.role || 'ikuai'}-${vmid}`, boundNodeId: node?.id,
      managementIp: [detected.ip, detected.ipv6].filter(Boolean).join(' '),
    });
    const infraRow = c.write((db) => {
      db.infraVms ||= [];
      const row = addRow(db, 'infraVms', {
        nodeId,
        pveNode: vm.node || driver.nodeName || 'pve',
        vmid,
        ...fields,
        cpus: detected.cpus || Number(vm.cpus || 1),
        memoryGB: detected.memoryGB || 1,
        diskGB: detected.diskGB || 10,
        bridge: detected.bridge || '',
        claimedBy: c.user.id,
      });
      syncInfraClaim(db, { ...row, syncToNode });
      log(db, c.user, `认领 PVE 虚拟机 ${nodeId}/${vmid} 为基础设施：${row.name} (${row.role})`);
      return infraVmView(db, row);
    });
    return { claimType: 'infra', infra: infraRow };
  }

  const user = get(c.db, 'users', integer(c.body.userId, 'userId', 1));
  if (!['customer', 'admin'].includes(user.role)) invalid('userId');
  const productId = c.body.productId == null ? 0 : integer(c.body.productId, 'productId', 0);
  const product = productId ? get(c.db, 'products', productId) : { id: 0, name: '独立管理虚拟机',
    kind: 'cloud', region: '', family: 'KVM', cpu: 1, memory: 1, disk: 10, bandwidth: 0, traffic: 0, monthlyPrice: 0, images: [] };
  if (product.catalogDeletedAt) notFound();
  if (product.kind !== 'cloud') conflict('仅云服务器商品可认领 PVE 虚拟机');
  const currentPassword = c.body.currentPassword ?? '';
  if (typeof currentPassword !== 'string' || currentPassword.length > 1024) invalid('currentPassword');
  if (currentPassword && !c.vault) throw fail(503, 'VAULT_UNAVAILABLE', '暂时无法安全保存登录密码');
  const encryptedPassword = currentPassword ? c.vault.encrypt(currentPassword) : '';
  if (c.body.deletionLocked != null && typeof c.body.deletionLocked !== 'boolean') invalid('deletionLocked');

  const expiryMode = choose(c.body.expiryMode ?? (productId ? 'fixed' : 'unlimited'), 'expiryMode', ['fixed', 'unlimited']);
  const months = expiryMode === 'fixed' ? integer(c.body.months ?? 1, 'months', 1, 36) : 0;
  const detectedMode = detectedPveNetworkMode(detected, node && resolveNodeNetwork(c.db, node.id, 'nat').bridge);
  const networkMode = choose(c.body.networkMode || detached?.networkMode || detectedMode || product.networkMode || 'nat', 'networkMode', ['nat', 'dedicated']);
  const ip = text(c.body.ip || detached?.ipv4 || detached?.ip || '', 'ip', 0, 45);
  if (ip && !isIP(ip)) invalid('ip');
  if (networkMode === 'dedicated' && isIP(ip) === 4 && !isPublicIpv4(ip)) invalid('ip');
  const ipv6 = text(c.body.ipv6 || detached?.ipv6 || (isIP(ip) === 6 ? ip : detected.ipv6) || '', 'ipv6', 0, 80);
  if (ipv6 && isIP(ipv6) !== 6) invalid('ipv6');
  if (detached && (detached.networkMode && networkMode !== detached.networkMode
    || (detached.ipv4 || isIP(detached.ip) === 4) && canonicalIpAddress(ip) !== canonicalIpAddress(detached.ipv4 || detached.ip)
    || detached.ipv6 && canonicalIpAddress(ipv6) !== canonicalIpAddress(detached.ipv6))) {
    conflict('重新认领须保留原网络模式与地址，请在认领后修改网络配置');
  }
  const ipv4Nic = networkMode === 'dedicated'
    ? detected.nics.find(nic => nic.ip && nic.ip === detected.publicIpv4) : detected;
  const gateway = text(c.body.gateway ?? ipv4Nic?.gateway ?? '', 'gateway', 0, 45);
  if (gateway && !isIP(gateway)) invalid('gateway');
  const prefix = c.body.prefix != null && c.body.prefix !== '' ? integer(Number(c.body.prefix), 'prefix', 1, 32) : (ipv4Nic?.prefix || 24);

  const actualCpu = c.body.cpu != null && c.body.cpu !== '' ? integer(Number(c.body.cpu), 'cpu', 1, 1024) : (detected.cpus || product.cpu);
  const actualMemory = c.body.memory != null && c.body.memory !== '' ? integer(Number(c.body.memory), 'memory', 1, 1048576) : (detected.memoryGB || product.memory);
  const actualDisk = c.body.disk != null && c.body.disk !== '' ? integer(Number(c.body.disk), 'disk', 1, 1048576) : (detected.diskGB || product.disk);
  const actualBandwidth = c.body.bandwidth != null && c.body.bandwidth !== ''
    ? integer(Number(c.body.bandwidth), 'bandwidth', 1, 1000000)
    : (detached?.spec?.bandwidth ?? detected.bandwidthMbps ?? product.bandwidth);
  const actualTraffic = c.body.traffic != null && c.body.traffic !== '' ? integer(Number(c.body.traffic), 'traffic', 0, 100000000) : Number(product.traffic || 0);
  const actualMonthlyPrice = !productId ? 0 : c.body.monthlyPrice != null && c.body.monthlyPrice !== ''
    ? integer(Number(c.body.monthlyPrice), 'monthlyPrice', 0) : product.monthlyPrice;
  const actualImage = text(c.body.image ?? '', 'image', 0, 80) || detached?.image || product.images?.[0] || '';
  const claimMaxNat = optionalLimit(c.body.maxNatRules, 'maxNatRules');
  const claimMaxWebsites = optionalLimit(c.body.maxWebsites, 'maxWebsites');
  const claimMaxSnaps = optionalLimit(c.body.maxSnapshots, 'maxSnapshots');
  const claimMaxBackups = optionalLimit(c.body.maxBackups, 'maxBackups');

  const vmPatch = {};
  if (c.body.applyPveBandwidth && vmConfig && actualBandwidth > 0) {
    Object.assign(vmPatch, pvePlanBandwidthPatch(vmConfig, actualBandwidth));
  }

  const ikuaiAction = choose(c.body.ikuaiAction || 'none', 'ikuaiAction', ['none', 'bind_existing', 'create_nat']);
  const deliveredAt = now();
  let resolvedIp = networkMode === 'nat'
    ? ((isIP(ip) === 4 ? ip : '') || detected.ip || '')
    : ((isIP(ip) === 4 ? ip : '') || detected.publicIpv4);
  let importedRules = [];
  if (ikuaiAction === 'bind_existing') {
    if (!node || networkMode !== 'nat') invalid('ikuaiAction');
    const { ikuaiRuleIds, ikuaiRuleId } = c.body;
    const ids = ikuaiRuleIds === undefined && ['number', 'string'].includes(typeof ikuaiRuleId)
      ? [Number(ikuaiRuleId)] : ikuaiRuleIds;
    if (!Array.isArray(ids) || !ids.length) invalid('ikuaiRuleIds');
    const selectedIds = [...new Set(ids.map(id => integer(id, 'ikuaiRuleIds', 1, Number.MAX_SAFE_INTEGER)))];
    const client = createIkuaiClient(node, c.vault);
    const byId = new Map((await client.getDnatRules()).map(rule => [rule.id, rule]));
    const selected = selectedIds.map(id => byId.get(id));
    if (selected.some(rule => !rule)) throw fail(404, 'IKUAI_RULE_NOT_FOUND', '未在爱快中找到指定 NAT 规则');
    resolvedIp ||= selected[0].lanAddr;
    if (isIP(resolvedIp) !== 4 || selected.some(rule => rule.lanAddr !== resolvedIp)) {
      invalid('ikuaiRuleIds', '所选 DNAT 规则必须指向同一个实例 IPv4');
    }
    const configuredInterface = node.ikuai?.wanInterface || 'wan1';
    const configuredIp = node.ikuai?.publicHost;
    const configuredIpFor = rule => rule.interfaceName === configuredInterface && isIP(configuredIp) === 4 ? configuredIp : '';
    const wanInterfaces = selected.some(rule => !configuredIpFor(rule)) ? await client.getWanInterfaces().catch(() => []) : [];
    importedRules = selected.map(rule => {
      const publicIp = configuredIpFor(rule) || wanInterfaces.find(wan => wan.name === rule.interfaceName)?.publicAddress;
      if (!publicIp) throw fail(409, 'PUBLIC_IP_UNAVAILABLE', '无法获取所选 DNAT 规则的 WAN 公网 IPv4');
      return normalizeImportedDnat(rule, node, publicIp);
    });
  }
  const checkExistingNatBindings = db => {
    if (!importedRules.length) return;
    const selected = new Set(importedRules.map(rule => rule.ikuaiRuleId));
    const routerNodes = new Set(db.computeNodes.filter(target => sameNatRouter(node, target)).map(target => target.id));
    if (db.natRules.some(rule => routerNodes.has(rule.nodeId) && selected.has(Number(rule.ikuaiRuleId)))) {
      conflict('所选 DNAT 规则已在平台登记', 'ikuaiRuleIds');
    }
    const existing = db.natRules.filter(rule => routerNodes.has(rule.nodeId));
    for (const rule of importedRules) {
      if (existing.some(row => row.wanInterface === rule.wanInterface && natRulesOverlap(row, rule))) {
        conflict('该节点公网端口已存在', 'ikuaiRuleIds');
      }
      existing.push(rule);
    }
  };
  const retainedNatRules = detached ? c.db.natRules.filter(rule => rule.instanceId === detached.id) : [];
  let natInput = null;
  if (ikuaiAction === 'create_nat') {
    if (!node || networkMode !== 'nat' || isIP(resolvedIp) !== 4) {
      throw fail(400, 'NAT_ADDRESS_INVALID', '映射地址必须使用该节点的 NAT 公网入口和当前实例的 NAT IPv4');
    }
    natInput = {
      privateIp: resolvedIp,
      privatePort: integer(c.body.privatePort ?? 22, 'privatePort', 1, 65535),
      ...(c.body.publicPort != null && c.body.publicPort !== '' ? { publicPort: integer(c.body.publicPort, 'publicPort', 1, 65535) } : {}),
      protocol: choose(c.body.protocol ?? 'tcp', 'protocol', ['tcp', 'udp', 'tcp+udp']),
    };
  }
  const network = node ? resolveNodeNetwork(c.db, node.id, networkMode) : { bridge: detected.bridge || 'vmbr0', vlanTag: detected.vlanTag, type: 'linux-bridge' };
  const effectiveBridge = detected.bridge || network.bridge;
  const claimedProduct = {
    ...structuredClone(product),
    networkMode,
    cpu: actualCpu,
    memory: actualMemory,
    disk: actualDisk,
    bandwidth: actualBandwidth,
    traffic: actualTraffic,
    monthlyPrice: actualMonthlyPrice,
    addonPrices: { ...(product.addonPrices || {}),
      dataDisk: c.body.dataDiskUnitPrice == null ? Number(product.addonPrices?.dataDisk || 0)
        : integer(c.body.dataDiskUnitPrice, 'dataDiskUnitPrice', 0, 100000000) },
  };
  const instanceName = text(c.body.name || vm.name || product.name, 'name', 1, 120);
  if (vm.template || Number(vmConfig?.template)) throw fail(409, 'PVE_TEMPLATE_IN_USE', '模板不能认领为普通实例');
  const instanceIdentity = vmConfig && typeof driver.configure === 'function' ? (detached?.pve?.identity || secret(16)) : '';
  if (typeof driver.config === 'function' && !instanceIdentity) throw fail(409, 'PVE_VM_IDENTITY_UNVERIFIABLE', '无法核对或写入虚拟机身份');
  const addressesByPool = new Map([
    [networkMode === 'nat' ? 'nat' : 'public', resolvedIp], ['ipv6', canonicalIpAddress(ipv6)],
  ]);
  if (node) {
    const state = c.store.read();
    checkExistingNatBindings(state);
    claimAddressEntries(state, nodeId, addressesByPool, detached?.id);
  }
  const writeVmConfig = instanceIdentity && (!detachedIdentityMatches || Object.keys(vmPatch).length);
  if (writeVmConfig) {
    vmPatch.description = appendVmIdentity(vmConfig, vmIdentityDescription(instanceIdentity));
    await driver.configure(vmid, { ...vmPatch, digest: vmConfig.digest || undefined });
  }
  const recordClaim = db => {
    if (productId && get(db, 'products', productId).catalogDeletedAt) notFound();
    if (db.instances.some(row => row.status !== 'deleted' && row.status !== 'unclaimed' && row.pve?.nodeId === nodeId && String(row.pve?.vmid) === vmid)
        || db.infraVms.some(row => row.nodeId === nodeId && String(row.vmid) === vmid)) conflict('该虚拟机已关联其他记录');
    checkExistingNatBindings(db);
    const poolEntries = node ? claimAddressEntries(db, nodeId, addressesByPool, detached?.id) : [];
    const order = productId ? addRow(db, 'orders', {
      userId: user.id, type: '人工订单', status: 'fulfilled', productId: product.id, product: structuredClone(claimedProduct),
      months, quantity: 1, total: 0, payment: '人工', image: actualImage, instanceIds: [], hostname: vm.name || '', nodeId: nodeId === 'direct' ? null : nodeId,
      deliveryMode: 'pve', createdAt: deliveredAt,
    }) : null;
    const sshRule = [...retainedNatRules, ...importedRules].find(rule => rule.automaticSsh);
    const sshEndpoint = networkMode === 'dedicated'
      ? (resolvedIp ? `${resolvedIp}:22` : ipv6 ? `[${ipv6}]:22` : '')
      : sshRule ? `${sshRule.publicIp}:${sshRule.publicPort}` : '';
    const instance = addRow(db, 'instances', {
      userId: user.id, orderId: order?.id ?? null, productId, product: structuredClone(claimedProduct), node: nodeId,
      driverType: 'pve', provisionMode: 'pve', externalId: vmid, name: instanceName,
      kind: 'cloud', region: product.region, image: actualImage, monthlyPrice: actualMonthlyPrice, autoRenew: false,
      expiresAt: months ? new Date(Date.parse(deliveredAt) + months * MONTH).toISOString() : '',
      deletionLocked: c.body.deletionLocked === true || detached?.deletionLocked === true,
      status: vm.status === 'running' ? 'active' : 'stopped', ip: resolvedIp || ipv6, ipv4: resolvedIp,
      ...(resolvedIp ? { ipv4Addresses: [...new Set([resolvedIp, ...(detached?.ipv4Addresses || [])])] } : {}),
      ...(ipv6 ? { ipv6, ipv6Addresses: [...new Set([ipv6, ...(detached?.ipv6Addresses || [])])] } : {}),
      ...(detected.nics.length ? { networkNics: detected.nics, dualNic: detected.nics.length > 1, bridge1: detected.bridge1 } : {}),
      initialUser: detected.cloudUser || 'root',
      ...(encryptedPassword ? { initialPasswordEnc: encryptedPassword } : {}),
      ...(claimMaxNat !== null ? { maxNatRules: claimMaxNat } : {}),
      ...(claimMaxWebsites !== null ? { maxWebsites: claimMaxWebsites } : {}),
      ...(claimMaxSnaps !== null ? { maxSnapshots: claimMaxSnaps } : {}),
      ...(claimMaxBackups !== null ? { maxBackups: claimMaxBackups } : {}),
      networkMode, bridge: effectiveBridge,
      ...(sshEndpoint ? { sshEndpoint } : {}),
      ...(detected.dataDiskGB > 0 || detached?.options?.dataDisk > 0 ? { options: { dataDisk: detected.dataDiskGB || detached.options.dataDisk, ipv4: resolvedIp ? 1 : 0, ipv6: ipv6 ? 1 : 0, securityGroup: false, discountCode: '' } } : {}),
      ...(detached?.ipv6RemovedAt ? { ipv6RemovedAt: detached.ipv6RemovedAt } : {}),
      networkProfile: {
        bridge: effectiveBridge, vlanTag: detected.vlanTag ?? network.vlanTag, type: network.type, mode: networkMode,
        prefix, gateway,
        ...(detected.bridge1 ? { bridge1: detected.bridge1 } : {}),
        ...(ipv6 ? { ipv6Prefix: detected.ipv6Prefix, ipv6Gateway: detected.ipv6Gateway } : {}),
      },
      spec: { cpu: actualCpu, memory: actualMemory, disk: actualDisk, bandwidth: actualBandwidth },
      serviceStartedAt: deliveredAt, trafficLimitBytes: actualTraffic * 1024 ** 3,
      trafficResetAt: new Date(Date.parse(deliveredAt) + MONTH).toISOString(),
      pve: { node: vm.node || driver.nodeName || 'pve', nodeId, vmid, ...(instanceIdentity ? { identity: instanceIdentity } : {}),
        ...((detected.dataDiskSlot || detached?.pve?.dataDiskSlot) && { dataDiskSlot: detected.dataDiskSlot || detached.pve.dataDiskSlot }), name: vm.name || `VM ${vmid}`, cpus: actualCpu,
        maxmem: actualMemory * 1024 ** 3, maxdisk: actualDisk * 1024 ** 3, checkedAt: deliveredAt },
    });
    if (order) order.instanceIds = [instance.id];
    for (const entry of poolEntries) {
      Object.assign(entry, { status: 'allocated', instanceId: instance.id, orderId: order?.id ?? null, cooldownUntil: '', updatedAt: deliveredAt });
    }
    if (detached) {
      const previous = get(db, 'instances', detached.id);
      const group = db.groups.find(row => row.id === previous.securityGroupId);
      if (group) {
        const copy = addRow(db, 'groups', { userId: user.id, name: group.name, description: group.description || '', rules: structuredClone(group.rules || []) });
        instance.securityGroupId = copy.id;
        instance.options = { ...(instance.options || {}), securityGroup: true, securityGroupId: copy.id };
      }
      delete previous.pve;
      delete previous.externalId;
      delete previous.initialPasswordEnc;
      delete previous.securityGroupId;
      instance.stockOriginInstanceId = previous.stockOriginInstanceId || previous.id;
      for (const entry of db.ipAddresses) {
        if (entry.instanceId === previous.id) Object.assign(entry, { instanceId: instance.id, orderId: order?.id ?? null, updatedAt: deliveredAt });
      }
      for (const rows of [db.natRules, db.instanceSnapshots, db.instanceBackups]) {
        for (const row of rows || []) if (row.instanceId === detached.id) Object.assign(row, { instanceId: instance.id, userId: user.id });
      }
    }
    db.natRules.push(...importedRules.map(rule => ({ ...rule, instanceId: instance.id, userId: user.id })));
    const natRules = db.natRules.filter(rule => rule.instanceId === instance.id);
    const claimLog = { instanceId: instance.id, ...(order && { orderId: order.id }) };
    log(db, c.user, `认领 PVE 虚拟机 ${nodeId}/${vmid} → 实例 #${instance.id}（归属 ${user.name} #${user.id}）`, claimLog);
    if (user.id !== c.user.id) log(db, user, `平台已认领 PVE 虚拟机 ${vmid} 并交付实例 #${instance.id}`, { ...claimLog, customerCopy: true });
    const natJob = natInput && queueInstanceNat(db, instance, node, natInput, natInput.protocol !== 'udp' && natInput.privatePort === 22);
    return { instance, order, natRules, natJob };
  };
  let createdResult;
  try {
    createdResult = c.write(recordClaim);
  } catch (error) {
    if (!writeVmConfig) throw error;
    // An order can reserve an IP while the PVE config update is in flight.
    try {
      const live = await driver.config(vmid);
      if (matchesVmIdentity(live, instanceIdentity)) {
        const revert = Object.fromEntries(Object.keys(vmPatch)
          .filter(key => key !== 'description' && live[key] === vmPatch[key]).map(key => [key, vmConfig[key]]));
        const description = live.description === vmPatch.description ? vmConfig.description || ''
          : String(live.description).split(/\r?\n/).filter(line => line !== vmIdentityDescription(instanceIdentity)).join('\n');
        await driver.configure(vmid, { ...revert, ...(description ? { description } : { delete: 'description' }), digest: live.digest || undefined });
      }
    } catch {
      throw fail(502, 'PVE_CLAIM_ROLLBACK_FAILED', '认领未完成，且无法恢复 PVE 配置，请核对虚拟机身份标记后重试');
    }
    throw error;
  }
  const { instance, order, natRules, natJob } = createdResult;
  const claimInstance = ({ initialPasswordEnc, stockOriginInstanceId, ...record }) => record;
  if (!natJob) return { instance: claimInstance(instance), order, natRule: natRules[0] ?? null, natRules };
  await runJobs(c.store, {
    [NAT_SYNC_JOB]: job => syncInstanceNat(c.store, target => createIkuaiClient(target, c.vault), job,
      target => createNodeDriver(target, c.vault)),
  }, { matches: job => job.id === natJob.id, limit: 1 });
  const latest = c.store.read();
  const natRule = latest.natRules.find(row => row.natJobId === natJob.id) ?? null;
  return { instance: claimInstance(latest.instances.find(row => row.id === instance.id) || instance), order,
    natRule, natRules: latest.natRules.filter(row => row.instanceId === instance.id),
    natJobId: natJob.id };
}
function validatePveOrder(order) {
  if (order.type !== '新订单' || order.product.kind !== 'cloud') conflict('仅云服务器新订单支持 PVE 交付');
}
function fulfillOrder(db, row, actor, email) {
  const p = row.product;
  const deliveredAt = now();
  const expiresAt = new Date(Date.parse(deliveredAt) + row.months * MONTH).toISOString();
  const customer = get(db, 'users', row.userId);
  row.instanceIds = Array.from({ length: row.quantity }, (_, i) => {
    const instance = addRow(db, 'instances', {
      userId: row.userId, orderId: row.id, productId: p.id, product: p,
      name: row.hostname ? row.hostname + (row.quantity > 1 ? `-${i + 1}` : '') : p.name,
      kind: p.kind, region: p.region, image: row.image, monthlyPrice: p.monthlyPrice, autoRenew: row.autoRenew,
      options: row.options ?? null, expiresAt, status: 'active', ip: '',
      serviceStartedAt: deliveredAt, trafficLimitBytes: Number(p.traffic || 0) * 1024 ** 3,
      trafficResetAt: new Date(Date.parse(deliveredAt) + MONTH).toISOString(),
    });
    const related = { instanceId: instance.id, orderId: row.id, actorId: actor.id };
    log(db, customer, `实例 #${instance.id} 已登记交付`, related);
    return instance.id;
  });
  row.status = 'fulfilled';
  if (db.orderCredentials) delete db.orderCredentials[row.id];
  const emailJob = enqueueEmail(db, email, { type: 'instance_opened', eventId: row.id, userId: row.userId, orderId: row.id });
  log(db, actor, `处理订单 #${row.id}：fulfill`, { orderId: row.id, ...(emailJob ? { emailJobId: emailJob.id } : {}) });
  return row;
}
addRoute('POST', '/admin/orders/:id/pve-provision', 'admin', '{ nodeId?, importFrom?, ipconfig0? } → { order, jobs }', async c => {
  const order = get(c.db, 'orders', c.params.id);
  if (order.createdByAdmin) {
    adminCheckoutOwner(c.db, c.user, order.userId);
    if (c.body.importFrom !== undefined || c.body.ipconfig0 !== undefined) conflict('管理员开通订单需沿用原开通配置');
  }
  if (isLegacyUpstreamOrder(c.db, order)) conflict('历史上游订单已停止在线开通');
  validatePveOrder(order);
  if (order.status === 'fulfilled' && order.deliveryMode === 'pve') {
    return { order: publicOrder(order, true), jobs: (c.db.asyncJobs || []).filter((job) => job.targetType === 'order' && job.targetId === String(order.id) && job.type === 'provision_instance') };
  }
  if (!['pending', 'provisioning'].includes(order.status)) conflict('订单已处理');
  const addonError = legacyDdosRefundError(order);
  if (addonError) throw addonError;
  const activeJobs = activeProvisionJobs(c.db, order.id);
  if (activeJobs.length) return { order: publicOrder(order, true), jobs: activeJobs };
  const pinnedNode = (order.createdByAdmin || orderHasProvisionResources(order))
    && (order.provisionNodeId || order.provisionResources?.find(resource => resource?.nodeId)?.nodeId);
  if (pinnedNode && c.body.nodeId && c.body.nodeId !== pinnedNode) conflict('订单已有节点资源，需在原节点继续开通');
  const wanted = pinnedNode || c.body.nodeId || order.provisionNodeId || order.product.nodeId || order.nodeId;
  const node = wanted === 'direct' && !c.body.nodeId ? null : resolveProvisionNode(c.db, order, wanted);
  if ((c.body.nodeId || (wanted && wanted !== 'direct')) && !node) conflict('指定的计算节点不存在或已停用');
  const driver = node ? createNodeDriver(node, c.vault) : c.directPve;
  if (!driver) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '请先配置节点 PVE 凭据，或配置 PVE_ENDPOINT 与 PVE_API_TOKEN/PVE_PASSWORD');
  const product = order.product || get(c.db, 'products', order.productId);
  const bandwidthError = nodeBandwidthError(node, product.bandwidth);
  if (bandwidthError) throw bandwidthError;
  const previous = (c.db.asyncJobs || []).find(job => isProvisionJob(job) && job.type === 'provision_instance'
    && Number(job.targetId) === order.id && (job.payload?.nodeId || '') === (node?.id || ''));
  const pinned = order.templateSelection || previous?.payload?.template;
  if (pinned?.nodeScope && !matchesTemplateNodeScope(node, pinned.nodeScope, order.createdAt)) {
    throw fail(409, 'PVE_PROVISION_NODE_CHANGED', '订单的模板与当前节点连接不匹配，请核对订单和节点');
  }
  const source = resolveDeliveryTemplate(c.db, { image: order.image, product, node, pinned, pinnedAt: order.createdAt,
    overrideImportFrom: c.body.importFrom ?? previous?.payload?.importFrom });
  const importFrom = source.importFrom;
  if (!hasDeliverySource(source)) throw fail(503, 'PVE_SOURCE_NOT_CONFIGURED', '所选系统没有可用模板，请检查节点 SSH 和模板目录');
  const quantity = Math.max(1, Number(order.quantity || 1));
  if (quantity > 10) conflict('单次 PVE 自动开通最多 10 台');
  const indexes = Array.from({ length: quantity }, (_, index) => index).filter(index => !order.instanceIds?.[index] && !order.provisionResources?.[index]?.instanceId);
  if (!indexes.length) conflict('订单的虚拟机已全部交付，请核对订单状态');
  if (indexes.some(index => provisionResourceNeedsReview(order.provisionResources?.[index]))) throw pveProvisionNeedsReview();
  const remaining = indexes.length;
  if (node && !canFitNode(c.db, node.id, { cpu: product.cpu * remaining, memoryMB: Number(product.memory || 1) * 1024 * remaining, diskGB: product.disk * remaining, dataDiskGB: Number(order.options?.dataDisk || 0) * remaining }, { excludeOrderId: order.id })) {
    throw fail(409, 'NODE_CAPACITY_INSUFFICIENT', '节点容量不足');
  }
  const result = c.write(db => {
    const current = get(db, 'orders', order.id);
    const jobs = addPveProvisionJobs(db, current, {
      actorId: c.user.id, nodeId: node?.id || '', indexes, importFrom, remoteTemplate: source.remoteTemplate,
      bindingAlias: source.bindingAlias, nodeScope: templateNodeScope(node),
      ipconfig0: c.body.ipconfig0 ?? previous?.payload?.ipconfig0,
    });
    return { order: publicOrder(current, true), jobs };
  });
  queueMicrotask(() => wakeJobWorkers(c.store));
  return result;
});
addRoute('POST', '/admin/orders/:id/deployment-failure', 'admin', '{} → Order', c => c.write(db => {
  const order = get(db, 'orders', c.params.id);
  if (order.createdByAdmin) conflict('管理员开通订单由开通任务记录部署失败');
  if (order.type !== '新订单' || order.status !== 'pending') conflict('仅待交付新订单可登记部署失败');
  if (!order.deploymentFailedAt) {
    order.deploymentFailedAt = now();
    const emailJob = enqueueEmail(db, c.email, { type: 'deployment_failed', eventId: order.id, userId: order.userId, orderId: order.id, operatorCopy: true });
    log(db, c.user, `登记订单 #${order.id} 部署失败`, { orderId: order.id, ...(emailJob ? { emailJobId: emailJob.id } : {}) });
  }
  return publicOrder(order, true);
}));
addRoute('POST', '/admin/orders/:id/decision', 'admin', '{ action: fulfill|refund|cancel } → Order', c => c.write(db => {
  const row = get(db, 'orders', c.params.id), action = choose(c.body.action, 'action', ['fulfill', 'refund', 'cancel']);
  if (row.createdByAdmin) {
    adminCheckoutOwner(db, c.user, row.userId, { existingOrder: true });
    if (action !== 'cancel') conflict('管理员开通订单仅支持取消');
    if (row.status === 'cancelled') return publicOrder(row, true);
    if (!canReleasePaidOrder(db, row)) conflict('订单已有节点资源记录，请先核对开通结果');
    const product = refundableProduct(db, row);
    if (!product) conflict('无法恢复商品库存，请核对当前商品和资源库存');
    returnUnpaidOrderStock(product, row);
    Object.assign(row, { status: 'cancelled', cancelledAt: now(), provisionStatus: 'cancelled', provisionError: '', provisionErrorCode: '' });
    if (db.orderCredentials) delete db.orderCredentials[row.id];
    log(db, c.user, `取消管理员开通订单 #${row.id}`, { orderId: row.id });
    return publicOrder(row, true);
  }
  if (action === 'cancel') invalid('action');
  const target = action === 'fulfill' ? 'fulfilled' : 'refunded';
  if (row.type !== '新订单') conflict('仅支持新订单');
  if (row.status === target) return publicOrder(row, true);
  if (row.status !== 'pending' && !(action === 'refund' && row.status === 'provisioning')) conflict('订单已处理');
  if (!canReleasePaidOrder(db, row)) {
    conflict('订单已有节点资源记录，请先核对开通结果');
  }
  if (action === 'fulfill') {
    const addonError = legacyDdosRefundError(row);
    if (addonError) throw addonError;
    if (isLegacyUpstreamOrder(db, row)) conflict('历史上游订单已停止在线开通');
    if (db.orderCredentials?.[row.id] || Number(row.options?.dataDisk) > 0) conflict('此订单含自定义登录密码或附加数据盘，请选择 PVE 自动开通以应用配置');
    return publicOrder(fulfillOrder(db, row, c.user, c.email), true);
  }
  refundPaidOrder(db, row, c.user);
  return publicOrder(row, true);
}));
addRoute('POST', '/admin/orders/:id/manual-ddos-refund', 'admin', '{ amount, note, requestId } → { order, transaction }', c => c.write(db => {
  const row = get(db, 'orders', c.params.id);
  const amount = integer(c.body.amount, 'amount', 1, 1000000000);
  const note = text(c.body.note ?? '', 'note', 1, 200);
  const owner = get(db, 'users', row.userId);
  if (!canManageUserVmOwner(c.user, owner)) forbidden();
  const requestId = text(c.body.requestId, 'requestId', 12, 100);
  const key = `legacy-ddos-refund:${row.id}:${requestId}`;
  const payload = JSON.stringify([row.id, amount, note]);
  const prior = db.idempotency.find(item => item.userId === c.user.id && item.key === key);
  if (prior) {
    if (prior.payload !== payload) conflict('请求编号已用于其他退款');
    return { order: publicOrder(get(db, 'orders', row.id), true), transaction: get(db, 'transactions', prior.transactionId) };
  }
  if (!canRefundLegacyDdos(db, row, c.user)) conflict('此订单不符合历史防护费用人工退款条件');
  const limit = legacyDdosRefundLimit(row);
  if (amount > limit) conflict(`退款金额超过当前可人工退款上限 ￥${(limit / 100).toFixed(2)}`);
  const transaction = money(db, owner, amount, '退款', note, row.id, c.user.id);
  row.refundedAmount = Number(row.refundedAmount || 0) + amount;
  row.legacyDdosRefundedAmount = Number(row.legacyDdosRefundedAmount || 0) + amount;
  row.refundedAt = now();
  row.updatedAt = now();
  db.idempotency.push({ userId: c.user.id, key, payload, transactionId: transaction.id });
  log(db, c.user, `历史防护费用人工退款：订单 #${row.id}，￥${(amount / 100).toFixed(2)}`, {
    orderId: row.id, userId: owner.id, transactionId: transaction.id,
  });
  return { order: publicOrder(row, true), transaction };
}));
function matchesHardwareConfig(config, desired) {
  const network = value => String(value || '').split(',').filter(Boolean).sort().join(',');
  return Object.entries(desired).every(([key, value]) => value == null ? config[key] == null : key.startsWith('net')
    ? network(config[key]) === network(value)
    : Number(config[key]) === Number(value));
}

function matchesHardwareDisk(config, order, plan, vmid) {
  const target = String(config[plan.disk] || '');
  if (order.requestedSystemDiskGB) {
    const disk = pveVmDisks(config).find(item => item.system);
    return disk?.slot === plan.disk && disk.sizeGB === order.requestedSystemDiskGB
      && Boolean(plan.volume) && pveDiskParts(target).volume === plan.volume;
  }
  if (!/^scsi[0-9]+$/.test(plan.disk) || /media=cdrom|:cloudinit/.test(target)) return false;
  const volume = pveDiskParts(target).volume;
  const size = target.match(/(?:^|,)size=([0-9.]+)([MGT])(?:,|$)/);
  if (!size || !volume) return false;
  const gigabytes = Number(size[1]) * { M: 1 / 1024, G: 1, T: 1024 }[size[2]];
  const newNativeVolume = Boolean(plan.storage && volume.startsWith(plan.storage + ':')
    && volume.split(/[:/]/).at(-1)?.startsWith('vm-' + String(vmid) + '-'));
  return gigabytes === order.requestedDataDiskGB && (plan.volume ? volume === plan.volume : newNativeVolume);
}

addRoute('POST', '/admin/orders/:id/reconcile-hardware', 'admin', '{ confirmed: true } → Order', async c => {
  if (c.body.confirmed !== true) invalid('confirmed');
  const requested = get(c.db, 'orders', c.params.id);
  if (requested.type !== '升降级订单' || requested.instanceIds?.length !== 1) conflict('订单不支持节点核对');
  const instanceId = requested.instanceIds[0];
  return withInstanceLock(c.store, instanceId, async () => {
    c.db = c.store.read();
    const order = get(c.db, 'orders', requested.id);
    const instance = instanceForActor(c.db, instanceId, c.user);
    assertUserVmRole(c.user, get(c.db, 'users', instance.userId));
    if (order.status === 'fulfilled') return publicOrder(order, true);
    if (instance.userId !== order.userId || instance.pendingBillingChange?.orderId !== order.id
      || order.status !== 'provisioning' || !order.hardwareVerification) conflict('订单缺少可自动核对的节点变更记录');
    const driver = instanceDriverFor(c, instance);
    if (typeof driver?.config !== 'function') conflict('无法读取节点配置');
    const plan = order.hardwareVerification;
    const newUpgrade = !plan.disk && Boolean(order.upgradeBaseline);
    const boundConfig = await verifyVmBinding(c.db, instance, driver);
    let confirmedPower;
    if (newUpgrade) {
      if (boundConfig.lock || !plan.config) conflict('节点尚未确认目标配置，请继续核对订单');
      const needsApply = !matchesHardwareConfig(boundConfig, plan.config);
      // Resume an interrupted paid change only when the editable fields still match the saved pre-change configuration.
      if (needsApply && (!plan.previousConfig || !matchesHardwareConfig(boundConfig, plan.previousConfig)
        || typeof driver.configure !== 'function')) conflict('节点尚未确认目标配置，请继续核对订单');
      try {
        if (needsApply) await applyUpgradeHardware(c, instance, driver, plan);
        confirmedPower = await confirmUpgradeHardware(c, instance, driver, plan);
      } catch (error) { await recordPendingHardwareError(c, order.id, error); }
    } else {
      const config = typeof driver.currentConfig === 'function' ? await driver.currentConfig(instance.pve.vmid) : boundConfig;
      const diskIoLimits = plan.disk && !order.requestedSystemDiskGB && instanceDiskIoLimits(instance);
      if (diskIoLimits && !diskIoConfigMatches({ [plan.disk.disk]: config?.[plan.disk.disk] }, diskIoLimits)) {
        conflict('数据盘 I/O 限制尚未与实例策略一致，请在节点核对后再结算');
      }
      if (!config || config.lock || boundConfig?.lock || (instance.pve.identity && !matchesVmIdentity(config, instance.pve.identity))
        || !(plan.disk ? matchesHardwareDisk(config, order, plan.disk, instance.pve.vmid)
          : plan.config && matchesHardwareConfig(config, plan.config))) conflict('节点尚未确认目标配置，请继续核对订单');
    }
    return c.write(db => {
      const row = get(db, 'instances', instanceId);
      const pending = get(db, 'orders', order.id);
      if (confirmedPower && !row.lifecycleAction && ['active', 'running', 'stopped'].includes(row.status)) row.status = confirmedPower;
      if (plan.disk) settleDiskChange(db, row, pending, plan.disk, c.user);
      else settleUpgrade(db, row, pending, c.user);
      log(db, c.user, '使用节点实际配置确认订单 #' + pending.id, { orderId: pending.id, instanceId });
      return publicOrder(pending, true);
    });
  });
});
function resourceLimitsInstanceActive(instance) {
  return ['active', 'running', 'stopped'].includes(instance.status) && !instance.lifecycleAction
    && !instance.pendingBillingChange && !instance.pendingNetworkChange;
}

addRoute('GET', '/admin/instances', 'admin', '无 → AdminInstance[]', c => {
  const allocatedInstanceIds = new Set(c.db.ipAddresses.filter(isAllocatedIpv6).map(row => row.instanceId));
  return c.db.instances.filter(instance => !instance.recordRemovedAt && instance.status !== 'unclaimed').map(instance => {
    const node = instanceNodeFor(c.db, instance);
    const owner = c.db.users.find(user => user.id === instance.userId);
    const canManage = Boolean(owner && canManageUserVmOwner(c.user, owner));
    const { initialPasswordEnc, ...record } = instance;
    return {
      ...record, hasInitialPassword: Boolean(initialPasswordEnc),
      canEditClaim: canEditVmClaim(c.db, instance, c.user, owner),
      resourceLimitsTarget: instanceResourceLimitsTarget(c, instance, node),
      diskIoAvailable: canManage && diskIoAvailable(c, instance, node),
      canRemoveIpv6: canRemoveInstanceIpv6(c.db, instance, c.user, allocatedInstanceIds),
      canRemoveRecord: canManage && instance.status === 'deleted',
      canDestroy: canManage && instance.status !== 'deleted' && (Boolean(instance.pve?.vmid) || !isLegacyUpstreamInstance(instance)),
      ownerName: owner?.name ?? '',
      effectiveLimits: {
        maxNatRules: resolveNatRuleLimit(instance, node, c.db),
        maxWebsites: resolveWebsiteLimit(instance, node, c.db),
        maxSnapshots: resolveSnapshotLimit(node, instance, c.db),
        maxBackups: resolveBackupLimit(node, instance, c.db),
      },
    };
  });
});
const adminInstanceFields = '{ name?, remark?, ip?, maxNatRules?, maxWebsites?, maxSnapshots?, maxBackups?, deletionLocked?, extendDays?, claim?: { productId?, expiryMode?, expiresAt?, monthlyPrice?, traffic?, dataDiskUnitPrice?, image?, initialUser?, currentPassword? } } → Instance';
addRoute('GET', '/admin/instances/:id', 'admin', '路径 id → AdminInstance', c => {
  const instance = get(c.db, 'instances', c.params.id);
  if (instance.recordRemovedAt) notFound();
  const owner = get(c.db, 'users', instance.userId);
  assertUserVmRole(c.user, owner);
  return adminInstanceEditView(c, c.db, instance);
});
addRoute('PATCH', '/admin/instances/:id', 'admin', adminInstanceFields, updateAdminInstance);
addRoute('POST', '/admin/instances/:id/destroy', 'admin', '{ force?: boolean } → { id, deleted, instanceId, vmid? }', async c => {
  if (c.body.force !== undefined && typeof c.body.force !== 'boolean') invalid('force');
  const forceDelete = c.body.force === true;
  const instance = get(c.store.read(), 'instances', c.params.id);
  assertUserVmRole(c.user, get(c.store.read(), 'users', instance.userId));
  if (instance.status === 'unclaimed') notFound();
  if (instance.status !== 'deleted' && instance.pve?.vmid) {
    const node = instanceNodeFor(c.store.read(), instance);
    const nodeId = node?.id || instance.pve.nodeId || (c.directPve?.nodeName === instance.pve.node ? 'direct' : instance.node || 'direct');
    const vmid = String(instance.pve.vmid);
    if (!/^[1-9]\d{2,8}$/.test(vmid)) invalid('vmid');
    const result = await withRawVmLock(c.store, nodeId, vmid, () => destroyAdminPveVm(c, {
      nodeId, vmid, forceDelete, removeRecord: true, expectedInstanceId: instance.id,
    }));
    return { ...result, id: instance.id };
  }
  const remove = async () => {
    const current = get(c.store.read(), 'instances', instance.id);
    assertUserVmRole(c.user, get(c.store.read(), 'users', current.userId));
    if (current.status === 'deleted') {
      return c.write(db => {
        const row = get(db, 'instances', current.id);
        if (!row.recordRemovedAt) {
          row.recordRemovedAt = now();
          log(db, c.user, `从列表删除实例记录 #${row.id}`, { instanceId: row.id });
        }
        return { id: row.id, instanceId: row.id, deleted: true };
      });
    }
    checkAdminInstanceDeletion(c.store.read(), current, { forceDelete });
    if (current.pve?.vmid) conflict('实例关联虚拟机已变更，请刷新后重试');
    if (isLegacyUpstreamInstance(current)) conflict('请先核对上游实例的实际销毁结果');
    await cleanupAdminInstanceResources(c, current);
    c.write(db => {
      finalizeAdminInstanceDeletion(db, current.id, { removeRecord: true, forceDelete });
      log(db, c.user, `管理员${forceDelete ? '强制' : ''}删除实例 #${current.id} 并释放关联资源`, { instanceId: current.id });
    });
    return { id: current.id, instanceId: current.id, deleted: true };
  };
  return withInstanceLock(c.store, instance.id, remove, { includePending: !forceDelete });
});
addRoute('DELETE', '/admin/instances/:id', 'admin', '路径 id → { id }（移除已删除实例的列表记录）', c => c.write(db => {
  const instance = get(db, 'instances', c.params.id);
  assertUserVmRole(c.user, get(db, 'users', instance.userId));
  if (instance.status !== 'deleted') conflict('只能删除已销毁实例的记录');
  if (!instance.recordRemovedAt) {
    // Preserve the row for refunds, order history, and references from tickets and backups.
    instance.recordRemovedAt = now();
    log(db, c.user, `从列表删除实例记录 #${instance.id}`, { instanceId: instance.id });
  }
  return { id: instance.id };
}));
function instanceResourceLimitsTarget(c, instance, node = instanceNodeFor(c.db, instance)) {
  if (!isOperator(c.user) || !instance.pve?.vmid || !resourceLimitsInstanceActive(instance)) return '';
  const owner = c.db.users.find(user => user.id === instance.userId);
  if (!owner || !canManageUserVmOwner(c.user, owner)) return '';
  if (isNodeTemplateVm(node, instance.pve.vmid)) return '';
  if (node?.driverType === 'pve') return node.id;
  return !node && c.directPve?.setResourceLimits
    && (instance.pve.nodeId === 'direct' || !instance.pve.nodeId && c.directPve.nodeName === instance.pve.node) ? 'direct' : '';
}
function diskIoAvailable(c, instance, node = instanceNodeFor(c.db, instance)) {
  return Boolean(['active', 'running', 'stopped'].includes(instance.status) && !instance.lifecycleAction && instance.pve?.vmid
    && (node ? node.driverType === 'pve' : (!instance.pve.nodeId || instance.pve.nodeId === 'direct') && c.directPve?.setDiskIoLimits));
}
function adminDiskIoInstance(c) {
  const instance = get(c.db, 'instances', c.params.id);
  assertUserVmRole(c.user, get(c.db, 'users', instance.userId));
  return requireLiveInstance(instance);
}
function adminDiskIoDefault(c, instance) {
  const node = instanceNodeFor(c.db, instance);
  const product = c.db.products.find(row => row.id === instance.productId) || instance.product;
  const mode = instance.product?.networkMode || instance.networkMode;
  const nodeLimits = mode === 'dedicated' ? node?.pve?.dedicatedDiskIoLimits : node?.pve?.natDiskIoLimits;
  const source = product?.diskIoLimits != null ? 'product' : nodeLimits != null ? 'node' : 'preset';
  return { limits: instanceDiskIoDefault(node, instance, product) ?? UNLIMITED_DISK_IO, source };
}
addRoute('GET', '/admin/instances/:id/disk-io', 'admin', '路径 id → { limits, defaults, override, status, disks }', async c => {
  const instance = adminDiskIoInstance(c);
  const driver = instanceDriverFor(c, instance);
  if (!instance.pve?.vmid || !driver?.diskIoStatus) throw fail(409, 'DISK_IO_UNAVAILABLE', '该实例没有可设置磁盘 I/O 的节点');
  const config = await verifyVmBinding(c.db, instance, driver);
  const limits = instanceDiskIoLimits(instance);
  const defaults = adminDiskIoDefault(c, instance);
  return { limits, defaults: defaults.limits, override: instance.diskIoOverride ?? null,
    source: instance.diskIoOverride != null ? 'override' : defaults.source, name: instance.name,
    ...await driver.diskIoStatus(instance.pve.vmid, limits, config) };
});
addRoute('PATCH', '/admin/instances/:id/disk-io', 'admin', '{ limits: object|null } → { limits, status, disks }', async c => {
  if (!Object.hasOwn(c.body, 'limits')) invalid('limits');
  const override = normalizeDiskIoLimits(c.body.limits);
  const instance = adminDiskIoInstance(c);
  if (instance.pendingBillingChange || instance.pendingNetworkChange) conflict('实例有配置操作待核对');
  const driver = instanceDriverFor(c, instance);
  if (!instance.pve?.vmid || !driver?.setDiskIoLimits) throw fail(409, 'DISK_IO_UNAVAILABLE', '该实例没有可设置磁盘 I/O 的节点');
  const verifiedConfig = await verifyVmBinding(c.db, instance, driver);
  const limits = override ?? adminDiskIoDefault(c, instance).limits;
  const { nodeId, vmid, identity } = instance.pve;
  const result = await withRawVmLock(c.store, nodeId || instance.node || 'direct', String(vmid),
    () => driver.setDiskIoLimits(vmid, limits, { vmIdentity: identity, verifiedConfig }));
  c.write(db => {
    const row = get(db, 'instances', instance.id);
    Object.assign(row, { diskIoPolicy: limits, diskIoOverride: override, updatedAt: now() });
    const state = { applied: '已应用', pending: '待生效', unconfirmed: '待核对' }[result.status] || '待核对';
    log(db, c.user, `实例 #${row.id} 磁盘 I/O：读取 ${limits.readMiB || '不限'} / 写入 ${limits.writeMiB || '不限'} MiB/s；读取 ${limits.readIops || '不限'} / 写入 ${limits.writeIops || '不限'} IOPS（${state}）`, { instanceId: row.id });
  });
  return { limits, ...result };
});
const adminVmResourceLimitsRoute = '/admin/pve/vms/:nodeId/:vmid/resource-limits';
// 找到虚拟机所属的节点驱动，并确认它是一台可以修改的真实虚拟机（不是模板）。
// 按节点和虚拟机编号定位，因此尚未认领成实例的虚拟机也可以设置。
function isNodeTemplateVm(node, vmid) {
  const sources = [node?.pve?.defaultTemplateVmid, ...Object.values(node?.pve?.imageSources || {})];
  return sources.some(source => String(source ?? '').replace(/^template:/, '') === String(vmid));
}

async function adminVmResourceTarget(c) {
  const nodeId = text(c.params.nodeId, 'nodeId', 1, 64);
  const vmid = String(c.params.vmid || '');
  if (!/^[1-9]\d{2,8}$/.test(vmid)) invalid('vmid');
  const node = (c.db.computeNodes || []).find(row => row.id === nodeId);
  // 直连模式下的虚拟机不属于任何计算节点，节点编号为 direct，这时使用直连驱动。
  if (!node && nodeId !== 'direct') notFound();
  const driver = node ? createNodeDriver(node, c.vault) : c.directPve;
  const bindings = (c.db.instances || []).filter(row => row.status !== 'deleted' && String(row.pve?.vmid) === vmid);
  const instance = bindings.find(row => (row.pve.nodeId || row.node || 'direct') === nodeId)
    || bindings.find(row => !row.pve.nodeId && row.pve.node && row.pve.node === driver?.nodeName);
  if (instance?.userId != null) assertUserVmRole(c.user, get(c.db, 'users', instance.userId));
  if (!driver?.config || !driver?.setResourceLimits) throw fail(409, 'RESOURCE_LIMITS_UNSUPPORTED', '该节点不支持设置资源限制');
  const config = c.liveVmConfig || (instance ? await verifyVmBinding(c.db, instance, driver) : await driver.config(vmid));
  if (!config) notFound();
  if (Number(config.template) || isNodeTemplateVm(node, vmid)) throw fail(409, 'RESOURCE_LIMITS_TEMPLATE', '模板不能设置资源限制');
  return { nodeId, vmid, driver, config, instance: instance?.status === 'unclaimed' ? null : instance, node };
}

// 读取每块网卡各自的限速。创建时按 Mbps / 8 写入 rate，这里换算回 Mbps；未设限速的网卡为 0。
function resourceLimitsView(config) {
  const nics = pveBandwidthNicSlots(config).map(slot => ({ slot, bandwidthMbps: readPveNicBandwidth(config[slot]) }));
  return {
    nics,
    cpuUnits: Number(config?.cpuunits) || 100,
    // 未设置时 PVE 不返回这一项，按 0（不限）处理。
    cpuLimit: Number(config?.cpulimit || 0),
  };
}
function adminResourceLimitsView(db, { node, instance }, config) {
  const state = resourceLimitsView(config);
  if (instance && (instance.trafficThrottledAt || instance.trafficBandwidthRestore)) {
    const normalRates = trafficNicLimits({ ...instance, trafficUsedBytes: 0 }, state.nics.map(nic => nic.slot));
    state.nics = state.nics.map(nic => ({ ...nic, currentMbps: nic.bandwidthMbps, bandwidthMbps: normalRates[nic.slot] }));
  }
  const plan = instance?.product?.bandwidth ?? null;
  const product = db.products.find(row => row.id === instance?.productId);
  const order = instance?.orderId && db.orders.find(row => row.id === instance.orderId);
  const matchesProduct = instance?.productId && !instance.planBandwidthOverridden
    && (order?.product?.bandwidth ?? product?.bandwidth ?? instance.product?.bandwidth) === plan;
  const expectedNics = nicBandwidthLimits(plan, state.nics.map(nic => nic.slot));
  const defaultWeight = node?.pve?.vmPreferences?.cpuUnits;
  return {
    ...state,
    ...(instance && { planBandwidthMbps: plan, planRequired: Boolean(instance.productId) }),
    sources: {
      planBandwidth: matchesProduct ? 'product' : plan > 0 ? 'override' : 'unset',
      nics: Object.fromEntries(state.nics.map(nic => [nic.slot,
        plan > 0 && nic.bandwidthMbps === expectedNics[nic.slot] && !Object.hasOwn(instance?.nicBandwidthAllocation || {}, nic.slot) ? 'plan' : nic.bandwidthMbps > 0 || plan > 0 ? 'override' : 'default'])),
      cpuUnits: defaultWeight != null && state.cpuUnits === defaultWeight ? 'node'
        : config?.cpuunits != null ? 'override' : 'default',
      cpuLimit: state.cpuLimit > 0 ? 'override' : 'default',
    },
  };
}
addRoute('GET', adminVmResourceLimitsRoute, 'admin', '路径 nodeId, vmid → { nics, cpuUnits, cpuLimit, planBandwidthMbps? }', async c => {
  const target = await adminVmResourceTarget(c);
  return adminResourceLimitsView(c.db, target, target.config);
});
addRoute('PATCH', adminVmResourceLimitsRoute, 'admin', '{ nics?: [{ slot, bandwidthMbps }], bandwidthMbps?, planBandwidthMbps?, exceedPlan?, cpuUnits?, cpuLimit? } → { nics, cpuUnits, cpuLimit, planBandwidthMbps? }', async c => {
  const target = await adminVmResourceTarget(c);
  const { nodeId, vmid, driver, instance } = target;
  const body = c.body || {};
  const hasNicLimits = Object.hasOwn(body, 'nics');
  const hasPlan = Object.hasOwn(body, 'planBandwidthMbps');
  if (Object.hasOwn(body, 'exceedPlan') && typeof body.exceedPlan !== 'boolean') invalid('exceedPlan');
  if (!hasNicLimits && !hasPlan && !Object.hasOwn(body, 'bandwidthMbps') && !Object.hasOwn(body, 'cpuUnits') && !Object.hasOwn(body, 'cpuLimit')) invalid('limits');
  // 只提交其中一项时，另一项沿用当前值。
  const current = resourceLimitsView(target.config);
  // 每块网卡一个限速；也接受单个值，表示所有网卡设为该值。
  const planBandwidth = hasPlan ? integer(body.planBandwidthMbps, 'planBandwidthMbps', 1, 1000000) : null;
  if (hasPlan && !instance) invalid('planBandwidthMbps');
  const planChanged = hasPlan && planBandwidth !== Number(instance.product?.bandwidth || 0);
  if (planChanged) {
    if (!current.nics.length) conflict('未识别到可应用带宽上限的 PVE 网卡');
    if (planBandwidth > Number(instance.product?.bandwidth || 0)) {
      const error = nodeBandwidthError(instanceNodeFor(c.db, instance), planBandwidth);
      if (error) throw error;
    }
  }
  const nicLimits = planChanged ? nicBandwidthLimits(planBandwidth, current.nics.map(nic => nic.slot), instance.nicBandwidthAllocation) : {};
  if (hasNicLimits) {
    if (!Array.isArray(body.nics)) invalid('nics');
    const seen = new Set();
    for (const nic of body.nics) {
      if (!nic || typeof nic.slot !== 'string' || !/^net\d+$/.test(nic.slot)) invalid('nics');
      if (!current.nics.some(existing => existing.slot === nic.slot)) invalid('nics');
      if (typeof nic.bandwidthMbps !== 'number') invalid('bandwidthMbps');
      if (seen.has(nic.slot)) invalid('nics');
      seen.add(nic.slot);
      nicLimits[nic.slot] = nic.bandwidthMbps;
    }
    if (!body.nics.length) invalid('nics');
  } else if (Object.hasOwn(body, 'bandwidthMbps')) {
    if (typeof body.bandwidthMbps !== 'number') invalid('bandwidthMbps');
    const all = body.bandwidthMbps;
    for (const nic of current.nics) nicLimits[nic.slot] = all;
  }
  const cpuUnits = Object.hasOwn(body, 'cpuUnits') ? integer(body.cpuUnits, 'cpuUnits', 1, 10000) : null;
  // cpulimit 以核心为单位，允许小数（例如 1.5）。
  const cpuLimit = Object.hasOwn(body, 'cpuLimit') ? decimal(body.cpuLimit, 'cpuLimit', 0, 128) : null;
  if (Object.hasOwn(body, 'bandwidthMbps') && !hasNicLimits && !current.nics.length) throw fail(409, 'PVE_VM_NICS_NOT_FOUND', '虚拟机没有可设置带宽的网卡');
  const plan = planChanged ? planBandwidth : instance?.product?.bandwidth;
  const normal = instance && (instance.trafficThrottledAt || instance.trafficBandwidthRestore)
    ? trafficNicLimits({ ...instance, trafficUsedBytes: 0 }, current.nics.map(nic => nic.slot)) : {};
  const desiredAllocation = Object.fromEntries(current.nics.map(nic => [nic.slot, nicLimits[nic.slot] ?? normal[nic.slot] ?? nic.bandwidthMbps]));
  if (Object.keys(nicLimits).length) {
    if (instance?.productId && !(Number(plan) > 0)) {
      throw fail(409, 'PLAN_BANDWIDTH_NOT_CONFIGURED', '请先填写套餐带宽');
    }
    validateNicAllocation(desiredAllocation, plan, body.exceedPlan);
  }
  const applied = await driver.setResourceLimits(vmid, {
    ...(Object.keys(nicLimits).length ? { bandwidth: instance ? trafficNicLimits(instance, current.nics.map(nic => nic.slot), desiredAllocation, plan) : nicLimits } : {}),
    ...(cpuUnits === null ? {} : { cpuUnits }),
    ...(cpuLimit === null ? {} : { cpuLimit }),
  }, { vmIdentity: instance?.pve?.identity, includeConfig: true, expectedDigest: target.config.digest });
  const resultConfig = applied?.config || await driver.config(vmid);
  const result = resourceLimitsView(resultConfig);
  const saved = c.write(db => {
    const nics = result.nics.map(nic => `${nic.slot} ${nic.bandwidthMbps ? nic.bandwidthMbps + ' Mbps' : '不限'}`).join('，');
    const row = instance && db.instances.find(item => item.id === instance.id);
    if (row && planChanged) {
      row.product = { ...row.product, bandwidth: planBandwidth };
      row.spec = { ...row.spec, bandwidth: planBandwidth };
      row.planBandwidthOverridden = true;
      row.updatedAt = now();
      log(db, c.user, `实例 #${row.id} 设置套餐带宽 ${planBandwidth} Mbps`, { instanceId: row.id });
    }
    if (row && Object.keys(nicLimits).length) {
      const rates = desiredAllocation;
      if (Number(plan) > 0 && !nicAllocationProblem(rates, plan, { requirePositive: true })) {
        row.nicBandwidthAllocation = rates;
      } else delete row.nicBandwidthAllocation;
      if (trafficExhausted(row) || row.trafficThrottledAt) row.trafficBandwidthRestore = rates;
    }
    log(db, c.user, `虚拟机 ${nodeId} #${vmid} 设置带宽上限 ${nics}，CPU 权重 ${result.cpuUnits}，CPU 性能上限 ${result.cpuLimit ? result.cpuLimit + ' 核' : '不限'}${instance ? '（实例 #' + instance.id + '）' : ''}`);
    return adminResourceLimitsView(db, { ...target, instance: row }, resultConfig);
  });
  return saved;
});

function checkAdminExtension(instance) {
  if (!isUserVm(instance)) notFound();
  if (hasUnlimitedTerm(instance)) conflict('无限期实例无需延长有效期');
  const expiry = Date.parse(instance.expiresAt);
  if (!Number.isFinite(expiry)) conflict('实例到期时间无效，请先核对');
  const hasQueuedExpiryStop = instance.status === 'expired' && instance.lifecycleAction === 'stop' && !instance.lifecycleAttempts;
  if (!['active', 'running', 'stopped', 'suspended', 'expired'].includes(instance.status)
    || (instance.lifecycleAction && !hasQueuedExpiryStop) || instance.pendingBillingChange || instance.pendingNetworkChange) {
    conflict('实例有操作待处理，暂不能延长有效期');
  }
  return expiry;
}

async function updateAdminInstance(c) {
  const lookup = db => c.params.userId === undefined
    ? get(db, 'instances', c.params.id)
    : adminUserVm(db, c.params.userId, c.params.id, c.user);
  const current = lookup(c.db);
  if (current.status === 'unclaimed') {
    if (!current.pve?.vmid || c.params.userId !== undefined) notFound();
    if (Object.keys(c.body).length !== 1 || typeof c.body.deletionLocked !== 'boolean') invalid('deletionLocked');
    return c.write(db => {
      const instance = lookup(db);
      instance.deletionLocked = c.body.deletionLocked;
      instance.updatedAt = now();
      log(db, c.user, `未认领虚拟机 #${instance.pve.vmid} ${instance.deletionLocked ? '开启销毁保护' : '解除销毁保护'}`, { instanceId: instance.id });
      return { id: instance.id, deletionLocked: instance.deletionLocked };
    });
  }
  assertUserVmRole(c.user, get(c.db, 'users', current.userId));
  const claim = Object.hasOwn(c.body, 'claim') ? parseVmClaimEdit(c, current) : null;
  if (claim && Object.hasOwn(c.body, 'extendDays')) invalid('extendDays');
  const extendDays = Object.hasOwn(c.body, 'extendDays') ? integer(c.body.extendDays, 'extendDays', 1, 36500) : null;
  if (extendDays !== null) {
    checkAdminExtension(current);
  }
  const deletionLocked = Object.hasOwn(c.body, 'deletionLocked') ? c.body.deletionLocked : undefined;
  if (Object.hasOwn(c.body, 'deletionLocked')) {
    if (typeof deletionLocked !== 'boolean') invalid('deletionLocked');
    if (!current.pve?.vmid || current.status === 'deleted') notFound();
    if (deletionLocked && current.lifecycleAction === 'refund_destroy') conflict('退款正在处理，暂不能开启销毁保护');
  }
  const name = Object.hasOwn(c.body, 'name') ? text(c.body.name, 'name') : undefined;
  const remark = Object.hasOwn(c.body, 'remark') ? text(c.body.remark, 'remark', 0, 120) : undefined;
  let ip;
  if (Object.hasOwn(c.body, 'ip')) {
    ip = text(c.body.ip, 'ip', 0, 45);
    if (ip && !isIP(ip)) invalid('ip');
  }
  const quotaFields = [['maxNatRules', '端口映射上限'], ['maxWebsites', '网站数量上限'], ['maxSnapshots', '快照上限'], ['maxBackups', '备份上限']]
    .filter(([field]) => Object.hasOwn(c.body, field))
    .map(([field, label]) => [field, label, optionalLimit(c.body[field], field)]);
  if (Object.hasOwn(c.body, 'bandwidth')) invalid('bandwidth');
  return c.write(db => {
    const instance = lookup(db);
    const checkedQuotas = new Map(quotaFields.map(([field, , value]) => [field, value]));
    if (claim && claim.productId !== instance.productId) {
      for (const field of ['maxNatRules', 'maxWebsites', 'maxSnapshots', 'maxBackups']) {
        if (!checkedQuotas.has(field) && instance[field] == null) checkedQuotas.set(field, null);
      }
    }
    if ([...checkedQuotas.values()].includes(null)) {
      const node = instanceNodeFor(db, instance);
      const inherited = { ...instance, ...(claim && { productId: claim.productId, product: claim.product }),
        ...Object.fromEntries(checkedQuotas) };
      for (const [field, value] of checkedQuotas) {
        if (value !== null) continue;
        if (field === 'maxNatRules' && (instance.networkMode || instance.product?.networkMode) !== 'dedicated'
          && resolveNatRuleLimit(inherited, node, db) === null) {
          throw fail(409, 'NAT_LIMIT_NOT_CONFIGURED', '未配置 NAT 端口映射上限，请先在实例、商品或节点中设置');
        }
        if (field === 'maxSnapshots' && resolveSnapshotLimit(node, inherited, db) === null) {
          throw fail(409, 'SNAPSHOT_LIMIT_NOT_CONFIGURED', '未配置快照上限，请先在实例、商品或节点中设置');
        }
        if (field === 'maxBackups' && resolveBackupLimit(node, inherited, db) === null) {
          throw fail(409, 'BACKUP_LIMIT_NOT_CONFIGURED', '未配置备份上限，请先在实例、商品或节点中设置');
        }
      }
    }
    const changed = [];
    if (claim) {
      const { currentPassword, trafficChanged, ...fields } = claim;
      Object.assign(instance, fields);
      if (currentPassword) instance.initialPasswordEnc = c.vault.encrypt(currentPassword);
      if (trafficChanged) {
        const baseLimit = Number(instance.product.traffic) * 1024 ** 3;
        const addedBytes = Number(instance.autoTrafficAddedBytes || 0);
        instance.trafficLimitBytes = baseLimit > 0 ? baseLimit + addedBytes : 0;
        if (addedBytes > 0) instance.autoTrafficBaseLimitBytes = baseLimit;
        else delete instance.autoTrafficBaseLimitBytes;
        reconcileTrafficSuspension(instance);
      }
      if (!instance.productId || instance.expiresAt === '') instance.autoRenew = false;
      if (!instance.productId) instance.autoTrafficPurchase = false;
      if (instance.expiresAt !== current.expiresAt) {
        applyAdminExpiry(instance, instance.expiresAt);
      }
      changed.push('认领资料');
    }
    if (extendDays !== null) {
      const oldExpiry = checkAdminExtension(instance);
      const end = Math.max(oldExpiry, Date.now()) + extendDays * DAY;
      if (!Number.isFinite(new Date(end).getTime())) invalid('extendDays');
      const previousExpiry = instance.expiresAt;
      applyAdminExpiry(instance, new Date(end).toISOString());
      const description = `实例 #${instance.id} 手动延长 ${extendDays} 天，有效期从 ${previousExpiry} 延长至 ${instance.expiresAt}`;
      log(db, c.user, description, { instanceId: instance.id });
      if (instance.userId !== c.user.id) log(db, get(db, 'users', instance.userId), description, { instanceId: instance.id, customerCopy: true });
      instance.updatedAt = now();
    }
    if (deletionLocked !== undefined && deletionLocked !== (instance.deletionLocked === true)) {
      instance.deletionLocked = deletionLocked;
      changed.push(deletionLocked ? '开启销毁保护' : '解除销毁保护');
    }
    if (name !== undefined && name !== instance.name) { instance.name = name; changed.push('名称'); }
    if (remark !== undefined && remark !== (instance.remark || '')) { instance.remark = remark; changed.push('备注'); }
    if (ip !== undefined && ip !== instance.ip) { instance.ip = ip; changed.push('网络地址'); }
    for (const [field, label, nextMax] of quotaFields) {
      if (nextMax !== (instance[field] ?? null)) {
        if (nextMax === null) delete instance[field];
        else instance[field] = nextMax;
        changed.push(`${label}(${nextMax === null ? '继承' : nextMax === 0 ? '不限' : nextMax})`);
      }
    }
    if (!changed.length) return adminInstanceEditView(c, db, instance);
    instance.updatedAt = now();
    const description = `更新实例 #${instance.id} 配置：${changed.join('、')}`;
    log(db, c.user, description, { instanceId: instance.id });
    if (instance.userId !== c.user.id) log(db, get(db, 'users', instance.userId), description, { instanceId: instance.id, customerCopy: true });
    return adminInstanceEditView(c, db, instance);
  });
}

function applyAdminExpiry(instance, expiresAt) {
  Object.assign(instance, { expiresAt, adminExtendedUntil: expiresAt, expiryWarningAt: '', autoRenewError: '', autoRenewErrorAt: '' });
  if (instance.status !== 'expired') return;
  const trafficSuspended = instance.statusBeforeExpiry === 'suspended' && instance.suspendReason === 'traffic_limit';
  const stoppedForExpiry = instance.stoppedAt && (!instance.statusBeforeExpiry || Date.parse(instance.stoppedAt) >= Date.parse(instance.expiredAt));
  instance.status = trafficSuspended ? 'suspended' : stoppedForExpiry || instance.statusBeforeExpiry === 'stopped' ? 'stopped' : 'active';
  Object.assign(instance, { expiredAt: '', graceUntil: '', lifecycleAction: '', lifecycleActionAt: '', lifecycleError: '', lifecycleAttempts: 0 });
  delete instance.statusBeforeExpiry;
  reconcileTrafficSuspension(instance);
}

function adminInstanceEditView(c, db, instance) {
  const canEditClaim = canEditVmClaim(db, instance, c.user, db.users.find(row => row.id === instance.userId));
  if (c.params.userId !== undefined) return { ...customerInstance(instance), canEditClaim };
  const { initialPasswordEnc, ...record } = instance;
  return { ...record, hasInitialPassword: Boolean(initialPasswordEnc), canEditClaim,
    resourceLimitsTarget: instanceResourceLimitsTarget(c, instance), diskIoAvailable: diskIoAvailable(c, instance) };
}

function parseVmClaimEdit(c, instance) {
  const body = c.body.claim;
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('claim');
  if (!canEditVmClaim(c.db, instance, c.user, get(c.db, 'users', instance.userId))) {
    conflict('仅认领或管理员直接创建的虚拟机可编辑认领资料');
  }
  const expiryChange = Object.hasOwn(body, 'expiryMode') || Object.hasOwn(body, 'expiresAt');
  const queuedExpiryStop = expiryChange && instance.status === 'expired' && instance.lifecycleAction === 'stop' && !instance.lifecycleAttempts;
  if (!['active', 'running', 'stopped', 'suspended', 'expired'].includes(instance.status) || (instance.lifecycleAction && !queuedExpiryStop)
    || instance.pendingBillingChange || instance.pendingNetworkChange || instance.rescuePlan
    || c.db.transfers.some(row => row.instanceId === instance.id && row.status === 'pending')
    || c.db.orders.some(order => order.instanceIds?.includes(instance.id)
      && (['unpaid', 'pending', 'provisioning'].includes(order.status) || order.refundStatus === 'processing'))) {
    conflict('实例有操作待处理，暂不能编辑认领资料');
  }
  const allowed = new Set(['productId', 'expiryMode', 'expiresAt', 'monthlyPrice', 'traffic', 'dataDiskUnitPrice', 'image', 'initialUser', 'currentPassword']);
  for (const key of Object.keys(body)) if (!allowed.has(key)) invalid(key);
  const productId = body.productId === undefined ? instance.productId : integer(body.productId, 'productId', 0);
  const selected = productId ? get(c.db, 'products', productId) : null;
  if (selected?.catalogDeletedAt && productId !== instance.productId) notFound();
  if (selected && (selected.kind !== 'cloud' || isLegacyUpstreamProduct(selected))) invalid('productId');
  const mode = choose(body.expiryMode ?? (instance.expiresAt === '' ? 'unlimited' : 'fixed'), 'expiryMode', ['fixed', 'unlimited']);
  let expiresAt = '';
  if (mode === 'fixed') {
    const raw = text(body.expiresAt ?? instance.expiresAt, 'expiresAt', 1, 40);
    const end = Date.parse(raw);
    if (!Number.isFinite(end) || (raw !== instance.expiresAt && end <= Date.now())) invalid('expiresAt');
    expiresAt = raw === instance.expiresAt ? raw : new Date(end).toISOString();
  }
  if (queuedExpiryStop && expiresAt === instance.expiresAt) conflict('实例有操作待处理，暂不能编辑认领资料');
  if (expiresAt !== instance.expiresAt) {
    const paidRenewals = c.db.orders.filter(order => order.type === '续费订单' && order.status === 'fulfilled' && order.total > 0
      && order.instanceIds?.includes(instance.id) && !order.refundedInstanceIds?.includes(instance.id));
    const paidUntil = Math.max(0, ...paidRenewals.map(order => Date.parse(order.servicePeriod?.endAt || instance.expiresAt)));
    if (paidRenewals.length && (!Number.isFinite(paidUntil)
      || (expiresAt ? Date.parse(expiresAt) < paidUntil : paidUntil > Date.now()))) {
      conflict('有效期变更必须保留已支付的续费周期');
    }
  }
  const monthlyPrice = body.monthlyPrice === undefined ? Number(instance.monthlyPrice || 0)
    : integer(body.monthlyPrice, 'monthlyPrice', 0, 100000000);
  if (!productId && monthlyPrice !== 0) invalid('monthlyPrice', '未关联商品的虚拟机不参与在线计费');
  const trafficChanged = Object.hasOwn(body, 'traffic');
  const traffic = trafficChanged ? integer(body.traffic, 'traffic', 0, 100000000) : Number(instance.product?.traffic || 0);
  const baseLimit = traffic * 1024 ** 3;
  if (trafficChanged && !Number.isSafeInteger(baseLimit + Number(instance.autoTrafficAddedBytes || 0))) invalid('traffic');
  const password = body.currentPassword ?? '';
  if (typeof password !== 'string' || password.length > 1024) invalid('currentPassword');
  const currentPassword = /^(?:•+|\*+)$/.test(password) ? '' : password;
  if (currentPassword && !c.vault) throw fail(503, 'VAULT_UNAVAILABLE', '暂时无法安全保存登录密码');
  const product = productId === instance.productId ? structuredClone(instance.product || {}) : {
    ...structuredClone(selected || { id: 0, name: '独立管理虚拟机', kind: 'cloud', family: 'KVM', images: [] }),
    ...Object.fromEntries(['cpu', 'memory', 'disk', 'bandwidth'].map(key => [key, instance.product?.[key] ?? instance.spec?.[key] ?? 0])),
    networkMode: instance.networkMode, addonPrices: { ...(selected?.addonPrices || {}) },
  };
  if (Object.hasOwn(body, 'dataDiskUnitPrice')) {
    product.addonPrices = { ...product.addonPrices, dataDisk: integer(body.dataDiskUnitPrice, 'dataDiskUnitPrice', 0, 100000000) };
  } else if (productId !== instance.productId) {
    product.addonPrices.dataDisk = Number(instance.product?.addonPrices?.dataDisk || 0);
  }
  Object.assign(product, { id: productId, traffic, monthlyPrice });
  if (!productId) product.region = '';
  return {
    productId, product, monthlyPrice, expiresAt,
    region: productId ? (productId === instance.productId ? (instance.product?.region || instance.region || '') : (selected?.region || '')) : '',
    image: text(body.image ?? instance.image ?? '', 'image', 0, 80),
    initialUser: body.initialUser === undefined ? instance.initialUser : text(body.initialUser, 'initialUser', 1, 64),
    currentPassword, trafficChanged,
  };
}
addRoute('POST', '/admin/instances/:id/firewall/sync', 'admin', '{} → Instance', async c => {
  const instance = firewallInstanceForActor(c.db, c.params.id, c.user);
  await verifyVmBinding(c.db, requireLiveInstance(instance), instanceDriverFor(c, instance));
  if (!instance.securityGroupId) conflict('实例尚未绑定安全组');
  const driver = instanceDriverFor(c, instance);
  if (!driver || !instance.pve?.vmid) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '实例所属 PVE 驱动未配置');
  const { syncInstanceFirewall } = await import('./firewall.mjs');
  await syncInstanceFirewall(c.store, instance.id, driver, (c.db.computeNodes || []).find((row) => row.id === instance.node));
  return get(c.store.read(), 'instances', instance.id);
});
addRoute('GET', '/admin/audit', 'admin', '无 → AuditLog[]（最近 200 条）', c => c.db.logs.filter(row => !row.customerCopy).slice(0, 200).map(({ customerCopy, ...row }) => row));

addRoute('GET', '/admin/realnames', 'admin', '无 → RealnameRecord[]', c => c.db.users.filter((user) => (user.realnameStatus || 'none') !== 'none').map((user) => ({ id: user.id, userId: user.id, name: user.name, email: user.email || '', ...realnameView(user, c.vault) })));
addRoute('PATCH', '/admin/realnames/:id', 'admin', '{ action: approve|reject, reason? } → RealnameRecord', c => c.write(db => {
  const user = get(db, 'users', c.params.id);
  const action = choose(c.body.action, 'action', ['approve', 'reject']);
  user.realnameStatus = action === 'approve' ? 'approved' : 'rejected';
  user.realnameOverride = action === 'approve' ? 'manual' : 'manual_reject';
  user.realnameReviewedAt = now();
  user.realnameRejectReason = action === 'reject' ? text(c.body.reason ?? '', 'reason', 0, 300) : '';
  log(db, c.user, `实名认证 #${user.id} ${action === 'approve' ? '通过' : '拒绝'}`, { userId: user.id });
  return { id: user.id, userId: user.id, name: user.name, email: user.email || '', ...realnameView(user, c.vault) };
}));
const isUserVm = row => row.status !== 'deleted' && row.status !== 'unclaimed' && (row.kind === 'cloud' || Boolean(row.pve?.vmid));
const assertUserVmRole = (actor, owner) => {
  if (!canManageUserVmOwner(actor, owner)) forbidden();
};
addRoute('GET', '/admin/users', 'admin', '无 → AdminUser[]', c => {
  const counts = new Map();
  for (const row of c.db.instances) if (isUserVm(row)) counts.set(row.userId, (counts.get(row.userId) || 0) + 1);
  return c.db.users.map(({ transferCode, ...user }) => ({ ...asUser(user), vmCount: counts.get(user.id) || 0 }));
});
const adminUserVm = (db, userId, instanceId, actor) => {
  const owner = get(db, 'users', userId);
  assertUserVmRole(actor, owner);
  const instance = get(db, 'instances', instanceId);
  if (!isUserVm(instance)) notFound();
  if (instance.userId !== owner.id) conflict('实例归属已变更，请刷新列表');
  return instance;
};

function detachedInstanceForVm(db, nodeId, vmid, nodeName = '') {
  return (db.instances || []).find(row => row.status === 'unclaimed' && row.userId == null
    && String(row.pve?.vmid) === String(vmid)
    && (row.pve.nodeId === nodeId || (!row.pve.nodeId && (row.node === nodeId || row.pve.node === nodeName))));
}

addRoute('GET', '/admin/users/:userId/instances', 'admin', '路径 userId → { owner, instances }', c => {
  const owner = get(c.db, 'users', c.params.userId);
  assertUserVmRole(c.user, owner);
  const nodes = new Map((c.db.computeNodes || []).map(node => [node.id, node.name]));
  const instances = c.db.instances.filter(row => row.userId === owner.id && isUserVm(row)).map(row => ({
    id: row.id, name: row.name, kind: row.kind || 'cloud', status: row.status, expiresAt: row.expiresAt || '',
    ip: row.ip || row.ipv4 || '', ipv6: row.ipv6 || '', networkMode: row.networkMode || 'nat',
    cpu: row.product?.cpu || 0, memory: row.product?.memory || 0, disk: row.product?.disk || 0,
    nodeName: nodes.get(row.pve?.nodeId || row.node) || row.pve?.node || '', vmid: row.pve?.vmid || '',
    resourceLimitsTarget: instanceResourceLimitsTarget(c, row),
    canEditClaim: canEditVmClaim(c.db, row, c.user, owner),
    canRevokeOwnership: Boolean(row.pve?.vmid && !isNodeTemplateVm(instanceNodeFor(c.db, row), row.pve.vmid)
      && !c.db.infraVms.some(infra => (infra.nodeId || 'direct') === (row.pve.nodeId || row.node || 'direct') && String(infra.vmid) === String(row.pve.vmid))),
    diskIoAvailable: diskIoAvailable(c, row),
  }));
  return { owner: { id: owner.id, name: owner.name, username: owner.username || '' }, instances };
});
addRoute('GET', '/admin/users/:userId/instances/:id', 'admin', '路径 userId, id → Instance 含活动', c =>
  visibleInstance(c, adminUserVm(c.db, c.params.userId, c.params.id, c.user)));
addRoute('PATCH', '/admin/users/:userId/instances/:id', 'admin', adminInstanceFields, updateAdminInstance);
addRoute('POST', '/admin/users/:userId/instances/:id/unclaim', 'admin', '{} → { instanceId, previousOwnerId }；不改变虚拟机和订单，仅撤销账户绑定', async c => {
  const original = adminUserVm(c.db, c.params.userId, c.params.id, c.user);
  const key = original.pve?.nodeId || instanceNodeFor(c.db, original)?.id || original.node || 'direct';
  const revoke = () => c.write(db => {
    const instance = adminUserVm(db, c.params.userId, c.params.id, c.user);
    const node = instanceNodeFor(db, instance);
    const vmid = instance.pve?.vmid;
    const nodeId = instance.pve?.nodeId || node?.id || instance.node || 'direct';
    if (!vmid || isNodeTemplateVm(node, vmid) || db.infraVms.some(row => (row.nodeId || 'direct') === nodeId && String(row.vmid) === String(vmid))) {
      conflict('仅已归属用户的 PVE 业务虚拟机可以撤销归属');
    }
    if (!['active', 'running', 'stopped', 'suspended', 'expired'].includes(instance.status)
      || instance.lifecycleAction || instance.pendingBillingChange || instance.pendingNetworkChange || instance.rescueMode || instance.rescuePlan
      || db.orders.some(order => (order.instanceIds?.includes(instance.id) && ['unpaid', 'pending', 'provisioning'].includes(order.status))
        || order.refundStatus === 'processing' && (order.instanceIds?.includes(instance.id) || order.refundPlan?.instanceIds?.includes(instance.id)))
      || db.asyncJobs.some(job => job.type === NAT_SYNC_JOB && Number(job.targetId) === instance.id && ['pending', 'running'].includes(job.status))) {
      conflict('实例还有操作正在处理，请等待完成后再撤销归属');
    }
    const previousOwnerId = instance.userId;
    const timestamp = now();
    for (const rows of [db.ipChanges, db.transfers]) {
      for (const row of rows) {
        if (row.instanceId === instance.id && row.status === 'pending') Object.assign(row, { status: 'cancelled', processedAt: timestamp });
      }
    }
    for (const row of db.natRules) if (row.instanceId === instance.id) row.userId = null;
    Object.assign(instance, { userId: null, status: 'unclaimed', autoRenew: false, autoTrafficPurchase: false,
      unclaimedAt: timestamp, previousOwnerId, updatedAt: timestamp });
    log(db, c.user, `撤销实例 #${instance.id} 的账户归属，虚拟机保留为未认领`, { instanceId: instance.id, previousOwnerId });
    return { instanceId: instance.id, previousOwnerId };
  });
  const released = await withRawVmLock(c.store, key, String(original.pve?.vmid), () => withInstanceLock(c.store, original.id, revoke));
  c.vncBroker?.revokeInstance?.(released.instanceId, released.previousOwnerId);
  return released;
});
addRoute('POST', '/admin/users/:userId/instances/:id/transfer', 'admin', '{ recipientId, confirmRebuild: true } → Transfer', async c => {
  const transfer = c.write(db => {
    const instance = adminUserVm(db, c.params.userId, c.params.id, c.user);
    const recipient = get(db, 'users', integer(c.body.recipientId, 'recipientId', 1));
    assertUserVmRole(c.user, recipient);
    if (recipient.disabled || recipient.id === instance.userId) conflict('接收账户不可用');
    assertTransferEligible(c.store, db, instance);
    if (!c.vault) throw fail(503, 'VAULT_UNAVAILABLE', '无法安全保存新登录凭据');
    if (db.transfers.some(row => row.instanceId === instance.id && ['pending', 'processing'].includes(row.status))) {
      conflict('实例已有待处理转移，请先处理该申请');
    }
    if (c.body.confirmRebuild !== true) conflict('请确认实例转移会重建系统并永久删除旧数据、快照及备份');
    const row = queueInstanceTransfer(db, instance, recipient, c.user.id);
    log(db, c.user, `管理员开始重建并转移实例 #${instance.id}，接收账户 #${recipient.id}`, { instanceId: instance.id, transferId: row.id, recipientId: recipient.id });
    return row;
  });
  await c.store.persist?.();
  c.vncBroker?.revokeInstance(transfer.instanceId);
  wakeJobWorkers(c.store);
  return publicTransfer(transfer);
});
addRoute('GET', '/admin/users/:id', 'admin', '路径 id → AdminUserDetail', c => {
  const user = get(c.db, 'users', c.params.id);
  const { transferCode, ...rest } = user;
  const safe = asUser(rest);
  const instances = c.db.instances.filter((r) => r.userId === user.id && r.status !== 'deleted').length;
  const orders = (c.db.orders || []).filter((r) => r.userId === user.id).length;
  const transactions = (c.db.transactions || []).filter((r) => r.userId === user.id).slice(0, 20);
  return { ...safe, stats: { instances, orders }, transactions };
});
addRoute('POST', '/admin/users', 'admin', '{ name, email?, username?, password, role?, balance?, disabled?, mustChangePassword? } → AdminUser', c => c.write(db => {
  const name = text(c.body.name, 'name', 1, 60);
  const email = c.body.email ? address(c.body.email) : '';
  const username = c.body.username ? assignableUsername(db, c.body.username) : '';
  if (!email && !username) throw fail(400, 'ACCOUNT_IDENTIFIER_REQUIRED', '邮箱与用户名至少填写一项');
  if (!email && loginEmailEnabled(db)) throw fail(409, 'LOGIN_EMAIL_REQUIRED', '全站登录邮箱验证已开启，账户必须保留邮箱');
  if (email && db.users.some(row => row.email === email)) conflict('邮箱已注册');
  const role = choose(c.body.role || 'customer', 'role', ['customer', 'admin']);
  const pass = password(c.body.password);
  const initialBalance = c.body.balance !== undefined && c.body.balance !== '' && c.body.balance !== null
    ? integer(Number(c.body.balance), 'balance', 0)
    : 0;
  const user = addUser(db, { email, name, ...(username ? { username } : {}), password: pass, role });
  if (initialBalance > 0) money(db, user, initialBalance, '管理员调账', '创建账户初始余额', null, c.user.id);
  user.disabled = c.body.disabled === true;
  user.mustChangePassword = c.body.mustChangePassword === true;
  log(db, c.user, `创建用户 #${user.id} (${user.name} · ${user.role})`);
  const { transferCode, ...rest } = user;
  return asUser(rest);
}));
addRoute('PATCH', '/admin/users/:id', 'admin', '{ name?, email?, username?, password?, role?, balance?, disabled?, mustChangePassword? } → AdminUser', async c => {
  const targetId = c.params.id;
  let revoked = false;
  const updated = c.write(db => {
    const user = get(db, 'users', targetId);
    if (c.body.name !== undefined) user.name = text(c.body.name, 'name', 1, 60);
    if (c.body.email !== undefined) {
      const nextEmail = c.body.email ? address(c.body.email) : '';
      if (nextEmail && db.users.some(row => row.id !== user.id && row.email === nextEmail)) conflict('邮箱已被使用');
      if (nextEmail !== user.email) {
        if (!nextEmail && loginEmailEnabled(db)) throw fail(409, 'LOGIN_EMAIL_REQUIRED', '全站登录邮箱验证已开启，账户必须保留邮箱');
        user.email = nextEmail;
        user.emailVerifiedAt = null;
        revoked = true;
      }
    }
    if (c.body.username !== undefined) {
      user.username = c.body.username ? assignableUsername(db, c.body.username, user.id) : '';
    }
    if (!user.email && !user.username) throw fail(400, 'ACCOUNT_IDENTIFIER_REQUIRED', '邮箱与用户名至少保留一项');
    if (c.body.role !== undefined) {
      const nextRole = choose(c.body.role, 'role', ['customer', 'admin']);
      if (user.id === c.user.id && nextRole !== user.role) conflict('不能修改当前登录账号自己的角色');
      if (nextRole !== user.role) revoked = true;
      user.role = nextRole;
    }
    if (c.body.balance !== undefined && c.body.balance !== '' && c.body.balance !== null) {
      const nextBalance = integer(Number(c.body.balance), 'balance', 0);
      const delta = nextBalance - Number(user.balance || 0);
      if (delta !== 0) {
        money(db, user, delta, '管理员调账', `后台调整余额至 ￥${(nextBalance / 100).toFixed(2)}`, null, c.user.id);
      }
    }
    if (c.body.disabled !== undefined) {
      const nextDisabled = c.body.disabled === true;
      if (user.id === c.user.id && nextDisabled) conflict('不能禁用当前登录账号');
      user.disabled = nextDisabled;
      if (nextDisabled) revoked = true;
    }
    if (c.body.mustChangePassword !== undefined) user.mustChangePassword = c.body.mustChangePassword === true;
    if (c.body.password) {
      user.passwordHash = hashPassword(password(c.body.password));
      revoked = true;
    }
    user.updatedAt = now();
    log(db, c.user, `更新用户 #${user.id} (${user.name})`);
    const { transferCode, ...rest } = user;
    return asUser(rest);
  });
  if (revoked) await c.revoke(targetId);
  return updated;
});
addRoute('POST', '/admin/users/:id/adjust-balance', 'admin', '{ mode: add|subtract|set, amount, note? } → { user, transaction }', c => c.write(db => {
  const user = get(db, 'users', c.params.id);
  const mode = choose(c.body.mode, 'mode', ['add', 'subtract', 'set']);
  const amount = integer(c.body.amount, 'amount', mode === 'set' ? 0 : 1, 1000000000);
  const cur = Number(user.balance || 0);
  const target = mode === 'add' ? cur + amount : mode === 'subtract' ? cur - amount : amount;
  if (target < 0) throw fail(409, 'INSUFFICIENT_FUNDS', '调整后余额不能小于 0');
  const delta = target - cur;
  const noteText = text(c.body.note ?? '', 'note', 0, 200) || (mode === 'add' ? '管理员增加额度' : mode === 'subtract' ? '管理员扣减额度' : `管理员覆盖额度为 ￥${(target / 100).toFixed(2)}`);
  let tx = null;
  if (delta !== 0) {
    tx = money(db, user, delta, '管理员调账', noteText, null, c.user.id);
    log(db, c.user, `调整用户 #${user.id} 额度：${delta > 0 ? '+' : ''}￥${(delta / 100).toFixed(2)}（余额 ￥${(user.balance / 100).toFixed(2)}）`, { userId: user.id, transactionId: tx.id });
  }
  const { transferCode, ...rest } = user;
  return { user: asUser(rest), transaction: tx };
}));
addRoute('POST', '/admin/users/:id/credit', 'admin', '{ amount, note, requestId } → Transaction', c => c.write(db => {
  const user = get(db, 'users', c.params.id), amount = integer(c.body.amount, 'amount', 1), note = text(c.body.note, 'note', 1, 200);
  const key = 'credit:' + text(c.body.requestId, 'requestId', 12, 100), payload = JSON.stringify([user.id, amount, note]);
  const prior = db.idempotency.find(row => row.userId === c.user.id && row.key === key);
  if (prior) {
    if (prior.payload !== payload) conflict('请求编号已使用');
    return get(db, 'transactions', prior.transactionId, user.id);
  }
  const row = money(db, user, amount, '人工充值', note, null, c.user.id);
  db.idempotency.push({ userId: c.user.id, key, payload, transactionId: row.id });
  const emailJob = enqueueEmail(db, c.email, { type: 'recharge_credited', eventId: row.id, userId: user.id, transactionId: row.id });
  log(db, c.user, `钱包入账 #${row.id}：用户 #${user.id}`, { transactionId: row.id, ...(emailJob ? { emailJobId: emailJob.id } : {}) });
  return row;
}));
addRoute('GET', '/admin/recharges', 'admin', '无 → AdminRechargeOrder[]（全平台）', c => {
  const names = new Map(c.db.users.map(row => [row.id, row.name]));
  return c.db.rechargeOrders.map(row => ({ ...publicRecharge(row), userName: names.get(row.userId) ?? '' }));
});
addRoute('GET', '/admin/login-email-verification', 'admin', '无 → LoginEmailSettings', c => loginEmailSettings(c.db, c.email));
addRoute('PATCH', '/admin/login-email-verification', 'admin', '{ enabled, currentPassword } → LoginEmailSettings', c => {
  const enabled = choose(c.body.enabled, 'enabled', [true, false]);
  c.emailVerifier.currentPassword(c.user, c.body.currentPassword);
  const settings = loginEmailSettings(c.db, c.email);
  if (enabled === settings.enabled) return settings;
  if (enabled) {
    if (!settings.smtpConfigured) throw fail(503, 'SMTP_NOT_CONFIGURED', '请先配置 SMTP 邮件服务');
    if (!c.user.emailVerifiedAt || !mailbox(c.user.email)) throw fail(409, 'LOGIN_EMAIL_REQUIRED', '请先在账户设置中验证当前管理员邮箱');
    if (settings.missingEmailCount) throw fail(409, 'LOGIN_EMAIL_REQUIRED', `还有 ${settings.missingEmailCount} 个账户缺少有效邮箱，请先完成绑定`);
  }
  c.write(db => {
    db.loginEmailVerification = enabled;
    log(db, c.user, enabled ? '启用全站登录邮箱验证' : '关闭全站登录邮箱验证');
  });
  c.loginEmailVerifier.clear();
  return { ...settings, enabled };
});

addRoute('GET', '/admin/smtp/status', 'admin', '无 → { enabled, configured, testRecipients }', c => ({
  enabled: c.email.enabled, configured: c.email.configured,
  testRecipients: [...new Set([...(c.email.operatorAddresses ?? []), ...(c.user.emailVerifiedAt && mailbox(c.user.email) ? [mailbox(c.user.email)] : [])])]
}));
addRoute('POST', '/admin/smtp/test', 'admin', '{ to } → EmailJob', c => {
  if (!c.email.configured) throw fail(503, 'SMTP_NOT_CONFIGURED', 'SMTP 邮件服务尚未配置');
  const to = mailbox(c.body.to);
  const operatorAddress = c.email.operatorAddresses?.includes(to);
  if (!to || !(operatorAddress || (c.user.emailVerifiedAt && mailbox(c.user.email) === to))) invalid('to');
  if (c.db.emailOutbox.some(row => row.type === 'smtp_test' && Date.now() - Date.parse(row.createdAt) < 60000)) {
    throw fail(429, 'SMTP_TEST_COOLDOWN', '请等待 60 秒后再发起测试');
  }
  return c.write(db => {
    const row = enqueueEmail(db, c.email, { type: 'smtp_test', eventId: db.sequence + 1, testRecipient: { address: to, adminId: operatorAddress ? null : c.user.id } });
    log(db, c.user, `提交 SMTP 测试邮件 #${row.id}`, { emailJobId: row.id });
    return emailSummary(row);
  });
});
addRoute('GET', '/admin/email-logs', 'admin', '无 → 最近 200 条 EmailJob', c => c.db.emailOutbox.slice(0, 200).map(emailSummary));
addRoute('POST', '/admin/email-logs/:id/retry', 'admin', '{ confirmUncertain? } → EmailJob', c => {
  if (!c.email.configured) throw fail(503, 'SMTP_NOT_CONFIGURED', 'SMTP 邮件服务尚未配置');
  const job = get(c.db, 'emailOutbox', c.params.id);
  if (job.status !== 'failed' && job.status !== 'uncertain') conflict('此状态下不能重试');
  if (job.status === 'uncertain' && c.body.confirmUncertain !== true) conflict('请核对 SMTP 投递记录后确认重试');
  return c.write(db => {
    const row = get(db, 'emailOutbox', c.params.id);
    Object.assign(row, { status: 'queued', updatedAt: now(), errorCode: null });
    log(db, c.user, `重试邮件 #${row.id}`, { emailJobId: row.id });
    return emailSummary(row);
  });
});
addRoute('GET', '/admin/reconcile-reports', 'admin', '无 → { reports }', c => ({
  reports: [...(c.db.reconcileReports || [])].sort((a, b) => b.day.localeCompare(a.day)),
}));
addRoute('POST', '/admin/reconcile-reports/run', 'admin', '{ day? } → ReconcileReport（默认对账昨天）', async c => {
  const day = c.body.day === undefined ? beijingDay(Date.now() - 86400000) : c.body.day;
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(beijingDayStart(day)) || beijingDayStart(day) >= Date.now() || beijingDay(beijingDayStart(day)) !== day) invalid('day');
  const report = await buildReconcileReport(c.db, { day, epay: c.epay });
  c.write(db => { saveReconcileReport(db, report, c.email); log(db, c.user, `手动执行资金对账 ${day}`); });
  return report;
});
addRoute('GET', '/admin/withdrawals', 'admin', '无 → Withdrawal[]', c => c.db.withdrawals);
addRoute('POST', '/admin/withdrawals/:id/decision', 'admin', '{ action: record_paid|reject } → Withdrawal', c => c.write(db => {
  const row = get(db, 'withdrawals', c.params.id), action = choose(c.body.action, 'action', ['record_paid', 'reject']);
  const target = action === 'record_paid' ? 'paid' : 'rejected';
  if (row.status === target) return row;
  if (row.status !== 'pending') conflict('提现已处理');
  if (target === 'rejected') money(db, get(db, 'users', row.userId), row.amount, '提现退回', `提现 #${row.id} 退回`, null, c.user.id);
  row.status = target;
  log(db, c.user, `处理提现 #${row.id}：${action}`);
  return row;
}));
addRoute('GET', '/admin/tickets', 'admin', '无 → Ticket[]', c => c.db.tickets);
addRoute('POST', '/admin/tickets/:id/replies', 'admin', '{ content, internal? } → Ticket', c => c.write(db => reply(db, c.params.id, undefined, c.user, c.body.content, c.email, c.body.internal === true)));
addRoute('GET', '/admin/tickets/:id', 'admin', '路径 id → Ticket', c => get(c.db, 'tickets', c.params.id));
addRoute('PATCH', '/admin/tickets/:id', 'admin', '{ priority?, assignedTo? } → Ticket', c => c.write(db => {
  const ticket = get(db, 'tickets', c.params.id);
  if (c.body.priority !== undefined) { ticket.priority = choose(c.body.priority, 'priority', ['low', 'normal', 'high', 'urgent']); ticket.slaDueAt = ticketSlaDue(ticket.priority, Date.parse(ticket.createdAt || '') || Date.now()); }
  if (c.body.assignedTo !== undefined) {
    if (c.body.assignedTo == null) ticket.assignedTo = null;
    else {
      const assignee = get(db, 'users', integer(c.body.assignedTo, 'assignedTo', 1));
      if (assignee.role !== 'admin') invalid('assignedTo');
      ticket.assignedTo = assignee.id;
    }
  }
  ticket.updatedAt = now();
  log(db, c.user, `更新工单 #${ticket.id}`, { ticketId: ticket.id });
  return ticket;
}));
function announcementInput(body, old = {}) {
  const value = { ...publicNotice(old), ...body };
  return { title: text(value.title, 'title'), content: text(value.content, 'content', 1, 12000),
    category: choose(value.category, 'category', ['security', 'service']), pinned: choose(value.pinned ?? false, 'pinned', [true, false]) };
}
addRoute('POST', '/admin/notices', 'admin', '{ title, content, category, pinned? } → Notice', c => c.write(db => {
  const row = addRow(db, 'notices', announcementInput(c.body));
  log(db, c.user, `发布公告 #${row.id}`, { noticeId: row.id });
  return row;
}));
addRoute('PATCH', '/admin/notices/:id', 'admin', 'Partial<NoticeInput> → Notice', c => c.write(db => {
  const row = get(db, 'notices', c.params.id);
  Object.assign(row, announcementInput(c.body, row), { updatedAt: now() });
  log(db, c.user, `更新公告 #${row.id}`, { noticeId: row.id });
  return publicNotice(row);
}));
addRoute('DELETE', '/admin/notices/:id', 'admin', '路径 id → { id }', c => c.write(db => {
  const row = remove(db, 'notices', c.params.id);
  log(db, c.user, `删除公告 #${row.id}`, { noticeId: row.id });
  return row;
}));

addRoute('GET', '/operations-notices', 'customer', '?state=all|pending|acknowledged → OperationsNotice[]', c => {
  const state = choose(c.url.searchParams.get('state') ?? 'all', 'state', ['all', 'pending', 'acknowledged']);
  const receipts = new Map(ownerRows(c.db, 'noticeReceipts', c.user).map(row => [row.noticeId, row.createdAt]));
  return c.db.operationsNotices.filter(row => !row.withdrawnAt && noticeAudience(row, c.user)).map(({ actorId, userId, withdrawnAt, ...row }) => ({ ...row, acknowledgedAt: receipts.get(row.id) ?? null }))
    .filter(row => state === 'all' || (state === 'acknowledged') === Boolean(row.acknowledgedAt));
});
addRoute('POST', '/operations-notices/:id/acknowledge', 'customer', '{} → { id, acknowledgedAt }', c => c.write(db => {
  const row = get(db, 'operationsNotices', c.params.id);
  if (row.withdrawnAt || !noticeAudience(row, c.user)) notFound();
  const receipt = db.noticeReceipts.find(item => item.userId === c.user.id && item.noticeId === row.id) ?? addRow(db, 'noticeReceipts', { userId: c.user.id, noticeId: row.id });
  return { id: row.id, acknowledgedAt: receipt.createdAt };
}));
addRoute('GET', '/admin/operations-notices', 'admin', '无 → AdminOperationsNotice[]', c => {
  const counts = new Map();
  for (const receipt of c.db.noticeReceipts) counts.set(receipt.noticeId, (counts.get(receipt.noticeId) ?? 0) + 1);
  return c.db.operationsNotices.map(row => ({ ...row, acknowledgedCount: counts.get(row.id) ?? 0 }));
});
addRoute('POST', '/admin/operations-notices', 'admin', '{ title, content, userId? } → AdminOperationsNotice', c => c.write(db => {
  const userId = c.body.userId == null ? null : get(db, 'users', integer(c.body.userId, 'userId', 1)).id;
  const row = addRow(db, 'operationsNotices', { title: text(c.body.title, 'title'), content: text(c.body.content, 'content', 1, 12000), userId, actorId: c.user.id, withdrawnAt: null });
  log(db, c.user, `发布运维通知 #${row.id}`, { noticeId: row.id });
  return { ...row, acknowledgedCount: 0 };
}));
addRoute('POST', '/admin/operations-notices/:id/withdraw', 'admin', '{} → { id, withdrawnAt }', c => c.write(db => {
  const row = get(db, 'operationsNotices', c.params.id);
  if (!row.withdrawnAt) {
    row.withdrawnAt = now();
    log(db, c.user, `撤回运维通知 #${row.id}`, { noticeId: row.id });
  }
  return { id: row.id, withdrawnAt: row.withdrawnAt };
}));

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      throw fail(413, 'BODY_LIMIT', '请求体超出长度限制');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
async function readEpayCallback(req, url) {
  let params = url.searchParams;
  if (req.method === 'POST') {
    const type = (req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
    if (type !== 'application/x-www-form-urlencoded') throw fail(415, 'CONTENT_TYPE', '易支付回调须使用表单编码');
    if (url.search) invalid('callback');
    params = new URLSearchParams(await readBody(req, 8192));
  }
  const result = Object.create(null);
  for (const [key, value] of params) {
    // Reject ambiguous representations of the signed key=value&key=value string.
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(key) || /[&\x00-\x1f\x7f\uFFFD]/.test(value) || Object.hasOwn(result, key)) invalid('callback');
    result[key] = value;
  }
  return result;
}
function sendEpay(res, status, accepted) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(accepted ? 'success' : 'fail');
}
async function readJson(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw fail(415, 'CONTENT_TYPE', '请求体须使用 JSON');
  const raw = await readBody(req, 524288);
  let result;
  try { result = JSON.parse(raw); } catch { invalid('JSON'); }
  if (!result || Array.isArray(result) || typeof result !== 'object') invalid('JSON');
  return result;
}
function send(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}
function currentRequestOrigin(c) {
  const host = c.req?.headers?.['x-forwarded-host'] || c.req?.headers?.host;
  if (!host) return '';
  const proto = c.req?.headers?.['x-forwarded-proto'] || (c.secureCookie ? 'https' : 'http');
  return `${String(proto).split(',')[0].trim()}://${String(host).split(',')[0].trim()}`;
}
function requestIp(req, trustProxy = false) {
  if (trustProxy) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return req.socket?.remoteAddress || '';
}

export function createApi(store, { secureCookie = false, epay = createEpay(), email = createEmailService(), sessionStore = null, directPve = null, vault = null, trustProxy = false, vncBroker = null, configCenter = null, reloadConfig = null, identity = null } = {}) {
  const persist = async () => {
    try { await store.persist?.(); }
    catch {
      throw fail(503, 'STATE_PERSISTENCE_UNAVAILABLE', '数据库暂时无法确认写入，请稍后重试或查询操作结果');
    }
  };
  const isTrustProxy = () => typeof trustProxy === 'function' ? trustProxy() : trustProxy;
  const resolveDirectPve = () => typeof directPve === 'function' ? directPve() : directPve;
  const emailVerifier = createEmailVerifier(email);
  const loginEmailVerifier = createLoginEmailVerifier(email);
  const loginGuard = createLoginGuard();
  const sessions = new Map(), attempts = new Map(), totpChallenges = new Map(), oauthStates = new Map(), availabilityCache = {}, dummyHash = hashPassword(secret());
  const nodeMetricsCache = new Map();
  const cookie = (token, age) => `idc_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secureCookie ? '; Secure' : ''}`;
  return async (req, res, url) => {
    try {
      if (!url.pathname.startsWith('/api/v1/')) notFound();
      const parts = url.pathname.slice('/api/v1'.length).split('/').filter(Boolean);
      const candidates = routesByLength.get(parts.length) || [];
      const match = locate(candidates, parts, req.method);
      if (!match) {
        const methods = candidates.filter(item => same(item.parts, parts)).map(item => item.method);
        if (!methods.length) notFound();
        res.setHeader('Allow', methods.join(', '));
        throw fail(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
      }
      const { item, params } = match;
      if (item.access === 'gateway') {
        try {
          if (!epay.options.enabled) { req.resume(); return sendEpay(res, 503, false); }
          const body = await readEpayCallback(req, url);
          const accepted = item.handler({ body, db: store.read(), write: store.write, epay, email });
          if (accepted) await persist();
          return sendEpay(res, 200, accepted);
        } catch (error) {
          if (!error.status) console.error('易支付回调写入失败');
          req.resume();
          return sendEpay(res, error.status || 500, false);
        }
      }
      const writing = req.method !== 'GET';
      if (writing) {
        // Browser Fetch Metadata does not depend on the proxy's host or scheme.
        const fetchSite = req.headers['sec-fetch-site'];
        if (fetchSite === 'cross-site' || fetchSite === 'same-site') forbidden();
        // Browsers always send Fetch Metadata on writes. Requests without it (older
        // browsers, some clients) fall back to comparing Origin with the request host.
        // The scheme is ignored because TLS is terminated by the reverse proxy.
        if (fetchSite === undefined && req.headers.origin) {
          const targetHost = String(req.headers['x-forwarded-host'] && isTrustProxy() ? req.headers['x-forwarded-host'] : req.headers.host || '').split(',')[0].trim().toLowerCase();
          let originHost = '';
          try { originHost = new URL(req.headers.origin).host.toLowerCase(); } catch { forbidden(); }
          if (!originHost || originHost !== targetHost) forbidden();
        }
      }
      if (item.access === 'guest') {
        const ip = requestIp(req, isTrustProxy()), time = Date.now();
        for (const [key, val] of attempts) if (val.until <= time) attempts.delete(key);
        const entry = attempts.get(ip) ?? { count: 0, until: time + 600000 };
        if (++entry.count > 30) throw fail(429, 'RATE_LIMITED', '请求过于频繁');
        attempts.set(ip, entry);
      }
      const body = writing && req.method !== 'DELETE' ? await readJson(req) : {};
      if (writing) await persist();
      const token = /(?:^|;\s*)idc_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
      let session = sessionStore ? await sessionStore.get(token) : sessions.get(token);
      if (!sessionStore && session?.until <= Date.now()) { sessions.delete(token); session = undefined; }
      const db = store.read(), foundUser = db.users.find(row => row.id === session?.userId);
      const user = foundUser?.disabled ? undefined : foundUser;
      if (user?.mustChangePassword && !passwordChangeRoutes.has(`${item.method} ${item.path}`)) {
        throw fail(403, 'PASSWORD_CHANGE_REQUIRED', '请先修改初始密码');
      }
      if (['customer', 'admin'].includes(item.access)) {
        if (!user) throw fail(401, 'AUTH_REQUIRED', '请先登录');
        if (item.access === 'admin' && user.role !== 'admin') forbidden();
        if (writing && req.headers['x-csrf-token'] !== session.csrf) throw fail(403, 'CSRF_REQUIRED', '请求令牌无效');
      }
      const ctx = {
        req, secureCookie, body, db, params, url, user, session, dummyHash, loginGuard, directPve: resolveDirectPve(), vault, vncBroker, configCenter, reloadConfig, epay, email, identity, emailVerifier, loginEmailVerifier, totpChallenges, oauthStates, availabilityCache, nodeMetricsCache, store, ip: requestIp(req, isTrustProxy()), read: store.read, write: store.write,
        setOAuthCookie(token) {
          res.setHeader('Set-Cookie', 'idc_oauth=' + token + '; Path=/api/v1/oauth; HttpOnly; SameSite=Lax; Max-Age=600' + (secureCookie ? '; Secure' : ''));
        },
        issueTotpChallenge(target) {
          if (!target.totpEnabled || !target.totpSecretEnc) return null;
          const time = Date.now();
          pruneExpiringMap(totpChallenges, time, 5000);
          const challengeId = secret();
          totpChallenges.set(challengeId, { userId: target.id, passwordHash: target.passwordHash,
            role: target.role, secretEnc: target.totpSecretEnc, attempts: 0, expiresAt: time + 5 * 60_000 });
          return { requiresTotp: true, challengeId, expiresIn: 300 };
        },
        async login(target) {
          await persist();
          if (sessionStore) {
            await sessionStore.delete(token);
          } else {
            for (const [key, value] of sessions) if (value.until <= Date.now()) sessions.delete(key);
            sessions.delete(token);
          }
          const next = secret(), csrf = secret();
          const sessionValue = { userId: target.id, csrf, until: Date.now() + DAY };
          if (sessionStore) await sessionStore.set(next, sessionValue);
          else sessions.set(next, sessionValue);
          res.setHeader('Set-Cookie', cookie(next, 86400));
          return { user: sessionUser(target), csrf };
        },
        async logout() {
          if (sessionStore) await sessionStore.delete(token);
          else sessions.delete(token);
          res.setHeader('Set-Cookie', cookie('', 0));
        },
        async revoke(id) {
          loginEmailVerifier.clearForUser(id);
          for (const [key, value] of totpChallenges) if (value.userId === id) totpChallenges.delete(key);
          if (sessionStore) await sessionStore.deleteForUser(id);
          else for (const [key, value] of sessions) if (value.userId === id) sessions.delete(key);
        }
      };
      const instanceWrite = writing && /^\/(?:admin\/users\/:userId\/|admin\/)?instances\/:id(?:\/|$)/.test(item.path)
        && !['/instances/:id/termination', '/admin/users/:userId/instances/:id/transfer', '/admin/users/:userId/instances/:id/unclaim'].includes(item.path)
        && !backupAndSnapshotRoute.test(item.path)
        && (instanceConfigRoute.test(item.path) || item.path === '/instances/:id/traffic-packages');
      const adminVmOperation = writing && /^\/admin\/pve\/vms\/:nodeId\/:vmid\//.test(item.path);
      const removingIpv6 = item.method === 'DELETE' && item.path === '/instances/:id/ipv6';
      // Metrics are read-only and must remain available while a write operation is running.
      // Other VM endpoints still use the instance lock to protect state-changing calls.
      const vmOperation = !removingIpv6 && vmOperationRoute.test(item.path) && writing && !item.path.endsWith('/quote');
      const nodeForAdminVm = adminVmOperation && store.read().computeNodes.find(row => row.id === params.nodeId);
      const adminDriver = adminVmOperation && (nodeForAdminVm ? createNodeDriver(nodeForAdminVm, vault) : params.nodeId === 'direct' ? resolveDirectPve() : null);
      const adminBinding = adminVmOperation && store.read().instances.find(row => row.status !== 'deleted' && String(row.pve?.vmid) === String(params.vmid)
        && ((row.pve?.nodeId || row.node) === params.nodeId || (!row.pve?.nodeId && row.pve?.node === adminDriver?.nodeName)));
      const handle = async () => {
        ctx.db = store.read();
        if ((writing && instanceConfigRoute.test(item.path)) || item.path === '/instances/:id/upgrade-options') {
          const instance = instanceForActor(ctx.db, params.id, user);
          const natRulesPath = item.path.startsWith('/instances/:id/nat-rules');
          if (!['/instances/:id/data-disk', '/instances/:id/network-bandwidth'].includes(item.path)
            && !(natRulesPath && canManageInstanceNatRules(instance, user))) requireInstanceConfigAccess(instance, user);
          if (/^\/instances\/:id\/upgrade/.test(item.path)) {
            if (isProductlessVm(instance)) conflict('未关联商品的虚拟机不参与在线计费');
            if (hasUnlimitedTerm(instance)) unlimitedTermBilling();
          }
        }
        if (adminBinding) {
          const linked = get(ctx.db, 'instances', adminBinding.id);
          if (!adminDriver) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '节点驱动不可用');
          if (linked.status !== 'unclaimed') {
            if (item.path === adminVmResourceLimitsRoute) assertUserVmRole(user, get(ctx.db, 'users', linked.userId));
            requireLiveInstance(linked);
            if (linked.pendingNetworkChange || linked.pendingBillingChange) throw fail(409, 'INSTANCE_BUSY', '实例有配置操作待核对');
            ctx.linkedInstanceId = linked.id;
          }
          ctx.liveVmConfig = await verifyVmBinding(ctx.db, linked, adminDriver);
        }
        if (vmOperation) {
          const firewallOperation = item.path.endsWith('/security-group') || item.path.endsWith('/firewall/sync');
          const instance = (firewallOperation ? firewallInstanceForActor : instanceForActor)(ctx.db, params.id, user);
          requireLiveInstance(instance);
          if (item.path === '/instances/:id/nat-rules' && instance.pendingNetworkChange) throw fail(409, 'NETWORK_CHANGE_PENDING', '实例网络变更待核对，暂不能创建端口映射');
          if (instance.pve?.vmid) {
            const driver = instanceDriverFor(ctx, instance);
            if (!driver) throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '实例所属计算节点驱动未配置');
            ctx.liveVmConfig = await verifyVmBinding(ctx.db, instance, driver);
          }
        }
        const result = await item.handler(ctx);
        if (writing) await persist();
        return result;
      };
      const lockId = instanceWrite || vmOperation ? params.id : (adminBinding?.id ?? null);
      const run = () => lockId != null ? withInstanceLock(store, lockId, handle) : handle();
      const result = adminVmOperation ? await withRawVmLock(store, params.nodeId, params.vmid, run) : await run();
      send(res, 200, { data: result });
    } catch (e) {
      if (!e.status) console.error(e.message);
      send(res, e.status || 500, { error: {
        code: e.status ? e.code : 'INTERNAL_ERROR', message: e.status ? e.message : '服务器错误',
        ...(e.status >= 400 && e.status < 500 && typeof e.field === 'string' && { field: e.field }),
      } });
    }
  };
}



