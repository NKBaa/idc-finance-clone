import test from 'node:test';
import assert from 'node:assert/strict';
import { appSource } from './app-source.mjs';

const start = appSource.indexOf('async function productModal(');
const end = appSource.indexOf('\nfunction noticesAdminModal', start);
const productEditor = appSource.slice(start, end);

test('product editor separates fixed and dynamic configuration panels', () => {
  assert.notEqual(start, -1);
  assert.ok(productEditor.indexOf('class="product-editor"') < productEditor.indexOf('<details><summary>高级选项'));
  for (const name of ['name', 'kind', 'region', 'family', 'nodeId', 'networkMode', 'billingMode', 'stock']) {
    assert.match(productEditor, new RegExp(`input\\('${name}'|select\\('${name}'`), `${name} remains a primary setting`);
  }
  assert.match(productEditor, /data-product-billing="fixed"[\s\S]*?固定月价（元）[\s\S]*?resourceFields\.map/);
  assert.match(productEditor, /data-product-billing="dynamic"[\s\S]*?dynamicMonthlyPrice[\s\S]*?dynamicResources/);
  assert.match(productEditor, /panel\.hidden = panel\.disabled = panel\.dataset\.productBilling !== billing\.value/);
  assert.match(productEditor, /Number\(dynamic \? values\.dynamicMonthlyPrice : values\.monthlyPrice\)/);
  assert.match(productEditor, /values\[dynamic \? `\$\{key\}-default` : key\]/);
  assert.match(productEditor, /if \(dynamic\) body\.resources = Object\.fromEntries/);
  assert.match(productEditor, /draft\?\.billingMode === 'dynamic' && !Object\.hasOwn\(draft, 'dynamicMonthlyPrice'\)/);
  assert.match(productEditor, /高级选项 <small>网络限制、硬件信息、附加项及升降级价格<\/small>/);
  assert.match(productEditor, /form\.addEventListener\('invalid',[\s\S]*?section\.open = true/);
});
