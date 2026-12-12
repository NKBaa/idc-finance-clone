import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { appSource } from './app-source.mjs';

const start = appSource.indexOf('async function productModal(');
const end = appSource.indexOf('\nfunction noticesAdminModal', start);
const productEditor = appSource.slice(start, end);

test('product editor separates fixed and dynamic configuration panels', () => {
  assert.notEqual(start, -1);
  assert.match(productEditor, /\['details', '商品资料'\], \['pricing', '规格与价格'\], \['advanced', '高级设置'\]/);
  for (const name of ['name', 'kind', 'region', 'family', 'nodeId', 'networkMode', 'billingMode', 'stock']) {
    assert.match(productEditor, new RegExp(`input\\('${name}'|select\\('${name}'`), `${name} remains a primary setting`);
  }
  assert.match(productEditor, /data-product-billing="fixed"[\s\S]*?固定月价（元）[\s\S]*?resourceFields\.map/);
  assert.match(productEditor, /data-product-billing="dynamic"[\s\S]*?dynamicMonthlyPrice[\s\S]*?dynamicResources/);
  assert.match(productEditor, /panel\.hidden = panel\.disabled = panel\.dataset\.productBilling !== billing\.value/);
  assert.match(productEditor, /Number\(dynamic \? values\.dynamicMonthlyPrice : values\.monthlyPrice\)/);
  assert.match(productEditor, /values\[dynamic \? `\$\{key\}-default` : key\]/);
  assert.match(productEditor, /resourceInput = \(key, name = key\) => input\(name,/);
  assert.match(productEditor, /resourceInput\(key, `\$\{key\}-default`\)/);
  assert.match(productEditor, /if \(dynamic\) body\.resources = Object\.fromEntries/);
  assert.match(productEditor, /draft\?\.billingMode === 'dynamic' && !Object\.hasOwn\(draft, 'dynamicMonthlyPrice'\)/);
  assert.match(productEditor, /pane\('pricing'\)[\s\S]*?附加项与升降级价格[\s\S]*?pane\('advanced'\)/);
  assert.match(productEditor, /bindConfigErrors\(form, control => \{\s*const panel = control\.closest\('\[data-wizard-pane\]'\);\s*if \(panel\?\.hidden\) showSection\(panel\.dataset\.wizardPane\);\s*\}, productErrorField\)/);
});

test('product resize prices preserve explicit zero and keep unlimited traffic separate', () => {
  const resources = productEditor.match(/const upgradeResources = .*?;/)?.[0];
  const assignment = productEditor.match(/body\.upgradeUnitPrices = [\s\S]*?\}\)\);/)?.[0];
  assert.ok(resources && assignment);
  const values = { 'upgradePrice-cpu': '0', 'upgradePrice-memory': '1.25', 'upgradePrice-bandwidth': '', 'upgradePrice-unlimitedTraffic': '3.80' };
  const prices = (dynamic, upgradePriceMode) => {
    const body = {};
    runInNewContext(`${resources}\n${assignment}`, { body, dynamic, values: { ...values, upgradePriceMode } });
    return { ...body.upgradeUnitPrices };
  };
  const custom = { cpu: 0, memory: 125, bandwidth: null, traffic: null, unlimitedTraffic: 380 };
  assert.deepEqual(prices(true, 'custom'), custom);
  assert.deepEqual(prices(false, undefined), custom);
  assert.deepEqual(prices(true, 'inherit'), { ...custom, cpu: null, memory: null });
});
