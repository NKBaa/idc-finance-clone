import { createHash } from 'node:crypto';
import { runSshCommand } from './node-ssh.mjs';
import { createIkuaiClient, createNodeDriver, nodeSshCredentials } from './node-management.mjs';
import { addRow, now } from './store.mjs';
import { downloadNodeImage } from './node-images.mjs';
import { cacheKeyFor, confirmedTemplate, importedTemplateName, rememberTemplateCatalog, templateJobInUse, templateNodeScope, verifiedReleaseAsset, verifiedTemplateCache } from './template-delivery.mjs';
import { WINDOWS_RELEASE_TEMPLATES, registeredMultipartAsset } from './windows-release-templates.mjs';
import { runMultipartTemplate } from './multipart-template-import.mjs';
import { deployGateway, gatewayAgentVersion, gatewayComponent, gatewayOperationLocks, removeGatewayComponent, upgradeGateway } from './web-gateway.mjs';

const OFFICIAL_COMPONENT_CATALOG = Object.freeze([
  {
    id: 'rescue-systemrescue',
    kind: 'rescue_iso',
    osFamily: 'linux',
    name: 'SystemRescue 11.03 (Linux 专业救援 ISO)',
    description: 'IDC 最推荐的 Linux 救援 LiveCD：内置 fsck、chroot、GRUB 修复、LVM/Btrfs/ext4、网络与 chntpw 密码重置（约 944 MB）',
    url: 'https://downloads.sourceforge.net/project/systemrescuecd/sysresccd-x86/11.03/systemrescue-11.03-amd64.iso',
    filename: 'systemrescue-11.03-amd64.iso',
    sizeBytes: 989855744,
    targetDir: '/var/lib/vz/template/iso',
    storageVolume: 'local:iso/systemrescue-11.03-amd64.iso',
  },
  {
    id: 'rescue-alpine',
    kind: 'rescue_iso',
    osFamily: 'linux',
    name: 'Alpine Linux 3.21 Standard (轻量救援 ISO)',
    description: '超轻量级 Linux LiveCD（约 245 MB），启动极快，适合快速挂载磁盘、chroot 修改密码与排查网络',
    url: 'https://dl-cdn.alpinelinux.org/alpine/v3.21/releases/x86_64/alpine-standard-3.21.3-x86_64.iso',
    filename: 'alpine-standard-3.21.3-x86_64.iso',
    sizeBytes: 256901120,
    targetDir: '/var/lib/vz/template/iso',
    storageVolume: 'local:iso/alpine-standard-3.21.3-x86_64.iso',
  },
  {
    id: 'rescue-winpe-wepe64',
    kind: 'win_rescue_iso',
    osFamily: 'windows',
    name: 'WePE 64位 (Windows PE 救援 ISO)',
    description: '来自仓库 NKBaa/pve-vm-templates Release 的微 PE 工具箱 64 位镜像，支持 Windows 引导修复、磁盘分区与密码重置（约 228 MB）',
    url: 'https://github.com/NKBaa/pve-vm-templates/releases/download/rescue-iso-v1/WePE_64.iso',
    filename: 'WePE_64.iso',
    sizeBytes: 239443968,
    targetDir: '/var/lib/vz/template/iso',
    storageVolume: 'local:iso/WePE_64.iso',
  },
]);

export const gatewayImageComponent = Object.freeze({
  id: 'idc-web-gateway-image',
  kind: 'gateway_image',
  url: 'https://github.com/NKBaa/pve-vm-templates/releases/download/idc-web-gateway-v' + gatewayComponent.version + '/' + gatewayComponent.path.split('/').pop(),
  filename: gatewayComponent.path.split('/').pop(),
  targetDir: gatewayComponent.path.slice(0, gatewayComponent.path.lastIndexOf('/')),
  sizeBytes: gatewayComponent.size,
  sha256: gatewayComponent.sha256,
});

const CATALOG_MAP = new Map([...OFFICIAL_COMPONENT_CATALOG, gatewayImageComponent].map((item) => [item.id, item]));

function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\"'\"'") + "'";
}

function normalizeProgressState(phase, bytes, total, extra = {}) {
  const safeBytes = Math.max(0, Number(bytes || 0));
  const safeTotal = Math.max(0, Number(total || 0));
  const percent = safeTotal > 0 ? Math.min(100, Math.round((safeBytes / safeTotal) * 100)) : null;
  return {
    phase: String(phase || 'downloading'),
    bytes: safeBytes,
    total: safeTotal,
    percent,
    ...extra,
  };
}

function createJobProgressUpdater(store, jobId) {
  let lastWrittenAt = 0;
  let lastPercent = -1;
  let lastPhase = '';
  return (progress) => {
    if (!store || !jobId || !progress) return;
    const next = normalizeProgressState(progress.phase, progress.bytes, progress.total, progress);
    const nowMs = Date.now();
    const pct = next.percent ?? -1;
    const phaseChanged = next.phase !== lastPhase;
    const pctChanged = pct >= 0 && Math.abs(pct - lastPercent) >= 2;
    if (!phaseChanged && !pctChanged && nowMs - lastWrittenAt < 900) return;
    lastWrittenAt = nowMs;
    lastPercent = pct;
    lastPhase = next.phase;
    store.write((db) => {
      const current = (db.asyncJobs || []).find((row) => row.id === jobId);
      if (current) {
        current.progress = next;
        current.updatedAt = now();
      }
    });
  };
}

function buildRemoteDownloadScript({ url, tmpPath, targetPath, expectedBytes = 0, sha256 = '', httpsOnly = false, lockPath = '', includeImportedMarker = false }) {
  const py = [
    'import hashlib, json, os, shutil, subprocess, sys, time, urllib.request',
    'url = ' + JSON.stringify(url),
    'tmp_path = ' + JSON.stringify(tmpPath),
    'target_path = ' + JSON.stringify(targetPath),
    'total = int(' + JSON.stringify(Math.max(0, Number(expectedBytes || 0))) + ')',
    'sha256 = ' + JSON.stringify(sha256),
    'os.makedirs(os.path.dirname(target_path), exist_ok=True)',
    ...(lockPath ? [
      'import fcntl, signal',
      'signal.signal(signal.SIGHUP, signal.SIG_IGN)',
      'download_lock = open(' + JSON.stringify(lockPath) + ', "a")',
      'fcntl.flock(download_lock, fcntl.LOCK_EX)',
    ] : []),
    'https_only = ' + (httpsOnly ? 'True' : 'False'),
    'expected = total if https_only else 0',
    'if total <= 0 and not https_only:',
    '  try:',
    '    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "idc-pve-node/1.0"})',
    '    with urllib.request.urlopen(req, timeout=10) as resp:',
    '      cl = resp.headers.get("Content-Length")',
    '      if cl and cl.isdigit(): total = int(cl)',
    '  except Exception:',
    '    pass',
    'if shutil.which("curl"):',
    '  dl_cmd = ["curl", "-fsSL", "--retry", "3", "--connect-timeout", "20"] + (["--proto", "=https", "--proto-redir", "=https"] if https_only else []) + ["-C", "-", "-o", tmp_path, url]',
    'elif not https_only and shutil.which("wget"):',
    '  dl_cmd = ["wget", "-q", "-c", "--tries=3", "-O", tmp_path, url]',
    'else:',
    '  sys.stderr.write("节点缺少 curl\\n" if https_only else "缺少 curl 或 wget\\n")',
    '  sys.exit(127)',
    'print(json.dumps({"type":"progress","phase":"downloading","bytes":os.path.getsize(tmp_path) if os.path.exists(tmp_path) else 0,"total":total}), flush=True)',
    'if not (https_only and expected and os.path.exists(tmp_path) and os.path.getsize(tmp_path) == expected):',
    // Retain the lock in curl even if the supervisor is killed before cleanup runs.
    '  proc = subprocess.Popen(dl_cmd' + (lockPath ? ', pass_fds=(download_lock.fileno(),)' : '') + ')',
    '  try:',
    '    last_bytes = -1',
    '    while proc.poll() is None:',
    '      cur = os.path.getsize(tmp_path) if os.path.exists(tmp_path) else 0',
    '      if cur != last_bytes:',
    '        last_bytes = cur',
    '        print(json.dumps({"type":"progress","phase":"downloading","bytes":cur,"total":total}), flush=True)',
    '      time.sleep(0.8)',
    '  finally:',
    '    if proc.poll() is None:',
    '      proc.terminate()',
    '      try:',
    '        proc.wait(timeout=5)',
    '      except subprocess.TimeoutExpired:',
    '        proc.kill()',
    '        proc.wait()',
    '  if proc.returncode != 0:',
    '    if https_only and proc.returncode == 33 and os.path.exists(tmp_path): os.remove(tmp_path)',
    '    sys.exit(proc.returncode)',
    'size = os.path.getsize(tmp_path)',
    'if size <= 0 or (expected and size != expected):',
    '  if size == 0 or size > expected: os.remove(tmp_path)',
    '  sys.stderr.write("下载文件大小不匹配\\n")',
    '  sys.exit(1)',
    'if sha256:',
    '  with open(tmp_path, "rb") as data:',
    '    h = hashlib.sha256()',
    '    for chunk in iter(lambda: data.read(1024*1024), b""): h.update(chunk)',
    '  if h.hexdigest() != sha256:',
    '    os.remove(tmp_path)',
    '    sys.stderr.write("模板 SHA-256 校验失败\\n")',
    '    sys.exit(1)',
    'os.replace(tmp_path, target_path)',
    'print(json.dumps({"type":"progress","phase":"downloaded","bytes":size,"total":total or size}), flush=True)',
    ...(includeImportedMarker ? [] : ['print(size)']),
  ].join('\n');
  return `python3 -u -c ${shellQuote(py)}`;
}

