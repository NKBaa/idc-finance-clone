import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createTranslator } from '../public/i18n-core.js';
import { en, patterns } from '../public/i18n-en.js';

const translate = createTranslator({ dict: en, patterns });
const CJK = /[\u3400-\u9fff]/;
const NO_WORD = new Set(['个', '台', '条', '项']);

test('every English entry replaces Chinese with text that contains no Chinese', async () => {
  for (const [key, value] of Object.entries(en)) {
    assert.match(key, CJK, `key is not Chinese: ${key}`);
    assert.equal(key, key.trim(), `key has surrounding whitespace: ${key}`);
    assert.doesNotMatch(value, CJK, `value still contains Chinese: ${key}`);
    // 量词在英文里没有对应的词，允许译为空；其余词条不能为空。
    if (!NO_WORD.has(key)) assert.ok(value.trim(), `empty value for ${key}`);
  }
  // 对象字面量里重复的键不会报错、只会悄悄覆盖，所以要检查源码。
  const source = await readFile(new URL('../public/i18n-en.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('export const en = {'), source.indexOf('export const patterns'));
  const literals = [...body.matchAll(/(?:^|[,{]\s*|\n\s*)(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")\s*:\s*(?:'|")/g)].map((match) => match[1] ?? match[2]);
  assert.equal(new Set(literals).size, literals.length, 'dictionary source must not repeat a key');
  assert.equal(literals.length, Object.keys(en).length, 'every dictionary entry must be parsed');
});

test('placeholder variables survive translation and unknown text is left alone', () => {
  assert.equal(translate('欢迎回来，小明'), 'Welcome back, 小明');
  assert.equal(translate('订单 #12'), 'Order #12');
  assert.equal(translate('3 个'), '3');
  assert.equal(translate('第 2 页，每页 20 条'), 'Page 2 of 20 per page');
  assert.equal(translate('12 小时 30 分钟'), '12 h 30 min');
  assert.equal(translate('¥9.90 /月起'), '¥9.90 /month');
  // 用户自己写的内容：没有收录、也不该被宽泛规则改写。
  assert.equal(translate('我大概三天后付款'), '我大概三天后付款');
  assert.equal(translate('回复内容：从今天起'), '回复内容：从今天起');
  assert.equal(translate('Ubuntu 22.04'), 'Ubuntu 22.04');
  assert.equal(translate(null), '');
  assert.equal(translate('  '), '  ');
});

test('surrounding whitespace and replacement characters are kept as they are', () => {
  assert.equal(translate('\n  待支付\n  '), '\n  Unpaid\n  ');
  // 替换时不能把变量里的 $&、$1 当成特殊符号。
  assert.equal(translate('订单 #$&12'), 'Order #$&12');
  assert.equal(translate('订单 #$1'), 'Order #$1');
});

test('patterns are anchored and capture what they insert', () => {
  for (const [expression, replacement] of patterns) {
    assert.ok(expression.source.startsWith('^') && expression.source.endsWith('$'), `pattern is not anchored: ${expression}`);
    const groups = new RegExp(expression.source + '|').exec('').length - 1;
    for (const match of replacement.matchAll(/\$(\d+)/g)) assert.ok(Number(match[1]) <= groups, `pattern ${expression} uses $${match[1]} but has ${groups} groups`);
  }
});

test('the console exposes a language toggle and translates messages shown to the user', async () => {
  const [app, server] = await Promise.all([readFile(new URL('../public/app.js', import.meta.url), 'utf8'), readFile(new URL('../server.mjs', import.meta.url), 'utf8')]);
  assert.match(app, /import \{ language, setLanguage, t \} from '\.\/i18n\.js';/);
  assert.match(app, /data-lang-toggle/);
  assert.match(app, /status\.textContent = t\(message\)/);
  assert.match(app, /setLanguage\(language\(\) === 'en' \? 'zh' : 'en'\);\s*void render\(\);/);
  assert.match(app, /<p data-i18n-skip>\$\{e\(message\.content\)\}<\/p>/);
  for (const file of ['i18n.js', 'i18n-core.js', 'i18n-en.js']) assert.match(server, new RegExp(`'/${file.replace('.', '\\.')}'`), `${file} is not served`);
});
