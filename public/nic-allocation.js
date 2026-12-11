// 网卡限速与套餐带宽的校验规则。前端弹窗和后端接口共用这一份实现，避免两边的规则各写一遍。
// 套餐带宽是整台实例的总额，PVE 只能逐块网卡限速，所以各网卡限额之和不得超过套餐值。
// 比较前统一按千分之一 Mbps 取整，避免浮点误差让「刚好等于套餐」的分配被拒绝。
export const NIC_BANDWIDTH_MAX_MBPS = 1000000;
export const NIC_BANDWIDTH_DIGITS = 3;

export function nicBandwidthTotal(allocation) {
  return Object.values(allocation || {}).reduce((sum, value) => sum + Math.round(Number(value) * 1000), 0);
}

// requirePositive：受套餐约束时不允许把某块网卡设为不限速（0），否则一块不限速的网卡就能绕过套餐上限。
// 返回空字符串表示通过，否则返回错误代码，由调用方换成自己的提示文案。
export function nicAllocationProblem(allocation, totalMbps, { requirePositive = false } = {}) {
  const values = Object.values(allocation || {});
  if (!values.length) return 'NIC_ALLOCATION_EMPTY';
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > NIC_BANDWIDTH_MAX_MBPS
      || Number(value.toFixed(NIC_BANDWIDTH_DIGITS)) !== value) return 'NIC_BANDWIDTH_INVALID';
    if (requirePositive && value <= 0) return 'NIC_BANDWIDTH_UNLIMITED';
  }
  if (nicBandwidthTotal(allocation) > Math.round(Number(totalMbps) * 1000)) return 'NIC_BANDWIDTH_EXCEEDS_PLAN';
  return '';
}
export const nicAllocationMessages = {
  NIC_ALLOCATION_EMPTY: '虚拟机没有可设置带宽的网卡',
  NIC_BANDWIDTH_INVALID: '带宽上限须为 0–1000000 Mbps，最多三位小数',
  NIC_BANDWIDTH_UNLIMITED: '受套餐带宽限制的网卡必须设置大于 0 的限速',
  NIC_BANDWIDTH_EXCEEDS_PLAN: '各网卡带宽之和不能超过套餐上限',
};