function resolveRemotePathForVolume(vol) {
  const s = String(vol || '').trim();
  if (!s) return '';
  if (s.startsWith('/')) return s;
  const match = s.match(/^([^:]+):(iso|snippets|vztmpl)\/(.+)$/);
  if (match && match[1] === 'local') {
    const dir = match[2] === 'iso' ? '/var/lib/vz/template/iso' : match[2] === 'snippets' ? '/var/lib/vz/snippets' : '/var/lib/vz/template/cache';
    return `${dir}/${match[3]}`;
  }
  return '';
}

function buildProbeCommand(paths) {
  const uniquePaths = [...new Set(paths.filter((p) => typeof p === 'string' && p.startsWith('/')))];
  const py = [
    'import json, os, shutil, subprocess',
    'paths = ' + JSON.stringify(uniquePaths),
    'files = {}',
    'for p in paths:',
    '  if os.path.isfile(p):',
    '    st = os.stat(p)',
    '    files[p] = {"exists": True, "size": st.st_size}',
    '  else:',
    '    files[p] = {"exists": False, "size": 0}',
    'tools = {t: bool(shutil.which(t)) for t in ["curl", "wget", "python3", "pvesm", "qm", "vzdump", "qmrestore"]}',
    'snippets_enabled = False',
    'try:',
    '  out = subprocess.check_output(["pvesm", "status", "-content", "snippets"], text=True, stderr=subprocess.DEVNULL)',
    '  snippets_enabled = any(line.split()[0] == "local" for line in out.splitlines()[1:] if line.strip())',
    'except Exception:',
    '  pass',
    'print(json.dumps({"files": files, "tools": tools, "snippetsEnabled": snippets_enabled}))',
  ].join('\n');
  return `python3 -c ${shellQuote(py)}`;
}

export async function inspectNodeComponents(node, vault, { sshRunner = runSshCommand, driverFactory = createNodeDriver } = {}) {
  const result = {
    nodeId: node.id,
    nodeName: node.name,
    pve: { ok: false, error: '', storage: [], bridges: [] },
    defaults: { templateVmid: String(node.pve?.templateVmid || ''), imageSourceCount: Object.keys(node.pve?.imageSources || {}).length },
    templates: [],
    isoVolumes: [],
    ssh: { enabled: Boolean(node.ssh?.enabled), ok: false, error: '', tools: {}, snippetsEnabled: false },
    components: [],
    catalog: OFFICIAL_COMPONENT_CATALOG,
  };

  if (node.driverType === 'pve' || node.driverType === 'mock') {
    try {
      const driver = driverFactory(node, vault);
      const status = await driver.testConnection();
      result.pve.ok = Boolean(status?.ok);
      if (typeof driver.discover === 'function') {
        const discovery = await driver.discover();
        result.pve.storage = discovery.storage || [];
        result.pve.bridges = discovery.networks || [];
      }
      if (typeof driver.backupContent === 'function') {
        const isoStorages = result.pve.storage.filter(row => row.active && String(row.content || '').split(',').includes('iso'));
        const content = await Promise.allSettled(isoStorages.map(row => driver.backupContent(row.storage, 'iso')));
        result.isoVolumes = content.flatMap(r => r.status === 'fulfilled' ? r.value : [])
          .filter(row => /^[^:]+:iso\/.+\.iso$/i.test(row.volid || ''))
          .map(row => ({ volid: row.volid, filename: row.volid.split(':iso/')[1], size: Number(row.size || 0) }));
      }
      if (typeof driver.listVms === 'function') {
        const vms = await driver.listVms();
        const sources = node.pve?.imageSources || {};
        result.templates = (vms || [])
          .filter((vm) => Boolean(vm.template))
          .map((vm) => {
            const vmid = String(vm.vmid);
            const aliases = Object.entries(sources)
              .filter(([, target]) => matchesTemplateVmid(target, vmid))
              .map(([alias]) => alias);
            return {
              vmid,
              name: vm.name || `template-${vmid}`,
              cpus: Number(vm.cpus || 0),
              maxmem: Number(vm.maxmem || 0),
              maxdisk: Number(vm.maxdisk || 0),
              isDefault: String(node.pve?.templateVmid || '') === vmid,
              aliases,
            };
          })
          .sort((a, b) => Number(a.vmid) - Number(b.vmid));
      }
    } catch (error) {
      result.pve.error = error.message;
    }
  }

  const configuredRescuePath = resolveRemotePathForVolume(node.pve?.rescueIso);
  const configuredWinRescuePath = resolveRemotePathForVolume(node.pve?.winRescueIso);
  const configuredDefaultImg = String(node.pve?.importFrom || '').trim();
  const mappedImages = Object.entries(node.pve?.imageSources || {}).map(([alias, target]) => ({
    alias, target, path: resolveRemotePathForVolume(target),
  }));
  const probePaths = [
    gatewayComponent.path,
    gatewayComponent.path + '.part',
    ...OFFICIAL_COMPONENT_CATALOG.map((item) => `${item.targetDir}/${item.filename}`),
    configuredRescuePath,
    configuredWinRescuePath,
    configuredDefaultImg,
    ...mappedImages.map((m) => m.path),
  ];

  let fileStats = {};
  if (node.ssh?.enabled) {
    try {
      const credentials = nodeSshCredentials(node, vault);
      const out = await sshRunner(credentials, buildProbeCommand(probePaths), { timeoutMs: 25000 });
      const parsed = JSON.parse(out.stdout.trim().split(/\r?\n/).pop() || '{}');
      result.ssh.ok = true;
      result.ssh.tools = parsed.tools || {};
      result.ssh.snippetsEnabled = Boolean(parsed.snippetsEnabled);
      fileStats = parsed.files || {};
    } catch (error) {
      result.ssh.error = error.message;
    }
  }

  const statOf = (p) => (p && fileStats[p]) ? fileStats[p] : { exists: false, size: 0 };
  if (node.driverType === 'pve') {
    const archive = statOf(gatewayComponent.path);
    result.gateway = {
      ...gatewayComponent, storage: node.pve.storage,
      downloadId: gatewayImageComponent.id,
      installed: Boolean(archive.exists && archive.size === gatewayComponent.size),
      present: Boolean(archive.exists || statOf(gatewayComponent.path + '.part').exists),
      canDownload: Boolean(node.enabled && result.ssh.ok && result.ssh.tools.curl && result.ssh.tools.python3),
      ready: Boolean(node.enabled && result.pve.ok && result.ssh.ok && result.ssh.tools.qmrestore
        && archive.exists && archive.size === gatewayComponent.size),
    };
  }
  const components = [];

  for (const item of OFFICIAL_COMPONENT_CATALOG) {
    const fullPath = `${item.targetDir}/${item.filename}`;
    const st = statOf(fullPath);
    const configured = item.kind === 'rescue_iso'
      ? node.pve?.rescueIso === item.storageVolume
      : item.kind === 'win_rescue_iso'
        ? node.pve?.winRescueIso === item.storageVolume
        : false;
    components.push({
      id: item.id,
      kind: item.kind,
      osFamily: item.osFamily || 'linux',
      name: item.name,
      description: item.description,
      path: fullPath,
      url: item.url || '',
      imageAlias: item.imageAlias || '',
      storageVolume: item.storageVolume || '',
      installed: Boolean(st.exists),
      sizeBytes: Number(st.size || 0),
      configured,
      canDownload: Boolean(node.ssh?.enabled),
    });
  }

  const rescueStat = (volid, path) => {
    const iso = result.isoVolumes.find(row => row.volid === volid);
    return iso ? { exists: true, size: iso.size } : statOf(path);
  };
  const linuxStat = rescueStat(node.pve?.rescueIso, configuredRescuePath);
  const winStat = rescueStat(node.pve?.winRescueIso, configuredWinRescuePath);
  result.rescue = {
    linuxIso: node.pve?.rescueIso || '',
    linuxInstalled: Boolean(linuxStat.exists),
    linuxSizeBytes: Number(linuxStat.size || 0),
    winIso: node.pve?.winRescueIso || '',
    winInstalled: Boolean(winStat.exists),
    winSizeBytes: Number(winStat.size || 0),
  };
  result.components = components;
  return result;
}

