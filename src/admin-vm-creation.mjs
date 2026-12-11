import { createHash } from 'node:crypto';
import { addPendingJob, wakeJobWorkers } from './jobs.mjs';
import { detectedPveNetworkMode, extractPveVmSpecs } from './compute/pve-driver.mjs';
import { matchesVmIdentity } from './instance-guard.mjs';
import { createNodeDriver } from './node-management.mjs';
import { resolveNodeNetwork } from './network-bindings.mjs';
import { BILLING_MONTH, isLegacyUpstreamProduct } from './refunds.mjs';
import { addRow, log, now, secret } from './store.mjs';
import { approvedCloudTemplates, canDownloadTemplate, cloudBindingName, importedTemplateName, cacheKeyFor, prepareDeliveryTemplate, resolveDeliveryTemplate, templateNodeScope, verifiedReleaseAsset, verifiedTemplateCache } from './template-delivery.mjs';

export const VM_CREATE_JOB = 'admin_vm_create';
const activeJob = job => job.type === VM_CREATE_JOB && ['pending', 'running'].includes(job.status);
const error = (status, code, message) => Object.assign(new Error(message), { status, code });
const vmidPattern = /^[1-9]\d{2,8}$/;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const assignableOwner = (actor, user) => !user.disabled && ['customer', 'admin', 'super_admin'].includes(user.role)
  && (user.role !== 'super_admin' || actor?.role === 'super_admin');
const assignableProduct = (nodeId, product) => product.kind === 'cloud' && !isLegacyUpstreamProduct(product)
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

export function registerAdminVmCreationRoutes(addRoute, { invalid, text, choose, integer }) {
  addRoute('GET', '/admin/pve/create-options', 'admin', '?nodeId= → VmCreationOptions', async c => {
    const nodeId = text(c.url.searchParams.get('nodeId'), 'nodeId', 1, 64);
    const { node, driver } = vmCreationTarget(c.db, c.vault, c.directPve, nodeId);
    const [{ vmids, ...options }, vmid] = await Promise.all([driver.vmCreationOptions(), driver.nextVmId()]);
    const assignments = {
      users: c.db.users.filter(row => assignableOwner(c.user, row)).map(({ id, name, email }) => ({ id, name, email })),
      products: c.db.products.filter(row => assignableProduct(nodeId, row)).map(({ id, name }) => ({ id, name })),
    };
    if (!node) return { ...options, ...assignments, vmid };
    const names = new Map(options.templates.map(row => [row.vmid, row.name]));
    const canDownload = canDownloadTemplate(node);
    const cloud = cloudTemplates(c.db, node).map(asset => {
      const cache = verifiedTemplateCache(c.db, node, asset);
      const cached = Boolean(cache && names.get(cache.vmid) === importedTemplateName(cacheKeyFor(node, asset)));
      return { key: asset.key, name: cloudBindingName(asset), alias: asset.alias, tag: asset.tag, cached, available: cached || canDownload };
    });
    return { ...options, ...assignments, cloudTemplates: cloud, vmid };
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
    } else {
      spec.cores = integer(body.cores, 'cores', 1, 128);
      spec.memoryMB = integer(body.memoryMB, 'memoryMB', 256, 1048576);
      spec.diskGB = integer(body.diskGB, 'diskGB', 1, 4096);
      spec.storage = text(body.storage, 'storage', 1, 64);
      spec.bridge = text(body.bridge ?? '', 'bridge', 0, 64);
      spec.iso = text(body.iso ?? '', 'iso', 0, 500);
      if (!idPattern.test(spec.storage)) invalid('storage');
      if (spec.bridge && !idPattern.test(spec.bridge)) invalid('bridge');
      if (spec.iso && !/^[A-Za-z0-9][A-Za-z0-9_.-]*:iso\/[^/\\,\r\n\0]+\.iso$/i.test(spec.iso)) invalid('iso');
    }
    const job = c.write(db => {
      if (vmid && vmidOccupied(db, nodeId, driver.nodeName, vmid)) throw vmidTaken();
      const queued = addPendingJob(db, {
        type: VM_CREATE_JOB, targetType: 'node', targetId: nodeId, payload: { ...spec, scope },
      });
      log(db, c.user, `提交创建虚拟机 ${nodeId}/${vmid || name}（任务 #${queued.id}）`);
      return queued;
    });
    queueMicrotask(() => wakeJobWorkers(c.store));
    return { job };
  });
}

