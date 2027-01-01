import { addRow } from './store.mjs';
import { enqueueEmail } from './email-outbox.mjs';
import { paidInfo } from './payment-reconcile.mjs';

const HOUR = 3600000;
const DAY = 24 * HOUR;
const BEIJING_OFFSET = 8 * HOUR;
const MAX_LISTED = 10;

const yuan = (cents) => `${Math.trunc(cents / 100)}.${String(Math.abs(cents % 100)).padStart(2, '0')}`;

// 对账日按北京时间划分。
export const beijingDay = (time) => new Date(time + BEIJING_OFFSET).toISOString().slice(0, 10);
export const beijingDayStart = (day) => Date.parse(`${day}T00:00:00+08:00`);

const within = (iso, start, end) => {
  const time = Date.parse(iso || '');
  return time >= start && time < end;
};

function dailyReconcileEnabled(env = process.env) {
  return env.DAILY_RECONCILE_ENABLED !== '0';
}

// 北京时间几点生成前一天的报告。
function dailyReconcileHour(env = process.env) {
  const value = Number(env.DAILY_RECONCILE_HOUR);
  return Number.isFinite(value) && value >= 0 && value <= 23 ? Math.trunc(value) : 8;
}

// 服务停机跨天后，重启时最多补跑最近这么多天的报告（含昨天）；0 表示只生成昨天的。
function dailyReconcileBackfillDays(env = process.env) {
  if (env.DAILY_RECONCILE_BACKFILL_DAYS === undefined) return 7;
  const value = Number(env.DAILY_RECONCILE_BACKFILL_DAYS);
  return Number.isFinite(value) && value >= 0 ? Math.min(60, Math.trunc(value)) : 7;
}

