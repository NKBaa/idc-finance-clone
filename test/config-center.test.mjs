import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openDatabase } from '../src/db/index.mjs';
import { migrate } from '../src/db/migrate.mjs';
import { SecretVault } from '../src/vault.mjs';
import { createConfigCenter } from '../src/config-center.mjs';
import { priceEnvStrict } from '../src/pricing.mjs';

test('config center encrypts secrets, masks reads and applies values to env', async (t) => {
  const keys = ['SMTP_HOST', 'SMTP_PASS', 'SMTP_ENABLED', 'LIFECYCLE_TRAFFIC_WARN_RATIO', 'TRUST_PROXY', 'GITHUB_TOKEN', 'AUTO_PROVISION_ON_PAYMENT', 'UNPAID_ORDER_LOCK_MINUTES'];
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
    assert.equal(described.groups.some((group) => group.id === 'social'), false);
    assert.equal(described.groups.some(group => group.id === 'quotas'), false);
    assert.equal(described.fields.some(field => field.key.startsWith('GLOBAL_')), false);
    assert.equal(described.fields.some((field) => field.key === 'SOCIAL_TELEGRAM_ENABLED'), false);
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
    assert.deepEqual(await center.save({ GLOBAL_MAX_BACKUPS_PER_INSTANCE: '9' }), []);
    assert.equal((await center.load()).GLOBAL_MAX_BACKUPS_PER_INSTANCE, undefined);
    await assert.rejects(center.save({ LIFECYCLE_TRAFFIC_WARN_RATIO: '1' }), { code: 'INVALID_INPUT' });
    await center.save({ LIFECYCLE_TRAFFIC_WARN_RATIO: '0.75' });
    await center.applyToEnv();
    assert.equal(process.env.LIFECYCLE_TRAFFIC_WARN_RATIO, '0.75');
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


test('saved legacy prices override environment defaults during migration', async t => {
  const key = 'GLOBAL_UPGRADE_CPU_UNIT_PRICE';
  const yuan = key + '_YUAN';
  const cents = key + '_CENTS';
  const previous = [yuan, cents].map(key => [key, process.env[key]]);
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const vault = new SecretVault('test-vault-key-32-bytes-long-value');
  const rows = [{ config_key: cents, encrypted_value: vault.encrypt('125') }];
  const center = createConfigCenter({ all: async () => rows }, vault);
  process.env[yuan] = '9';
  await center.applyToEnv();
  assert.equal(priceEnvStrict(process.env, key, 500), 125);
  rows.push({ config_key: yuan, encrypted_value: vault.encrypt('0') });
  await center.applyToEnv();
  assert.equal(priceEnvStrict(process.env, key, 500), 0);
  rows[1].encrypted_value = '';
  await center.applyToEnv();
  assert.equal(priceEnvStrict(process.env, key, 500), 500);
});

test('resource quotas inherit through instance, product and node and preserve explicit unlimited', async () => {
  const { resolveSnapshotLimit, resolveBackupLimit } = await import('../src/snapshot-backup.mjs');
  const { resolveNatRuleLimit } = await import('../src/nat-service.mjs');
  const instance = { productId: 7, product: { maxNatRules: 8, maxBackups: 8, maxSnapshots: 8 } };
  const node = { maxNatRulesPerInstance: 3, backup: { maxBackupsPerInstance: 4, maxSnapshotsPerInstance: 6 } };
  const db = { products: [{ id: 7, maxNatRules: null, maxBackups: 0, maxSnapshots: null }] };
  assert.equal(resolveNatRuleLimit(instance, node, db), 3);
  assert.equal(resolveBackupLimit(node, instance, db), 0);
  assert.equal(resolveSnapshotLimit(node, instance, db), 6);
  assert.equal(resolveNatRuleLimit({ ...instance, maxNatRules: 1 }, node, db), 1);
  assert.equal(resolveNatRuleLimit({ maxNatRules: 0 }, node, db), 0);
  assert.equal(resolveSnapshotLimit(node, { maxSnapshots: 9, product: { maxSnapshots: 8 } }), 9);
  assert.equal(resolveBackupLimit(node, instance), 8, 'the recorded product is used if the current product is absent');
  assert.equal(resolveSnapshotLimit(null), null);
  assert.equal(resolveBackupLimit(null), null);
  assert.equal(resolveNatRuleLimit(null), null);
});