export async function installNodeComponent({ store, node, vault, componentId, customUrl = '', filename = '', kind: requestedKind = '', applyToNode = true, onProgress = null, sshRunner = runSshCommand } = {}) {
  if (!node?.ssh?.enabled) throw Object.assign(new Error('请先在计算节点开启「节点 SSH 直传」并配置 SSH 凭据'), { status: 409, code: 'NODE_SSH_DISABLED' });
  const preset = CATALOG_MAP.get(componentId);
  if (!preset && !customUrl) throw Object.assign(new Error('未知组件或缺少下载地址'), { status: 400, code: 'COMPONENT_INVALID' });
  const gatewayImage = componentId === gatewayImageComponent.id;
  if (gatewayImage && (node.driverType !== 'pve' || !node.enabled || customUrl || filename || requestedKind)) {
    throw Object.assign(new Error('请核对节点及隔离网关模板版本'), { status: 409, code: 'GATEWAY_DOWNLOAD_INVALID', retryable: false });
  }
  if (gatewayImage) applyToNode = false;

  const credentials = nodeSshCredentials(node, vault);
  const kind = preset?.kind || (['rescue_iso', 'win_rescue_iso', 'cloud_image'].includes(requestedKind) ? requestedKind : 'cloud_image');
  const targetDir = preset?.targetDir || '/var/lib/vz/template/iso';

  let downloadUrl = customUrl ? String(customUrl).trim() : preset.url;
  let parsedUrl;
  try { parsedUrl = new URL(downloadUrl); } catch { throw Object.assign(new Error('下载地址格式不正确'), { status: 400, code: 'URL_INVALID' }); }
  if (!['https:', 'http:'].includes(parsedUrl.protocol)) throw Object.assign(new Error('仅支持 HTTP(S) 下载地址'), { status: 400, code: 'URL_INVALID' });

  const safeName = String(filename || preset?.filename || parsedUrl.pathname.split('/').pop() || 'image.img').replace(/[^A-Za-z0-9._-]/g, '_');
  if (!safeName || safeName === '.' || safeName === '..') throw Object.assign(new Error('文件名无效'), { status: 400, code: 'FILENAME_INVALID' });
  const targetPath = `${targetDir}/${safeName}`;
  const tmpPath = `${targetPath}.part`;

  onProgress?.(normalizeProgressState('downloading', 0, preset?.sizeBytes || 0));
  const cmd = buildRemoteDownloadScript({
    url: downloadUrl,
    tmpPath,
    targetPath,
    expectedBytes: Number(preset?.sizeBytes || 0),
    sha256: preset?.sha256 || '',
    httpsOnly: gatewayImage,
    lockPath: gatewayImage ? targetDir + '/.download.lock' : '',
    includeImportedMarker: false,
  });

  let lastProgressSize = 0;
  const out = await sshRunner(credentials, cmd, {
    timeoutMs: 25 * 60 * 1000,
    onLine: (event) => {
      if (event?.type === 'progress') {
        lastProgressSize = Number(event.bytes || lastProgressSize);
        onProgress?.(normalizeProgressState(event.phase || 'downloading', event.bytes, event.total));
      }
    },
  });
  const lines = String(out.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  let sizeBytes = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (/^\d+$/.test(lines[i].trim())) { sizeBytes = Number(lines[i].trim()); break; }
  }
  if (!sizeBytes && lastProgressSize > 0) sizeBytes = lastProgressSize;
  onProgress?.(normalizeProgressState('completed', sizeBytes, sizeBytes));
  if (!sizeBytes) throw Object.assign(new Error('下载文件为空'), { status: 500, code: 'DOWNLOAD_EMPTY' });

  if (applyToNode && store) {
    store.write((db) => {
      const row = (db.computeNodes || []).find((n) => n.id === node.id);
      if (!row) return;
      row.pve ||= {};
      if (kind === 'win_rescue_iso') {
        row.pve.winRescueIso = `local:iso/${safeName}`;
      } else if (kind === 'rescue_iso') {
        row.pve.rescueIso = `local:iso/${safeName}`;
      } else {
        if (!row.pve.importFrom) row.pve.importFrom = targetPath;
        if (preset?.imageAlias) {
          row.pve.imageSources ||= {};
          row.pve.imageSources[preset.imageAlias] = targetPath;
        }
      }
      row.updatedAt = now();
    });
  }
  return { ok: true, componentId: preset?.id || 'custom', path: targetPath, sizeBytes, applied: Boolean(applyToNode) };
}


export function selectNodeRescueIso({ store, nodeId, osType = 'linux', volid = '' } = {}) {
  const family = osType === 'windows' ? 'windows' : 'linux';
  const cleanVolid = String(volid || '').trim();
  if (!cleanVolid || cleanVolid.length > 300 || !/^([^:]+:iso\/|\/).+\.iso$/i.test(cleanVolid)) {
    throw Object.assign(new Error('救援 ISO 卷格式无效，应为 local:iso/xxx.iso'), { status: 400, code: 'RESCUE_ISO_INVALID' });
  }
  let updatedNode = null;
  store.write((db) => {
    const row = (db.computeNodes || []).find((n) => n.id === nodeId);
    if (!row) throw Object.assign(new Error('计算节点不存在'), { status: 404, code: 'NODE_NOT_FOUND' });
    row.pve ||= {};
    if (family === 'windows') row.pve.winRescueIso = cleanVolid;
    else row.pve.rescueIso = cleanVolid;
    row.updatedAt = now();
    updatedNode = { ...row };
  });
  return updatedNode;
}

