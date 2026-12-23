import { MockDriver } from './compute/mock-driver.mjs';
import { validatePveEndpoint } from './compute/pve-client.mjs';
import { PveDriver } from './compute/pve-driver.mjs';
import { IKuaiClient } from './ikuai.mjs';
import { DEFAULT_VM_PREFERENCES, MODERN_VM_PREFERENCES, normalizeVmPreferences } from './vm-preferences.mjs';
import { deliveryDiskIoLimits, normalizeDiskIoLimits } from './disk-io.mjs';
import { isIP } from 'node:net';

const NODE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/;
const FINGERPRINT = /^(?:SHA256:[A-Za-z0-9+/=]+|(?:[0-9a-fA-F]{2}:){15,31}[0-9a-fA-F]{2})$/;
const GENERIC_PROTOCOLS = new Set(['s3', 'webdav', 'sftp', 'ftp']);
const NATIVE_PROTOCOLS = new Set(['pbs', 'nfs', 'cifs']);
const STORAGE_MODES = new Set(['local', 'cloud', 'local_staging_cloud']);
const CLOUD_CONFIG_KEYS = new Set([
  'endpoint', 'region', 'bucket', 'prefix', 'basePath', 'host', 'port', 'secure', 'passive',
  'forcePathStyle', 'serverSideEncryption', 'storageClass', 'share', 'export', 'datastore', 'server', 'fingerprint', 'insecure', 'tlsVerify',
]);
const SSH_AUTH_KEYS = ['password', 'privateKey', 'passphrase'];
const BACKUP_AUTH_KEYS = ['accessKey', 'secretKey', 'sessionToken', 'username', 'password', 'privateKey', 'passphrase'];
const text = (value, fallback = '') => value === undefined || value === null ? fallback : String(value).trim();
const bool = (value, fallback = false) => value === undefined ? fallback : value === true || value === 'true' || value === 'on' || value === 1 || value === '1';
const num = (value, fallback, min, max) => {
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max ? number : fallback;
};
const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
// 输入不合法时带上 status，接口层会把它作为 400 返回并显示具体原因；普通 Error 会被当作服务器内部错误。
const invalid = (message, code = 'VALIDATION_ERROR') => Object.assign(new Error(message), { status: 400, code });

function optionalInteger(value, label, min, max) {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw Object.assign(new Error(`${label}须为 ${min}–${max} 的整数`), { status: 400, code: 'VALIDATION_ERROR' });
  }
  return parsed;
}

export function nodeBandwidthLimit(node) {
  const max = Number(node?.bandwidth?.maxMbps);
  return Number.isSafeInteger(max) && max > 0 ? max : 0;
}

export function resolveInstanceNode(db, instance) {
  if (!instance) return null;
  const nodes = db.computeNodes || [];
  for (const id of [instance.pve?.nodeId, instance.node]) {
    if (id) {
      const node = nodes.find((row) => row.id === id);
      if (node) return node;
    }
  }
  if (!instance.pve?.nodeId && instance.pve?.node) {
    const matching = nodes.filter((row) => row.pve?.nodeName === instance.pve.node);
    if (matching.length === 1) return matching[0];
  }
  return null;
}

function normalizeImageSources(raw) {
  const result = {};
  if (typeof raw === 'string') {
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim().slice(0, 80);
      const val = trimmed.slice(eq + 1).trim().slice(0, 260);
      if (key && val) result[key] = val;
    }
    return result;
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      const key = text(k).slice(0, 80);
      const val = text(v).slice(0, 260);
      if (key && val) result[key] = val;
    }
  }
  return result;
}

