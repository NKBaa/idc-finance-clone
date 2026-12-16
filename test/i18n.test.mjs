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
  assert.equal(translate('刷新'), 'Refresh');
  assert.equal(translate('节点信息 · pve-01'), 'Node information · pve-01');
  assert.equal(translate('存储池 · {name}'), 'Storage pool · {name}');
  assert.equal(translate('欢迎回来，小明'), 'Welcome back, 小明');
  assert.equal(translate('订单 #12'), 'Order #12');
  assert.equal(translate('3 个'), '3');
  assert.equal(translate('第 2 页，每页 20 条'), 'Page 2 of 20 per page');
  assert.equal(translate('12 小时 30 分钟'), '12 h 30 min');
  assert.equal(translate('高档 · 200 / 100 MiB/s · 6000 / 3000 IOPS'), 'High · 200 / 100 MiB/s · 6000 / 3000 IOPS');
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
    if (typeof replacement === 'function') continue; // 函数形式按参数位置取捕获组，由下面的用例覆盖。
    for (const match of replacement.matchAll(/\$(\d+)/g)) assert.ok(Number(match[1]) <= groups, `pattern ${expression} uses $${match[1]} but has ${groups} groups`);
  }
});

test('backend messages with variables are translated, including nested labels', async () => {
  const { auto } = await import('../public/i18n-auto.js');
  const translate = createTranslator({ dict: { ...auto, ...en }, patterns });
  const cases = [
    ['所选规格超过平台CPU 安全上限 8 核', 'The selected specification exceeds the platform CPU limit of 8 vCPU'],
    ['所选规格超过平台内存安全上限 16 GB', 'The selected specification exceeds the platform memory limit of 16 GB'],
    ['第 2 项：计算节点 pve-03 不存在', 'Item 2: compute node pve-03 does not exist'],
    ['第 3 项：已有订单不能变更商品类型', 'Item 3: the product type cannot be changed once it has orders'],
    ['#101 已关联实例或基础设施，无法从模板管理删除', 'VM #101 is linked to an instance or infrastructure and cannot be removed from the template manager'],
    ['该节点上找不到模板 #101，请刷新列表', 'Template #101 was not found on this node. Refresh the list'],
    ['#101 当前不是模板，请刷新列表', 'VM #101 is not a template. Refresh the list'],
    ['退款金额超过当前可人工退款上限 ￥12.50', 'The refund exceeds the current manual refund limit of ¥12.50'],
    ['还有 3 个账户缺少有效邮箱，请先完成绑定', '3 accounts still lack a verified email. Complete the binding first'],
    ['节点存储 local-lvm 不存在或未启用', 'Node storage local-lvm does not exist or is not enabled'],
    ['节点存储 （未配置） 不存在或未启用', 'Node storage (not configured) does not exist or is not enabled'],
    ['节点存储 nfs-01 未启用「备份」内容类型', 'Node storage nfs-01 does not enable the “backup” content type'],
    ['节点存储 nfs-01 的类型与所选协议不一致', 'Node storage nfs-01 is not of a type that matches the selected protocol'],
    ['易支付查单失败（HTTP 502）', 'Payment gateway query failed (HTTP 502)'],
    ['单次最多导入 4096 个地址：10.0.0.0/8', 'At most 4096 addresses can be imported at a time: 10.0.0.0/8'],
    ['IPv6 地址格式不正确：2001:db8::/64', 'Invalid IPv6 address: 2001:db8::/64'],
    ['CIDR 前缀暂仅支持 IPv4 /20-/32 或 IPv6 /116-/128（单次≤4096）：10.0.0.0/8', 'CIDR prefixes only support IPv4 /20-/32 or IPv6 /116-/128 (up to 4096 at a time): 10.0.0.0/8'],
    ['IP 范围起始地址不能大于结束地址：10.0.0.10-10.0.0.1', 'The start of an IP range cannot be greater than its end: 10.0.0.10-10.0.0.1'],
    ['IPv6 范围起始地址不能大于结束地址：2001:db8::10-2001:db8::1', 'The start of an IPv6 range cannot be greater than its end: 2001:db8::10-2001:db8::1'],
    ['IP 地址格式不正确：999.1.1.1', 'Invalid IP address: 999.1.1.1'],
    ['子网前缀需为 1-128', 'The subnet prefix must be between 1 and 128'],
    ['未注册任务处理器：node_download', 'No handler is registered for this job type: node_download'],
    ['公网网桥格式不正确', 'Public network bridge is not in a valid format'],
    ['PVE 地址必须是完整 HTTP(S) 地址', 'PVE address must be a full HTTP(S) URL'],
    ['EPAY_URL 配置无效', 'EPAY_URL is not configured correctly'],
    ['所选带宽超过节点上限 1000 Mbps', 'The selected bandwidth exceeds the node limit of 1000 Mbps'],
    ['节点 pve-01 没有可用的NAT 私网地址', 'pve-01 has no available NAT private network address'],
    ['每个实例最多保留 5 个快照', 'Each instance keeps at most 5 snapshots'],
    ['每个实例最多保留 3 个备份', 'Each instance keeps at most 3 backups'],
  ];
  for (const [source, expected] of cases) assert.equal(translate(source), expected, source);
  // 用户自己写的内容不能被「格式不正确」这类宽泛规则改写。
  assert.equal(translate('这个标题格式不正确'), '这个标题格式不正确');
});

test('the console exposes a language toggle and translates messages shown to the user', async () => {
  // 页面拆在 public/app-*.js 里，这里用拼接后的连续源码。
  const [app, server] = await Promise.all([import('./page-source.mjs').then(m => m.pageSource), readFile(new URL('../server.mjs', import.meta.url), 'utf8')]);
  // 页面模块各自从 i18n.js 引入所需的语言函数；不限定导入顺序与集合。
  assert.match(app, /import \{[^}]*\blanguage\b[^}]*\} from '\.\/i18n\.js';/);
  assert.match(app, /import \{[^}]*\bsetLanguage\b[^}]*\} from '\.\/i18n\.js';/);
  assert.match(app, /import \{[^}]*\bt\b[^}]*\} from '\.\/i18n\.js';/);
  assert.match(app, /data-lang-toggle/);
  assert.match(app, /status\.textContent = t\(message\)/);
  assert.match(app, /const next = language\(\) === 'en' \? 'zh' : 'en';\s*await setLanguage\(next\);/, 'the language button toggles the interface language');
  assert.match(app, /api\('\/account', 'PATCH', \{ language: next \}\)/, 'the chosen language is saved on the account so email follows it');
  assert.match(app, /<p data-i18n-skip>\$\{e\(message\.content\)\}<\/p>/);
  for (const file of ['i18n.js', 'i18n-core.js', 'i18n-en.js', 'i18n-auto.js']) assert.match(server, new RegExp(`'/${file.replace('.', '\\.')}'`), `${file} is not served`);
  // 词典只在英文界面按需加载，中文界面不下载 i18n-en.js / i18n-auto.js。
  const i18n = await readFile(new URL('../public/i18n.js', import.meta.url), 'utf8');
  assert.doesNotMatch(i18n, /^import \{[^}]*\} from '\.\/i18n-(?:en|auto)\.js';/m, 'dictionaries must not be statically imported');
  assert.match(i18n, /import\('\.\/i18n-en\.js'\)/);
  assert.match(i18n, /import\('\.\/i18n-auto\.js'\)/);
});
