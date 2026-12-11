import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';

import { appSource, i18nStubs } from './app-source.mjs';
const source = appSource;
const order = { id: 1010, amount: 1001, channel: 'alipay', currency: 'CNY', status: 'awaiting_payment', outTradeNo: 'Rmock-order', createdAt: '2026-12-04T12:00:00Z' };
const options = { enabled: true, channels: [{ id: 'alipay', label: '支付宝' }], minAmount: 100, maxAmount: 1000000 };

async function boot(path, load, role = 'customer', moduleTest) {
  const location = new URL(path, 'http://localhost');
  const go = (_state, _title, next) => { location.href = new URL(next, location).href; };
  const requests = [];
  const mounted = Promise.withResolvers();
  const topupButton = {
    addEventListener(type, onClick) {
      assert.equal(type, 'click');
      this.click = onClick;
      mounted.resolve();
    }
  };
  const dialogEvents = new Map();
  const submit = {}, errorBox = {};
  const form = {
    isConnected: true, addEventListener() {},
    querySelector: selector => ({ '[type="submit"]': submit, '.form-error': errorBox })[selector],
  };
  const dialog = {
    classList: { remove() {} }, setAttribute() {}, addEventListener(type, handler) { dialogEvents.set(type, handler); },
    querySelector: selector => selector === 'form' ? form : null,
    showModal() { this.open = true; }
  };
  const app = {}, status = {}, tbody = {}, pager = {};
  const list = { querySelector: selector => ({ tbody, '.pager': pager })[selector], querySelectorAll: () => [], addEventListener() {} };
  const globals = {
    location, matchMedia: () => ({ matches: false }),
    history: { replaceState: go, pushState: go }, window: { addEventListener() {} }, localStorage: { getItem: () => null },
    crypto: { randomUUID: () => 'test-recharge-uuid' }, FormData: class { constructor(form) { return Object.entries(form.values); } },
    document: {
      documentElement: { dataset: {} }, addEventListener() {}, querySelectorAll: () => [],
      querySelector: selector => ({ '#app': app, '#dialog': dialog, '#status': status, '#list': list, '#wallet-list': list, '[data-wallet-topup]': topupButton })[selector]
    },
    async fetch(path, request) {
      // 侧边栏角标的后台请求不计入页面本身的接口调用。
      if (path === '/api/v1/nav-counts') return { ok: true, json: async () => ({ data: {} }) };
      requests.push(path);
      const data = path === '/api/v1/session' ? { user: { id: 1001, name: '测试用户', role }, csrf: 'mock-csrf' } : load(path, request);
      return { ok: true, json: async () => ({ data }) };
    }
  };
  if (moduleTest) {
    // Source concatenation hides undeclared references to another module's variables.
    for (const [name, value] of Object.entries(globals)) {
      const original = Object.getOwnPropertyDescriptor(globalThis, name);
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
      moduleTest.after(() => {
        if (original) Object.defineProperty(globalThis, name, original);
        else delete globalThis[name];
      });
    }
    await import('../public/app.js');
    await mounted.promise;
  } else {
    await vm.runInNewContext(source, { ...i18nStubs, AbortController, URL, URLSearchParams, ...globals });
  }
  return { app, dialog, form, errorBox, list, tbody, requests, location, dialogEvents, topupButton };
}

test('wallet return queries local payment state without trusting the return status', async () => {
  const requested = [];
  const ui = await boot('/wallet?recharge=1010&trade_status=TRADE_SUCCESS&sign=anything', path => {
    requested.push(path);
    switch (path) {
      case '/api/v1/wallet': return { balance: 0, transactions: [], withdrawals: [] };
      case '/api/v1/wallet/recharge-options': return options;
      case '/api/v1/wallet/recharges': return [order];
      case '/api/v1/wallet/recharges/1010': return order;
      default: assert.fail(`Unexpected request ${path}`);
    }
  });
  assert.equal(ui.location.search, '?tab=recharges&recharge=1010');
  assert.match(ui.app.innerHTML, /充值单等待易支付确认/);
  assert.doesNotMatch(ui.app.innerHTML, /已到账/);
  assert.match(ui.tbody.innerHTML, /待支付/);
  assert.match(ui.tbody.innerHTML, /href="\/orders\/order\?id=1010"/);
  assert.equal(requested.length, 4);
});

test('wallet creates an integer-cent payment and retries with the same request id through the ES module entry point', { timeout: 5000 }, async t => {
  const bodies = [];
  const ui = await boot('/wallet', (path, request) => {
    if (path === '/api/v1/wallet') return { balance: 0, transactions: [], withdrawals: [] };
    if (path === '/api/v1/wallet/recharge-options') return options;
    if (path === '/api/v1/wallet/recharges') {
      assert.equal(request.method, 'POST');
      assert.equal(request.headers['X-CSRF-Token'], 'mock-csrf');
      bodies.push(JSON.parse(request.body));
      if (bodies.length === 1) throw new Error('测试网络中断');
      return { order, checkoutUrl: 'https://checkout.example.test/submit.php' };
    }
    assert.fail(`Unexpected request ${path}`);
  }, 'customer', t);
  const visited = [];
  ui.location.assign = next => visited.push(next);
  ui.topupButton.click();
  assert.match(ui.dialog.innerHTML, /在线充值/);
  assert.match(ui.dialog.innerHTML, /支付宝/);
  ui.form.values = { amount: '10.01', channel: 'alipay' };
  const event = { target: ui.form, preventDefault() {} };
  await ui.dialogEvents.get('submit')(event);
  assert.equal(ui.errorBox.textContent, '测试网络中断');
  await ui.dialogEvents.get('submit')(event);
  assert.deepEqual(bodies, Array(2).fill({ amount: 1001, channel: 'alipay', requestId: 'test-recharge-uuid' }));
  assert.deepEqual(visited, ['https://checkout.example.test/submit.php']);
});

test('billing links customer orders and admin reconciliation shows the credited ledger', async () => {
  const credited = { ...order, status: 'credited', tradeNo: 'TEST-FLOW-1', transactionId: 1011, paidAt: order.createdAt };
  const owner = await boot('/orders/order?id=1010', path => {
    if (path === '/api/v1/orders/1010') return { recharge: credited };
    if (path === '/api/v1/wallet/recharge-options') return options;
    assert.fail(`Unexpected request ${path}`);
  });
  assert.match(owner.app.innerHTML, /已到账/);
  assert.match(owner.app.innerHTML, /<a[^>]+href="\/wallet">#1011<\/a>/);
  assert.doesNotMatch(owner.app.innerHTML, /继续支付/);
  const admin = await boot('/admin/recharges', path => {
    assert.equal(path, '/api/v1/admin/recharges');
    return [{ ...credited, userId: 1001, userName: '测试客户' }];
  }, 'admin');
  assert.match(admin.app.innerHTML, /<h1>充值记录<\/h1>/);
  assert.match(admin.list.innerHTML, /搜索订单号、流水号或客户/);
  assert.match(admin.tbody.innerHTML, /测试客户.*已到账.*Rmock-order.*TEST-FLOW-1.*#1011/);
});
