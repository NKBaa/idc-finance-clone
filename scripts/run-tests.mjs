import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(process.cwd(), 'test');
const files = (await readdir(root))
  .filter((file) => file.endsWith('.test.mjs'))
  .sort()
  .map((file) => resolve(root, file));
if (!files.length) {
  console.error('没有找到测试文件');
  process.exit(1);
}
const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);
