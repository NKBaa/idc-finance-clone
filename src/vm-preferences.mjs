const booleanValue = (value, fallback) => value === undefined || value === null || value === '' ? fallback : value === true || value === 'true' || value === 'on' || value === 1 || value === '1';

export const DEFAULT_VM_PREFERENCES = Object.freeze({
  onboot: false, machine: 'inherit', bios: 'inherit', cpuType: 'inherit',
  scsihw: 'inherit', vga: 'inherit', osType: 'inherit', netModel: 'virtio',
  balloon: true, numa: false, kvm: true, tablet: true, tpm: false,
  secureBoot: false, ssd: true, discard: true, iothread: true,
  cache: 'none', backupOnCreate: true,
  cpuUnits: null, balloonMinMB: null, acpi: 'inherit', rtc: 'inherit', hotplug: 'inherit',
  startupOrder: null, startupUpDelay: null, startupDownDelay: null, diskAio: 'inherit', netQueues: null,
});

export const MODERN_VM_PREFERENCES = Object.freeze({
  ...DEFAULT_VM_PREFERENCES,
  machine: 'auto', bios: 'auto', scsihw: 'auto', vga: 'auto', cpuType: 'x86-64-v2-AES',
  cpuUnits: 100, acpi: 'on', hotplug: 'network,disk,usb', diskAio: 'auto', netQueues: 0,
});

const HOTPLUG_DEVICES = ['network', 'disk', 'usb'];
const TEMPLATE_MANAGED_HOTPLUG_DEVICES = ['cpu', 'memory'];
const OS_TYPE_ALIASES = new Map([['w2k19', 'win10'], ['w2k22', 'win11']]);

export function normalizeVmPreferences(raw = {}, fallback = DEFAULT_VM_PREFERENCES, { partial = false } = {}) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = fallback && typeof fallback === 'object' ? { ...DEFAULT_VM_PREFERENCES, ...fallback } : { ...DEFAULT_VM_PREFERENCES };
  const pickEnum = (key, allowed, aliases) => {
    const value = source[key] == null || source[key] === '' ? base[key] : String(source[key]).trim();
    const canonical = aliases?.get(value) || value;
    return allowed.includes(canonical) ? canonical : DEFAULT_VM_PREFERENCES[key];
  };
  const pickBool = (key, defaultValue) => booleanValue(source[key], booleanValue(base[key], defaultValue));
  const pickInt = (key, min, max) => {
    const rawValue = Object.hasOwn(source, key) ? source[key] : base[key];
    if (typeof rawValue !== 'number' && (typeof rawValue !== 'string' || !/^\d+$/.test(rawValue.trim()))) return null;
    const value = Number(rawValue);
    return Number.isInteger(value) && value >= min && value <= max ? value : null;
  };
  const hotplugValue = source.hotplug ?? base.hotplug;
  const requestedDevices = String(hotplugValue).split(',').map(device => device.trim());
  const knownHotplugDevices = [...HOTPLUG_DEVICES, ...TEMPLATE_MANAGED_HOTPLUG_DEVICES];
  const hotplug = hotplugValue === '0' || hotplugValue === 0 ? '0'
    : requestedDevices.every(device => knownHotplugDevices.includes(device))
      ? HOTPLUG_DEVICES.filter(device => requestedDevices.includes(device)).join(',') || '0'
      : 'inherit';
  const normalized = {
    onboot: pickBool('onboot', false),
    machine: pickEnum('machine', ['inherit', 'auto', 'pc', 'q35']),
    bios: pickEnum('bios', ['inherit', 'auto', 'seabios', 'ovmf']),
    cpuType: pickEnum('cpuType', ['inherit', 'x86-64-v2', 'x86-64-v2-AES', 'x86-64-v3', 'x86-64-v4', 'host', 'kvm64', 'qemu64']),
    scsihw: pickEnum('scsihw', ['inherit', 'auto', 'virtio-scsi-single', 'virtio-scsi-pci', 'lsi', 'lsi53c810', 'megasas', 'pvscsi']),
    vga: pickEnum('vga', ['inherit', 'auto', 'std', 'virtio', 'qxl', 'serial0', 'vmware', 'none']),
    osType: pickEnum('osType', ['inherit', 'l26', 'l24', 'win11', 'win10', 'win8', 'win7', 'w2k8', 'wvista', 'w2k3', 'w2k', 'wxp', 'solaris', 'other'], OS_TYPE_ALIASES),
    netModel: pickEnum('netModel', ['virtio', 'e1000', 'e1000e', 'vmxnet3', 'rtl8139']),
    balloon: pickBool('balloon', true),
    numa: pickBool('numa', false),
    kvm: pickBool('kvm', true),
    tablet: pickBool('tablet', true),
    tpm: pickBool('tpm', false),
    secureBoot: pickBool('secureBoot', false),
    ssd: pickBool('ssd', true),
    discard: pickBool('discard', true),
    iothread: pickBool('iothread', true),
    cache: pickEnum('cache', ['none', 'writeback', 'writethrough', 'directsync', 'unsafe']),
    backupOnCreate: pickBool('backupOnCreate', true),
    cpuUnits: pickInt('cpuUnits', 1, 10000),
    balloonMinMB: pickInt('balloonMinMB', 16, 1048576),
    acpi: pickEnum('acpi', ['inherit', 'on', 'off']),
    rtc: pickEnum('rtc', ['inherit', 'utc', 'local']),
    hotplug,
    startupOrder: pickInt('startupOrder', 0, 999999),
    startupUpDelay: pickInt('startupUpDelay', 0, 86400),
    startupDownDelay: pickInt('startupDownDelay', 0, 86400),
    diskAio: pickEnum('diskAio', ['inherit', 'auto', 'io_uring', 'native', 'threads']),
    netQueues: pickInt('netQueues', 0, 64),
  };
  return compatibleVmPreferences(partial ? Object.fromEntries(Object.entries(normalized).filter(([key]) => Object.hasOwn(source, key))) : normalized);
}

function compatibleVmPreferences(preferences) {
  if (preferences.secureBoot && preferences.bios !== 'ovmf') preferences.secureBoot = false;
  if (['serial0', 'none'].includes(preferences.vga)) preferences.tablet = false;
  if (preferences.kvm === false && preferences.cpuType === 'host') preferences.cpuType = 'qemu64';
  if (preferences.scsihw && !['inherit', 'auto', 'virtio-scsi-single'].includes(preferences.scsihw)) preferences.iothread = false;
  if (preferences.netModel && preferences.netModel !== 'virtio') preferences.netQueues = null;
  if (preferences.balloon === false) preferences.balloonMinMB = null;
  if (preferences.diskAio === 'native' && preferences.cache && !['none', 'directsync'].includes(preferences.cache)) preferences.diskAio = 'auto';
  return preferences;
}
