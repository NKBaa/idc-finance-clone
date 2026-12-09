import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { createEmailWorker } from '../src/email-outbox.mjs';
import { beijingDay, buildReconcileReport, runDailyReconcile } from '../src/daily-reconcile.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';

const DAY = 86400000;
const HOUR = 3600000;
// 2026-12-08 全天（北京时间）。
const DAY_START = Date.parse('2026-12-08T00:00:00+08:00');
const at = hours => new Date(DAY_START + hours * HOUR).toISOString();

async function seed() {
  const store = await createTestStore();
  let userId;
  let adminId;
  store.write(db => {
    const user = addUser(db, { email: 'buyer@example.test', name: 'Buyer', username: 'buyer', password: 'password-123456' });
    userId = user.id;
    const admin = addUser(db, { email: 'admin@example.test', name: 'Admin', username: 'admin', password: 'admin-password-123', role: 'admin' });
    admin.emailVerifiedAt = new Date().toISOString();
    adminId = admin.id;
    // 当天之前的余额 100 元。
    addRow(db, 'transactions', { userId, amount: 10000, balance: 10000, type: '人工充值', createdAt: at(-5) });
    // 当天：充值 50 元、钱包下单扣 30 元（订单与流水对应）。
    const credit = addRow(db, 'transactions', { userId, amount: 5000, balance: 15000, type: '人工充值', createdAt: at(1) });
    addRow(db, 'orders', { userId, type: '新订单', status: 'fulfilled', months: 1, quantity: 1, total: 3000, payment: '钱包', instanceIds: [], createdAt: at(2) });
    const order = db.orders[0];
    addRow(db, 'transactions', { userId, amount: -3000, balance: 12000, type: '订单扣款', orderId: order.id, createdAt: at(2.1) });
    // 一笔钱包订单没有扣款流水。
    addRow(db, 'orders', { userId, type: '新订单', status: 'fulfilled', months: 1, quantity: 1, total: 4000, payment: '钱包', instanceIds: [], createdAt: at(3) });
    // 一笔未支付订单和另一天的订单不计入核对。
    addRow(db, 'orders', { userId, type: '新订单', status: 'unpaid', months: 1, quantity: 1, total: 9000, payment: '钱包', instanceIds: [], createdAt: at(3) });
    addRow(db, 'orders', { userId, type: '新订单', status: 'fulfilled', months: 1, quantity: 1, total: 7000, payment: '钱包', instanceIds: [], createdAt: at(30) });
    // 易支付充值：两笔当天到账（一笔有流水、一笔没有），一笔超过 24 小时仍未到账。
    addRow(db, 'rechargeOrders', { userId, amount: 2000, status: 'credited', outTradeNo: 'PAY-OK', tradeNo: 'GW-1', gatewayAccount: 'merchant', channel: 'alipay', paidAt: at(4), transactionId: credit.id, createdAt: at(4) });
    addRow(db, 'rechargeOrders', { userId, amount: 800, status: 'credited', outTradeNo: 'PAY-NOLEDGER', tradeNo: 'GW-2', gatewayAccount: 'merchant', channel: 'alipay', paidAt: at(5), createdAt: at(5) });
    addRow(db, 'rechargeOrders', { userId, amount: 1500, status: 'awaiting_payment', outTradeNo: 'PAY-STALE', gatewayAccount: 'merchant', channel: 'alipay', createdAt: at(-30) });
    addRow(db, 'rechargeOrders', { userId, amount: 1500, status: 'awaiting_payment', outTradeNo: 'PAY-FRESH', gatewayAccount: 'merchant', channel: 'alipay', createdAt: at(20) });
    addRow(db, 'withdrawals', { userId, amount: 1000, destination: '支付宝', status: 'pending', createdAt: at(6) });
    user.balance = 12000;
  });
  return { store, userId, adminId };
}

