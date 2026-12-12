import assert from 'node:assert/strict';
import test from 'node:test';
import { createNatMapping, natPortInUse, natRulesOverlap, removeNatMapping, sameNatRouter } from '../src/nat-service.mjs';
import { createTestStore } from './test-store.mjs';

test('NAT port conflicts include overlapping ranges and combined protocols', () => {
  const range = { publicPort: 20000, publicPortEnd: 20200, protocol: 'tcp+udp' };
  for (const protocol of ['tcp', 'udp', 'tcp+udp']) {
    assert.equal(natPortInUse(range, 20000, protocol), true);
    assert.equal(natPortInUse(range, 20200, protocol), true);
    assert.equal(natPortInUse(range, 20201, protocol), false);
    assert.equal(natRulesOverlap(range, { publicPort: 19900, publicPortEnd: 20001, protocol }), true);
    assert.equal(natRulesOverlap(range, { publicPort: 20100, publicPortEnd: 20300, protocol }), true);
  }
  assert.equal(natRulesOverlap({ ...range, protocol: 'tcp' }, { ...range, protocol: 'udp' }), false);
});

test('router identity distinguishes separate SSH proxies and mock routers', () => {
  const node = { id: 'first', ikuai: { endpoint: 'http://192.168.9.1', mode: 'v4' } };
  const other = { ...node, id: 'second' };
  assert.equal(sameNatRouter(node, other), true);
  assert.equal(sameNatRouter(node, { ...other, ikuai: { ...other.ikuai, mode: 'mock' } }), false);
  assert.equal(sameNatRouter(node, { ...other, ikuai: { ...other.ikuai, endpoint: 'http://192.168.10.1' } }), false);
  const proxied = { ...node, ikuai: { ...node.ikuai, proxyViaSsh: true }, ssh: { host: 'pve-a', port: 22 } };
  assert.equal(sameNatRouter(proxied, { ...proxied, id: 'second' }), true);
  assert.equal(sameNatRouter(proxied, { ...proxied, id: 'second', ssh: { host: 'pve-b', port: 22 } }), false);
  assert.equal(sameNatRouter(proxied, other), false);
});

test('NAT allocation reserves ranges across nodes sharing a router', async () => {
  const store = await createTestStore();
  const node = { id: 'first', ikuai: { mode: 'v4', endpoint: 'http://192.168.9.1',
    wanInterface: 'wan1', publicHost: '203.0.113.10', portRanges: '20000-20003' } };
  const instance = { id: 1, userId: 1, ip: '192.168.9.200', networkMode: 'nat', maxNatRules: 0 };
  store.write(db => {
    db.computeNodes.push(node, { ...structuredClone(node), id: 'second' });
    db.natRules.push({ id: 'range', nodeId: 'second', wanInterface: 'wan1', publicPort: 20000,
      publicPortEnd: 20002, protocol: 'tcp+udp', status: 'active' });
  });
  const created = [];
  const client = { addDnat: async rule => { created.push(rule); return { id: created.length }; } };
  for (const protocol of ['tcp', 'udp']) {
    await assert.rejects(createNatMapping(store, () => client, node, instance, { publicPort: 20001, protocol }),
      { code: 'NAT_PORT_CONFLICT' });
  }
  assert.equal(created.length, 0);
  const rule = await createNatMapping(store, () => client, node, instance);
  assert.equal(rule.publicPort, 20003);
  assert.equal(created.length, 1);
  const otherWan = { ...node, ikuai: { ...node.ikuai, wanInterface: 'wan2' } };
  const second = await createNatMapping(store, () => client, otherWan, instance);
  assert.equal(second.publicPort, 20000);
});

test('combined NAT allocation skips either occupied protocol, counts once, and deletes remotely', async () => {
  const store = await createTestStore();
  const node = { id: 'combined', ikuai: { mode: 'v4', endpoint: 'http://192.168.9.1',
    wanInterface: 'wan1', publicHost: '203.0.113.10', portRanges: '20000-20003' } };
  const instance = { id: 1, userId: 1, ip: '192.168.9.200', networkMode: 'nat', maxNatRules: 1 };
  store.write(db => {
    db.computeNodes.push(node);
    for (const [protocol, publicPort] of [['tcp', 20000], ['udp', 20001]]) {
      db.natRules.push({ id: protocol, nodeId: node.id, wanInterface: 'wan1', publicPort, protocol });
    }
  });
  let remote;
  const client = {
    addDnat: async rule => {
      assert.equal(rule.protocol, 'tcp+udp');
      remote = { ...rule, protocol: 'TCP/UDP', id: 42 };
      return { id: 42 };
    },
    getDnatRules: async () => remote ? [remote] : [],
    deleteDnat: async id => { assert.equal(id, 42); remote = null; },
  };
  for (const publicPort of [20000, 20001]) {
    await assert.rejects(createNatMapping(store, () => client, node, instance, { publicPort, protocol: 'tcp+udp' }),
      { code: 'NAT_PORT_CONFLICT' });
  }
  await assert.rejects(createNatMapping(store, () => client, node, instance, { protocol: 'icmp' }),
    { code: 'NAT_RULE_INVALID', status: 400 });
  const rule = await createNatMapping(store, () => client, node, instance, { privatePort: 8080, protocol: 'tcp+udp' });
  assert.equal(rule.protocol, 'tcp+udp');
  assert.equal(rule.publicPort, 20002);
  assert.equal(rule.privatePort, 8080);
  assert.equal(store.read().natRules.filter(row => row.instanceId === instance.id).length, 1);
  await assert.rejects(createNatMapping(store, () => client, node, instance, { protocol: 'udp' }), { code: 'NAT_LIMIT_REACHED' });
  await removeNatMapping(store, () => client, rule);
  assert.equal(remote, null);
  assert.equal(store.read().natRules.some(row => row.id === rule.id), false);
});
