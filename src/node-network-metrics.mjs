import { runSshCommand } from './node-ssh.mjs';
import { nodeSshCredentials } from './node-management.mjs';

export const isNetworkInterfaceName = (name) => typeof name === 'string'
  && /^[A-Za-z0-9_.-]{1,15}$/.test(name) && !['.', '..'].includes(name);
const snapshotPrefix = 'IDC_PHYSICAL_NET ';
const MAX_GAP_MS = 60_000;

// Read hardware-backed network ports only; do not aggregate logical devices or
// count SR-IOV virtual functions / switchdev representors as separate wires.
export const PHYSICAL_NETWORK_SCRIPT = String.raw`
import json
import re
import socket
import time
from pathlib import Path

def read(path):
    try:
        return path.read_text(encoding="ascii").strip()
    except (OSError, UnicodeError):
        return None

def physical_ports(net_dir):
    rows = []
    for path in sorted(net_dir.iterdir()):
        device = path / "device"
        if (read(path / "type") != "1" or not device.exists()
            or "/devices/virtual/" in path.resolve().as_posix()
            or (device / "physfn").exists()
            or re.search(r"(?:vf|sf)[0-9]+$", read(path / "phys_port_name") or "")):
            continue
        rows.append({
            "name": path.name,
            "ifindex": read(path / "ifindex"),
            "carrier": read(path / "carrier"),
            "operstate": read(path / "operstate"),
            "rx": read(path / "statistics" / "rx_bytes"),
            "tx": read(path / "statistics" / "tx_bytes"),
        })
    return rows

if __name__ == "__main__":
    print("IDC_PHYSICAL_NET " + json.dumps({
        "hostname": socket.gethostname().split(".")[0],
        "bootId": read(Path("/proc/sys/kernel/random/boot_id")),
        "atMs": time.monotonic_ns() // 1_000_000,
        "interfaces": physical_ports(Path("/sys/class/net")),
    }, separators=(",", ":")))
`;

const linkState = (row) => row.operstate === 'down' || row.operstate === 'lowerlayerdown' || row.carrier === '0' ? 'down'
  : row.carrier === '1' || row.operstate === 'up' ? 'up' : 'unknown';
const uint = (value) => typeof value === 'string' && /^\d{1,20}$/.test(value) ? BigInt(value) : null;

function parseSnapshot(stdout) {
  const line = String(stdout).split(/\r?\n/).filter((row) => row.startsWith(snapshotPrefix)).at(-1);
  const sample = JSON.parse(line?.slice(snapshotPrefix.length) || 'null');
  if (!sample || !Array.isArray(sample.interfaces) || !sample.hostname || !sample.bootId
    || !Number.isSafeInteger(sample.atMs) || sample.atMs < 0) throw new Error('Invalid physical network sample');
  const interfaces = new Map();
  for (const row of sample.interfaces) {
    if (!isNetworkInterfaceName(row?.name) || row.name === 'lo') continue;
    interfaces.set(row.name, {
      ifindex: row.ifindex, link: linkState(row), rx: uint(row.rx), tx: uint(row.tx),
    });
  }
  return { ...sample, interfaces };
}

function withRates(sample, previous) {
  const elapsed = sample.atMs - (previous?.atMs ?? sample.atMs);
  const comparable = sample.bootId === previous?.bootId && elapsed >= 500 && elapsed <= MAX_GAP_MS;
  const rate = (bytes, before) => bytes != null && before != null && bytes >= before
    ? Number(bytes - before) * 8 / (elapsed * 1000) : null;
  const interfaces = Array.from(sample.interfaces, ([name, current]) => {
    const old = previous?.interfaces.get(name);
    const valid = comparable && old?.ifindex && old.ifindex === current.ifindex && old.link !== 'down' && current.link !== 'down';
    return {
      name, link: current.link,
      rxMbps: valid ? rate(current.rx, old.rx) : null,
      txMbps: valid ? rate(current.tx, old.tx) : null,
    };
  });
  return { interfaces, waitingForSample: !comparable };
}

// Keep per-host sample windows independent across node edits/recreation.
export function nodeNetworkIdentity(node) {
  const ssh = node.ssh || {};
  return JSON.stringify([node.id, node.createdAt, node.driverType, node.pve?.endpoint, node.pve?.nodeName,
    ssh.enabled, ssh.host, ssh.port, ssh.username, ssh.authType, ssh.hostKeyFingerprint, node.sshAuthEnc]);
}

export function networkInterfaceTotals(bandwidth = {}, interfaceNames, name) {
  const saved = bandwidth.interfaces || {};
  if (Object.hasOwn(saved, name)) return {
    totalMbps: saved[name]?.totalMbps ?? null,
    totalInMbps: saved[name]?.totalInMbps ?? null,
  };
  if (interfaceNames.length === 1 && Object.keys(saved).length === 0) {
    return { totalMbps: bandwidth.totalMbps ?? null, totalInMbps: bandwidth.totalInMbps ?? null };
  }
  return { totalMbps: null, totalInMbps: null };
}

