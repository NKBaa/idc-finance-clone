import crypto from 'node:crypto';
import { isIP } from 'node:net';
import { now } from './store.mjs';
import { queueWebsites } from './jobs.mjs';

const validIp4 = (value) => isIP(String(value || '')) === 4;
export function isPublicIpv4(ip) {
  if (!validIp4(ip)) return false;
  const [first, second] = ip.split('.').map(Number);
  return first > 0 && first < 224 && first !== 10 && first !== 127
    && !(first === 100 && second >= 64 && second <= 127)
    && !(first === 169 && second === 254) && !(first === 172 && second >= 16 && second <= 31)
    && !(first === 192 && second === 168) && !(first === 198 && [18, 19].includes(second));
}
const validIp6 = (value) => isIP(String(value || '')) === 6;
const validAnyIp = (value) => isIP(String(value || '')) > 0;

export function canonicalIpAddress(ip) {
  if (isIP(ip) !== 6) return ip;
  const [address, scope] = ip.split('%');
  return new URL(`http://[${address}]`).hostname + (scope ? `%${scope}` : '');
}
const toInt = (ip) => ip.split('.').reduce((acc, part) => acc * 256 + Number(part), 0);
const toIp = (value) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join('.');
const text = (value, fallback = '') => value === undefined || value === null ? fallback : String(value).trim();

function expandIpv6ToBigInt(ip) {
  const clean = ip.toLowerCase().split('%')[0];
  const halves = clean.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (fill < 0) return null;
  const groups = [...left, ...Array(fill).fill('0'), ...right];
  if (groups.length !== 8) return null;
  let val = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    val = (val << 16n) + BigInt(parseInt(g, 16));
  }
  return val;
}

function bigIntToIpv6(val) {
  const parts = [];
  for (let i = 7; i >= 0; i -= 1) {
    parts.push(((val >> BigInt(i * 16)) & 0xffffn).toString(16));
  }
  // Compress longest run of zeros
  let bestStart = -1, bestLen = 0, curStart = -1, curLen = 0;
  for (let i = 0; i < 8; i += 1) {
    if (parts[i] === '0') {
      if (curStart === -1) { curStart = i; curLen = 1; }
      else curLen += 1;
      if (curLen > bestLen) { bestStart = curStart; bestLen = curLen; }
    } else {
      curStart = -1; curLen = 0;
    }
  }
  if (bestLen <= 1) return parts.join(':');
  const before = parts.slice(0, bestStart).join(':');
  const after = parts.slice(bestStart + bestLen).join(':');
  return `${before}::${after}`;
}

