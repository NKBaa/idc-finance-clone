import { vmIdentityDescription } from '../instance-guard.mjs';

export class MockDriver {
  static capabilities = Object.freeze({
    provision: true, power: true, console: true, snapshot: true, firewall: true,
    resetPassword: true, resizeDisk: true, rescue: true, reinstall: true, metrics: true, traffic: true,
    backup: true, snapshotManage: true,
  });

  constructor(options = {}) {
    this.nodeId = options.nodeId || 'mock';
    this.machines = new Map(options.machines || []);
    this.snapshots = new Map(options.snapshots || []);
    this.backups = new Map(options.backups || []);
    this.storageConfigs = new Map(options.storageConfigs || []);
    this.sequence = Number(options.startId || 100);
    this.backupSequence = Number(options.startBackupId || 1);
  }

  safeInfo() { return { nodeId: this.nodeId, driver: 'mock', endpoint: '', authType: 'none', tlsVerify: false }; }
  async testConnection() { return { ok: true, nodeCount: 1, nodeId: this.nodeId }; }
  async discover() {
    return {
      node: this.nodeId,
      status: { cpuinfo: { cpus: 8 }, memory: { total: 16 * 1024 ** 3 } },
      networks: [
        { iface: 'vmbr0', type: 'bridge', active: true, address: '192.0.2.10', cidr: '192.0.2.10/24', bridgePorts: 'eno1', comments: '公网桥接', vlanAware: false },
        { iface: 'vmbr1', type: 'bridge', active: true, address: '192.168.100.1', cidr: '192.168.100.1/24', bridgePorts: '', comments: 'NAT 内网桥接', vlanAware: true },
      ],
      storage: [
        { storage: 'local-lvm', type: 'lvmthin', content: 'images,rootdir', active: true, total: 500 * 1024 ** 3, used: 50 * 1024 ** 3, avail: 450 * 1024 ** 3 },
        { storage: 'local', type: 'dir', content: 'iso,vztmpl,backup,snippets', active: true, total: 100 * 1024 ** 3, used: 10 * 1024 ** 3, avail: 90 * 1024 ** 3 },
      ],
    };
  }
  async listVms() { return [...this.machines.values()].map((vm) => ({ ...vm })); }
  async nextVmId() { while (this.machines.has(String(this.sequence))) this.sequence += 1; return String(this.sequence); }
  async create(options = {}) {
    const vmid = String(options.vmid || await this.nextVmId());
    const vm = { node: this.nodeId, vmid, name: options.name || `mock-${vmid}`, status: 'stopped', cpus: options.cores || 1, maxmem: (options.memoryMB || 1024) * 1024 ** 2, maxdisk: (options.diskGB || 10) * 1024 ** 3, template: false, options: { ...options } };
    if (this.machines.has(vmid)) throw Object.assign(new Error('mock VM already exists'), { status: 409 });
    if (options.vmIdentity) vm.description = vmIdentityDescription(options.vmIdentity);
    this.machines.set(vmid, vm);
    return { ...vm, dataDiskSlot: options.dataDiskGB ? 'scsi1' : '' };
  }
  async config(vmid) {
    const vm = this.machines.get(String(vmid));
    if (!vm) throw Object.assign(new Error('mock VM not found'), { status: 404, code: 'VM_NOT_FOUND' });
    const { options, ...config } = vm;
    return config;
  }
  async configure(vmid, patch) {
    const vm = this.machines.get(String(vmid));
    if (!vm) throw Object.assign(new Error('mock VM not found'), { status: 404 });
    const { delete: deleted, ...values } = patch;
    for (const key of String(deleted || '').split(',').filter(Boolean)) delete vm[key];
    Object.assign(vm, values);
    return {};
  }
  async status(vmid) { return { ...(this.machines.get(String(vmid)) || {}) }; }
  async start(vmid) { const vm = this.machines.get(String(vmid)); if (!vm) throw new Error('mock VM not found'); vm.status = 'running'; return { ...vm }; }
  async stop(vmid) { const vm = this.machines.get(String(vmid)); if (!vm) throw new Error('mock VM not found'); vm.status = 'stopped'; return { ...vm }; }
  async shutdown(vmid) { return this.stop(vmid); }
  async reboot(vmid) { const vm = this.machines.get(String(vmid)); if (!vm) throw new Error('mock VM not found'); vm.status = 'running'; return { ...vm }; }
  async destroy(vmid) { this.machines.delete(String(vmid)); this.snapshots.delete(String(vmid)); return { vmid, deleted: true }; }
  async resizeOrAttachDataDisk(vmid, { targetSizeGB } = {}) {
    const vm = this.machines.get(String(vmid));
    if (!vm) throw new Error('mock VM not found');
    const prev = Number(vm.options?.dataDiskGB || 0);
    const sizeGB = Number(targetSizeGB);
    if (!Number.isInteger(sizeGB) || sizeGB <= prev) throw new Error('invalid data disk size');
    vm.options = { ...(vm.options || {}), dataDiskGB: sizeGB };
    return { vmid: String(vmid), sizeGB, disk: 'scsi1', action: prev > 0 ? 'resized' : 'attached' };
  }
  async reinstall(vmid, options = {}) {
    const existing = this.machines.get(String(vmid));
    const preservedDataDiskGB = Number(existing?.options?.dataDiskGB || 0);
    await this.destroy(vmid);
    return this.create({ ...options, ...(preservedDataDiskGB > 0 ? { dataDiskGB: preservedDataDiskGB } : {}), vmid: String(vmid) });
  }
  async vnc(vmid) { return { node: this.nodeId, vmid, ticket: 'mock-ticket', port: 5900 }; }
  async serial(vmid) { return { node: this.nodeId, vmid, ticket: 'mock-serial-ticket', port: 5901 }; }
  async metrics() { return []; }
  async firewallRules() { return []; }
  async addFirewallRule() { return { ok: true }; }
  async deleteFirewallRule() { return { ok: true }; }

