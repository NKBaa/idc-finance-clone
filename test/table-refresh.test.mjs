import assert from 'node:assert/strict';
import { appSource } from './app-source.mjs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = appSource;
const helpers = source.slice(source.indexOf('const tableListenerControllers'), source.indexOf('const record ='));

function tableFixture() {
  const root = new EventTarget();
  const body = {};
  const pager = {
    setAttribute(name, value) { this[name] = value; },
    removeAttribute(name) { delete this[name]; },
  };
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

test('appending a payment method shows its page and deleting the last item returns to the previous page', () => {
  const refreshableTable = runInNewContext(helpers + '\nrefreshableTable', {
    AbortController, e: String, btn: (_, __, attributes) => attributes ?? '',
  });
  const { root, body, pager } = tableFixture();
  const refresh = refreshableTable(root);
  const rows = Array.from({ length: 5 }, (_, i) => ({ cells: [`method-${i}`] }));
  refresh({ simple: true, columns: ['付款方式'], rows });
  assert.doesNotMatch(pager.innerHTML, /data-page=/);
  refresh({ rows: [...rows, { cells: ['added'] }], showLastPage: true });
  assert.match(body.innerHTML, /added/);
  assert.match(pager.innerHTML, /第2页，共2页/);
  assert.match(pager.innerHTML, /aria-current="page" disabled/);
  refresh({ rows });
  assert.match(body.innerHTML, /method-4/);
  assert.doesNotMatch(pager.innerHTML, /data-page=/);
});

test('ordinary tables hide single-page navigation and keep the size selector after enlarging the page', () => {
  const tablePager = runInNewContext(helpers + '\ntablePager', { btn: () => 'button', select: () => 'select' });
  assert.equal(tablePager(15, 1, 15, 15, false), '');
  assert.equal(tablePager(20, 1, 25, 15, false), 'select');
});

test('remote pagination blocks repeat clicks, recovers after failure and clears loading on retry', async () => {
  const errors = [];
  const attachTable = runInNewContext(helpers + '\nattachTable', {
    AbortController, e: String, btn: (_, __, attributes) => attributes, flash: message => errors.push(message),
  });
  const { root, body, pager } = tableFixture();
  root.isConnected = true;
  const requests = [];
  const pagination = { page: 1, pageSize: 5, total: 8 };
  const replace = attachTable(root, {
    simple: true, columns: ['名称'], rows: [{ cells: ['first'] }], pagination,
    async onPage({ page, pageSize }) {
      const request = Promise.withResolvers();
      requests.push(request);
      const rows = await request.promise;
      replace(rows, { pagination: { ...pagination, page, pageSize } });
    },
  });
  assert.match(root.innerHTML, /pager-loading" role="status".*加载中/);
  const firstPage = pager.innerHTML;
  root.click({ page: '2' });
  root.click({ page: '2' });
  assert.equal(requests.length, 1);
  assert.equal(pager.inert, true);
  assert.equal(pager['aria-busy'], 'true');
  requests[0].reject(new Error('offline'));
  await new Promise(setImmediate);
  assert.deepEqual(errors, ['offline']);
  assert.equal(pager.inert, false);
  assert.equal(pager['aria-busy'], undefined);
  assert.equal(pager.innerHTML, firstPage);
  assert.match(body.innerHTML, /first/);

  root.click({ page: '2' });
  requests[1].resolve([{ cells: ['second'] }]);
  await new Promise(setImmediate);
  assert.equal(pager.inert, false);
  assert.equal(pager['aria-busy'], undefined);
  assert.match(pager.innerHTML, /第2页，共2页/);
  assert.match(body.innerHTML, /second/);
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

test('server list rows navigate from empty cell space while controls keep their own actions', () => {
  const destinations = [];
  const attachTable = runInNewContext(helpers + '\nattachTable', {
    AbortController, e: String, btn: () => '', goTo: href => destinations.push(href),
  });
  const { root, body } = tableFixture();
  attachTable(root, {
    simple: true, columns: ['名称', '状态'], rowLink: row => row.href,
    rows: [{ href: '/cloud-servers/server?id=1518', cells: ['cloud-107', '运行中'] }],
  });
  assert.match(body.innerHTML, /data-row-href="\/cloud-servers\/server\?id=1518"/);
  const row = { dataset: { rowHref: '/cloud-servers/server?id=1518' } };
  const target = { closest: selector => selector === 'tr[data-row-href]' ? row : null };
  const event = new Event('click');
  Object.defineProperty(event, 'target', { get: () => target });
  root.dispatchEvent(event);
  assert.deepEqual(destinations, ['/cloud-servers/server?id=1518']);
  const controlTarget = { closest: selector => selector === 'tr[data-row-href]' ? row : selector.startsWith('a,button') ? {} : null };
  const controlEvent = new Event('click');
  Object.defineProperty(controlEvent, 'target', { get: () => controlTarget });
  root.dispatchEvent(controlEvent);
  assert.deepEqual(destinations, ['/cloud-servers/server?id=1518']);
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

test('default polling runs once per second only while its component is visible', async () => {
  const timers = new Map();
  const document = new EventTarget();
  document.hidden = false;
  let intersect;
  class IntersectionObserver {
    constructor(callback) { this.callback = callback; intersect = visible => callback([{ target: root, isIntersecting: visible }]); }
    observe() {}
    disconnect() {}
  }
  const root = { isConnected: true };
  const createPollingRefresh = runInNewContext(helpers + '\ncreatePollingRefresh', {
    document, IntersectionObserver,
    setTimeout(fn, delay) { const id = Symbol(); timers.set(id, { fn, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  let calls = 0;
  const refresh = createPollingRefresh(root, async () => { calls++; return true; }, undefined, true);
  assert.equal(timers.size, 0);
  intersect(true);
  assert.equal([...timers.values()][0].delay, 1000);
  const [id, timer] = timers.entries().next().value;
  timers.delete(id); timer.fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal([...timers.values()][0].delay, 1000);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(timers.size, 0);
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(timers.size, 1);
  intersect(false);
  assert.equal(timers.size, 0);
  intersect(true);
  assert.equal(timers.size, 1);
  await refresh();
  root.isConnected = false;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(timers.size, 0);
});