export function parseIpRanges(input) {
  const result = [];
  for (const item of String(input || '').split(/[\s,，;；]+/).filter(Boolean)) {
    const slash = item.indexOf('/');
    if (slash > 0 && !item.includes('-')) {
      const baseIp = item.slice(0, slash);
      const prefixLen = Number(item.slice(slash + 1));
      if (validIp4(baseIp) && Number.isInteger(prefixLen) && prefixLen >= 20 && prefixLen <= 32) {
        const hostBits = 32 - prefixLen;
        const count = 2 ** hostBits;
        if (count > 4096) throw new Error(`单次最多导入 4096 个地址：${item}`);
        const mask = prefixLen === 0 ? 0 : (~0 << hostBits) >>> 0;
        const net = (toInt(baseIp) & mask) >>> 0;
        const startOffset = prefixLen <= 30 ? 1 : 0;
        const endOffset = prefixLen <= 30 ? count - 2 : count - 1;
        for (let off = startOffset; off <= endOffset; off += 1) result.push(toIp((net + off) >>> 0));
        continue;
      }
      if (validIp6(baseIp) && Number.isInteger(prefixLen) && prefixLen >= 116 && prefixLen <= 128) {
        const hostBits = 128 - prefixLen;
        const count = 1n << BigInt(hostBits);
        if (count > 4096n) throw new Error(`单次最多导入 4096 个地址：${item}`);
        const baseVal = expandIpv6ToBigInt(baseIp);
        if (baseVal === null) throw new Error(`IPv6 地址格式不正确：${item}`);
        const mask = ((1n << 128n) - 1n) ^ ((1n << BigInt(hostBits)) - 1n);
        const net = baseVal & mask;
        for (let off = (prefixLen <= 126 ? 1n : 0n); off < count; off += 1n) result.push(bigIntToIpv6(net + off));
        continue;
      }
      throw new Error(`CIDR 前缀暂仅支持 IPv4 /20-/32 或 IPv6 /116-/128（单次≤4096）：${item}`);
    }
    const dash = item.indexOf('-');
    const start = dash >= 0 ? item.slice(0, dash) : item;
    const end = dash >= 0 ? item.slice(dash + 1) : '';
    if (validIp4(start) && (!end || validIp4(end))) {
      const from = toInt(start);
      const to = end ? toInt(end) : from;
      if (from > to) throw new Error(`IP 范围起始地址不能大于结束地址：${item}`);
      if (to - from > 4096) throw new Error(`单次最多导入 4096 个地址：${item}`);
      for (let value = from; value <= to; value += 1) result.push(toIp(value));
      continue;
    }
    if (validIp6(start) && (!end || validIp6(end))) {
      const from = expandIpv6ToBigInt(start);
      const to = end ? expandIpv6ToBigInt(end) : from;
      if (from === null || to === null) throw new Error(`IPv6 地址格式不正确：${item}`);
      if (from > to) throw new Error(`IPv6 范围起始地址不能大于结束地址：${item}`);
      if (to - from > 4096n) throw new Error(`单次最多导入 4096 个地址：${item}`);
      for (let v = from; v <= to; v += 1n) result.push(bigIntToIpv6(v));
      continue;
    }
    throw new Error(`IP 地址格式不正确：${item}`);
  }
  return [...new Set(result)];
}

export function normalizeIpEntry(input = {}, existing = null) {
  const nodeId = text(input.nodeId ?? existing?.nodeId);
  if (!nodeId) throw new Error('IP 地址必须绑定节点');
  const poolType = text(input.poolType ?? existing?.poolType, 'nat');
  if (!['public', 'nat', 'ipv6'].includes(poolType)) throw new Error('地址池类型无效');
  const ip = text(input.ip ?? existing?.ip);
  if (poolType === 'ipv6') {
    if (!validIp6(ip)) throw new Error('IPv6 地址池必须填写合法的 IPv6 地址');
  } else {
    if (!validIp4(ip)) throw new Error('IP 地址格式不正确');
  }
  const gateway = text(input.gateway ?? existing?.gateway);
  if (gateway && (poolType === 'ipv6' ? !validIp6(gateway) : !validAnyIp(gateway))) {
    throw new Error(poolType === 'ipv6' ? 'IPv6 网关格式不正确' : '网关格式不正确');
  }
  const defaultPrefix = poolType === 'ipv6' ? 64 : 24;
  const maxPrefix = poolType === 'ipv6' ? 128 : 32;
  const prefix = Number(input.prefix ?? existing?.prefix ?? defaultPrefix);
  if (!Number.isInteger(prefix) || prefix < 1 || prefix > maxPrefix) {
    throw new Error(`子网前缀需为 1-${maxPrefix}`);
  }
  const status = text(input.status ?? existing?.status, 'available');
  return {
    id: existing?.id || crypto.randomUUID(),
    nodeId, poolType, ip,
    gateway,
    prefix,
    bridgeOverride: text(input.bridgeOverride ?? existing?.bridgeOverride),
    status: ['available', 'reserved', 'allocated', 'cooldown', 'disabled'].includes(status) ? status : 'available',
    instanceId: input.instanceId ?? existing?.instanceId ?? null,
    orderId: input.orderId ?? existing?.orderId ?? null,
    cooldownUntil: input.cooldownUntil ?? existing?.cooldownUntil ?? '',
    ikuaiOccupied: input.ikuaiOccupied ?? existing?.ikuaiOccupied ?? false,
    createdAt: existing?.createdAt || now(),
    updatedAt: now(),
  };
}

export function isAddressAvailable(entry, time = Date.now()) {
  return !entry.gatewayReservation && !entry.websiteGatewayId && !entry.ikuaiOccupied && (entry.status === 'available' || entry.status === 'cooldown')
    && (!entry.cooldownUntil || Date.parse(entry.cooldownUntil) <= time);
}

