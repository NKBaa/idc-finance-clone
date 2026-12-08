import { readdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(process.cwd(), 'runtime');
const remove = new Set([
  'idc-finance-clone.tar.gz', 'plink.exe', 'pscp.exe', 'migration-check.sqlite', 'vm-hostkey.txt',
  'pve-cookie.txt', 'pve-cookie2.txt', 'session-cookie.txt', 'vm-password.txt', 'pve-password.txt',
  'mysql-isolation-test.mjs', 'mysql-duplicate-test.mjs', 'config-page-snippet.txt',
  'coupon-modal-snippet.txt', 'ipam-modal-snippet.txt', 'node-modal-snippet.txt',
  'binding-modal-snippet.txt', 'config-modal-snippet.txt',
]);
let entries = [];
try { entries = await readdir(root); } catch (error) { if (error.code !== 'ENOENT') throw error; }
let removed = 0;
for (const name of entries) {
  if (remove.has(name) || /^(?:auto-pve-test|final-pve|prod-test2?|session-test2?|pve-direct-test)\.sqlite(?:-wal|-shm)?$/.test(name) || /^preview-.*\.json$/.test(name)) {
    await rm(resolve(root, name), { force: true });
    removed += 1;
  }
}
console.log(`已清理 ${removed} 个联调临时文件。`);