export function bindNodeTemplate({ store, nodeId, vmid, alias = '', asDefault = false, nodeScope } = {}) {
  const safeVmid = String(vmid || '').trim();
  if (!/^[1-9]\d{2,8}$/.test(safeVmid)) throw Object.assign(new Error('模板 VMID 无效'), { status: 400, code: 'TEMPLATE_VMID_INVALID' });
  const cleanAlias = String(alias || '').trim().slice(0, 80);
  if (!cleanAlias && !asDefault) throw Object.assign(new Error('请填写系统映射名称或设为默认模板'), { status: 400, code: 'ALIAS_REQUIRED' });
  let updatedNode = null;
  store.write((db) => {
    const row = (db.computeNodes || []).find((n) => n.id === nodeId);
    if (!row) throw Object.assign(new Error('计算节点不存在'), { status: 404, code: 'NODE_NOT_FOUND' });
    if (nodeScope && (!row.enabled || templateNodeScope(row) !== nodeScope)) {
      throw Object.assign(new Error('确认模板：计算节点配置已变更'), { retryable: false });
    }
    row.pve ||= {};
    if (cleanAlias) {
      row.pve.imageSources ||= {};
      row.pve.imageSources[cleanAlias] = `template:${safeVmid}`;
    }
    if (asDefault || !row.pve.templateVmid) row.pve.templateVmid = safeVmid;
    row.updatedAt = now();
    updatedNode = { ...row };
  });
  return updatedNode;
}

function matchesTemplateVmid(target, vmid) {
  const source = String(target).trim().toLowerCase();
  return source === vmid || source === `template:${vmid}`;
}

export function removeNodeTemplateBindings(pve, vmid) {
  if (!pve) return false;
  let changed = false;
  for (const [alias, target] of Object.entries(pve.imageSources || {})) {
    if (!matchesTemplateVmid(target, vmid)) continue;
    delete pve.imageSources[alias];
    changed = true;
  }
  if (String(pve.templateVmid || '').trim() === vmid) {
    pve.templateVmid = '';
    changed = true;
  }
  return changed;
}

export function unbindNodeTemplate({ store, nodeId, vmid, alias = '' } = {}) {
  const safeVmid = String(vmid || '').trim();
  const cleanAlias = String(alias || '').trim();
  if (!safeVmid && !cleanAlias) throw Object.assign(new Error('请指定要解绑的模板或映射名称'), { status: 400, code: 'INVALID_INPUT' });
  let updatedNode = null;
  store.write((db) => {
    const row = (db.computeNodes || []).find((n) => n.id === nodeId);
    if (!row) throw Object.assign(new Error('计算节点不存在'), { status: 404, code: 'NODE_NOT_FOUND' });
    row.pve ||= {};
    if (cleanAlias) {
      if (row.pve.imageSources) delete row.pve.imageSources[cleanAlias];
    } else {
      removeNodeTemplateBindings(row.pve, safeVmid);
    }
    row.updatedAt = now();
    updatedNode = { ...row };
  });
  return updatedNode;
}

export async function runNodeMaintenance({ node, vault, action, sshRunner = runSshCommand, driverFactory = createNodeDriver } = {}) {
  const allowed = new Set(['reboot', 'shutdown', 'apt_refresh', 'pve_upgrade', 'restart_pve_services']);
  if (!allowed.has(action)) throw Object.assign(new Error('不支持的节点维护动作'), { status: 400, code: 'NODE_ACTION_INVALID' });

  if (action === 'reboot' || action === 'shutdown') {
    if (node.driverType === 'pve' || node.driverType === 'mock') {
      try {
        const driver = driverFactory(node, vault);
        if (typeof driver.nodePower === 'function') {
          const res = await driver.nodePower(action);
          return { ok: true, action, via: 'pve-api', result: res };
        }
      } catch (err) {
        if (!node.ssh?.enabled) throw err;
      }
    }
    if (!node.ssh?.enabled) throw Object.assign(new Error('PVE API 未响应且未启用节点 SSH'), { status: 409, code: 'NODE_CONTROL_UNAVAILABLE' });
    const credentials = nodeSshCredentials(node, vault);
    const cmd = action === 'reboot' ? 'nohup sh -c "sleep 2 && systemctl reboot" >/dev/null 2>&1 &' : 'nohup sh -c "sleep 2 && systemctl poweroff" >/dev/null 2>&1 &';
    await sshRunner(credentials, cmd, { timeoutMs: 15000 });
    return { ok: true, action, via: 'ssh' };
  }

  if (action === 'apt_refresh') {
    if (node.driverType === 'pve' || node.driverType === 'mock') {
      const driver = driverFactory(node, vault);
      if (typeof driver.refreshAptUpdates === 'function') {
        const updates = await driver.refreshAptUpdates();
        return { ok: true, action, via: 'pve-api', updateCount: Array.isArray(updates) ? updates.length : 0, updates };
      }
    }
    throw Object.assign(new Error('当前节点驱动不支持刷新更新列表'), { status: 409, code: 'NODE_ACTION_UNSUPPORTED' });
  }

  if (!node.ssh?.enabled) throw Object.assign(new Error('执行 PVE 版本更新或服务重启需要在节点启用「节点 SSH 直传」'), { status: 409, code: 'NODE_SSH_DISABLED' });
  const credentials = nodeSshCredentials(node, vault);

  if (action === 'restart_pve_services') {
    const out = await sshRunner(credentials, 'systemctl restart pvedaemon pveproxy pvestatd && pveversion', { timeoutMs: 60000 });
    return { ok: true, action, via: 'ssh', output: out.stdout.trim() };
  }

  // pve_upgrade: non-interactive apt-get update && apt-get -y dist-upgrade (keeps local config files safely)
  const upgradeCmd = 'DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get -y -o Dpkg::Options::="--force-confdef" -o Dpkg::Options::="--force-confold" dist-upgrade && pveversion';
  const out = await sshRunner(credentials, upgradeCmd, { timeoutMs: 25 * 60 * 1000 });
  const lines = out.stdout.trim().split(/\r?\n/);
  return { ok: true, action, via: 'ssh', pveVersion: lines[lines.length - 1] || '', output: lines.slice(-20).join('\n') };
}


export const DEFAULT_GITHUB_TEMPLATE_REPO = 'NKBaa/pve-vm-templates';

const TEMPLATE_EXT_RE = /\.(vma\.zst|vma\.gz|vma\.lzo|vma|qcow2|img|raw)$/i;

export function parseGitHubRepo(rawRepo) {
  const input = String(rawRepo || DEFAULT_GITHUB_TEMPLATE_REPO).trim();
  if (!input) return DEFAULT_GITHUB_TEMPLATE_REPO;
  const cleaned = input
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length < 2) {
    throw Object.assign(new Error('GitHub 仓库格式应为 owner/repo'), { status: 400, code: 'GITHUB_REPO_INVALID' });
  }
  const owner = parts[0];
  const repo = parts[1];
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    throw Object.assign(new Error('GitHub 仓库名称包含非法字符'), { status: 400, code: 'GITHUB_REPO_INVALID' });
  }
  return `${owner}/${repo}`;
}

