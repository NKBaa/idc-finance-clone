// 操作系统镜像目录：家族识别、图标、选择控件与规格字段。
import { e, icon, select } from './ui.js';

export const resourceFields = [['cpu','CPU','核'],['memory','内存','GB'],['disk','系统盘','GB'],['bandwidth','带宽上限','Mbps'],['traffic','流量配额','GB']];
export const OS_FAMILIES = [
  { asset: 'Windows', label: 'Windows', pattern: /\b(?:windows(?:\s*server)?|win\s*(?:server|pe|xp|vista|\d+)|w(?:in)?2k\d*|wvista|wxp|wepe)(?=\b|\d)/ },
  { asset: 'TencentOS-Server', label: 'TencentOS Server', pattern: /\b(?:tencent\s*os(?:\s*server)?|tlinux)(?=\b|\d)/ },
  { asset: 'LinuxMint', label: 'Linux Mint', pattern: /\b(?:linux\s*mint|mint)(?=\b|\d)/ },
  { asset: 'AlmaLinux', label: 'AlmaLinux', pattern: /\b(?:alma\s*linux|alma)(?=\b|\d)/ },
  { asset: 'Rocky', label: 'Rocky Linux', pattern: /\brocky(?:\s*linux)?(?=\b|\d)/ },
  { asset: 'RedHat', label: 'Red Hat', pattern: /\b(?:red\s*hat|rhel)(?=\b|\d)/ },
  { asset: 'CentOS', label: 'CentOS', pattern: /\bcent\s*os(?:\s*stream)?(?=\b|\d)/ },
  { asset: 'Kali', label: 'Kali Linux', pattern: /\bkali(?:\s*linux)?(?=\b|\d)/ },
  { asset: 'Deepin', label: 'Deepin', pattern: /\bdeepin(?=\b|\d)|深度系统/ },
  { asset: 'Ubuntu', label: 'Ubuntu', pattern: /\bubuntu(?=\b|\d)|\b(?:jammy|noble|focal)\b/ },
  { asset: 'Debian', label: 'Debian', pattern: /\bdebian(?=\b|\d)|\b(?:bullseye|bookworm|trixie)\b/ },
  { asset: 'Fedora', label: 'Fedora', pattern: /\bfedora(?=\b|\d)/ },
  { asset: 'Alpine', label: 'Alpine', pattern: /\balpine(?=\b|\d)/ },
  { asset: 'openSUSE', label: 'openSUSE', pattern: /\b(?:open\s*suse|suse|sles)(?=\b|\d)/ },
  { asset: 'FreeBSD', label: 'FreeBSD', pattern: /\bfree\s*bsd(?=\b|\d)/ },
  { asset: 'Arch', label: 'Arch Linux', pattern: /\barch\s*linux(?=\b|\d)|(?<!\bmulti )\barch(?=\b|\d)/ },
];
export const osName = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]+/g, ' ').trim();
export const osFamily = normalized => OS_FAMILIES.find(entry => entry.pattern.test(normalized));
export const imageGroup = name => osFamily(osName(name))?.label || String(name ?? '').split(/[-_\s]+(?=\d)/, 1)[0];
export function matchOsIcon(...names) {
  const normalized = names.map(osName);
  const family = normalized.map(osFamily).find(Boolean);
  if (family) return family.asset;
  return normalized.some(name => /\blinux\b|^l2[46]$/.test(name)) ? 'Linux' : '';
}
export function templateMappingSuggestion(template) {
  const alias = template.aliases?.[0] || template.cachedAlias;
  if (alias) return alias;

  const name = String(template.name ?? '').trim();
  const normalized = osName(name);
  const family = osFamily(normalized);
  if (!family) return name;
  const match = family.pattern.exec(normalized);
  const suffix = normalized.slice(match.index + match[0].length).trim();

  if (family.asset === 'Ubuntu') {
    const release = /^(\d{2})\s?(0[1-9]|1[0-2])(?= |$)/.exec(suffix);
    const codename = /\b(noble|jammy|focal)\b/.exec(normalized)?.[1];
    const version = release ? `${release[1]}.${release[2]}` : { noble: '24.04', jammy: '22.04', focal: '20.04' }[codename];
    if (!version) return name;
    const lts = /\blts\b/.test(normalized) || /^(?:1[02468]|2[02468]|30)\.04$/.test(version);
    const variant = /\bdesktop\b/.test(normalized) ? ' Desktop' : '';
    return `Ubuntu ${version}${lts ? ' LTS' : ''}${variant}`;
  }
  if (family.asset === 'Windows') {
    const release = /\b(?:windows|win)\s*(?:(server)\s*)?(20\d{2}|11|10|8|7|xp|vista)(?= |$)/.exec(normalized);
    if (!release) return name;
    const [, server, version] = release;
    if (server && version === '2022' && /\bstandard\b/.test(suffix)) {
      if (/\bcore\b/.test(suffix)) return 'Windows Server 2022 Standard Core';
      if (/\bdesktop\b/.test(suffix)) return 'Windows Server 2022 Standard Desktop Experience';
    }
    const editions = { r2: 'R2', datacenter: 'Datacenter', standard: 'Standard', enterprise: 'Enterprise',
      evaluation: 'Evaluation', essentials: 'Essentials', core: 'Core', desktop: 'Desktop', home: 'Home',
      pro: 'Pro', ltsc: 'LTSC', education: 'Education', iot: 'IoT' };
    const qualifiers = normalized.slice(release.index + release[0].length).trim().split(' ')
      .filter(word => Object.hasOwn(editions, word)).map(word => editions[word]);
    const label = server || /^20\d{2}$/.test(version) ? 'Windows Server' : 'Windows';
    return [label, { xp: 'XP', vista: 'Vista' }[version] || version, ...qualifiers].join(' ');
  }
  if (family.asset === 'Debian') {
    const codename = /\b(trixie|bookworm|bullseye)\b/.exec(normalized)?.[1];
    const version = /^([1-9]\d?)(?= |$)/.exec(suffix)?.[1] || { trixie: '13', bookworm: '12', bullseye: '11' }[codename];
    return version ? `Debian ${version}` : name;
  }
  // Preserve explicit dotted versions without treating trailing VMIDs as version components.
  const releaseSuffix = name.normalize('NFKC').toLowerCase().replace(/[^a-z0-9.\u3400-\u9fff]+/g, ' ')
    .split(family.pattern, 2)[1]?.trim();
  const version = /^v?([1-9]\d?(?:\.\d{1,2}){0,2})(?= |$)/.exec(releaseSuffix || '')?.[1];
  if (!version) return name;
  const label = family.asset === 'CentOS' && /\bstream\b/.test(match[0]) ? 'CentOS Stream' : family.label;
  return `${label} ${version}`;
}
export const osIconImage = (asset, size, className = '') => `<img src="/cvm-os/${asset}.png"${className ? ' class="' + className + '"' : ''} alt="" width="${size}" height="${size}" decoding="async">`;
export function osLogoHtml(imageName, { aliases = [], decorative = false } = {}) {
  const raw = String(imageName ?? '').trim();
  if (!raw || raw === '—') return '<span class="muted">—</span>';
  const matched = matchOsIcon(...aliases, raw);
  const attributes = decorative ? 'aria-hidden="true"' : `role="img" aria-label="${e(raw)}" title="${e(raw)}"`;
  return `<span class="list-os-badge${matched ? '' : ' list-os-fallback'}" ${attributes}>${matched ? osIconImage(matched, 26) : icon('server')}</span>`;
}
export const templateOsLabel = (name, aliases) => `<span class="os-title">${osLogoHtml(name, { aliases, decorative: true })}<strong>${e(name)}</strong></span>`;
export function osSelectHtml(name, values, current) {
  const opts = values.map(v => {
    const matched = matchOsIcon(v);
    const graphic = matched
      ? osIconImage(matched, 20, 'os-opt-img')
      : `<span class="os-opt-fallback" aria-hidden="true">${icon('server')}</span>`;
    return `<option value="${e(v)}" ${String(v) === String(current) ? 'selected' : ''}>${graphic}<span>${e(v)}</span></option>`;
  }).join('');
  return `<select name="${e(name)}" class="os-select" aria-label="${e(name)}"><button type="button"><selectedcontent></selectedcontent></button>${opts}</select>`;
}
