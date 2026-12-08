import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function migrate(db, { directory, driver = db.driver } = {}) {
  if (!directory) throw new Error('迁移目录不能为空');
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name VARCHAR(255) PRIMARY KEY,
    applied_at VARCHAR(40) NOT NULL
  )`);
  const applied = new Set((await db.all('SELECT name FROM schema_migrations')).map((row) => row.name));
  const files = (await readdir(directory)).filter((file) => file.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(join(directory, file), 'utf8');
    const rebuildTables = driver === 'sqlite' && sql.startsWith('-- sqlite: rebuild referenced tables');
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.run('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)', [file, new Date().toISOString()]);
    }, { rebuildTables });
  }
  return { driver, applied: files.filter((file) => !applied.has(file)) };
}