function inferTemplateFormat(filename = '', declared = '') {
  const f = String(declared || '').toLowerCase().trim();
  const name = String(filename || '').toLowerCase();
  if (f.startsWith('vma') || /\.vma(\.zst|\.gz|\.lzo)?$/i.test(name)) return f || 'vma';
  if (['qcow2', 'img', 'raw'].includes(f)) return f;
  if (name.endsWith('.qcow2')) return 'qcow2';
  if (name.endsWith('.raw')) return 'raw';
  if (name.endsWith('.img')) return 'img';
  return 'unknown';
}

function inferDefaultAlias(filename = '', rawAlias = '') {
  if (rawAlias && String(rawAlias).trim()) return String(rawAlias).trim().slice(0, 80);
  const base = String(filename || '')
    .replace(/^vzdump-qemu-\d+-/i, '')
    .replace(TEMPLATE_EXT_RE, '')
    .replace(/(?:[-_](?:x86_64|amd64|arm64|root|cloudinit|template))+$/ig, '')
    .trim();
  return (base || 'custom-template').slice(0, 80);
}

export async function listGitHubTemplates({ repo = DEFAULT_GITHUB_TEMPLATE_REPO, branch = 'main', token = '', fetchImpl = fetch } = {}) {
  const repoSlug = parseGitHubRepo(repo);
  const cleanBranch = String(branch || 'main').trim() || 'main';
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'idc-finance-clone/1.0',
  };
  const authToken = String(token || process.env.GITHUB_TOKEN || '').trim();
  const releaseHeaders = authToken ? { ...headers, Authorization: `Bearer ${authToken}` } : headers;

  const items = [];
  const seenUrls = new Set();
  let manifestError = '';
  let releaseError = '';
  let manifestRepoMeta = null;

  const manifestUrl = `https://raw.githubusercontent.com/${repoSlug}/${encodeURIComponent(cleanBranch)}/templates.json`;
  try {
    const res = await fetchImpl(manifestUrl, { headers, signal: AbortSignal.timeout(10000) });
    if (res.ok) {
      const json = await res.json();
      manifestRepoMeta = { description: json?.description || '', version: json?.version || 1 };
      const list = Array.isArray(json) ? json : (Array.isArray(json?.templates) ? json.templates : []);
      for (const entry of list) {
        const url = String(entry?.url || '').trim();
        if (!url) continue;
        const filename = String(entry?.filename || url.split('/').pop() || 'template.vma.zst').trim();
        const format = inferTemplateFormat(filename, entry?.format);
        seenUrls.add(url);
        items.push({
          id: String(entry?.id || filename).slice(0, 80),
          source: 'manifest',
          name: String(entry?.name || filename).slice(0, 120),
          alias: inferDefaultAlias(filename, entry?.alias),
          filename,
          format,
          kind: format.startsWith('vma') ? 'vzdump' : 'disk',
          ostype: String(entry?.ostype || 'l26').slice(0, 16),
          url,
          sizeBytes: Number(entry?.sizeBytes || 0),
          sha256: String(entry?.sha256 || '').slice(0, 64),
          description: String(entry?.description || '').slice(0, 300),
          recommendedVmid: entry?.recommendedVmid ? String(entry.recommendedVmid) : '',
          tag: String(entry?.tag || '').slice(0, 64),
        });
      }
    } else if (res.status !== 404) {
      manifestError = `清单请求返回 HTTP ${res.status}`;
    }
  } catch (err) {
    manifestError = err.message;
  }

  const releasesUrl = `https://api.github.com/repos/${repoSlug}/releases?per_page=10`;
  try {
    const res = await fetchImpl(releasesUrl, {
      headers: releaseHeaders,
      ...(authToken ? { redirect: 'error' } : {}),
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      const releases = await res.json();
      if (Array.isArray(releases)) {
        for (const rel of releases) {
          // Gateway appliances are deployed from node components, outside the customer OS catalog.
          if (rel?.draft || rel?.tag_name?.startsWith('idc-web-gateway-v')) continue;
          for (const asset of rel?.assets || []) {
            const filename = String(asset?.name || '').trim();
            const url = String(asset?.browser_download_url || '').trim();
            if (!filename || !url || !TEMPLATE_EXT_RE.test(filename)) continue;
            if (seenUrls.has(url)) {
              const entry = items.find(item => item.url === url);
              const digest = String(asset?.digest || '').match(/^sha256:([\da-f]{64})$/i)?.[1];
              if (entry && digest) {
                entry.source = 'release';
                entry.tag = String(rel.tag_name || '');
                entry.filename = filename;
                entry.ostype = 'l26';
                entry.sha256 = digest;
                entry.sizeBytes = Number(asset?.size || 0);
              }
              continue;
            }
            seenUrls.add(url);
            const format = inferTemplateFormat(filename);
            items.push({
              id: `release-${rel.tag_name || 'latest'}-${filename}`.slice(0, 80),
              source: 'release',
              name: `${filename} (${rel.tag_name || 'Release'})`,
              alias: inferDefaultAlias(filename),
              filename,
              format,
              kind: format.startsWith('vma') ? 'vzdump' : 'disk',
              ostype: 'l26',
              url,
              sizeBytes: Number(asset?.size || 0),
              sha256: String(asset?.digest || '').match(/^sha256:([\da-f]{64})$/i)?.[1] || '',
              description: String(rel?.name || rel?.tag_name || 'GitHub Release 模板资产').slice(0, 300),
              recommendedVmid: '',
              tag: String(rel?.tag_name || ''),
            });
          }
        }
      }
    } else if (res.status === 401 && authToken) {
      releaseError = 'GitHub API 令牌无效或已过期';
    } else if (res.status === 429 || (res.status === 403 &&
      (res.headers?.get('x-ratelimit-remaining') === '0' || res.headers?.get('retry-after')))) {
      releaseError = 'GitHub Release API 请求已达限额，请稍后重试';
    } else if (res.status !== 404) {
      releaseError = `Release API 返回 HTTP ${res.status}`;
    }
  } catch {
    releaseError = '无法读取 GitHub Release API，请稍后重试';
  }

  if (repoSlug.toLowerCase() === DEFAULT_GITHUB_TEMPLATE_REPO.toLowerCase()) {
    items.push(...WINDOWS_RELEASE_TEMPLATES);
  }
  const splitArchiveUrls = new Set(WINDOWS_RELEASE_TEMPLATES.map(item => item.url.replace(/\.parts\.json$/, '')));
  return {
    repo: repoSlug,
    repoUrl: `https://github.com/${repoSlug}`,
    branch: cleanBranch,
    manifestRepoMeta,
    templates: items.filter(item => item.archiveKind === 'multipart' || (!splitArchiveUrls.has(item.url) && !/\.parts\.json$|\.part-\d+$/i.test(item.filename))),
    warnings: [manifestError, releaseError].filter(Boolean),
  };
}

export async function refreshDeliveryTemplateCatalog(store) {
  const catalog = await listGitHubTemplates();
  return rememberTemplateCatalog(store, catalog);
}

