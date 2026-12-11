import assert from 'node:assert/strict';
import test from 'node:test';
import { migrateResourceSettings } from '../src/resource-settings-migration.mjs';
import { addRow } from '../src/store.mjs';
import { createTestStore, persistedPayload } from './test-store.mjs';

test('legacy quotas and prices are migrated once without replacing explicit overrides', async () => {
  const store = await createTestStore();
  store.write(db => {
    addRow(db, 'computeNodes', { name: 'node', maxNatRulesPerInstance: 4, backup: { maxSnapshotsPerInstance: 0 } });
    addRow(db, 'products', { kind: 'cloud', maxNatRules: 7, maxSnapshots: null, maxBackups: 2, upgradeUnitPrices: { cpu: 120 } });
    addRow(db, 'instances', { kind: 'cloud', status: 'active', productId: 999, product: { kind: 'cloud' }, maxNatRules: 3 });
    addRow(db, 'instances', { kind: 'cloud', status: 'deleted', productId: 999, product: { kind: 'cloud' } });
  });
  const env = {
    GLOBAL_MAX_NAT_RULES_PER_INSTANCE: '9',
    GLOBAL_MAX_SNAPSHOTS_PER_INSTANCE: '6',
    GLOBAL_MAX_BACKUPS_PER_INSTANCE: '5',
    GLOBAL_UPGRADE_CPU_UNIT_PRICE_YUAN: '5.25',
    GLOBAL_UPGRADE_MEMORY_UNIT_PRICE_CENTS: '301',
  };
  await migrateResourceSettings(store, env);
  const state = store.read();
  assert.equal(state.computeNodes[0].maxNatRulesPerInstance, 4);
  assert.equal(state.computeNodes[0].backup.maxSnapshotsPerInstance, 0);
  assert.equal(state.computeNodes[0].backup.maxBackupsPerInstance, 5);
  const product = state.products[0];
  assert.equal(product.maxNatRules, 7);
  assert.equal(product.maxSnapshots, null);
  assert.equal(product.maxBackups, 2);
  assert.equal(product.upgradeUnitPrices.cpu, 120);
  assert.equal(product.upgradeUnitPrices.memory, 301);
  const instance = state.instances.find(row => row.status === 'active');
  assert.equal(instance.maxNatRules, 3);
  assert.equal(instance.maxSnapshots, 6);
  assert.equal(instance.maxBackups, 5);
  assert.equal(instance.product.upgradeUnitPrices.cpu, 525);
  assert.equal(state.instances.find(row => row.status === 'deleted').maxNatRules, undefined);
  const serialized = JSON.stringify(state);
  assert.equal(await persistedPayload(store), serialized);
  await migrateResourceSettings(store, { GLOBAL_MAX_NAT_RULES_PER_INSTANCE: '99' });
  assert.equal(JSON.stringify(store.read()), serialized);
});
