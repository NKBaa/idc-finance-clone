import crypto from 'node:crypto';
import { WINDOWS_RELEASE_MIN_DISK_GIB, guestFamily, guestUsername, validWindowsPassword } from './windows-release-templates.mjs';
import { addRow, log, now } from './store.mjs';
import { createNodeDriver, createIkuaiClient, nodeBandwidthLimit } from './node-management.mjs';
import { hasDeliverySource, prepareDeliveryTemplate, resolveDeliveryTemplate, templateNodeScope } from './template-delivery.mjs';
import { resolveNodeNetwork } from './network-bindings.mjs';
import { allocateAddresses } from './ipam.mjs';
import { createNatMapping } from './nat-service.mjs';
import { verifyVmBinding } from './instance-guard.mjs';
import { enqueueEmail } from './email-outbox.mjs';
import { addPendingJob, wakeJobWorkers } from './jobs.mjs';
import { canFitNode } from './capacity.mjs';
import { legacyDdosRefundError } from './pricing.mjs';
import { isLegacyUpstreamOrder } from './refunds.mjs';
import { deliveryDiskIoLimits } from './disk-io.mjs';

const GB = 1024 ** 3;
const WINDOWS_PASSWORD_WAIT_MS = 5 * 60 * 1000;
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
export const isProvisionJob = job => job.targetType === 'order' && ['provision_instance', 'provision_upstream_order'].includes(job.type);
export function retireUpstreamJobs(store) {
  const state = store.read();
  const legacyJobs = state.asyncJobs.filter(job => job.type === 'provision_upstream_order');
  const legacyOrderIds = new Set(legacyJobs.map(job => Number(job.targetId || job.payload?.orderId)));
  const shouldCancel = job => job.type === 'provision_upstream_order' && ['pending', 'running'].includes(job.status);
  if (!legacyJobs.some(shouldCancel) && !state.orders.some(order => legacyOrderIds.has(order.id) && !order.legacyUpstreamOrder)) return;
  store.write(db => {
    for (const order of db.orders) if (legacyOrderIds.has(order.id)) order.legacyUpstreamOrder = true;
    for (const job of db.asyncJobs) {
      if (!shouldCancel(job)) continue;
      Object.assign(job, { status: 'cancelled', error: '上游供应商接入已移除', lockedAt: '', lockedBy: '', updatedAt: now() });
    }
  });
}
export const activeProvisionJobs = (db, id) => (db.asyncJobs || []).filter(job =>
  isProvisionJob(job) && Number(job.targetId) === Number(id) && ['pending', 'running'].includes(job.status));
export const orderHasProvisionResources = order => order.instanceIds?.some(Boolean) || order.provisionResources?.some(resource =>
  resource?.vmid || resource?.instanceId || resource?.providerId || resource?.remoteId || resource?.ipEntryId
  || resource?.ipEntryIds?.length || resource?.ip6EntryIds?.length);

export function provisionResourceNeedsReview(resource) {
  return resource?.createSubmitted === true && !resource.instanceId && !resource.createCompleted;
}

export const pveProvisionNeedsReview = () => Object.assign(
  fail(409, 'PVE_PROVISION_RECONCILIATION_REQUIRED', '上一轮开通结果待核对，保留虚拟机编号和已占用地址'),
  { retryable: false },
);

export function handleProvisionCancellation(db, job) {
  if (!isProvisionJob(job) || activeProvisionJobs(db, job.targetId).length) return;
  const order = db.orders.find(row => row.id === Number(job.targetId) && row.type === '新订单');
  if (order?.status !== 'provisioning') return;
  if (!orderHasProvisionResources(order)) order.status = 'pending';
  order.provisionStatus = 'cancelled';
  order.provisionError = '';
}

export function addPveProvisionJobs(db, order, options) {
  const { actorId, nodeId, importFrom, ipconfig0, indexes, remoteTemplate, nodeScope, automatic = false } = options;
  Object.assign(order, {
    status: 'provisioning', provisionStatus: 'queued', provisionNodeId: nodeId || 'direct',
    provisionActorId: actorId, provisionRequestedAt: now(), provisionError: '', provisionErrorCode: '',
  });
  const actor = db.users.find(row => row.id === actorId) || db.users.find(row => row.id === order.userId);
  if (actor) log(db, actor, `${automatic ? '支付后自动排队' : '排队'} PVE 开通订单 #${order.id}`, { orderId: order.id });
  return indexes.map(index => {
    const previous = order.provisionResources?.[index]?.vmid && db.asyncJobs.find(job => isProvisionJob(job) && job.type === 'provision_instance'
      && Number(job.targetId) === order.id && Number(job.payload?.index) === index);
    const requestedIp = previous ? previous.payload.ipconfig0 : ipconfig0;
    return addPendingJob(db, {
      type: 'provision_instance', targetType: 'order', targetId: String(order.id),
      payload: { orderId: order.id, index, quantity: order.quantity, nodeId, importFrom,
        ...(remoteTemplate && { template: { asset: remoteTemplate, nodeScope } }), ...(requestedIp ? { ipconfig0: requestedIp } : {}) },
    });
  });
}

