import { nicBandwidthLimits, readPveNicBandwidth } from './disk-io.mjs';
import { pveBandwidthNicSlots, pveNicBandwidthPatch } from './compute/pve-driver.mjs';

export const EXHAUSTED_TRAFFIC_MBPS = 5;

export function trafficExhausted(instance) {
  const limit = Number(instance.trafficLimitBytes ?? Number(instance.product?.traffic || 0) * 1024 ** 3);
  return limit > 0 && Number(instance.trafficUsedBytes || 0) >= limit;
}

function savedTrafficNicAllocation(instance, slots) {
  const saved = instance?.trafficBandwidthRestore || instance?.nicBandwidthAllocation;
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)
    || Object.keys(saved).length !== slots.length || !slots.every(slot => Object.hasOwn(saved, slot))) return null;
  const rates = Object.fromEntries(slots.map(slot => [slot, Number(saved[slot])]));
  return Object.values(rates).every(rate => Number.isFinite(rate) && rate >= 0) ? rates : null;
}

// Keep the purchased plan and the saved per-NIC allocation intact. Only the
// rates sent to PVE are reduced; internal NICs are excluded by the caller.
export function trafficNicLimits(instance, slots, allocation, plan = instance.product?.bandwidth) {
  const saved = instance.nicBandwidthAllocation || instance.trafficBandwidthRestore;
  const normal = allocation || (Number(plan || 0) === Number(instance.product?.bandwidth || 0)
    && savedTrafficNicAllocation(instance, slots)) || nicBandwidthLimits(plan, slots, saved);
  if (!trafficExhausted(instance)) return normal;
  const total = Object.values(normal).reduce((sum, rate) => sum + Number(rate), 0);
  if (slots.every(slot => normal[slot] > 0) && total <= EXHAUSTED_TRAFFIC_MBPS) return normal;
  if (slots.every(slot => normal[slot] > 0) && Number.isFinite(total) && total > 0) {
    const available = EXHAUSTED_TRAFFIC_MBPS * 1000 - slots.length;
    const units = slots.map(slot => 1 + Math.floor(normal[slot] / total * available));
    units[units.length - 1] += EXHAUSTED_TRAFFIC_MBPS * 1000 - units.reduce((sum, value) => sum + value, 0);
    return Object.fromEntries(slots.map((slot, index) => [slot, units[index] / 1000]));
  }
  return nicBandwidthLimits(EXHAUSTED_TRAFFIC_MBPS, slots);
}

// Save the normal rates before a temporary cap or a restore can overwrite them.
export async function captureTrafficBandwidth(store, instance, config) {
  if (!trafficExhausted(instance) || instance.trafficBandwidthRestore) return;
  const slots = pveBandwidthNicSlots(config);
  store.write(db => {
    db.instances.find(row => row.id === instance.id).trafficBandwidthRestore =
      savedTrafficNicAllocation(instance, slots) || Object.fromEntries(slots.map(slot => [slot, readPveNicBandwidth(config[slot])]));
  });
  await store.persist?.();
}

export async function applyTrafficBandwidth(store, instance, driver, config) {
  const slots = pveBandwidthNicSlots(config);
  if (!slots.length || typeof driver.configure !== 'function') throw new Error('节点不支持流量超额限速');
  await captureTrafficBandwidth(store, instance, config);
  const latest = store.read().instances.find(row => row.id === instance.id);
  const patch = pveNicBandwidthPatch(config, trafficNicLimits(latest, slots));
  if (Object.keys(patch).length) await driver.configure(instance.pve.vmid, { ...patch, ...(config.digest ? { digest: config.digest } : {}) });
}
