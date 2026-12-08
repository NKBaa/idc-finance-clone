import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openDatabase } from '../src/db/index.mjs';
import { migrate } from '../src/db/migrate.mjs';
import { createDatabaseSessionStore } from '../src/db/session-store.mjs';

test('database session store persists, expires and revokes sessions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-session-'));
  const db = await openDatabase({ driver: 'sqlite', file: join(root, 'db.sqlite') });
  try {
    await migrate(db, { directory: join(process.cwd(), 'src/db/migrations/sqlite'), driver: 'sqlite' });
    await db.run('INSERT INTO users (id, name, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [1, 'User', 'hash', 'customer', new Date().toISOString(), new Date().toISOString()]);
    const store = createDatabaseSessionStore(db);
    const token = 'a'.repeat(64);
    await store.set(token, { userId: 1, csrf: 'csrf', until: Date.now() + 60000 });
    assert.equal((await store.get(token)).userId, 1);
    await store.delete(token);
    assert.equal(await store.get(token), null);
    const expired = 'b'.repeat(64);
    await store.set(expired, { userId: 1, csrf: 'csrf', until: Date.now() - 1 });
    assert.equal(await store.get(expired), null);
    await store.set(token, { userId: 1, csrf: 'csrf2', until: Date.now() + 60000 });
    await store.deleteForUser(1);
    assert.equal(await store.get(token), null);
  } finally {
    await db.close();
    await rm(root, { recursive: true, force: true });
  }
});
