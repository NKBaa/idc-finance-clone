import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createNodeNetworkMonitor, networkFailureReason, networkInterfaceTotals, nodeBandwidthSummary, PHYSICAL_NETWORK_SCRIPT } from '../src/node-network-metrics.mjs';

const makeNode = (id) => ({ id, driverType: 'pve', pve: { nodeName: id }, ssh: { enabled: true } });
const nic = (name, ifindex, rx, tx, carrier = '1') => ({ name, ifindex, rx: String(rx), tx: String(tx), carrier });

test('Linux collector counts physical ports including bond members but excludes virtual devices', (t) => {
  const interpreter = ['python3', 'python'].find(command => spawnSync(command, ['-c', 'import sys; sys.exit(0)'], { timeout: 5000 }).status === 0);
  if (!interpreter) return t.skip('Python 3 is required to exercise the collector');
  const checks = String.raw`
from tempfile import TemporaryDirectory

def iface(directory, name, hardware=True, kind='1'):
    port = directory / name
    counters = port / 'statistics'
    counters.mkdir(parents=True)
    (port / 'type').write_text(kind)
    (counters / 'rx_bytes').write_text('9007199254740995')
    (counters / 'tx_bytes').write_text('100')
    if hardware:
        (port / 'device').mkdir()
    return port

with TemporaryDirectory() as temp:
    root = Path(temp)
    net = root / 'net'
    (iface(net, 'eno1') / 'bonding_slave').mkdir()
    (iface(net, 'eno2') / 'carrier').write_text('0')
    (iface(net, 'ens3v0') / 'device' / 'physfn').mkdir()
    (iface(net, 'pf0vf1') / 'phys_port_name').write_text('pf0vf1')
    iface(net, 'lo', kind='772')
    for virtual in ('vmbr0', 'bond0', 'eno1.20', 'tap100i0', 'veth0'):
        iface(net, virtual, hardware=False)
    ports = physical_ports(net)
    assert [port['name'] for port in ports] == ['eno1', 'eno2'], ports
    assert ports[0]['rx'] == '9007199254740995'
    assert ports[1]['carrier'] == '0'
    virtual = root / 'devices' / 'virtual' / 'net'
    iface(virtual, 'virt0')
    assert physical_ports(virtual) == []
`;
  const result = spawnSync(interpreter, ['-'], { input: PHYSICAL_NETWORK_SCRIPT.replace('if __name__ == "__main__":', 'if False:') + checks, encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test('physical rates use independent node and interface counters, including 64-bit counters', async () => {
  let atMs = 1000;
  let bootId = 'boot-a';
  const base = 9_007_199_254_740_998n;
  let rows = [nic('eno1', '2', base, 20), nic('enp3s0', '3', 10, 20), nic('lo', '1', 10, 20)];
  const readNetwork = createNodeNetworkMonitor({ clock: () => atMs, sshRunner: async (_credentials, command, options) => {
    assert.equal(command, 'python3 -');
    assert.match(options.input, /statistics/);
    assert.equal(options.deadlineMs, 12000);
    return { stdout: 'diagnostic\nIDC_PHYSICAL_NET ' + JSON.stringify({ hostname: 'pve-test', atMs, bootId, interfaces: rows }) };
  } });
  const node = makeNode('pve-test');
  const getRates = async (target = node) => (await readNetwork(target)).interfaces.map(({ name, rxMbps, txMbps }) => [name, rxMbps, txMbps]);
  assert.deepEqual(await getRates(), [['eno1', null, null], ['enp3s0', null, null]]);
  atMs += 2000;
  rows = [nic('eno1', '2', base + 1_000_000n, 500_020), nic('enp3s0', '3', 20_010, 30_020)];
  assert.deepEqual(await getRates(), [['eno1', 4, 2], ['enp3s0', 0.08, 0.12]]);
  assert.deepEqual(await getRates({ ...node, id: 'another-node' }), [['eno1', null, null], ['enp3s0', null, null]]);
  atMs += 2000;
  rows = [nic('eno1', '2', 10, 510_020), nic('enp3s0', '3', 30_010, 40_020, '0')];
  assert.deepEqual(await getRates(), [['eno1', null, 0.04], ['enp3s0', null, null]]);
  atMs += 2000;
  rows = [nic('eno1', '4', 100_010, 610_020), nic('enp3s0', '3', 40_010, 50_020)];
  assert.deepEqual(await getRates(), [['eno1', null, null], ['enp3s0', null, null]]);
  bootId = 'boot-b';
  atMs += 2000;
  assert.deepEqual(await getRates(), [['eno1', null, null], ['enp3s0', null, null]]);
});

test('node totals preserve small rates and distinguish missing counters from the first sample', async () => {
  let atMs = 0;
  const node = makeNode('pve-rates');
  const read = createNodeNetworkMonitor({ clock: () => atMs, sshRunner: async () => {
    const interfaces = ['eno1', 'eno2'].map((name, i) => nic(name, String(i + 2), atMs / 2, atMs / 2));
    if (atMs >= 20000) interfaces[1].rx = interfaces[1].tx = null;
    if (atMs >= 30000) interfaces[0].rx = interfaces[0].tx = null;
    return { stdout: 'IDC_PHYSICAL_NET ' + JSON.stringify({ hostname: node.id, atMs, bootId: 'boot', interfaces }) };
  } });
  const summary = async () => nodeBandwidthSummary(await read(node));
  assert.deepEqual(await summary(), { status: 'waiting' });
  atMs = 10000;
  assert.deepEqual(await summary(), { status: 'ok', rxMbps: 0.008, txMbps: 0.008, totalInMbps: null, totalMbps: null });
  atMs = 20000;
  assert.deepEqual(await summary(), {
    status: 'partial', rxPartial: true, txPartial: true, rxMbps: 0.004, txMbps: 0.004, totalInMbps: null, totalMbps: null,
  });
  atMs = 30000;
  assert.deepEqual(await summary(), { status: 'unavailable' });
});

test('physical monitor coalesces polling, reports offline, and starts a new sample after reconnecting', async () => {
  let clock = 0;
  let host = 'pve-ssh';
  let reads = 0;
  let fail = false;
  const readNetwork = createNodeNetworkMonitor({ clock: () => clock, sshRunner: async () => {
    reads++;
    await Promise.resolve();
    if (fail) throw new Error('test SSH error');
    return { stdout: 'IDC_PHYSICAL_NET ' + JSON.stringify({ hostname: host, atMs: clock, bootId: 'boot', interfaces: [nic('eno1', '2', clock, clock)] }) };
  } });
  const node = makeNode('pve-ssh');
  assert.equal((await readNetwork({ ...node, ssh: { enabled: false } })).status, 'ssh_disabled');
  await Promise.all([readNetwork(node), readNetwork(node), readNetwork(node)]);
  assert.equal(reads, 1);
  clock += 2000;
  fail = true;
  const offline = await readNetwork(node);
  assert.deepEqual(offline, { status: 'unavailable', reason: 'unknown', interfaces: [{ name: 'eno1', link: 'unknown', rxMbps: null, txMbps: null }] });
  await readNetwork(node);
  assert.equal(reads, 2);
  clock += 8000;
  fail = false;
  assert.equal((await readNetwork(node)).interfaces[0].rxMbps, null);
  clock += 2000;
  host = 'wrong-host';
  assert.deepEqual(await readNetwork(node), { status: 'host_mismatch', interfaces: [] });
});

test('legacy totals only apply to one interface without any explicit per-port setting', () => {
  const legacy = { totalMbps: 1000, totalInMbps: 800 };
  assert.deepEqual(networkInterfaceTotals(legacy, ['eno1'], 'eno1'), legacy);
  assert.deepEqual(networkInterfaceTotals(legacy, ['eno1', 'eno2'], 'eno1'), { totalMbps: null, totalInMbps: null });
  const explicit = { ...legacy, interfaces: { eno1: { totalMbps: null, totalInMbps: null } } };
  assert.deepEqual(networkInterfaceTotals(explicit, ['eno1'], 'eno1'), { totalMbps: null, totalInMbps: null });
  assert.deepEqual(networkInterfaceTotals(explicit, ['eno2'], 'eno2'), { totalMbps: null, totalInMbps: null });
});

test('a failed physical network sample records why it failed', async (t) => {
  const reasons = [
    [{ code: 'SSH_HOST_KEY_REQUIRED' }, 'host_key_missing'],
    [{ code: 'HOST_DENIED', message: 'Host denied' }, 'host_key_rejected'],
    [{ code: 'SSH_CONNECT_FAILED', message: 'Host denied (verification failed)' }, 'host_key_rejected'],
    [{ code: 'SSH_PASSWORD_MISSING' }, 'auth_missing'],
    [{ level: 'client-authentication', message: 'All configured authentication methods failed' }, 'auth_failed'],
    [{ code: 'SSH_COMMAND_TIMEOUT' }, 'timeout'],
    [{ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 10.0.0.2:22' }, 'unreachable'],
    [{ code: 'SSH_COMMAND_FAILED', stderr: '/bin/sh: 1: python3: not found' }, 'python_missing'],
    [{ message: 'something else' }, 'unknown'],
  ];
  for (const [error, reason] of reasons) assert.equal(networkFailureReason(error), reason, JSON.stringify(error));
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  t.after(() => { console.warn = warn; });
  const readNetwork = createNodeNetworkMonitor({ sshRunner: async () => { throw { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' }; } });
  const result = await readNetwork(makeNode('pve-ssh'));
  console.warn = warn;
  assert.equal(result.status, 'unavailable');
  assert.equal(result.reason, 'unreachable');
  assert.ok(warnings.some(line => line.includes('pve-ssh') && line.includes('ECONNREFUSED')), 'the cause is logged for troubleshooting');
});
