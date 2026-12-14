import { createHash } from 'node:crypto';
import { addPendingJob, wakeJobWorkers } from './jobs.mjs';
import { adminVmDataDiskSlot, detectedPveNetworkMode, extractPveVmSpecs, hasPveCloudInit, pveVmDisks } from './compute/pve-driver.mjs';
import { deliveryDiskIoLimits, diskIoConfigMatches, normalizeDiskIoLimits, pveNicSlots } from './disk-io.mjs';
import { applyPveSecurityGroup } from './firewall.mjs';
import { matchesVmIdentity } from './instance-guard.mjs';
import { canonicalIpAddress, isAddressAvailable, releaseAddress } from './ipam.mjs';
import { queueInstanceNat } from './nat-service.mjs';
import { createNodeDriver } from './node-management.mjs';
import { resolveNodeNetwork } from './network-bindings.mjs';
import { BILLING_MONTH, isLegacyUpstreamProduct } from './refunds.mjs';
import { addRow, log, now, secret } from './store.mjs';
import { approvedCloudTemplates, canDownloadTemplate, cloudBindingName, importedTemplateName, cacheKeyFor, prepareDeliveryTemplate, resolveDeliveryTemplate, templateNodeScope, verifiedReleaseAsset, verifiedTemplateCache } from './template-delivery.mjs';
import { guestFamily, validWindowsPassword } from './windows-release-templates.mjs';

export const VM_CREATE_JOB = 'admin_vm_create';
const activeJob = job => job.type === VM_CREATE_JOB && ['pending', 'running'].includes(job.status);
const error = (status, code, message) => Object.assign(new Error(message), { status, code });
const vmidPattern = /^[1-9]\d{2,8}$/;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const assignableOwner = (actor, user) => actor?.role === 'admin'
  && !user.disabled && ['customer', 'admin'].includes(user.role);
const assignableProduct = (nodeId, product, { includeDeleted = false } = {}) => product.kind === 'cloud'
  && (includeDeleted || !product.catalogDeletedAt) && !isLegacyUpstreamProduct(product)
  && (!product.nodeId || product.nodeId === nodeId);

function vmCreationTarget(db, vault, directPve, nodeId) {
  const node = nodeId === 'direct' ? null : db.computeNodes.find(row => row.id === nodeId);
  if (nodeId !== 'direct' && !node) throw error(404, 'NOT_FOUND', '记录不存在');
  if (node && (!node.enabled || node.driverType !== 'pve')) {
    throw error(409, 'VM_CREATE_NODE_UNAVAILABLE', '请选择已启用的 PVE 节点');
  }
  const driver = node ? createNodeDriver(node, vault) : directPve;
  if (!driver?.vmCreationOptions || !driver?.submitVmCreation) {
    throw error(503, 'PVE_DRIVER_NOT_CONFIGURED', 'PVE 驱动未配置');
  }
  const ssh = node?.pve?.proxyViaSsh ? node.ssh : null;
  const scope = createHash('sha256').update(JSON.stringify([
    driver.nodeName, driver.client?.endpoint, node?.createdAt, ssh?.host, ssh?.port, ssh?.hostKeyFingerprint,
  ])).digest('hex');
  return { node, driver, scope };
}

function cloudTemplates(db, node) {
  if (!node) return [];
  const assets = new Map(approvedCloudTemplates(db).map(asset => [asset.key, asset]));
  for (const binding of Object.values(node.pve?.cloudTemplateBindings || {})) {
    const asset = verifiedReleaseAsset(binding);
    if (asset && asset.key === binding.key) assets.set(asset.key, { ...asset, bindingAlias: cloudBindingName(binding) });
  }
  return [...assets.values()];
}

function vmidOccupied(db, nodeId, nodeName, vmid, jobId = null) {
  const matches = row => String(row.vmid) === vmid;
  return db.asyncJobs.some(job => activeJob(job) && job.id !== jobId && job.targetId === nodeId && matches(job.payload))
    || db.infraVms.some(row => (row.nodeId || 'direct') === nodeId && matches(row))
    || db.instances.some(row => row.status !== 'deleted' && row.pve && matches(row.pve)
      && ((row.pve.nodeId || row.node || 'direct') === nodeId || (!row.pve.nodeId && row.pve.node === nodeName)));
}

const vmidTaken = () => error(409, 'VM_CREATE_VMID_TAKEN', '此 VMID 已被占用，请选择其他 VMID');
const ipUnavailable = () => error(409, 'VM_CREATE_IP_UNAVAILABLE', '所选 IP 已不可用，请重新选择');

export const publicAdminVmJob = ({ adminVmPasswordEnc, ...job }) => job;

