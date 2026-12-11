import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { appSource } from './app-source.mjs';

const addresses = appSource.slice(appSource.indexOf('  const networkNics = item.networkNics'), appSource.indexOf('  const imageLabel = item.provisionMode'));
const detail = appSource.slice(appSource.indexOf('  const rawIpv4Prefix'), appSource.indexOf('  const sysDiskType'));
const renderNetworkFields = vm.runInNewContext(`(item) => { ${addresses}${detail} return { v4Rows, v6Rows, networkModeLabel, nicRows, ipDisplay }; }`, {
  e: value => String(value ?? ''),
  t: value => value,
});

test('dedicated IPv4 with a second IPv6 NIC is not mislabeled as NAT', () => {
  const fields = renderNetworkFields({
    networkMode: 'dedicated', dualNic: true, bridge: 'vmbr0', bridge1: 'vmbr1',
    ipv4: '38.147.105.185', ipv6: '2602:294:0:bc05::2',
    networkProfile: { prefix: 28 },
    networkNics: [
      { slot: 'net0', bridge: 'vmbr0', purpose: 'public', ip: '38.147.105.185' },
      { slot: 'net1', bridge: 'vmbr1', purpose: 'public', publicIpv6: true, ipv6: '2602:294:0:bc05::2' },
    ],
  });
  assert.equal(fields.networkModeLabel, '独立公网 IPv4 + IPv6 · 多网卡');
  assert.doesNotMatch(fields.nicRows, /NAT|vmbr[01]/);
  assert.match(fields.nicRows, /<td>net0<\/td>\s*<td>公网<\/td>\s*<td>38\.147\.105\.185<\/td>/);
  assert.match(fields.nicRows, /<td>net1<\/td>\s*<td>公网<\/td>\s*<td>2602:294:0:bc05::2<\/td>/);
  assert.match(fields.v4Rows, /255\.255\.255\.240 \/28/);
});

test('NAT with IPv6 displays each NIC purpose without bridge names', () => {
  const fields = renderNetworkFields({
    networkMode: 'nat', dualNic: true, bridge: 'vmbr0', bridge1: 'vmbr1',
    ipv4: '10.0.0.2', ipv6: '2602:294::2', networkProfile: { prefix: 24 },
    networkNics: [
      { slot: 'net0', bridge: 'vmbr0', purpose: 'nat', ip: '10.0.0.2' },
      { slot: 'net1', bridge: 'vmbr1', purpose: 'public', publicIpv6: true, ipv6: '2602:294::2' },
    ],
  });
  assert.equal(fields.networkModeLabel, '双网卡 (NAT IPv4 + IPv6)');
  assert.doesNotMatch(fields.nicRows, /vmbr[01]/);
  assert.match(fields.nicRows, /<td>net0<\/td>\s*<td>NAT IPv4<\/td>/);
  assert.match(fields.nicRows, /<td>net1<\/td>\s*<td>公网<\/td>/);
  assert.match(fields.v4Rows, /255\.255\.255\.0 \/24/);
});

test('IPv6-only and dual-stack with a private NIC display distinct network modes', () => {
  const ipv6 = '2602:294::2';
  const ipv6Only = renderNetworkFields({ networkMode: 'dedicated', ip: ipv6, ipv6 });
  assert.equal(ipv6Only.networkModeLabel, '独立公网 IPv6');
  assert.equal(ipv6Only.ipDisplay, ipv6);
  assert.doesNotMatch(ipv6Only.v4Rows, /2602:294/);
  const shared = renderNetworkFields({ networkMode: 'dedicated', dualNic: true, networkNics: [
    { slot: 'net0', bridge: 'vmbr0', purpose: 'public', ip: '38.147.105.185', ipv6, publicIpv6: true },
    { slot: 'net1', bridge: 'vmbr0', purpose: 'private', ip: '10.0.0.2', ipv6: 'fd00::2' },
  ] });
  assert.equal(shared.networkModeLabel, '独立公网 IPv4 + IPv6 + 内网通信');
  assert.match(shared.nicRows, /内网通信/);
  assert.doesNotMatch(shared.v6Rows, /fd00/);
});

test('unknown or invalid network prefixes are not displayed as a fabricated mask', () => {
  for (const prefix of [undefined, 'n/a', 33]) {
    const fields = renderNetworkFields({ networkMode: 'dedicated', ipv4: '192.0.2.3', networkProfile: { prefix } });
    assert.match(fields.v4Rows, /<td>—<\/td>/);
  }
});
