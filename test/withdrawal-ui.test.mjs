import assert from 'node:assert/strict';
import test from 'node:test';

// ui.js 顶层会访问 document，这里只取出 requestId 的实现单独执行。
const uiSource = await (await import('node:fs/promises')).readFile(new URL('../public/ui.js', import.meta.url), 'utf8');
const requestIdSource = uiSource.slice(uiSource.indexOf('let requestSeq = 0;'), uiSource.indexOf('\n};', uiSource.indexOf('let requestSeq = 0;')) + 3);
const requestId = new Function(requestIdSource.replace('export const', 'const') + '\nreturn requestId;')();

test('requestId always yields a value long enough for the API and unique within a page', () => {
  const ids = new Set(Array.from({ length: 200 }, () => requestId()));
  assert.equal(ids.size, 200, 'ids are unique');
  for (const id of ids) assert.ok(id.length >= 12 && id.length <= 100, `id out of range: ${id}`);
});

test('the withdrawal dialog keeps the idempotency key out of the customer form', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /input\('requestId', \{ type: 'hidden'/, 'the request id is a hidden field, not something the customer types');
  // 提现与更换 IP 都是客户自己发起的操作，请求编号不应该让客户填写；管理员人工入账保留可见字段。
  assert.doesNotMatch(app, /modal\('提现',[^\n]*field\('请求编号'/, 'no visible request-id field in the withdrawal dialog');
  assert.doesNotMatch(app, /modal\('申请更换 IP',[^\n]*field\('请求编号'/, 'no visible request-id field in the IP change dialog');
  assert.match(app, /requestId: values\.requestId \|\| requestId\(\)/, 'a missing id is regenerated before submit');
});
