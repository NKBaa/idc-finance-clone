import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/db/index.mjs';
import { mysqlConnectionOptions } from '../src/db/mysql.mjs';
import { migrate } from '../src/db/migrate.mjs';
import { syncRelationalState } from '../src/db/relational-mirror.mjs';
import { createDatabaseSessionStore } from '../src/db/session-store.mjs';
import { createDatabaseStateStore } from '../src/db/state-store.mjs';
import { SecretVault } from '../src/vault.mjs';
import { initializeAdmin } from '../src/store.mjs';

const migrationDir = fileURLToPath(new URL('../src/db/migrations/sqlite/', import.meta.url));

test('MySQL connection options parse DATABASE_URL and permit loopback public-key retrieval', () => {
  const loopback = mysqlConnectionOptions({ url: 'mysql://idc:secret@127.0.0.1:3307/idc?ssl=false' });
  assert.equal(loopback.host, '127.0.0.1');
  assert.equal(loopback.port, 3307);
  assert.equal(loopback.user, 'idc');
  assert.equal(loopback.database, 'idc');
  assert.equal(loopback.allowPublicKeyRetrieval, true);
  const remote = mysqlConnectionOptions({ url: 'mysql://idc:secret@192.0.2.40:3306/idc' });
  assert.equal(remote.allowPublicKeyRetrieval, false);
  const explicit = mysqlConnectionOptions({ url: 'mysql://idc:secret@192.0.2.40:3306/idc', allowPublicKeyRetrieval: true });
  assert.equal(explicit.allowPublicKeyRetrieval, true);
});

async function withDb(fn) {
  const root = await mkdtemp(join(tmpdir(), 'idc-db-'));
  const db = await openDatabase({ driver: 'sqlite', file: join(root, 'db.sqlite') });
  try {
    await migrate(db, { directory: migrationDir, driver: 'sqlite' });
    await fn(db, root);
  } finally {
    await db.close();
    await rm(root, { recursive: true, force: true });
  }
}

