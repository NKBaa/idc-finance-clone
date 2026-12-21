import { createHash } from 'node:crypto';
import { addPendingJob, wakeJobWorkers } from './jobs.mjs';
import { resolvePveImageSource } from './node-management.mjs';
import { now } from './store.mjs';
import { TEMPLATE_REPO, WINDOWS_RELEASE_TEMPLATES, normalizeMultipartAsset, registeredMultipartAsset } from './windows-release-templates.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const imageKey = value => String(value || '').trim().toLowerCase().replace(/[\s_.-]+/g, '-');
const VMID = /^[1-9]\d{2,8}$/;
const ACTIVE = new Set(['pending', 'running']);

// A single-file Release needs a fixed URL and a digest from the approved repository.
export function verifiedReleaseAsset(item) {
  if (!item) return null;
  if (item.archiveKind === 'multipart') {
    const registered = registeredMultipartAsset(item.id, item.url);
    return registered?.key === normalizeMultipartAsset(item)?.key ? registered : null;
  }
  const { tag, filename, sizeBytes } = item;
  const sha256 = typeof item.sha256 === 'string' ? item.sha256.toLowerCase() : '';
  const alias = String(item.alias || '').trim().slice(0, 80);
  if (!/^[\w.-]{1,80}$/.test(tag || '') || ['.', '..', 'latest'].includes(tag)
    || !/^[\w.-]{1,190}\.vma(?:\.zst|\.gz|\.lzo)?$/i.test(filename || '')
    || !/^[a-f0-9]{64}$/.test(sha256) || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || !alias || item.ostype !== 'l26') return null;
  const url = 'https://github.com/' + TEMPLATE_REPO + '/releases/download/' + tag + '/' + filename;
  if (item.url !== url) return null;
  const name = alias.replace(/^ubuntu[- ](\d+\.\d+)$/i, 'Ubuntu $1').replace(/^debian[- ](\d+(?:\.\d+)?)$/i, 'Debian $1');
  return { alias: name, url, filename, ostype: 'l26', osFamily: 'linux', archiveKind: 'single', repo: TEMPLATE_REPO, tag, sizeBytes, sha256,
    key: hash([url, filename, sizeBytes, sha256]) };
}

export function approvedCloudTemplates(db) {
  const bundled = WINDOWS_RELEASE_TEMPLATES.map(item => registeredMultipartAsset(item.id));
  return [...bundled, ...(db.templateCatalog?.templates || []).filter(item => item.archiveKind === 'single'
    && verifiedReleaseAsset(item)?.key === item.key)];
}

export const cloudBindingName = asset => asset.bindingAlias || asset.alias;

export function nodeCloudBinding(node, image, { includePrevious = false } = {}) {
  const key = imageKey(image);
  return Object.values(node?.pve?.cloudTemplateBindings || {}).find(asset => imageKey(cloudBindingName(asset)) === key
    || (includePrevious && asset.previousAliases?.some(alias => imageKey(alias) === key))) || null;
}

export const canDownloadTemplate = node => Boolean(node?.ssh?.enabled && node.ssh.hostKeyFingerprint && node.sshAuthEnc);

export function nodeProductTemplates(node) {
  if (node?.driverType !== 'pve') return [];
  const cloud = Object.values(node.pve?.cloudTemplateBindings || {});
  const local = Object.entries(node.pve?.imageSources || {})
    .filter(([alias, ref]) => /^(?:template:)?[1-9]\d{2,8}$/i.test(ref) && !nodeCloudBinding(node, alias))
    .map(([alias]) => ({ alias, source: 'local' }));
  return [...cloud.map(asset => ({ alias: cloudBindingName(asset), source: 'cloud', tag: asset.tag })), ...local];
}

export function verifiedTemplateCache(db, node, asset) {
  const cache = db.nodeTemplateCache?.[cacheKeyFor(node, asset)];
  return cache?.nodeId === node.id && (!asset.archiveKind || (cache.asset?.key === asset.key
    && cache.verifiedSha256 === asset.sha256)) ? cache : null;
}