test('daily reconcile checks the wallet ledger, wallet orders, top-ups and the payment gateway', async () => {
  const { store, userId } = await seed();
  const calls = [];
  const epay = {
    configured: true, queryConfigured: true, account: 'merchant',
    async query(outTradeNo) {
      calls.push(outTradeNo);
      return { trade_status: 'TRADE_SUCCESS', trade_no: outTradeNo === 'PAY-OK' ? 'GW-1' : 'GW-OTHER', out_trade_no: outTradeNo, money: '20.00' };
    },
  };
  const report = await buildReconcileReport(store.read(), { day: '2026-12-08', epay, currentTime: DAY_START + DAY + HOUR });
  assert.equal(report.day, '2026-12-08');
  // 当天订单 3 笔：3000 + 4000 + 9000（未支付的仍计入订单统计；30 小时后的那笔属于次日）。
  assert.equal(report.orders.count, 3);
  assert.equal(report.orders.total, 16000);
  assert.deepEqual(report.orders.byPayment['钱包'], { count: 3, total: 16000 });
  assert.deepEqual(report.wallet.inflow, { count: 1, total: 5000 });
  assert.deepEqual(report.wallet.outflow, { count: 1, total: -3000 });
  assert.deepEqual(report.withdrawals, { pendingCount: 1, pendingTotal: 1000 });
  assert.equal(report.checks.ledgerBreaks, 0);
  assert.equal(report.checks.balanceMismatches, 0);
  assert.equal(report.checks.unmatchedWalletOrders.length, 1, 'the order without a ledger entry is listed, the unpaid one is not');
  assert.equal(report.checks.creditedWithoutLedger.length, 1);
  assert.equal(report.checks.staleAwaiting, 1);
  assert.equal(report.channelEnabled, true);
  assert.equal(report.checks.channelChecked, 2);
  assert.equal(report.checks.channelMatched, 1);
  assert.equal(report.checks.channelMismatched.length, 1);
  assert.deepEqual(calls.sort(), ['PAY-NOLEDGER', 'PAY-OK']);
  assert.equal(report.attention.length, 4);
  assert.ok(report.attention.some(item => item.includes('钱包支付订单')));
  assert.ok(report.attention.some(item => item.includes('支付网关')));

  // 流水被改动或余额被改动时必须能发现。
  store.write(db => {
    db.transactions.find(row => row.amount === -3000).balance -= 100;
    db.users.find(row => row.id === userId).balance += 500;
  });
  const tampered = await buildReconcileReport(store.read(), { day: '2026-12-08', epay: null });
  assert.equal(tampered.checks.ledgerBreaks, 1);
  assert.equal(tampered.checks.balanceMismatches, 1);
  assert.equal(tampered.channelEnabled, false);

  const clean = await createTestStore();
  const empty = await buildReconcileReport(clean.read(), { day: '2026-12-08', epay: null });
  assert.deepEqual(empty.attention, []);
  assert.equal(empty.orders.count, 0);
});