export function resolvePveImageSource({ image = '', product = null, node = null, overrideImportFrom = '', exactTemplateOnly = false, env = process.env } = {}) {
  const wanted = text(image);
  const imgKey = value => value.toLowerCase().replace(/[\s_.-]+/g, '-');
  const templateRef = value => /^(?:template:)?([1-9]\d{2,8})$/i.exec(text(value))?.[1];
  const tryMatch = (sources) => {
    if (!sources || typeof sources !== 'object' || !wanted) return '';
    if (exactTemplateOnly) {
      if (Object.hasOwn(sources, wanted) && templateRef(sources[wanted])) return text(sources[wanted]);
      const matches = new Set(Object.entries(sources)
        .filter(([key]) => imgKey(key) === imgKey(wanted)).map(([, value]) => templateRef(value)).filter(Boolean));
      return matches.size === 1 ? 'template:' + [...matches][0] : '';
    }
    if (Object.hasOwn(sources, wanted)) return text(sources[wanted]);
    const lower = wanted.toLowerCase();
    for (const [k, v] of Object.entries(sources)) {
      if (k.toLowerCase() === lower) return text(v);
    }
    for (const [k, v] of Object.entries(sources)) {
      const kl = k.toLowerCase();
      if (kl.endsWith('*') && lower.startsWith(kl.slice(0, -1))) return text(v);
    }
    return '';
  };
  const explicit = text(overrideImportFrom);
  if (explicit) return { importFrom: explicit, templateVmid: undefined };
  const mapped = tryMatch(product?.pveImageSources) || tryMatch(node?.pve?.imageSources);
  if (mapped) {
    if (/^template:([1-9]\d{2,8})$/i.test(mapped)) return { importFrom: '', templateVmid: RegExp.$1 };
    if (/^[1-9]\d{2,8}$/.test(mapped)) return { importFrom: '', templateVmid: mapped };
    if (!exactTemplateOnly) return { importFrom: mapped, templateVmid: undefined };
  }
  if (exactTemplateOnly) return { importFrom: '', templateVmid: undefined };
  return {
    importFrom: text(product?.pveImportFrom || node?.pve?.importFrom || env.PVE_IMPORT_FROM),
    templateVmid: product?.pveTemplateVmid || node?.pve?.templateVmid || undefined,
  };
}