export function rememberTemplateCatalog(store, catalog) {
  const repo = catalog.repo.toLowerCase();
  if (repo !== TEMPLATE_REPO.toLowerCase()) return store.read().templateCatalog;
  const templates = [];
  const seen = new Set();
  for (const item of catalog.templates) {
    const release = item.source === 'release' ? verifiedReleaseAsset(item) : null;
    if (release) {
      if (!seen.has(release.key)) templates.push(release);
      seen.add(release.key);
    }
    if (templates.length >= 100) break;
  }
  const previous = store.read().templateCatalog;
  if (catalog.warnings?.length) {
    if (!templates.length && previous) return previous;
    for (const item of previous?.templates || []) {
      if (templates.length >= 100) break;
      if (!seen.has(item.key) && verifiedReleaseAsset(item)?.key === item.key) templates.push(item);
    }
  }
  if (JSON.stringify(previous?.templates) === JSON.stringify(templates)) return previous;
  return store.write(db => db.templateCatalog = { templates, updatedAt: now() });
}

export function templateNodeScope(node) {
  // Old scopes are ambiguous because they did not record the transport.
  return hash([node?.id, node?.createdAt, node?.pve?.endpoint, node?.pve?.nodeName,
    node?.pve?.proxyViaSsh === true, node?.ssh?.host, node?.ssh?.port, node?.ssh?.hostKeyFingerprint]);
}

export function matchesTemplateNodeScope(node, scope, recordedAt) {
  if (!node) return false;
  if (scope === templateNodeScope(node)) return true;
  // Legacy snapshots lack the transport. Only reuse them when the node record predates the snapshot.
  if (!(Date.parse(node.updatedAt) < Date.parse(recordedAt))) return false;
  return scope === hash([node.id, node.pve?.endpoint, node.pve?.nodeName,
    node.ssh?.host, node.ssh?.port, node.ssh?.hostKeyFingerprint]);
}

export function resolveDeliveryTemplate(db, { image, product, node, pinned, pinnedAt, overrideImportFrom, env = process.env }) {
  const binding = nodeCloudBinding(node, image);
  const snapshot = pinned?.asset || binding;
  if (snapshot) {
    const bindingAlias = pinned?.asset ? pinned.bindingAlias : snapshot.bindingAlias;
    const fixedTemplate = snapshot.archiveKind === 'multipart';
    const required = { cloudTemplate: true, fixedTemplate };
    if (!node?.enabled || node.driverType !== 'pve' || product?.providerId
      || (pinned?.nodeId && pinned.nodeId !== node.id)
      || (pinned?.nodeScope && !matchesTemplateNodeScope(node, pinned.nodeScope, pinnedAt))
      || imageKey(bindingAlias || snapshot.alias) !== imageKey(image)) return required;
    const asset = snapshot.archiveKind ? verifiedReleaseAsset(snapshot) : snapshot;
    if (!asset || snapshot.key !== asset.key) return required;
    const canDownload = canDownloadTemplate(node);
    return { ...required, bindingAlias, canDownload, remoteTemplate: (canDownload || verifiedTemplateCache(db, node, asset)) ? asset : null };
  }
  const knownCloud = Boolean(image && !product?.providerId
    && approvedCloudTemplates(db).some(item => imageKey(item.alias) === imageKey(image)));
  if (node?.driverType !== 'pve' || !image || product?.providerId) {
    return knownCloud ? { cloudTemplate: true } : resolvePveImageSource({ image, product, node, overrideImportFrom, env });
  }
  const managed = Boolean(node.pve?.cloudTemplateBindings);
  const sameProductNode = !product?.nodeId || product.nodeId === node.id;
  if (overrideImportFrom && !managed && !knownCloud) {
    return resolvePveImageSource({ image, product, node, overrideImportFrom, env });
  }
  const local = resolvePveImageSource({ image, product: sameProductNode && !managed && !knownCloud ? product : null,
    node, exactTemplateOnly: true });
  const productTemplate = !managed && !knownCloud && sameProductNode && product?.images?.length === 1
    && imageKey(product.images[0]) === imageKey(image) && VMID.test(String(product.pveTemplateVmid || ''))
    ? String(product.pveTemplateVmid) : undefined;
  return { ...local, templateVmid: local.templateVmid || productTemplate, cloudTemplate: managed || knownCloud };
}

