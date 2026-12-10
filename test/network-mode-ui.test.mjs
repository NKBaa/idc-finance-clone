import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { appSource } from './app-source.mjs';

const start = appSource.indexOf('  const isDedicated = item.networkMode');
const end = appSource.indexOf('  const sysDiskType', start);
assert.ok(start >= 0 && end > start, 'network detail labels and IPv4 subnet rendering should stay together');
const renderNetworkFields = vm.runInNewContext(`(item) => { ${appSource.slice(start, end)}; return { ipv4Prefix, ipv4Mask, v4Rows, networkModeLabel, networkBridgeBadges }; }`, {
  e: value => String(value ?? ''),
  t: value => value,
});

test('dedicated IPv4 with a second IPv6 NIC is not mislabeled as NAT', () => {
  const fields = renderNetworkFields({
    networkMode: 'dedicated', dualNic: true, bridge: 'vmbr0', bridge1: 'vmbr1',
    ipv4: '38.147.105.185', ipv6: '2602:294:0:bc05::2',
    networkProfile: { prefix: 28 },
  });
  assert.equal(fields.networkModeLabel, '独立公网双网卡 (IPv4 + IPv6)');
  assert.doesNotMatch(fields.networkBridgeBadges, /NAT/);
  assert.match(fields.networkBridgeBadges, /vmbr0/);
  assert.match(fields.networkBridgeBadges, /vmbr1/);
  assert.match(fields.v4Rows, /255\.255\.255\.240 \/28/);
});

test('NAT with IPv6 keeps its NAT mode label and correct bridge labels', () => {
  const fields = renderNetworkFields({
    networkMode: 'nat', dualNic: true, bridge: 'vmbr0', bridge1: 'vmbr1',
    ipv4: '10.0.0.2', ipv6: '2602:294::2', networkProfile: { prefix: 24 },
  });
  assert.equal(fields.networkModeLabel, '双网卡 (NAT + IPv6)');
  assert.match(fields.networkBridgeBadges, /NAT: vmbr0/);
  assert.match(fields.networkBridgeBadges, /IPv6 公网: vmbr1/);
  assert.match(fields.v4Rows, /255\.255\.255\.0 \/24/);
});

test('unknown or invalid network prefixes are not displayed as a fabricated mask', () => {
  for (const prefix of [undefined, 'n/a', 33]) {
    const fields = renderNetworkFields({ networkMode: 'dedicated', ipv4: '192.0.2.3', networkProfile: { prefix } });
    assert.match(fields.v4Rows, /<td>—<\/td>/);
  }
});