export function allocateAddress(state, { nodeId, poolType = 'nat' }) {
  const time = Date.now();
  const entry = (state.ipAddresses || []).find(row => row.nodeId === nodeId && row.poolType === poolType && isAddressAvailable(row, time));
  if (!entry) return null;
  entry.status = 'reserved';
  entry.cooldownUntil = '';
  entry.updatedAt = now();
  return entry;
}

export function releaseAddress(state, entry) {
  if (entry.gatewayReservation) return;
  if (entry.websiteGatewayId) queueWebsites(state, entry.websiteGatewayId);
  const node = (state.computeNodes || []).find((row) => row.id === entry.nodeId);
  const raw = node?.ipCooldownMinutes ?? process.env.IP_COOLDOWN_MINUTES;
  const value = raw == null || String(raw).trim() === '' ? NaN : Number(raw);
  const minutes = Number.isSafeInteger(value) && value >= 0 && value <= 525600 ? value : 60;
  Object.assign(entry, {
    status: minutes === 0 ? 'available' : 'cooldown',
    cooldownUntil: minutes === 0 ? '' : new Date(Date.now() + minutes * 60000).toISOString(),
    instanceId: null, orderId: null, updatedAt: now(),
  });
}

export function releaseAddressesForInstance(state, instanceId) {
  let released = 0;
  for (const entry of state.ipAddresses || []) {
    if (entry.instanceId === instanceId && ['reserved', 'allocated'].includes(entry.status)) {
      releaseAddress(state, entry);
      released += 1;
    }
  }
  return released;
}

export function normalizeDnatProtocol(value) {
  if (typeof value !== 'string') return '';
  const protocol = value.toLowerCase().replace(/\s+/g, '');
  if (protocol === 'tcp' || protocol === 'udp') return protocol;
  if (/^(tcp[+/,]udp|udp[+/,]tcp)$/.test(protocol)) return 'tcp+udp';
  return '';
}

export function normalizeNatRule(input = {}, existing = null) {
  const nodeId = text(input.nodeId ?? existing?.nodeId);
  const publicPort = Number(input.publicPort ?? existing?.publicPort);
  const privatePort = Number(input.privatePort ?? existing?.privatePort);
  const protocol = normalizeDnatProtocol(input.protocol ?? existing?.protocol ?? 'tcp');
  if (!nodeId) throw new Error('NAT 规则必须绑定节点');
  if (!validIp4(text(input.publicIp ?? existing?.publicIp))) throw new Error('公网 IP 格式不正确');
  if (!validIp4(text(input.privateIp ?? existing?.privateIp))) throw new Error('私网 IP 格式不正确');
  if (!Number.isInteger(publicPort) || publicPort < 1 || publicPort > 65535) throw new Error('公网端口无效');
  if (!Number.isInteger(privatePort) || privatePort < 1 || privatePort > 65535) throw new Error('私网端口无效');
  if (!protocol) throw new Error('协议无效');
  return {
    id: existing?.id || crypto.randomUUID(),
    nodeId,
    instanceId: input.instanceId ?? existing?.instanceId ?? null,
    userId: input.userId ?? existing?.userId ?? null,
    wanInterface: text(input.wanInterface ?? existing?.wanInterface, 'wan1'),
    publicIp: text(input.publicIp ?? existing?.publicIp),
    publicPort, privateIp: text(input.privateIp ?? existing?.privateIp), privatePort, protocol,
    ikuaiRuleId: input.ikuaiRuleId ?? existing?.ikuaiRuleId ?? null,
    automaticSsh: input.automaticSsh ?? existing?.automaticSsh ?? false,
    status: text(input.status ?? existing?.status, 'pending'),
    createdAt: existing?.createdAt || now(),
    updatedAt: now(),
  };
}

export function allocateAddresses(state, { nodeId, poolType = 'nat', count = 1 } = {}) {
  const picked = [];
  for (let i = 0; i < count; i += 1) {
    const entry = allocateAddress(state, { nodeId, poolType });
    if (!entry) break;
    picked.push(entry);
  }
  if (picked.length < count) {
    for (const entry of picked) {
      entry.status = 'available';
      entry.updatedAt = now();
    }
    return null;
  }
  return picked;
}
