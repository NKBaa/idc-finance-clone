import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const router = await readFile(new URL('../public/app-router.js', import.meta.url), 'utf8');
const navigation = router.slice(router.indexOf('export async function render'), router.indexOf('let drawerCloseTimer;'))
  .replaceAll('export async function', 'async function');
const popstate = router.split('\n').find(line => line.startsWith("window.addEventListener('popstate'"));

function boot() {
  const location = new URL('https://example.test/');
  const indicator = { textContent: '' };
  const pages = [];
  const tickets = Promise.withResolvers(), orders = Promise.withResolvers();
  const listeners = new Map();
  const { navigate } = vm.runInNewContext(`${navigation}\n${popstate}\n({ navigate })`, {
    URLSearchParams, location, loginStep: {}, routeVersion: { value: 0 }, session: { user: {} },
    document: { querySelector: selector => selector === '#route-loading' ? indicator : null },
    window: { addEventListener: (type, listener) => listeners.set(type, listener) },
    history: { pushState: (_state, _title, url) => { location.href = new URL(url, location).href; } },
    t: value => value, e: value => value, pageHead: value => value, alertBox: value => value, link: () => '',
    ticketsPage: () => tickets.promise, ordersPage: () => orders.promise,
    shell: (body, title) => pages.push({ body, title }),
  });
  return { indicator, pages, tickets, orders, navigate, pop(path) {
    location.pathname = path;
    return listeners.get('popstate')();
  } };
}

test('slow navigation shows feedback before the request settles and clears it before mount', async () => {
  const ui = boot();
  const pending = ui.navigate('/tickets');
  const mount = Promise.withResolvers();
  assert.equal(ui.indicator.textContent, '正在加载页面…');
  assert.deepEqual(ui.pages, []);
  ui.tickets.resolve({ body: 'Tickets', title: 'Tickets', mount: () => {
    assert.equal(ui.indicator.textContent, '');
    mount.resolve();
  } });
  await pending;
  await mount.promise;
  assert.deepEqual(ui.pages, [{ body: 'Tickets', title: 'Tickets' }]);
});

test('an older request does not clear the loading indicator or replace the latest route', async () => {
  const ui = boot();
  const first = ui.navigate('/tickets');
  const latest = ui.pop('/orders');
  ui.tickets.resolve({ body: 'Tickets', title: 'Tickets' });
  await first;
  assert.equal(ui.indicator.textContent, '正在加载页面…');
  assert.deepEqual(ui.pages, []);
  ui.orders.resolve({ body: 'Orders', title: 'Orders' });
  await latest;
  assert.equal(ui.indicator.textContent, '');
  assert.deepEqual(ui.pages, [{ body: 'Orders', title: 'Orders' }]);
});

test('back or forward navigation shows feedback and clears it when the request fails', async () => {
  const ui = boot();
  const pending = ui.pop('/orders');
  assert.equal(ui.indicator.textContent, '正在加载页面…');
  ui.orders.reject(new Error('Network unavailable'));
  await pending;
  assert.equal(ui.indicator.textContent, '');
  assert.deepEqual(ui.pages, [{ body: '加载失败Network unavailable', title: '加载失败' }]);
});
