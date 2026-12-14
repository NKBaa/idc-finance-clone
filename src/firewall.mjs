import { now } from './store.mjs';

function pveRule(rule, position) {
  const action = rule.action === 'deny' ? 'DROP' : 'ACCEPT';
  const type = rule.direction === 'out' ? 'out' : 'in';
  const proto = ['tcp', 'udp', 'icmp'].includes(rule.protocol) ? rule.protocol : '';
  const port = String(rule.port || '').replace(/\s+/g, '').replaceAll('-', ':');
  const source = String(rule.source || '').trim();
  const address = source && !['any', '*'].includes(source);
  return {
    type,
    action,
    enable: 1,
    comment: `IDC security group rule ${position + 1}`,
    ...(proto && { proto }),
    ...(port && ['tcp', 'udp'].includes(proto) && { dport: port }),
    ...(address && type === 'in' && { source }),
    ...(address && type === 'out' && { dest: source }),
  };
}

export function mapSecurityRules(rules = []) {
  return rules.map((rule, index) => pveRule(rule, index));
}

export async function clearManagedFirewallRules(driver, vmid) {
  const current = await driver.firewallRules(vmid);
  if (!Array.isArray(current)) throw new Error('无法核对节点上的防火墙规则');
  const positions = current
    .filter((rule) => /^IDC security group rule \d+$/.test(rule.comment || ''))
    .map((rule) => Number(rule.pos)).filter(Number.isInteger).sort((a, b) => b - a);
  for (const position of positions) await driver.deleteFirewallRule(vmid, position);
  return current.length - positions.length;
}

export async function applyPveSecurityGroup(driver, vmid, group, { preserveNicSettings = false } = {}) {
  const rules = mapSecurityRules(group.rules || []);
  if (!preserveNicSettings && typeof driver.ensureNicFirewall === 'function') await driver.ensureNicFirewall(vmid);
  const first = await clearManagedFirewallRules(driver, vmid);
  for (const [pos, rule] of rules.entries()) await driver.addFirewallRule(vmid, { ...rule, pos: first + pos });
  await driver.setFirewallOptions(vmid, { enable: 1 });
  return {
    firewallSyncStatus: 'synced', firewallSyncedAt: now(), firewallSyncError: '',
    firewallRuleCount: rules.length, firewallRulesHash: JSON.stringify(rules),
  };
}

export async function syncInstanceFirewall(store, instanceId, driver, node = null) {
  const state = store.read();
  const instance = state.instances.find((row) => row.id === instanceId);
  if (!instance?.pve?.vmid) throw new Error('实例没有 PVE 虚拟机');
  const group = (state.groups || []).find((row) => row.id === instance.securityGroupId && row.userId === instance.userId);
  let applied;
  try {
    if (!group) throw new Error('安全组不存在或与实例归属不一致');
    applied = await applyPveSecurityGroup(driver, instance.pve.vmid, group);
  } catch {
    const message = group ? '节点未确认安全组规则已全部生效，可以重试同步' : '安全组不存在或与实例归属不一致，请重新绑定';
    store.write(db => {
      const row = db.instances.find(item => item.id === instanceId);
      if (row?.securityGroupId === instance.securityGroupId && row.userId === instance.userId) {
        Object.assign(row, { firewallSyncStatus: 'failed', firewallSyncError: message, updatedAt: now() });
      }
    });
    await store.persist?.();
    throw Object.assign(new Error(message), { status: group ? 502 : 409, code: group ? 'FIREWALL_SYNC_FAILED' : 'FIREWALL_GROUP_MISMATCH' });
  }
  store.write((db) => {
    const row = db.instances.find((item) => item.id === instanceId);
    if (!row) return;
    Object.assign(row, applied, { updatedAt: now() });
  });
  return { instanceId, nodeId: node?.id || null, rules: applied.firewallRuleCount };
}
