import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { systemDiskQuote } from '../public/disk-pricing.js';
import { appSource } from './app-source.mjs';

test('system disk pricing rounds the entire increment, with a one-cent minimum', () => {
  assert.deepEqual(systemDiskQuote(250, 3, ''), { chargedCents: 8, monthlyDelta: 0 });
  assert.deepEqual(systemDiskQuote(1, 1, '2030-01-02', Date.parse('2030-01-01')), { chargedCents: 1, monthlyDelta: 1 });
  assert.equal(systemDiskQuote(0, 10, ''), null);
  assert.equal(systemDiskQuote(800, 10, '2030-01-01', Date.parse('2030-01-02')), null);
});

test('system disk dialog updates the price and submits the displayed limits', async () => {
  const start = appSource.indexOf("document.querySelectorAll('[data-resize]')");
  const end = appSource.indexOf("document.querySelectorAll('[data-data-disk]')", start);
  assert.ok(start >= 0 && end > start);
  let open, submit, change, request;
  const size = { value: '30', validity: { valid: true }, addEventListener(event, handler) { change = handler; } };
  const fields = { '[name="sizeGB"]': size, '#sd-charge-now': {}, '#sd-monthly-delta': {}, '#sd-next-monthly': {} };
  vm.runInNewContext(appSource.slice(start, end), {
    id: 42, isOwner: true, fixedBilling: true, sysDiskType: 'SSD', systemDiskQuote,
    item: { product: { disk: 20, addonPrices: { dataDisk: 800 } }, monthlyPrice: 1000,
      expiresAt: new Date(Date.now() + 15 * 86400000).toISOString() },
    t: String, e: String, requestId: () => 'test', formatMoney: cents => (cents / 100).toFixed(2), zNoticeCard: () => '',
    document: { querySelectorAll: () => [{ addEventListener(event, handler) { open = handler; } }] },
    dialog: { classList: { add() {} }, querySelector: selector => fields[selector] },
    modal(title, body, button, handler) { assert.match(body, /sd-charge-now/); submit = handler; },
    submitBackgroundTask: task => task(),
    api(path, method, body) { request = [path, method, structuredClone(body)]; },
  });
  open();
  assert.equal(fields['#sd-charge-now'].textContent, '0.40');
  size.value = '35';
  change();
  assert.equal(fields['#sd-charge-now'].textContent, '0.60');
  assert.equal(fields['#sd-monthly-delta'].textContent, '+1.20 / 月');
  assert.equal(fields['#sd-next-monthly'].textContent, '11.20 / 月');
  await submit({ sizeGB: size.value });
  assert.deepEqual(request, ['/instances/42/resize-disk', 'POST', {
    sizeGB: 35, requestId: 'sd-42-test', restartConfirmed: true, maxChargeCents: 60, monthlyDelta: 120,
  }]);
});
