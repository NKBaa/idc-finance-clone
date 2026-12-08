import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('const tableListenerControllers'), source.indexOf('const record ='));

function tableFixture() {
  const root = new EventTarget();
  const body = {};
  const pager = {};
  const writes = { body: 0, pager: 0 };
  for (const [part, element] of Object.entries({ body, pager })) {
    let markup;
    Object.defineProperty(element, 'innerHTML', {
      get: () => markup,
      set: value => { markup = value; writes[part]++; },
    });
  }
  root.querySelector = selector => ({ tbody: body, '.pager': pager })[selector] ?? null;
  root.click = dataset => {
    const event = new Event('click');
    const target = { closest: () => ({ dataset }) };
    Object.defineProperty(event, 'target', { get: () => target });
    root.dispatchEvent(event);
  };
  return { root, body, pager, writes };
}

test('refreshing table rows preserves the page and skips unchanged DOM writes', () => {
  const refreshableTable = runInNewContext(helpers + '\nrefreshableTable', {
    AbortController, e: String, btn: (_, __, attributes) => attributes ?? '',
  });
  const { root, body, writes } = tableFixture();
  const refresh = refreshableTable(root);
  const rows = suffix => ['A', 'B', 'C'].map(value => ({ cells: [value + suffix] }));
  refresh({ simple: true, pageSize: 1, columns: ['名称'], rows: rows('1') });
  root.click({ page: '2' });
  assert.match(body.innerHTML, /B1/);
  const previous = { ...writes };
  refresh({ rows: rows('1') });
  assert.deepEqual(writes, previous);
  refresh({ rows: rows('2') });
  assert.match(body.innerHTML, /B2/);
  assert.deepEqual(writes, { ...previous, body: previous.body + 1 });
});

test('remounting a table removes the previous delegated listeners', () => {
  const attachTable = runInNewContext(helpers + '\nattachTable', {
    AbortController, e: String, btn: () => '',
  });
  const { root } = tableFixture();
  let dispatches = 0;
  const bulkControl = new Proxy({}, { has: (_, key) => {
    if (key === 'bulk') dispatches++;
    return false;
  } });
  const spec = { simple: true, columns: ['名称'], rows: [{ cells: ['A'] }] };
  attachTable(root, spec);
  attachTable(root, spec);
  attachTable(root, spec);
  root.click(bulkControl);
  assert.equal(dispatches, 1);
});

test('delivery updates only the changed cell while the current rows stay in place', () => {
  const attachTable = runInNewContext(helpers + '\nattachTable', { AbortController, e: String, btn: () => '' });
  const { root, body, writes } = tableFixture();
  const status = { innerHTML: '排队中' };
  const unchangedCell = Object.freeze({ innerHTML: '服务器' });
  body.rows = [{ cells: [unchangedCell, status] }];
  const rows = progress => [{ id: 'order-1', cells: ['服务器', progress] }];
  const replace = attachTable(root, { simple: true, patchCells: true, columns: ['名称','状态'], rows: rows('排队中') });
  replace(rows('下载中'));
  assert.equal(writes.body, 1);
  assert.equal(status.innerHTML, '下载中');
  replace([{ id: 85, cells: ['服务器', '已开通'] }]);
  assert.equal(writes.body, 2);
  assert.match(body.innerHTML, /已开通/);
});

test('polling serializes slow requests, refreshes after a user action, and stops when idle', async () => {
  const timers = new Map();
  const createPollingRefresh = runInNewContext(helpers + '\ncreatePollingRefresh', {
    setTimeout: fn => { const id = Symbol(); timers.set(id, fn); return id; },
    clearTimeout: id => timers.delete(id),
  });
  const tick = () => {
    const [id, fn] = timers.entries().next().value;
    timers.delete(id);
    fn();
  };
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const root = { isConnected: true };
  let calls = 0, completePoll;
  const refresh = createPollingRefresh(root, async () => {
    calls++;
    if (calls === 2) await new Promise(resolve => { completePoll = resolve; });
    return calls < 3;
  });

  await refresh();
  assert.equal(timers.size, 1);
  tick();
  await turn();
  assert.equal(calls, 2);
  assert.equal(timers.size, 0);
  const userRefresh = refresh();
  await turn();
  assert.equal(calls, 2);
  completePoll();
  await userRefresh;
  assert.equal(calls, 3);
  assert.equal(timers.size, 0);

  const detached = createPollingRefresh(root, async () => { calls++; return true; });
  await detached();
  root.isConnected = false;
  tick();
  await turn();
  assert.equal(calls, 4);
  assert.equal(timers.size, 0);
});

test('active delivery polls again after the first request fails', async () => {
  let scheduled;
  const createPollingRefresh = runInNewContext(helpers + '\ncreatePollingRefresh', {
    setTimeout: fn => { scheduled = fn; return 1; },
    clearTimeout() {},
  });
  let attempts = 0;
  const refresh = createPollingRefresh({ isConnected: true }, async () => {
    if (++attempts === 1) throw new Error('temporary network error');
    return false;
  }, 10, true);
  await assert.rejects(refresh(), /temporary network error/);
  assert.equal(typeof scheduled, 'function');
  scheduled();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 2);
});
