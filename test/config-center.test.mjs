import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openDatabase } from '../src/db/index.mjs';
import { migrate } from '../src/db/migrate.mjs';
import { SecretVault } from '../src/vault.mjs';
import { priceEnv } from '../src/pricing.mjs';
import { createConfigCenter } from '../src/config-center.mjs';

test('config center encrypts secrets, masks reads and applies values to env', async (t) => {
  const keys = ['SMTP_HOST', 'SMTP_PASS', 'SMTP_ENABLED', 'GLOBAL_MAX_BACKUPS_PER_INSTANCE', 'LIFECYCLE_TRAFFIC_WARN_RATIO', 'TRUST_PROXY', 'GLOBAL_MAX_CPU_CORES', 'GLOBAL_MAX_MEMORY_GB', 'GITHUB_TOKEN', 'AUTO_PROVISION_ON_PAYMENT', 'UNPAID_ORDER_LOCK_MINUTES'];
  const previous = keys.map(key => [key, process.env[key]]);
  t.after(() => { for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } });
  const root = await mkdtemp(join(tmpdir(), 'idc-config-'));
  const db = await openDatabase({ driver: 'sqlite', file: join(root, 'db.sqlite') });
  try {
    await migrate(db, { directory: join(process.cwd(), 'src/db/migrations/sqlite'), driver: 'sqlite' });
    const vault = new SecretVault('test-vault-key-32-bytes-long-value');
    const center = createConfigCenter(db, vault);
    await center.save({ SMTP_HOST: 'smtp.example.test', SMTP_PASS: 'super-secret', SMTP_ENABLED: '1' });
    const raw = await db.get("SELECT encrypted_value FROM system_configs WHERE config_key = 'SMTP_PASS'");
    assert.notEqual(raw.encrypted_value, 'super-secret');
    const described = await center.describe();
    const pass = described.fields.find((field) => field.key === 'SMTP_PASS');
    assert.equal(pass.value, '');
    assert.equal(pass.hasValue, true);
    const host = described.fields.find((field) => field.key === 'SMTP_HOST');
    assert.equal(host.value, 'smtp.example.test');
    const identity = described.fields.find((field) => field.key === 'IDENTITY_PROVIDER');
    assert.ok(identity);
    assert.equal(described.groups.some((group) => group.id === 'identity'), true);
    assert.equal(described.groups.some((group) => group.id === 'social'), true);
    const bwPrice = described.fields.find((field) => field.key === 'GLOBAL_BANDWIDTH_UNIT_PRICE_YUAN');
    assert.equal(bwPrice.unit, undefined, 'the value is already in yuan');
    assert.match(bwPrice.label, /元 \/ Mbps \/ 月/);
    assert.equal(bwPrice.placeholder, '0.2');
    assert.ok(described.fields.find((field) => field.key === 'SOCIAL_TELEGRAM_ENABLED'));
    await center.applyToEnv();
    assert.equal(process.env.SMTP_HOST, 'smtp.example.test');
    assert.equal(process.env.SMTP_PASS, 'super-secret');
    assert.equal(described.groups.some((group) => group.id === 'runtime'), true);
    assert.ok(described.fields.find((field) => field.key === 'HOST'));
    assert.equal(described.fields.some((field) => field.key === 'DB_FILE' || field.key === 'DB_HOST'), false);
    assert.equal(described.fields.find((field) => field.key === 'AUTO_PROVISION_ON_PAYMENT').group, 'delivery');
    assert.equal(described.fields.find((field) => field.key === 'AUTO_PROVISION_ON_PAYMENT').defaultValue, '0');
    assert.equal(described.fields.find((field) => field.key === 'UNPAID_ORDER_LOCK_MINUTES').group, 'delivery');
    assert.ok(described.groups.some((group) => group.id === 'delivery' && group.name === '全局交付设置'));
    await center.save({ AUTO_PROVISION_ON_PAYMENT: '1', UNPAID_ORDER_LOCK_MINUTES: '20' });
    await db.run("UPDATE system_configs SET group_name = 'runtime' WHERE config_key = 'AUTO_PROVISION_ON_PAYMENT'");
    await db.run("UPDATE system_configs SET group_name = 'lifecycle' WHERE config_key = 'UNPAID_ORDER_LOCK_MINUTES'");
    const moved = (await center.describe()).fields.filter(field => field.group === 'delivery');
    assert.deepEqual(moved.map(field => [field.key, field.value, field.source]), [
      ['AUTO_PROVISION_ON_PAYMENT', '1', 'config-center'],
      ['UNPAID_ORDER_LOCK_MINUTES', '20', 'config-center'],
      ['AUTO_RENEW_ENABLED', '1', 'default'],
      ['AUTO_RENEW_DAYS_BEFORE', '', 'default'],
      ['AUTO_RENEW_NOTIFY_ENABLED', '1', 'default'],
    ]);
    await center.applyToEnv();
    assert.equal(process.env.AUTO_PROVISION_ON_PAYMENT, '1');
    assert.equal(process.env.UNPAID_ORDER_LOCK_MINUTES, '20');
    await center.save({ AUTO_PROVISION_ON_PAYMENT: '0' });
    await center.applyToEnv();
    assert.equal(process.env.AUTO_PROVISION_ON_PAYMENT, '0');
    assert.equal(described.fields.find((field) => field.key === 'DELETE_BACKUPS_ON_DESTROY').defaultValue, '1');
    await assert.rejects(center.save({ GLOBAL_MAX_BACKUPS_PER_INSTANCE: '9', LIFECYCLE_TRAFFIC_WARN_RATIO: '1' }), { code: 'INVALID_INPUT' });
    assert.equal((await center.load()).GLOBAL_MAX_BACKUPS_PER_INSTANCE, undefined);
    await assert.rejects(center.save({ GLOBAL_MIN_BANDWIDTH_MBPS: '200', GLOBAL_MAX_BANDWIDTH_MBPS: '100' }), { code: 'INVALID_INPUT' });
    await assert.rejects(center.save({ GLOBAL_MAX_CPU_CORES: '1025' }), { code: 'INVALID_INPUT' });
    await assert.rejects(center.save({ GLOBAL_MAX_MEMORY_GB: '-1' }), { code: 'INVALID_INPUT' });
    await center.save({ GLOBAL_MAX_BACKUPS_PER_INSTANCE: '0', LIFECYCLE_TRAFFIC_WARN_RATIO: '0.75', GLOBAL_MAX_CPU_CORES: '8', GLOBAL_MAX_MEMORY_GB: '0' });
    await center.applyToEnv();
    assert.equal(process.env.GLOBAL_MAX_BACKUPS_PER_INSTANCE, '0');
    assert.equal(process.env.LIFECYCLE_TRAFFIC_WARN_RATIO, '0.75');
    assert.equal(process.env.GLOBAL_MAX_CPU_CORES, '8');
    assert.equal(process.env.GLOBAL_MAX_MEMORY_GB, '0');
    await center.save({ PORT: '4999', TRUST_PROXY: '1' });
    const prevPort = process.env.PORT;
    await center.applyToEnv();
    assert.notEqual(process.env.PORT, '4999');
    assert.equal(process.env.TRUST_PROXY, '1');
    const exported = await center.exportEnvSnippet();
    assert.match(exported, /SMTP_HOST=smtp\.example\.test/);
    assert.match(exported, /PORT=4999/);

    const tokenView = async () => (await center.describe()).fields.find(field => field.key === 'GITHUB_TOKEN');
    process.env.GITHUB_TOKEN = 'github_pat_example_env';
    assert.equal((await tokenView()).source, 'env');
    assert.doesNotMatch(await center.exportEnvSnippet(), /GITHUB_TOKEN|github_pat_example_env/);
    await assert.rejects(center.save({ GITHUB_TOKEN: 'invalid\nheader' }), { code: 'INVALID_INPUT' });
    const token = 'github_pat_example_config';
    assert.deepEqual(await center.save({ GITHUB_TOKEN: token }), ['GITHUB_TOKEN']);
    const storedToken = await db.get("SELECT encrypted_value, is_secret FROM system_configs WHERE config_key = 'GITHUB_TOKEN'");
    assert.equal(storedToken.is_secret, 1);
    assert.notEqual(storedToken.encrypted_value, token);
    assert.equal(vault.decrypt(storedToken.encrypted_value), token);
    assert.deepEqual(await center.save({ GITHUB_TOKEN: '__KEEP__' }), []);
    await center.applyToEnv();
    assert.equal(process.env.GITHUB_TOKEN, token);
    const describedToken = await tokenView();
    assert.equal(describedToken.source, 'config-center');
    assert.equal(describedToken.value, '');
    assert.equal(describedToken.hasValue, true);
    assert.doesNotMatch(await center.exportEnvSnippet(), /GITHUB_TOKEN|github_pat_example_config/);
    await center.save({ GITHUB_TOKEN: '__CLEAR__' });
    await center.applyToEnv();
    assert.equal(process.env.GITHUB_TOKEN, undefined);
    assert.equal((await tokenView()).hasValue, false);

    await center.save({ SMTP_PASS: '__CLEAR__' });
    const cleared = (await center.describe()).fields.find((field) => field.key === 'SMTP_PASS');
    assert.equal(cleared.hasValue, false);
    if (prevPort === undefined) delete process.env.PORT; else process.env.PORT = prevPort;
  } finally {
    await db.close();
    await rm(root, { recursive: true, force: true });
  }
});


