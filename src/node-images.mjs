import { NODE_IMAGE_SCRIPT } from './node-image-script.mjs';
import { createNodeDriver, nodeSshCredentials, resolveInstanceNode } from './node-management.mjs';
import { runSshCommand } from './node-ssh.mjs';

const STORAGE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const FILENAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$/;
const DISK_FORMAT = /\.(qcow2|img|raw)$/i;
const ARCHIVE_FORMAT = /\.vma(?:\.zst|\.gz|\.lzo)?$/i;
const SOURCE_DIRS = {
  library: '/var/lib/vz/template/idc-images',
  'legacy-iso': '/var/lib/vz/template/iso',
  'legacy-dump': '/var/lib/vz/dump',
};
export const NODE_DOWNLOAD_TYPES = new Set(['node_component_install', 'node_component_delete', 'node_template_import', 'node_image_download']);
const error = (status, code, message) => Object.assign(new Error(message), { status, code });
const storageShared = value => [0, '0', false].includes(value) ? false : [1, '1', true].includes(value) ? true : null;

export function isActiveNodeDownload(job) {
  return NODE_DOWNLOAD_TYPES.has(job.type) && ['pending', 'running'].includes(job.status);
}

function requirePveNode(node) {
  if (node.driverType !== 'pve') throw error(409, 'NODE_IMAGES_UNSUPPORTED', '当前节点驱动不支持镜像文件管理');
}

function targetFor(group, filename, storage = '') {
  const iso = group === 'iso' && STORAGE_ID.test(storage) && /\.iso$/i.test(filename);
  const disk = (group === 'legacy-iso' || group === 'library') && DISK_FORMAT.test(filename);
  const archive = (group === 'library' || (group === 'legacy-dump' && !/^vzdump-/i.test(filename))) && ARCHIVE_FORMAT.test(filename);
  if (typeof filename !== 'string' || !FILENAME.test(filename) || !(iso || disk || archive)) {
    throw error(400, 'IMAGE_INVALID', '镜像文件名称或存储无效');
  }
  return { group, filename, storage: group === 'iso' ? storage : '', volid: group === 'iso' ? storage + ':iso/' + filename : '' };
}

export function parseNodeImageDownload({ url, filename, storage }) {
  let source;
  try { source = new URL(url); } catch { throw error(400, 'IMAGE_URL_INVALID', '请输入有效的 HTTPS 镜像直链'); }
  if (source.protocol !== 'https:' || source.port || source.username || source.password || !/^[a-z0-9.-]+\.[a-z]{2,63}$/i.test(source.hostname)) {
    throw error(400, 'IMAGE_URL_INVALID', '仅支持公网 HTTPS 直链');
  }
  let name = filename;
  if (!name) {
    try { name = decodeURIComponent(source.pathname.split('/').pop()); }
    catch { throw error(400, 'IMAGE_INVALID', '请手动填写保存文件名'); }
  }
  const group = /\.iso$/i.test(name) ? 'iso' : 'library';
  source.hash = '';
  return { ...targetFor(group, name, storage), url: source.href };
}

export async function requireNodeImageTarget(node, vault, target, driverFactory = createNodeDriver, { checkCollision = true } = {}) {
  requirePveNode(node);
  if (!node.ssh?.enabled) throw error(409, 'NODE_SSH_DISABLED', '请先为此计算节点启用 SSH 直连');
  if (target.group !== 'iso') return;
  const driver = driverFactory(node, vault);
  const storages = await driver.listIsoStorages();
  if (!storages.some(row => row.storage === target.storage && Number(row.active) === 1)) {
    throw error(409, 'IMAGE_STORAGE_UNAVAILABLE', '请选择本节点已启用 ISO 内容的在线存储');
  }
  if (!checkCollision) return;
  const rows = await driver.backupContent(target.storage, 'iso');
  if (rows.some(row => row.volid === target.volid)) throw error(409, 'IMAGE_ALREADY_EXISTS', '该存储已存在同名 ISO');
}

