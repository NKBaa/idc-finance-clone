import mysql from 'mysql2/promise';

const BIGINT_FIELD = /(?:^id$|_id$|_milli$|_bytes$|_count$|attempts$|max_attempts$|last_raw_(?:in|out)$|port$|public_port$|private_port$|vmid$|template_vmid$)/;

function normalizeValue(key, value) {
  if (typeof value === 'bigint') {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : value.toString();
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value) && BIGINT_FIELD.test(String(key || ''))) {
    const number = Number(value);
    if (Number.isSafeInteger(number)) return number;
  }
  return value;
}

function normalizeRow(row) {
  if (!row || typeof row !== 'object') return row;
  if (Array.isArray(row)) return row.map(normalizeRow);
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, normalizeValue(key, value)]));
}

function splitStatements(sql) {
  return String(sql)
    .split(/;\s*(?:\r?\n|$)/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export class MysqlAdapter {
  constructor(pool) {
    this.pool = pool;
    this.driver = 'mysql';
  }

  async run(sql, params = []) {
    const [result] = await this.pool.execute(sql, params);
    return {
      changes: Number(result.affectedRows ?? 0),
      lastInsertId: Number(result.insertId ?? 0),
    };
  }

  async get(sql, params = []) {
    const [rows] = await this.pool.execute(sql, params);
    return rows.length ? normalizeRow(rows[0]) : null;
  }

  async all(sql, params = []) {
    const [rows] = await this.pool.execute(sql, params);
    return normalizeRow(rows);
  }

  async exec(sql) {
    for (const statement of splitStatements(sql)) await this.pool.query(statement);
    return { changes: 0 };
  }

  async transaction(fn) {
    const connection = await this.pool.getConnection();
    const tx = {
      driver: 'mysql',
      run: async (sql, params = []) => {
        const [result] = await connection.execute(sql, params);
        return { changes: Number(result.affectedRows ?? 0), lastInsertId: Number(result.insertId ?? 0) };
      },
      get: async (sql, params = []) => {
        const [rows] = await connection.execute(sql, params);
        return rows.length ? normalizeRow(rows[0]) : null;
      },
      all: async (sql, params = []) => {
        const [rows] = await connection.execute(sql, params);
        return normalizeRow(rows);
      },
      exec: async (sql) => {
        for (const statement of splitStatements(sql)) await connection.query(statement);
        return { changes: 0 };
      },
      lockOne: async (table, whereSql, params = []) => {
        if (!/^[A-Za-z0-9_]+$/.test(table)) throw new Error('表名不合法');
        const [rows] = await connection.execute(`SELECT * FROM \`${table}\` WHERE ${whereSql} LIMIT 1 FOR UPDATE`, params);
        return rows.length ? normalizeRow(rows[0]) : null;
      },
    };
    try {
      await connection.beginTransaction();
      const result = await fn(tx);
      await connection.commit();
      return result;
    } catch (error) {
      try { await connection.rollback(); } catch { /* keep original error */ }
      throw error;
    } finally {
      connection.release();
    }
  }

  async close() {
    await this.pool.end();
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function mysqlConnectionOptions(options = {}) {
  let fromUrl = {};
  if (options.url) {
    let parsed;
    try { parsed = new URL(options.url); } catch { throw new Error('DATABASE_URL 格式不正确'); }
    if (parsed.protocol !== 'mysql:') throw new Error('DATABASE_URL 必须使用 mysql://');
    fromUrl = {
      host: parsed.hostname,
      port: Number(parsed.port || 3306),
      user: decodeURIComponent(parsed.username || ''),
      password: decodeURIComponent(parsed.password || ''),
      database: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
    };
  }
  const host = fromUrl.host || options.host;
  const envFlag = process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL;
  const allowPublicKeyRetrieval = options.allowPublicKeyRetrieval === true
    || (options.allowPublicKeyRetrieval !== false && (envFlag === '1' || (envFlag !== '0' && LOOPBACK_HOSTS.has(String(host || '').toLowerCase()))));
  return {
    host,
    port: fromUrl.port || options.port || 3306,
    user: fromUrl.user || options.user,
    password: fromUrl.password ?? options.password,
    database: fromUrl.database || options.database,
    waitForConnections: true,
    connectionLimit: options.connectionLimit ?? 10,
    queueLimit: 0,
    charset: 'utf8mb4',
    supportBigNumbers: true,
    bigNumberStrings: false,
    multipleStatements: false,
    allowPublicKeyRetrieval,
  };
}

export async function createMysqlAdapter(options = {}) {
  const pool = mysql.createPool(mysqlConnectionOptions(options));
  try {
    await pool.query('SELECT 1');
  } catch (error) {
    await pool.end();
    throw error;
  }
  return new MysqlAdapter(pool);
}