test('numeric settings only accept plain decimal input', async (t) => {
  const previous = process.env.GLOBAL_BANDWIDTH_UNIT_PRICE_YUAN;
  t.after(() => { if (previous === undefined) delete process.env.GLOBAL_BANDWIDTH_UNIT_PRICE_YUAN; else process.env.GLOBAL_BANDWIDTH_UNIT_PRICE_YUAN = previous; });
  const root = await mkdtemp(join(tmpdir(), 'idc-config-'));
  const db = await openDatabase({ driver: 'sqlite', file: join(root, 'db.sqlite') });
  t.after(() => db.close());
  await migrate(db, { directory: join(process.cwd(), 'src/db/migrations/sqlite'), driver: 'sqlite' });
  const vault = new SecretVault('test-vault-key-32-bytes-long-value');
  const center = createConfigCenter(db, vault);
  for (const bad of ['1e3', '0x10', '.5', '+0.2', '-0', 'Infinity', 'NaN', 'abc', '1,5']) {
    await assert.rejects(() => center.save({ GLOBAL_BANDWIDTH_UNIT_PRICE_YUAN: bad }), error => error.status === 400 && /有效范围/.test(error.message), bad);
  }
  assert.deepEqual(await center.save({ GLOBAL_BANDWIDTH_UNIT_PRICE_YUAN: '0.2' }), ['GLOBAL_BANDWIDTH_UNIT_PRICE_YUAN']);
  assert.deepEqual(await center.save({ GLOBAL_UPGRADE_CPU_UNIT_PRICE_YUAN: '5' }), ['GLOBAL_UPGRADE_CPU_UNIT_PRICE_YUAN']);
});