export async function buildReconcileReport(db, { day, epay = null, currentTime = Date.now(), channelLimit = Infinity } = {}) {
  const start = beijingDayStart(day);
  const end = start + DAY;
  const transactions = db.transactions || [];
  const users = db.users || [];
  const dayTransactions = transactions.filter((row) => within(row.createdAt, start, end));
  const describe = (rows) => ({ count: rows.length, total: rows.reduce((sum, row) => sum + Number(row.amount || 0), 0) });

  // 1. 钱包流水：每个账户的流水必须首尾相接，并且余额等于流水合计。
  const byUser = new Map();
  for (const row of transactions) {
    if (!byUser.has(row.userId)) byUser.set(row.userId, []);
    byUser.get(row.userId).push(row);
  }
  const ledgerBreaks = [];
  const balanceMismatches = [];
  for (const [userId, rows] of byUser) {
    let running = 0;
    for (const row of rows.sort((a, b) => a.id - b.id)) {
      if (row.balance !== running + row.amount) ledgerBreaks.push({ userId, transactionId: row.id });
      running = row.balance;
    }
    if (users.find((user) => user.id === userId)?.balance !== running) balanceMismatches.push(userId);
  }
  for (const user of users) if (!byUser.has(user.id) && Number(user.balance || 0) !== 0) balanceMismatches.push(user.id);

  // 2. 钱包支付的订单必须有金额一致的扣款流水。
  const ledgerByOrder = new Map();
  for (const row of transactions) {
    if (!ledgerByOrder.has(row.orderId)) ledgerByOrder.set(row.orderId, []);
    ledgerByOrder.get(row.orderId).push(row);
  }
  const dayOrders = (db.orders || []).filter((row) => within(row.createdAt, start, end));
  const walletOrders = dayOrders.filter((row) => row.payment === '钱包' && Number(row.total) !== 0 && !['unpaid', 'cancelled'].includes(row.status));
  const unmatchedWalletOrders = walletOrders
    .filter((row) => !(ledgerByOrder.get(row.id) || []).some((entry) => entry.amount === -Number(row.total)))
    .map((row) => row.id);

  // 3. 在线充值：已到账的必须有流水，未到账的列出超过 24 小时的单子。
  const credited = (db.rechargeOrders || []).filter((row) => row.status === 'credited' && within(row.paidAt || row.createdAt, start, end));
  const creditedWithoutLedger = credited.filter((row) => !transactions.some((entry) => entry.id === row.transactionId)).map((row) => row.id);
  const staleAwaiting = (db.rechargeOrders || []).filter((row) => row.status === 'awaiting_payment' && start - Date.parse(row.createdAt || '') >= DAY);

  // 4. 支付渠道：向网关重新查询当天到账的充值单，核对金额与交易号。
  const channel = { enabled: Boolean(epay?.query && epay?.configured && epay.queryConfigured !== false && epay.account), checked: 0, matched: 0, mismatched: [], failed: [], pending: 0 };
  if (channel.enabled) {
    const queue = credited.slice(0, channelLimit);
    channel.pending = credited.length - queue.length;
    let index = 0;
    async function worker() {
      while (index < queue.length) {
        const row = queue[index++];
        if (row.gatewayAccount && row.gatewayAccount !== epay.account) { channel.failed.push(row.id); continue; }
        try {
          const paid = paidInfo(await epay.query(row.outTradeNo));
          if (!paid) { channel.failed.push(row.id); continue; }
          channel.checked += 1;
          if (paid.orderNo === row.outTradeNo && paid.amount === (row.payAmount ?? row.amount)
            && row.tradeNo === paid.tradeNo && (!paid.channel || paid.channel === row.channel)
            && (!paid.currency || paid.currency === row.currency)) channel.matched += 1;
          else channel.mismatched.push(row.id);
        } catch {
          channel.failed.push(row.id);
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(queue.length, 4) }, worker));
  }

  const received = credited.reduce((sum, row) => sum + (row.payAmount ?? row.amount), 0);
  const credit = describe(credited).total;
  const byPayment = {};
  for (const row of dayOrders) {
    byPayment[row.payment || '未标记'] ||= { count: 0, total: 0 };
    byPayment[row.payment || '未标记'].count += 1;
    byPayment[row.payment || '未标记'].total += Number(row.total || 0);
  }
  const byType = {};
  for (const row of dayTransactions) {
    byType[row.type || '未标记'] ||= { count: 0, total: 0 };
    byType[row.type || '未标记'].count += 1;
    byType[row.type || '未标记'].total += Number(row.amount || 0);
  }
  const pendingWithdrawals = (db.withdrawals || []).filter((row) => row.status === 'pending');

  const attention = [];
  if (ledgerBreaks.length) attention.push(`${ledgerBreaks.length} 处钱包流水的余额不连续（流水 #${ledgerBreaks.slice(0, MAX_LISTED).map((row) => row.transactionId).join('、#')}）`);
  if (balanceMismatches.length) attention.push(`${balanceMismatches.length} 个账户的钱包余额与流水合计不一致（用户 #${balanceMismatches.slice(0, MAX_LISTED).join('、#')}）`);
  if (unmatchedWalletOrders.length) attention.push(`${unmatchedWalletOrders.length} 笔钱包支付订单没有对应的扣款流水（订单 #${unmatchedWalletOrders.slice(0, MAX_LISTED).join('、#')}）`);
  if (creditedWithoutLedger.length) attention.push(`${creditedWithoutLedger.length} 笔已到账的在线充值没有对应的钱包流水（充值单 #${creditedWithoutLedger.slice(0, MAX_LISTED).join('、#')}）`);
  if (staleAwaiting.length) attention.push(`${staleAwaiting.length} 笔在线充值超过 24 小时仍未到账，请在支付网关后台核对`);
  if (channel.failed.length) attention.push(channel.failed.length + ' 笔渠道查单失败或商户已变更，请重新核对（充值单 #' + channel.failed.slice(0, MAX_LISTED).join('、#') + '）');
  if (channel.pending) attention.push(channel.pending + ' 笔待查询');
  if (channel.enabled && channel.mismatched.length) attention.push(`${channel.mismatched.length} 笔在线充值与支付网关的金额或交易号不一致（充值单 #${channel.mismatched.slice(0, MAX_LISTED).join('、#')}）`);

  return {
    day,
    generatedAt: new Date(currentTime).toISOString(),
    timezone: 'Asia/Shanghai',
    orders: { ...describe(dayOrders.map((row) => ({ amount: row.total }))), byPayment },
    wallet: { byType, inflow: describe(dayTransactions.filter((row) => row.amount > 0)), outflow: describe(dayTransactions.filter((row) => row.amount < 0)) },
    recharge: { received, credit, discount: credit - received },
    checks: {
      channelFailed: channel.failed, channelPending: channel.pending,
      ledgerBreaks: ledgerBreaks.length, balanceMismatches: balanceMismatches.length,
      unmatchedWalletOrders, creditedWithoutLedger, staleAwaiting: staleAwaiting.length,
      channelChecked: channel.checked, channelMatched: channel.matched, channelMismatched: channel.mismatched,
    },
    withdrawals: { pendingCount: pendingWithdrawals.length, pendingTotal: pendingWithdrawals.reduce((sum, row) => sum + Number(row.amount || 0), 0) },
    channelEnabled: channel.enabled,
    attention,
  };
}

