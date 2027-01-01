import { isIP } from 'node:net';
import { isPublicIpv4 } from '../ipam.mjs';
import { PveClient, PveError } from './pve-client.mjs';
import { pveNodeNetwork } from './pve-network.mjs';
import { guestFamily, guestUsername, validWindowsPassword } from '../windows-release-templates.mjs';
import { matchesVmIdentity, vmIdentityDescription } from '../instance-guard.mjs';
import { normalizeVmPreferences } from '../vm-preferences.mjs';
import { diskIoConfigMatches, isPveCloudInitVolume, matchesPveDiskIo, nicBandwidthLimits, pveDataDisks, pveDiskIoOptions, pveDiskParts, pveNicBandwidth, pveNicSlots, readPveNicBandwidth, replacePveDiskIo } from '../disk-io.mjs';

const supportsIoThread = (diskKey, scsihw) => /^virtio\d+$/.test(diskKey) || (/^scsi\d+$/.test(diskKey) && scsihw === 'virtio-scsi-single');
const supportsSsdEmulation = diskKey => /^(scsi|sata|ide)\d+$/.test(diskKey);
const deviceType = (value, key) => {
  const [first, ...rest] = String(value || '').split(',');
  if (first && !first.includes('=')) return first;
  return [first, ...rest].find(item => item.startsWith(key + '='))?.slice(key.length + 1) || '';
};
const isSerialDisplay = value => /^serial[0-3]$/.test(deviceType(value, 'type'));
export function hasPveSerialConsole(config) {
  if (!config) return false;
  // termproxy uses the serial display when configured, otherwise qm selects the first socket.
  if (isSerialDisplay(config.vga)) return config[deviceType(config.vga, 'type')] === 'socket';
  return ['serial0', 'serial1', 'serial2', 'serial3'].some(port => config[port] === 'socket');
}
const hasGraphicalDisplay = value => !isSerialDisplay(value) && deviceType(value, 'type') !== 'none';
const hardwareOverride = value => ['auto', 'inherit', undefined, null, ''].includes(value) ? undefined : value;
const diskTopology = row => JSON.stringify(pveDataDisks(row).map(([slot, value]) => [slot, pveDiskParts(value).volume]).sort());
function diskIoState(desired, active, limits) {
  const disks = pveDataDisks(desired).map(([slot]) => slot);
  const status = !limits ? 'unmanaged' : !diskIoConfigMatches(desired, limits) || !active ? 'unconfirmed'
    : diskTopology(desired) === diskTopology(active) && diskIoConfigMatches(active, limits) ? 'applied' : 'pending';
  return { status, disks };
}

function startupOverride(prefs, existing) {
  const overrides = { order: prefs.startupOrder, up: prefs.startupUpDelay, down: prefs.startupDownDelay };
  if (Object.values(overrides).every(value => value == null)) return undefined;
  const inherited = {};
  for (const option of String(existing || '').split(',')) {
    const match = /^(?:(order|up|down)=)?(\d+)$/.exec(option.trim());
    if (match) inherited[match[1] || 'order'] = match[2];
  }
  return Object.entries(overrides).map(([key, value]) => [key, value ?? inherited[key]])
    .filter(([, value]) => value != null).map(([key, value]) => `${key}=${value}`).join(',');
}

function asInt(value, fallback, min, max) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number) || number < min || number > max) return fallback;
  return number;
}

