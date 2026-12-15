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
  const indicator = { hidden: true, textContent: '' };
  const pages = [];
  const tickets = Promise.withResolvers();
  const orders = Promise.withResolvers();
  const listeners = new Map();
  const { navigate, render } = vm.runInNewContext(`${navigation}\n${popstate}\n({ navigate, render })`, {
    URLSearchParams, location, loginStep: {}, routeVersion: { value: 0 }, session: { user: {} },
    document: { querySelector: selector => selector === '#route-loading' ? indicator : null },
    window: { addEventListener: (type, listener) => listeners.set(type, listener) },
    history: { pushState: (_state, _title, url) => { location.href = new URL(url, location).href; } },
    e: value => value, pageHead: value => value, alertBox: value => value, link: () => '',
    ticketsPage: () => tickets.promise, ordersPage: () => orders.promise,
    shell: (body, title) => pages.push({ body, title }),
  });
  return { indicator, pages, tickets, orders, navigate, render, pop(path) {
    location.pathname = path;
    return listeners.get('popstate')();
  } };
}

test('slow navigation shows a text-free loading indicator and clears it before mount', async () => {
  const ui = boot();
  const pending = ui.navigate('/tickets');
  let mounted = false;
  assert.equal(ui.indicator.hidden, false);
  assert.equal(ui.indicator.textContent, '');
  assert.deepEqual(ui.pages, []);
  ui.tickets.resolve({ body: 'Tickets', title: 'Tickets', mount: () => {
    assert.equal(ui.indicator.hidden, true);
    mounted = true;
  } });
  await pending;
  assert.equal(mounted, true);
  assert.deepEqual(ui.pages, [{ body: 'Tickets', title: 'Tickets' }]);
});

test('an older request cannot clear loading or replace the latest route', async () => {
  for (const failed of [false, true]) {
    const ui = boot();
    const first = ui.navigate('/tickets');
    const latest = ui.pop('/orders');
    if (failed) ui.tickets.reject(new Error('Old request failed'));
    else ui.tickets.resolve({ body: 'Tickets', title: 'Tickets' });
    await first;
    assert.equal(ui.indicator.hidden, false);
    assert.deepEqual(ui.pages, []);
    ui.orders.resolve({ body: 'Orders', title: 'Orders' });
    await latest;
    assert.equal(ui.indicator.hidden, true);
    assert.deepEqual(ui.pages, [{ body: 'Orders', title: 'Orders' }]);
  }
});

test('back or forward navigation clears loading when the request fails', async () => {
  const ui = boot();
  const pending = ui.pop('/orders');
  assert.equal(ui.indicator.hidden, false);
  ui.orders.reject(new Error('Network unavailable'));
  await pending;
  assert.equal(ui.indicator.hidden, true);
  assert.deepEqual(ui.pages, [{ body: '加载失败Network unavailable', title: '加载失败' }]);
});

test('a background rerender completes an active navigation without starting a new indicator', async () => {
  const ui = boot();
  const pending = ui.navigate('/tickets');
  const refresh = ui.render({ preserveScroll: true });
  ui.tickets.resolve({ body: 'Tickets', title: 'Tickets' });
  await Promise.all([pending, refresh]);
  assert.equal(ui.indicator.hidden, true);
  assert.equal(ui.pages.length, 1);
  await ui.render({ preserveScroll: true });
  assert.equal(ui.indicator.hidden, true);
});

test('the loading indicator retains its animation without a visible text label', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(html, /<div id="route-loading" hidden aria-hidden="true"><\/div>/);
  assert.doesNotMatch(router, /正在加载页面|Loading page/);
  assert.match(css, /#route-loading\{[^}]*height:3px;[^}]*animation:route-loading-slide 1s ease-in-out infinite/);
  assert.match(css, /@keyframes route-loading-slide/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{#route-loading\{animation:none;background:var\(--blue\)\}\}/);
});
