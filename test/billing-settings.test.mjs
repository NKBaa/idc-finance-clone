import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { createEpay } from '../src/epay.mjs';
import { addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';
import { SecretVault } from '../src/vault.mjs';
import { billingDiscountForAmount } from '../src/billing-settings.mjs';

test('billingSettings supports currency display, payment methods, presets, discounts and epay payAmount checkout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-billing-cfg-'));
  const store = await createTestStore();
  const vault = new SecretVault('billing-cfg-test-vault-key-32byt');
  store.write((db) => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write((db) => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-1234', role: 'customer' }));

  const gateway = {
    EPAY_ENABLED: '1',
    EPAY_URL: 'https://pay.example.test/submit.php',
    EPAY_PUBLIC_URL: 'https://idc.example.test',
    EPAY_PID: '1001',
    EPAY_KEY: 'epay-secret-key-test',
    EPAY_TYPES: 'alipay,wxpay,cloudpay',
  };
  const epay = createEpay(gateway);
  const app = createApp({ store, vault, epay, bootstrapAdmin: false });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const adminLogin = await fetch(base + '/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: 'admin@example.test', password: 'admin-password-123' }),
    });
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];
    const adminCsrf = (await adminLogin.json()).data.csrf;

    const saveRes = await fetch(base + '/admin/billing-settings', {
      method: 'PUT',
      headers: { cookie: adminCookie, 'x-csrf-token': adminCsrf, 'content-type': 'application/json' },
      body: JSON.stringify({
        confirmCompliance: true,
        displayCurrency: 'USD',
        minTopupYuan: 10,
        maxTopupYuan: 5000,
        presetAmounts: [10, 50, 100],
        amountDiscounts: [{ minAmountYuan: 100, discountPercent: 90 }],
        payMethods: [
          { id: 'alipay', name: '支付宝', type: 'alipay', icon: 'SiAlipay', enabled: true },
          { id: 'cloudpay', name: '云闪付', type: 'cloudpay', icon: 'LuCreditCard', minAmount: 20, enabled: true },
        ],
        gateways: {
          epay: { enabled: true, pid: '1001', key: 'epay-secret-key-test' },
          stripe: { enabled: true, publishableKey: 'pk_test_1', secretKey: 'sk_test_1' },
        },
      }),
    });
    assert.equal(saveRes.status, 200);
    const saved = (await saveRes.json()).data;
    assert.equal(saved.displayCurrency, 'CNY');
    assert.equal(saved.currencySymbol, '￥');
    assert.ok(saved.complianceConfirmedAt);
    assert.equal(saved.gateways.stripe.hasSecret, true);

    const custLogin = await fetch(base + '/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: 'user@example.test', password: 'user-password-1234' }),
    });
    const custCookie = custLogin.headers.get('set-cookie').split(';')[0];
    const custCsrf = (await custLogin.json()).data.csrf;

    const cfg = (await (await fetch(base + '/wallet/billing-config', { headers: { cookie: custCookie } })).json()).data;
    assert.deepEqual(cfg.presetAmounts, [10, 50, 100]);
    assert.equal(cfg.channels.some((c) => c.id === 'cloudpay'), true);

    // cloudpay minAmount is 20 yuan (2000 cents) -> 1000 cents should fail
    const tooSmall = await fetch(base + '/wallet/recharges', {
      method: 'POST',
      headers: { cookie: custCookie, 'x-csrf-token': custCsrf, 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 1000, channel: 'cloudpay', requestId: 'bill-req-too-small-1' }),
    });
    assert.equal(tooSmall.status, 400);

    // 100 yuan (10000 cents) gets 90% discount -> checkout money = 90.00
    const created = await fetch(base + '/wallet/recharges', {
      method: 'POST',
      headers: { cookie: custCookie, 'x-csrf-token': custCsrf, 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 10000, channel: 'alipay', requestId: 'bill-req-discount-1' }),
    });
    assert.equal(created.status, 200);
    const createdData = (await created.json()).data;
    const checkoutUrl = new URL(createdData.checkoutUrl);
    assert.equal(checkoutUrl.searchParams.get('money'), '90.00');

    // Epay notify with paid 90.00 credits full 100.00 (10000 cents)
    const notifyFields = {
      pid: '1001',
      out_trade_no: createdData.order.outTradeNo,
      trade_no: 'GW-DISC-1',
      type: 'alipay',
      name: '钱包充值',
      money: '90.00',
      trade_status: 'TRADE_SUCCESS',
    };
    const canonical = Object.keys(notifyFields).sort().map((k) => `${k}=${notifyFields[k]}`).join('&');
    const sign = createHash('md5').update(canonical + gateway.EPAY_KEY).digest('hex');
    const notifyUrl = new URL(base + '/payments/epay/notify');
    for (const [k, v] of Object.entries({ ...notifyFields, sign_type: 'MD5', sign })) notifyUrl.searchParams.set(k, v);
    const notifyRes = await fetch(notifyUrl);
    assert.equal(await notifyRes.text(), 'success');

    const wallet = (await (await fetch(base + '/wallet', { headers: { cookie: custCookie } })).json()).data;
    assert.equal(wallet.balance, 10000);

    assert.equal(billingDiscountForAmount({ amountDiscounts: [{ minAmountYuan: 100, discountPercent: 90 }] }, 10000).payCents, 9000);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
