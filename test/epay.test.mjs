import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server.mjs';
import { createEpay, notifyPath, parseEpayMoney } from '../src/epay.mjs';
import { addUser } from '../src/store.mjs';
import { openTestDatabaseStore, persistedPayload } from './test-store.mjs';
import { createDatabaseStateStore } from '../src/db/state-store.mjs';

const gateway = {
  EPAY_ENABLED: '1', EPAY_URL: 'https://gateway.example.test/submit.php',
  EPAY_PUBLIC_URL: 'http://idc.example.test:4180', EPAY_PID: '123456',
  EPAY_KEY: 'isolated-gateway-fixture-key', EPAY_TYPES: 'alipay,wxpay'
};
const newOrder = { amount: 1001, channel: 'alipay', requestId: 'recharge-request-01' };
const accountPassword = 'wallet-test-1234';

function gatewaySignature(fields) {
  const canonical = Object.entries(fields).filter(([name, value]) => name !== 'sign' && name !== 'sign_type' && value !== '')
    .map(([name, value]) => `${name}=${value}`).sort().join('&');
  return createHash('md5').update(canonical + gateway.EPAY_KEY).digest('hex');
}
function paidNotice(order, overrides) {
  const fields = { pid: gateway.EPAY_PID, out_trade_no: order.outTradeNo, trade_no: 'GW-001', type: order.channel,
    name: '钱包充值', money: '10.01', trade_status: 'TRADE_SUCCESS', ...overrides };
  return { ...fields, sign_type: 'MD5', sign: gatewaySignature(fields) };
}