async function runImageCommand(node, vault, args, { sshRunner = runSshCommand, onProgress } = {}) {
  if (!node.ssh?.enabled) throw error(409, 'NODE_SSH_DISABLED', '请先为此计算节点启用 SSH 直连');
  const python = Buffer.from(NODE_IMAGE_SCRIPT, 'utf8').toString('base64');
  let result;
  await sshRunner(nodeSshCredentials(node, vault), 'python3 -u -c "import base64;exec(base64.b64decode(\'' + python + '\'))"', {
    input: JSON.stringify({ ...args, node: node.pve.nodeName }),
    timeoutMs: args.action === 'download' ? 90 * 60 * 1000 : 30000,
    onLine: event => {
      if (event.type === 'result') result = event.result;
      if (event.type === 'progress') onProgress?.(event);
    },
  }).catch(cause => {
    const status = ({ IMAGE_NOT_FOUND: 404, IMAGE_IN_USE: 409, IMAGE_ALREADY_EXISTS: 409, IMAGE_WRONG_HOST: 409,
      IMAGE_STORAGE_FULL: 409, IMAGE_INVALID: 400 })[cause.code] || 502;
    if (String(cause.code || '').startsWith('IMAGE_')) throw error(status, cause.code, cause.message);
    throw error(502, 'IMAGE_SSH_ERROR', '无法通过 SSH 完成镜像操作，请检查节点连接和 Python 3');
  });
  if (!result) throw error(502, 'IMAGE_SSH_RESULT', '节点镜像操作未返回结果');
  return result;
}

function imageProtection(db, node, image) {
  const path = image.group === 'iso'
    ? (image.storage === 'local' && SOURCE_DIRS['legacy-iso'] + '/' + image.filename)
    : SOURCE_DIRS[image.group] + '/' + image.filename;
  const same = ref => ref && (ref === path || ref === image.volid);
  const relevant = (db.computeNodes || [node]).filter(row => row.id === node.id
    || (image.group === 'iso' && (image.shared !== false || (row.pve?.endpoint === node.pve?.endpoint && row.pve?.nodeName === node.pve?.nodeName))));
  if (relevant.some(row => {
    const pve = row.pve || {};
    return same(pve.rescueIso) || same(pve.winRescueIso);
  }) || (image.group === 'iso' && same(process.env.PVE_RESCUE_ISO))) return '救援镜像已启用';
  if (relevant.some(row => same(row.pve?.importFrom) || Object.values(row.pve?.imageSources || {}).some(same))
    || same(process.env.PVE_IMPORT_FROM)
    || (db.products || []).some(row => (!row.nodeId || relevant.some(n => n.id === row.nodeId))
      && (same(row.pveImportFrom) || Object.values(row.pveImageSources || {}).some(same)))) {
    return '系统配置正在引用';
  }
  if ((db.instances || []).some(row => {
    const nodeId = resolveInstanceNode(db, row)?.id || row.pve?.nodeId || row.nodeId || row.node;
    return relevant.some(n => n.id === nodeId)
      && [row.rescuePrevSlotVal, row.rescuePrevSlotValue].some(value => same(String(value || '').split(',')[0]));
  })) {
    return '虚拟机救援配置正在引用';
  }
  return '';
}

