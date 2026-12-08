import { addRow, log, now } from './store.mjs';
import { enqueueEmail } from './email-outbox.mjs';
import { parseEpayMoney } from './epay.mjs';

export function paidInfo(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const data = payload.data && typeof payload.data === 'object' ? payload.data : payload;
  const status = String(data.trade_status || data.status || data.state || '').toUpperCase();
  if (!['TRADE_SUCCESS', 'TRADE_FINISHED', 'SUCCESS', 'PAID', '1'].includes(status)) return null;
  const tradeNo = String(data.trade_no || data.tradeNo || '');
  const orderNo = String(data.out_trade_no || data.outTradeNo || '');
  const amount = parseEpayMoney(String(data.money ?? ''));
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(tradeNo) || !orderNo || amount === null) return null;
  return { tradeNo, orderNo, amount, channel: data.type, currency: data.currency };
}

export async function reconcilePendingPayments(store, epay, { email = null, limit = 20, minAgeMs = 120000 } = {}) {
  if (!epay?.query || !epay?.configured || !epay.account || epay.queryConfigured === false) return { checked: 0, credited: 0, errors: 0 };
  await store.persist?.();
  const account = epay.account;
  const candidates = store.read().rechargeOrders
    .filter((order) => order.gatewayAccount === account && order.status === 'awaiting_payment' && Date.now() - Date.parse(order.createdAt || 0) >= minAgeMs)
    .sort((a, b) => String(a.lastReconcileAttemptAt || '').localeCompare(String(b.lastReconcileAttemptAt || '')) || a.id - b.id)
    .slice(0, limit);
  if (candidates.length) {
    const ids = new Set(candidates.map(row => row.id));
    const attemptedAt = now();
    store.write(db => {
      for (const order of db.rechargeOrders) if (ids.has(order.id)) order.lastReconcileAttemptAt = attemptedAt;
    });
  }
  let credited = 0;
  let errors = 0;
  for (const order of candidates) {
    try {
      const payload = await epay.query(order.outTradeNo);
      const paid = paidInfo(payload);
      if (!paid || paid.orderNo !== order.outTradeNo || epay.account !== account) continue;
      const changed = store.write((db) => {
        const row = db.rechargeOrders.find((item) => item.id === order.id);
        if (!row || row.gatewayAccount !== account || row.status !== 'awaiting_payment' || row.outTradeNo !== paid.orderNo
          || (row.payAmount ?? row.amount) !== paid.amount || (paid.channel !== undefined && row.channel !== paid.channel)
          || (paid.currency !== undefined && row.currency !== paid.currency)
          || db.rechargeOrders.some((item) => item.gatewayAccount === account && item.tradeNo === paid.tradeNo)) return;
        const user = db.users.find((item) => item.id === row.userId);
        const balance = Number(user?.balance || 0) + row.amount;
        if (!user || !Number.isSafeInteger(balance)) return;
        user.balance = balance;
        row.status = 'credited';
        row.tradeNo = paid.tradeNo;
        row.paidAt = now();
        const ledger = addRow(db, 'transactions', { userId: user.id, amount: row.amount, balance, type: '在线充值', note: '易支付主动查单到账', orderId: row.id, actorId: null, payment: '易支付', tradeNo: paid.tradeNo });
        row.transactionId = ledger.id;
        const job = email ? enqueueEmail(db, email, { type: 'recharge_credited', eventId: ledger.id, userId: user.id, orderId: row.id, transactionId: ledger.id }) : null;
        log(db, user, `钱包充值单 #${row.id} 主动查单到账`, { orderId: row.id, transactionId: ledger.id, source: 'epay-query', ...(job ? { emailJobId: job.id } : {}) });
        return true;
      });
      if (changed) {
        await store.persist?.();
        credited += 1;
      }
    } catch {
      errors += 1;
    }
  }
  return { checked: candidates.length, credited, errors };
}
