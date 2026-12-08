import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { openDatabase, resolveDriver } from './index.mjs';
import { migrate } from './migrate.mjs';

function option(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const driver = resolveDriver({ driver: option('driver') });
const db = await openDatabase({ driver, file: option('file', process.env.DB_FILE) });
const directory = fileURLToPath(new URL(`./migrations/${driver}/`, import.meta.url));
try {
  const result = await migrate(db, { directory, driver });
  console.log(`数据库迁移完成：${driver}，应用 ${result.applied.length} 个文件。`);
} finally {
  await db.close();
}