export function nodeBandwidthSummary({ status, interfaces, waitingForSample }, bandwidth) {
  if (!interfaces.length || status === 'unavailable') return { status };
  const names = interfaces.map(port => port.name);
  const ports = interfaces.filter(port => port.link !== 'down').map(port => ({
    ...port, ...networkInterfaceTotals(bandwidth, names, port.name),
  }));
  if (!ports.length) return { status: 'disconnected' };
  if (waitingForSample) return { status: 'waiting' };

  const sum = values => values.reduce((total, value) => total + value, 0);
  const rx = ports.map(port => port.rxMbps).filter(Number.isFinite);
  const tx = ports.map(port => port.txMbps).filter(Number.isFinite);
  if (!rx.length && !tx.length) return { status: 'unavailable' };
  const rxPartial = rx.length !== ports.length;
  const txPartial = tx.length !== ports.length;
  // A subtotal cannot be compared with the capacity of all ports.
  const capacity = values => values.every(Number.isFinite) ? sum(values) : null;
  return {
    status: rxPartial || txPartial ? 'partial' : status,
    ...(rxPartial && { rxPartial }),
    ...(txPartial && { txPartial }),
    rxMbps: rx.length ? sum(rx) : null,
    txMbps: tx.length ? sum(tx) : null,
    totalInMbps: rxPartial ? null : capacity(ports.map(port => port.totalInMbps ?? port.totalMbps)),
    totalMbps: txPartial ? null : capacity(ports.map(port => port.totalMbps)),
  };
}

// SSH 连接和命令执行抛出的错误带 code；Python 自身报错时命令以非零退出码结束。
export const networkFailureReason = (error) => {
  if (error?.code === 'SSH_HOST_KEY_REQUIRED') return 'host_key_missing';
  // 指纹不匹配时 ssh2 报固定的 Host denied，共用连接函数会给它补上 code，所以这里按消息识别。
  if (error?.code === 'HOST_DENIED' || error?.code === 'SSH_HOST_KEY_REJECTED' || /^Host denied \(verification failed\)/.test(error?.message || '')) return 'host_key_rejected';
  if (error?.code === 'SSH_PASSWORD_MISSING' || error?.code === 'SSH_KEY_MISSING') return 'auth_missing';
  if (error?.level === 'client-authentication' || /authentication|All configured authentication methods failed/i.test(error?.message || '')) return 'auth_failed';
  if (error?.code === 'SSH_COMMAND_TIMEOUT') return 'timeout';
  if (/timed out|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ECONNRESET/i.test(error?.message || '')) return 'unreachable';
  if (/python3: (?:command )?not found|No such file or directory/i.test(error?.stderr || error?.message || '')) return 'python_missing';
  return 'unknown';
};
export function createNodeNetworkMonitor({ sshRunner = runSshCommand, clock = Date.now } = {}) {
  const cache = new Map();
  return async function readNodeNetwork(node, vault) {
    if (node.driverType === 'mock') return {
      status: 'simulated',
      interfaces: [
        { name: 'eno1', link: 'up', rxMbps: 4.2, txMbps: 12.5 },
        { name: 'eno2', link: 'up', rxMbps: 1.8, txMbps: 2.4 },
      ],
    };
    if (node.driverType !== 'pve') return { status: 'unsupported', interfaces: [] };
    if (!node.ssh?.enabled) {
      cache.delete(node.id);
      return { status: 'ssh_disabled', interfaces: [] };
    }

    const now = clock();
    for (const [id, entry] of cache) {
      if (!entry.pending && now - entry.usedAt > MAX_GAP_MS * 5) cache.delete(id);
    }
    const identity = nodeNetworkIdentity(node);
    let entry = cache.get(node.id);
    if (!entry || entry.identity !== identity) {
      entry = { identity, previous: null, result: null, pending: null, retryAt: 0 };
      cache.set(node.id, entry);
    }
    entry.usedAt = now;
    if (entry.pending) return entry.pending;
    if (now < entry.retryAt) return entry.result;

    entry.pending = (async () => {
      try {
        const { stdout } = await sshRunner(nodeSshCredentials(node, vault), 'python3 -', {
          input: PHYSICAL_NETWORK_SCRIPT, timeoutMs: 10000, deadlineMs: 12000,
        });
        const sample = parseSnapshot(stdout);
        if (sample.hostname.toLowerCase() !== (node.pve?.nodeName || 'pve').split('.')[0].toLowerCase()) {
          entry.previous = null;
          return entry.result = { status: 'host_mismatch', interfaces: [] };
        }
        const { interfaces, waitingForSample } = withRates(sample, entry.previous);
        entry.previous = sample;
        return entry.result = {
          status: interfaces.length ? 'ok' : 'no_interfaces', interfaces, waitingForSample, sampledAt: new Date(clock()).toISOString(),
        };
      } catch (error) {
        entry.previous = null;
        // 保留失败类别，界面据此给出对应的处理方法；日志里带上具体原因便于排查。
        console.warn('[node-network]', node.id, error.code || error.message);
        return entry.result = {
          status: 'unavailable',
          reason: networkFailureReason(error),
          interfaces: (entry.result?.interfaces || []).map(({ name }) => ({ name, link: 'unknown', rxMbps: null, txMbps: null })),
        };
      }
    })();
    try {
      return await entry.pending;
    } finally {
      entry.pending = null;
      entry.retryAt = clock() + (entry.result?.status === 'ok' ? 1000 : 8000);
    }
  };
}

export const readNodeNetwork = createNodeNetworkMonitor();
