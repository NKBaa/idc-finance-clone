import path from 'node:path';
import process from 'node:process';

export function resolveDriver(options = {}) {
  const explicit = String(options.driver || process.env.DB_DRIVER || '').trim().toLowerCase();
  if (explicit && !['mysql', 'sqlite'].includes(explicit)) throw new Error('DB_DRIVER 必须是 mysql 或 sqlite');
  if (explicit) return explicit;
  return /^mysql:/i.test(process.env.DATABASE_URL || '') ? 'mysql' : 'sqlite';
}

export function resolveSqliteFile(options = {}) {
  return path.resolve(options.file || process.env.DB_FILE || path.join(process.cwd(), 'runtime', 'db.sqlite'));
}

export async function openDatabase(options = {}) {
  const driver = resolveDriver(options);
  if (driver === 'mysql') {
    const url = options.url || process.env.DATABASE_URL;
    const host = options.host || process.env.DB_HOST;
    if (!url && !host) throw new Error('MySQL 模式需要 DATABASE_URL 或 DB_HOST/DB_NAME 等连接参数');
    const { createMysqlAdapter } = await import('./mysql.mjs');
    return createMysqlAdapter({
      url,
      host,
      port: Number(options.port || process.env.DB_PORT || 3306),
      user: options.user || process.env.DB_USER,
      password: options.password || process.env.DB_PASSWORD,
      database: options.database || process.env.DB_NAME,
      connectionLimit: Number(options.connectionLimit || process.env.DB_POOL_SIZE || 10),
      allowPublicKeyRetrieval: options.allowPublicKeyRetrieval,
    });
  }
  const { createSqliteAdapter } = await import('./sqlite.mjs');
  return createSqliteAdapter({ file: resolveSqliteFile(options) });
}