test('global bandwidth and quota settings follow instance > node/product > global hierarchy', async () => {
  const { resolveSnapshotLimit, resolveBackupLimit } = await import('../src/snapshot-backup.mjs');
  const { resolveNatRuleLimit } = await import('../src/nat-service.mjs');
  const { resolveBandwidthPolicy } = await import('../src/api.mjs');

  const nodeWith = { backup: { maxSnapshotsPerInstance: 7, maxBackupsPerInstance: 4 } };
  const nodeBlank = { backup: { maxSnapshotsPerInstance: null, maxBackupsPerInstance: null } };

  // Node overrides global when set; blank node inherits global; instance overrides both
  assert.equal(resolveSnapshotLimit(nodeWith, { GLOBAL_MAX_SNAPSHOTS_PER_INSTANCE: '2' }), 7);
  assert.equal(resolveSnapshotLimit(nodeBlank, { GLOBAL_MAX_SNAPSHOTS_PER_INSTANCE: '2' }), 2);
  assert.equal(resolveSnapshotLimit(nodeWith, { GLOBAL_MAX_SNAPSHOTS_PER_INSTANCE: '2' }, { maxSnapshots: 9, product: { maxSnapshots: 6 } }), 9);
  assert.equal(resolveSnapshotLimit(nodeWith, { GLOBAL_MAX_SNAPSHOTS_PER_INSTANCE: '2' }, { product: { maxSnapshots: 6 } }), 6);

  assert.equal(resolveBackupLimit(nodeWith, { GLOBAL_MAX_BACKUPS_PER_INSTANCE: '0' }), 4);
  assert.equal(resolveBackupLimit(nodeBlank, { GLOBAL_MAX_BACKUPS_PER_INSTANCE: '0' }), 0);
  assert.equal(resolveBackupLimit(nodeWith, { GLOBAL_MAX_BACKUPS_PER_INSTANCE: '0' }, { maxBackups: 1, product: { maxBackups: 2 } }), 1);
  assert.equal(resolveBackupLimit(nodeWith, { GLOBAL_MAX_BACKUPS_PER_INSTANCE: '0' }, { product: { maxBackups: 2 } }), 2);

  assert.equal(resolveNatRuleLimit(null, {}), 10);
  assert.equal(resolveNatRuleLimit(null, { GLOBAL_MAX_NAT_RULES_PER_INSTANCE: '15' }), 15);
  assert.equal(resolveNatRuleLimit({ maxNatRules: 3, product: { maxNatRules: 8 } }, { GLOBAL_MAX_NAT_RULES_PER_INSTANCE: '15' }), 3);
  assert.equal(resolveNatRuleLimit({ product: { maxNatRules: 8 } }, { GLOBAL_MAX_NAT_RULES_PER_INSTANCE: '15' }), 8);
  assert.equal(resolveNatRuleLimit({ maxNatRules: 0 }, { GLOBAL_MAX_NAT_RULES_PER_INSTANCE: '15' }), 0);

  const instance = { productId: 7, product: { maxNatRules: 8, maxBackups: 8, maxSnapshots: 8 } };
  const node = { maxNatRulesPerInstance: 3, backup: { maxBackupsPerInstance: 4, maxSnapshotsPerInstance: 6 } };
  const db = { products: [{ id: 7, maxNatRules: null, maxBackups: 0, maxSnapshots: null }] };
  assert.equal(resolveNatRuleLimit(instance, {}, node, db), 3);
  assert.equal(resolveBackupLimit(node, {}, instance, db), 0);
  assert.equal(resolveSnapshotLimit(node, {}, instance, db), 6);
  assert.equal(resolveNatRuleLimit({ ...instance, maxNatRules: 1 }, {}, node, db), 1);

  const bw = resolveBandwidthPolicy(null, null, {
    GLOBAL_DEFAULT_BANDWIDTH_MBPS: '200',
    GLOBAL_MIN_BANDWIDTH_MBPS: '20',
    GLOBAL_MAX_BANDWIDTH_MBPS: '500',
    GLOBAL_BANDWIDTH_STEP_MBPS: '20',
    GLOBAL_BANDWIDTH_UNIT_PRICE_YUAN: '0.35',
  });
  assert.equal(bw.defaultBw, 200);
  assert.equal(bw.globalMin, 20);
  assert.equal(bw.globalMaxRaw, 500);
  assert.equal(bw.globalStep, 20);
  assert.equal(bw.globalUnitPrice, 35);
  assert.equal(resolveBandwidthPolicy(null, null, { GLOBAL_MAX_BANDWIDTH_MBPS: '500' }, { bandwidth: { maxMbps: 250 } }).maxMbps, 250);
  assert.equal(resolveBandwidthPolicy(null, null, { GLOBAL_MAX_BANDWIDTH_MBPS: '0' }, { bandwidth: { maxMbps: 250 } }).maxMbps, 250);
});

