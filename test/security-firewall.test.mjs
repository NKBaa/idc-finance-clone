import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTestStore } from './test-store.mjs';
import { clearManagedFirewallRules, mapSecurityRules, syncInstanceFirewall } from '../src/firewall.mjs';

test('security groups map to PVE firewall rules and replace old rules', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-firewall-'));
  const store = await createTestStore();
  try {
    store.write((db) => {
      db.groups.push({ id: 1, userId: 1, name: 'web', rules: [
        { direction: 'in', protocol: 'tcp', port: '22,80', source: '0.0.0.0/0', action: 'allow' },
        { direction: 'out', protocol: 'udp', port: '53', source: '1.1.1.1/32', action: 'deny' },
      ] });
      db.instances.push({ id: 1, userId: 1, securityGroupId: 1, pve: { vmid: '106' }, createdAt: new Date().toISOString() });
    });
    const mapped = mapSecurityRules(store.read().groups[0].rules);
    assert.deepEqual(mapped[0], { type: 'in', action: 'ACCEPT', enable: 1, comment: 'IDC security group rule 1', proto: 'tcp', dport: '22,80', source: '0.0.0.0/0' });
    assert.equal(mapped[1].dest, '1.1.1.1/32');
    assert.equal(mapped[1].action, 'DROP');
    const calls = [];
    const driver = {
      ensureNicFirewall: async vmid => calls.push(['nic-firewall', vmid]),
      setFirewallOptions: async (vmid, options) => calls.push(['options', vmid, options]),
      firewallRules: async () => [{ pos: 0, comment: 'manual PVE rule' }, { pos: 1, comment: 'IDC security group rule 1' }, { pos: 2, comment: 'IDC security group rule 2' }],
      deleteFirewallRule: async (vmid, pos) => calls.push(['delete', vmid, pos]),
      addFirewallRule: async (vmid, rule) => calls.push(['add', vmid, rule]),
    };
    const result = await syncInstanceFirewall(store, 1, driver);
    assert.equal(result.rules, 2);
    assert.deepEqual(calls.filter((call) => call[0] === 'delete').map((call) => call[2]), [2, 1]);
    assert.equal(calls.filter((call) => call[0] === 'add').length, 2);
    assert.equal(store.read().instances[0].firewallSyncStatus, 'synced');
    assert.equal(store.read().instances[0].firewallRuleCount, 2);
    assert.deepEqual(calls[0], ['nic-firewall', '106']);
    assert.deepEqual(calls.at(-1), ['options', '106', { enable: 1 }]);
    assert.deepEqual(calls.filter(call => call[0] === 'add').map(call => call[2].pos), [1, 2]);
    calls.length = 0;
    await clearManagedFirewallRules(driver, '106');
    assert.deepEqual(calls, [['delete', '106', 2], ['delete', '106', 1]]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('PVE rules keep the address family and use the PVE port range format', () => {
  const [all, range] = mapSecurityRules([
    { direction: 'in', protocol: 'all', source: '::/0', action: 'allow' },
    { direction: 'in', protocol: 'tcp', port: '80-90', source: 'any', action: 'allow' },
  ]);
  assert.equal('proto' in all, false);
  assert.equal('dport' in all, false);
  assert.equal(all.source, '::/0');
  assert.equal(range.dport, '80:90');
});