export const hasDeliverySource = source => Boolean(source?.templateVmid || source?.remoteTemplate || source?.importFrom);
export const cacheKeyFor = (node, asset) => hash([templateNodeScope(node), asset.key]);
export const importedTemplateName = key => 'tpl-idc-' + key.slice(0, 40);

export function templateJobInUse(db, id) {
  return (db.asyncJobs || []).some(row => ['provision_instance', 'admin_vm_create', 'instance_transfer_reprovision', 'instance_reinstall'].includes(row.type) && ACTIVE.has(row.status)
    && row.payload?.templateJobId === id);
}

export function orderTemplateProgress(db, order) {
  if (order.status !== 'provisioning') return null;
  const ids = new Set((db.asyncJobs || []).filter(job => job.type === 'provision_instance' && ACTIVE.has(job.status)
    && job.targetId === String(order.id)).map(job => job.payload?.templateJobId).filter(Boolean));
  const download = (db.asyncJobs || []).find(job => ids.has(job.id) && ACTIVE.has(job.status));
  if (!download) return null;
  const { phase, bytes, total, percent } = download.progress || {};
  return { phase: download.status === 'pending' ? 'queued' : phase || 'downloading',
    bytes: bytes || 0, total: total || download.payload?.sizeBytes || 0, percent: percent ?? null };
}

export async function confirmedTemplate(driver, vmid, name = '') {
  if (!VMID.test(String(vmid || ''))) return false;
  // qemu inventory is scoped to the intended node and includes its template flag.
  const vm = (await driver.listVms()).find(row => String(row.vmid) === String(vmid));
  return [true, 1, '1'].includes(vm?.template) && (!name || vm.name === name);
}

export async function prepareDeliveryTemplate(store, job, node, driver, source) {
  if (source.templateVmid && await confirmedTemplate(driver, source.templateVmid)) return source;
  if (!source.remoteTemplate) {
    if (!source.templateVmid) return source;
    throw Object.assign(new Error('所选系统映射的模板在目标节点不存在或不再是模板'),
      { code: 'PVE_TEMPLATE_IMPORT_FAILED', retryable: false });
  }
  const asset = source.remoteTemplate;
  const key = cacheKeyFor(node, asset);
  const cache = verifiedTemplateCache(store.read(), node, asset);
  if (cache && await confirmedTemplate(driver, cache.vmid, importedTemplateName(key))) {
    return { ...source, templateVmid: cache.vmid };
  }
  if (!source.canDownload) {
    throw Object.assign(new Error('节点没有可用缓存，且未配置 SSH 凭据或可信主机指纹'),
      { code: 'PVE_TEMPLATE_IMPORT_FAILED', retryable: false });
  }
  const requested = store.write(db => {
    const current = db.asyncJobs.find(row => row.id === job.id);
    const previous = db.asyncJobs.find(row => row.id === current.payload.templateJobId && row.payload?.cacheKey === key);
    if (previous && ['failed', 'cancelled'].includes(previous.status)) return { failure: previous.error || '导入已取消' };
    // A completed dependency without a valid node template may have been
    // removed by an administrator. A new task may rebuild it from the same asset.
    let task = db.asyncJobs.find(row => row.type === 'node_template_import' && row.targetId === node.id
      && row.payload?.cacheKey === key && ACTIVE.has(row.status));
    if (!task) task = addPendingJob(db, {
      type: 'node_template_import', targetType: 'node', targetId: node.id,
      payload: { ...asset, nodeId: node.id, cacheKey: key, nodeScope: templateNodeScope(node) },
    });
    current.payload.templateJobId = task.id;
    return { taskId: task.id };
  });
  if (requested.failure) throw Object.assign(new Error('系统模板准备失败：' + requested.failure),
    { code: 'PVE_TEMPLATE_IMPORT_FAILED', retryable: false });
  queueMicrotask(() => wakeJobWorkers(store));
  return { deferred: true, retryAfterMs: 5000, message: '等待节点准备系统模板' };
}

export function clearTemplateCacheForVm(db, nodeId, vmid) {
  for (const [key, entry] of Object.entries(db.nodeTemplateCache || {})) {
    if (entry.nodeId === nodeId && entry.vmid === String(vmid)) delete db.nodeTemplateCache[key];
  }
}