function selectedAddresses(db, nodeId, spec, reachable = () => true) {
  const get = (id, poolType) => {
    if (!id) return null;
    const available = row => row.nodeId === nodeId && row.poolType === poolType && isAddressAvailable(row);
    if (id === 'auto') {
      const entry = db.ipAddresses.find(row => available(row) && reachable(row));
      if (!entry) throw error(409, 'VM_CREATE_IP_POOL_EMPTY', poolType === 'ipv6' ? 'IPv6 地址池已无可用地址' : 'IPv4 地址池已无可用地址');
      return entry;
    }
    const entry = db.ipAddresses.find(row => row.id === id && available(row));
    if (!entry) throw ipUnavailable();
    return entry;
  };
  return {
    ipv4: get(spec.ipv4Id, spec.networkMode === 'nat' ? 'nat' : 'public'),
    ipv6: get(spec.ipv6Id, 'ipv6'),
  };
}

function addressNetwork(binding, entry, dedicated = binding) {
  if (entry?.bridgeOverride) return { bridge: entry.bridgeOverride, vlanTag: null };
  if (entry?.poolType === 'ipv6' && binding.ipv6Bridge) {
    return { bridge: binding.ipv6Bridge, vlanTag: binding.ipv6VlanTag };
  }
  const fallback = entry?.poolType === 'ipv6' ? dedicated : binding;
  return { bridge: fallback.bridge, vlanTag: fallback.vlanTag };
}

function managedNetwork(db, node, spec, bridges, bandwidthMbps) {
  const dedicated = resolveNodeNetwork(db, node.id, 'dedicated');
  const binding = spec.networkMode === 'nat' ? resolveNodeNetwork(db, node.id, 'nat') : dedicated;
  const resolve = entry => addressNetwork(binding, entry, dedicated);
  const { ipv4, ipv6 } = selectedAddresses(db, node.id, spec, entry => bridges.includes(resolve(entry).bridge));
  const nic4 = resolve(ipv4);
  const nic6 = resolve(ipv6);
  const separate = ipv4 && ipv6 && (spec.networkMode === 'nat' || nic4.bridge !== nic6.bridge || nic4.vlanTag !== nic6.vlanTag);
  const v4 = ipv4 ? `ip=${ipv4.ip}/${ipv4.prefix || 24}${ipv4.gateway ? ',gw=' + ipv4.gateway : ''}` : '';
  const v6 = ipv6 ? `ip6=${ipv6.ip}/${ipv6.prefix || 64}${ipv6.gateway ? ',gw6=' + ipv6.gateway : ''}` : '';
  const nics = [{
    ...(ipv4 ? nic4 : nic6),
    ipconfig: separate ? v4 : [v4, v6].filter(Boolean).join(','),
  }];
  if (separate) nics.push({ ...nic6, ipconfig: v6 });
  if (nics.some(nic => !bridges.includes(nic.bridge))) {
    throw error(409, 'VM_CREATE_NETWORK_UNAVAILABLE', '所选 IP 对应的网桥在该节点不可用');
  }
  return { nics, nameserver: node.pve?.nameserver || '', bandwidthMbps, addresses: [ipv4, ipv6].filter(Boolean) };
}

export function releaseAdminVmAddresses(db, job, { cooldown = false } = {}) {
  for (const id of job.reservedIpIds || []) {
    const entry = db.ipAddresses.find(row => row.id === id && row.status === 'reserved' && !row.instanceId && !row.orderId);
    if (!entry) continue;
    if (cooldown) releaseAddress(db, entry);
    else Object.assign(entry, { status: 'available', updatedAt: now() });
  }
  delete job.reservedIpIds;
}

export const isAdminVmAddressReserved = (db, id) => db.asyncJobs.some(job =>
  job.type === VM_CREATE_JOB && job.reservedIpIds?.includes(id));