export async function importGitHubTemplate({
  store,
  node,
  vault,
  url,
  filename = '',
  alias = '',
  vmid = '',
  asDefault = false,
  ostype = 'l26',
  sizeBytes: expectedSizeBytes = 0,
  sha256 = '',
  cacheKey = '',
  onProgress = null,
  sshRunner = runSshCommand,
  driverFactory = createNodeDriver,
} = {}) {
  if (!node?.ssh?.enabled) {
    throw Object.assign(new Error('请先在计算节点开启「节点 SSH 直传」并配置 SSH 凭据'), { status: 409, code: 'NODE_SSH_DISABLED' });
  }
  const cleanUrl = String(url || '').trim();
  let parsedUrl;
  try {
    parsedUrl = new URL(cleanUrl);
  } catch {
    throw Object.assign(new Error('模板下载地址格式不正确'), { status: 400, code: 'URL_INVALID' });
  }
  if (!['https:', 'http:'].includes(parsedUrl.protocol)) {
    throw Object.assign(new Error('仅支持 HTTP(S) 下载地址'), { status: 400, code: 'URL_INVALID' });
  }
  const allowedHosts = new Set(['github.com', 'objects.githubusercontent.com', 'raw.githubusercontent.com', 'release-assets.githubusercontent.com']);
  if (!allowedHosts.has(parsedUrl.hostname.toLowerCase())) {
    throw Object.assign(new Error('模板下载地址必须来自 GitHub 域名'), { status: 400, code: 'GITHUB_URL_HOST_INVALID' });
  }

  const rawName = filename || parsedUrl.pathname.split('/').pop() || 'template.vma.zst';
  const safeName = String(rawName).replace(/[^A-Za-z0-9._-]/g, '_');
  if (!safeName || safeName === '.' || safeName === '..' || !TEMPLATE_EXT_RE.test(safeName)) {
    throw Object.assign(new Error('仅支持 .vma.zst / .vma.gz / .vma.lzo / .vma / .qcow2 / .img / .raw 模板文件'), { status: 400, code: 'TEMPLATE_FILE_INVALID' });
  }

  const automatic = /^[a-f0-9]{64}$/.test(cacheKey);
  let targetVmid = String(vmid || '').trim();
  if (targetVmid) {
    if (!/^[1-9]\d{2,8}$/.test(targetVmid)) {
      throw Object.assign(new Error('目标模板 VMID 无效（需为 100 以上的数字）'), { status: 400, code: 'TEMPLATE_VMID_INVALID' });
    }
  } else if (!automatic && (node.driverType === 'pve' || node.driverType === 'mock')) {
    const driver = driverFactory(node, vault);
    if (typeof driver.nextVmId === 'function') {
      targetVmid = String(await driver.nextVmId());
    }
  }

  const format = inferTemplateFormat(safeName);
  const storage = String(node.pve?.storage || 'local-lvm').trim() || 'local-lvm';
  const bridge = String(node.pve?.bridge || 'vmbr0').trim() || 'vmbr0';
  const safeOsType = /^[a-z0-9]{2,16}$/i.test(String(ostype || 'l26').trim()) ? String(ostype || 'l26').trim() : 'l26';
  const cleanAlias = inferDefaultAlias(safeName, alias);
  const vmName = automatic ? importedTemplateName(cacheKey)
    : `tpl-${cleanAlias.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'custom'}-${targetVmid || 'vm'}`.slice(0, 60);

  const credentials = nodeSshCredentials(node, vault);
  const isVzdump = format.startsWith('vma');
  const targetDir = automatic ? `/var/lib/vz/idc-template-cache/${cacheKey}` : isVzdump ? '/var/lib/vz/dump' : '/var/lib/vz/template/iso';
  const targetPath = `${targetDir}/${safeName}`;
  const partPath = `${targetPath}.part`;

  const allocVmidCmd = targetVmid
    ? `VMID=${shellQuote(targetVmid)}`
    : 'VMID=$(pvesh get /cluster/nextid --output-format json | tr -d \'"[:space:]\') && [[ "$VMID" =~ ^[1-9][0-9]{2,8}$ ]]';
  const lockPath = shellQuote(targetDir + '/import.lock');
  const journal = shellQuote(targetDir + '/vmid');
  const finished = shellQuote(targetDir + '/imported');
  const report = 'echo "IMPORTED_VMID:$VMID:$FILE_SIZE"';
  const finish = automatic ? `touch ${finished} && rm -f -- ${shellQuote(targetPath)} && ${report}` : report;

  onProgress?.(normalizeProgressState('downloading', 0, Number(expectedSizeBytes || 0)));
  const strictDigest = /^[a-f0-9]{64}$/i.test(sha256) ? sha256.toLowerCase() : '';
  const downloadCmd = [
    buildRemoteDownloadScript({
      url: cleanUrl,
      tmpPath: partPath,
      targetPath,
      expectedBytes: Number(expectedSizeBytes || 0),
      sha256: strictDigest,
      httpsOnly: automatic,
      includeImportedMarker: true,
    }),
    'FILE_SIZE=$(stat -c %s ' + shellQuote(targetPath) + ')',
    'printf \'{"type":"progress","phase":"importing","bytes":%s,"total":%s}\\n\' "$FILE_SIZE" "$FILE_SIZE"',
  ].join(' && ');

  const importCmd = isVzdump
    ? [
        ...(automatic ? [] : [allocVmidCmd]),
        `qmrestore ${shellQuote(targetPath)} "$VMID" --storage ${shellQuote(storage)} --unique 1`,
        automatic ? `qm set "$VMID" --name ${shellQuote(vmName)}` : `qm set "$VMID" --name ${shellQuote(vmName)} || true`,
        '(qm config "$VMID" | grep -qx "template: 1" || qm template "$VMID")',
        finish,
      ].join(' && ')
    : [
        ...(automatic ? [] : [allocVmidCmd]),
        `qm create "$VMID" --name ${shellQuote(vmName)} --memory 1024 --cores 1 --net0 ${shellQuote(`virtio,bridge=${bridge}`)} --scsihw virtio-scsi-pci --ostype ${shellQuote(safeOsType)} --agent 1`,
        `qm importdisk "$VMID" ${shellQuote(targetPath)} ${shellQuote(storage)}`,
        `DISK_VOL=$(qm config "$VMID" | awk -F': ' '/^unused0:/{print $2; exit}')`,
        '[ -n "$DISK_VOL" ] || DISK_VOL=' + shellQuote(`${storage}:vm-`) + '"$VMID"-disk-0',
        `qm set "$VMID" --scsi0 "$DISK_VOL" --ide2 ${shellQuote(`${storage}:cloudinit`)} --boot order=scsi0 --serial0 socket --vga serial0 --ciuser root`,
        `qm template "$VMID"`,
        finish,
      ].join(' && ');

  const command = automatic ? [
    // Never import on a different host just because it accepts the SSH login.
    `test "$(basename "$(readlink -f /etc/pve/local)")" = ${shellQuote(node.pve?.nodeName)} || { echo "SSH 登录的宿主机与计算节点名称不符" >&2; exit 1; }`,
    `install -d -m 700 -- ${shellQuote(targetDir)} && exec 9>${lockPath} && flock -w 5 9 || exit 1`,
    `if test -s ${journal}; then
      read -r VMID < ${journal}
      [[ "$VMID" =~ ^[1-9][0-9]{2,8}$ ]] || exit 1
      cfg=$(qm config "$VMID" 2>/dev/null) || cfg=''
      if grep -Fqx ${shellQuote('name: ' + vmName)} <<< "$cfg" && grep -qx 'template: 1' <<< "$cfg"; then
        FILE_SIZE=${Number(expectedSizeBytes || 0)}
        ${finish}
        exit $?
      fi
      if ! test -f ${finished} && compgen -G "/etc/pve/nodes/*/qemu-server/$VMID.conf" >/dev/null; then
        echo '{"type":"error","code":"TEMPLATE_IMPORT_UNCERTAIN","message":"上次模板导入未确认，请检查节点上的临时虚拟机后重试"}' >&1
        exit 1
      fi
    fi`,
    `if test -s ${shellQuote(targetPath)}; then
      FILE_SIZE=$(stat -c %s ${shellQuote(targetPath)}) || exit 1
      ${expectedSizeBytes ? `test "$FILE_SIZE" = ${Number(expectedSizeBytes)} || { rm -f -- ${shellQuote(targetPath)}; echo "模板归档大小校验失败" >&2; exit 1; }` : ''}
      ${strictDigest ? `printf '%s  %s\\n' ${shellQuote(strictDigest)} ${shellQuote(targetPath)} | sha256sum --check --status || { rm -f -- ${shellQuote(targetPath)}; echo "模板归档 SHA-256 校验失败" >&2; exit 1; }` : ''}
      printf '{"type":"progress","phase":"importing","bytes":%s,"total":%s}\\n' "$FILE_SIZE" "$FILE_SIZE"
    else
      ${downloadCmd} || exit 1
    fi`,
    `rm -f -- ${finished} && ${allocVmidCmd} && printf '%s\\n' "$VMID" > ${journal}.new && mv -- ${journal}.new ${journal} && ${importCmd}`,
  ].join('\n') : `${downloadCmd} && ${importCmd}`;
  const out = await sshRunner(credentials, automatic ? `bash -c ${shellQuote(command)}` : command, {
    timeoutMs: 30 * 60 * 1000,
    deadlineMs: (automatic ? 120 : 30) * 60 * 1000,
    onLine: (event) => {
      if (event?.type === 'progress') {
        onProgress?.(normalizeProgressState(event.phase || 'downloading', event.bytes, event.total || expectedSizeBytes));
      }
    },
  });
  const marker = String(out.stdout || '').split(/\r?\n/).reverse()
    .map(line => /^IMPORTED_VMID:([1-9]\d{2,8}):(\d+)$/.exec(line.trim())).find(Boolean);
  if (!marker || (targetVmid && targetVmid !== marker[1])) {
    throw Object.assign(new Error('未能获取导入后的模板 VMID'), { status: 500, code: 'TEMPLATE_IMPORT_NO_VMID' });
  }
  const [, importedVmid, rawSize] = marker;
  const sizeBytes = Number(rawSize);

  onProgress?.(normalizeProgressState('completed', sizeBytes, sizeBytes));

  let updatedNode = null;
  if (store) {
    updatedNode = bindNodeTemplate({
      store,
      nodeId: node.id,
      vmid: importedVmid,
      alias: cleanAlias,
      asDefault,
      nodeScope: templateNodeScope(node),
    });
  }

  return {
    ok: true,
    nodeId: node.id,
    vmid: importedVmid,
    alias: cleanAlias,
    asDefault: Boolean(asDefault),
    format,
    kind: isVzdump ? 'vzdump' : 'disk',
    path: targetPath,
    sizeBytes,
    node: updatedNode,
  };
}

