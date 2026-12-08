import { after } from 'node:test';
import { openDatabase } from '../src/db/index.mjs';
import { SqliteAdapter } from '../src/db/sqlite.mjs';
import { createDatabaseStateStore } from '../src/db/state-store.mjs';

const inMemoryStores = new Set();
after(() => Promise.all([...inMemoryStores].map(store => store.close())));

export async function createTestStore() {
  const db = new SqliteAdapter(':memory:');
  try {
    const store = await createDatabaseStateStore({ db });
    inMemoryStores.add(store);
    return store;
  } catch (error) {
    await db.close();
    throw error;
  }
}

export async function openTestDatabaseStore(file) {
  const db = await openDatabase({ driver: 'sqlite', file });
  try {
    return await createDatabaseStateStore({ db });
  } catch (error) {
    await db.close();
    throw error;
  }
}

export async function persistedPayload(store) {
  await store.persist();
  return (await store.database.get('SELECT payload FROM state_documents WHERE id = 1')).payload;
}