export function registerAdminVmCreationRoutes(addRoute, { invalid, text, choose, integer, decimal }) {
  addRoute('GET', '/admin/pve/create-options', 'admin', '?nodeId= → VmCreationOptions', async c => {
    const nodeId = text(c.url.searchParams.get('nodeId'), 'nodeId', 1, 64);
    const { node, driver } = vmCreationTarget(c.db, c.vault, c.directPve, nodeId);
    const [{ vmids, ...options }, vmid] = await Promise.all([driver.vmCreationOptions(), driver.nextVmId()]);
    const assignments = {
      users: c.db.users.filter(row => assignableOwner(c.user, row)).map(({ id, name, email }) => ({ id, name, email })),
      products: c.db.products.filter(row => assignableProduct(nodeId, row)).map(({ id, name, networkMode }) => ({ id, name, networkMode })),
      canSetTemplatePassword: Boolean(c.vault),
    };
    if (!node) return { ...options, ...assignments, vmid };
    const names = new Map(options.templates.map(row => [row.vmid, row.name]));
    const canDownload = canDownloadTemplate(node);
    const availableBridges = new Set(options.bridges);
    const bindings = { nat: resolveNodeNetwork(c.db, nodeId, 'nat'), dedicated: resolveNodeNetwork(c.db, nodeId, 'dedicated') };
    const ipAddresses = c.db.ipAddresses.filter(row => {
      if (row.nodeId !== nodeId || !isAddressAvailable(row)) return false;
      const binding = row.poolType === 'nat' ? bindings.nat : bindings.dedicated;
      return availableBridges.has(addressNetwork(binding, row).bridge);
    })
      .map(({ id, ip, prefix, poolType }) => ({ id, ip, prefix, poolType }));
    const cloud = cloudTemplates(c.db, node).map(asset => {
      const cache = verifiedTemplateCache(c.db, node, asset);
      const cached = Boolean(cache && names.get(cache.vmid) === importedTemplateName(cacheKeyFor(node, asset)));
      return { key: asset.key, name: cloudBindingName(asset), alias: asset.alias, tag: asset.tag, cached, available: cached || canDownload };
    });
    return { ...options, ...assignments, cloudTemplates: cloud, ipAddresses, vmid };
  });

  addRoute('POST', '/admin/pve/vms', 'admin', 'VmCreationInput → { job }', c => {
    const body = c.body;
    const nodeId = text(body.nodeId, 'nodeId', 1, 64);
    const mode = choose(body.mode, 'mode', ['custom', 'template']);
    const usesCloud = mode === 'template' && body.cloudTemplateKey != null;
    const vmid = String(body.vmid ?? '');
    if ((!usesCloud || vmid) && !vmidPattern.test(vmid)) invalid('vmid');
    const name = text(body.name, 'name', 1, 63);
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(name)) invalid('name');
    const spec = { mode, vmid, name };
    if (body.userId != null || body.productId != null || body.expiresAt != null) {
      const userId = integer(body.userId, 'userId', 1);
      const productId = integer(body.productId, 'productId', 1);
      const user = c.db.users.find(row => row.id === userId && assignableOwner(c.user, row));
      const product = c.db.products.find(row => row.id === productId && assignableProduct(nodeId, row));
      if (!user) throw error(404, 'USER_NOT_FOUND', '请选择有效的实例归属用户');
      if (!product) throw error(404, 'PRODUCT_NOT_FOUND', '请选择有效的云服务器商品');
      const expiresAt = body.expiresAt === '' || body.expiresAt == null ? '' : String(body.expiresAt);
      const expiryTime = expiresAt ? Date.parse(`${expiresAt}T23:59:59.999Z`) : NaN;
      if (expiresAt && (!/^\d{4}-\d{2}-\d{2}$/.test(expiresAt) || !Number.isFinite(expiryTime)
          || new Date(expiryTime).toISOString().slice(0, 10) !== expiresAt)) invalid('expiresAt');
      spec.assignment = { userId, productId, actorId: c.user.id, identity: secret(16),
        expiresAt: expiresAt ? new Date(`${expiresAt}T23:59:59.999+08:00`).toISOString() : '' };
    }
    if (body.securityGroupId != null) {
      if (!spec.assignment) invalid('securityGroupId');
      spec.securityGroupId = integer(body.securityGroupId, 'securityGroupId', 1);
      if (!c.db.groups.some(row => row.id === spec.securityGroupId && row.userId === spec.assignment.userId)) {
        throw error(409, 'VM_CREATE_GROUP_UNAVAILABLE', '请选择归属用户的安全组');
      }
    }
    const { node, driver, scope } = vmCreationTarget(c.db, c.vault, c.directPve, nodeId);
    if (usesCloud) {
      if (body.templateVmid != null || !/^[a-f0-9]{64}$/.test(String(body.cloudTemplateKey))) invalid('cloudTemplateKey');
      const asset = cloudTemplates(c.db, node).find(row => row.key === body.cloudTemplateKey);
      if (!asset || (!canDownloadTemplate(node) && !verifiedTemplateCache(c.db, node, asset))) {
        throw error(409, 'VM_CREATE_TEMPLATE_UNAVAILABLE', '所选云端模板在此节点不可用');
      }
      spec.template = { asset, bindingAlias: cloudBindingName(asset), nodeId, nodeScope: templateNodeScope(node) };
    } else if (mode === 'template') {
      spec.templateVmid = String(body.templateVmid ?? '');
      if (!vmidPattern.test(spec.templateVmid) || vmid === spec.templateVmid) invalid('templateVmid');
    }
    if (mode === 'custom' || body.cores != null) spec.cores = integer(body.cores, 'cores', 1, 128);
    if (mode === 'custom' || body.memoryMB != null) spec.memoryMB = integer(body.memoryMB, 'memoryMB', 256, 1048576);
    if (mode === 'custom' || body.diskGB != null) spec.diskGB = integer(body.diskGB, 'diskGB', 1, 4096);
    if (mode === 'custom' || body.storage) {
      spec.storage = text(body.storage, 'storage', 1, 64);
      if (!idPattern.test(spec.storage)) invalid('storage');
    }
    const hardware = {
      osType: ['l26', 'win11', 'win10', 'other'], machine: ['pc', 'q35'], bios: ['seabios', 'ovmf'],
      cpuType: ['host', 'x86-64-v2-AES', 'x86-64-v3', 'kvm64'],
      netModel: ['virtio', 'e1000', 'e1000e', 'vmxnet3', 'rtl8139'],
    };
    for (const [key, choices] of Object.entries(hardware)) {
      if (body[key] == null) continue;
      if (mode !== 'custom') invalid(key);
      spec[key] = choose(body[key], key, choices);
    }
    if (mode === 'custom') {
      spec.bridge = text(body.bridge ?? '', 'bridge', 0, 64);
      spec.iso = text(body.iso ?? '', 'iso', 0, 500);
      if (body.tpm != null) {
        if (typeof body.tpm !== 'boolean') invalid('tpm');
        spec.tpm = body.tpm;
      }
      if (spec.bridge && !idPattern.test(spec.bridge)) invalid('bridge');
      if (spec.iso && !/^[A-Za-z0-9][A-Za-z0-9_.-]*:iso\/[^/\\,\r\n\0]+\.iso$/i.test(spec.iso)) invalid('iso');
    }
    if (body.networkMode != null || body.ipv4Id != null || body.ipv6Id != null) {
      spec.networkMode = choose(body.networkMode, 'networkMode', ['nat', 'dedicated']);
      if (!node || !spec.assignment) invalid('networkMode');
      spec.ipv4Id = text(body.ipv4Id ?? '', 'ipv4Id', 0, 64);
      spec.ipv6Id = text(body.ipv6Id ?? '', 'ipv6Id', 0, 64);
      if (!spec.ipv4Id && (spec.networkMode === 'nat' || !spec.ipv6Id)) invalid('ipv4Id');
      selectedAddresses(c.db, nodeId, spec);
    }
    if (body.dataDiskGB != null) spec.dataDiskGB = integer(body.dataDiskGB, 'dataDiskGB', 1, 4096);
    if (body.dataDiskStorage != null) {
      if (!spec.dataDiskGB) invalid('dataDiskStorage');
      spec.dataDiskStorage = text(body.dataDiskStorage, 'dataDiskStorage', 1, 64);
      if (!idPattern.test(spec.dataDiskStorage)) invalid('dataDiskStorage');
    }
    if (body.bandwidthMbps != null) spec.bandwidthMbps = integer(body.bandwidthMbps, 'bandwidthMbps', 0, 1000000);
    if (spec.bandwidthMbps > 0 && mode === 'custom' && !spec.networkMode && !spec.bridge) invalid('bandwidthMbps');
    if (body.trafficGB != null) {
      if (!spec.assignment) invalid('trafficGB');
      spec.trafficGB = integer(body.trafficGB, 'trafficGB', 0, 100000000);
    }
    if (body.cpuUnits != null) spec.cpuUnits = integer(body.cpuUnits, 'cpuUnits', 1, 10000);
    if (body.cpuLimit != null) spec.cpuLimit = decimal(body.cpuLimit, 'cpuLimit', 0, 128);
    if (body.diskIoLimits != null) spec.diskIoLimits = normalizeDiskIoLimits(body.diskIoLimits);
    if (body.useDefaultDiskIo != null) {
      if (typeof body.useDefaultDiskIo !== 'boolean'
        || (body.useDefaultDiskIo && (!spec.assignment || spec.diskIoLimits))) invalid('useDefaultDiskIo');
      spec.useDefaultDiskIo = body.useDefaultDiskIo;
    }
    let adminVmPasswordEnc;
    if (body.initialPassword != null && body.initialPassword !== '') {
      if (mode !== 'template' || !spec.assignment || typeof body.initialPassword !== 'string'
        || !/^[!-~]{12,64}$/.test(body.initialPassword)) invalid('initialPassword');
      if (!c.vault) throw error(503, 'VAULT_UNAVAILABLE', '暂时无法安全保存登录密码');
      adminVmPasswordEnc = c.vault.encrypt(body.initialPassword);
    }
    if (body.startAfterCreate != null) {
      if (typeof body.startAfterCreate !== 'boolean') invalid('startAfterCreate');
      spec.startAfterCreate = body.startAfterCreate;
    }
    if (!spec.assignment) spec.identity = secret(16);
    const job = c.write(db => {
      if (vmid && vmidOccupied(db, nodeId, driver.nodeName, vmid)) throw vmidTaken();
      const queued = addPendingJob(db, {
        type: VM_CREATE_JOB, targetType: 'node', targetId: nodeId, payload: { ...spec, scope },
      });
      if (adminVmPasswordEnc) queued.adminVmPasswordEnc = adminVmPasswordEnc;
      log(db, c.user, `提交创建虚拟机 ${nodeId}/${vmid || name}（任务 #${queued.id}）`);
      return queued;
    });
    queueMicrotask(() => wakeJobWorkers(c.store));
    return { job: publicAdminVmJob(job) };
  });
}

