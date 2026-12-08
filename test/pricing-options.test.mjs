import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeOptions, optionPrice } from '../src/pricing.mjs';

const integer = (value, field, min = 0, max = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(field);
  return value;
};
const invalid = field => { throw new Error(field); };

test('cloud options normalize defaults and supported choices', () => {
  assert.deepEqual(normalizeOptions(undefined, integer, invalid), {
    dataDisk: 0, ipv4: 1, ipv6: 0, securityGroup: false, discountCode: ''
  });
  assert.deepEqual(normalizeOptions({ dataDisk: 200, ipv4: 2, ipv6: 8, ddos: 20, securityGroup: true, discountCode: 'save10' }, integer, invalid, 50), {
    dataDisk: 200, ipv4: 2, ipv6: 8, ddosProtectionLevel: 50, securityGroup: true, discountCode: 'SAVE10'
  });
  assert.equal(normalizeOptions({ ddos: 100 }, integer, invalid).ddosProtectionLevel, undefined);
  for (const bad of [{ dataDisk: 150 }, { ipv4: 0 }, { ipv6: 6 }, { discountCode: 'x' }, { unknown: true }]) {
    assert.throws(() => normalizeOptions(bad, integer, invalid));
  }
});

test('cloud addon prices and discounts exclude the DDoS protection label', () => {
  const product = { addonPrices: { dataDisk: 100, ipv4: 500, ipv6: 500, ddos: 50 }, ddosProtectionLevel: 50 };
  assert.deepEqual(optionPrice(product, { dataDisk: 200, ipv4: 2, ipv6: 1, ddos: 100, securityGroup: true, discountCode: 'SAVE10' }, invalid), {
    monthly: 1200, discountRate: 10
  });
  assert.deepEqual(optionPrice(product, { dataDisk: 0, ipv4: 1, ipv6: 0, ddos: 10, securityGroup: false, discountCode: 'SAVE20' }, invalid), {
    monthly: 0, discountRate: 20
  });
});

test('cloud options preserve explicit securityGroupId when provided', () => {
  const normalized = normalizeOptions({ securityGroup: true, securityGroupId: 42 }, integer, invalid);
  assert.equal(normalized.securityGroup, true);
  assert.equal(normalized.securityGroupId, 42);
});
