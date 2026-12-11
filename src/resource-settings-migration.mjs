import { LEGACY_QUOTAS, LEGACY_UPGRADE_PRICES } from './config-center.mjs';
import { resolveInstanceNode } from './node-management.mjs';
import { priceEnvStrict, upgradeUnitPrice } from './pricing.mjs';
import { isLegacyUpstreamProduct } from './refunds.mjs';

export async function migrateResourceSettings(store, env = process.env) {
  if (store.read().settings.resourceSettingsMigrated) return;
  const prices = Object.fromEntries(Object.entries(LEGACY_UPGRADE_PRICES).map(([field, [key, fallback]]) => {
    try { return [field, priceEnvStrict(env, key, fallback)]; }
    catch { return [field, null]; }
  }));
  const limits = Object.fromEntries(Object.entries(LEGACY_QUOTAS).map(([field, [key, fallback]]) => {
    const raw = String(env[key] ?? '').trim();
    const value = Number(raw);
    return [field, raw && Number.isFinite(value) && value >= 0 && value <= 1000 ? Math.trunc(value) : fallback];
  }));
  const migratePrices = product => {
    if (product?.kind !== 'cloud' || isLegacyUpstreamProduct(product)) return;
    for (const [key, price] of Object.entries(prices)) {
      if (price === null || price > 100000000 || upgradeUnitPrice(product, key) !== null) continue;
      (product.upgradeUnitPrices ||= {})[key] = price;
    }
  };
  store.write(db => {
    for (const node of db.computeNodes) {
      node.maxNatRulesPerInstance ??= limits.maxNatRules;
      node.backup ??= {};
      node.backup.maxSnapshotsPerInstance ??= limits.maxSnapshots;
      node.backup.maxBackupsPerInstance ??= limits.maxBackups;
    }
    for (const product of db.products) migratePrices(product);
    for (const instance of db.instances) {
      if (instance.status === 'deleted' || (!instance.pve?.vmid && instance.kind !== 'cloud')) continue;
      const product = db.products.find(row => row.id === instance.productId);
      if (!product && instance.productId) migratePrices(instance.product);
      if (!resolveInstanceNode(db, instance)) {
        for (const [field, limit] of Object.entries(limits)) {
          if ((product || instance.product)?.[field] == null) instance[field] ??= limit;
        }
      }
    }
    db.settings.resourceSettingsMigrated = true;
  });
  await store.persist();
}
