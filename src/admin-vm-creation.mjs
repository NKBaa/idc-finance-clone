import { createHash } from 'node:crypto';
import { addPendingJob, wakeJobWorkers } from './jobs.mjs';
import { createNodeDriver } from './node-management.mjs';
import { log } from './store.mjs';
import { approvedCloudTemplates, canDownloadTemplate, cloudBindingName, importedTemplateName, cacheKeyFor, prepareDeliveryTemplate, resolveDeliveryTemplate, templateNodeScope, verifiedReleaseAsset, verifiedTemplateCache } from './template-delivery.mjs';

export const VM_CREATE_JOB = 'admin_vm_create';
const activeJob = job => job.type === VM_CREATE_JOB && ['pending', 'running'].includes(job.status);
const error = (status, code, message) => Object.assign(new Error(message), { status, code });
const vmidPattern = /^[1-9]\d{2,8}$/;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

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
    if (!node) return { ...options, vmid };
    const names = new Map(options.templates.map(row => [row.vmid, row.name]));
    const canDownload = canDownloadTemplate(node);
    const cloud = cloudTemplates(c.db, node).map(asset => {
      const cache = verifiedTemplateCache(c.db, node, asset);
      const cached = Boolean(cache && names.get(cache.vmid) === importedTemplateName(cacheKeyFor(node, asset)));
      return { key: asset.key, name: cloudBindingName(asset), alias: asset.alias, tag: asset.tag, cached, available: cached || canDownload };
    });
    return { ...options, cloudTemplates: cloud, vmid };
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
          const row = db.asyncJobs.find(row => row.id === job.id);
          row.payload.vmid = vmid;
          row.submissionStarted = true;
        });
        await store.persist?.();
        try {
          upid = await current.driver.submitVmCreation({ ...spec, vmid, templateVmid });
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
      return { nodeId, vmid: store.read().asyncJobs.find(row => row.id === job.id).payload.vmid, name: spec.name };
    },
  };
}
