import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../public/', import.meta.url);
const pageFiles = ['app-core.js', 'app-home.js', 'app-customer.js', 'app-admin.js', 'app-router.js'];

test('the front end is split into page modules behind a thin entry point', async () => {
  const entry = await readFile(new URL('app.js', root), 'utf8');
  // 入口只负责加载路由；页面实现必须放在领域文件里。
  assert.match(entry, /import '\.\/app-router\.js';/);
  assert.doesNotMatch(entry, /^(?:async )?function \w+Page\(/m, 'app.js must not contain page functions');
  const parts = await Promise.all(pageFiles.map(file => readFile(new URL(file, root), 'utf8')));
  const all = parts.join('\n');
  // 每个领域文件都必须真的承载页面。
  for (const [file, source] of [['app-home.js', parts[1]], ['app-customer.js', parts[2]], ['app-admin.js', parts[3]]]) {
    assert.match(source, /^(?:export )?(?:async )?function \w+Page\(/m, `${file} must contain page functions`);
  }
  // 页面通过 context 的 rerender/goTo 间接调用路由器，避免循环依赖。
  assert.match(all, /\brerender\(/);
  assert.match(all, /\bgoTo\(/);
  assert.match(await readFile(new URL('context.js', root), 'utf8'), /export const registerRouter/);
  // 不允许再给导入的可变状态直接赋值（ES 模块的导入绑定是只读的）。
  const router = parts[4];
  assert.doesNotMatch(router, /^\s*(?:loginStep|routeVersion|activeModalIsDirty)\s*=/m, 'mutable module state must be changed through a property, not by assigning the binding');
});

test('the test source concatenation matches the page modules', async () => {
  // 用例按源码标记切片，拼接结果必须与磁盘上的模块一致，否则切片会取到错位内容。
  const { appSource } = await import('./app-source.mjs');
  const parts = await Promise.all(pageFiles.map(file => readFile(new URL(file, root), 'utf8')));
  const stripped = parts.join('\n').replace(/^import \{[^}]*\} from '[^']+';\n/gm, '').replace(/^export (?=(?:const|let|function|async function))/gm, '');
  assert.ok(appSource.includes(stripped.trim().slice(0, 2000)), 'concatenated source must start with the page modules');
  for (const marker of ['function sidebar(', 'async function ordersPage(', 'async function adminPage(', 'async function render(']) {
    assert.ok(appSource.includes(marker), `concatenated source must contain ${marker}`);
  }
});
