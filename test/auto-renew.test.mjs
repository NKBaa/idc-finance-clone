import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createApp } from '../server.mjs';
import { createEpay } from '../src/epay.mjs';
import { createEmailWorker } from '../src/email-outbox.mjs';
import { SecretVault } from '../src/vault.mjs';
import { autoRenewDaysBefore, autoRenewEnabled, runAutoRenew } from '../src/auto-renew.mjs';
import { BILLING_MONTH } from '../src/refunds.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';

const DAY = 86400000;
const stamp = value => new Date(value).toISOString();

async function seed({ balance = 10000, autoRenew = true, expiresAt, status = 'active', monthlyPrice = 2000, extra = {} } = {}) {
  const store = await createTestStore();
  const currentTime = Date.now();
  const expires = expiresAt ?? (currentTime + 2 * DAY);
  let userId;
  let instanceId;
  let orderId;
  store.write((db) => {
    const user = addUser(db, { email: 'renew@example.test', name: 'Renew User', username: 'renewuser', password: 'password-123456' });
    user.balance = balance;
    userId = user.id;
    const order = addRow(db, 'orders', {
      userId, type: '新订单', status: 'fulfilled', productId: 1,
      product: { id: 1, name: 'Demo', monthlyPrice }, months: 1, quantity: 1,
      total: monthlyPrice, payment: '钱包', instanceIds: [], ddosPricingMode: 'label-only',
    });
    orderId = order.id;
    const instance = addRow(db, 'instances', {
      userId, orderId, productId: 1, product: { id: 1, name: 'Demo', monthlyPrice },
      kind: 'cloud', status, autoRenew, monthlyPrice, image: 'Ubuntu',
      serviceStartedAt: stamp(currentTime - DAY), expiresAt: stamp(expires), ...extra,
    });
    instanceId = instance.id;
    order.instanceIds = [instanceId];
  });
  return { store, currentTime, userId, instanceId, orderId };
}

const instanceOf = (store, id) => store.read().instances.find((row) => row.id === id);
const userOf = (store, id) => store.read().users.find((row) => row.id === id);

test('auto renew charges wallet and extends expiry by one billing month', async () => {
  const { store, currentTime, userId, instanceId } = await seed();
  const before = instanceOf(store, instanceId);
  const summary = runAutoRenew(store, { currentTime, daysBefore: 3 });

  assert.equal(summary.renewed, 1);
  assert.equal(summary.insufficient, 0);
  const renewed = instanceOf(store, instanceId);
  const expectedEnd = Date.parse(before.expiresAt) + BILLING_MONTH;
  assert.equal(Date.parse(renewed.expiresAt), expectedEnd);
  assert.equal(userOf(store, userId).balance, 10000 - 2000);
  assert.equal(renewed.autoRenewError, '');

  const orders = store.read().orders.filter((row) => row.type === '续费订单');
  assert.equal(orders.length, 1);
  assert.equal(orders[0].total, 2000);
  assert.equal(orders[0].status, 'fulfilled');
  assert.deepEqual(orders[0].instanceIds, [instanceId]);
  assert.equal(Date.parse(orders[0].servicePeriod.endAt), expectedEnd);

  const transaction = store.read().transactions.find((row) => row.orderId === orders[0].id);
  assert.equal(transaction.amount, -2000);
  assert.equal(transaction.note, '自动续费扣款');
});

test('running the job twice in the same window does not charge twice', async () => {
  const { store, currentTime, userId } = await seed();
  const first = runAutoRenew(store, { currentTime, daysBefore: 3 });
  const second = runAutoRenew(store, { currentTime, daysBefore: 3 });

  assert.equal(first.renewed, 1);
  assert.equal(second.renewed, 0);
  assert.equal(userOf(store, userId).balance, 8000);
  assert.equal(store.read().orders.filter((row) => row.type === '续费订单').length, 1);
});

test('autoRenew disabled on the instance leaves wallet and expiry untouched', async () => {
  const { store, currentTime, userId, instanceId } = await seed({ autoRenew: false });
  const before = instanceOf(store, instanceId);

  const summary = runAutoRenew(store, { currentTime, daysBefore: 3 });

  assert.equal(summary.renewed, 0);
  assert.equal(userOf(store, userId).balance, 10000);
  assert.equal(instanceOf(store, instanceId).expiresAt, before.expiresAt);
});

test('insufficient wallet balance skips renewal and records the reason', async () => {
  const { store, currentTime, userId, instanceId } = await seed({ balance: 1000 });
  const before = instanceOf(store, instanceId);

  const summary = runAutoRenew(store, { currentTime, daysBefore: 3 });

  assert.equal(summary.renewed, 0);
  assert.equal(summary.insufficient, 1);
  assert.equal(userOf(store, userId).balance, 1000);
  assert.equal(instanceOf(store, instanceId).expiresAt, before.expiresAt);
  assert.match(instanceOf(store, instanceId).autoRenewError, /余额不足/);
});

test('instances outside the renewal window are skipped', async () => {
  const { store, currentTime, userId } = await seed({ expiresAt: Date.now() + 20 * DAY });

  const summary = runAutoRenew(store, { currentTime, daysBefore: 3 });

  assert.equal(summary.renewed, 0);
  assert.equal(userOf(store, userId).balance, 10000);
});