export function createAdminVmJobHandlers({ store, vault, directPve }) {
  return {
    [VM_CREATE_JOB]: async job => {
      const { targetId: nodeId, payload: spec } = job;
      const { node, driver, scope } = vmCreationTarget(store.read(), vault, directPve(), nodeId);
      const reject = (code, message) => Object.assign(error(409, code, message), { retryable: false });
      if (scope !== spec.scope) throw reject('VM_CREATE_NODE_CHANGED', '计算节点连接已变更');
      const initialPassword = job.adminVmPasswordEnc ? vault.decrypt(job.adminVmPasswordEnc) : '';
      const assignmentFor = db => {
        const actor = db.users.find(row => row.id === spec.assignment.actorId && !row.disabled && row.role === 'admin');
        const owner = actor && db.users.find(row => row.id === spec.assignment.userId && assignableOwner(actor, row));
        const product = db.products.find(row => row.id === spec.assignment.productId
          && assignableProduct(nodeId, row, { includeDeleted: true }));
        if (!owner || !product) throw reject('VM_CREATE_ASSIGNMENT_CHANGED', '实例归属用户或商品已不可用');
        const group = spec.securityGroupId && db.groups.find(row => row.id === spec.securityGroupId && row.userId === owner.id);
        if (spec.securityGroupId && !group) throw reject('VM_CREATE_GROUP_UNAVAILABLE', '请选择归属用户的安全组');
        return { actor, owner, product, group };
      };
      let upid = job.remoteUpid;
      if (!upid) {
        if (job.submissionStarted) {
          throw reject('VM_CREATE_NEEDS_REVIEW', '创建结果待核对，请在 PVE 检查该 VMID');
        }
        let templateVmid = spec.templateVmid;
        let fixedTemplate;
        if (spec.template) {
          const source = resolveDeliveryTemplate(store.read(), { node, image: spec.template.bindingAlias, pinned: spec.template });
          if (!source.remoteTemplate) throw reject('VM_CREATE_TEMPLATE_UNAVAILABLE', '所选云端模板在此节点不可用');
          const prepared = await prepareDeliveryTemplate(store, job, node, driver, source);
          if (prepared.deferred) return prepared;
          templateVmid = prepared.templateVmid;
          if (source.fixedTemplate) fixedTemplate = source.remoteTemplate;
        }
        const vmid = spec.vmid || await driver.nextVmId();
        if (!vmidPattern.test(vmid)) throw reject('VM_CREATE_VMID_TAKEN', '此 VMID 已被占用，请选择其他 VMID');
        const options = await driver.vmCreationOptions({ isos: Boolean(spec.iso) });
        if (options.vmids.includes(vmid)) throw Object.assign(vmidTaken(), { retryable: Boolean(!spec.vmid) });
        if (spec.mode === 'template' && !options.templates.some(template => template.vmid === templateVmid)) {
          throw reject('VM_CREATE_TEMPLATE_UNAVAILABLE', '所选 PVE 模板已不可用');
        }
        if ((spec.storage && !options.storages.includes(spec.storage))
            || (spec.dataDiskStorage && !options.storages.includes(spec.dataDiskStorage))
            || (!spec.networkMode && spec.bridge && !options.bridges.includes(spec.bridge)) || (spec.iso && !options.isos.includes(spec.iso))) {
          throw reject('VM_CREATE_RESOURCE_UNAVAILABLE', '所选磁盘存储、网桥或 ISO 已不可用');
        }
        let dataDiskSlot;
        const dataDiskStorage = spec.dataDiskStorage || spec.storage
          || (options.storages.includes(options.defaultStorage) ? options.defaultStorage : options.storages[0]);
        if (fixedTemplate || (spec.mode === 'template' && (spec.diskGB || spec.dataDiskGB || initialPassword
            || (spec.bandwidthMbps > 0 && !spec.networkMode)))) {
          const config = await driver.config(templateVmid);
          if (fixedTemplate && (config.ostype !== fixedTemplate.ostype || config.citype !== 'configdrive2')) {
            throw reject('PVE_TEMPLATE_OS_MISMATCH', '固定 Windows 模板的系统类型或 ConfigDrive2 不匹配');
          }
          if (spec.diskGB) {
            const disk = pveVmDisks(config).find(item => item.system);
            if (!disk?.sizeGB || disk.sizeGB > spec.diskGB) {
              throw reject('VM_CREATE_TEMPLATE_DISK_SIZE', '系统盘容量不能小于模板的系统盘，或模板容量无法读取');
            }
          }
          if (spec.dataDiskGB) dataDiskSlot = adminVmDataDiskSlot(config);
          if (spec.bandwidthMbps > 0 && !spec.networkMode && !pveNicSlots(config).length) {
            throw reject('VM_CREATE_BANDWIDTH_WITHOUT_NIC', '所选模板没有网卡，无法设置带宽上限');
          }
          if (initialPassword && (!hasPveCloudInit(config) || /(?:^|,)user=/.test(config.cicustom || '')
              || (guestFamily(config) === 'windows' && config.citype !== 'configdrive2'))) {
            throw reject('VM_CREATE_PASSWORD_UNSUPPORTED', '所选模板的 Cloud-Init 配置不支持设置登录密码');
          }
          if (initialPassword && guestFamily(config) === 'windows' && !validWindowsPassword(initialPassword)) {
            throw reject('VM_CREATE_WINDOWS_PASSWORD', 'Windows 密码需包含大写字母、小写字母、数字、符号中的至少三类，且不能包含 Administrator');
          }
        }
        if (spec.dataDiskGB && !options.storages.includes(dataDiskStorage)) {
          throw reject('VM_CREATE_RESOURCE_UNAVAILABLE', '所选磁盘存储、网桥或 ISO 已不可用');
        }
        const current = vmCreationTarget(store.read(), vault, directPve(), nodeId);
        if (current.scope !== spec.scope || (spec.template && templateNodeScope(current.node) !== spec.template.nodeScope)) {
          throw reject('VM_CREATE_NODE_CHANGED', '计算节点连接已变更');
        }
        // Persist the external write boundary before calling PVE. A restarted worker
        // can resume a known UPID and never submit an ambiguous create a second time.
        const submission = store.write(db => {
          if (vmidOccupied(db, nodeId, driver.nodeName, vmid, job.id)) {
            throw Object.assign(vmidTaken(), { retryable: Boolean(!spec.vmid) });
          }
          const assignment = spec.assignment && assignmentFor(db);
          const row = db.asyncJobs.find(row => row.id === job.id);
          const diskIoLimits = spec.diskIoLimits || (spec.useDefaultDiskIo && assignment
            ? deliveryDiskIoLimits(current.node, assignment.product, spec.networkMode || assignment.product.networkMode) : null);
          if (diskIoLimits) row.appliedDiskIoLimits = diskIoLimits;
          let network;
          if (spec.networkMode) {
            try {
              network = managedNetwork(db, current.node, spec, options.bridges, Number(spec.bandwidthMbps ?? assignment.product.bandwidth ?? 0));
            }
            catch (cause) { throw Object.assign(cause, { retryable: false }); }
          }
          if (spec.dataDiskGB) Object.assign(row.payload, { dataDiskStorage, ...(dataDiskSlot && { dataDiskSlot }) });
          if (network) {
            row.reservedIpIds = network.addresses.map(entry => entry.id);
            for (const entry of network.addresses) Object.assign(entry, { status: 'reserved', cooldownUntil: '', updatedAt: now() });
            const { addresses, ...settings } = network;
            row.payload.network = settings;
          }
          row.payload.vmid = vmid;
          row.submissionStarted = true;
          return { diskIoLimits, network: row.payload.network, bandwidthMbps: spec.bandwidthMbps
            ?? (spec.mode === 'custom' && spec.bridge && assignment ? Number(assignment.product.bandwidth || 0) : undefined) };
        });
        await store.persist?.();
        try {
          const identity = spec.assignment?.identity || spec.identity;
          upid = await current.driver.submitVmCreation({ ...spec, vmid, templateVmid, ...submission, identity, dataDiskStorage });
        } catch (cause) {
          if (cause.code === 'PVE_HTTP_ERROR' && cause.status < 500) {
            if (submission.network) store.write(db => releaseAdminVmAddresses(db, db.asyncJobs.find(row => row.id === job.id)));
            throw Object.assign(cause, { retryable: false });
          }
          throw reject('VM_CREATE_NEEDS_REVIEW', '创建结果待核对，请在 PVE 检查该 VMID');
        }
        if (typeof upid !== 'string' || !upid.startsWith('UPID:')) {
          throw reject('VM_CREATE_NEEDS_REVIEW', '创建结果待核对，请在 PVE 检查该 VMID');
        }
        store.write(db => { db.asyncJobs.find(row => row.id === job.id).remoteUpid = upid; });
        await store.persist?.();
      }
      const task = await driver.vmCreationTask(upid);
      if (task?.status === 'running') return { deferred: true, retryAfterMs: 5000, message: '等待 PVE 创建虚拟机' };
      if (task?.status !== 'stopped') throw error(502, 'VM_CREATE_TASK_UNKNOWN', '无法读取 PVE 创建任务状态');
      const savedJob = store.read().asyncJobs.find(row => row.id === job.id);
      const vmid = savedJob.payload.vmid;
      if (task.exitstatus !== 'OK') {
        if (savedJob.reservedIpIds?.length) {
          // The VM may have been partially created. Release only after confirming its VMID is absent.
          const vms = await driver.listVms();
          if (!vms.some(vm => vm.vmid === vmid)) store.write(db => releaseAdminVmAddresses(db, db.asyncJobs.find(row => row.id === job.id)));
        }
        throw reject('VM_CREATE_TASK_FAILED', task.exitstatus || 'PVE 创建虚拟机失败');
      }
      const result = { nodeId, vmid, name: spec.name };
      if (!spec.assignment && !spec.identity) return result;
      if (savedJob.instanceId) return { ...result, instanceId: savedJob.instanceId };
      if (spec.assignment) assignmentFor(store.read());

      let config = await driver.config(vmid);
      const identity = spec.assignment?.identity || spec.identity;
      if (!identity || !matchesVmIdentity(config, identity)) throw reject('VM_CREATE_NEEDS_REVIEW', '创建结果待核对，请在 PVE 检查该 VMID');
      const diskIoPolicy = savedJob.appliedDiskIoLimits;
      if (spec.mode === 'template' && !savedJob.configurationApplied && (spec.cores || spec.memoryMB || spec.diskGB
          || spec.dataDiskGB || spec.bandwidthMbps != null || savedJob.payload.network || initialPassword
          || spec.cpuUnits != null || spec.cpuLimit != null || diskIoPolicy)) {
        config = await driver.configureAdminVm(vmid, { ...savedJob.payload, diskIoLimits: diskIoPolicy, initialPassword }, config);
        if (!matchesVmIdentity(config, identity)) throw reject('VM_CREATE_NEEDS_REVIEW', '创建结果待核对，请在 PVE 检查该 VMID');
        store.write(db => { db.asyncJobs.find(row => row.id === job.id).configurationApplied = true; });
        await store.persist?.();
      }
      const confirmedAddresses = (db, detected) => (savedJob.reservedIpIds || []).map(id => {
        const entry = db.ipAddresses.find(row => row.id === id && row.status === 'reserved' && !row.instanceId && !row.orderId);
        if (!entry) throw ipUnavailable();
        const field = entry.poolType === 'ipv6' ? 'ipv6' : 'ip';
        if (!detected.nics.some(nic => canonicalIpAddress(nic[field]) === canonicalIpAddress(entry.ip))) {
          throw error(502, 'VM_CREATE_IP_UNCONFIRMED', 'PVE 中未确认所选 IP，暂未登记实例');
        }
        return entry;
      });
      let vm = await driver.status(vmid);
      const detected = extractPveVmSpecs(config, vm);
      if (diskIoPolicy && !diskIoConfigMatches(config, diskIoPolicy)) {
        throw error(502, 'VM_CREATE_DISK_IO_UNCONFIRMED', '无法确认虚拟机的磁盘 I/O 限制');
      }
      if (spec.dataDiskGB) {
        const slot = savedJob.payload.dataDiskSlot || 'scsi1';
        if (!pveVmDisks(config).some(disk => disk.slot === slot && !disk.system && disk.sizeGB === spec.dataDiskGB)) {
          throw error(502, 'VM_CREATE_DATA_DISK_UNCONFIRMED', '无法核对新数据盘的槽位或容量');
        }
      }
      confirmedAddresses(store.read(), detected);
      let firewall;
      if (spec.securityGroupId) {
        const { group } = assignmentFor(store.read());
        if (!detected.nics.length) throw reject('VM_CREATE_GROUP_WITHOUT_NIC', '虚拟机没有网卡，无法同步安全组');
        try { firewall = await applyPveSecurityGroup(driver, vmid, group); }
        catch { throw error(502, 'FIREWALL_SYNC_FAILED', '节点未确认安全组规则已全部生效，可以重试同步'); }
      }
      if (spec.startAfterCreate && vm?.status !== 'running') {
        vm = await driver.start(vmid);
        if (vm?.status !== 'running') throw error(502, 'VM_CREATE_START_UNCONFIRMED', '虚拟机已创建，暂未确认启动成功');
      }
      if (!spec.assignment) return result;
      const { expiresAt } = spec.assignment;
      const instanceId = store.write(db => {
        if (vmidOccupied(db, nodeId, driver.nodeName, vmid, job.id)) throw vmidTaken();
        const { actor, owner, product } = assignmentFor(db);
        const deliveredAt = now();
        const resources = { cpu: detected.cpus, memory: detected.memoryGB, disk: detected.diskGB,
          bandwidth: spec.bandwidthMbps ?? savedJob.payload.network?.bandwidthMbps ?? detected.bandwidthMbps ?? 0 };
        const traffic = spec.trafficGB ?? Number(product.traffic || 0);
        const natBridge = node && resolveNodeNetwork(db, node.id, 'nat').bridge;
        const networkMode = spec.networkMode || detectedPveNetworkMode(detected, natBridge) || product.networkMode || 'nat';
        const queued = db.asyncJobs.find(row => row.id === job.id);
        const addresses = confirmedAddresses(db, detected);
        const ipv4 = spec.networkMode ? addresses.find(entry => entry.poolType !== 'ipv6')?.ip
          : networkMode === 'nat' ? detected.ip : detected.publicIpv4;
        const ipv6 = spec.networkMode ? addresses.find(entry => entry.poolType === 'ipv6')?.ip : detected.ipv6;
        const primaryNic = detected.nics[0];
        const secondNic = detected.nics[1];
        const ipv6Nic = detected.nics.find(nic => nic.ipv6 && canonicalIpAddress(nic.ipv6) === canonicalIpAddress(ipv6));
        const instance = addRow(db, 'instances', {
          createdAt: deliveredAt, userId: owner.id, orderId: null, productId: product.id,
          product: { ...structuredClone(product), ...resources, traffic, networkMode }, node: nodeId, externalId: vmid,
          driverType: 'pve', provisionMode: 'pve', name: detected.name || spec.name, kind: 'cloud', region: product.region || '',
          image: product.images?.[0] || '', monthlyPrice: Number(product.monthlyPrice || 0), autoRenew: false,
          expiresAt, serviceStartedAt: deliveredAt, status: vm?.status === 'running' ? 'active' : 'stopped', networkMode,
          spec: resources, trafficLimitBytes: traffic * 1024 ** 3,
          trafficResetAt: new Date(Date.parse(deliveredAt) + BILLING_MONTH).toISOString(),
          ip: ipv4 || ipv6 || '', ipv4: ipv4 || '',
          ...(ipv4 && { ipv4Addresses: [ipv4] }), ...(ipv6 && { ipv6, ipv6Addresses: [ipv6] }),
          ...(detected.nics.length && { networkNics: detected.nics, bridge: detected.bridge, bridge1: detected.bridge1, dualNic: detected.nics.length > 1 }),
          networkProfile: {
            bridge: detected.bridge || '', vlanTag: primaryNic?.vlanTag ?? null,
            type: node ? resolveNodeNetwork(db, node.id, networkMode).type : '', mode: networkMode,
            gateway: primaryNic?.gateway || '', prefix: primaryNic?.prefix || 24,
            ...(secondNic && { bridge1: secondNic.bridge, vlanTag1: secondNic.vlanTag ?? null }),
            ...(ipv6 && { ipv6Mode: 'pool', ipv6Gateway: ipv6Nic?.ipv6Gateway || '', ipv6Prefix: ipv6Nic?.ipv6Prefix || 64 }),
          },
          ...(detected.dataDiskGB > 0 && { options: { dataDisk: detected.dataDiskGB } }), initialUser: detected.cloudUser,
          ...(diskIoPolicy && { diskIoPolicy, diskIoOverride: spec.diskIoLimits || null }),
          guestOsFamily: guestFamily(config), ...(queued.adminVmPasswordEnc && { initialPasswordEnc: queued.adminVmPasswordEnc, rootPasswordSet: true }),
          ...(firewall && { securityGroupId: spec.securityGroupId, ...firewall }),
          pve: { node: driver.nodeName, nodeId, vmid, identity, name: detected.name || spec.name, cpus: resources.cpu,
            maxmem: Number(vm?.maxmem || Number(config.memory) * 1024 ** 2 || resources.memory * 1024 ** 3),
            maxdisk: Number(vm?.maxdisk || resources.disk * 1024 ** 3), checkedAt: deliveredAt,
            ...(detected.dataDiskSlot && { dataDiskSlot: detected.dataDiskSlot }) },
        });
        for (const entry of addresses) {
          Object.assign(entry, { instanceId: instance.id, status: 'allocated', updatedAt: now() });
        }
        if (node?.ikuai?.publicHost && spec.networkMode === 'nat' && ipv4) {
          queueInstanceNat(db, instance, node);
        }
        delete queued.reservedIpIds;
        delete queued.adminVmPasswordEnc;
        queued.instanceId = instance.id;
        log(db, actor, `管理员直接开通实例 #${instance.id}（无订单）`, { instanceId: instance.id });
        return instance.id;
      });
      return { ...result, instanceId };
    },
  };
}
