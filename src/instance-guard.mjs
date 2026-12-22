const serviceStatuses = new Set(['active', 'running', 'stopped']);
const conflict = (code, message) => Object.assign(new Error(message), { status: 409, code });

export function requireLiveInstance(instance) {
  if (!instance || !serviceStatuses.has(instance.status) || instance.lifecycleAction) {
    throw conflict('INSTANCE_NOT_OPERABLE', '实例尚未交付、已停用或正在执行生命周期任务');
  }
  return instance;
}

export function vmIdentityDescription(identity) {
  return 'idc-instance:' + identity;
}
export function appendVmIdentity(config, description) {
  const current = String(config?.description || '').split(/\r?\n/).filter(line => line && !/^idc-(?:instance|infrastructure):/.test(line));
  return [...current, description].join('\n');
}

export function matchesVmIdentity(config, identity) {
  return Boolean(config && !Number(config.template) && String(config.description || '').split(/\r?\n/).includes(vmIdentityDescription(identity)));
}

function isMissingVmError(error, binding, driver) {
  if (error?.code === 'VM_NOT_FOUND' && error.status === 404) return true;
  if (![404, 500].includes(error?.status) || error.code !== 'PVE_HTTP_ERROR') return false;
  const node = driver.nodeName || binding.node;
  if (!node || !binding.vmid) return false;
  const file = 'nodes/' + node + '/qemu-server/' + binding.vmid + '.conf';
  const message = String(error.message || '').trim();
  return message === "Configuration file '" + file + "' does not exist"
    || message === "Configuration file '" + file + "' does not exist.";
}

export function sameVmBinding(one, two) {
  return Boolean(one?.pve?.vmid && two?.pve?.vmid && String(one.pve.vmid) === String(two.pve.vmid)
    && (one.pve.nodeId || one.node || one.pve.node) === (two.pve.nodeId || two.node || two.pve.node)
    && (one.pve.identity || '') === (two.pve.identity || ''));
}

export async function verifyVmBinding(db, instance, driver, { allowMissing = false, current = false } = {}) {
  const binding = instance.pve;
  if (!binding?.vmid) return false;
  const nodeKey = binding.nodeId || instance.node || binding.node;
  const agrees = (row) => {
    if (String(row.pve?.vmid) !== String(binding.vmid)) return false;
    const otherKey = row.pve.nodeId || row.node || row.pve.node;
    if (nodeKey === otherKey) return true;
    return (!binding.nodeId || !row.pve.nodeId) && binding.node && binding.node === row.pve.node;
  };
  if ((db.instances || []).some(row => row.id !== instance.id && row.status !== 'deleted' && agrees(row))
      || (db.infraVms || []).some(row => String(row.vmid) === String(binding.vmid) && (row.nodeId === nodeKey || (!binding.nodeId && binding.node && row.pveNode === binding.node)))) {
    throw conflict('VM_BINDING_CONFLICT', '节点虚拟机编号已与另一台实例或基础设施关联');
  }
  if (!driver) return true;
  const readConfig = current ? driver.currentConfig : driver.config;
  if (!binding.identity && !current && typeof readConfig !== 'function') return true;
  if (typeof readConfig !== 'function') throw conflict('VM_IDENTITY_UNVERIFIABLE', '节点驱动无法核验虚拟机身份');
  let config;
  try { config = await readConfig.call(driver, binding.vmid); }
  catch (error) {
    if (allowMissing && isMissingVmError(error, binding, driver)) return false;
    throw error;
  }
  if (!config || Number(config.template) || (binding.identity && !matchesVmIdentity(config, binding.identity))) {
    throw conflict('VM_IDENTITY_MISMATCH', '节点上的虚拟机身份已变化，请在管理中心核对实例绑定');
  }
  if (!binding.identity && /^idc-(?:instance|infrastructure):/m.test(String(config.description || ''))) {
    throw conflict('VM_IDENTITY_MISMATCH', '节点虚拟机已属于另一条平台记录');
  }
  return config;
}
