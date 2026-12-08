import { readdir, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const includeRoots = ['server.mjs', 'src', 'public', 'scripts', 'test'];
const ignored = new Set(['node_modules', 'runtime', '.git']);
const files = [];

async function walk(path) {
  const info = await stat(path);
  if (info.isDirectory()) {
    for (const entry of await readdir(path)) {
      if (ignored.has(entry)) continue;
      await walk(join(path, entry));
    }
    return;
  }
  if (/\.(?:mjs|js)$/.test(path)) files.push(path);
}

for (const entry of includeRoots) {
  try { await walk(resolve(root, entry)); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

files.sort();
let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failed += 1;
    process.stderr.write(`语法检查失败：${relative(root, file)}\n${result.stderr || result.stdout}\n`);
  }
}
if (failed) process.exit(1);
console.log(`语法检查通过：${files.length} 个文件。`);
