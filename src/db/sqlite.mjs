import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';

const WRITE_QUEUE = Symbol('sqliteWriteQueue');

function plain(row) {
  return row && typeof row === 'object' && !Array.isArray(row) ? { ...row } : row;
}

function prepareParams(params) {
  if (params === undefined || params === null) return [];
  return Array.isArray(params) ? params : [params];
}

export class SqliteAdapter {
  constructor(file) {
    this.file = file;
    this.driver = 'sqlite';
    this.db = new DatabaseSync(file);
    this[WRITE_QUEUE] = Promise.resolve();
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = FULL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');
  }

  #runSync(sql, params = []) {
    const statement = this.db.prepare(sql);
    const result = statement.run(...prepareParams(params));
    return {
      changes: Number(result.changes ?? 0),
      lastInsertId: Number(result.lastInsertRowid ?? 0),
    };
  }

  #getSync(sql, params = []) {
    return plain(this.db.prepare(sql).get(...prepareParams(params)) ?? null);
  }

  #allSync(sql, params = []) {
    return this.db.prepare(sql).all(...prepareParams(params)).map(plain);
  }

  #enqueue(fn) {
    const run = this[WRITE_QUEUE].then(fn, fn);
    this[WRITE_QUEUE] = run.catch(() => {});
    return run;
  }

  async run(sql, params = []) {
    return this.#enqueue(() => this.#runSync(sql, params));
  }

  async get(sql, params = []) {
    return this.#getSync(sql, params);
  }

  async all(sql, params = []) {
    return this.#allSync(sql, params);
  }

  async exec(sql) {
    return this.#enqueue(() => {
      this.db.exec(sql);
      return { changes: 0 };
    });
  }

  async transaction(fn, { rebuildTables = false } = {}) {
    return this.#enqueue(async () => {
      // SQLite ignores changes to foreign_keys inside a transaction.
      if (rebuildTables) this.db.exec('PRAGMA foreign_keys = OFF;');
      const tx = {
        driver: 'sqlite',
        run: async (sql, params = []) => this.#runSync(sql, params),
        get: async (sql, params = []) => this.#getSync(sql, params),
        all: async (sql, params = []) => this.#allSync(sql, params),
        exec: async (sql) => { this.db.exec(sql); return { changes: 0 }; },
      };
      try {
        this.db.exec('BEGIN IMMEDIATE;');
        const result = await fn(tx);
        if (rebuildTables && this.#getSync('PRAGMA foreign_key_check;')) {
          throw new Error('SQLite 迁移后存在无效的外键引用');
        }
        this.db.exec('COMMIT;');
        return result;
      } catch (error) {
        try { this.db.exec('ROLLBACK;'); } catch { /* keep original error */ }
        throw error;
      } finally {
        if (rebuildTables) this.db.exec('PRAGMA foreign_keys = ON;');
      }
    });
  }

  async backupTo(file) {
    await mkdir(dirname(file), { recursive: true });
    await backup(this.db, file);
    return file;
  }

  async close() {
    await this[WRITE_QUEUE];
    this.db.close();
  }
}

export async function createSqliteAdapter({ file }) {
  if (!file) throw new Error('SQLite 数据库路径不能为空');
  await mkdir(dirname(file), { recursive: true });
  return new SqliteAdapter(file);
}