export function createAdminVmJobHandlers({ store, vault, directPve }) {
  return {
    [VM_CREATE_JOB]: async job => {
      const { targetId: nodeId, payload: spec } = job;
      const { node, driver, scope } = vmCreationTarget(store.read(), vault, directPve(), nodeId);
      const reject = (code, message) => Object.assign(error(409, code, message), { retryable: false });
      if (scope !== spec.scope) throw reject('VM_CREATE_NODE_CHANGED', '计算节点连接已变更');
      const assignmentFor = db => {
        const actor = db.users.find(row => row.id === spec.assignment.actorId && !row.disabled && ['admin', 'super_admin'].includes(row.role));
        const owner = actor && db.users.find(row => row.id === spec.assignment.userId && assignableOwner(actor, row));
        const product = db.products.find(row => row.id === spec.assignment.productId && assignableProduct(nodeId, row));
        if (!owner || !product) throw reject('VM_CREATE_ASSIGNMENT_CHANGED', '实例归属用户或商品已不可用');
        return { actor, owner, product };
      };
      let upid = job.remoteUpid;
      if (!upid) {
        if (job.submissionStarted) {
          throw reject('VM_CREATE_NEEDS_REVIEW', '创建结果待核对，请在 PVE 检查该 VMID');
        }
        let templateVmid = spec.templateVmid;
        if (spec.template) {
          const source = resolveDeliveryTemplate(store.read(), { node, image: spec.template.bindingAlias, pinned: spec.template });
          if (!source.remoteTemplate) throw reject('VM_CREATE_TEMPLATE_UNAVAILABLE', '所选云端模板在此节点不可用');
          const prepared = await prepareDeliveryTemplate(store, job, node, driver, source);
          if (prepared.deferred) return prepared;
          templateVmid = prepared.templateVmid;
          if (source.fixedTemplate) {
            const config = await driver.config(templateVmid);
            if (config.ostype !== source.remoteTemplate.ostype || config.citype !== 'configdrive2') {
              throw reject('PVE_TEMPLATE_OS_MISMATCH', '固定 Windows 模板的系统类型或 ConfigDrive2 不匹配');
            }
          }
        }
        const vmid = spec.vmid || await driver.nextVmId();
        if (!vmidPattern.test(vmid)) throw reject('VM_CREATE_VMID_TAKEN', '此 VMID 已被占用，请选择其他 VMID');
        const options = await driver.vmCreationOptions({ isos: Boolean(spec.iso) });
        if (options.vmids.includes(vmid)) throw Object.assign(vmidTaken(), { retryable: Boolean(!spec.vmid) });
        if (spec.mode === 'template' && !options.templates.some(template => template.vmid === templateVmid)) {
          throw reject('VM_CREATE_TEMPLATE_UNAVAILABLE', '所选 PVE 模板已不可用');
        }
        if (spec.mode === 'custom' && (!options.storages.includes(spec.storage)
            || (spec.bridge && !options.bridges.includes(spec.bridge)) || (spec.iso && !options.isos.includes(spec.iso)))) {
          throw reject('VM_CREATE_RESOURCE_UNAVAILABLE', '所选磁盘存储、网桥或 ISO 已不可用');
        }
        const current = vmCreationTarget(store.read(), vault, directPve(), nodeId);
        if (current.scope !== spec.scope || (spec.template && templateNodeScope(current.node) !== spec.template.nodeScope)) {
          throw reject('VM_CREATE_NODE_CHANGED', '计算节点连接已变更');
        }
        // Persist the external write boundary before calling PVE. A restarted worker
        // can resume a known UPID and never submit an ambiguous create a second time.
        store.write(db => {
          if (vmidOccupied(db, nodeId, driver.nodeName, vmid, job.id)) {
            throw Object.assign(vmidTaken(), { retryable: Boolean(!spec.vmid) });
          }
          if (spec.assignment) assignmentFor(db);
          const row = db.asyncJobs.find(row => row.id === job.id);
          row.payload.vmid = vmid;
          row.submissionStarted = true;
        });
        await store.persist?.();
        try {
          upid = await current.driver.submitVmCreation({ ...spec, vmid, templateVmid, identity: spec.assignment?.identity });
        } catch (cause) {
          if (cause.code === 'PVE_HTTP_ERROR' && cause.status < 500) throw Object.assign(cause, { retryable: false });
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
      if (task.exitstatus !== 'OK') throw reject('VM_CREATE_TASK_FAILED', task.exitstatus || 'PVE 创建虚拟机失败');
      const savedJob = store.read().asyncJobs.find(row => row.id === job.id);
      const vmid = savedJob.payload.vmid;
      const result = { nodeId, vmid, name: spec.name };
      if (!spec.assignment) return result;
      if (savedJob.instanceId) return { ...result, instanceId: savedJob.instanceId };

      const [config, vm] = await Promise.all([driver.config(vmid), driver.status(vmid)]);
      const { identity, expiresAt } = spec.assignment;
      if (!identity || !matchesVmIdentity(config, identity)) throw reject('VM_CREATE_NEEDS_REVIEW', '创建结果待核对，请在 PVE 检查该 VMID');
      const detected = extractPveVmSpecs(config, vm);
      const instanceId = store.write(db => {
        if (vmidOccupied(db, nodeId, driver.nodeName, vmid, job.id)) throw vmidTaken();
        const { actor, owner, product } = assignmentFor(db);
        const deliveredAt = now();
        const resources = { cpu: detected.cpus, memory: detected.memoryGB, disk: detected.diskGB, bandwidth: Number(product.bandwidth || detected.bandwidthMbps || 0) };
        const natBridge = node && resolveNodeNetwork(db, node.id, 'nat').bridge;
        const networkMode = detectedPveNetworkMode(detected, natBridge) || product.networkMode || 'nat';
        const ipv4 = networkMode === 'nat' ? detected.ip : detected.publicIpv4;
        const ipv6 = detected.ipv6;
        const instance = addRow(db, 'instances', {
          createdAt: deliveredAt, userId: owner.id, orderId: null, productId: product.id,
          product: { ...structuredClone(product), ...resources, networkMode }, node: nodeId, externalId: vmid,
          driverType: 'pve', provisionMode: 'pve', name: detected.name || spec.name, kind: 'cloud', region: product.region || '',
          image: product.images?.[0] || '', monthlyPrice: Number(product.monthlyPrice || 0), autoRenew: false,
          expiresAt, serviceStartedAt: deliveredAt, status: vm?.status === 'running' ? 'active' : 'stopped', networkMode,
          spec: resources, trafficLimitBytes: Number(product.traffic || 0) * 1024 ** 3,
          trafficResetAt: new Date(Date.parse(deliveredAt) + BILLING_MONTH).toISOString(),
          ip: ipv4 || ipv6 || '', ipv4: ipv4 || '',
          ...(ipv4 && { ipv4Addresses: [ipv4] }), ...(ipv6 && { ipv6, ipv6Addresses: [ipv6] }),
          ...(detected.nics.length && { networkNics: detected.nics, bridge: detected.bridge, bridge1: detected.bridge1, dualNic: detected.nics.length > 1 }),
          ...(detected.dataDiskGB > 0 && { options: { dataDisk: detected.dataDiskGB } }), initialUser: detected.cloudUser,
          pve: { node: driver.nodeName, nodeId, vmid, identity, name: detected.name || spec.name, cpus: resources.cpu,
            maxmem: Number(vm?.maxmem || Number(config.memory) * 1024 ** 2 || resources.memory * 1024 ** 3),
            maxdisk: Number(vm?.maxdisk || resources.disk * 1024 ** 3), checkedAt: deliveredAt,
            ...(detected.dataDiskSlot && { dataDiskSlot: detected.dataDiskSlot }) },
        });
        db.asyncJobs.find(row => row.id === job.id).instanceId = instance.id;
        log(db, actor, `管理员直接开通实例 #${instance.id}（无订单）`, { instanceId: instance.id });
        return instance.id;
      });
      return { ...result, instanceId };
    },
  };
}