  async listSnapshots(vmid) {
    return [...(this.snapshots.get(String(vmid)) || []).values()].map((row) => ({ ...row }));
  }
  async createSnapshot(vmid, options = {}) {
    const list = this.snapshots.get(String(vmid)) || new Map();
    const row = { name: options.name, description: options.description || '', vmstate: Boolean(options.vmstate), createdAt: new Date().toISOString() };
    list.set(row.name, row);
    this.snapshots.set(String(vmid), list);
    return { vmid: String(vmid), name: row.name, created: true };
  }
  async rollbackSnapshot(vmid, name) {
    if (!(this.snapshots.get(String(vmid)) || new Map()).has(name)) throw new Error('mock snapshot not found');
    return { vmid: String(vmid), name, rolledBack: true };
  }
  async deleteSnapshot(vmid, name) {
    const list = this.snapshots.get(String(vmid)) || new Map();
    list.delete(name);
    return { vmid: String(vmid), name, deleted: true };
  }

  async createBackup(vmid, options = {}) {
    const id = this.backupSequence++;
    const storage = options.storage || 'local';
    const volid = `${storage}:backup/vzdump-qemu-${vmid}-${id}.vma.${options.compression || 'zstd'}`;
    const row = { volid, storage, vmid: String(vmid), size: 16 * 1024 * 1024, ctime: Math.floor(Date.now() / 1000), notes: '', format: options.compression || 'zstd' };
    this.backups.set(volid, row);
    return { vmid: String(vmid), storage, volid, upid: `UPID:mock:${id}`, task: { storage } };
  }
  async backupContent(storage) {
    return [...this.backups.values()].filter((row) => !storage || row.storage === storage).map((row) => ({ ...row }));
  }
  async deleteBackupVolume(storage, volid) {
    this.backups.delete(volid);
    return { storage, volid, deleted: true };
  }
  async restoreBackup(options = {}) {
    return { vmid: String(options.vmid || await this.nextVmId()), archive: options.archive, restored: true };
  }
  async nodeHostStatus() { return { node: this.nodeId, status: { uptime: 3600, cpu: 0.05, loadavg: ['0.15', '0.12', '0.10'], cpuinfo: { cpus: 8, sockets: 1, model: 'Mock EPYC 7763', mhz: '2450.0' }, memory: { total: 16 * 1024 ** 3, used: 4 * 1024 ** 3 }, rootfs: { total: 100 * 1024 ** 3, used: 20 * 1024 ** 3 }, kversion: 'mock-pve', pveversion: 'pve-manager/9.0-mock' }, version: { version: '9.0', release: '9.0-mock' }, updates: [], services: [{ name: 'pveproxy', state: 'running' }, { name: 'pvedaemon', state: 'running' }], storage: [{ storage: 'local-lvm', type: 'lvmthin', content: 'images,rootdir', active: true, total: 500 * 1024 ** 3, used: 100 * 1024 ** 3, avail: 400 * 1024 ** 3 }] }; }
  async nodePower(command) { return { node: this.nodeId, command, accepted: true }; }
  async refreshAptUpdates() { return []; }
  async listNodeStorages() {
    const { storage } = await this.discover();
    return [...new Map([...storage.map(row => [row.storage, row]), ...this.storageConfigs]).values()]
      .map(row => ({ active: !row.disable, ...row }));
  }
  async listStorageConfigs() { return [...this.storageConfigs.values()]; }
  async registerStorage(config = {}) {
    const { username, password, ...row } = { content: 'backup', ...config };
    this.storageConfigs.set(row.storage, row);
    return row;
  }
  async updateStorageConfig(storage, config = {}) {
    const { username, password, ...row } = { ...(this.storageConfigs.get(storage) || { storage }), ...config };
    this.storageConfigs.set(storage, row);
    return row;
  }
}