function endpoint(value, label) {
  if (!value) return '';
  let url;
  try { url = new URL(value); } catch { throw invalid(`${label}必须是完整 HTTP(S) 地址`); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw invalid(`${label}格式不正确`);
  return url.href.replace(/\/$/, '');
}

export function normalizeIkuaiEndpoint(value) {
  const address = text(value);
  if (!address) return '';
  if (isIP(address) === 6) return endpoint(`http://[${address}]`, '爱快地址');
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(address);
  const malformedScheme = /^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i.test(address) && !hasScheme;
  if (/[\\\s]/.test(address) || malformedScheme) throw invalid('爱快地址格式不正确');
  return endpoint(hasScheme ? address : `http://${address}`, '爱快地址');
}

function host(value, label) {
  const result = text(value);
  if (!result) return '';
  if (!HOST.test(result) || /[\/\\\s]/.test(result)) throw invalid(`${label}格式不正确`);
  return result;
}

// PVE 的 nameserver 参数用空格分隔多个地址，最多 3 个，会原样写入虚拟机的 cloud-init。
// 界面上允许用逗号或空格分隔，保存时统一成空格。
export function normalizeNameservers(value) {
  const entries = text(value).split(/[,\s]+/).filter(Boolean);
  if (entries.length > 3) throw invalid('默认 DNS 最多填写 3 个地址');
  if (entries.some(entry => !isIP(entry))) throw invalid('默认 DNS 须为有效的 IPv4 或 IPv6 地址，多个地址用空格或逗号分隔');
  return entries.join(' ');
}

function hostKeyFingerprint(value) {
  const result = text(value);
  if (!result) return '';
  if (!FINGERPRINT.test(result)) throw invalid('SSH 主机指纹格式不正确，需为 SHA256 或冒号分隔的十六进制指纹');
  return result;
}

function decryptAuth(encoded, vault) {
  if (!encoded) return {};
  if (!vault) throw Object.assign(new Error('VAULT_KEY 未配置，无法读取节点凭据'), { status: 503, code: 'VAULT_NOT_CONFIGURED' });
  return vault.decryptJson(encoded);
}

function encryptAuth(value, vault, previous) {
  if (value === undefined) return previous || '';
  if (!value || !Object.values(value).some((item) => text(item))) return '';
  if (!vault) throw Object.assign(new Error('VAULT_KEY 未配置，无法保存节点凭据'), { status: 503, code: 'VAULT_NOT_CONFIGURED' });
  return vault.encryptJson(value);
}

function mergeAuth(input, inputObject, old, prefix, keys) {
  const source = object(inputObject);
  const auth = {};
  for (const key of keys) {
    const camel = `${prefix}${key.charAt(0).toUpperCase()}${key.slice(1)}`;
    auth[key] = text(source[key] ?? input[camel], old[key] || '');
  }
  return auth;
}

function authTouched(input, inputObject, prefix, keys) {
  if (inputObject !== undefined) return true;
  return keys.some((key) => input[`${prefix}${key.charAt(0).toUpperCase()}${key.slice(1)}`] !== undefined);
}

function normalizedCloudConfig(input, existing) {
  const source = { ...object(existing), ...object(input) };
  const result = {};
  for (const key of CLOUD_CONFIG_KEYS) {
    if (source[key] === undefined || source[key] === null) continue;
    if (['secure', 'passive', 'forcePathStyle', 'insecure', 'tlsVerify'].includes(key)) result[key] = bool(source[key]);
    else if (key === 'port') result.port = num(source.port, 0, 0, 65535);
    else if (key === 'fingerprint') {
      result[key] = text(source[key]);
      if (result[key] && !/^(?:[0-9a-f]{2}:){31}[0-9a-f]{2}$/i.test(result[key])) throw invalid('PBS TLS 指纹需为冒号分隔的 SHA-256 指纹');
    }
    else result[key] = text(source[key]).slice(0, 1000);
  }
  return result;
}

function validateBackup(ssh, sshAuthEnc, backup, backupAuth) {
  const mode = backup.storageMode;
  const protocol = backup.cloudProtocol;
  if (!STORAGE_MODES.has(mode)) throw invalid('备份存储模式无效');
  if (mode === 'local') {
    if (protocol !== 'none') throw invalid('仅本地存储模式不能配置云端协议');
    return;
  }
  if (mode === 'cloud') {
    if (!NATIVE_PROTOCOLS.has(protocol)) throw invalid('仅云端直写只允许 PBS / NFS / CIFS，S3 / WebDAV / SFTP / FTP 必须使用本地暂存+云端');
    if (!backup.cloudStorageId) throw invalid('仅云端直写必须填写 PVE 存储 ID');
    return;
  }
  if (!GENERIC_PROTOCOLS.has(protocol)) throw invalid('本地暂存+云端必须选择 S3 / WebDAV / SFTP / FTP');
  if (!ssh.enabled) throw invalid('通用协议上传需要启用节点 SSH');
  if (!ssh.host || !ssh.username) throw invalid('通用协议上传需要填写 SSH 地址和用户名');
  if (!sshAuthEnc) throw invalid('通用协议上传需要配置 SSH 凭据');
  if (protocol === 's3') {
    if (!backup.cloudConfig.endpoint || !backup.cloudConfig.bucket) throw invalid('S3 需要填写 Endpoint 和 Bucket');
  } else if (protocol === 'webdav') {
    if (!backup.cloudConfig.endpoint) throw invalid('WebDAV 需要填写 Endpoint');
  } else if (protocol === 'sftp') {
    if (!backup.cloudConfig.host) throw invalid('SFTP 需要填写云端主机');
    if (!backupAuth.username) throw invalid('SFTP 需要填写登录用户名', 'SFTP_BACKUP_USERNAME_REQUIRED');
    if (!backupAuth.password && !backupAuth.privateKey) throw invalid('SFTP 需要配置登录凭据或私钥', 'SFTP_BACKUP_CREDENTIALS_REQUIRED');
  } else if (protocol === 'ftp') {
    if (!backup.cloudConfig.host) throw invalid('FTP 需要填写云端主机');
    if (!backupAuth.username && !backupAuth.password) throw invalid('FTP 需要配置登录凭据', 'FTP_BACKUP_CREDENTIALS_REQUIRED');
  }
}

// 定时监控写入的探测结果；节点被编辑时原样保留。
const MONITOR_FIELDS = ['monitorStatus', 'monitorSince', 'monitorCheckedAt', 'monitorLatencyMs', 'monitorFailures', 'monitorError', 'monitorAlertedAt'];
const monitorState = existing => Object.fromEntries(MONITOR_FIELDS.filter(key => existing?.[key] !== undefined).map(key => [key, existing[key]]));

export function normalizeComputeNode(input = {}, existing = null, { vault = null, preview = false } = {}) {
  const id = text(input.id ?? existing?.id).toLowerCase();
  if (!NODE_ID.test(id)) throw invalid('节点编号需为小写字母、数字或短横线，1-64 位');
  const pve = { ...(existing?.pve || {}), ...(input.pve || {}) };
  const pveEndpoint = text(pve.endpoint) ? validatePveEndpoint(text(pve.endpoint)) : '';
  const ikuai = { ...(existing?.ikuai || {}), ...(input.ikuai || {}) };
  const capacity = { ...(existing?.capacity || {}), ...(input.capacity || {}) };
  const bandwidth = { ...(existing?.bandwidth || {}), ...(input.bandwidth || {}) };
  const maxNatRules = Object.hasOwn(input, 'maxNatRulesPerInstance') ? input.maxNatRulesPerInstance : existing?.maxNatRulesPerInstance;
  const maxWebsites = Object.hasOwn(input, 'maxWebsitesPerInstance') ? input.maxWebsitesPerInstance : existing?.maxWebsitesPerInstance;
  const ipCooldown = Object.hasOwn(input, 'ipCooldownMinutes') ? input.ipCooldownMinutes : existing?.ipCooldownMinutes;
  const autoProvision = Object.hasOwn(input, 'autoProvision') ? input.autoProvision : existing?.autoProvision;
  if (autoProvision != null && typeof autoProvision !== 'boolean') throw invalid('自动开通设置无效');
  const availabilityProbe = Object.hasOwn(input, 'availabilityProbe') ? input.availabilityProbe : existing?.availabilityProbe;
  if (availabilityProbe != null && typeof availabilityProbe !== 'boolean') throw invalid('可用性监控设置无效');
  const sshInput = { ...(existing?.ssh || {}), ...(input.ssh || {}) };
  const backupInput = { ...(existing?.backup || {}), ...(input.backup || {}) };
  const driverType = text(input.driverType ?? existing?.driverType, 'pve').toLowerCase();
  if (!['pve', 'mock', 'manual', 'zmf'].includes(driverType)) throw invalid('驱动类型无效');

  const ssh = {
    enabled: bool(sshInput.enabled, false),
    host: host(sshInput.host, 'SSH 地址'),
    port: num(sshInput.port, 22, 1, 65535),
    username: text(sshInput.username).slice(0, 120),
    authType: ['key', 'password'].includes(text(sshInput.authType, 'password')) ? text(sshInput.authType, 'password') : 'password',
    hostKeyFingerprint: hostKeyFingerprint(sshInput.hostKeyFingerprint),
  };
  if (ssh.enabled && (!ssh.host || !ssh.username)) throw invalid('启用 SSH 时必须填写地址和用户名');
  const ikuaiEndpoint = normalizeIkuaiEndpoint(ikuai.endpoint);
  const samePve = pveEndpoint === existing?.pve?.endpoint;
  const sameIkuai = ikuaiEndpoint === existing?.ikuai?.endpoint;
  const sameSsh = ['host', 'port', 'username', 'authType', 'hostKeyFingerprint'].every(key => ssh[key] === existing?.ssh?.[key]);
  const oldPveAuth = existing?.pveAuthEnc && (!preview || samePve) ? decryptAuth(existing.pveAuthEnc, vault) : {};
  const oldIkuaiAuth = existing?.ikuaiAuthEnc && (!preview || sameIkuai) ? decryptAuth(existing.ikuaiAuthEnc, vault) : {};
  const oldSshAuth = existing?.sshAuthEnc && (!preview || sameSsh) ? decryptAuth(existing.sshAuthEnc, vault) : {};
  if (preview && text(pve.username, 'root@pam') !== text(existing?.pve?.username, 'root@pam')) delete oldPveAuth.password;
  if (preview && text(input.ikuaiUsername, oldIkuaiAuth.username || 'admin') !== (oldIkuaiAuth.username || 'admin')) delete oldIkuaiAuth.password;
  const oldBackupAuth = existing?.backupAuthEnc ? decryptAuth(existing.backupAuthEnc, vault) : {};
  // 选了认证方式时只保留该方式的凭据，另一种清空，避免切换后旧凭据仍被使用。
  const pveMethod = input.pveAuthMethod === 'password' ? 'password' : input.pveAuthMethod === 'token' ? 'token' : '';
  const pveAuth = {
    token: pveMethod === 'password' ? '' : text(input.pveToken, oldPveAuth.token || ''),
    password: pveMethod === 'token' ? '' : text(input.pvePassword, oldPveAuth.password || ''),
  };
  const selectedIkuaiMethod = input.ikuaiAuthMethod ?? input.ikuai?.authMethod;
  const ikuaiMethod = ['token', 'password', 'mock'].includes(selectedIkuaiMethod) ? selectedIkuaiMethod : '';
  const ikuaiAuth = {
    token: ikuaiMethod === 'password' ? '' : text(input.ikuaiToken, oldIkuaiAuth.token || ''),
    username: ikuaiMethod === 'token' || ikuaiMethod === 'mock' ? '' : text(input.ikuaiUsername, oldIkuaiAuth.username || (ikuaiMethod === 'password' ? 'admin' : '')),
    password: ikuaiMethod === 'token' ? '' : text(input.ikuaiPassword, oldIkuaiAuth.password || ''),
  };
  const sshAuth = mergeAuth(input, input.sshAuth, oldSshAuth, 'ssh', SSH_AUTH_KEYS);
  const backupAuth = mergeAuth(input, input.backupAuth, oldBackupAuth, 'backup', BACKUP_AUTH_KEYS);
  const pveAuthEnc = encryptAuth(preview || pveMethod || input.pveToken !== undefined || input.pvePassword !== undefined ? pveAuth : undefined, vault, existing?.pveAuthEnc);
  const ikuaiAuthEnc = encryptAuth(preview || ikuaiMethod || input.ikuaiToken !== undefined || input.ikuaiUsername !== undefined || input.ikuaiPassword !== undefined ? ikuaiAuth : undefined, vault, existing?.ikuaiAuthEnc);
  const sshAuthEnc = encryptAuth(preview || authTouched(input, input.sshAuth, 'ssh', SSH_AUTH_KEYS) ? sshAuth : undefined, vault, existing?.sshAuthEnc);
  const backupAuthEnc = encryptAuth(authTouched(input, input.backupAuth, 'backup', BACKUP_AUTH_KEYS) ? backupAuth : undefined, vault, existing?.backupAuthEnc);

  const ikuaiMode = ikuaiMethod === 'token' ? 'v4' : ikuaiMethod === 'password' ? 'legacy' : ikuaiMethod === 'mock' ? 'mock'
    : ['mock', 'v4', 'legacy'].includes(text(ikuai.mode)) ? text(ikuai.mode) : 'mock';
  const proxyViaSsh = ikuaiMode !== 'mock' && ikuai.proxyViaSsh === true;
  const pveProxyViaSsh = driverType === 'pve' && pve.proxyViaSsh === true;
  const sshReady = ssh.enabled && ssh.hostKeyFingerprint && (ssh.authType === 'key' ? sshAuth.privateKey : sshAuth.password);
  if (pveProxyViaSsh && (!pveEndpoint || !sshReady)) {
    throw invalid('通过 SSH 访问 PVE 需要填写 PVE 地址，并启用节点 SSH、配置主机指纹和登录凭据', 'PVE_SSH_NOT_CONFIGURED');
  }
  if (proxyViaSsh && (!ikuaiEndpoint || !sshReady)) {
    throw invalid('通过 PVE 主机访问爱快需要填写爱快地址，并启用节点 SSH、配置主机指纹和登录凭据', 'IKUAI_SSH_NOT_CONFIGURED');
  }

  const cloudConfig = normalizedCloudConfig(backupInput.cloudConfig, existing?.backup?.cloudConfig);
  if (cloudConfig.endpoint) cloudConfig.endpoint = endpoint(cloudConfig.endpoint, '云存储 Endpoint');
  if (cloudConfig.host) cloudConfig.host = host(cloudConfig.host, '云存储主机');
  const backup = {
    storageMode: text(backupInput.storageMode, 'local').toLowerCase(),
    localStorage: text(backupInput.localStorage, 'local').slice(0, 64),
    localDumpDir: text(backupInput.localDumpDir).slice(0, 500),
    cloudProtocol: text(backupInput.cloudProtocol, 'none').toLowerCase(),
    cloudStorageId: text(backupInput.cloudStorageId).slice(0, 64),
    cloudConfig,
    compression: ['zstd', 'lzo', 'gzip'].includes(text(backupInput.compression, 'zstd').toLowerCase()) ? text(backupInput.compression, 'zstd').toLowerCase() : 'zstd',
    chunkSizeMB: num(backupInput.chunkSizeMB, 16, 1, 1024),
    keepLocalAfterUpload: bool(backupInput.keepLocalAfterUpload, false),
    deleteCloudBackupsOnDestroy: backupInput.deleteCloudBackupsOnDestroy == null || backupInput.deleteCloudBackupsOnDestroy === ''
      ? null : bool(backupInput.deleteCloudBackupsOnDestroy),
    maxSnapshotsPerInstance: optionalInteger(backupInput.maxSnapshotsPerInstance, '快照上限', 0, 1000),
    maxBackupsPerInstance: optionalInteger(backupInput.maxBackupsPerInstance, '备份上限', 0, 1000),
  };
  if (!backup.localStorage) backup.localStorage = 'local';
  validateBackup(ssh, sshAuthEnc, backup, backupAuth);

  return {
    id,
    ...monitorState(existing),
    name: text(input.name ?? existing?.name, id).slice(0, 80),
    driverType,
    enabled: input.enabled === undefined ? existing?.enabled !== false : input.enabled === true,
    pve: {
      endpoint: pveEndpoint,
      proxyViaSsh: pveProxyViaSsh,
      username: text(pve.username, 'root@pam'),
      nodeName: text(pve.nodeName, 'pve'),
      storage: text(pve.storage, 'local-lvm'),
      bridge: text(pve.bridge, 'vmbr0'),
      rescueIso: text(pve.rescueIso),
      winRescueIso: text(pve.winRescueIso),
      templateVmid: /^[1-9]\d{2,8}$/.test(text(pve.templateVmid)) ? text(pve.templateVmid) : '',
      importFrom: text(pve.importFrom),
      imageSources: normalizeImageSources(pve.imageSources),
      ...(existing?.pve?.cloudTemplateBindings && { cloudTemplateBindings: existing.pve.cloudTemplateBindings }),
      cloudUser: text(pve.cloudUser, 'root'),
      // 记录所选的认证方式，编辑节点时据此显示对应的输入框；未选择时沿用已保存的值。
      ...(pveMethod ? { authMethod: pveMethod } : existing?.pve?.authMethod ? { authMethod: existing.pve.authMethod } : {}),
      nameserver: normalizeNameservers(pve.nameserver),
      cicustom: text(pve.cicustom),
      timeoutMs: num(pve.timeoutMs, 30000, 1000, 600000),
      tlsVerify: pve.tlsVerify === undefined ? true : pve.tlsVerify === true,
      cloudInit: pve.cloudInit !== false,
      natDiskIoLimits: normalizeDiskIoLimits(pve.natDiskIoLimits),
      dedicatedDiskIoLimits: normalizeDiskIoLimits(pve.dedicatedDiskIoLimits),
      vmPreferences: normalizeVmPreferences(pve.vmPreferences, existing ? existing.pve?.vmPreferences || DEFAULT_VM_PREFERENCES : MODERN_VM_PREFERENCES),
    },
    ikuai: {
      ...(existing?.ikuai?.infraVmId != null && { infraVmId: existing.ikuai.infraVmId, vmid: existing.ikuai.vmid }),
      mode: ikuaiMode,
      endpoint: ikuaiEndpoint,
      wanInterface: text(ikuai.wanInterface, 'wan1'),
      srcAddr: text(ikuai.srcAddr),
      tlsInsecure: ikuai.tlsInsecure === true,
      proxyViaSsh,
      publicHost: text(ikuai.publicHost),
      portRanges: text(ikuai.portRanges),
    },
    capacity: {
      cpuBase: num(capacity.cpuBase, 0, 0, 1000000),
      cpuOvercommit: num(capacity.cpuOvercommit, 1, 1, 10),
      memMbBase: num(capacity.memMbBase, 0, 0, 1e9),
      memOvercommit: num(capacity.memOvercommit, 1, 1, 10),
      diskGbBase: num(capacity.diskGbBase, 0, 0, 1e9),
    },
    bandwidth: {
      totalMbps: optionalInteger(bandwidth.totalMbps, '物理机总出口带宽', 1, 1000000),
      totalInMbps: optionalInteger(bandwidth.totalInMbps, '物理机总入口带宽', 1, 1000000),
      // Only the dedicated interface endpoint sets totals for detected ports.
      interfaces: object(existing?.bandwidth?.interfaces),
      maxMbps: optionalInteger(bandwidth.maxMbps, '带宽上限', 1, 1000000),
    },
    maxNatRulesPerInstance: optionalInteger(maxNatRules, '端口映射上限', 0, 1000),
    maxWebsitesPerInstance: optionalInteger(maxWebsites, '网站数量上限', 0, 1000),
    ipCooldownMinutes: optionalInteger(ipCooldown, 'IP 回收冷却时间', 0, 525600),
    autoProvision: autoProvision ?? null,
    availabilityProbe: availabilityProbe ?? null,
    ssh,
    backup,
    pveAuthEnc,
    ikuaiAuthEnc,
    sshAuthEnc,
    backupAuthEnc,
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

export function publicComputeNode(node, vault) {
  const { pveAuthEnc, ikuaiAuthEnc, sshAuthEnc, backupAuthEnc, ...safe } = node;
  const savedCredentials = {};
  if (vault) {
    for (const [type, encoded] of Object.entries({ pve: pveAuthEnc, ikuai: ikuaiAuthEnc, ssh: sshAuthEnc, backup: backupAuthEnc })) {
      // A broken credential should still allow the administrator to open the node list.
      let auth;
      try { auth = decryptAuth(encoded, vault); } catch { continue; }
      for (const [key, value] of Object.entries(auth)) {
        if (value) savedCredentials[type + key[0].toUpperCase() + key.slice(1)] = true;
      }
    }
  }
  return {
    ...safe,
    pve: {
      ...safe.pve,
      natDiskIoLimits: safe.pve?.natDiskIoLimits ?? null,
      dedicatedDiskIoLimits: safe.pve?.dedicatedDiskIoLimits ?? null,
      effectiveNatDiskIoLimits: deliveryDiskIoLimits(safe, null, 'nat'),
      effectiveDedicatedDiskIoLimits: deliveryDiskIoLimits(safe, null, 'dedicated'),
      vmPreferences: normalizeVmPreferences(safe.pve?.vmPreferences),
    },
    hasPveAuth: Boolean(pveAuthEnc),
    hasIkuaiAuth: Boolean(ikuaiAuthEnc),
    hasSshAuth: Boolean(sshAuthEnc),
    hasBackupAuth: Boolean(backupAuthEnc),
    savedCredentials,
  };
}

export function nodeSshCredentials(node, vault) {
  if (!node?.ssh?.enabled) throw new Error('节点 SSH 未启用');
  return { config: node.ssh, auth: node.sshAuthEnc ? decryptAuth(node.sshAuthEnc, vault) : {} };
}

export function nodeBackupCredentials(node, vault) {
  return {
    config: node?.backup || {},
    auth: node?.backupAuthEnc ? decryptAuth(node.backupAuthEnc, vault) : {},
  };
}

// A simulated node must preserve its state across separate API calls.
const mockNodes = new Map();

function nodeSshForward(node, vault, target) {
  return async (host, port, options) => {
    const { openNodeSshForward } = await import('./node-ssh.mjs');
    return openNodeSshForward(nodeSshCredentials(node, vault), host, port, { ...options, target });
  };
}

export function createNodeDriver(node, vault) {
  if (!node) throw new Error('节点不存在');
  if (node.driverType === 'mock') {
    const key = JSON.stringify([node.id, node.createdAt]);
    if (!mockNodes.has(key)) mockNodes.set(key, new MockDriver({ nodeId: node.id }));
    return mockNodes.get(key);
  }
  if (node.driverType !== 'pve') throw new Error('当前节点驱动暂不支持连接测试');
  const auth = decryptAuth(node.pveAuthEnc, vault);
  return new PveDriver({
    nodeId: node.id,
    nodeName: node.pve.nodeName,
    storage: node.pve.storage,
    defaultBridge: node.pve.bridge,
    endpoint: node.pve.endpoint,
    username: node.pve.username || process.env.PVE_USER || 'root@pam',
    password: auth.password,
    apiToken: auth.token,
    tlsVerify: node.pve.tlsVerify,
    openForward: node.pve.proxyViaSsh === true ? nodeSshForward(node, vault, 'pve') : undefined,
    timeoutMs: Number(node.pve.timeoutMs || process.env.PVE_TIMEOUT_MS || 30000),
    vmPreferences: normalizeVmPreferences(node.pve.vmPreferences),
  });
}

const mockRouters = new Map();
export function createIkuaiClient(node, vault) {
  if (!node || node.ikuai?.mode === 'mock') {
    const config = { mode: 'mock', baseUrl: '', interface: node?.ikuai?.wanInterface || 'wan1', srcAddr: node?.ikuai?.srcAddr || '', timeoutMs: 8000, tlsInsecure: true };
    if (!node?.id) return new IKuaiClient(config);
    const key = JSON.stringify([node.id, node.createdAt]);
    if (!mockRouters.has(key)) mockRouters.set(key, new IKuaiClient(config));
    return mockRouters.get(key);
  }
  const auth = decryptAuth(node.ikuaiAuthEnc, vault);
  const proxyViaSsh = node.ikuai.proxyViaSsh === true;
  return new IKuaiClient({
    mode: node.ikuai.mode,
    baseUrl: normalizeIkuaiEndpoint(node.ikuai.endpoint),
    apiToken: auth.token || '',
    username: auth.username || '',
    password: auth.password || '',
    interface: node.ikuai.wanInterface,
    srcAddr: node.ikuai.srcAddr,
    timeoutMs: 8000,
    tlsInsecure: node.ikuai.tlsInsecure === true,
    openForward: proxyViaSsh ? nodeSshForward(node, vault, 'ikuai') : undefined,
  });
}