async function setup(t, epay = createEpay(gateway), withEmail = false) {
  const root = await mkdtemp(join(tmpdir(), 'idc-recharge-'));
  const file = join(root, 'db.sqlite');
  let store = await openTestDatabaseStore(file);
  store.write(db => {
    for (const name of ['owner','other','operator']) {
      const user = addUser(db, { email: `${name}@example.test`, name, username: name, password: accountPassword, role: name === 'operator' ? 'admin' : 'customer' });
      if (withEmail && name === 'owner') user.emailVerifiedAt = new Date().toISOString();
    }
    delete db.rechargeOrders;
  });
  await store.close();
  let server, base;
  const deliveredEmails = [];
  const email = { enabled:withEmail, configured:withEmail, operatorAddresses:[], async send(message) { deliveredEmails.push(message); } };
  const start = async options => {
    store = await openTestDatabaseStore(file);
    server = createServer(createApp({ store, bootstrapAdmin: false, secureCookie: false, epay: options, email }));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  };
  const stop = async () => {
    if (server?.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await store.close();
    store = null;
  };
  t.after(async () => { if (store) await stop(); await rm(root, { recursive: true, force: true }); });
  await start(epay);
  const app = {
    persistedPayload: () => persistedPayload(store),
    async restart(options = epay) { await stop(); await start(options); },
    async json(path, session = {}, data, expected = 200) {
      const headers = {};
      if (session.cookie) headers.cookie = session.cookie;
      if (session.csrf) headers['x-csrf-token'] = session.csrf;
      if (data !== undefined) headers['content-type'] = 'application/json';
      const response = await fetch(`${base}/api/v1${path}`, { headers, method: data === undefined ? 'GET' : 'POST', body: JSON.stringify(data) });
      const result = await response.json();
      assert.equal(response.status, expected, `${path}: ${JSON.stringify(result)}`);
      if (path === '/login') return { cookie: response.headers.get('set-cookie').split(';')[0], csrf: result.data.csrf, id: result.data.user.id };
      return result.data ?? result.error;
    },
    login(name) { return this.json('/login', {}, { account: name, password: accountPassword }); },
    async notify(fields, { method = 'GET', status = 200, answer = 'success' } = {}) {
      const params = new URLSearchParams(fields);
      const response = await fetch(base + notifyPath + (method === 'GET' ? `?${params}` : ''), {
        method, body: method === 'POST' ? params : undefined
      });
      assert.equal(response.status, status);
      assert.match(response.headers.get('content-type'), /^text\/plain/);
      assert.equal(await response.text(), answer);
    },
    returnPage(search) { return fetch(`${base}/wallet?${search}`); }
  };
  app.deliveredEmails = deliveredEmails;
  return app;
}

test('classic EasyPay validates configuration and parses cents exactly', () => {
  assert.equal(parseEpayMoney('0.29'), 29);
  assert.equal(parseEpayMoney('1.2'), 120);
  assert.equal(parseEpayMoney('12'), 1200);
  for (const invalid of ['1.001','-12','+12','1e2',' 12','12\n','12.','',null,12]) assert.equal(parseEpayMoney(invalid), null);
  assert.throws(() => createEpay({ ...gateway, EPAY_URL: 'http://gateway.example.test/submit.php' }), /EPAY_URL/);
  assert.throws(() => createEpay({ ...gateway, EPAY_KEY: '' }), /EPAY_KEY/);
  assert.throws(() => createEpay({ ...gateway, EPAY_TYPES: 'card' }), /EPAY_TYPES/);
});

test('payment callback acknowledges a committed credit and retries a failed commit only once', async (t) => {
  let persisted;
  let failNextWrite = false;
  const db = {
    driver: 'mysql',
    async exec() {},
    async get() { return null; },
    async run(_sql, [payload]) {
      if (failNextWrite) {
        failNextWrite = false;
        throw new Error('simulated database failure');
      }
      persisted = JSON.parse(payload);
    },
  };
  const epay = createEpay(gateway);
  const store = await createDatabaseStateStore({ db });
  const order = {
    id: 10, userId: 1, outTradeNo: 'R' + 'a'.repeat(28), amount: 1001,
    gatewayAccount: epay.account, channel: 'alipay', status: 'awaiting_payment',
  };
  store.write((state) => {
    state.users.push({ id: 1, balance: 0 });
    state.rechargeOrders.push(order);
  });
  await store.persist();
  const server = createServer(createApp({ store, epay, bootstrapAdmin: false }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}${notifyPath}?${new URLSearchParams(paidNotice(order))}`;

  failNextWrite = true;
  const failed = await fetch(url);
  assert.equal(failed.status, 503);
  assert.equal(await failed.text(), 'fail');
  assert.equal(persisted.users[0].balance, 0);

  for (let attempt = 0; attempt < 2; attempt++) {
    const retried = await fetch(url);
    assert.equal(retried.status, 200);
    assert.equal(await retried.text(), 'success');
  }
  assert.equal(persisted.users[0].balance, 1001);
  assert.equal(persisted.transactions.length, 1);
});

test('disabled EasyPay preserves the wallet and creates no pending payment', async t => {
  const app = await setup(t, createEpay({}));
  const owner = await app.login('owner');
  assert.deepEqual(await app.json('/wallet/recharge-options', owner), { enabled: false, minAmount: 100, maxAmount: 1000000, currency: 'CNY', channels: [] });
  assert.equal((await app.json('/wallet/recharges', owner, newOrder, 503)).code, 'EPAY_DISABLED');
  assert.deepEqual(await app.json('/wallet/recharges', owner), []);
  assert.deepEqual(await app.json('/wallet', owner), { balance: 0, transactions: [], withdrawals: [] });
  await app.notify({}, { status: 503, answer: 'fail' });
});

test('recharges have server-signed checkout, owner access, idempotent creation, and separate fulfillment', async t => {
  const app = await setup(t);
  const [owner, other, admin] = await Promise.all([app.login('owner'), app.login('other'), app.login('operator')]);
  await app.json('/wallet/recharges', {}, newOrder, 401);
  await app.json('/wallet/recharges', { cookie: owner.cookie }, newOrder, 403);
  await app.json('/wallet/recharges', owner, { ...newOrder, amount: 99 }, 400);
  await app.json('/wallet/recharges', owner, { ...newOrder, amount: 1000001 }, 400);
  await app.json('/wallet/recharges', owner, { ...newOrder, amount: '1001' }, 400);
  await app.json('/wallet/recharges', owner, { ...newOrder, channel: 'qqpay' }, 400);
  const [payment, duplicate] = await Promise.all([app.json('/wallet/recharges', owner, newOrder), app.json('/wallet/recharges', owner, newOrder)]);
  assert.deepEqual(payment, duplicate);
  const { order, checkoutUrl } = payment;
  assert.equal(order.status, 'awaiting_payment');
  assert.equal(order.currency, 'CNY');
  assert.equal(order.userId, owner.id);
  assert.equal(order.gatewayAccount, undefined);
  assert.equal(order.requestId, undefined);
  const url = new URL(checkoutUrl);
  const fields = Object.fromEntries(url.searchParams);
  assert.equal(url.origin + url.pathname, gateway.EPAY_URL);
  assert.equal(fields.sign, gatewaySignature(fields));
  assert.equal(fields.money, '10.01');
  assert.equal(fields.out_trade_no, order.outTradeNo);
  assert.equal(fields.notify_url, gateway.EPAY_PUBLIC_URL + notifyPath);
  assert.equal(fields.return_url, `${gateway.EPAY_PUBLIC_URL}/wallet?recharge=${order.id}`);
  assert.ok(!checkoutUrl.includes(gateway.EPAY_KEY));
  await app.json('/wallet/recharges', owner, { ...newOrder, amount: 1002 }, 409);
  await app.json(`/wallet/recharges/${order.id}`, other, undefined, 404);
  await app.json(`/wallet/recharges/${order.id}/checkout`, other, {}, 404);
  await app.json(`/orders/${order.id}`, other, undefined, 404);
  assert.deepEqual(await app.json(`/wallet/recharges/${order.id}/checkout`, owner, {}), payment);
  assert.equal((await app.json('/orders', owner))[0].type, '充值订单');
  assert.deepEqual((await app.json(`/orders/${order.id}`, owner)).recharge, order);
  assert.deepEqual(await app.json('/orders', other), []);
  await app.json('/admin/recharges', other, undefined, 403);
  assert.deepEqual(await app.json('/admin/recharges', admin), [{ ...order, userName: 'owner' }]);
  await app.json(`/admin/orders/${order.id}/decision`, admin, { action: 'fulfill' }, 404);
  await app.json(`/admin/orders/${order.id}/decision`, admin, { action: 'refund' }, 404);
  assert.deepEqual(await app.json('/admin/orders', admin), []);
});

test('only a matching gateway notification credits the wallet once across concurrency and restart', async t => {
  const app = await setup(t, createEpay(gateway), true);
  let owner = await app.login('owner');
  const { order } = await app.json('/wallet/recharges', owner, newOrder);
  const { order: second } = await app.json('/wallet/recharges', owner, { ...newOrder, requestId: 'recharge-request-02' });
  const valid = paidNotice(order);
  const returnPage = await app.returnPage(new URLSearchParams({ recharge: order.id, ...valid }));
  assert.equal(returnPage.status, 200);
  assert.match(await returnPage.text(), /<div id="app">/);
  for (const fields of [
    { ...valid, sign: '0'.repeat(32) }, { ...valid, money: '10.00' }, { ...valid, sign_type: 'RSA' },
    paidNotice(order, { money: '10.00' }), paidNotice(order, { money: '10.010' }), paidNotice(order, { pid: '7' }),
    paidNotice(order, { trade_status: 'WAIT_BUYER_PAY' }), paidNotice(order, { type: 'wxpay' }), paidNotice(order, { currency: 'USD' }),
    paidNotice(order, { out_trade_no: `R${'0'.repeat(28)}` })
  ]) await app.notify(fields, { answer: 'fail' });
  await app.notify([...Object.entries(valid), ['money','10.01']], { status: 400, answer: 'fail' });
  await app.notify(paidNotice(order, { name: '钱包充值&extra=1' }), { method: 'POST', status: 400, answer: 'fail' });
  assert.equal((await app.json(`/wallet/recharges/${order.id}`, owner)).status, 'awaiting_payment');
  assert.equal((await app.json('/wallet', owner)).balance, 0);
  await Promise.all(Array.from({ length: 8 }, (_, index) => app.notify(valid, { method: index % 2 ? 'POST' : 'GET' })));
  await app.notify(paidNotice(order, { trade_no: 'GW-CONFLICT' }), { answer: 'fail' });
  await app.notify(paidNotice(second), { answer: 'fail' });
  await app.restart();
  await app.notify(valid, { method: 'POST' });
  owner = await app.login('owner');
  const { balance, transactions } = await app.json('/wallet', owner);
  const paid = await app.json(`/wallet/recharges/${order.id}`, owner);
  assert.equal(balance, 1001);
  assert.equal(transactions.length, 1);
  assert.equal(paid.status, 'credited');
  assert.equal(paid.tradeNo, 'GW-001');
  assert.equal(paid.transactionId, transactions[0].id);
  const mailDb = JSON.parse(await app.persistedPayload());
  assert.equal(mailDb.emailOutbox.filter(row=>row.type==='recharge_credited').length,1,'first signed callback atomically enqueues one email');
  assert.equal(mailDb.emailOutbox.find(row=>row.type==='recharge_credited').transactionId,paid.transactionId);
  assert.equal(paid.paidAt, transactions[0].createdAt);
  assert.equal(transactions[0].orderId, paid.id);
  assert.equal(transactions[0].type, '在线充值');
  assert.equal(transactions[0].payment, '易支付');
  assert.equal(transactions[0].balance, 1001);
  assert.equal((await app.json('/wallet/recharges', owner, newOrder)).checkoutUrl, null);
  assert.equal((await app.json(`/wallet/recharges/${order.id}/checkout`, owner, {})).checkoutUrl, null);
  assert.equal((await app.json(`/wallet/recharges/${second.id}`, owner)).status, 'awaiting_payment');
  const admin = await app.login('operator');
  const audit = (await app.json('/admin/audit', admin)).filter(row => row.orderId === order.id);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].transactionId, paid.transactionId);
  assert.ok(!(await app.persistedPayload()).includes(gateway.EPAY_KEY));
});

test('pending orders retain their original merchant binding after configuration changes', async t => {
  const app = await setup(t);
  let owner = await app.login('owner');
  const { order } = await app.json('/wallet/recharges', owner, newOrder);
  await app.restart(createEpay({ ...gateway, EPAY_URL: 'https://another-gateway.example.test/submit.php' }));
  owner = await app.login('owner');
  await app.json(`/wallet/recharges/${order.id}/checkout`, owner, {}, 409);
  await app.notify(paidNotice(order), { answer: 'fail' });
  assert.equal((await app.json('/wallet', owner)).balance, 0);
});