test('expired instance is reactivated and lifecycle fields are cleared', async () => {
  const currentTime = Date.now();
  const { store, instanceId } = await seed({
    status: 'expired',
    extra: { expiredAt: stamp(currentTime - DAY), graceUntil: stamp(currentTime + 6 * DAY), expiryWarningAt: stamp(currentTime - 2 * DAY) },
  });

  const summary = runAutoRenew(store, { currentTime, daysBefore: 3 });

  assert.equal(summary.renewed, 1);
  const renewed = instanceOf(store, instanceId);
  assert.equal(renewed.status, 'active');
  assert.equal(renewed.expiredAt, '');
  assert.equal(renewed.graceUntil, '');
  assert.equal(renewed.expiryWarningAt, '');
  assert.equal(renewed.lifecycleAction, '');
});

test('instances blocked by pending lifecycle or billing work are not charged', async () => {
  const { store, currentTime, userId } = await seed({ extra: { lifecycleAction: 'destroy' } });

  const summary = runAutoRenew(store, { currentTime, daysBefore: 3 });

  assert.equal(summary.renewed, 0);
  assert.equal(summary.blocked, 1);
  assert.equal(userOf(store, userId).balance, 10000);
});

test('renewal window is clamped below one billing month and can be disabled', () => {
  assert.equal(autoRenewDaysBefore({}), 3);
  assert.equal(autoRenewDaysBefore({ AUTO_RENEW_DAYS_BEFORE: '60' }), 29);
  assert.equal(autoRenewDaysBefore({ AUTO_RENEW_DAYS_BEFORE: '-5' }), 3);
  assert.equal(autoRenewDaysBefore({ AUTO_RENEW_DAYS_BEFORE: 'abc' }), 3);
  assert.equal(autoRenewEnabled({ AUTO_RENEW_ENABLED: '0' }), false);
  assert.equal(autoRenewEnabled({}), true);
});

test('public branding exposes the effective auto-renew policy', async () => {
  const store = await createTestStore();
  const vault = new SecretVault('auto-renew-branding-test-vault-key-32bytes');
  const app = createApp({ store, vault, epay: createEpay({}), bootstrapAdmin: false });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/v1/branding`;
  const policy = async () => (await (await fetch(url)).json()).data.autoRenew;
  const previous = { AUTO_RENEW_ENABLED: process.env.AUTO_RENEW_ENABLED, AUTO_RENEW_DAYS_BEFORE: process.env.AUTO_RENEW_DAYS_BEFORE };
  try {
    delete process.env.AUTO_RENEW_ENABLED;
    delete process.env.AUTO_RENEW_DAYS_BEFORE;
    assert.deepEqual(await policy(), { enabled: true, daysBefore: 3 });
    process.env.AUTO_RENEW_DAYS_BEFORE = '7';
    assert.deepEqual(await policy(), { enabled: true, daysBefore: 7 });
    process.env.AUTO_RENEW_ENABLED = '0';
    assert.deepEqual(await policy(), { enabled: false, daysBefore: 7 });
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    server.close();
  }
});

test('renewal and skipped-renewal emails are queued once per expiry', async () => {
  const sent = [];
  const email = { enabled: true, configured: true, operatorAddresses: [], async send(message) { sent.push(message); } };
  const verify = store => store.write(db => { db.users.find(row => row.username === 'renewuser').emailVerifiedAt = new Date().toISOString(); });

  const renewed = await seed();
  verify(renewed.store);
  assert.equal(runAutoRenew(renewed.store, { currentTime: renewed.currentTime, daysBefore: 3, email }).renewed, 1);
  runAutoRenew(renewed.store, { currentTime: renewed.currentTime + 1000, daysBefore: 3, email });
  assert.deepEqual(renewed.store.read().emailOutbox.map(row => row.type), ['auto_renewed']);
  await createEmailWorker(renewed.store, email).drain();
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /自动续费成功/);
  assert.match(sent[0].text, /实例 #\d+（Demo）已自动续费：已从钱包扣除人民币 20\.00 元/);

  const quiet = await seed();
  verify(quiet.store);
  assert.equal(runAutoRenew(quiet.store, { currentTime: quiet.currentTime, daysBefore: 3, email, notify: false }).renewed, 1);
  assert.equal(quiet.store.read().emailOutbox.length, 0);

  const broke = await seed({ balance: 0 });
  verify(broke.store);
  runAutoRenew(broke.store, { currentTime: broke.currentTime, daysBefore: 3, email });
  runAutoRenew(broke.store, { currentTime: broke.currentTime + 1000, daysBefore: 3, email });
  assert.deepEqual(broke.store.read().emailOutbox.map(row => row.type), ['auto_renew_skipped']);
  await createEmailWorker(broke.store, email).drain();
  assert.equal(sent.length, 2);
  assert.match(sent[1].subject, /自动续费未执行/);
  assert.match(sent[1].text, /将于 .*（北京时间）到期，但自动续费没有执行。原因：钱包余额不足/);
});
