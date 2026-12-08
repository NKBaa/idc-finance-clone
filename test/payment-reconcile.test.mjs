import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTestStore } from './test-store.mjs';
import { reconcilePendingPayments } from '../src/payment-reconcile.mjs';

test('active payment query credits a pending recharge exactly once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-epay-reconcile-'));
  const store = await createTestStore();
  let persisted = 0;
  store.persist = async () => { persisted += 1; };
  try {
    store.write(db => {
      db.users.push({ id: 1, username: 'user', name: 'User', passwordHash: 'hash', role: 'customer', balance: 0, createdAt: new Date().toISOString() });
      db.rechargeOrders.push({ id: 10, userId: 1, outTradeNo: 'R' + 'a'.repeat(28), amount: 1000, payAmount: 900, gatewayAccount: 'merchant-1', channel: 'alipay', status: 'awaiting_payment', createdAt: new Date(Date.now() - 300000).toISOString() });
    });
    const epay = {
      account: 'merchant-1', configured: true,
      query: async (out_trade_no) => ({ status: 'success', trade_no: 'TRADE-1', out_trade_no, money: '9.00' }),
    };
    const incorrect = await reconcilePendingPayments(store, {
      ...epay, query: async (out_trade_no) => ({ ...await epay.query(out_trade_no), money: '8.00' }),
    });
    assert.equal(incorrect.credited, 0);
    assert.equal(store.read().users[0].balance, 0);
    const first = await reconcilePendingPayments(store, epay, { email: { enabled: false, configured: false, operatorAddresses: [] } });
    assert.equal(first.credited, 1);
    assert.equal(store.read().users[0].balance, 1000);
    assert.equal(store.read().rechargeOrders[0].status, 'credited');
    assert.equal(store.read().transactions.length, 1);
    assert.equal(persisted, 3);
    const second = await reconcilePendingPayments(store, epay, { email: { enabled: false, configured: false, operatorAddresses: [] } });
    assert.equal(second.checked, 0);
    assert.equal(store.read().users[0].balance, 1000);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('limited reconciliation rotates past an old order still awaiting payment', async t => {
  const root = await mkdtemp(join(tmpdir(), 'idc-pay-fair-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await createTestStore();
  store.write(db => {
    db.users.push({ id: 1, role: 'customer', balance: 0 });
    for (const id of [10, 11]) db.rechargeOrders.push({
      id, userId: 1, amount: 100, payAmount: 100, channel: 'alipay', gatewayAccount: 'merchant',
      outTradeNo: String(id), status: 'awaiting_payment', createdAt: new Date(Date.now() - 300000).toISOString(),
    });
  });
  const queried = [];
  const gateway = {
    configured: true, account: 'merchant', async query(out_trade_no) {
      queried.push(out_trade_no);
      return out_trade_no === '11' ? { status: 'success', trade_no: 'PAID-11', money: '1.00', out_trade_no } : { status: 'pending' };
    },
  };
  assert.equal((await reconcilePendingPayments(store, gateway, { limit: 1 })).credited, 0);
  assert.equal((await reconcilePendingPayments(store, gateway, { limit: 1 })).credited, 1);
  assert.deepEqual(queried, ['10', '11']);
  assert.equal(store.read().users[0].balance, 100);
});