export function reconcileSummary(report) {
  const parts = [];
  // 服务停机后补跑时，说明这份报告一并补了哪几天，运营才知道中间几天的报告也生成了。
  if (report.backfilledDays?.length) parts.push(`本次一并补跑 ${report.backfilledDays.length} 天（${report.backfilledDays[0]} 至 ${report.backfilledDays[report.backfilledDays.length - 1]}）`);
  parts.push(`当日订单 ${report.orders.count} 笔，合计 ¥${yuan(report.orders.total)}`,
    `钱包收入 ¥${yuan(report.wallet.inflow.total)}、支出 ¥${yuan(Math.abs(report.wallet.outflow.total))}`,
    `待处理提现 ${report.withdrawals.pendingCount} 笔，合计 ¥${yuan(report.withdrawals.pendingTotal)}`);
  if (report.channelEnabled) parts.push(`已向支付网关核对 ${report.checks.channelChecked} 笔在线充值，其中 ${report.checks.channelMatched} 笔一致`);
  else parts.push('未启用支付网关查单，在线充值未与网关核对');
  if (report.recharge) parts.push(`渠道实收 ¥${yuan(report.recharge.received)}，钱包入账 ¥${yuan(report.recharge.credit)}，优惠 ¥${yuan(report.recharge.discount)}`);
  return parts;
}

export function saveReconcileReport(db, report, email = null) {
  db.reconcileReports ||= [];
  db.reconcileReports = db.reconcileReports.filter((row) => row.day !== report.day);
  const row = addRow(db, 'reconcileReports', report);
  db.reconcileReports = db.reconcileReports.slice(0, 60);
  // 每个对账日只通知一次。
  if (email) enqueueEmail(db, email, { type: 'daily_reconcile', eventId: report.day, operatorCopy: true });
  return row;
}

// 生成前一天的报告；当天已生成过则跳过。
export async function runDailyReconcile(store, { email = null, epay = null, currentTime = Date.now(), env = process.env } = {}) {
  if (!dailyReconcileEnabled(env)) return { skipped: true, reason: 'disabled' };
  if (new Date(currentTime + BEIJING_OFFSET).getUTCHours() < dailyReconcileHour(env)) return { skipped: true, reason: 'before_hour' };
  const yesterday = beijingDay(currentTime - DAY);
  // 服务停机跨天后，昨天之前的几天也会缺报告：按 DAILY_RECONCILE_BACKFILL_DAYS 把缺失的日期一起补上，
  // 由远到近逐日生成。只发昨天那封邮件，避免一次重启发一堆历史邮件；昨天那份记录一并补了哪几天。
  const reportsByDay = new Map((store.read().reconcileReports || []).map(row => [row.day, row]));
  const backfill = Math.max(1, dailyReconcileBackfillDays(env));
  const missing = [];
  for (let offset = backfill - 1; offset >= 0; offset -= 1) {
    const day = beijingDay(currentTime - DAY * (offset + 1));
    if (!reportsByDay.has(day)) missing.push(day);
  }
  let report = reportsByDay.get(yesterday);
  if (!missing.length) return { skipped: true, reason: 'already_done', day: yesterday, report };
  const backfilled = missing.filter((day) => day !== yesterday);
  for (const day of missing) {
    const caughtUp = day !== yesterday;
    const built = await buildReconcileReport(store.read(), { day, epay, currentTime });
    if (caughtUp) built.caughtUp = true;
    else if (backfilled.length) built.backfilledDays = backfilled;
    const saved = await store.write(db => db.reconcileReports?.find(row => row.day === day)
      || saveReconcileReport(db, built, caughtUp ? null : email));
    if (!caughtUp) report = saved;
  }
  return { day: yesterday, report, backfilled };
}
