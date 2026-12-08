import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createNodeNetworkMonitor, networkInterfaceTotals, PHYSICAL_NETWORK_SCRIPT } from '../src/node-network-metrics.mjs';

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
    assert.equal(options.deadlineMs, 4500);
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
  assert.deepEqual(offline, { status: 'unavailable', interfaces: [{ name: 'eno1', link: 'unknown', rxMbps: null, txMbps: null }] });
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
