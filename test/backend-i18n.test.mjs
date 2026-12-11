// 后端报错英文覆盖检查：扫描源码里带中文的报错，逐条确认有英文（词条或正则）。
// 新增报错时这条用例会失败，提示补词条或规则。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { createTranslator } from '../public/i18n-core.js';
import { en, patterns } from '../public/i18n-en.js';
import { auto } from '../public/i18n-auto.js';

const translate = createTranslator({ dict: { ...auto, ...en }, patterns });
const CJK = /[\u3400-\u9fff]/;
// 节点侧脚本、CLI 和文档导出不在浏览器里显示。
const SKIP_FILES = new Set(['node-transfer-script.mjs', 'export-docs.mjs', 'admin.mjs']);
// 不会到达浏览器、或只在部署配置错误时由服务端打印的报错。
const EXEMPT = new Set([
  '应用需要数据库状态存储', // 启动参数校验，浏览器永远看不到
]);
// 变量用有代表性的样例填充；标签类变量必须用真实标签才能命中规则。
const SAMPLES = [
  [/\$\{field\}/g, 'port'],
  [/\$\{label\}/g, '公网网桥'],
  [/\$\{name\}/g, 'EPAY_URL'],
  [/\$\{node\.id\}/g, 'pve-01'],
  [/\$\{occupied\.ip\}/g, '2001:db8::1'],
  [/\$\{networkMode === 'dedicated' \? '独立公网' : 'NAT 私网'\}/g, 'NAT 私网'],
  [/\$\{storageId \|\| '（未配置）'\}/g, '（未配置）'],
  [/\$\{(?:item|patch\.nodeId|input\.nodeId|job\.type|max|limit)\}/g, '12'],
  [/\$\{vmid\}/g, '101'],
  [/\$\{\(limit \/ 100\)\.toFixed\(2\)\}/g, '12.50'],
  [/\$\{settings\.missingEmailCount\}/g, '3'],
  [/\$\{i \+ 1\}/g, '2'],
  [/\$\{response\.status\}/g, '502'],
  [/\$\{maxPrefix\}/g, '128'],
];

// 剩下的变量按表达式内容猜一个合理样例：含「id」用节点名，其余用数字。
function fillRemaining(sample) {
  return sample.replace(/\$\{([^}]*)\}/g, (match, expr) => /name|label|field/i.test(expr) ? 'port' : /id/i.test(expr) ? 'pve-01' : '12');
}

function literalCalls(src, callPattern) {
  const out = [];
  const re = new RegExp(callPattern.source, 'g');
  let m;
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length, depth = 1, q = null;
    const start = i;
    while (i < src.length && depth) {
      const ch = src[i];
      if (q) { if (ch === '\\') i++; else if (ch === q) q = null; }
      else if (ch === '"' || ch === "'" || ch === '`') q = ch;
      else if (ch === '(') depth++;
      else if (ch === ')') depth--;
      i++;
    }
    const args = src.slice(start, i - 1);
    const lits = [...args.matchAll(/`((?:[^`\\]|\\.)*)`|"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g)].map(x => x[1] ?? x[2] ?? x[3]).filter(Boolean);
    const msg = lits.find(s => CJK.test(s));
    if (msg) out.push(msg);
  }
  return out;
}

test('every backend error message has an English version', () => {
  const root = new URL('../', import.meta.url);
  const files = ['server.mjs', ...readdirSync(new URL('src/', root)).filter(f => f.endsWith('.mjs') && !SKIP_FILES.has(f)).map(f => 'src/' + f)];
  const missing = [];
  for (const file of files) {
    const src = readFileSync(new URL(file, root), 'utf8');
    const messages = [
      ...literalCalls(src, /\b(?:fail|conflict|invalid|forbidden|notFound|badRequest|unavailable|safeReinstallUnavailable)\(/g),
      ...literalCalls(src, /throw (?:new )?Error\(/g),
    ];
    for (const raw of messages) {
      if (EXEMPT.has(raw) || missing.includes(raw)) continue;
      let sample = raw;
      for (const [expression, value] of SAMPLES) sample = sample.replace(expression, value);
      sample = fillRemaining(sample);
      assert.doesNotMatch(sample, /\$\{/, `add a sample for the remaining variable in: ${raw}`);
      if (translate(sample) === sample) missing.push(raw);
    }
  }
  assert.deepEqual(missing, [], 'backend messages without an English translation; add a dictionary entry or a pattern in public/i18n-en.js');
});
