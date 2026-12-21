import { networkInterfaceTotals } from '../node-network-metrics.mjs';

const number = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

const physicalInterface = (row) => row && typeof row.iface === 'string'
  && row.iface && String(row.type || '').toLowerCase() === 'eth';

function latestRrdSample(rows) {
  if (!Array.isArray(rows)) return null;
  return rows
    .filter(row => number(row?.netin) != null || number(row?.netout) != null)
    .sort((a, b) => number(a?.time) - number(b?.time))
    .at(-1) || null;
}

/**
 * PVE exposes node traffic as aggregate netin/netout counters in node RRD data.
 * Keep the physical interface inventory from /nodes/{node}/network so the
 * control panel can still show link state and per-interface capacity settings.
 */
export function pveNodeNetwork(networkRows, rrdRows, bandwidth = {}) {
  const rows = (Array.isArray(networkRows) ? networkRows : []).filter(physicalInterface);
  const names = rows.map(row => row.iface);
  const sample = latestRrdSample(rrdRows);
  const rxMbps = rows.length && sample ? number(sample.netin) == null ? null : number(sample.netin) * 8 / 1_000_000 : null;
  const txMbps = rows.length && sample ? number(sample.netout) == null ? null : number(sample.netout) * 8 / 1_000_000 : null;
  const capacities = rows.map(row => networkInterfaceTotals(bandwidth, names, row.iface));
  const sumCapacity = (key) => {
    const values = capacities.map(row => row[key] ?? row.totalMbps).filter(Number.isFinite);
    return values.length === capacities.length ? values.reduce((sum, value) => sum + value, 0) : null;
  };
  const status = !rows.length ? 'no_interfaces' : sample && (rxMbps != null || txMbps != null) ? 'ok' : 'waiting';
  const sampledAt = number(sample?.time) != null && number(sample.time) > 0
    ? new Date(number(sample.time) * 1000).toISOString() : undefined;
  const interfaces = rows.map(row => ({
    name: row.iface,
    link: row.active ? 'up' : 'down',
    ...(rows.length === 1 ? { rxMbps, txMbps } : {}),
    ...networkInterfaceTotals(bandwidth, names, row.iface),
  }));
  return {
    status,
    source: 'pve',
    interfaces,
    ...(rxMbps != null && { rxMbps }),
    ...(txMbps != null && { txMbps }),
    ...(rxMbps != null && { totalInMbps: sumCapacity('totalInMbps') }),
    ...(txMbps != null && { totalMbps: sumCapacity('totalMbps') }),
    ...(sampledAt && { sampledAt }),
  };
}