export async function listNodeImages({ node, vault, db, driverFactory = createNodeDriver, sshRunner = runSshCommand }) {
  requirePveNode(node);
  const warnings = [];
  const images = [];
  const driver = driverFactory(node, vault);
  const [storageRows, sourceFiles] = await Promise.all([
    driver.listIsoStorages().catch(() => { warnings.push('无法读取节点 ISO 存储'); return []; }),
    node.ssh?.enabled
      ? runImageCommand(node, vault, { action: 'list' }, { sshRunner }).catch(err => { warnings.push(err.message); return null; })
      : Promise.resolve(null),
  ]);
  const activeStorages = storageRows.filter(row => Number(row.active) === 1);
  for (const row of sourceFiles?.files || []) {
    const image = targetFor(row.group, row.filename);
    images.push({ ...image, size: Number(row.size), modifiedAt: Number(row.modifiedAt) });
  }
  const storageResults = await Promise.allSettled(activeStorages.map(row => driver.backupContent(row.storage, 'iso')));
  for (const [i, listed] of storageResults.entries()) {
    const row = activeStorages[i];
    if (listed.status === 'rejected') { warnings.push('无法读取 ISO 存储 ' + row.storage); continue; }
    for (const volume of listed.value) {
      const prefix = row.storage + ':iso/';
      if (volume.content !== 'iso' || !volume.volid.startsWith(prefix)) continue;
      const filename = volume.volid.slice(prefix.length);
      if (!/\.iso$/i.test(filename)) continue;
      const supported = FILENAME.test(filename);
      images.push({ group: 'iso', filename, storage: row.storage, volid: volume.volid, size: volume.size, modifiedAt: volume.ctime,
        shared: storageShared(row.shared), supported });
    }
  }
  for (const row of storageRows) if (Number(row.active) !== 1) warnings.push('ISO 存储 ' + row.storage + ' 当前不可用');
  return {
    images: images.map(image => ({ ...image, blocked: imageProtection(db, node, image)
      || (image.supported === false ? '此文件格式需在节点存储管理' : '') }))
      .sort((a, b) => a.filename.localeCompare(b.filename) || a.storage.localeCompare(b.storage)),
    storages: activeStorages.map(row => ({ id: row.storage, available: Number(row.avail || 0) })),
    sshEnabled: Boolean(node.ssh?.enabled),
    warnings,
  };
}

export async function deleteNodeImage({ store, node, vault, group, filename, storage, driverFactory = createNodeDriver, sshRunner = runSshCommand }) {
  requirePveNode(node);
  const image = targetFor(group, filename, storage);
  let driver;
  if (group === 'iso') {
    driver = driverFactory(node, vault);
    const current = (await driver.listIsoStorages()).find(row => row.storage === storage && Number(row.active) === 1);
    if (!current) throw error(409, 'IMAGE_STORAGE_UNAVAILABLE', 'ISO 存储当前不可用');
    image.shared = storageShared(current.shared);
    const volumes = await driver.backupContent(storage, 'iso');
    if (!volumes.some(row => row.volid === image.volid && row.content === 'iso')) throw error(404, 'IMAGE_NOT_FOUND', '该节点存储中没有此 ISO');
  }
  const verify = () => {
    const db = store.read();
    const current = (db.computeNodes || []).find(row => row.id === node.id);
    if (!current) throw error(404, 'NODE_NOT_FOUND', '计算节点不存在');
    const protection = imageProtection(db, current, image);
    if (protection) throw error(409, 'IMAGE_IN_USE', protection + '，请先解除引用');
    if ((db.asyncJobs || []).some(job => isActiveNodeDownload(job) && (job.targetId === node.id || (group === 'iso' && image.shared !== false)))) {
      throw error(409, 'IMAGE_JOB_ACTIVE', '请等待节点镜像下载与导入任务结束后再删除');
    }
  };
  verify();
  await runImageCommand(node, vault, { ...image, action: group === 'iso' ? 'check' : 'delete' }, { sshRunner });
  if (group === 'iso') {
    verify();
    await driver.deleteIsoVolume(storage, image.volid);
  }
  return { deleted: true, filename };
}

export async function downloadNodeImage({ node, vault, target, publicationId = '', onProgress, sshRunner = runSshCommand, driverFactory = createNodeDriver }) {
  const validated = parseNodeImageDownload(target);
  // The target must still be online. Only the node can prove an existing file belongs to this task.
  await requireNodeImageTarget(node, vault, validated, driverFactory, { checkCollision: !publicationId });
  const { size } = await runImageCommand(node, vault, { ...validated, action: 'download', publicationId }, { sshRunner, onProgress });
  return { filename: validated.filename, storage: validated.storage, size };
}
