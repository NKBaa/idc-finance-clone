import { now } from './store.mjs';

const NODE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const BRIDGE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/;
const TYPES = new Set(['linux-bridge', 'vlan-aware', 'ovs-bridge', 'sdn']);
const text = (value, fallback = '') => value === undefined || value === null ? fallback : String(value).trim();

export function normalizeNetworkBinding(input = {}, existing = null) {
  const nodeId = text(input.nodeId ?? existing?.nodeId);
  if (!NODE.test(nodeId)) throw new Error('节点编号无效');
  const bridge = (value, label) => {
    const result = text(value);
    if (result && !BRIDGE.test(result)) throw new Error(`${label}格式不正确`);
    return result;
  };
  const type = (value, fallback) => TYPES.has(text(value, fallback)) ? text(value, fallback) : fallback;
  const vlan = (value) => {
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > 4094) throw new Error('VLAN ID 需为 1-4094');
    return number;
  };
  const dedicatedBridge = bridge(input.dedicatedBridge ?? existing?.dedicatedBridge, '公网网桥');
  const natBridge = bridge(input.natBridge ?? existing?.natBridge, 'NAT 网桥');
  const ipv6Bridge = bridge(input.ipv6Bridge ?? existing?.ipv6Bridge, 'IPv6 公网网桥');
  if (!dedicatedBridge && !natBridge && !ipv6Bridge) throw new Error('公网网桥和 NAT 网桥至少填写一项');
  return {
    nodeId,
    dedicatedBridge,
    dedicatedType: type(input.dedicatedType ?? existing?.dedicatedType, 'linux-bridge'),
    dedicatedVlanTag: dedicatedBridge ? vlan(input.dedicatedVlanTag ?? existing?.dedicatedVlanTag) : null,
    natBridge,
    natType: type(input.natType ?? existing?.natType, 'linux-bridge'),
    natVlanTag: natBridge ? vlan(input.natVlanTag ?? existing?.natVlanTag) : null,
    ipv6Bridge,
    ipv6Type: type(input.ipv6Type ?? existing?.ipv6Type, 'linux-bridge'),
    ipv6VlanTag: ipv6Bridge ? vlan(input.ipv6VlanTag ?? existing?.ipv6VlanTag) : null,
    ipv6Mode: ['pool', 'slaac', 'none'].includes(text(input.ipv6Mode ?? existing?.ipv6Mode, 'pool')) ? text(input.ipv6Mode ?? existing?.ipv6Mode, 'pool') : 'pool',
    updatedAt: now(),
  };
}

export function resolveNodeNetwork(state, nodeId, mode = 'nat') {
  const node = (state.computeNodes || []).find((row) => row.id === nodeId);
  const binding = (state.nodeNetworkBindings || []).find((row) => row.nodeId === nodeId);
  const prefix = mode === 'dedicated' ? 'dedicated' : 'nat';
  const bridge = binding?.[`${prefix}Bridge`] || node?.pve?.bridge || 'vmbr0';
  const ipv6Bridge = binding?.ipv6Bridge || binding?.dedicatedBridge || '';
  const ipv6VlanTag = binding?.ipv6Bridge ? (binding?.ipv6VlanTag ?? null) : (binding?.dedicatedBridge ? (binding?.dedicatedVlanTag ?? null) : null);
  const ipv6Type = binding?.ipv6Bridge ? (binding?.ipv6Type || 'linux-bridge') : (binding?.dedicatedType || 'linux-bridge');
  const ipv6Mode = binding?.ipv6Mode || (ipv6Bridge ? 'pool' : 'none');
  return {
    bridge,
    vlanTag: binding?.[`${prefix}VlanTag`] ?? null,
    type: binding?.[`${prefix}Type`] || 'linux-bridge',
    source: binding ? 'binding' : 'node-default',
    ipv6Bridge,
    ipv6VlanTag,
    ipv6Type,
    ipv6Mode,
  };
}
