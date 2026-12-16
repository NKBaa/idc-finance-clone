import { createHash } from 'node:crypto';

export const TEMPLATE_REPO = 'NKBaa/pve-vm-templates';
export const WINDOWS_RELEASE_MIN_DISK_GIB = 32;
const RELEASE = 'windows-server-2022-templates-2026-12-16-rdp';
const RELEASE_PREFIX = 'https://github.com/' + TEMPLATE_REPO + '/releases/download/';
const sha = /^[a-f0-9]{64}$/;
const tagPattern = /^[\w.-]{1,80}$/;
const archivePattern = /^[\w.-]{1,175}\.vma\.(?:zst|gz|lzo)$/;

function multipartTemplate(id, alias, filename, sizeBytes, sha256, manifestSha256, tag = RELEASE) {
  const manifestUrl = RELEASE_PREFIX + tag + '/' + filename + '.parts.json';
  return Object.freeze({
    id, alias, name: alias, filename, source: 'release', format: 'vma.zst', kind: 'vzdump',
    archiveKind: 'multipart', osFamily: 'windows', ostype: 'win11',
    repo: TEMPLATE_REPO, tag, url: manifestUrl, manifestUrl, manifestSha256, sizeBytes, sha256,
  });
}

// Trust anchors for the current templates. A new version must be registered with
// the hash of its own manifest and the hash/size of its reconstructed archive.
export const WINDOWS_RELEASE_TEMPLATES = Object.freeze([
  multipartTemplate('windows-2022-core', 'Windows Server 2022 Standard Core',
    'vzdump-qemu-9307-windows-server-2022-standard-core-amd64.vma.zst', 3944648211,
    '3dd7dcda9ade4684261f900b32fb929bf4b2e91156a4ed3868ac512ecc714127',
    '1928db05a257182029c962b5d9124c11f7193c1fe20f0445878a848a1a1d7279'),
  multipartTemplate('windows-2022-desktop', 'Windows Server 2022 Standard Desktop Experience',
    'vzdump-qemu-9308-windows-server-2022-standard-desktop-amd64.vma.zst', 6244645578,
    '2c3a69a23a3af1d7d63742c72604f474491684d6940752d2e9714afb9e763800',
    '7392c4dd5f2bda3b718e38a85e27a81a2597017b728af170da9aadbeae9245c7'),
]);

const LEGACY_WINDOWS_RELEASE_TEMPLATES = Object.freeze([
  multipartTemplate('windows-2022-core', 'Windows Server 2022 Standard Core',
    'vzdump-qemu-9307-windows-server-2022-standard-core-amd64.vma.zst', 3963792012,
    '892de22f5240e56201a370b5c5ad93edf596ec46019442fe822750e4a0a28236',
    '3705e5810c1a7065985bf540ba3f3f9ef22d4ac7a7664bb226e43408f02c28a8',
    'windows-server-2022-templates-2026-12-08'),
  multipartTemplate('windows-2022-desktop', 'Windows Server 2022 Standard Desktop Experience',
    'vzdump-qemu-9308-windows-server-2022-standard-desktop-amd64.vma.zst', 6240378160,
    'f08344a2dc9cd12633b61e9d42fd8c7261a778dd03d9ac55de5aa218b33bf411',
    '7b6cfb5ce03558a90470946da4f71d8c9be64ccf3224cd0234c18ec7ba3a9540',
    'windows-server-2022-templates-2026-12-08'),
]);

const ALL_REGISTERED_WINDOWS_RELEASES = Object.freeze([
  ...WINDOWS_RELEASE_TEMPLATES,
  ...LEGACY_WINDOWS_RELEASE_TEMPLATES,
]);

export function normalizeMultipartAsset(item, repo = TEMPLATE_REPO) {
  if (item?.archiveKind !== 'multipart' || repo.toLowerCase() !== TEMPLATE_REPO.toLowerCase()
    || item.repo !== TEMPLATE_REPO || !tagPattern.test(item.tag || '') || ['.', '..'].includes(item.tag)
    || !archivePattern.test(item.filename || '') || !Number.isSafeInteger(item.sizeBytes) || item.sizeBytes <= 0
    || !sha.test(item.sha256 || '') || !sha.test(item.manifestSha256 || '')
    || item.osFamily !== 'windows' || item.ostype !== 'win11') return null;
  const manifestUrl = RELEASE_PREFIX + item.tag + '/' + item.filename + '.parts.json';
  if (item.manifestUrl !== manifestUrl || item.url !== manifestUrl) return null;
  const identity = [item.id, item.alias, item.repo, item.tag, item.filename, manifestUrl, item.manifestSha256,
    item.sizeBytes, item.sha256, item.osFamily, item.ostype];
  const key = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  return { id: item.id, alias: item.alias, url: manifestUrl, filename: item.filename, ostype: item.ostype,
    osFamily: item.osFamily, sizeBytes: item.sizeBytes, sha256: item.sha256, repo: item.repo, tag: item.tag,
    manifestUrl, manifestSha256: item.manifestSha256, archiveKind: 'multipart', key };
}

export function registeredMultipartAsset(id, url) {
  if (!id && !url) return null;
  const item = ALL_REGISTERED_WINDOWS_RELEASES.find(entry => (!id || id === entry.id) && (!url || url === entry.manifestUrl));
  return item ? normalizeMultipartAsset(item) : null;
}

function isWindowsOsType(ostype) {
  return /^(?:win(?:\d+|xp|vista)|w\d+k\d*)$/i.test(String(ostype || ''));
}

export function guestFamily(config, expectedOsType) {
  return isWindowsOsType(config?.ostype || expectedOsType) ? 'windows' : 'linux';
}

export const guestUsername = family => family === 'windows' ? 'Administrator' : 'root';

export function validWindowsPassword(password) {
  return !/administrator/i.test(password)
    && [/[A-Z]/, /[a-z]/, /[0-9]/, /[^a-z0-9\s]/i].filter(category => category.test(password)).length >= 3;
}