export function createNodeComponentJobHandlers({ store, vault = null, sshRunner = runSshCommand, driverFactory = createNodeDriver, ikuaiFactory = createIkuaiClient } = {}) {
  return {
    node_gateway_upgrade: async (job) => {
      const db = store.read();
      const node = (db.computeNodes || []).find(row => row.id === job.targetId || row.id === job.payload?.nodeId);
      const gateway = (db.infraVms || []).find(row => row.id === Number(job.payload?.gatewayId));
      if (!node || !gateway || gateway.role !== 'gateway' || gateway.nodeId !== node.id) {
        throw Object.assign(new Error('网关升级目标不存在'), { status: 404, code: 'GATEWAY_NOT_FOUND', retryable: false });
      }
      const unchanged = (currentNode, current) => currentNode && current && currentNode.id === job.payload.nodeId
        && job.targetId === currentNode.id && templateNodeScope(currentNode) === job.payload.nodeScope
        && current.nodeId === currentNode.id && current.gatewayIdentity === job.payload.identity
        && String(current.vmid) === job.payload.vmid && current.gatewayScope === job.payload.nodeScope
        && job.payload.toVersion === gatewayAgentVersion
        && [job.payload.fromVersion, job.payload.toVersion].includes(current.gatewayVersion);
      if (!unchanged(node, gateway)) throw Object.assign(new Error('网关升级目标已变更'), { retryable: false });
      const locks = gatewayOperationLocks(store);
      if (locks.has(gateway.id)) return { deferred: true, retryAfterMs: 5000 };
      locks.add(gateway.id);
      const onProgress = createJobProgressUpdater(store, job.id);
      try {
        const result = await upgradeGateway({ vault, node, gateway, onProgress, sshRunner, jobId: job.id });
        store.write(state => {
          const current = state.infraVms.find(row => row.id === gateway.id);
          if (!unchanged(state.computeNodes.find(row => row.id === node.id), current)) {
            throw Object.assign(new Error('网关身份在升级期间发生变化'), { retryable: false });
          }
          current.gatewayVersion = result.version;
          current.gatewayUpgradeAt = now();
          current.gatewayUpgradeRecovery = '';
          const actor = (state.users || []).find(user => user.id === Number(job.payload?.actorId));
          if (actor) addRow(state, 'logs', { userId: actor.id, description: `网关 ${node.id}/${gateway.vmid} 升级到 ${result.version}，服务与配置校验通过` });
        });
        onProgress(normalizeProgressState('completed', 100, 100));
        return result;
      } catch (error) {
        store.write(state => {
          const current = state.infraVms.find(row => row.id === gateway.id);
          if (unchanged(state.computeNodes.find(row => row.id === node.id), current)) {
            current.gatewayUpgradeRecovery = error.code === 'GATEWAY_UPGRADE_FAILED' ? 'verified' : 'unconfirmed';
          }
        });
        throw error;
      } finally {
        locks.delete(gateway.id);
      }
    },
    node_maintenance: async (job) => {
      const node = (store.read().computeNodes || []).find((row) => row.id === job.targetId || row.id === job.payload?.nodeId);
      if (!node) throw Object.assign(new Error('计算节点不存在'), { status: 404, code: 'NODE_NOT_FOUND' });
      const result = await runNodeMaintenance({ node, vault, action: job.payload?.action, sshRunner, driverFactory });
      store.write((db) => { const actor = (db.users || []).find((u) => u.id === Number(job.payload?.actorId)); if (actor) addRow(db, 'logs', { userId: actor.id, description: `节点 ${node.id} 维护完成：${job.payload?.action}` }); });
      return result;
    },
    node_template_import: async (job) => {
      const node = (store.read().computeNodes || []).find((row) => row.id === job.targetId || row.id === job.payload?.nodeId);
      if (!node) throw Object.assign(new Error('计算节点不存在'), { status: 404, code: 'NODE_NOT_FOUND' });
      const cacheKey = job.payload?.cacheKey || '';
      if (job.targetId !== job.payload?.nodeId) throw Object.assign(new Error('任务计算节点不匹配'), { retryable: false });
      if (cacheKey && !job.payload?.manual && !templateJobInUse(store.read(), job.id)) return { skipped: true };
      const scope = job.payload.nodeScope;
      if ((cacheKey || scope) && (!node.enabled || templateNodeScope(node) !== scope)) {
        throw Object.assign(new Error('模板任务绑定的节点连接已变更或停用'), { retryable: false });
      }
      const onProgress = createJobProgressUpdater(store, job.id);
      const multipart = job.payload?.archiveKind === 'multipart';
      const single = job.payload?.archiveKind === 'single' ? verifiedReleaseAsset(job.payload) : null;
      if (job.payload?.archiveKind === 'single' && (!single || single.key !== job.payload.key || cacheKeyFor(node, single) !== cacheKey)) {
        throw Object.assign(new Error('任务中的固定模板版本或目标节点无效'), { retryable: false });
      }
      if (multipart || single) {
        const asset = single || verifiedReleaseAsset(job.payload);
        const cache = asset && verifiedTemplateCache(store.read(), node, asset);
        if (cache && !job.payload.vmid && !job.payload.asDefault
            && await confirmedTemplate(driverFactory(node, vault), cache.vmid, importedTemplateName(cacheKey))) {
          onProgress(normalizeProgressState('completed', asset.sizeBytes, asset.sizeBytes));
          return { ...cache, sizeBytes: asset.sizeBytes, cached: true };
        }
      }
      if (multipart) {
        const asset = registeredMultipartAsset(job.payload.id, job.payload.url);
        if (!asset || asset.key !== job.payload.key || cacheKeyFor(node, asset) !== cacheKey) {
          throw Object.assign(new Error('任务中的固定模板版本或目标节点无效'), { retryable: false });
        }
        const report = await runMultipartTemplate(node, vault, job.payload, {
          runId: job.id, sshRunner, onProgress: (phase, bytes, total, extra) => onProgress(normalizeProgressState(phase, bytes, total, extra)),
        });
        const driver = driverFactory(node, vault);
        const config = await driver.config(report.vmid);
        if (!await confirmedTemplate(driver, report.vmid, importedTemplateName(cacheKey)) || config.ostype !== asset.ostype || config.citype !== 'configdrive2') {
          throw Object.assign(new Error('确认模板：目标节点未确认 Windows 模板及 ConfigDrive2'), { retryable: false });
        }
        // A cleanup failure is retryable through the node's restore record.
        await runMultipartTemplate(node, vault, job.payload, { op: 'cleanup', runId: job.id, sshRunner });
        const result = { ...report, alias: asset.alias, nodeId: node.id, asset };
        store.write(db => {
          const latestNode = db.computeNodes.find(row => row.id === node.id);
          if (!latestNode?.enabled || templateNodeScope(latestNode) !== job.payload.nodeScope) {
            throw Object.assign(new Error('确认模板：计算节点配置已变更'), { retryable: false });
          }
          const stampedAt = now();
          (db.nodeTemplateCache ||= {})[cacheKey] = { nodeId: node.id, vmid: report.vmid, alias: asset.alias,
            asset, verifiedSha256: report.sha256, verifiedAt: stampedAt };
          if (job.payload.manual && !job.payload.cacheOnly && !latestNode.pve.cloudTemplateBindings) {
            (latestNode.pve.imageSources ||= {})[asset.alias] = `template:${report.vmid}`;
            if (job.payload.asDefault) latestNode.pve.templateVmid = report.vmid;
            latestNode.updatedAt = stampedAt;
          }
          for (const row of db.asyncJobs) {
            if (row.payload?.cacheKey === cacheKey && ['failed', 'cancelled'].includes(row.status)) row.templateFilesCleanedAt = stampedAt;
          }
          const actor = (db.users || []).find(user => user.id === Number(job.payload.actorId));
          if (actor) addRow(db, 'logs', { userId: actor.id, description: `节点 ${node.id} 从 GitHub 导入模板 #${report.vmid} (${asset.alias})` });
        });
        onProgress(normalizeProgressState('completed', asset.sizeBytes, asset.sizeBytes));
        return result;
      }
      const result = await importGitHubTemplate({
        store: cacheKey ? null : store,
        node,
        vault,
        url: job.payload?.url,
        filename: job.payload?.filename || '',
        alias: job.payload?.alias || '',
        vmid: job.payload?.vmid || '',
        asDefault: job.payload?.asDefault === true,
        ostype: job.payload?.ostype || 'l26',
        sizeBytes: Number(job.payload?.sizeBytes || 0),
        sha256: job.payload?.sha256,
        cacheKey,
        onProgress,
        sshRunner,
        driverFactory,
      }).catch(error => {
        if (error.code === 'TEMPLATE_IMPORT_UNCERTAIN') error.retryable = false;
        throw error;
      });
      if (cacheKey && !await confirmedTemplate(driverFactory(node, vault), result.vmid, importedTemplateName(cacheKey))) {
        throw new Error('目标计算节点未确认导入后的模板');
      }
      store.write((db) => {
        if (cacheKey) {
          const latestNode = db.computeNodes.find(row => row.id === node.id);
          if (!latestNode?.enabled || templateNodeScope(latestNode) !== job.payload.nodeScope) {
            throw Object.assign(new Error('确认模板：计算节点配置已变更'), { retryable: false });
          }
          if (single && result.sizeBytes !== single.sizeBytes) throw new Error('节点返回的模板归档大小不匹配');
          (db.nodeTemplateCache ||= {})[cacheKey] = { nodeId: node.id, vmid: result.vmid, alias: result.alias,
            ...(single && { asset: single, verifiedSha256: single.sha256, verifiedAt: now() }) };
        }
        const actor = (db.users || []).find((u) => u.id === Number(job.payload?.actorId));
        if (actor) addRow(db, 'logs', { userId: actor.id, description: `节点 ${node.id} 从 GitHub 导入模板 #${result.vmid} (${result.alias})` });
      });
      return result;
    },
    node_component_delete: async job => {
      const node = store.read().computeNodes.find(row => row.id === job.targetId);
      if (![gatewayComponent.id, gatewayImageComponent.id].includes(job.payload?.componentId)
          || (job.payload.componentId === gatewayComponent.id) !== Boolean(job.payload.gateway)) {
        throw Object.assign(new Error('网关部署参数无效'), { retryable: false });
      }
      const gatewayId = job.payload.gateway?.id;
      const locks = gatewayOperationLocks(store);
      if (gatewayId && locks.has(gatewayId)) return { deferred: true, retryAfterMs: 5000 };
      if (gatewayId) locks.add(gatewayId);
      try {
        return await removeGatewayComponent({ store, vault, node, job, sshRunner, ikuaiFactory });
      } finally {
        if (gatewayId) locks.delete(gatewayId);
      }
    },
    node_component_install: async (job) => {
      const node = (store.read().computeNodes || []).find((row) => row.id === job.targetId || row.id === job.payload?.nodeId);
      if (!node) throw Object.assign(new Error('计算节点不存在'), { status: 404, code: 'NODE_NOT_FOUND' });
      const onProgress = createJobProgressUpdater(store, job.id);
      if (job.payload?.componentId === gatewayComponent.id) {
        return deployGateway({ store, vault, node, job, driverFactory, sshRunner, ikuaiFactory, onProgress });
      }
      if (job.payload?.componentId === gatewayImageComponent.id && (!node.enabled || templateNodeScope(node) !== job.payload.nodeScope)) {
        throw Object.assign(new Error('网关下载目标已变更或停用'), { retryable: false });
      }
      const result = await installNodeComponent({
        store,
        node,
        vault,
        componentId: job.payload?.componentId,
        customUrl: job.payload?.customUrl || '',
        filename: job.payload?.filename || '',
        kind: job.payload?.kind || '',
        applyToNode: job.payload?.applyToNode !== false,
        onProgress,
        sshRunner,
      });
      store.write((db) => {
        const actor = (db.users || []).find((u) => u.id === Number(job.payload?.actorId));
        if (actor) addRow(db, 'logs', { userId: actor.id, description: `节点 ${node.id} 组件安装完成：${result.path}` });
      });
      return result;
    },
    node_image_download: async job => {
      const node = (store.read().computeNodes || []).find(row => row.id === job.targetId || row.id === job.payload?.nodeId);
      if (!node) throw Object.assign(new Error('计算节点不存在'), { status: 404, code: 'NODE_NOT_FOUND' });
      const onProgress = createJobProgressUpdater(store, job.id);
      const publicationId = createHash('sha256').update(JSON.stringify([job.targetId, job.id, job.createdAt])).digest('hex');
      const result = await downloadNodeImage({
        node, vault, target: job.payload, publicationId, onProgress, sshRunner, driverFactory,
      });
      onProgress(normalizeProgressState('completed', result.size, result.size));
      store.write(db => {
        const actor = (db.users || []).find(user => user.id === Number(job.payload?.actorId));
        if (actor) addRow(db, 'logs', { userId: actor.id, description: `节点 ${node.id} 远程下载镜像完成：${result.filename}` });
      });
      return result;
    },
  };
}