export function nodeBandwidthError(node, bandwidth) {
  const max = nodeBandwidthLimit(node);
  return max && Number(bandwidth) > max ? fail(409, 'NODE_BANDWIDTH_LIMIT_EXCEEDED', `所选带宽超过节点上限 ${max} Mbps`) : null;
}

function text(value, fallback = '') {
  return value === undefined || value === null ? fallback : String(value).trim();
}

export function resolveProvisionNode(state, order, requestedNodeId = '') {
  const nodes = (state.computeNodes || []).filter((node) => node.enabled && ['pve', 'mock'].includes(node.driverType));
  const wanted = text(requestedNodeId || order?.templateSelection?.nodeId || order?.product?.nodeId || order?.nodeId);
  if (wanted) return nodes.find((node) => node.id === wanted) || null;
  return nodes[0] || null;
}

export function createProvisionJobHandlers({ store, directPve = null, vault = null, email = null, driverFactory = createNodeDriver, ikuaiFactory = createIkuaiClient, env = process.env } = {}) {
  function state() { return store.read(); }

  function driverFor(node) {
    if (node) return driverFactory(node, vault);
    const direct = typeof directPve === 'function' ? directPve() : directPve;
    if (direct) return direct;
    throw fail(503, 'PVE_DRIVER_NOT_CONFIGURED', '未配置节点 PVE 驱动或全局 PVE 直连凭据');
  }

  async function ensureVm(job, node, driver) {
    const current = state();
    const order = current.orders.find((row) => row.id === Number(job.targetId || job.payload.orderId));
    if (!order) throw fail(404, 'ORDER_NOT_FOUND', '订单不存在');
    if (order.status !== 'pending' && order.status !== 'provisioning') {
      const existingId = order.instanceIds?.[Number(job.payload.index)];
      if (existingId) return { done: true, instanceId: existingId };
      throw fail(409, 'ORDER_STATE_INVALID', '订单当前状态不可开通');
    }
    const index = Number(job.payload.index);
    const product = order.product;
    const resource = order.provisionResources?.[index];
    if (resource?.instanceId) return { done: true, instanceId: resource.instanceId };

    if (Number(order.options?.ipv4 || 1) > 1 || Number(order.options?.ipv6 || 0) > 1) {
      throw fail(409, 'MULTIPLE_IPS_UNSUPPORTED', '当前模板每台实例只支持一个 IPv4 和一个 IPv6');
    }
    const credential = current.orderCredentials?.[order.id];
    if (credential && !vault) throw fail(503, 'VAULT_UNAVAILABLE', '无法解密客户设置的登录密码');
    const customerPassword = credential ? vault.decrypt(credential) : '';

    const boundNodeId = node?.id || 'direct';
    const vmIdentity = resource?.vmIdentity || crypto.randomUUID();
    const identitySupported = typeof driver.config === 'function';
    function requireWindowsDelivery() {
      if (!identitySupported || !vault || typeof driver.agentSetPassword !== 'function') {
        throw Object.assign(fail(503, 'PVE_WINDOWS_DELIVERY_UNAVAILABLE', 'Windows 开通需要可验证的虚拟机身份、凭据存储和来宾代理接口'), { retryable: false });
      }
      if (customerPassword && !validWindowsPassword(customerPassword)) {
        throw Object.assign(fail(409, 'INVALID_WINDOWS_PASSWORD', '客户设置的登录密码不符合 Windows 密码复杂度要求'), { retryable: false });
      }
    }
    if (resource?.nodeId && resource.nodeId !== boundNodeId) {
      throw fail(409, 'PVE_PROVISION_NODE_CHANGED', '开通任务绑定的节点已变化，请核对原节点');
    }
    let vmid = resource?.vmid;
    let resume = false;
    let importFrom, templateVmid;
    let guestOsFamily = resource?.guestOsFamily || 'linux';
    if (vmid && resource?.createSubmitted) {
      if (guestOsFamily === 'windows') requireWindowsDelivery();
      const retryPassword = customerPassword || (resource.passwordEnc && vault) || (guestOsFamily === 'linux' && env.PVE_TEST_PASSWORD);
      if (!resource.createCompleted || !identitySupported || !resource.vmIdentity || !retryPassword) {
        throw pveProvisionNeedsReview();
      }
      await verifyVmBinding(state(), { pve: { vmid, nodeId: boundNodeId, identity: resource.vmIdentity } }, driver);
      resume = true;
    } else {
      const bandwidthError = nodeBandwidthError(node, product?.bandwidth);
      if (bandwidthError) throw bandwidthError;
      if (job.payload.template && (!node || templateNodeScope(node) !== job.payload.template.nodeScope)) {
        throw Object.assign(fail(409, 'PVE_PROVISION_NODE_CHANGED', '开通绑定的节点已变化，请从订单页重新排队'), { retryable: false });
      }
      const desired = resolveDeliveryTemplate(current, { image: order.image, product, node, pinned: job.payload.template || order.templateSelection,
        overrideImportFrom: job.payload.importFrom, env });
      if (!hasDeliverySource(desired)) throw fail(503, 'PVE_SOURCE_NOT_CONFIGURED', '所选系统没有可用的节点模板');
      if (desired.fixedTemplate) {
        requireWindowsDelivery();
        if (Number(product?.disk) < WINDOWS_RELEASE_MIN_DISK_GIB) {
          throw Object.assign(fail(409, 'WINDOWS_SYSTEM_DISK_TOO_SMALL', `所选 Windows 模板的系统盘至少需要 ${WINDOWS_RELEASE_MIN_DISK_GIB} GiB`), { retryable: false });
        }
      }
      const source = node?.driverType === 'pve' ? await prepareDeliveryTemplate(store, job, node, driver, desired) : desired;
      if (source.deferred) return source;
      ({ importFrom, templateVmid } = source);
      if (templateVmid && identitySupported) {
        const templateConfig = await driver.config(templateVmid);
        guestOsFamily = guestFamily(templateConfig, source.remoteTemplate?.ostype);
        if (source.remoteTemplate?.archiveKind === 'multipart' && (templateConfig.ostype !== source.remoteTemplate.ostype || templateConfig.citype !== 'configdrive2')) {
          throw fail(409, 'PVE_TEMPLATE_OS_MISMATCH', '固定 Windows 模板的系统类型或 ConfigDrive2 不匹配');
        }
      } else if (source.remoteTemplate) guestOsFamily = guestFamily(null, source.remoteTemplate.ostype);
      if (guestOsFamily === 'windows' && !desired.fixedTemplate) requireWindowsDelivery();
      if (templateVmid) store.write(db => {
        const active = db.asyncJobs.find(row => row.id === job.id);
        if (active) active.payload.cloneTemplateVmid = String(templateVmid);
      });
      vmid = String(await driver.nextVmId());
      store.write(db => {
        const target = db.orders.find(row => row.id === order.id);
        target.provisionResources ||= [];
        target.provisionResources[index] = { ...target.provisionResources[index], vmid, vmIdentity, nodeId: boundNodeId, guestOsFamily, status: 'creating', updatedAt: now() };
      });
    }

    const networkMode = product?.networkMode === 'dedicated' ? 'dedicated' : 'nat';
    const diskIoPolicy = resume ? resource?.diskIoPolicy : node?.driverType === 'mock' ? null : deliveryDiskIoLimits(node, product, networkMode);
    const poolType = networkMode === 'dedicated' ? 'public' : 'nat';
    const resolvedNetwork = node ? resolveNodeNetwork(state(), node.id, networkMode) : { bridge: env.PVE_BRIDGE || 'vmbr0', vlanTag: null, ipv6Bridge: '', ipv6VlanTag: null, ipv6Mode: 'none' };
    const wantedIpv4Count = networkMode === 'dedicated' ? Math.max(1, Number(order.options?.ipv4 || 1)) : 1;
    let ipEntry = null;
    let ipEntries = [];
    if (!job.payload.ipconfig0) {
      const priorIds = Array.isArray(resource?.ipEntryIds) && resource.ipEntryIds.length ? resource.ipEntryIds : (resource?.ipEntryId ? [resource.ipEntryId] : []);
      for (const pid of priorIds) {
        const found = state().ipAddresses.find((row) => row.id === pid);
        if (found?.orderId === order.id && !found.instanceId && found.nodeId === node?.id && found.poolType === poolType && found.status === 'reserved') ipEntries.push({ ...found });
      }
      if (!ipEntries.length && node) {
        const allocatedList = store.write((db) => {
          const list = allocateAddresses(db, { nodeId: node.id, poolType, count: wantedIpv4Count });
          if (!list) return null;
          for (const e4 of list) { e4.orderId = order.id; e4.updatedAt = now(); }
          return list.map((e4) => ({ ...e4 }));
        });
        if (!allocatedList) throw fail(409, 'IP_POOL_EXHAUSTED', `节点 ${node.id} 没有可用的${networkMode === 'dedicated' ? '独立公网' : 'NAT 私网'}地址`);
        ipEntries = allocatedList;
      }
      ipEntry = ipEntries[0] || null;
      if (node && !ipEntry) throw fail(409, 'IP_POOL_EXHAUSTED', `节点 ${node.id} 没有可用的${networkMode === 'dedicated' ? '独立公网' : 'NAT 私网'}地址`);
      if (ipEntry) store.write((db) => {
        const target = db.orders.find((row) => row.id === order.id);
        target.provisionResources ||= [];
        target.provisionResources[index] = { ...(target.provisionResources[index] || {}), vmid, ipEntryId: ipEntry.id, ipEntryIds: ipEntries.map((x) => x.id), status: 'creating', updatedAt: now() };
      });
    }

    // Dual-NIC IPv6 support: NAT IPv4 on net0 (iKuai) + Public IPv6 on net1 (direct public bridge)
    const wantedIpv6Count = Math.max(0, Number(order.options?.ipv6 || 0));
    const ipv6Enabled = wantedIpv6Count > 0 && resolvedNetwork.ipv6Mode !== 'none';
    const ipv6Entries = [];
    if (wantedIpv6Count && (!node || !ipv6Enabled)) {
      throw fail(409, 'IPV6_NOT_CONFIGURED', '该节点没有为此网络模式配置 IPv6');
    }
    if (ipv6Enabled && node) {
      const priorIds = Array.isArray(resource?.ip6EntryIds) ? resource.ip6EntryIds : [];
      for (const pid of priorIds) {
        const found = state().ipAddresses.find(row => row.id === pid);
        if (found?.orderId === order.id && !found.instanceId && found.nodeId === node.id && found.poolType === 'ipv6' && found.status === 'reserved') ipv6Entries.push({ ...found });
      }
      if (resolvedNetwork.ipv6Mode !== 'slaac' && ipv6Entries.length < wantedIpv6Count) {
        const allocated = store.write(db => {
          const entries = allocateAddresses(db, { nodeId: node.id, poolType: 'ipv6', count: wantedIpv6Count - ipv6Entries.length });
          if (!entries) return null;
          for (const entry of entries) Object.assign(entry, { orderId: order.id, updatedAt: now() });
          const provision = db.orders.find(row => row.id === order.id).provisionResources[index];
          provision.ip6EntryIds = [...ipv6Entries, ...entries].map(entry => entry.id);
          return entries;
        });
        if (!allocated) throw fail(409, 'IPV6_POOL_EXHAUSTED', '节点没有足够的可用 IPv6 地址');
        ipv6Entries.push(...allocated);
      }
    }

    const network = ipEntry?.bridgeOverride ? { ...resolvedNetwork, bridge: ipEntry.bridgeOverride } : resolvedNetwork;
    const primaryV6 = ipv6Entries[0] || null;
    const ipv6BridgeTarget = primaryV6?.bridgeOverride || resolvedNetwork.ipv6Bridge || '';
    const useSecondNicForIpv6 = Boolean(ipv6Enabled && ipv6BridgeTarget && (networkMode === 'nat' || ipv6BridgeTarget !== network.bridge));
    const v6ConfigPart = primaryV6
      ? `ip6=${primaryV6.ip}/${primaryV6.prefix || 64}${primaryV6.gateway ? `,gw6=${primaryV6.gateway}` : ''}`
      : (ipv6Enabled && resolvedNetwork.ipv6Mode === 'slaac' ? 'ip6=auto' : '');

    let ipconfig0 = text(job.payload.ipconfig0) || (ipEntry ? `ip=${ipEntry.ip}/${ipEntry.prefix || 24},gw=${ipEntry.gateway || ''}`.replace(/,gw=$/, '') : text(env.PVE_TEST_IPCONFIG0, 'ip=dhcp'));
    let ipconfig1;
    if (useSecondNicForIpv6 && v6ConfigPart) {
      ipconfig1 = v6ConfigPart;
    } else if (v6ConfigPart && !ipconfig0.includes('ip6=')) {
      ipconfig0 = `${ipconfig0},${v6ConfigPart}`;
    }

    const requestedName = text(order.hostname) || `cloud-${vmid}`;
    const name = requestedName.replace(/[^A-Za-z0-9_.-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 63) || `cloud-${vmid}`;

    const cloudUser = guestUsername(guestOsFamily);
    const initialPassword = customerPassword || (resource?.passwordEnc && vault ? vault.decrypt(resource.passwordEnc) : '') || (guestOsFamily === 'linux' ? env.PVE_TEST_PASSWORD : '') || `Idc#${crypto.randomBytes(9).toString('base64url')}9a`;
    let created;
    try {
      if (!resume) {
        store.write(db => {
          const entry = db.orders.find(row => row.id === order.id).provisionResources[index];
          Object.assign(entry, { createSubmitted: true, diskIoPolicy, ...(!customerPassword && vault ? { passwordEnc: vault.encrypt(initialPassword) } : {}), updatedAt: now() });
        });
        await store.persist?.();
        created = await driver.create({
          vmid, name, ...(identitySupported ? { vmIdentity } : {}),
          cores: Math.max(1, Number(product?.cpu || 1)),
          memoryMB: Math.max(256, Number(product?.memory || 1) * 1024),
          diskGB: Math.max(1, Number(product?.disk || 1)),
          dataDiskGB: Number(order.options?.dataDisk || 0),
          ...(diskIoPolicy ? { diskIoLimits: diskIoPolicy } : {}),
          importFrom,
          templateVmid,
          guestOsFamily,
          cloudUser,
          password: initialPassword,
          ipconfig0,
          ...(ipconfig1 ? { ipconfig1 } : {}),
          nameserver: node?.pve?.nameserver || env.PVE_NAMESERVER || undefined,
          cloudInitCustom: guestOsFamily === 'windows' ? undefined : node?.pve?.cicustom || env.PVE_CICUSTOM || undefined,
          bridge: network.bridge,
          vlanTag: network.vlanTag,
          ...(useSecondNicForIpv6 ? { bridge1: ipv6BridgeTarget, vlanTag1: resolvedNetwork.ipv6VlanTag } : {}),
          bandwidthMbps: product?.bandwidth,
        });
        if (String(created?.vmid || vmid) !== vmid) throw fail(409, 'PVE_VMID_MISMATCH', '创建返回的 VMID 与预留编号不一致');
        if (identitySupported) await verifyVmBinding(state(), { pve: { vmid, nodeId: boundNodeId, identity: vmIdentity } }, driver);
        store.write(db => {
          const entry = db.orders.find(row => row.id === order.id).provisionResources[index];
          Object.assign(entry, { createCompleted: true, dataDiskSlot: created?.dataDiskSlot || '', updatedAt: now() });
        });
        await store.persist?.();
      }
      const currentStatus = resume && await driver.status(vmid);
      if (resume && diskIoPolicy && typeof driver.setDiskIoLimits === 'function') {
        const io = await driver.setDiskIoLimits(vmid, diskIoPolicy, { vmIdentity });
        if (io.status !== 'applied') throw fail(502, 'PVE_DISK_IO_UNCONFIRMED', '恢复开通任务前无法确认磁盘 I/O 限制');
      }
      if (currentStatus?.status !== 'running') await driver.start(vmid);
    } catch (error) {
      store.write(db => {
        const entry = db.orders.find(row => row.id === order.id)?.provisionResources?.[index];
        if (entry) Object.assign(entry, { status: 'failed', error: customerPassword ? 'PVE 开通失败，请查看节点任务' : error.message, updatedAt: now() });
      });
      if (customerPassword) throw fail(502, 'PVE_PROVISION_FAILED', 'PVE 开通失败，请查看节点任务');
      throw error;
    }

    if (guestOsFamily === 'windows') {
      await verifyVmBinding(state(), { pve: { vmid, nodeId: boundNodeId, identity: vmIdentity } }, driver);
      try {
        // Confirm the same password in Windows before exposing it as a working credential.
        await driver.agentSetPassword(vmid, cloudUser, initialPassword);
      } catch (error) {
        const nowMs = Date.now();
        const waitUntil = resource?.windowsPasswordWaitUntil || (nowMs + WINDOWS_PASSWORD_WAIT_MS);
        const canWait = ![401, 403].includes(error.status) && nowMs < waitUntil;
        store.write(db => {
          const target = db.orders.find(row => row.id === order.id);
          const entry = target.provisionResources[index];
          if (canWait) {
            target.provisionStatus = 'waiting_guest';
            entry.windowsPasswordWaitUntil = waitUntil;
            entry.status = 'waiting_guest';
          } else {
            delete entry.windowsPasswordWaitUntil;
            entry.status = 'failed';
          }
          entry.updatedAt = now();
        });
        if (canWait) return { deferred: true, retryAfterMs: 10000, message: '等待 Windows 来宾确认 Administrator 密码' };
        throw Object.assign(fail(502, 'PVE_WINDOWS_PASSWORD_UNCONFIRMED',
          'Windows 来宾未确认 Administrator 密码，请检查来宾代理及节点权限后重试'), { retryable: false });
      }
    }

    const deliveredAt = now();
    const result = store.write((db) => {
      const target = db.orders.find((row) => row.id === order.id);
      if (!target) throw fail(404, 'ORDER_NOT_FOUND', '订单不存在');
      const currentResource = target.provisionResources?.[index];
      if (currentResource?.instanceId) return { instanceId: currentResource.instanceId, order: target };
      const p = target.product;
      const expiresAt = new Date(Date.parse(deliveredAt) + Number(target.months || 1) * 30 * 86400000).toISOString();
      const privateIp = ipEntry?.ip || '';
      const group = target.options?.securityGroup
        ? (target.options?.securityGroupId
            ? (db.groups || []).find((row) => row.id === Number(target.options.securityGroupId) && row.userId === target.userId)
            : (db.groups || []).find((row) => row.userId === target.userId))
        : null;
      const instance = addRow(db, 'instances', {
        userId: target.userId, orderId: target.id, productId: p.id, product: structuredClone(p),
        node: node?.id || 'direct', driverType: node?.driverType || 'pve', provisionMode: node?.driverType || 'pve',
        name: target.quantity > 1 ? `${name}-${index + 1}` : name,
        ...(diskIoPolicy ? { diskIoPolicy } : {}),
        kind: p.kind, region: p.region, image: target.image, monthlyPrice: target.monthlyPrice,
        autoRenew: target.autoRenew, options: target.options ?? null, serviceStartedAt: deliveredAt, expiresAt, status: 'active', ip: privateIp,
        ipv4: privateIp, ipv4Addresses: ipEntries.length ? ipEntries.map((x) => x.ip) : (privateIp ? [privateIp] : []), networkMode, bridge: network.bridge, initialUser: cloudUser, guestOsFamily, ...(vault ? { initialPasswordEnc: vault.encrypt(initialPassword) } : {}), rootPasswordSet: true, ...(networkMode === 'dedicated' && privateIp ? { sshEndpoint: `${privateIp}:22` } : {}),
        ipv6: primaryV6?.ip || (useSecondNicForIpv6 && resolvedNetwork.ipv6Mode === 'slaac' ? 'SLAAC 自动分配' : ''),
        ipv6Addresses: ipv6Entries.map((x) => x.ip),
        dualNic: useSecondNicForIpv6,
        bridge1: useSecondNicForIpv6 ? ipv6BridgeTarget : '',
        networkProfile: {
          bridge: network.bridge, vlanTag: network.vlanTag, type: network.type, mode: networkMode, gateway: ipEntry?.gateway || '', prefix: ipEntry?.prefix || 24,
          ...(useSecondNicForIpv6 ? { bridge1: ipv6BridgeTarget, vlanTag1: resolvedNetwork.ipv6VlanTag, ipv6Mode: resolvedNetwork.ipv6Mode, ipv6Gateway: primaryV6?.gateway || '', ipv6Prefix: primaryV6?.prefix || 64 } : {}),
        },
        spec: { cpu: p.cpu, memory: p.memory, disk: p.disk, bandwidth: p.bandwidth }, trafficLimitBytes: Number(p.traffic || 0) * GB, trafficResetAt: new Date(Date.parse(deliveredAt) + 30 * 86400000).toISOString(),
        securityGroupId: group?.id ?? null,
        pve: {
          node: driver.nodeName || node?.pve?.nodeName || 'pve', nodeId: boundNodeId, vmid, ...(identitySupported ? { identity: vmIdentity } : {}),
          name: created?.name || name, dataDiskSlot: created?.dataDiskSlot || currentResource?.dataDiskSlot || '', cpus: Number(p.cpu || 1), maxmem: Number(p.memory || 1) * 1024 ** 3,
          maxdisk: Number(p.disk || 1) * GB, checkedAt: deliveredAt, startedAt: deliveredAt,
        },
      });
      target.provisionResources ||= [];
      target.provisionResources[index] = { ...(target.provisionResources[index] || {}), vmid, ipEntryId: ipEntry?.id || null, instanceId: instance.id, status: 'created', updatedAt: now() };
      delete target.provisionResources[index].passwordEnc;
      delete target.provisionResources[index].windowsPasswordWaitUntil;
      target.instanceIds ||= [];
      target.instanceIds[index] = instance.id;
      for (const item of [...(ipEntries.length ? ipEntries : [ipEntry]), ...ipv6Entries].filter(Boolean)) {
        const entry = db.ipAddresses.find((row) => row.id === item.id);
        if (entry) Object.assign(entry, { status: 'allocated', instanceId: instance.id, orderId: target.id, updatedAt: now() });
      }
      const customer = db.users.find((row) => row.id === target.userId);
      if (customer) log(db, customer, `实例 #${instance.id} 已开通`, { instanceId: instance.id, orderId: target.id, customerCopy: true });
      const actor = db.users.find((row) => row.id === Number(target.provisionActorId));
      if (actor) log(db, actor, `异步开通订单 #${target.id} 的实例 #${instance.id}`, { instanceId: instance.id, orderId: target.id });
      const complete = Array.from({ length: Number(target.quantity || 1) }, (_, i) => target.instanceIds?.[i]).every(Boolean);
      if (complete) {
        target.status = 'fulfilled';
        if (db.orderCredentials) delete db.orderCredentials[target.id];
        target.provisionStatus = 'completed';
        target.provisionError = '';
        target.provisionErrorCode = '';
        target.deliveredAt = deliveredAt;
        target.deliveryMode = 'pve';
        const emailJob = enqueueEmail(db, email, { type: 'instance_opened', eventId: target.id, userId: target.userId, orderId: target.id });
        if (actor) log(db, actor, `异步 PVE 开通订单 #${target.id} 完成`, { orderId: target.id, ...(emailJob ? { emailJobId: emailJob.id } : {}) });
      } else if (['queued', 'running', 'waiting_guest', 'cancelled'].includes(target.provisionStatus) && !activeProvisionJobs(db, target.id).some(active => active.id !== job.id)) {
        target.provisionStatus = 'partial';
        target.provisionError = '';
      }
      return { instanceId: instance.id, order: structuredClone(target), group, privateIp, networkMode };
    });
    if (result.group) {
      try {
        const { syncInstanceFirewall } = await import('./firewall.mjs');
        await syncInstanceFirewall(store, result.instanceId, driver, node);
      } catch (error) {
        store.write((db) => {
          const instance = db.instances.find((row) => row.id === result.instanceId);
          if (instance) Object.assign(instance, { firewallSyncStatus: 'failed', firewallSyncError: error.message, updatedAt: now() });
        });
      }
    }
    if (node && result.privateIp && result.networkMode !== 'dedicated') await ensureAutomaticSsh(store, ikuaiFactory, node, result.instanceId, vault);
    return { instanceId: result.instanceId, vmid };
  }

  async function provisionInstance(job) {
    const db = state();
    const order = db.orders.find((row) => row.id === Number(job.targetId || job.payload.orderId));
    if (!order) throw fail(404, 'ORDER_NOT_FOUND', '订单不存在');
    if (isLegacyUpstreamOrder(db, order)) {
      throw Object.assign(fail(409, 'PVE_ORDER_MODE_MISMATCH', '上游商品不能通过节点开通'), { retryable: false });
    }
    try {
      const addonError = legacyDdosRefundError(order);
      if (addonError) throw addonError;
      const node = job.payload.nodeId ? resolveProvisionNode(db, order, job.payload.nodeId) : null;
      if (job.payload.nodeId && !node) throw fail(409, 'COMPUTE_NODE_NOT_FOUND', '指定的计算节点不存在或已停用');
      const driver = driverFor(node);
      const result = await ensureVm(job, node, driver);
      return result.deferred ? result : { ok: true, ...result };
    } catch (error) {
      const finalAttempt = error.retryable === false || Number(job.attempts || 0) >= Number(job.maxAttempts || 3);
      store.write((next) => {
        const target = next.orders.find((row) => row.id === order.id);
        if (!target) return;
        target.provisionStatus = error.code === 'PVE_PROVISION_RECONCILIATION_REQUIRED' ? 'reconciliation_required' : finalAttempt ? 'failed' : 'retrying';
        target.provisionError = String(error.message || error).slice(0, 1000);
        target.provisionErrorCode = error.code || '';
        if (finalAttempt) {
          target.deploymentFailedAt ||= now();
          const actor = next.users.find((row) => row.id === Number(target.provisionActorId));
          if (actor) log(next, actor, `异步 PVE 开通订单 #${target.id} 失败`, { orderId: target.id });
        }
      });
      throw error;
    }
  }

  return { provision_instance: provisionInstance };
}

async function ensureAutomaticSsh(store, ikuaiFactory, node, instanceId, vault) {
  const instance = store.read().instances.find(row => row.id === instanceId);
  if (!instance || !node.ikuai?.publicHost) return null;
  try {
    const rule = await createNatMapping(store, target => ikuaiFactory(target, vault), node, instance, { privatePort: 22 }, { automaticSsh: true });
    store.write(db => {
      const row = db.instances.find(item => item.id === instanceId);
      if (row) Object.assign(row, { sshEndpoint: rule.publicIp + ':' + rule.publicPort, updatedAt: now() });
    });
    return rule;
  } catch (error) {
    store.write(db => {
      const row = db.instances.find(item => item.id === instanceId);
      if (row) Object.assign(row, { natSyncStatus: 'failed', natSyncError: error.message, updatedAt: now() });
    });
    return null;
  }
}

export function automaticProvisionEnabled(product, node, env = process.env) {
  return product?.autoProvision ?? node?.autoProvision ?? (env.AUTO_PROVISION_ON_PAYMENT === '1');
}

export function queueAutomaticProvision(db, orderId, { actorId = null, env = process.env } = {}) {
  const order = db.orders.find((row) => row.id === Number(orderId));
  if (!order || order.status !== 'pending' || order.provisionStatus === 'cancelled') return { order: order || null, jobs: [] };
  const addonError = legacyDdosRefundError(order);
  if (addonError) return { order, jobs: [], skipped: addonError.code };
  const liveProduct = db.products.find((row) => row.id === order.productId);
  const product = order.product || liveProduct;
  if (isLegacyUpstreamOrder(db, order)) return { order, jobs: [], skipped: 'UPSTREAM_INTEGRATION_REMOVED' };
  const node = resolveProvisionNode(db, order, '');
  if (!automaticProvisionEnabled(liveProduct || product, node, env)) return { order, jobs: [] };
  if (!node && (product?.nodeId || order.nodeId)) return { order, jobs: [], skipped: 'COMPUTE_NODE_NOT_FOUND' };
  const existing = activeProvisionJobs(db, order.id);
  if (existing.length) return { order, jobs: existing };
  const quantity = Math.max(1, Number(order.quantity || 1));
  if (product?.kind !== 'cloud' || !Number.isSafeInteger(quantity) || quantity > 10) return { order, jobs: [], skipped: 'PVE_ORDER_UNSUPPORTED' };
  if (node && !canFitNode(db, node.id, { cpu: product.cpu * quantity, memoryMB: Number(product.memory || 1) * 1024 * quantity, diskGB: product.disk * quantity, dataDiskGB: Number(order.options?.dataDisk || 0) * quantity }, { excludeOrderId: order.id })) {
    return { order, jobs: [], skipped: 'NODE_CAPACITY_INSUFFICIENT' };
  }
  const bandwidthError = nodeBandwidthError(node, product?.bandwidth);
  if (bandwidthError) return { order, jobs: [], skipped: bandwidthError.code };
  const source = resolveDeliveryTemplate(db, { image: order.image, product, node, pinned: order.templateSelection, env });
  if (!hasDeliverySource(source)) return { order, jobs: [], skipped: 'PVE_SOURCE_NOT_CONFIGURED' };
  return { order, jobs: addPveProvisionJobs(db, order, {
    actorId, nodeId: node?.id || '', importFrom: source.importFrom, remoteTemplate: source.remoteTemplate, nodeScope: templateNodeScope(node),
    indexes: Array.from({ length: quantity }, (_, index) => index), automatic: true,
  }) };
}

export function enqueueAutomaticProvision(store, orderId, options) {
  const result = store.write(db => queueAutomaticProvision(db, orderId, options));
  if (result.jobs.length) queueMicrotask(() => wakeJobWorkers(store));
  return result;
}