function nodeMetricNumber(value) {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function hasCapacityUsage(value) {
  return nodeMetricNumber(value?.total) > 0 && nodeMetricNumber(value?.used) != null;
}

export function hasNodeMetrics(status) {
  if (!status || typeof status !== 'object' || Array.isArray(status)) return false;
  return nodeMetricNumber(status.cpu) != null || nodeMetricNumber(status.uptime) != null
    || hasCapacityUsage(status.memory) || hasCapacityUsage(status.rootfs)
    || (Array.isArray(status.loadavg) && status.loadavg.slice(0, 3).some(value => nodeMetricNumber(value) != null));
}

function encodeSshKeys(value) {
  if (!value) return '';
  const text = Array.isArray(value) ? value.join('\n') : String(value);
  return encodeURIComponent(text).replace(/%0A/g, '%0A');
}

function nicConfig({ bridge, vlanTag, model = 'virtio', mac, queues, firewall = true }) {
  const parts = [model];
  if (mac) parts.push(`macaddr=${mac}`);
  if (bridge) parts.push(`bridge=${bridge}`);
  if (vlanTag) parts.push(`tag=${Number(vlanTag)}`);
  if (firewall) parts.push('firewall=1');
  if (queues > 1 && model === 'virtio') parts.push(`queues=${queues}`);
  return parts.join(',');
}

const pveProperties = value => Object.fromEntries(String(value || '').split(',')
  .map(part => part.split('=')).filter(parts => parts.length === 2));

function adminVmNetworkConfig(network, config = {}, model = 'virtio') {
  const body = {};
  const stale = new Set(Object.keys(config).filter(key => /^(?:net|ipconfig)\d+$/.test(key)));
  for (const [index, nic] of network.nics.entries()) {
    const slot = `net${index}`;
    const ipconfig = `ipconfig${index}`;
    const [device, ...settings] = String(config[slot] || model + ',firewall=1').split(',');
    const options = settings.filter(setting => !/^(?:bridge|tag|trunks|link_down|rate)=/.test(setting));
    const nicConfig = [device, ...options, `bridge=${nic.bridge}`, ...(nic.vlanTag ? [`tag=${nic.vlanTag}`] : [])].join(',');
    body[slot] = nicConfig;
    body[ipconfig] = nic.ipconfig;
    stale.delete(slot);
    stale.delete(ipconfig);
  }
  if (network.nameserver) body.nameserver = network.nameserver;
  Object.assign(body, pvePlanBandwidthPatch(body, network.bandwidthMbps));
  const snippets = String(config.cicustom || '').split(',').filter(Boolean);
  if (snippets.some(item => item.startsWith('network='))) {
    const remaining = snippets.filter(item => !item.startsWith('network='));
    if (remaining.length) body.cicustom = remaining.join(',');
    else stale.add('cicustom');
  }
  if (stale.size) body.delete = [...stale].join(',');
  return body;
}

function pveInterfaceAddresses(value) {
  const values = pveProperties(value);
  const [ip, prefix] = (values.ip || '').split('/');
  const [ipv6, ipv6Prefix] = (values.ip6 || '').split('/');
  return {
    ip: isIP(ip) === 4 ? ip : '', prefix: prefix === undefined ? null : Number(prefix),
    gateway: isIP(values.gw) === 4 ? values.gw : '',
    ipv6: isIP(ipv6) === 6 ? ipv6 : '', ipv6Prefix: ipv6Prefix === undefined ? null : Number(ipv6Prefix),
    ipv6Gateway: isIP(values.gw6) === 6 ? values.gw6 : '',
    ipv6Auto: ['auto', 'dhcp'].includes(ipv6), ipv4Auto: ip === 'dhcp',
    dns: values.nameserver || values.dns || '',
  };
}

function primaryDisk(config = {}) {
  const order = String(config.boot || '').match(/(?:^|,)order=([^,]+)/)?.[1].split(';') || [];
  const disks = new Map(pveDataDisks(config));
  const candidates = [...order, config.bootdisk, 'scsi0', 'virtio0', 'sata0', 'ide0', ...disks.keys()];
  const key = candidates.find(slot => disks.has(slot));
  return key ? { key, value: disks.get(key) } : { key: 'scsi0', value: '' };
}

function pveDiskSizeGB(value) {
  const match = String(value).match(/(?:^|,)size=(\d+(?:\.\d+)?)([KMGT]?)(?:,|$)/i);
  if (!match) return null;
  const exponent = ['', 'K', 'M', 'G', 'T'].indexOf(match[2].toUpperCase()) - 3;
  return Number(match[1]) * 1024 ** exponent;
}

export function hasPveCloudInit(config) {
  return Object.entries(config).some(([slot, value]) => /^(ide|sata|scsi)\d+$/.test(slot)
    && isPveCloudInitVolume(pveDiskParts(value).volume));
}

export function adminVmDataDiskSlot(config) {
  const slot = Array.from({ length: 30 }, (_, index) => 'scsi' + (index + 1))
    .find(key => !config[key] && !config['pending_' + key]);
  if (!slot) throw Object.assign(new PveError('没有可用的数据盘槽位', { status: 409, code: 'PVE_DATA_DISK_SLOT_UNAVAILABLE' }), { retryable: false });
  return slot;
}

export function pveVmDisks(config, summary = {}) {
  const { key: systemDisk } = primaryDisk(config);
  return pveDataDisks(config).map(([slot, value]) => {
    const system = slot === systemDisk;
    const sizeGB = pveDiskSizeGB(value) ?? (system && summary.maxdisk > 0 ? Number(summary.maxdisk) / 1024 ** 3 : null);
    return { slot, system, sizeGB };
  });
}

export function pveNetworkInterfaces(config) {
  const nics = pveNicSlots(config).map(slot => {
    const nic = pveProperties(config[slot]);
    return {
      slot, bridge: nic.bridge || '', vlanTag: Number(nic.tag) || null,
      ...pveInterfaceAddresses(config[`ipconfig${slot.slice(3)}`]),
    };
  });
  const hasGateway = nics.some(nic => nic.gateway || nic.ipv6Gateway);
  const isUplink = nic => Boolean(nic.gateway || nic.ipv6Gateway || nic.dns || nic.ipv4Auto || nic.ipv6Auto
    || isPublicIpv4(nic.ip) || /^[23]/.test(nic.ipv6));
  const hasUplink = nics.some(isUplink);
  const hasAddressConfig = nics.some(nic => config[`ipconfig${nic.slot.slice(3)}`]);
  return nics.map((nic, index) => {
    // Cloud-Init nameserver is VM-wide. Use it as a hint for the primary NIC
    // only when no per-interface gateway identifies the routed NIC.
    const dns = nic.dns || (index === 0 && !hasGateway ? String(config.nameserver || '') : '');
    const routed = Boolean(nic.gateway || nic.ipv6Gateway || dns);
    const publicIpv6 = /^[23]/.test(nic.ipv6) || Boolean(nic.ipv6Auto && (routed || !nic.ip && !nic.ipv4Auto));
    // A VM-wide DNS setting can identify the primary NIC only if no other
    // interface is a known uplink. Preserve limits on guest-managed VMs
    // when PVE has no address configuration to distinguish their interfaces.
    const bandwidthManaged = isUplink(nic) || !hasAddressConfig || (index === 0 && !hasUplink && Boolean(dns && (nic.ip || nic.ipv6)));
    return { ...nic, dns, routed, publicIpv6, bandwidthManaged };
  });
}

export function pveBandwidthNicSlots(config) {
  return pveNetworkInterfaces(config).filter(nic => nic.bandwidthManaged).map(nic => nic.slot);
}

// Pass through rate changes for the selected uplinks and strip any previous
// rate from internal NICs, including inherited limits on template clones.
export function pveNicBandwidthPatch(config, limits, { includeUnchanged = false } = {}) {
  const managed = new Set(pveBandwidthNicSlots(config));
  return Object.fromEntries(pveNicSlots(config).flatMap(slot => {
    if (managed.has(slot) && !Object.hasOwn(limits, slot)) return [];
    const next = pveNicBandwidth(config[slot], managed.has(slot) ? limits[slot] : 0);
    return next !== config[slot] || (includeUnchanged && managed.has(slot)) ? [[slot, next]] : [];
  }));
}

export function pvePlanBandwidthPatch(config, bandwidthMbps, allocation) {
  const limits = nicBandwidthLimits(bandwidthMbps, pveBandwidthNicSlots(config), allocation);
  return pveNicBandwidthPatch(config, limits);
}

export function detectedPveNetworkMode(specs, natBridge = '') {
  const primary = specs.nics?.[0];
  if (!primary) return '';
  if (isPublicIpv4(primary.ip)) return 'dedicated';
  if ((primary.ip || primary.ipv4Auto) && (primary.gateway || primary.ipv6Gateway || primary.dns
      || (natBridge && primary.bridge === natBridge && primary.ipv4Auto))) return 'nat';
  if (specs.publicIpv4 || specs.nics.some(nic => nic.publicIpv6)) return 'dedicated';
  return '';
}

export function extractPveVmSpecs(config = {}, summary = {}) {
  const cpus = Math.max(1, Number(config.cores || summary.cpus || 1)) * Math.max(1, Number(config.sockets || 1));
  const memoryGB = Math.max(1, Math.round((Number(config.memory || 0) * 1024 ** 2 || Number(summary.maxmem || 0)) / 1024 ** 3));

  const systemDisk = primaryDisk(config).key;
  const dataDisks = pveDataDisks(config).filter(([slot]) => slot !== systemDisk);
  let diskGB = 0;
  let dataDiskGB = 0;
  for (const [slot, value] of pveDataDisks(config)) {
    const sizeGB = pveDiskSizeGB(value);
    if (sizeGB === null) continue;
    const gb = Math.max(1, Math.round(sizeGB));
    if (slot === systemDisk) diskGB = gb;
    else dataDiskGB += gb;
  }
  if (!diskGB && summary.maxdisk) diskGB = Math.max(1, Math.round(Number(summary.maxdisk) / 1024 ** 3));

  // Parse each NIC independently; its gateway/DNS presence is the best signal
  // for distinguishing routed public/NAT NICs from isolated private links.
  const nicDetails = pveNetworkInterfaces(config);
  const totalRate = nicDetails.reduce((total, nic) => total + (nic.bandwidthManaged ? readPveNicBandwidth(config[nic.slot]) : 0), 0);
  const bandwidthMbps = totalRate > 0 ? Math.max(1, Math.round(totalRate)) : null;
  const primary = nicDetails[0] || pveInterfaceAddresses(config.ipconfig0);
  const publicIpv4 = nicDetails.find(nic => isPublicIpv4(nic.ip))?.ip
    || (isPublicIpv4(primary.ip) ? primary.ip : '');
  const publicV6 = nicDetails.find(nic => nic.publicIpv6 && nic.ipv6)
    || (nicDetails.length ? {} : [primary, pveInterfaceAddresses(config.ipconfig1)].find(nic => nic.ipv6)) || {};

  return {
    name: String(config.name || summary.name || ''),
    cpus,
    memoryGB,
    diskGB: diskGB || 10,
    dataDiskGB,
    dataDiskSlot: dataDisks.length === 1 ? dataDisks[0][0] : '',
    bandwidthMbps,
    bridge: primary.bridge || '',
    bridge1: nicDetails[1]?.bridge || '',
    vlanTag: primary.vlanTag ?? null,
    ip: primary.ip,
    publicIpv4,
    prefix: primary.prefix ?? 24,
    gateway: primary.gateway,
    ipv6: publicV6.ipv6 || '',
    ipv6Prefix: publicV6.ipv6Prefix ?? 64,
    ipv6Gateway: publicV6.ipv6Gateway || '',
    nics: nicDetails,
    cloudUser: guestFamily(config) === 'windows' ? 'Administrator' : String(config.ciuser || 'root'),
    ostype: String(config.ostype || ''),
  };
}

export class PveDriver {
  constructor(options = {}) {
    this.nodeId = options.nodeId || options.id || 'pve';
    this.nodeName = options.nodeName || options.pveNodeName || 'pve';
    this.storage = options.storage || 'local-lvm';
    this.bridge = options.defaultBridge || options.bridge || 'vmbr0';
    this.vmPreferences = options.vmPreferences && typeof options.vmPreferences === 'object' ? { ...options.vmPreferences } : {};
    this.client = options.client instanceof PveClient ? options.client : new PveClient(options);
  }

  static capabilities = Object.freeze({
    provision: true,
    power: true,
    console: true,
    snapshot: true,
    firewall: true,
    resetPassword: true,
    resizeDisk: true,
    rescue: true,
    reinstall: true,
    reinstallUnmanaged: false,
    metrics: true,
    traffic: true,
    backup: true,
    snapshotManage: true,
  });

  safeInfo() {
    return { nodeId: this.nodeId, nodeName: this.nodeName, storage: this.storage, bridge: this.bridge, ...this.client.safeInfo() };
  }

  async testConnection() {
    const nodes = await this.client.nodes();
    if (!Array.isArray(nodes)) throw new PveError('节点列表响应无效', { status: 502, code: 'PVE_NODE_LIST_INVALID' });
    const found = nodes.find(node => node.node === this.nodeName);
    if (!found) return { ok: false, code: 'PVE_NODE_NOT_FOUND', message: '接口可连接，但未找到指定节点', node: null, nodeCount: nodes.length };
    if (found.status && found.status !== 'online') {
      return { ok: false, code: 'PVE_NODE_OFFLINE', message: '接口可连接，但指定节点当前不在线', node: found, nodeCount: nodes.length };
    }
    return { ok: true, node: found, nodeCount: nodes.length, ...this.safeInfo() };
  }

  async discover() {
    const [status, networks, storage] = await Promise.all([
      this.client.nodeStatus(this.nodeName), this.client.nodeNetwork(this.nodeName), this.client.storage(this.nodeName),
    ]);
    return {
      node: this.nodeName, status,
      networks: (Array.isArray(networks) ? networks : []).map((row) => ({
        iface: row.iface,
        type: row.type,
        active: Boolean(row.active),
        address: row.address || '',
        cidr: row.cidr || '',
        gateway: row.gateway || '',
        bridge: row.bridge || '',
        bridgePorts: row.bridge_ports || '',
        comments: String(row.comments || '').trim(),
        vlanAware: Boolean(row['vlan-aware']),
      })),
      storage: (Array.isArray(storage) ? storage : []).map((row) => ({
        storage: row.storage,
        type: row.type,
        content: row.content || '',
        active: Boolean(row.active),
        total: Number(row.total || 0),
        used: Number(row.used || 0),
        avail: Number(row.avail || 0),
      })),
    };
  }

  async listVms({ full = false } = {}) {
    // PVE only queries QMP block counters for full status. Inventory and alerts use the cheap list.
    const vms = await this.client.qemu(this.nodeName, { full });
    const sampledAt = Date.now();
    return vms.map((vm) => ({
      node: this.nodeName,
      vmid: String(vm.vmid),
      name: vm.name || `VM ${vm.vmid}`,
      status: vm.status || 'unknown',
      cpus: Number(vm.cpus || 0),
      sampledAt,
      cpu: nodeMetricNumber(vm.cpu),
      mem: nodeMetricNumber(vm.mem),
      netin: nodeMetricNumber(vm.netin),
      netout: nodeMetricNumber(vm.netout),
      diskread: nodeMetricNumber(vm.diskread),
      diskwrite: nodeMetricNumber(vm.diskwrite),
      maxmem: Number(vm.maxmem || 0),
      maxdisk: Number(vm.maxdisk || 0),
      template: [true, 1, '1'].includes(vm.template),
      uptime: Number(vm.uptime || 0),
    }));
  }

  async nextVmId() {
    return String(await this.client.nextVmId());
  }

  async vmCreationOptions({ isos = true } = {}) {
    const [storages, networks, vms] = await Promise.all([
      this.listNodeStorages(),
      this.client.nodeNetwork(this.nodeName),
      this.listVms(),
    ]);
    const active = storages.filter(row => Number(row.active) === 1 && Number(row.enabled ?? 1) === 1);
    const supports = (row, type) => String(row.content || '').split(',').includes(type);
    const disks = active.filter(row => supports(row, 'images')).map(row => row.storage);
    const bridges = networks.filter(row => ['bridge', 'OVSBridge', 'vnet'].includes(row.type) && !row.pending)
      .map(row => row.iface);
    const templates = vms.filter(row => row.template).map(({ vmid, name }) => ({ vmid, name }));
    const isoStorages = isos ? active.filter(row => supports(row, 'iso')) : [];
    const images = await Promise.allSettled(isoStorages.map(async row => {
      const volumes = await this.backupContent(row.storage, 'iso');
      return volumes.filter(volume => volume.content === 'iso'
        && volume.volid.startsWith(row.storage + ':iso/') && /\.iso$/i.test(volume.volid)
        && !/[,\r\n\0]/.test(volume.volid)).map(volume => volume.volid);
    }));
    return {
      storages: disks, bridges, templates,
      isos: images.flatMap(item => item.status === 'fulfilled' ? item.value : []),
      isoListIncomplete: images.some(item => item.status === 'rejected'),
      defaultStorage: this.storage, defaultBridge: this.bridge,
      vmids: vms.map(row => row.vmid),
    };
  }

  submitVmCreation({ vmid, name, mode, templateVmid, cores, memoryMB, diskGB, storage, bridge, iso, identity, network,
    dataDiskGB, dataDiskStorage, bandwidthMbps, diskIoLimits, cpuUnits, cpuLimit, osType = 'other', machine, bios, cpuType, netModel = 'virtio', tpm }) {
    const description = ['Created from the IDC administration console', ...(identity ? [vmIdentityDescription(identity)] : [])].join('\n');
    if (mode === 'template') {
      return this.client.cloneVm(this.nodeName, templateVmid, { vmid, name, full: true, target: this.nodeName, description, storage });
    }
    return this.client.request(`/nodes/${encodeURIComponent(this.nodeName)}/qemu`, {
      method: 'POST',
      body: {
        vmid, name, description, cores, memory: memoryMB,
        ostype: osType, machine, bios, cpu: cpuType, vga: 'std', scsihw: 'virtio-scsi-single', serial0: 'socket',
        ...(bios === 'ovmf' ? { efidisk0: `${storage}:1,efitype=4m,pre-enrolled-keys=0` } : {}),
        ...(tpm ? { tpmstate0: `${storage}:1,version=v2.0` } : {}),
        scsi0: [`${storage}:${diskGB}`, ...pveDiskIoOptions(diskIoLimits)].join(','),
        ...(dataDiskGB ? { scsi1: [`${dataDiskStorage}:${dataDiskGB}`, ...pveDiskIoOptions(diskIoLimits)].join(',') } : {}),
        ...(cpuUnits != null ? { cpuunits: cpuUnits } : {}),
        ...(cpuLimit != null ? { cpulimit: cpuLimit } : {}),
        ...(network ? { ...adminVmNetworkConfig(network, {}, netModel), ide2: `${storage}:cloudinit`,
          ...(guestFamily({ ostype: osType }) === 'windows' ? { citype: 'configdrive2' } : {}) }
          : bridge ? { net0: pveNicBandwidth(nicConfig({ bridge, model: netModel }), bandwidthMbps) } : {}),
        ...(iso ? network ? { sata0: `${iso},media=cdrom` } : { ide2: `${iso},media=cdrom` } : {}),
        boot: iso ? network ? 'order=sata0;scsi0' : 'order=ide2;scsi0' : 'order=scsi0',
      },
    });
  }

  vmCreationTask(upid) { return this.client.taskStatus(this.nodeName, upid); }

  async configureAdminVm(vmid, spec, config) {
    const { key: diskKey, value: disk } = primaryDisk(config);
    const body = {};
    if (spec.cores && (Number(config.cores) !== spec.cores || Number(config.sockets || 1) !== 1)) {
      Object.assign(body, { cores: spec.cores, sockets: 1 });
      if (Number(config.vcpus) > spec.cores) body.vcpus = spec.cores;
    }
    if (spec.memoryMB && Number(config.memory) !== spec.memoryMB) {
      body.memory = spec.memoryMB;
      if (Number(config.balloon) > spec.memoryMB) body.balloon = spec.memoryMB;
    }
    if (spec.cpuUnits != null && Number(config.cpuunits) !== spec.cpuUnits) body.cpuunits = spec.cpuUnits;
    if (spec.cpuLimit != null && Number(config.cpulimit || 0) !== spec.cpuLimit) body.cpulimit = spec.cpuLimit;
    if (spec.diskIoLimits) {
      for (const [slot, value] of pveDataDisks(config)) {
        if (!matchesPveDiskIo(value, spec.diskIoLimits)) body[slot] = replacePveDiskIo(value, spec.diskIoLimits);
      }
    }
    if (spec.network) {
      const network = adminVmNetworkConfig(spec.network, config);
      const cloudInitSlots = ['ide2', 'ide0', 'ide1', 'ide3', 'sata5', 'sata4', 'sata3', 'sata2', 'sata1', 'sata0'];
      if (!hasPveCloudInit(config)) {
        const slot = cloudInitSlots.find(key => !config[key]);
        const [systemStorage, volume] = String(pveDiskParts(disk).volume || '').split(':');
        if (!slot || !systemStorage || !volume) {
          throw new PveError('无法为模板配置 Cloud-Init 磁盘', { status: 409, code: 'VM_CREATE_CLOUD_INIT_DISK' });
        }
        network[slot] = `${systemStorage}:cloudinit`;
        if (guestFamily(config) === 'windows') network.citype = 'configdrive2';
      }
      for (const [key, value] of Object.entries(network)) if (config[key] !== value) body[key] = value;
    } else if (spec.bandwidthMbps != null) {
      Object.assign(body, pvePlanBandwidthPatch(config, spec.bandwidthMbps));
    }
    if (spec.dataDiskGB) {
      const slot = spec.dataDiskSlot;
      const attached = config[slot];
      if (!/^scsi(?:[1-9]|[12]\d|30)$/.test(slot) || (attached && (pveDiskSizeGB(attached) !== spec.dataDiskGB
          || !pveDiskParts(attached).volume.startsWith(spec.dataDiskStorage + ':')))) {
        throw new PveError('无法核对新数据盘的槽位或容量', { status: 409, code: 'VM_CREATE_DATA_DISK_UNCONFIRMED' });
      }
      if (!attached) body[slot] = [`${spec.dataDiskStorage}:${spec.dataDiskGB}`, ...pveDiskIoOptions(spec.diskIoLimits)].join(',');
    }
    if (spec.initialPassword) {
      body.cipassword = spec.initialPassword;
      body.ciuser = guestFamily(config) === 'windows' ? 'Administrator' : (config.ciuser || 'root');
    }
    const size = pveDiskSizeGB(disk);
    if (spec.diskGB && (size == null || size > spec.diskGB)) {
      throw new PveError('系统盘容量不能小于模板的系统盘，或模板容量无法读取', { status: 409, code: 'VM_CREATE_TEMPLATE_DISK_SIZE' });
    }
    if (Object.keys(body).length) {
      try {
        await this.configure(vmid, { ...body, ...(config.digest ? { digest: config.digest } : {}) });
      } catch (cause) {
        if (spec.initialPassword) throw new PveError('无法将 Cloud-Init 登录密码写入虚拟机', { status: cause.status, code: cause.code });
        throw cause;
      }
    }
    if (spec.diskGB && size < spec.diskGB) {
      const task = await this.client.resizeDisk(this.nodeName, vmid, diskKey, `${spec.diskGB}G`);
      if (typeof task === 'string' && task.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, task);
    }
    return Object.keys(body).length || (spec.diskGB && size < spec.diskGB) ? this.config(vmid) : config;
  }

  #prefs(options = {}) {
    return normalizeVmPreferences({ ...this.vmPreferences, ...options.vmPreferences }, undefined, { partial: true });
  }

  #diskOpts(prefs, { diskKey = 'scsi0', scsihw, isDataDisk = false }) {
    const parts = [];
    if (prefs.discard !== false) parts.push('discard=on');
    if (supportsSsdEmulation(diskKey) && (isDataDisk ? prefs.ssd === true : prefs.ssd !== false)) parts.push('ssd=1');
    if (supportsIoThread(diskKey, scsihw) && (isDataDisk ? prefs.iothread === true : prefs.iothread !== false)) parts.push('iothread=1');
    if (prefs.cache && prefs.cache !== 'none') parts.push(`cache=${prefs.cache}`);
    if (prefs.diskAio && !['inherit', 'auto'].includes(prefs.diskAio)) parts.push(`aio=${prefs.diskAio}`);
    if (prefs.backupOnCreate === false) parts.push('backup=0');
    return parts.join(',');
  }

  #applyDiskPrefs(existingVal, prefs, diskKey, scsihw) {
    const raw = String(existingVal || '');
    if (!raw || raw.includes('media=cdrom') || raw.includes(':cloudinit')) return raw;
    const segments = raw.split(',').filter(Boolean);
    const base = segments[0];
    const attrs = new Map();
    for (const seg of segments.slice(1)) {
      const idx = seg.indexOf('=');
      if (idx > 0) attrs.set(seg.slice(0, idx), seg.slice(idx + 1));
    }
    if (prefs.discard === false) attrs.delete('discard'); else attrs.set('discard', 'on');
    if (!supportsSsdEmulation(diskKey) || prefs.ssd === false) attrs.delete('ssd'); else attrs.set('ssd', '1');
    if (!supportsIoThread(diskKey, scsihw) || prefs.iothread === false) attrs.delete('iothread'); else attrs.set('iothread', '1');
    if (prefs.cache && prefs.cache !== 'none') attrs.set('cache', prefs.cache);
    else if (prefs.cache === 'none') attrs.delete('cache');
    if (prefs.diskAio === 'auto') attrs.delete('aio');
    else if (prefs.diskAio && prefs.diskAio !== 'inherit') attrs.set('aio', prefs.diskAio);
    if (attrs.get('aio') === 'native' && ![undefined, 'none', 'directsync'].includes(attrs.get('cache'))) attrs.delete('aio');
    if (prefs.backupOnCreate === false) attrs.set('backup', '0');
    else attrs.delete('backup');
    return [base, ...Array.from(attrs.entries()).map(([k, v]) => `${k}=${v}`)].join(',');
  }

  async create(options = {}) {
    const vmid = String(options.vmid || await this.nextVmId());
    const name = String(options.name || `idc-${vmid}`).slice(0, 63);
    const description = options.vmIdentity ? vmIdentityDescription(options.vmIdentity) : undefined;
    const cores = asInt(options.cores, 1, 1, 128);
    const memory = asInt(options.memoryMB, 1024, 256, 1048576);
    const diskGB = asInt(options.diskGB, 10, 1, 4096);
    const storage = options.storage || this.storage;
    const bridge = options.bridge || this.bridge;
    const prefs = this.#prefs(options);
    const templateConfig = options.templateVmid && options.guestOsFamily === 'windows'
      ? await this.client.vmConfig(this.nodeName, options.templateVmid) : null;
    if (templateConfig && (guestFamily(templateConfig) !== 'windows' || templateConfig.citype !== 'configdrive2')) {
      throw new PveError('Windows 模板必须使用 ConfigDrive2', { status: 409, code: 'PVE_WINDOWS_TEMPLATE_INVALID' });
    }
    const netModel = (templateConfig?.net0 ? templateConfig.net0.split('=')[0] : prefs.netModel) || 'virtio';
    const queues = prefs.netQueues === 0 ? Math.min(cores, 8) : Math.min(prefs.netQueues ?? 1, cores);
    // A transfer is built from a verified source VM. Reuse its complete NIC
    // definition so flags such as link_down, trunks and firewall survive the
    // replacement; ordinary creation still uses the normalized options.
    const network = (options.cleanTemplateClone && options.networkConfig) || nicConfig({ bridge, vlanTag: options.vlanTag, model: netModel, mac: options.mac, queues });
    const network1 = (options.cleanTemplateClone && options.networkConfig1)
      || (options.bridge1 ? nicConfig({ bridge: options.bridge1, vlanTag: options.vlanTag1, model: netModel, mac: options.mac1, queues }) : undefined);
    if (options.templateVmid) {
      const task = await this.client.cloneVm(this.nodeName, options.templateVmid, {
        vmid, name, full: options.full !== false, storage, target: this.nodeName, description,
      });
      // Full clones materialize every disk and can take far longer than a standard PVE action.
      await this.client.waitForTask(this.nodeName, task, options.full === false ? undefined : { timeoutMs: 21600000, intervalMs: 3000 });
      const dataDiskSlot = await this.#configure(vmid, { ...options, cores, memoryMB: memory, network, network1, diskGB, storage, prefs });
      return { vmid, name, status: 'stopped', source: 'template', dataDiskSlot };
    }
    if (!options.importFrom) throw new PveError('创建 PVE 虚拟机需要 templateVmid 或 importFrom', { status: 400, code: 'PVE_CREATE_SOURCE_REQUIRED' });
    const bios = hardwareOverride(prefs.bios) || (prefs.bios === 'auto' ? 'ovmf' : undefined);
    const machine = hardwareOverride(prefs.machine) || (prefs.machine === 'auto' ? 'q35' : undefined);
    const cpuType = hardwareOverride(prefs.cpuType);
    const scsihw = hardwareOverride(prefs.scsihw) || 'virtio-scsi-single';
    const vga = hardwareOverride(prefs.vga) || (prefs.vga === 'auto' ? 'std' : 'serial0');
    const diskAttr = [this.#diskOpts(prefs, { scsihw }), ...pveDiskIoOptions(options.diskIoLimits)].filter(Boolean).join(',');
    const ostype = options.ostype || (prefs.osType && prefs.osType !== 'inherit' ? prefs.osType : 'l26');
    const createBody = {
      vmid, name, cores, memory, ostype, scsihw, description,
      scsi0: `${storage}:0,import-from=${options.importFrom}${diskAttr ? ',' + diskAttr : ''}`,
      ide2: `${storage}:cloudinit`,
      boot: 'order=scsi0',
      agent: 'enabled=1,fstrim_cloned_disks=1',
      net0: network,
      serial0: 'socket',
      vga,
      onboot: prefs.onboot ? 1 : 0,
      ...(machine ? { machine } : {}),
      ...(bios ? { bios } : {}),
      ...(cpuType ? { cpu: cpuType } : {}),
      ...(prefs.balloon === false ? { balloon: 0 } : {}),
      ...(prefs.numa ? { numa: 1 } : {}),
      ...(prefs.kvm === false ? { kvm: 0 } : {}),
      ...(prefs.tablet === false || !hasGraphicalDisplay(vga) ? { tablet: 0 } : {}),
      ...(bios === 'ovmf' ? { efidisk0: `${storage}:1,efitype=4m,pre-enrolled-keys=${prefs.secureBoot ? 1 : 0}` } : {}),
      ...(prefs.tpm ? { tpmstate0: `${storage}:1,version=v2.0` } : {}),
      cicustom: options.cloudInitCustom || undefined,
    };
    const createTask = await this.client.request(`/nodes/${encodeURIComponent(this.nodeName)}/qemu`, { method: 'POST', body: createBody });
    if (typeof createTask === 'string' && createTask.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, createTask);
    const dataDiskSlot = await this.#configure(vmid, { ...options, cores, memoryMB: memory, network, network1, diskGB, storage, prefs });
    return { vmid, name, status: 'stopped', source: 'import', dataDiskSlot };
  }

  async #configure(vmid, options) {
    let prefs = options.prefs || this.#prefs(options);
    const config = await this.client.vmConfig(this.nodeName, vmid);
    const windows = guestFamily(config, options.guestOsFamily === 'windows' ? 'win11' : undefined) === 'windows';
    if (options.guestOsFamily === 'windows' && !windows) throw new PveError('克隆虚拟机的系统类型与 Windows 模板不符', { status: 409, code: 'PVE_WINDOWS_TEMPLATE_INVALID' });
    if (windows) {
      // Windows drivers, UEFI variables and TPM belong to the original template.
      // Keep node policy for onboot and I/O limits, but inherit the guest hardware.
      if (!options.templateVmid || !config.ostype || config.citype !== 'configdrive2') throw new PveError('Windows 模板必须使用 ConfigDrive2', { status: 409, code: 'PVE_WINDOWS_TEMPLATE_INVALID' });
      prefs = { onboot: prefs.onboot };
    }
    if (options.vmIdentity && !matchesVmIdentity(config, options.vmIdentity)) {
      throw new PveError('创建后无法核对虚拟机身份', { status: 409, code: 'PVE_VM_IDENTITY_MISMATCH' });
    }
    const disk = primaryDisk(config);
    const effectiveScsihw = hardwareOverride(prefs.scsihw) || config.scsihw || (options.importFrom ? 'virtio-scsi-single' : 'lsi');
    let dataDisk = {};
    if (options.dataDiskGB) {
      const size = Number(options.dataDiskGB);
      if (!Number.isInteger(size) || size < 1 || size > 4096) throw new PveError('数据盘容量无效', { status: 400, code: 'PVE_DATA_DISK_INVALID' });
      const slot = Array.from({ length: 30 }, (_, i) => `scsi${i + 1}`).find(key => !config[key] && !config[`pending_${key}`]);
      if (!slot) throw new PveError('模板没有可用的数据盘槽位', { status: 409, code: 'PVE_DATA_DISK_SLOT_UNAVAILABLE' });
      const ddAttr = this.#diskOpts(prefs, { diskKey: slot, scsihw: effectiveScsihw, isDataDisk: true });
      dataDisk = { [slot]: `${options.storage}:${size}${ddAttr ? ',' + ddAttr : ''}` };
    }
    const updatedPrimaryDisk = disk.value && !options.importFrom && !windows ? this.#applyDiskPrefs(disk.value, prefs, disk.key, effectiveScsihw) : '';
    const effectiveBios = hardwareOverride(prefs.bios) || config.bios;
    const effectiveVga = hardwareOverride(prefs.vga) || config.vga || (options.importFrom ? 'serial0' : '');
    const effectiveCpu = hardwareOverride(prefs.cpuType) || config.cpu;
    const kvmOff = prefs.kvm === false || (prefs.kvm === undefined && [0, '0', false].includes(config.kvm));
    const extraHw = {};
    if (hardwareOverride(prefs.machine)) extraHw.machine = prefs.machine;
    if (hardwareOverride(prefs.bios)) extraHw.bios = prefs.bios;
    if (kvmOff && deviceType(effectiveCpu, 'cputype') === 'host') extraHw.cpu = 'qemu64';
    else if (prefs.cpuType && prefs.cpuType !== 'inherit') extraHw.cpu = prefs.cpuType;
    if (hardwareOverride(prefs.scsihw)) extraHw.scsihw = prefs.scsihw;
    if (hardwareOverride(prefs.vga)) {
      extraHw.vga = prefs.vga;
      if (prefs.vga === 'serial0' && !config.serial0 && !options.importFrom) extraHw.serial0 = 'socket';
    }
    if (prefs.osType && prefs.osType !== 'inherit') extraHw.ostype = prefs.osType;
    if (prefs.balloon === false) extraHw.balloon = 0;
    else if (prefs.balloon === true || prefs.balloonMinMB != null) extraHw.balloon = Math.min(prefs.balloonMinMB ?? options.memoryMB, options.memoryMB);
    if (prefs.numa !== undefined) extraHw.numa = prefs.numa ? 1 : 0;
    if (prefs.kvm !== undefined) extraHw.kvm = prefs.kvm ? 1 : 0;
    if (prefs.tablet === false || !hasGraphicalDisplay(effectiveVga)) extraHw.tablet = 0;
    else if (prefs.tablet !== undefined) extraHw.tablet = 1;
    if (prefs.cpuUnits != null) extraHw.cpuunits = prefs.cpuUnits;
    if (prefs.acpi === 'on' || prefs.acpi === 'off') extraHw.acpi = prefs.acpi === 'on' ? 1 : 0;
    if (prefs.rtc === 'local' || prefs.rtc === 'utc') extraHw.localtime = prefs.rtc === 'local' ? 1 : 0;
    const startup = prefs.onboot && startupOverride(prefs, config.startup);
    if (startup) extraHw.startup = startup;
    const inheritedNuma = [true, 1, '1'].includes(config.numa);
    const incompatibleMemoryDevice = Object.keys(config).some(key => /^(numa|virtiofs)\d+$/.test(key));
    const memoryHotplug = (prefs.numa ?? inheritedNuma) && !incompatibleMemoryDevice;
    const inheritedHotplug = String(config.hotplug || '');
    const hotplug = prefs.hotplug && prefs.hotplug !== 'inherit' ? prefs.hotplug : undefined;
    if (hotplug || (inheritedHotplug.split(',').includes('memory') && !memoryHotplug)) {
      extraHw.hotplug = (hotplug || inheritedHotplug).split(',').filter(device => device !== 'memory' || memoryHotplug).join(',') || '0';
    }
    // Enrollment initializes a new variable disk; changing its metadata won't change existing keys.
    if (effectiveBios === 'ovmf' && !config.efidisk0 && options.storage) {
      extraHw.efidisk0 = `${options.storage}:1,efitype=4m,pre-enrolled-keys=${prefs.secureBoot ? 1 : 0}`;
    }
    if (prefs.tpm && !config.tpmstate0 && options.storage) {
      extraHw.tpmstate0 = `${options.storage}:1,version=v2.0`;
    }
    const body = {
      ...(windows ? {} : extraHw),
      ...(updatedPrimaryDisk && updatedPrimaryDisk !== disk.value ? { [disk.key]: updatedPrimaryDisk } : {}),
      ...dataDisk,
      cores: options.cores,
      memory: options.memoryMB,
      net0: options.network,
      ...(options.network1 ? { net1: options.network1 } : {}),
      ciuser: guestUsername(windows ? 'windows' : 'linux'),
      ...(windows ? { citype: 'configdrive2', ostype: config.ostype, ...(config.cicustom ? { delete: 'cicustom' } : {}) } : {}),
      cipassword: options.password || undefined,
      sshkeys: windows ? undefined : encodeSshKeys(options.sshPublicKey) || undefined,
      ipconfig0: options.ipconfig0 || undefined,
      ...(options.ipconfig1 ? { ipconfig1: options.ipconfig1 } : {}),
      cicustom: windows ? undefined : options.cloudInitCustom || undefined,
      nameserver: options.nameserver || undefined,
      searchdomain: options.searchdomain || undefined,
      agent: 'enabled=1,fstrim_cloned_disks=1',
      onboot: prefs.onboot ? 1 : 0,
    };
    if (options.cleanTemplateClone) {
      const stale = Object.keys(config).filter(key => ['sshkeys', 'cicustom', 'nameserver', 'searchdomain'].includes(key)
        || /^(?:net|ipconfig)\d+$/.test(key)).filter(key => body[key] === undefined || key === 'sshkeys' || key === 'cicustom');
      Object.assign(body, { onboot: 0, sockets: options.sockets, cpuunits: options.cpuUnits, cpulimit: options.cpuLimit });
      if (stale.length) body.delete = stale.join(',');
    }
    const hasBandwidthLimit = options.bandwidthMbps !== undefined && options.bandwidthMbps !== null;
    if (hasBandwidthLimit) {
      const effectiveConfig = { ...config, ...Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)) };
      if (options.cleanTemplateClone) for (const key of (body.delete || '').split(',').filter(Boolean)) delete effectiveConfig[key];
      Object.assign(body, pvePlanBandwidthPatch(effectiveConfig, options.bandwidthMbps, options.nicBandwidthAllocation));
    }
    if (options.diskIoLimits) {
      for (const [slot, value] of pveDataDisks(config)) {
        if (body[slot] || !matchesPveDiskIo(value, options.diskIoLimits)) body[slot] = replacePveDiskIo(body[slot] || value, options.diskIoLimits);
      }
      for (const [slot, value] of Object.entries(dataDisk)) body[slot] = replacePveDiskIo(value, options.diskIoLimits);
    }
    if (config.digest && (options.cleanTemplateClone || hasBandwidthLimit || options.diskIoLimits)) body.digest = config.digest;
    const configureTask = await this.client.configureVm(this.nodeName, vmid, body);
    if (typeof configureTask === 'string' && configureTask.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, configureTask);
    const sizeGB = pveDiskSizeGB(disk.value);
    if (sizeGB !== null && options.diskGB > sizeGB) {
      const task = await this.client.resizeDisk(this.nodeName, vmid, disk.key, `${options.diskGB}G`);
      if (typeof task === 'string' && task.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, task);
    }
    if (options.diskIoLimits) {
      const [desired, active] = await Promise.all([this.config(vmid), this.currentConfig(vmid)]);
      const state = diskIoState(desired, active, options.diskIoLimits);
      if (state.status !== 'applied' || ![...pveDataDisks(config).map(([slot]) => slot), ...Object.keys(dataDisk)].every(slot => state.disks.includes(slot))) {
        throw new PveError('开通前未能确认全部磁盘的 I/O 限制，虚拟机未启动', { status: 502, code: 'PVE_DISK_IO_UNCONFIRMED' });
      }
    }
    return Object.keys(dataDisk)[0] || '';
  }

  async configure(vmid, body) {
    const result = await this.client.configureVm(this.nodeName, vmid, body);
    if (typeof result === 'string' && result.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, result);
    return result;
  }
  async diskIoStatus(vmid, limits, config) {
    const desired = config || await this.config(vmid);
    const current = limits ? await this.currentConfig(vmid).catch(() => null) : null;
    return diskIoState(desired, current, limits);
  }
  async setDiskIoLimits(vmid, limits, { vmIdentity, verifiedConfig } = {}) {
    const [config, current] = await Promise.all([verifiedConfig || this.config(vmid), this.currentConfig(vmid)]);
    if (!config || !current || Number(config.template) || Number(current.template) ||
        (vmIdentity && (!matchesVmIdentity(config, vmIdentity) || !matchesVmIdentity(current, vmIdentity)))) {
      throw new PveError('无法核对虚拟机身份或状态，未修改磁盘 I/O 限制', { status: 409, code: 'PVE_VM_IDENTITY_MISMATCH' });
    }
    const disks = pveDataDisks(config);
    if (!disks.length) throw new PveError('未找到可限速的虚拟机磁盘', { status: 409, code: 'PVE_VM_DISKS_NOT_FOUND' });
    if (diskTopology(config) !== diskTopology(current)) {
      if (diskIoConfigMatches(config, limits)) return { vmid: String(vmid), ...diskIoState(config, current, limits), changed: false };
      throw new PveError('磁盘挂载配置还有待生效的变更，请先核对节点或完整关机再开机', { status: 409, code: 'PVE_DISK_CHANGES_PENDING' });
    }
    const patch = Object.fromEntries(disks.filter(([, value]) => !matchesPveDiskIo(value, limits))
      .map(([slot, value]) => [slot, replacePveDiskIo(value, limits)]));
    const changed = Object.keys(patch).length > 0;
    if (changed) await this.configure(vmid, { ...(config.digest ? { digest: config.digest } : {}), ...patch });
    const [desired, active] = changed ? await Promise.all([this.config(vmid).catch(() => null), this.currentConfig(vmid).catch(() => null)])
      : [config, current];
    const state = diskIoState(desired, active, limits);
    return { vmid: String(vmid), ...state, changed };
  }
  // 在单个 PVE 请求中应用所有资源限制，避免带宽成功后 CPU 权重失败造成半应用状态。
  async setResourceLimits(vmid, { bandwidth, cpuUnits, cpuLimit } = {}, { vmIdentity, includeConfig = false, expectedDigest } = {}) {
    const [config, current] = await Promise.all([this.config(vmid), this.currentConfig(vmid)]);
    if (!config || !current || Number(config.template) || Number(current.template)
        || (vmIdentity && (!matchesVmIdentity(config, vmIdentity) || !matchesVmIdentity(current, vmIdentity)))) {
      throw new PveError('无法核对虚拟机身份或状态，未修改资源限制', { status: 409, code: 'PVE_VM_IDENTITY_MISMATCH' });
    }
    if (expectedDigest && config.digest !== expectedDigest) {
      throw new PveError('虚拟机配置已变更，请重新打开资源限制后再保存', { status: 409, code: 'PVE_VM_CONFIG_CHANGED' });
    }
    const patch = {};
    if (bandwidth !== undefined) {
      const nics = pveBandwidthNicSlots(config);
      if (!nics.length) throw new PveError('虚拟机没有可设置带宽的网卡', { status: 409, code: 'PVE_VM_NICS_NOT_FOUND' });
      if (!bandwidth || typeof bandwidth !== 'object' || Array.isArray(bandwidth)) {
        throw new PveError('网卡带宽格式不正确', { status: 400, code: 'PVE_BANDWIDTH_INVALID' });
      }
      for (const [slot, limit] of Object.entries(bandwidth)) {
        if (!nics.includes(slot)) throw new PveError(`虚拟机没有可设置带宽的网卡 ${slot}`, { status: 409, code: 'PVE_VM_NIC_NOT_FOUND' });
        const mbps = limit;
        if (!Number.isFinite(mbps) || mbps < 0 || mbps > 1000000 || Number(mbps.toFixed(3)) !== mbps) {
          throw new PveError('带宽上限须为 0–1000000 Mbps，最多三位小数', { status: 400, code: 'PVE_BANDWIDTH_INVALID' });
        }
      }
      Object.assign(patch, pveNicBandwidthPatch(config, bandwidth));
    }
    if (cpuUnits !== undefined) {
      const units = Number(cpuUnits);
      if (!Number.isSafeInteger(units) || units < 1 || units > 10000) throw new PveError('CPU 权重须为 1–10000 的整数', { status: 400, code: 'PVE_CPU_UNITS_INVALID' });
      if (Number(config.cpuunits) !== units) patch.cpuunits = units;
    }
    if (cpuLimit !== undefined) {
      const limit = Number(cpuLimit);
      if (!Number.isFinite(limit) || limit < 0 || limit > 128 || Number(limit.toFixed(2)) !== limit) {
        throw new PveError('CPU 性能上限须为 0–128 的数值（单位为核心），最多两位小数', { status: 400, code: 'PVE_CPU_LIMIT_INVALID' });
      }
      if (Number(config.cpulimit || 0) !== limit) patch.cpulimit = limit;
    }
    const changed = Object.keys(patch).length > 0;
    if (changed) await this.configure(vmid, { ...(config.digest ? { digest: config.digest } : {}), ...patch });
    return { vmid: String(vmid), changed, ...(includeConfig && { config: { ...config, ...patch } }) };
  }

  async ensureNicFirewall(vmid) {
    const config = await this.config(vmid);
    const nics = Object.entries(config).filter(([key]) => /^net\d+$/.test(key));
    if (!nics.length) throw new PveError('虚拟机没有可应用防火墙的网卡', { status: 409, code: 'PVE_FIREWALL_NO_NICS' });
    const patch = Object.fromEntries(nics.filter(([, value]) => !String(value).split(',').includes('firewall=1')).map(([key, value]) => {
      const settings = String(value).split(',').filter(part => !part.startsWith('firewall='));
      return [key, [...settings, 'firewall=1'].join(',')];
    }));
    if (Object.keys(patch).length) await this.configure(vmid, { ...patch, ...(config.digest && { digest: config.digest }) });
  }
  async agentSetPassword(vmid, username, password) { return this.client.agentSetPassword(this.nodeName, vmid, username, password); }
  async resizeSystemDisk(vmid, sizeGB, verifiedConfig) {
    const config = verifiedConfig || await this.config(vmid);
    const disk = primaryDisk(config);
    const task = await this.client.resizeDisk(this.nodeName, vmid, disk.key, `${sizeGB}G`, { digest: config.digest });
    if (typeof task === 'string' && task.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, task);
    return { vmid, sizeGB, disk: disk.key };
  }
  async resizeOrAttachDataDisk(vmid, { targetSizeGB, storage, dataDiskSlot = '', existingSizeGB = 0, diskIoLimits = null, onPrepared } = {}) {
    const sizeGB = Number(targetSizeGB);
    if (!Number.isInteger(sizeGB) || sizeGB < 1 || sizeGB > 4096) {
      throw new PveError('数据盘容量无效', { status: 400, code: 'PVE_DATA_DISK_INVALID' });
    }
    const config = await this.config(vmid);
    const primary = primaryDisk(config);
    const occupied = key => Boolean(config[key] || config['pending_' + key]);
    if (dataDiskSlot || existingSizeGB > 0) {
      const disk = String(config[dataDiskSlot] || '');
      if (dataDiskSlot === primary.key || !pveDataDisks({ [dataDiskSlot]: disk }).length) {
        throw new PveError('无法确认现有数据盘对应的槽位，请联系管理员核对', { status: 409, code: 'PVE_DATA_DISK_UNVERIFIED' });
      }
      if (diskIoLimits && !matchesPveDiskIo(disk, diskIoLimits)) {
        const restricted = replacePveDiskIo(disk, diskIoLimits);
        await this.configure(vmid, { ...(config.digest ? { digest: config.digest } : {}), [dataDiskSlot]: restricted });
      }
      await onPrepared?.({ disk: dataDiskSlot, volume: pveDiskParts(disk).volume, action: 'resized' });
      const task = await this.client.resizeDisk(this.nodeName, vmid, dataDiskSlot, sizeGB + 'G');
      if (typeof task === 'string' && task.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, task);
      const diskIoStatus = diskIoLimits ? await this.#checkDataDiskIo(vmid, dataDiskSlot, diskIoLimits) : undefined;
      return { vmid: String(vmid), sizeGB, disk: dataDiskSlot, action: 'resized', ...(diskIoStatus ? { diskIoStatus } : {}) };
    }
    const slot = Array.from({ length: 30 }, (_, index) => 'scsi' + (index + 1)).find(key => !occupied(key));
    if (!slot) throw new PveError('没有可用的数据盘槽位', { status: 409, code: 'PVE_DATA_DISK_SLOT_UNAVAILABLE' });
    const targetStorage = storage || this.storage;
    const ddAttr = [this.#diskOpts(this.#prefs(), { diskKey: slot, scsihw: config.scsihw, isDataDisk: true }),
      ...pveDiskIoOptions(diskIoLimits)].filter(Boolean).join(',');
    await onPrepared?.({ disk: slot, storage: targetStorage, action: 'attached' });
    const task = await this.client.configureVm(this.nodeName, vmid, { ...(config.digest ? { digest: config.digest } : {}), [slot]: `${targetStorage}:${sizeGB}${ddAttr ? ',' + ddAttr : ''}` });
    if (typeof task === 'string' && task.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, task);
    const diskIoStatus = diskIoLimits ? await this.#checkDataDiskIo(vmid, slot, diskIoLimits) : undefined;
    return { vmid: String(vmid), sizeGB, disk: slot, action: 'attached', ...(diskIoStatus ? { diskIoStatus } : {}) };
  }
  async #checkDataDiskIo(vmid, slot, limits) {
    const [desired, current] = await Promise.all([this.config(vmid), this.currentConfig(vmid)]);
    if (!diskIoConfigMatches({ [slot]: desired[slot] }, limits)) {
      throw new PveError('数据盘变更已提交，但磁盘 I/O 限制未确认；请核对节点', { status: 502, code: 'PVE_DISK_IO_UNCONFIRMED' });
    }
    return pveDiskParts(desired[slot]).volume === pveDiskParts(current[slot]).volume
      && diskIoConfigMatches({ [slot]: current[slot] }, limits) ? 'applied' : 'pending';
  }
  async reinstall(vmid, { templateVmid, importFrom, diskGB, diskIoLimits, password, previousPassword,
    sshPublicKey, requestedSshKey, vmIdentity, expectedDigest } = {}) {
    const blocked = (code, message) => new PveError(message, { status: 409, code });
    const read = async () => {
      const config = await this.config(vmid);
      if (!config?.digest || Number(config.template) || config.lock
        || (vmIdentity && !matchesVmIdentity(config, vmIdentity))) {
        throw blocked('PVE_SAFE_REINSTALL_UNAVAILABLE', '无法核对虚拟机身份或配置，暂不能重装');
      }
      return config;
    };
    const original = await read();
    const current = await this.currentConfig(vmid);
    if (Number(original.protection) || (expectedDigest && original.digest !== expectedDigest)
      || Object.keys({ ...original, ...current }).some(key => original[key] !== current[key])) {
      throw blocked('PVE_SAFE_REINSTALL_UNAVAILABLE', '虚拟机受保护或有待应用的配置变更，暂不能重装');
    }
    const disk = primaryDisk(original);
    const { volume: oldVolume, parts } = pveDiskParts(disk.value);
    const storage = oldVolume.match(/^([\w.-]+):/)?.[1];
    const preservedDataDisks = pveDataDisks(original).filter(([slot]) => slot !== disk.key);
    const preservedDataDisksMatch = config => preservedDataDisks.every(([slot, value]) => config[slot] === value);
    if (!storage || !hasPveCloudInit(original)) {
      throw blocked('PVE_SAFE_REINSTALL_UNAVAILABLE', '重装需要 PVE 托管的系统盘和 Cloud-Init 盘');
    }
    const snapshots = await this.client.listSnapshots(this.nodeName, vmid);
    if (!Array.isArray(snapshots) || snapshots.some(snapshot => snapshot.name !== 'current')) {
      throw blocked('PVE_REINSTALL_SNAPSHOTS', '请先备份并删除实例快照，再重装系统');
    }
    const volumeAt = (config, slot) => pveDiskParts(config[slot]).volume;
    const template = templateVmid && String(templateVmid) !== String(vmid)
      ? await this.config(templateVmid) : null;
    const templateDisk = template && primaryDisk(template);
    const source = templateDisk ? pveDiskParts(templateDisk.value).volume : importFrom;
    const family = template ? guestFamily(template) : 'linux';
    const windows = family === 'windows';
    const bus = disk.key.replace(/\d+$/, '');
    if (!source || /[,\r\n\0]/.test(source) || (templateVmid && (!Number(template?.template) || pveDataDisks(template).length !== 1
      || !/^[\w.-]+:/.test(source) || !hasPveCloudInit(template)))
      || family !== guestFamily(original)
      || (template && (template.bios || 'seabios') !== (original.bios || 'seabios'))
      || (windows && (template.citype !== 'configdrive2' || original.citype !== 'configdrive2'
        || !templateDisk.key.startsWith(bus) || (bus === 'scsi' && template.scsihw !== original.scsihw)))) {
      throw blocked('PVE_REINSTALL_TEMPLATE_INCOMPATIBLE', '所选镜像与当前虚拟机的系统类型或引导配置不兼容');
    }
    if (windows && requestedSshKey) {
      throw new PveError('Windows 镜像仅支持密码登录', { status: 400, code: 'PVE_REINSTALL_WINDOWS_SSH' });
    }
    if (windows && !validWindowsPassword(password)) {
      throw new PveError('Windows 密码须包含至少三类字符（大写字母、小写字母、数字、符号），且不能包含 Administrator', { status: 400, code: 'INVALID_WINDOWS_PASSWORD' });
    }
    const targetSize = Math.ceil(Math.max(Number(diskGB) || 0, pveDiskSizeGB(disk.value) || 0));
    const oversized = () => blocked('PVE_REINSTALL_TEMPLATE_INCOMPATIBLE', '所选镜像大于当前系统盘，请先扩容系统盘');
    if (targetSize && templateDisk && pveDiskSizeGB(templateDisk.value) > targetSize) throw oversized();
    const slots = { ide: 4, sata: 6, virtio: 16, scsi: 31 };
    const stagingSlot = Array.from({ length: slots[bus] }, (_, index) => bus + index).find(slot => !original[slot]);
    if (!stagingSlot) throw blocked('PVE_SAFE_REINSTALL_UNAVAILABLE', '没有可用于准备新系统盘的空闲磁盘插槽');

    const username = guestUsername(family);
    const power = (await this.status(vmid)).status;
    if (!['running', 'stopped'].includes(power)) throw blocked('PVE_SAFE_REINSTALL_UNAVAILABLE', '当前虚拟机电源状态无法重装');
    const wasRunning = power === 'running';
    let oldDiskDeleted = false;
    const unattached = (config, volume) => Object.keys(config).find(key => /^unused\d+$/.test(key) && volumeAt(config, key) === volume);
    const change = async (config, patch, taskOptions) => {
      const task = await this.client.configureVm(this.nodeName, vmid, { ...patch, digest: config.digest });
      if (typeof task === 'string' && task.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, task, taskOptions);
    };
    const preparedConfigMatches = config => config[disk.key] === original[disk.key]
      && (config.boot === original.boot || (original.boot?.startsWith('order=') && config.boot === original.boot + ';' + stagingSlot))
      && ['bootdisk', 'ciuser', 'sshkeys', 'cipassword'].every(key => config[key] === original[key])
      && preservedDataDisksMatch(config)
      && pveDataDisks(config).length === preservedDataDisks.length + 2;
    let stagedVolume;
    let recoveryDigest = original.digest;
    try {
      if (wasRunning && (await this.shutdown(vmid)).status !== 'stopped') {
        throw blocked('PVE_SAFE_REINSTALL_UNAVAILABLE', '虚拟机未正常关机，无法切换系统盘');
      }
      const stopped = await read();
      if (stopped.digest !== original.digest || (await this.status(vmid)).status !== 'stopped') {
        throw blocked('PVE_SAFE_REINSTALL_UNAVAILABLE', '虚拟机配置或电源状态已变化，暂不能重装');
      }
      await change(stopped, { [stagingSlot]: storage + ':0,import-from=' + source }, { timeoutMs: 21600000, intervalMs: 3000 });
      let prepared = await read();
      const imported = volumeAt(prepared, stagingSlot);
      const owner = imported.slice(storage.length + 1).match(/^(?:(\d+)\/)?vm-(\d+)-disk-\d+(?:\.[\w-]+)?$/);
      if (!imported.startsWith(storage + ':') || !owner || owner[2] !== String(vmid) || (owner[1] && owner[1] !== String(vmid))
        || imported === oldVolume || imported === source || unattached(original, imported)
        || !preparedConfigMatches(prepared)) throw new Error('Unexpected PVE disk import result');
      stagedVolume = imported;
      recoveryDigest = prepared.digest;
      const size = pveDiskSizeGB(prepared[stagingSlot]);
      if (!size) throw new Error('Unable to determine imported PVE disk size');
      if (targetSize && size > targetSize) throw oversized();
      if (targetSize > size) {
        const task = await this.client.resizeDisk(this.nodeName, vmid, stagingSlot, targetSize + 'G', { digest: prepared.digest });
        if (typeof task === 'string' && task.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, task);
        prepared = await read();
      }
      if (!preparedConfigMatches(prepared) || volumeAt(prepared, stagingSlot) !== stagedVolume
        || !(pveDiskSizeGB(prepared[stagingSlot]) >= targetSize)
        || (await this.status(vmid)).status !== 'stopped') {
        throw new Error('PVE disk topology changed during reinstall');
      }
      const settings = parts.filter(part => /^(?!file=|volume=|size=|format=)[^=]+=/.test(part));
      const replacement = [stagedVolume, ...settings].join(',');
      recoveryDigest = prepared.digest;
      await change(prepared, {
        [disk.key]: diskIoLimits ? replacePveDiskIo(replacement, diskIoLimits) : replacement,
        delete: stagingSlot,
        boot: 'order=' + disk.key,
        ciuser: username,
        cipassword: password,
        ...(sshPublicKey && !windows && { sshkeys: encodeSshKeys(sshPublicKey) }),
      });
      const installed = await this.currentConfig(vmid);
      if (!installed.digest || volumeAt(installed, disk.key) !== stagedVolume || installed[stagingSlot]
        || !preservedDataDisksMatch(installed) || pveDataDisks(installed).length !== preservedDataDisks.length + 1
        || (diskIoLimits && !matchesPveDiskIo(installed[disk.key], diskIoLimits))
        || !unattached(installed, oldVolume) || installed.boot !== 'order=' + disk.key) {
        throw new Error('PVE did not confirm the system disk switch');
      }
      recoveryDigest = installed.digest;
      if (wasRunning && (await this.start(vmid)).status !== 'running') throw new Error('Reinstalled PVE VM did not start');

      // The old system disk is now detached as an unused volume. Remove its
      // configuration entry first, then delete the storage volume itself.
      // Keep this after the replacement has started so the rollback path still
      // has the original disk available if the new system cannot boot.
      const cleanupConfig = await read();
      const oldDiskSlot = unattached(cleanupConfig, oldVolume);
      if (!oldDiskSlot || pveDataDisks(cleanupConfig).some(([slot, value]) => slot !== oldDiskSlot && pveDiskParts(value).volume === oldVolume)) {
        throw new Error('PVE did not expose the previous system disk as an unused volume');
      }
      await change(cleanupConfig, { delete: oldDiskSlot });
      const detached = await read();
      if (unattached(detached, oldVolume) || pveDataDisks(detached).some(([, value]) => pveDiskParts(value).volume === oldVolume)) {
        throw new Error('PVE did not detach the previous system disk');
      }
      const deleteTask = await this.client.deleteStorageVolume(this.nodeName, storage, oldVolume);
      if (typeof deleteTask === 'string' && deleteTask.startsWith('UPID:')) {
        await this.client.waitForTask(this.nodeName, deleteTask, { timeoutMs: 600000 });
      }
      oldDiskDeleted = true;
      return { guestOsFamily: family, username, previousSystemDiskDeleted: true };
    } catch (error) {
      // Recover only while the VM is stopped and its disks still match this attempt.
      // An uncertain PVE task may still be running. Keep its volumes for inspection.
      if (!['PVE_TASK_TIMEOUT', 'PVE_TIMEOUT', 'PVE_CONNECT_FAILED', 'PVE_RESPONSE_INTERRUPTED'].includes(error.code)) {
        try {
          if (!oldDiskDeleted && (await this.status(vmid)).status === 'stopped') {
            const failed = await read();
            // Do not undo a concurrent change or an unconfirmed partial switch.
            if (failed.digest !== recoveryDigest) throw error;
            const currentVolume = volumeAt(failed, disk.key);
            if (![oldVolume, stagedVolume].includes(currentVolume) || (failed[stagingSlot] && volumeAt(failed, stagingSlot) !== stagedVolume)) throw error;
            const restore = {};
            const remove = failed[stagingSlot] ? [stagingSlot] : [];
            if (stagedVolume && currentVolume === stagedVolume) {
              if (!unattached(failed, oldVolume)) throw error;
              restore[disk.key] = original[disk.key];
              for (const key of ['boot', 'bootdisk', 'ciuser', 'sshkeys']) {
                if (original[key] !== undefined) restore[key] = original[key];
                else if (failed[key] !== undefined) remove.push(key);
              }
              if (previousPassword) restore.cipassword = previousPassword;
              else if (!original.cipassword && failed.cipassword) remove.push('cipassword');
            }
            if (remove.length) restore.delete = remove.join(',');
            if (Object.keys(restore).length) await change(failed, restore);
            const restored = await read();
            if (volumeAt(restored, disk.key) !== oldVolume || restored[stagingSlot]) throw error;
            if (wasRunning) await this.start(vmid);
            const unused = stagedVolume && unattached(restored, stagedVolume);
            if (unused) {
              const ready = await read();
              if (ready.digest === restored.digest && volumeAt(ready, disk.key) === oldVolume && unattached(ready, stagedVolume) === unused) {
                await change(ready, { delete: unused });
              }
            }
          }
        } catch { /* The original disk is preserved for recovery on the node. */ }
      }
      throw error;
    }
  }

  async rescue(vmid, { mode = 'enter', iso = '', boot = '', cdSlot = '', previousSlotValue = '', plan, requireIdentity = false, autoRestart = true, onPrepared } = {}) {
    const unsafe = message => new PveError(message, { status: 409, code: 'PVE_RESCUE_CONFIG_UNSAFE' });
    const readConfig = async () => {
      const config = await this.config(vmid);
      if (!config || Number(config.template) || config.lock) throw unsafe('当前无法核对虚拟机配置，未修改救援引导');
      return config;
    };
    const config = await readConfig();
    const primary = primaryDisk(config);
    if (!primary.value) throw unsafe('无法确认原系统盘，未修改救援引导');
    const uuid = String(config.smbios1 || '').match(/(?:^|,)uuid=([0-9a-f-]{36})(?:,|$)/i)?.[1] || '';
    if (requireIdentity && !uuid) throw unsafe('无法确认虚拟机身份，请在节点检查 SMBIOS UUID');
    const diskVolume = primary.value.split(',')[0];
    const currentBoot = String(config.boot || '');
    const allowedSlot = /^(?:ide[0-3]|sata[0-5])$/;
    const emptyCd = /^(?:none|cdrom),media=cdrom$/;
    const state = await this.status(vmid);
    if (!['running', 'stopped'].includes(state?.status) || (state.status === 'running' && !autoRestart)) throw unsafe('虚拟机状态不允许切换救援引导');
    let target;
    if (mode === 'enter') {
      const isoVolume = /^([a-z0-9][a-z0-9_.-]*):iso\/[^,\/]+\.iso$/i.exec(iso);
      if (!isoVolume || !(await this.backupContent(isoVolume[1], 'iso')).some(row => row.volid === iso)) {
        throw new PveError('节点存储中没有找到已配置的救援 ISO', { status: 503, code: 'PVE_RESCUE_ISO_MISSING' });
      }
      const slot = ['ide0', 'ide1', 'ide3', 'ide2', 'sata1', 'sata2', 'sata3', 'sata4', 'sata5', 'sata0'].find(key =>
        !config[key] || emptyCd.test(String(config[key])));
      if (!slot) throw unsafe('没有空闲或空载的光驱槽位，未修改虚拟机');
      target = { cdSlot: slot, iso, previousSlotValue: String(config[slot] || ''), previousBoot: currentBoot,
        rescueBoot: `order=${slot};${primary.key}`, uuid, diskVolume };
    } else if (mode === 'exit') {
      // Older records may only restore a tracked slot on which the configured rescue ISO is still mounted.
      target = plan || (cdSlot && boot && iso ? { cdSlot, iso, previousSlotValue, previousBoot: boot,
        rescueBoot: `order=${cdSlot};${primary.key}`, uuid, diskVolume } : null);
      if (!target || !allowedSlot.test(target.cdSlot) || target.uuid !== uuid || target.diskVolume !== diskVolume) {
        throw unsafe('找不到这台虚拟机的救援恢复记录，请在节点手动核对');
      }
      const value = String(config[target.cdSlot] || '');
      const mounted = value.split(',')[0] === target.iso && value.split(',').includes('media=cdrom');
      if (!(mounted || (plan && value === target.previousSlotValue))
        || (!plan && currentBoot !== target.rescueBoot)
        || (target.phase === 'active' && !mounted)
        || (value && !value.split(',').includes('media=cdrom'))) {
        throw unsafe('救援光驱已变化，请在节点核对后恢复原引导');
      }
      if (target.phase === 'active' && currentBoot !== target.rescueBoot) throw unsafe('救援引导已变化，请在节点核对后恢复原引导');
      if (plan && ![target.rescueBoot, target.previousBoot, '', 'order=' + primary.key].includes(currentBoot)) {
        throw unsafe('救援引导已变化，请在节点核对后恢复原引导');
      }
    } else {
      throw unsafe('不支持的救援操作');
    }
    const slot = target.cdSlot;
    const entering = mode === 'enter';
    const slotChange = entering ? { [slot]: `${target.iso},media=cdrom` }
      : target.previousSlotValue ? { [slot]: target.previousSlotValue } : { delete: slot };
    const bootValue = entering ? target.rescueBoot : target.previousBoot;
    await onPrepared?.({ ...target, phase: entering ? 'entering' : 'exiting' });
    if (state.status === 'running') await this.stop(vmid);
    const unchanged = await readConfig();
    if ((config.digest && unchanged.digest !== config.digest)
      || String(unchanged[slot] || '') !== String(config[slot] || '')
      || String(unchanged.boot || '') !== currentBoot) throw unsafe('虚拟机配置已变化，未修改救援引导');
    const apply = async (before, data) => {
      const task = await this.client.configureVm(this.nodeName, vmid, { ...data, ...(before.digest ? { digest: before.digest } : {}) });
      if (typeof task === 'string' && task.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, task);
    };
    // PVE can adjust boot order when a drive is changed; write the final boot order last.
    const expectedSlot = entering ? slotChange[slot] : target.previousSlotValue;
    let afterSlot = unchanged;
    if (String(config[slot] || '') !== expectedSlot) {
      await apply(unchanged, slotChange);
      afterSlot = await readConfig();
    }
    if (String(afterSlot[slot] || '').split(',')[0] !== expectedSlot.split(',')[0]
      || (expectedSlot && !String(afterSlot[slot]).split(',').includes('media=cdrom'))) throw unsafe('节点未确认光驱已按计划变更');
    if (String(afterSlot.boot || '') !== bootValue) {
      await apply(afterSlot, bootValue ? { boot: bootValue } : { delete: 'boot' });
      const verified = await readConfig();
      if (String(verified.boot || '') !== bootValue) throw unsafe('节点未确认引导顺序已按计划变更');
    }
    if (autoRestart) await this.start(vmid);
    return { vmid: String(vmid), mode, ...target, boot: bootValue, restarted: Boolean(autoRestart) };
  }

  async status(vmid) { return this.client.vmStatus(this.nodeName, vmid); }
  async config(vmid) { return this.client.vmConfig(this.nodeName, vmid); }
  async currentConfig(vmid) { return this.client.vmConfig(this.nodeName, vmid, { current: true }); }
  async start(vmid) { const task = await this.client.startVm(this.nodeName, vmid); await this.client.waitForTask(this.nodeName, task); return this.status(vmid); }
  async stop(vmid) { const task = await this.client.stopVm(this.nodeName, vmid); await this.client.waitForTask(this.nodeName, task); return this.status(vmid); }
  async shutdown(vmid) { const task = await this.client.shutdownVm(this.nodeName, vmid); await this.client.waitForTask(this.nodeName, task); return this.status(vmid); }
  async reboot(vmid) {
    try {
      const task = await this.client.rebootVm(this.nodeName, vmid);
      await this.client.waitForTask(this.nodeName, task);
      return this.status(vmid);
    } catch (error) {
      if (error.code !== 'PVE_TASK_FAILED' || !/powerdown failed.*timeout/i.test(error.message)) throw error;
      // Only recover if PVE has already stopped the guest; never force a
      // running guest off in response to a graceful restart request.
      const current = await this.status(vmid).catch(() => null);
      if (current?.status !== 'stopped') {
        throw new PveError('虚拟机未在时限内响应正常重启，未执行强制关机。若刚开机，请等系统启动完成后重试。', { status: 504, code: 'PVE_VM_REBOOT_TIMEOUT' });
      }
      const restarted = await this.start(vmid);
      if (restarted?.status !== 'running') throw error;
      return restarted;
    }
  }
  async confirmVmAbsent(vmid) {
    const available = await this.client.nextVmId(vmid);
    if (String(available) !== String(vmid)) {
      throw new PveError('节点未确认虚拟机编号已释放', { status: 502, code: 'PVE_VM_ABSENCE_UNCONFIRMED' });
    }
  }
  async destroy(vmid, { removeProtection = false } = {}) {
    if (removeProtection) {
      const config = await this.config(vmid);
      if (Number(config.protection)) {
        if (!config.digest) {
          throw new PveError('无法核对虚拟机配置版本，请刷新后重试删除', { status: 409, code: 'PVE_CONFIG_UNVERIFIED' });
        }
        await this.configure(vmid, { digest: config.digest, protection: 0 });
        const updated = await this.config(vmid);
        if (Number(updated.protection)) {
          throw new PveError('PVE 删除保护尚未解除，请核对虚拟机选项后重试', { status: 409, code: 'PVE_VM_PROTECTED' });
        }
      }
    }
    const task = await this.client.deleteVm(this.nodeName, vmid);
    if (typeof task !== 'string' || !task.startsWith('UPID:')) {
      throw new PveError('PVE 删除虚拟机响应无效，未确认删除任务', { status: 502, code: 'PVE_INVALID_RESPONSE' });
    }
    await this.client.waitForTask(this.nodeName, task);
    return { vmid, deleted: true };
  }
  async vnc(vmid) {
    const proxy = await this.client.createVncProxy(this.nodeName, vmid);
    return { ...proxy, node: proxy?.node || this.nodeName, vmid: String(proxy?.vmid || vmid) };
  }
  async serial(vmid) {
    const proxy = await this.client.createTermProxy(this.nodeName, vmid);
    return { ...proxy, node: this.nodeName, vmid: String(proxy?.vmid || vmid) };
  }
  websocketInfo(proxy, options) { return this.client.websocketInfo(proxy, options); }
  async metrics(vmid, timeframe = 'hour') { return this.client.rrdData(this.nodeName, vmid, timeframe); }
  async firewallRules(vmid) { return this.client.firewallRules(this.nodeName, vmid); }
  async setFirewallOptions(vmid, options) { return this.client.updateFirewallOptions(this.nodeName, vmid, options); }
  async addFirewallRule(vmid, rule) { return this.client.addFirewallRule(this.nodeName, vmid, rule); }
  async deleteFirewallRule(vmid, position) { return this.client.deleteFirewallRule(this.nodeName, vmid, position); }
  async listSnapshots(vmid) {
    const rows = await this.client.listSnapshots(this.nodeName, vmid);
    return (Array.isArray(rows) ? rows : []).filter((row) => row.name && row.name !== 'current').map((row) => ({
      name: row.name, description: row.description || '', vmstate: Boolean(row.vmstate), parent: row.parent || '',
      createdAt: row.snaptime ? new Date(Number(row.snaptime) * 1000).toISOString() : '',
    }));
  }

  async createSnapshot(vmid, options = {}) {
    const task = await this.client.createSnapshot(this.nodeName, vmid, options);
    if (typeof task === 'string' && task.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, task, { timeoutMs: 600000 });
    return { vmid: String(vmid), name: options.name, created: true };
  }

  async rollbackSnapshot(vmid, name, { diskIoLimits = null, vmIdentity } = {}) {
    if (diskIoLimits) {
      const snap = await this.client.snapshotConfig(this.nodeName, vmid, name);
      if (!snap || (vmIdentity && !matchesVmIdentity(snap, vmIdentity))) {
        throw new PveError('快照中的虚拟机身份无法核对，未执行回滚', { status: 409, code: 'PVE_SNAPSHOT_IDENTITY_MISMATCH' });
      }
      if (snap.vmstate && !diskIoConfigMatches(snap, diskIoLimits)) {
        throw new PveError('该内存快照会自动恢复运行，且磁盘限速与当前策略不一致。请选择不含内存状态的快照。', { status: 409, code: 'PVE_SNAPSHOT_DISK_IO_CONFLICT' });
      }
    }
    const previous = await this.status(vmid);
    const task = await this.client.rollbackSnapshot(this.nodeName, vmid, name);
    if (typeof task === 'string' && task.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, task, { timeoutMs: 600000 });
    let current = await this.status(vmid);
    if (diskIoLimits) {
      const io = await this.setDiskIoLimits(vmid, diskIoLimits, { vmIdentity });
      if (io.status === 'unconfirmed' || (io.status === 'pending' && current?.status !== 'stopped')) {
        throw new PveError('快照已回滚，但磁盘限速未确认，请核对节点配置', { status: 409, code: 'PVE_DISK_IO_UNCONFIRMED' });
      }
    }
    if (previous?.status === 'running' && current?.status === 'stopped') {
      current = await this.start(vmid);
      if (diskIoLimits && (await this.diskIoStatus(vmid, diskIoLimits)).status !== 'applied') {
        throw new PveError('快照已回滚且实例已启动，但磁盘限速未确认，请核对节点配置', { status: 409, code: 'PVE_DISK_IO_UNCONFIRMED' });
      }
    }
    if (previous?.status === 'running' && current?.status !== 'running') {
      throw new PveError('快照已回滚，但实例未恢复运行，请检查 PVE 状态。', { code: 'PVE_SNAPSHOT_START_FAILED' });
    }
    return { vmid: String(vmid), name, rolledBack: true, status: current?.status };
  }

  async deleteSnapshot(vmid, name) {
    const task = await this.client.deleteSnapshot(this.nodeName, vmid, name);
    if (typeof task === 'string' && task.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, task, { timeoutMs: 600000 });
    return { vmid: String(vmid), name, deleted: true };
  }

  async createBackup(vmid, options = {}) {
    const body = {
      vmid: String(vmid), storage: options.storage || this.storage,
      mode: ['snapshot', 'suspend', 'stop'].includes(options.mode) ? options.mode : 'snapshot',
      compress: ['zstd', 'lzo', 'gzip', '0'].includes(String(options.compression || 'zstd')) ? String(options.compression || 'zstd') : 'zstd',
      'notes-template': options.notesTemplate || 'IDC {{guestname}} {{node}}', remove: 0,
    };
    const task = await this.client.vzdump(this.nodeName, body);
    if (typeof task === 'string' && task.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, task, { timeoutMs: Number(options.timeoutMs || 21600000), intervalMs: 3000 });
    return { vmid: String(vmid), storage: body.storage, upid: task, task: body };
  }

  async backupContent(storage, content = 'backup') {
    const rows = await this.client.storageContent(this.nodeName, storage, content);
    return (Array.isArray(rows) ? rows : []).map((row) => ({
      volid: row.volid || row.volume || '', content: row.content || content, format: row.format || '',
      size: Number(row.size || 0), ctime: Number(row.ctime || 0), vmid: String(row.vmid || ''),
      notes: row.notes || '', verification: row.verification || null,
    }));
  }

  async listIsoStorages() {
    const [rows, configs] = await Promise.all([
      this.client.storage(this.nodeName),
      this.client.storageConfigs().catch(() => []),
    ]);
    const configById = new Map((configs || []).map(row => [row.storage, row]));
    return rows.filter(row => String(row.content || '').split(',').includes('iso')).map(row => {
      const config = configById.get(row.storage);
      const flags = [row.shared, config?.shared];
      const inherentlyShared = ['nfs', 'cifs', 'cephfs', 'glusterfs'].includes(config?.type || row.type);
      const shared = inherentlyShared || flags.some(flag => [1, '1', true].includes(flag))
        ? true
        : flags.some(flag => [0, '0', false].includes(flag)) || config?.type === 'dir' ? false : null;
      return { ...row, shared };
    });
  }

  async deleteIsoVolume(storage, volid) {
    return this.deleteBackupVolume(storage, volid);
  }

  async deleteBackupVolume(storage, volid) {
    const task = await this.client.deleteStorageVolume(this.nodeName, storage, volid);
    if (typeof task === 'string' && task.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, task, { timeoutMs: 600000 });
    return { storage, volid, deleted: true };
  }

  async restoreBackup(options = {}) {
    if (!options.archive) throw new PveError('恢复备份需要 archive 存储卷', { status: 400, code: 'PVE_ARCHIVE_REQUIRED' });
    const body = {
      vmid: String(options.vmid || await this.nextVmId()), archive: options.archive, storage: options.storage || this.storage,
      force: options.force === false ? 0 : 1, unique: options.unique ? 1 : 0, name: options.name || undefined, start: options.start ? 1 : 0,
    };
    const task = await this.client.restoreVm(this.nodeName, body);
    if (typeof task === 'string' && task.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, task, { timeoutMs: Number(options.timeoutMs || 21600000), intervalMs: 3000 });
    return { vmid: body.vmid, archive: body.archive, restored: true };
  }

  async nodeHostStatus({ live = false } = {}) {
    const [status, version, updates, services, storage] = await Promise.all([
      this.client.nodeStatus(this.nodeName),
      live ? Promise.resolve(null) : this.client.nodeVersion(this.nodeName).catch(() => null),
      live ? Promise.resolve([]) : this.client.aptUpdates(this.nodeName).catch(() => []),
      live ? Promise.resolve([]) : this.client.nodeServices(this.nodeName).catch(() => []),
      this.client.storage(this.nodeName).catch(() => null),
    ]);
    const storageUnavailable = !Array.isArray(storage) || storage.some(row => typeof row?.storage !== 'string');
    const storageList = (storageUnavailable ? [] : storage).map((row) => ({
      storage: row.storage,
      type: row.type,
      content: row.content || '',
      active: Boolean(row.active),
      total: nodeMetricNumber(row.total),
      used: nodeMetricNumber(row.used),
      avail: nodeMetricNumber(row.avail),
    }));
    return {
      node: this.nodeName,
      status,
      version,
      updates: Array.isArray(updates) ? updates : [],
      services: Array.isArray(services) ? services : [],
      storage: storageList,
      ...(storageUnavailable && { storageUnavailable }),
    };
  }
  async nodeNetworkStatus(bandwidth = {}) {
    const [networks, rrd] = await Promise.all([
      this.client.nodeNetwork(this.nodeName),
      this.client.nodeRrdData(this.nodeName, 'hour'),
    ]);
    return pveNodeNetwork(networks, rrd, bandwidth);
  }
  async nodePower(command) {
    if (!['reboot', 'shutdown'].includes(command)) throw new PveError('不支持的节点电源命令', { status: 400, code: 'NODE_POWER_INVALID' });
    return this.client.nodePower(this.nodeName, command);
  }
  async refreshAptUpdates() {
    const task = await this.client.aptUpdate(this.nodeName);
    if (typeof task === 'string' && task.startsWith('UPID:')) await this.client.waitForTask(this.nodeName, task, { timeoutMs: 180000 });
    return this.client.aptUpdates(this.nodeName).catch(() => []);
  }
  async listNodeStorages() {
    const rows = await this.client.storage(this.nodeName);
    if (!Array.isArray(rows)) throw new PveError('节点存储状态响应无效', { status: 502, code: 'PVE_STORAGE_RESPONSE_INVALID' });
    return rows;
  }
  async listStorageConfigs() { return this.client.storageConfigs(); }
  async registerStorage(config = {}) { return this.client.createStorage(config); }
  async updateStorageConfig(storage, config = {}) { return this.client.updateStorage(storage, config); }}



