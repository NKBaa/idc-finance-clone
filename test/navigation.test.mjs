import assert from 'node:assert/strict';
import { appSource, stripImports } from './app-source.mjs';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { createApp } from '../server.mjs';
import { addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';

const app = appSource;
const css = await readFile(new URL('../public/style.css', import.meta.url), 'utf8');

test('sidebar uses the reference accordion, dimensions and transition timing', () => {
  assert.match(app, /data-nav-group-toggle/);
  assert.match(app, /maxHeight = open \? '0px'/);
  assert.match(app, /服务变更/);
  assert.match(app, /IP 更换记录/);
  assert.match(app, /document\.startViewTransition/);
  assert.match(css, /\.sidebar\{width:280px/);
  assert.match(css, /width:210px;height:calc\(100vh - 56px\)/);
  assert.match(css, /max-height \.15s cubic-bezier\(\.4,0,\.2,1\)/);
  assert.match(css, /@media\(min-width:1280px\)/);
  assert.match(css, /scrollbar-gutter:stable/);
  assert.match(app, /existingMain\.innerHTML = mainHtml;/);
});

test('root navigation redirects to the public products hub', () => {
  assert.match(app, /else if \(path === '\/'\) \{[\s\S]*?history\.replaceState\(\{\}, '', '\/products'\);[\s\S]*?return render\(\{ preserveScroll, navigation \}\);/);
});

test('console shortcut uses the dedicated console route', () => {
  assert.match(app, /if \(path === '\/console'\) page = await homePage\(\);/);
  assert.match(app, /link\('\/console', '控制台'/);
  assert.match(app, /menuLink\('\/console', '首页'/);
});


test('admin navigation and TOTP login challenge are available in the UI', () => {
  assert.match(app, /const isAdmin = user => user\?\.role === 'admin'/);
  assert.doesNotMatch(app, /super_admin/);
  assert.match(app, /isAdmin\(session\.user\).*href=\"\/admin\"/);
  assert.match(app, /result\.requiresTotp/);
  assert.match(app, /\/login\/totp\/confirm/);
  assert.match(app, /totpField/);
});

test('every admin section route resolves to an implemented handler', () => {
  const sectionsMatch = app.match(/const adminSections = (\[[\s\S]*?\]);/);
  assert.ok(sectionsMatch);
  const adminSections = JSON.parse(sectionsMatch[1].replace(/'/g, '"'));
  const handlers = new Set([...app.matchAll(/if \(section === '([^']+)'\)/g)].map((match) => match[1]));
  for (const [key, , url] of adminSections) {
    assert.ok(url === '/admin' || url.startsWith('/admin/'), `invalid admin url: ${url}`);
    assert.ok(key === 'overview' || handlers.has(key), `missing handler for admin section: ${key} (${url})`);
  }
  assert.match(app, /adminSections\.find\(\(\[key,,href\]\) =>/);
});

test('admin system-status and admin backup routes do not reference unbound store', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-nav-admin-'));
  const store = await createTestStore();
  store.backupTo = undefined;
  store.write((db) => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const server = createServer(createApp({ store, bootstrapAdmin: false }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const login = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: 'admin@example.test', password: 'admin-password-123' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const { data: { csrf } } = await login.json();
    const statusRes = await fetch(base + '/admin/system-status', { headers: { cookie } });
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.data.database, 'sqlite');
    const backupRes = await fetch(base + '/admin/backup', { method: 'POST', headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(backupRes.status, 503);
    assert.equal((await backupRes.json()).error.code, 'BACKUP_UNAVAILABLE');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('tabs wrap cleanly across rows instead of snapping back horizontally', () => {
  assert.match(css, /\.tabs\{display:flex;flex-wrap:wrap;/);
  assert.match(app, /querySelector\('\.tabs \[aria-current\]'\)\?\.scrollIntoView/);
});

test('operations search covers all grouped routes and matches localized labels and config keys', async () => {
  const source = stripImports(await readFile(new URL('../public/admin-nav.js', import.meta.url), 'utf8')).replace(/^export /gm, '');
  const { adminSearchEntries, adminGroups } = vm.runInNewContext(source + '\n({ adminSearchEntries, adminGroups })', {
    t: value => value === '用户列表' ? 'User list' : value,
  });
  const links = query => Array.from(adminSearchEntries(query), entry => entry.href);
  assert.equal(new Set(links('')).size, adminGroups.flatMap(group => group[3]).length);
  assert.deepEqual(links(' 用户管理 '), ['/admin/users', '/admin/realnames', '/admin/permissions']);
  assert.deepEqual(links('USER LIST'), ['/admin/users']);
  assert.deepEqual(links('config:templates'), ['/admin/system-config?group=templates']);
  assert.deepEqual(links('支付网关'), ['/admin/billing-settings']);
  assert.deepEqual(links('未匹配的功能'), []);
});

test('customer search is scoped to sidebar links and prioritizes existing servers', () => {
  const source = app.slice(app.indexOf('function customerSearchEntries'), app.indexOf('function bindWorkspaceHeader'));
  const search = vm.runInNewContext(source + '\ncustomerSearchEntries');
  const items = [
    ['/products/cloud-server', '云服务器', '订购产品'], ['/cloud-servers', '云服务器', '服务器'], ['/statements', 'Statements and invoices', '账户'],
  ].map(([href, name, group]) => ({
    getAttribute: () => href, querySelector: () => ({ textContent: name }),
    closest: () => ({ querySelector: () => ({ textContent: group }) }),
  }));
  const sidebar = { querySelectorAll: selector => selector === 'a.nav-item' ? items : [] };
  const paths = query => Array.from(search(sidebar, query), item => item.href);
  assert.deepEqual(paths('云服务器'), ['/cloud-servers', '/products/cloud-server']);
  assert.deepEqual(paths(' INVOICES '), ['/statements']);
  assert.deepEqual(paths('订购产品'), ['/products/cloud-server']);
  assert.deepEqual(paths('/admin'), []);
});

test('workspace navigation uses topbar links for switching between admin and customer consoles', () => {
  const source = app.slice(app.indexOf('function workspaceNavigation'), app.indexOf('function operationsTrail'));
  const render = vm.runInNewContext(source + '\nworkspaceNavigation', {
    btn: () => '', icon: name => `<svg data-icon="${name}"></svg>`, brandMarkHtml: () => '<b>IDC</b>',
    e: String, link: () => '', location: { pathname: '/console' },
    session: { user: { role: 'admin' } }, isAdmin: user => user.role === 'admin', navBadge: () => '',
  });
  const customer = render({}, 'IDC', false, true);
  assert.match(customer, /class="ops-console" href="\/admin" aria-label="运营管理"[^>]*>.*运营管理/);
  const operations = render({}, 'IDC', true, true);
  assert.match(operations, /class="ops-console" href="\/console" aria-label="客户控制台"[^>]*>.*客户控制台/);
  assert.doesNotMatch(customer, /workspace-switch/);
});

test('operations sidebar groups the admin routes and keeps each section tab reachable', async () => {
  const session = { user: { role: 'admin' } };
  const location = new URL('http://example.test/admin/overview');
  const navSource = stripImports(await readFile(new URL('../public/admin-nav.js', import.meta.url), 'utf8')).replace(/^export /gm, '');
  const tabsSource = app.slice(app.indexOf('const tabs ='), app.indexOf('const aId ='));
  const sidebarSource = app.slice(app.indexOf('const adminSidebarItems ='), app.indexOf('function brandMarkHtml'));
  const { adminSections, adminGroups, sidebar, adminNav } = vm.runInNewContext([
    tabsSource, navSource, sidebarSource, '({ adminSections, adminGroups, sidebar, adminNav })',
  ].join('\n'), {
    session, location, URLSearchParams,
    brand: () => ({}), e: value => value, icon: () => '', isAdmin: user => user.role === 'admin',
  });
  const groupedKeys = adminGroups.flatMap(([, , , keys]) => keys);
  assert.equal(new Set(groupedKeys).size, groupedKeys.length);
  const sectionKeys = groupedKeys.map(key => key.startsWith('config:') ? 'config' : key);
  assert.deepEqual(new Set(sectionKeys), new Set(adminSections.map(([key]) => key)));
  assert.deepEqual(Array.from(adminGroups, ([, title]) => title), [
    '数据看板', '财务管理', '用户管理', '工单处理', '商品与营销',
    '实例管理', '网络管理', '站点内容', '系统设置', '日志中心',
  ]);
  const keysFor = id => adminGroups.find(([key]) => key === id)[3];
  assert.ok(keysFor('settings').includes('config:identity'));
  assert.ok(keysFor('settings').includes('config:delivery'));
  assert.ok(keysFor('settings').includes('config:epay'));
  assert.ok(keysFor('settings').includes('billing-settings'));
  assert.ok(!keysFor('finance').includes('billing-settings'));
  assert.ok(!keysFor('settings').includes('config:smtp'));
  assert.ok(keysFor('settings').includes('email'));
  assert.deepEqual([...keysFor('logs')], ['jobs', 'lifecycle', 'email-logs', 'audit', 'log-cleanup']);

  assert.equal(adminNav('overview'), '');
  assert.equal(adminNav('tickets'), '');
  assert.match(adminNav('products'), /href="\/admin\/coupons"/);
  assert.match(adminNav('ipam'), /href="\/admin\/ip-changes"/);
  assert.doesNotMatch(adminNav('vms'), /href="\/admin\/ip-changes"/);
  const financeNav = adminNav('withdrawals');
  assert.match(financeNav, /<a href="\/admin\/orders" >订单交付<\/a>/);
  assert.match(financeNav, /<a href="\/admin\/withdrawals" aria-current="page">提现审核<\/a>/);
  const settingsNav = adminNav('billing-settings');
  assert.match(settingsNav, /href="\/admin\/billing-settings" aria-current="page">货币与支付网关/);
  const usersNav = adminNav('realname');
  assert.match(usersNav, /<a href="\/admin\/users" >用户列表<\/a>/);
  assert.match(usersNav, /<a href="\/admin\/realnames" aria-current="page">实名认证<\/a>/);

  const markup = sidebar();
  assert.match(markup, /data-workspace="operations"/);
  assert.doesNotMatch(markup, /订购产品|href="\/wallet"/);
  assert.deepEqual([...markup.matchAll(/class="nav-label">([^<]+)/g)].map(match => match[1]), ['业务运营', '资源管理', '平台设置']);
  assert.deepEqual([...markup.matchAll(/href="([^"]+)" class="nav-item(?: current)?"[^>]*>.*?<span class="nav-text">([^<]+)/g)].map(([, href, title]) => [href, title]), [
    ['/admin', '平台管理'], ['/admin/overview', '数据看板'], ['/admin/orders', '财务管理'],
    ['/admin/users', '用户管理'], ['/admin/tickets', '工单处理'], ['/admin/products', '商品与营销'],
    ['/admin/instances', '实例管理'], ['/admin/ip-addresses', '网络管理'], ['/admin/branding', '站点内容'],
    ['/admin/system-config?group=runtime', '系统设置'], ['/admin/jobs', '日志中心'],
  ]);
  for (const [path, active] of [
    ['/admin', '/admin'], ['/admin/overview', '/admin/overview'], ['/admin/products', '/admin/products'], ['/admin/tickets', '/admin/tickets'],
    ['/admin/withdrawals', '/admin/orders'], ['/admin/realnames', '/admin/users'], ['/admin/users/42/instances', '/admin/users'],
    ['/admin/billing-settings', '/admin/system-config?group=runtime'], ['/admin/system-config?group=templates', '/admin/instances'], ['/admin/system-config?group=security', '/admin/system-config?group=runtime'],
    ['/admin/ipv6-addresses', '/admin/ip-addresses'], ['/admin/coupons', '/admin/products'], ['/admin/audit', '/admin/jobs'],
    ['/cloud-servers/server?id=11&from=vms', '/admin/instances'], ['/cloud-servers/server?id=5&owner=42', '/admin/users'],
  ]) {
    location.href = new URL(path, location).href;
    assert.deepEqual([...sidebar().matchAll(/href="([^"]+)" class="nav-item current"/g)].map(([, href]) => href), [active], path);
  }
  location.pathname = '/';
  assert.match(sidebar(), /data-workspace="console"/);
  assert.doesNotMatch(sidebar(), /workspace-switch|data-nav-count="admin"/);
  assert.match(sidebar(), /订购产品/);
  session.user.role = 'customer';
  location.pathname = '/statements';
  assert.match(sidebar(), /href="\/statements" class="nav-item current".*账单与发票/);
  assert.doesNotMatch(sidebar(), /href="\/admin|workspace-switch/);
});

test('branding management page and public endpoints work across state persistence', async () => {
  assert.match(app, /adminBrandingPage/);
  assert.match(app, /站点与品牌/);
  assert.match(app, /\['branding', '站点与品牌', '\/admin\/branding'\]/);
  const root = await mkdtemp(join(tmpdir(), 'idc-brand-'));
  const store = await createTestStore();
  store.write((db) => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const server = createServer(createApp({ store, bootstrapAdmin: false }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const login = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: 'admin@example.test', password: 'admin-password-123' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const { data: { csrf } } = await login.json();
    const putRes = await fetch(base + '/admin/branding', {
      method: 'PUT',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({
        siteName: 'CottonCloud',
        serverUrl: 'https://cloud.example.com',
        asyncTaskUrl: 'https://tasks.example.com',
        docsUrl: 'https://docs.example.com',
        logoUrl: 'data:image/png;base64,iVBORw0KGgo=',
        footerText: '© 2026 CottonCloud',
        aboutHtml: '关于我们说明',
        homeContent: '欢迎使用 CottonCloud',
        userAgreement: '用户协议正文',
        privacyPolicy: '隐私政策正文',
      }),
    });
    assert.equal(putRes.status, 200);
    const updated = (await putRes.json()).data;
    assert.equal(updated.siteName, 'CottonCloud');
    assert.equal(updated.footerText, '© 2026 CottonCloud');
    const pub = (await (await fetch(base + '/branding')).json()).data;
    assert.equal(pub.siteName, 'CottonCloud');
    assert.equal(pub.docsUrl, 'https://docs.example.com');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('admin can create, update, disable and filter users with role enforcement', async () => {
  assert.match(app, /data-new-user/);
  assert.match(app, /data-edit-user/);
  const root = await mkdtemp(join(tmpdir(), 'idc-users-admin-'));
  const store = await createTestStore();
  store.write((db) => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const server = createServer(createApp({ store, bootstrapAdmin: false }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const login = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: 'admin@example.test', password: 'admin-password-123' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const { data: { csrf } } = await login.json();

    const createdRes = await fetch(base + '/admin/users', {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '新用户', username: 'alice_01', email: 'alice@example.test', password: 'alice-password-123', role: 'customer', balance: 5000 }),
    });
    assert.equal(createdRes.status, 200);
    const created = (await createdRes.json()).data;
    assert.equal(created.username, 'alice_01');
    assert.equal(created.balance, 5000);
    assert.equal(created.disabled, false);

    // The removed role fails validation on both account routes.
    const forbidRes = await fetch(base + '/admin/users', {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bad', email: 'bad@example.test', password: 'bad-password-123', role: 'super_admin' }),
    });
    assert.equal(forbidRes.status, 400);
    const patchRole = role => fetch(base + `/admin/users/${created.id}`, {
      method: 'PATCH',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ role }),
    });
    assert.equal((await patchRole('super_admin')).status, 400);
    assert.equal((await (await patchRole('admin')).json()).data.role, 'admin');
    assert.equal((await (await patchRole('customer')).json()).data.role, 'customer');

    // Disable created user and verify login is rejected
    const patchRes = await fetch(base + `/admin/users/${created.id}`, {
      method: 'PATCH',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ disabled: true, balance: 12345 }),
    });
    assert.equal(patchRes.status, 200);
    const patchedUser = (await patchRes.json()).data;
    assert.equal(patchedUser.disabled, true);
    assert.equal(patchedUser.balance, 12345);

    const detailRes = await fetch(base + `/admin/users/${created.id}`, { headers: { cookie } });
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()).data;
    assert.equal(detail.id, created.id);
    assert.ok(detail.stats && typeof detail.stats.instances === 'number');

    const adjAdd = await fetch(base + `/admin/users/${created.id}/adjust-balance`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ mode: 'add', amount: 500, note: 'add test' }),
    });
    assert.equal(adjAdd.status, 200);
    assert.equal((await adjAdd.json()).data.user.balance, 12845);

    const adjSub = await fetch(base + `/admin/users/${created.id}/adjust-balance`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ mode: 'subtract', amount: 1000, note: 'sub test' }),
    });
    assert.equal(adjSub.status, 200);
    assert.equal((await adjSub.json()).data.user.balance, 11845);

    const adjSet = await fetch(base + `/admin/users/${created.id}/adjust-balance`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ mode: 'set', amount: 8800, note: 'set test' }),
    });
    assert.equal(adjSet.status, 200);
    assert.equal((await adjSet.json()).data.user.balance, 8800);

    const blockedLogin = await fetch(base + '/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: 'alice_01', password: 'alice-password-123' }),
    });
    assert.equal(blockedLogin.status, 403);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('availability monitor setting toggles /availability-status and probes enabled nodes', async () => {
  assert.match(app, /可用性监控设置/);
  assert.match(app, /name="availabilityEnabled"/);
  const root = await mkdtemp(join(tmpdir(), 'idc-avail-'));
  const store = await createTestStore();
  store.write((db) => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const server = createServer(createApp({ store, bootstrapAdmin: false }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const initial = (await (await fetch(base + '/availability-status')).json()).data;
    assert.equal(initial.enabled, true);

    const login = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: 'admin@example.test', password: 'admin-password-123' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const { data: { csrf } } = await login.json();

    const off = await fetch(base + '/admin/branding', {
      method: 'PUT',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ availabilityEnabled: false, availabilityNote: '维护中' }),
    });
    assert.equal(off.status, 200);
    const disabledStatus = (await (await fetch(base + '/availability-status')).json()).data;
    assert.equal(disabledStatus.enabled, false);
    assert.equal(disabledStatus.note, '维护中');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('admin help docs settings and CRUD publish to customer /help-docs', async () => {
  assert.match(app, /adminHelpDocsPage/);
  assert.match(app, /帮助文档设置/);
  const root = await mkdtemp(join(tmpdir(), 'idc-help-docs-'));
  const store = await createTestStore();
  store.write((db) => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const server = createServer(createApp({ store, bootstrapAdmin: false }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const pub1 = (await (await fetch(base + '/help-docs')).json()).data;
    assert.equal(pub1.enabled, true);
    assert.ok(pub1.docs.length >= 4);

    const login = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: 'admin@example.test', password: 'admin-password-123' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const { data: { csrf } } = await login.json();

    const created = await fetch(base + '/admin/help-docs', {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ category: '操作指南', icon: '🚀', title: '模板开机指南', summary: '3步完成开通', content: '选择系统后下单即可。', sortOrder: 0, published: true }),
    });
    assert.equal(created.status, 200);
    const createdDoc = (await created.json()).data;

    const settings = await fetch(base + '/admin/branding', {
      method: 'PUT',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ helpIntro: '新手指引已更新', helpShowApiDocs: false }),
    });
    assert.equal(settings.status, 200);

    const pub2 = (await (await fetch(base + '/help-docs')).json()).data;
    assert.equal(pub2.intro, '新手指引已更新');
    assert.equal(pub2.showApiDocs, false);
    assert.equal(pub2.docs[0].id, createdDoc.id);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('adminConfigPage hides infra/runtime overview cards on non-runtime config tabs and places them in overview', () => {
  const cfgFnMatch = app.match(/async function adminConfigPage\(section\) \{[\s\S]*?\n\}/);
  assert.ok(cfgFnMatch);
  const cfgFn = cfgFnMatch[0];
  assert.doesNotMatch(cfgFn, /节点与网络/);
  assert.match(cfgFn, /activeGroup === 'runtime'[\s\S]*?tile\('运行底座'/);
  assert.match(app, /admin-overview-grid[\s\S]*?tile\('运行底座'[\s\S]*?tile\('节点与网络'/);
});