test('the daily run reports the previous Beijing day once and emails an operator summary', async () => {
  const sent = [];
  const { store } = await seed();
  const email = { enabled: true, configured: true, operatorAddresses: ['ops@example.test'], async send(message) { sent.push(message); } };
  const beijing = (day, hour) => Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00+08:00`);
  assert.equal(beijingDay(beijing('2026-12-09', 1)), '2026-12-09');

  // 默认 8 点之前不生成；关闭后也不生成。
  assert.deepEqual(await runDailyReconcile(store, { email, currentTime: beijing('2026-12-09', 7) }), { skipped: true, reason: 'before_hour' });
  assert.deepEqual(await runDailyReconcile(store, { email, currentTime: beijing('2026-12-09', 9), env: { DAILY_RECONCILE_ENABLED: '0' } }), { skipped: true, reason: 'disabled' });

  const run = await runDailyReconcile(store, { email, currentTime: beijing('2026-12-09', 9), env: { DAILY_RECONCILE_HOUR: '9', DAILY_RECONCILE_BACKFILL_DAYS: '1' } });
  assert.equal(run.day, '2026-12-08');
  assert.deepEqual(run.backfilled, []);
  const again = await runDailyReconcile(store, { email, currentTime: beijing('2026-12-09', 12), env: { DAILY_RECONCILE_HOUR: '9', DAILY_RECONCILE_BACKFILL_DAYS: '1' } });
  assert.equal(again.reason, 'already_done');
  assert.equal(store.read().reconcileReports.length, 1);
  const jobs = store.read().emailOutbox.filter(row => row.type === 'daily_reconcile');
  assert.deepEqual(jobs.map(row => row.to).sort(), ['admin@example.test', 'ops@example.test']);
  assert.equal(jobs[0].userId, undefined, 'the report goes to operators, not to an account owner');
  await createEmailWorker(store, email).drain();
  assert.equal(sent.length, 2);
  assert.match(sent[0].subject, /每日资金对账/);
  assert.match(sent[0].text, /2026-12-08 资金对账报告（北京时间）\n当日订单 3 笔，合计 ¥160\.00\n钱包收入 ¥50\.00、支出 ¥30\.00\n待处理提现 1 笔，合计 ¥10\.00\n未启用支付网关查单/);
  assert.match(sent[0].text, /需要关注：\n- .*钱包支付订单/);
});

test('a run after downtime backfills the missing days and emails only the latest report', async () => {
  const sent = [];
  const { store } = await seed();
  const email = { enabled: true, configured: true, operatorAddresses: ['ops@example.test'], async send(message) { sent.push(message); } };
  const beijing = (day, hour) => Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00+08:00`);
  const env = { DAILY_RECONCILE_HOUR: '8' };
  // 服务从 12-09 早上停到 12-12 早上：12-08、12-09、12-10、12-11 四天都没有报告。
  const run = await runDailyReconcile(store, { email, currentTime: beijing('2026-12-12', 9), env });
  assert.equal(run.day, '2026-12-11');
  assert.deepEqual(run.backfilled, ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10']);
  const reports = store.read().reconcileReports;
  assert.equal(reports.length, 7, 'yesterday plus the six preceding days');
  assert.deepEqual(reports.map(row => row.day).sort(), ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']);
  assert.ok(reports.filter(row => row.day !== '2026-12-11').every(row => row.caughtUp === true), 'backfilled reports are marked');
  assert.deepEqual(reports.find(row => row.day === '2026-12-11').backfilledDays, ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10']);
  // 只发昨天那封，不补发历史邮件。
  const jobs = store.read().emailOutbox.filter(row => row.type === 'daily_reconcile');
  assert.equal(jobs.length, 2, 'one operator copy per recipient for yesterday only');
  assert.ok(jobs.every(row => String(row.eventKey).includes('2026-12-11')));
  await createEmailWorker(store, email).drain();
  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /2026-12-11 资金对账报告/);
  assert.match(sent[0].text, /一并补跑 6 天/);
  // 补跑范围之外的日期不会无限回溯；设为 0 时只生成昨天。
  const { store: fresh } = await seed();
  const only = await runDailyReconcile(fresh, { email: null, currentTime: beijing('2026-12-12', 9), env: { ...env, DAILY_RECONCILE_BACKFILL_DAYS: '0' } });
  assert.equal(fresh.read().reconcileReports.length, 1);
  assert.equal(only.day, '2026-12-11');
  const bounded = await runDailyReconcile(await (async () => { const s = await seed(); return s.store; })(), { email: null, currentTime: beijing('2026-12-12', 9), env: { ...env, DAILY_RECONCILE_BACKFILL_DAYS: '999' } });
  assert.ok(bounded.backfilled.length <= 59, 'the backfill window is capped');
});

test('admins can list reports and reconcile a chosen day through the API', async t => {
  const { store } = await seed();
  const app = createApp({ store, bootstrapAdmin: false });
  const server = createServer(app);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const signIn = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: 'admin', password: 'admin-password-123' }) });
  const cookie = signIn.headers.get('set-cookie').split(';')[0];
  const { data: { csrf } } = await signIn.json();
  const call = async (path, body) => {
    const response = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  };
  assert.deepEqual((await call('/admin/reconcile-reports')).body.data, { reports: [] });
  const run = await call('/admin/reconcile-reports/run', { day: '2026-12-08' });
  assert.equal(run.status, 200);
  assert.equal(run.body.data.day, '2026-12-08');
  assert.equal(run.body.data.checks.unmatchedWalletOrders.length, 1);
  for (const day of ['2026-02-30', '20261208', '2099-01-01', 123]) {
    assert.equal((await call('/admin/reconcile-reports/run', { day })).status, 400, `rejects ${day}`);
  }
  const listed = await call('/admin/reconcile-reports');
  assert.equal(listed.body.data.reports.length, 1);
  assert.equal(listed.body.data.reports[0].day, '2026-12-08');
});