test('SQLite schema, WAL settings and consistent backup are available', async () => withDb(async (db, root) => {
  const mode = await db.get('PRAGMA journal_mode');
  assert.equal(String(mode.journal_mode).toLowerCase(), 'wal');
  const tables = await db.all("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
  const names = new Set(tables.map((row) => row.name));
  for (const name of ['users', 'sessions', 'wallet_ledgers', 'compute_nodes', 'ip_addresses', 'nat_rules', 'async_jobs', 'system_configs']) {
    assert.ok(names.has(name), `missing table ${name}`);
  }
  await db.run('INSERT INTO users (id, username, name, password_hash, role, balance_milli, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [1, 'alice', 'Alice', 'hash', 'customer', 10000, '2026-01-01', '2026-01-01']);
  const backup = join(root, 'backup.sqlite');
  await db.backupTo(backup);
  assert.ok((await stat(backup)).size > 0);
}));

test('AES-256-GCM vault encrypts, decrypts and rejects tampering', () => {
  const vault = new SecretVault('test-master-key-that-is-long-enough');
  const payload = vault.encrypt('smtp-password');
  assert.notEqual(payload, 'smtp-password');
  assert.equal(vault.decrypt(payload), 'smtp-password');
  const parts = payload.split('.');
  parts[3] = (parts[3][0] === 'A' ? 'B' : 'A') + parts[3].slice(1);
  assert.throws(() => vault.decrypt(parts.join('.')));
});

test('relational mirror converts cents to milli and preserves relations', async () => withDb(async (db) => {
  const state = {
    users: [{ id: 1, username: 'alice', email: 'alice@example.test', name: 'Alice', passwordHash: 'hash', role: 'customer', balance: 40, createdAt: '2026-01-01', updatedAt: '2026-01-01' }],
    products: [{ id: 10, name: '云主机', kind: 'cloud', region: '香港', family: '通用', monthlyPrice: 1980, stock: 5, cpu: 1, memory: 1, disk: 15, bandwidth: 1000, traffic: 2048, images: ['Debian-13'], active: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' }],
    orders: [{ id: 20, userId: 1, productId: 10, type: '新订单', status: 'pending', total: 1980, product: { id: 10, name: '云主机', monthlyPrice: 1980 }, image: 'Debian-13', quantity: 1, months: 1, createdAt: '2026-01-02' }],
    instances: [{ id: 30, userId: 1, orderId: 20, productId: 10, name: 'alice-vm', kind: 'cloud', status: 'active', ip: '192.0.2.10', monthlyPrice: 1980, createdAt: '2026-01-02', updatedAt: '2026-01-02' }],
    transactions: [{ id: 40, userId: 1, amount: -1980, balance: 40, type: '新订单', note: '订单扣款', orderId: 20, createdAt: '2026-01-02' }],
    notices: [{ id: 50, title: '维护公告', body: '旧版正文', category: 'service', pinned: true, createdAt: '2026-01-03' }],
    tickets: [{ id: 60, userId: 1, title: '无法连接', category: '技术支持', status: 'open', createdAt: '2026-01-04', updatedAt: '2026-01-04', messages: [{ author: 'customer', content: '帮助', createdAt: '2026-01-04' }] }],
  };
  await syncRelationalState(db, state);
  const user = await db.get('SELECT balance_milli FROM users WHERE id = 1');
  assert.equal(user.balance_milli, 4000);
  const product = await db.get('SELECT monthly_price_milli FROM products WHERE id = 10');
  assert.equal(product.monthly_price_milli, 198000);
  const ledger = await db.get('SELECT amount_milli, before_milli, after_milli FROM wallet_ledgers WHERE id = 40');
  assert.deepEqual(ledger, { amount_milli: -198000, before_milli: 202000, after_milli: 4000 });
  const instance = await db.get('SELECT order_id, product_id FROM instances WHERE id = 30');
  assert.deepEqual(instance, { order_id: 20, product_id: 10 });
  const announcement = await db.get('SELECT content FROM announcements WHERE id = 50');
  assert.equal(announcement.content, '旧版正文');
  const message = await db.get('SELECT content FROM ticket_messages WHERE ticket_id = 60');
  assert.equal(message.content, '帮助');
  await syncRelationalState(db, state);
  assert.equal((await db.get('SELECT COUNT(*) AS count FROM users')).count, 1);
}));

test('a fresh SQL database initializes admin once and reopens existing business state', async () => withDb(async db => {
  const store = await createDatabaseStateStore({ db, initializeFreshState: initializeAdmin });
  assert.equal(store.read().users.length, 1);
  assert.equal(store.read().users[0].username, 'admin');
  assert.equal(store.read().users[0].mustChangePassword, true);
  const { passwordHash } = store.read().users[0];
  store.write(state => { state.users[0].name = 'Persisted'; });
  await store.flush();
  const reopened = await createDatabaseStateStore({ db, initializeFreshState: initializeAdmin });
  assert.equal(reopened.read().users.length, 1);
  assert.equal(reopened.read().users[0].name, 'Persisted');
  assert.equal(reopened.read().users[0].passwordHash, passwordHash);
}));

test('enabling initial admin setup later does not add credentials to an existing empty database', async () => withDb(async db => {
  await createDatabaseStateStore({ db });
  const reopened = await createDatabaseStateStore({ db, initializeFreshState: initializeAdmin });
  assert.deepEqual(reopened.read().users, []);
}));

test('database state store serializes writes and retries the latest failed snapshot', async () => {
  const writes = [];
  let releaseWrite;
  let writeStarted;
  const started = new Promise((resolve) => { writeStarted = resolve; });
  let writeCount = 0;
  const db = {
    driver: 'mysql',
    async exec() {},
    async get() { return null; },
    async run(_sql, [payload]) {
      writeCount += 1;
      const name = JSON.parse(payload).users[0]?.name || '';
      writes.push(name);
      if (writeCount === 2) {
        writeStarted();
        await new Promise((resolve) => { releaseWrite = resolve; });
      }
      if (writeCount === 3) {
        throw new Error('simulated database failure');
      }
    },
    async close() {},
  };
  const store = await createDatabaseStateStore({ db });
  store.write((state) => { state.users.push({ id: 1, name: 'first' }); });
  store.write((state) => { state.users[0].name = 'latest'; });
  await started;
  assert.deepEqual(writes, ['', 'first']);
  releaseWrite();
  await assert.rejects(store.flush(), /simulated database failure/);
  await store.persist();
  assert.deepEqual(writes, ['', 'first', 'latest', 'latest']);
  assert.equal(store.read().users[0].name, 'latest');
});

test('relational mirror drops intermediate snapshots while the previous mirror is busy', async () => withDb(async (db) => {
  const transaction = db.transaction.bind(db);
  let mirrors = 0;
  const { promise: started, resolve: start } = Promise.withResolvers();
  const { promise: barrier, resolve: release } = Promise.withResolvers();
  db.transaction = async (...args) => {
    if (++mirrors === 1) {
      start();
      await barrier;
    }
    return transaction(...args);
  };
  const store = await createDatabaseStateStore({ db, mirror: true });
  const firstFlush = store.flush();
  await started;
  try {
    store.write(state => state.users.push({ id: 1, username: 'test', name: 'first', passwordHash: 'hash' }));
    await store.persist();
    store.write(state => { state.users[0].name = 'second'; });
    await store.persist();
    store.write(state => { state.users[0].name = 'latest'; });
    await store.persist();
    assert.equal(mirrors, 1);
  } finally { release(); }
  await firstFlush;
  await store.flush();
  assert.equal(mirrors, 2);
  assert.deepEqual(await db.get('SELECT name FROM users WHERE id = 1'), { name: 'latest' });
}));

test('relational mirror preserves IP and NAT UUIDs, including IPv6 addresses', async () => withDb(async (db) => {
  const address = { id: 'd6fb5c63-b373-48eb-9570-7265471eebae', nodeId: 'pve', poolType: 'ipv6', ip: '2001:db8::100', prefix: 64 };
  const rule = { id: 'cbe522d1-9ac4-46da-a7b5-b3025745ca1d', nodeId: 'pve', publicIp: '192.0.2.10', publicPort: 22000, privateIp: '192.168.0.10', privatePort: 22, protocol: 'tcp+udp' };
  const store = await createDatabaseStateStore({ db, mirror: true });
  store.write(state => Object.assign(state, {
      computeNodes: [{ id: 'pve', name: 'Test node' }], ipAddresses: [address], natRules: [rule],
    }));
  await store.flush();
  assert.deepEqual(await db.get('SELECT id, pool_type, ip_cidr FROM ip_addresses'), {
    id: address.id, pool_type: 'ipv6', ip_cidr: address.ip,
  });
  assert.deepEqual(await db.get('SELECT id, public_port, protocol FROM nat_rules'), { id: rule.id, public_port: rule.publicPort, protocol: 'tcp+udp' });
}));

test('SQLite upgrade from 004 preserves existing instance, network and backup relations', async t => {
  const root = await mkdtemp(join(tmpdir(), 'idc-db-upgrade-'));
  const legacyMigrations = join(root, 'migrations');
  await mkdir(legacyMigrations);
  for (const name of (await readdir(migrationDir)).filter(name => /^00[1-4]_/.test(name))) {
    await copyFile(join(migrationDir, name), join(legacyMigrations, name));
  }
  const db = await openDatabase({ driver: 'sqlite', file: join(root, 'upgrade.sqlite') });
  t.after(async () => { await db.close(); await rm(root, { recursive: true, force: true }); });
  await migrate(db, { directory: legacyMigrations });
  await syncRelationalState(db, {
    users: [{ id: 1, username: 'owner', name: 'Owner' }],
    computeNodes: [{ id: 'pve', name: 'Test node' }],
    products: [{ id: 2, name: 'Plan' }],
    instances: [{ id: 3, userId: 1, productId: 2, node: 'pve', name: 'VM', status: 'active' }],
    ipAddresses: [{ id: 4, nodeId: 'pve', instanceId: 3, ip: '192.168.0.10' }],
    natRules: [{ id: 5, nodeId: 'pve', instanceId: 3, publicIp: '192.0.2.10', publicPort: 22000, privateIp: '192.168.0.10', privatePort: 22 }],
  });
  await db.run(
    'INSERT INTO instance_backups (id, instance_id, user_id, vmid, name, storage_mode, created_at, updated_at) VALUES (6, 3, 1, ?, ?, ?, ?, ?)',
    ['120', 'backup', 'local', '2026-12-07', '2026-12-07'],
  );
  await migrate(db, { directory: migrationDir });
  assert.deepEqual(await db.get('SELECT id, product_id FROM instances'), { id: 3, product_id: 2 });
  assert.deepEqual(await db.get('SELECT id, instance_id FROM ip_addresses'), { id: '4', instance_id: 3 });
  assert.deepEqual(await db.get('SELECT id, instance_id, protocol FROM nat_rules'), { id: '5', instance_id: 3, protocol: 'tcp' });
  assert.deepEqual(await db.get('SELECT id, instance_id FROM instance_backups'), { id: 6, instance_id: 3 });
  assert.deepEqual(await db.all('PRAGMA foreign_key_check'), []);
  assert.equal((await db.get('PRAGMA foreign_keys')).foreign_keys, 1);
});

test('SQLite upgrades legacy administrator accounts, sessions and ticket replies in place', async t => {
  const root = await mkdtemp(join(tmpdir(), 'idc-admin-role-upgrade-'));
  const legacyMigrations = join(root, 'legacy');
  await mkdir(legacyMigrations);
  for (const name of (await readdir(migrationDir)).filter(name => /^00[1-8]_/.test(name))) {
    await copyFile(join(migrationDir, name), join(legacyMigrations, name));
  }
  const db = await openDatabase({ driver: 'sqlite', file: join(root, 'upgrade.sqlite') });
  t.after(async () => { await db.close(); await rm(root, { recursive: true, force: true }); });
  await migrate(db, { directory: legacyMigrations });

  const createdAt = '2026-12-01T00:00:00.000Z';
  const legacyAdmin = { id: 7, username: 'legacy-admin', name: 'Legacy admin', passwordHash: 'original-hash',
    role: 'super_admin', balance: 1200, totpEnabled: true, totpSecretEnc: 'saved-totp', createdAt, updatedAt: createdAt };
  const customer = { ...legacyAdmin, id: 8, username: 'customer', role: 'customer' };
  const ticket = { id: 1, userId: customer.id, title: 'Support', category: '技术支持', createdAt, updatedAt: createdAt,
    messages: [{ authorId: legacyAdmin.id, author: 'super_admin', content: 'Original reply', createdAt }] };
  await db.run('INSERT INTO users (id, username, name, password_hash, role, created_at, updated_at) VALUES (7, ?, ?, ?, ?, ?, ?)',
    [legacyAdmin.username, legacyAdmin.name, legacyAdmin.passwordHash, legacyAdmin.role, createdAt, createdAt]);
  await db.run('INSERT INTO users (id, name, password_hash, created_at, updated_at) VALUES (42, ?, ?, ?, ?)', ['Deleted user', 'hash', createdAt, createdAt]);
  await db.run('DELETE FROM users WHERE id = 42');
  await db.run('INSERT INTO users (id, username, name, password_hash, created_at, updated_at) VALUES (8, ?, ?, ?, ?, ?)',
    [customer.username, customer.name, customer.passwordHash, createdAt, createdAt]);
  await db.run('INSERT INTO tickets (id, user_id, title, category, created_at, updated_at) VALUES (1, 8, ?, ?, ?, ?)',
    [ticket.title, ticket.category, createdAt, createdAt]);
  await db.run('INSERT INTO ticket_messages (ticket_id, author_id, author_role, content, created_at) VALUES (1, 7, ?, ?, ?)',
    ['super_admin', 'Original reply', createdAt]);
  const session = { userId: legacyAdmin.id, csrf: 'legacy-csrf', until: Date.now() + 60000 };
  const sessions = createDatabaseSessionStore(db);
  await sessions.set('existing-session', session);
  await db.run('INSERT INTO state_documents (id, payload, updated_at) VALUES (1, ?, ?)',
    [JSON.stringify({ users: [legacyAdmin, customer], tickets: [ticket] }), createdAt]);

  assert.deepEqual((await migrate(db, { directory: migrationDir })).applied, ['009_merge_admin_roles.sql']);
  assert.deepEqual((await migrate(db, { directory: migrationDir })).applied, []);
  assert.deepEqual(await db.all('SELECT id, role FROM users ORDER BY id'), [{ id: 7, role: 'admin' }, { id: 8, role: 'customer' }]);
  assert.deepEqual(await db.get('SELECT author_id, author_role, content FROM ticket_messages'),
    { author_id: 7, author_role: 'admin', content: 'Original reply' });
  assert.deepEqual(await sessions.get('existing-session'), session);
  assert.deepEqual(await db.all('PRAGMA foreign_key_check'), []);
  await assert.rejects(db.run("UPDATE users SET role = 'super_admin' WHERE id = 7"), /CHECK constraint failed/);
  const next = await db.run('INSERT INTO users (name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)', ['New user', 'hash', createdAt, createdAt]);
  assert.equal(next.lastInsertId, 43);

  const store = await createDatabaseStateStore({ db, mirror: true });
  await store.flush();
  const persisted = JSON.parse((await db.get('SELECT payload FROM state_documents WHERE id = 1')).payload);
  assert.deepEqual(persisted.users, [{ ...legacyAdmin, role: 'admin' }, customer]);
  assert.deepEqual(persisted.tickets[0].messages[0], { ...ticket.messages[0], author: 'admin' });
  assert.deepEqual(await db.get('SELECT role, balance_milli, password_hash FROM users WHERE id = 7'),
    { role: 'admin', balance_milli: 120000, password_hash: 'original-hash' });
  assert.deepEqual(await createDatabaseSessionStore(db, { readState: store.read }).get('existing-session'), session);
});

test('relational mirror handles idempotency entries without numeric id', async () => withDb(async (db) => {
  const store = await createDatabaseStateStore({ db, mirror: true });
  store.write(state => Object.assign(state, {
      users: [{ id: 1, username: 'mirror', name: 'Mirror', passwordHash: 'hash', role: 'customer', balance: 10 }],
      idempotency: [{ userId: 1, key: 'req-1', payload: '["x"]', orderId: 99 }],
    }));
  await store.flush();
  const row = await db.get('SELECT user_id, idempotency_key, order_id FROM idempotency WHERE user_id = 1');
  assert.deepEqual(row, { user_id: 1, idempotency_key: 'req-1', order_id: 99 });
}));

test('relational mirror inserts compute nodes before orders/instances and supports productId=0', async () => withDb(async (db) => {
  const store = await createDatabaseStateStore({ db, mirror: true });
  store.write(state => Object.assign(state, {
      users: [{ id: 1, username: 'admin', name: 'Admin', passwordHash: 'hash', role: 'admin', balance: 0 }],
      computeNodes: [{ id: 'test', name: '测试', driverType: 'pve', pve: { endpoint: 'https://192.168.9.100:8006', nodeName: 'pve' } }],
      products: [{ id: 1022, name: 'HK NAT', nodeId: 'test', monthlyPrice: 2990, active: true }],
      orders: [{ id: 1025, userId: 1, productId: 1022, nodeId: 'test', status: 'cancelled', total: 2990 }],
      instances: [{ id: 1015, userId: 1, productId: 0, node: 'test', name: 'immortalwrt', status: 'active', pve: { nodeId: 'test', vmid: '101' } }],
    }));
  await store.flush();
  const node = await db.get('SELECT id FROM compute_nodes WHERE id = ?', ['test']);
  const prod = await db.get('SELECT id, node_id FROM products WHERE id = 1022');
  const order = await db.get('SELECT id, product_id FROM orders WHERE id = 1025');
  const inst = await db.get('SELECT id, product_id, node_id FROM instances WHERE id = 1015');
  assert.deepEqual(node, { id: 'test' });
  assert.deepEqual(prod, { id: 1022, node_id: 'test' });
  assert.deepEqual(order, { id: 1025, product_id: 1022 });
  assert.deepEqual(inst, { id: 1015, product_id: null, node_id: 'test' });
}));

test('relational mirror keeps users and amounts in sync with the compatibility snapshot', async () => withDb(async (db) => {
  const store = await createDatabaseStateStore({ db, mirror: true });
  store.write(state => Object.assign(state, { users: [{ id: 1, username: 'mirror', name: 'Mirror', passwordHash: 'hash', role: 'customer', balance: 12.34 }], products: [], instances: [], orders: [] }));
  store.write((state) => { state.users[0].name = 'Mirror Updated'; });
  await store.flush();
  const user = await db.get('SELECT name, balance_milli FROM users WHERE id = 1');
  assert.equal(user.name, 'Mirror Updated');
  assert.equal(user.balance_milli, 1234);
}));
