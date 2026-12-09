import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePriceYuan, priceCents, priceEnv, priceEnvStrict } from '../src/pricing.mjs';

test('price conversion handles decimals exactly and rejects malformed or oversized values', () => {
  // 按十进制字符串逐位换算，不经过浮点。
  assert.deepEqual(parsePriceYuan('0.2'), { cents: 20 });
  assert.deepEqual(parsePriceYuan('5'), { cents: 500 });
  assert.deepEqual(parsePriceYuan('1.005'), { cents: 101 }, 'third decimal is rounded half-up');
  assert.deepEqual(parsePriceYuan('1.004999'), { cents: 100 }, 'beyond the third decimal is truncated');
  assert.deepEqual(parsePriceYuan('0.01'), { cents: 1 });
  assert.deepEqual(parsePriceYuan(' 12.34 '), { cents: 1234 }, 'surrounding whitespace is ignored');
  // 不合法：指数、十六进制、前导小数点、负数、空、非数字。
  for (const bad of ['1e3', '0x10', '.5', '1.', '-1', 'abc', '', 'NaN', 'Infinity', '1,5']) {
    assert.equal(parsePriceYuan(bad).error, undefined === undefined ? parsePriceYuan(bad).error : null, bad);
    assert.ok(parsePriceYuan(bad).error, `${bad} must be rejected`);
  }
  // 过大：整数位超过 14 位或超出安全整数范围。
  assert.match(parsePriceYuan('12345678901234567').error, /金额过大/);
  assert.match(parsePriceYuan('9007199254740992').error, /金额过大/);
  // 旧接口保留静默回退行为（已有调用方依赖）。
  assert.equal(priceCents('abc', 7), 7);
  assert.equal(priceCents('0.2', 7), 20);
});

test('strict env pricing throws on a set-but-invalid variable and falls back only when unset', () => {
  const name = 'GLOBAL_UPGRADE_CPU_UNIT_PRICE';
  assert.equal(priceEnvStrict({}, name, 500), 500, 'unset → fallback');
  assert.equal(priceEnvStrict({ [`${name}_YUAN`]: '' }, name, 500), 500, 'blank → fallback');
  assert.equal(priceEnvStrict({ [`${name}_YUAN`]: '5' }, name, 500), 500);
  assert.equal(priceEnvStrict({ [`${name}_YUAN`]: '5', [`${name}_CENTS`]: '999' }, name, 500), 500, 'modern wins');
  assert.equal(priceEnvStrict({ [`${name}_CENTS`]: '300' }, name, 500), 300, 'legacy still honoured');
  assert.throws(() => priceEnvStrict({ [`${name}_YUAN`]: 'abc' }, name, 500), /GLOBAL_UPGRADE_CPU_UNIT_PRICE_YUAN 不是合法的金额：abc/);
  assert.throws(() => priceEnvStrict({ [`${name}_YUAN`]: '1e30' }, name, 500), /不是合法的金额/);
  assert.throws(() => priceEnvStrict({ [`${name}_YUAN`]: '12345678901234567' }, name, 500), /金额过大/);
  assert.throws(() => priceEnvStrict({ [`${name}_CENTS`]: '-5' }, name, 500), /非负整数分/);
  assert.throws(() => priceEnvStrict({ [`${name}_CENTS`]: '1.5' }, name, 500), /非负整数分/);
  // 对照：宽松版本对这些值静默回退。
  assert.equal(priceEnv({ [`${name}_YUAN`]: 'abc' }, name, 500), 500);
});