test('price settings are stored in yuan and legacy cent values are converted when read', async () => {
  for (const [raw, expected] of [[0.2, 20], ['5', 500], ['0.01', 1], [' 3 ', 300], ['', 7], ['abc', 7], [-1, 7], ['1.005', 101]]) {
    assert.equal(priceEnv({ P_YUAN: raw }, 'P', 7), expected, `yuan value ${JSON.stringify(raw)}`);
  }
  // 旧版以分为单位的变量仍可读取；新变量有值时以新变量为准。
  assert.equal(priceEnv({ P_CENTS: '35' }, 'P', 7), 35);
  assert.equal(priceEnv({ P_CENTS: '35', P_YUAN: '0.4' }, 'P', 7), 40);
  assert.equal(priceEnv({ P_CENTS: '-5' }, 'P', 7), 7);
  assert.equal(priceEnv({}, 'P', 7), 7);
  // 默认单价（分）：带宽 0.2 元/Mbps，CPU 5 元/核，内存 3 元/GB，流量 0.01 元/GB，无限流量 50 元/月。
  const defaults = { GLOBAL_BANDWIDTH_UNIT_PRICE: 20, GLOBAL_UPGRADE_CPU_UNIT_PRICE: 500, GLOBAL_UPGRADE_MEMORY_UNIT_PRICE: 300, GLOBAL_UPGRADE_TRAFFIC_UNIT_PRICE: 1, GLOBAL_UPGRADE_UNLIMITED_TRAFFIC_PRICE: 5000 };
  for (const [name, cents] of Object.entries(defaults)) assert.equal(priceEnv({}, name, cents), cents);

  const root = await mkdtemp(join(tmpdir(), 'idc-config-price-'));
  const db = await openDatabase({ driver: 'sqlite', file: join(root, 'db.sqlite') });
  try {
    await migrate(db, { directory: join(process.cwd(), 'src/db/migrations/sqlite'), driver: 'sqlite' });
    const vault = new SecretVault('test-vault-key-32-bytes-long-value');
    const center = createConfigCenter(db, vault);
    await db.run('INSERT INTO system_configs (config_key, group_name, encrypted_value, is_secret, updated_at) VALUES (?, ?, ?, ?, ?)',
      ['GLOBAL_UPGRADE_CPU_UNIT_PRICE_CENTS', 'quotas', vault.encrypt('500'), 0, new Date().toISOString()]);
    const field = async (key) => (await center.describe()).fields.find((item) => item.key === key);
    assert.equal((await field('GLOBAL_UPGRADE_CPU_UNIT_PRICE_YUAN')).value, '5');
    assert.equal((await field('GLOBAL_UPGRADE_CPU_UNIT_PRICE_YUAN')).source, 'config-center');
    assert.equal(await field('GLOBAL_UPGRADE_CPU_UNIT_PRICE_CENTS'), undefined, 'the legacy key is no longer offered');
    await db.run("UPDATE system_configs SET encrypted_value = ? WHERE config_key = 'GLOBAL_UPGRADE_CPU_UNIT_PRICE_CENTS'",
      [vault.encrypt('9007199254740990')]);
    assert.equal((await center.load()).GLOBAL_UPGRADE_CPU_UNIT_PRICE_YUAN, '90071992547409.9');
    await db.run("UPDATE system_configs SET encrypted_value = ? WHERE config_key = 'GLOBAL_UPGRADE_CPU_UNIT_PRICE_CENTS'",
      [vault.encrypt('500')]);
    await center.applyToEnv();
    assert.equal(process.env.GLOBAL_UPGRADE_CPU_UNIT_PRICE_YUAN, '5');
    assert.equal(priceEnv(process.env, 'GLOBAL_UPGRADE_CPU_UNIT_PRICE', 1), 500);

    // 管理员保存新键后以新值为准。
    await center.save({ GLOBAL_UPGRADE_CPU_UNIT_PRICE_YUAN: '6.5' });
    assert.equal((await field('GLOBAL_UPGRADE_CPU_UNIT_PRICE_YUAN')).value, '6.5');
    await center.applyToEnv();
    assert.equal(priceEnv(process.env, 'GLOBAL_UPGRADE_CPU_UNIT_PRICE', 1), 650);
    delete process.env.GLOBAL_UPGRADE_CPU_UNIT_PRICE_YUAN;
  } finally {
    await db.close?.();
    await rm(root, { recursive: true, force: true });
  }
});
