const DISK_IO_FIELDS = Object.freeze({ readMiB: 100000, writeMiB: 100000, readIops: 1000000, writeIops: 1000000 });
export const DEFAULT_NAT_DISK_IO = Object.freeze({ readMiB: 100, writeMiB: 50, readIops: 3000, writeIops: 1500 });
export const DEFAULT_DEDICATED_DISK_IO = DEFAULT_NAT_DISK_IO;
export const UNLIMITED_DISK_IO = Object.freeze({ readMiB: 0, writeMiB: 0, readIops: 0, writeIops: 0 });
const PVE_KEYS = { readMiB: 'mbps_rd', writeMiB: 'mbps_wr', readIops: 'iops_rd', writeIops: 'iops_wr' };
const THROTTLE = /^(?:mbps|bps|iops)(?:_(?:rd|wr))?(?:_max(?:_length)?|_length)?$/;
const isThrottle = part => THROTTLE.test(part.split('=', 1)[0]);

// null inherits; an explicit policy may use zero to remove a single limit.
export function normalizeDiskIoLimits(value) {
  if (value === null || value === undefined) return null;
  const invalid = key => Object.assign(new Error('磁盘 I/O 限制无效' + (key ? '：' + key : '')), { status: 400, code: 'INVALID_DISK_IO_LIMITS' });
  if (typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length
      || Object.keys(value).some(key => !Object.hasOwn(DISK_IO_FIELDS, key))) throw invalid();
  return Object.fromEntries(Object.entries(DISK_IO_FIELDS).map(([key, max]) => {
    const n = Object.hasOwn(value, key) ? value[key] : 0;
    if (!Number.isSafeInteger(n) || n < 0 || n > max) throw invalid(key);
    return [key, n];
  }));
}

// 按实际网卡均分套餐带宽，向下保留三位小数。仍适用的自定义分配优先。
export function nicBandwidthLimits(totalMbps, slots, allocation) {
  if (!Array.isArray(slots) || !slots.length) return {};
  const total = Math.max(0, Math.floor(Number(totalMbps) || 0));
  const validAllocation = allocation !== null && typeof allocation === 'object' && !Array.isArray(allocation)
    && Object.keys(allocation).length === slots.length && slots.every(slot => Object.hasOwn(allocation, slot));
  const values = validAllocation ? slots.map(slot => allocation[slot]) : [];
  const usable = validAllocation
    && values.every(value => Number.isFinite(value) && value > 0 && Number(value.toFixed(3)) === value)
    && values.reduce((sum, value) => sum + Math.round(value * 1000), 0) <= total * 1000;
  if (usable) return Object.fromEntries(slots.map((slot, index) => [slot, values[index]]));
  const share = Math.floor(total * 1000 / slots.length) / 1000;
  return Object.fromEntries(slots.map(slot => [slot, share]));
}

export const pveNicSlots = config => Object.keys(config || {}).filter(key => /^net\d+$/.test(key) && config[key]).sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));

export function readPveNicBandwidth(config) {
  const rate = String(config).match(/(?:^|,)rate=(\d+(?:\.\d+)?)(?=,|$)/);
  return rate ? Number((Number(rate[1]) * 8).toFixed(3)) : 0;
}

export function pveNicBandwidth(config, mbps) {
  const parts = String(config).split(',').filter(part => part && !part.startsWith('rate='));
  const rateMBs = Number(mbps) / 8;
  if (rateMBs > 0) parts.push(`rate=${rateMBs.toFixed(6).replace(/\.?0+$/, '')}`);
  return parts.join(',');
}

export function deliveryDiskIoLimits(node, product, mode = product?.networkMode) {
  if (product?.providerId) return null;
  const override = normalizeDiskIoLimits(product?.diskIoLimits);
  if (override) return override;
  if (mode === 'dedicated') return normalizeDiskIoLimits(node?.pve?.dedicatedDiskIoLimits) ?? DEFAULT_DEDICATED_DISK_IO;
  return normalizeDiskIoLimits(node?.pve?.natDiskIoLimits) ?? DEFAULT_NAT_DISK_IO;
}

export const instanceDiskIoLimits = instance => normalizeDiskIoLimits(instance?.diskIoPolicy);

export function instanceDiskIoDefault(node, instance, product = instance.product) {
  // Use the original service profile even if the customer switches IP modes.
  return deliveryDiskIoLimits(node, product, instance.product?.networkMode || instance.networkMode);
}

export function pveDiskParts(value) {
  const parts = String(value || '').split(',').filter(Boolean);
  const volume = parts.find(part => part.startsWith('file='))?.slice(5)
    || parts.find(part => part.startsWith('volume='))?.slice(7) || (parts[0]?.includes('=') ? '' : parts[0]);
  return { parts, volume };
}

export function pveDataDisks(config) {
  return Object.entries(config || {}).filter(([slot, value]) => {
    if (!/^(?:scsi|virtio|sata|ide)\d+$/.test(slot)) return false;
    const { parts, volume } = pveDiskParts(value);
    return volume && !['none', 'cdrom'].includes(volume) && !parts.includes('media=cdrom')
      && !/(?:^|[:/])(?:cloudinit|[^/]*-cloudinit)(?:\.qcow2|\.raw)?$/i.test(volume)
      && !/:iso\//i.test(volume);
  });
}

export function pveDiskIoOptions(limits) {
  return limits ? Object.entries(PVE_KEYS).filter(([key]) => limits[key] > 0).map(([key, attr]) => `${attr}=${limits[key]}`) : [];
}

export function replacePveDiskIo(value, limits) {
  if (!limits) return value;
  return [...pveDiskParts(value).parts.filter(part => !isThrottle(part)), ...pveDiskIoOptions(limits)].join(',');
}

export function matchesPveDiskIo(value, limits) {
  const actual = pveDiskParts(value).parts.filter(isThrottle);
  const expected = new Map(pveDiskIoOptions(limits).map(part => part.split('=')));
  return actual.every(part => {
    const [key, value] = part.split('=');
    if (expected.has(key)) {
      if (Number(expected.get(key)) !== Number(value)) return false;
      expected.delete(key);
    } else if (Number(value) !== 0) return false;
    return true;
  }) && expected.size === 0;
}

export function diskIoConfigMatches(config, limits) {
  const disks = pveDataDisks(config);
  return disks.length > 0 && disks.every(([, value]) => matchesPveDiskIo(value, limits));
}

export async function ensureManagedDiskIo(driver, instance, { requireApplied = false } = {}) {
  const limits = instanceDiskIoLimits(instance);
  if (!limits) return;
  const result = await driver.setDiskIoLimits?.(instance.pve.vmid, limits, { vmIdentity: instance.pve.identity });
  if (!['applied', 'pending'].includes(result?.status)) {
    throw Object.assign(new Error('无法确认磁盘 I/O 限制已写入节点，请核对后重试'), { status: 409, code: 'DISK_IO_UNCONFIRMED' });
  }
  if (requireApplied && result.status !== 'applied') {
    throw Object.assign(new Error('磁盘 I/O 限制仍待生效；请完整关机后再开机，然后重新核对'), { status: 409, code: 'DISK_IO_RESTART_REQUIRED' });
  }
  return result;
}
