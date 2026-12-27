import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { appSource, i18nStubs } from './app-source.mjs';

const source = appSource;
const styles = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const instanceManageSource = source.slice(source.indexOf('function instanceManageMenu('), source.indexOf('async function adminUserVmsPage('));
const guest = { user: null, csrf: null };
const restricted = { user: { id: 1001, name: '平台管理员', username: 'admin', role: 'admin', mustChangePassword: true }, csrf: 'initial-csrf' };
const admin = { user: { ...restricted.user, mustChangePassword: false }, csrf: 'changed-csrf' };
const componentFormHelpers = {
  t: value => value,
  icon: () => '',
  field: (label, html) => `${label}${html}`,
  input: name => `<input name="${name}">`,
  select: (name, choices) => `<select name="${name}">${choices.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select>`,
};
const explicitLimitTestHelpers = {
  explicitLimitField: (name, label) => `<label>${label}<select name="${name}Mode"></select><input name="${name}Value"></label>`,
  bindExplicitLimitFields() {},
  readExplicitLimit: (values, name) => values[`${name}Mode`] === 'inherit' ? null : values[`${name}Mode`] === 'unlimited' ? 0 : Number(values[`${name}Value`]),
};

test('website management is the last item under Product and Services', () => {
  const start = source.indexOf("navSection('产品与服务'");
  const end = source.indexOf("navSection('账户'", start);
  const navigation = source.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(navigation.indexOf("menuLink('/websites', '网站管理'") > navigation.indexOf("navGroup('服务变更'"));
  assert.ok(navigation.includes("menuLink('/websites', '网站管理', 'globe')"));
  const directory = source.slice(source.indexOf('const platformShortcuts ='), source.indexOf('function platformDirectory('));
  assert.ok(directory.includes("['websites', 'globe']"));
});

test('website editor keeps the left menu and right settings pane on separate scroll areas', () => {
  assert.match(styles, /.site-editor-body{[^}]*overflow:hidden/);
  assert.match(styles, /.site-editor-menu{[^}]*overflow-y:auto[^}]*overscroll-behavior:contain/);
  assert.match(styles, /.site-editor-main{[^}]*overflow-y:auto[^}]*overscroll-behavior:contain/);
  assert.match(styles, /.site-editor-body{display:block;min-height:auto;overflow:visible/);
});

test('website creation follows the server, origin and publish steps before submitting deployment', () => {
  const websiteSource = readFileSync(new URL('../public/websites.js', import.meta.url), 'utf8');
  const start = websiteSource.indexOf('function createWebsiteFlow(');
  const end = websiteSource.indexOf('\nfunction reviewSettings(', start);
  assert.ok(start >= 0 && end > start);
  let handler, markup, submitButton;
  const panels = ['server', 'origin', 'publish'].map(id => ({ dataset: { deployPanel: id }, hidden: id !== 'server' }));
  const steps = ['server', 'origin', 'publish'].map(id => ({ dataset: { deployStep: id }, classList: { toggle() {} } }));
  const summary = { innerHTML: '' };
  const form = {
    elements: {
      instanceId: { value: '7' }, domains: { value: 'example.com, www.example.com' },
      protocol: { value: 'https' }, port: { value: '8443' }, group: { value: 'Main' }, notes: { value: 'Public site' },
      forceHttps: { checked: true }, websocket: { checked: true },
    },
    querySelectorAll(selector) { return selector === '[data-deploy-panel]' ? panels : selector === '[data-deploy-step]' ? steps : []; },
    querySelector(selector) { return selector === '[data-deploy-summary]' ? summary : { textContent: '' }; },
    addEventListener() {},
  };
  submitButton = { isConnected: true, textContent: '' };
  const vmContext = {
    requests: [],
    dialog: { querySelector: () => form },
    modal(_title, html, _submitTitle, callback) { markup = html; handler = callback; },
    field: (_label, value) => value, input: name => `<input name="${name}">`, btn: () => '<button type="button"></button>',
    select: name => `<select name="${name}"></select>`, icon: () => '', alertBox: () => '',
    e: value => String(value ?? ''), t: value => value, showConfigError() {},
    setTimeout: callback => callback(),
  };
  vm.runInNewContext(`${websiteSource.slice(start, end)}\ncreateWebsiteFlow([{ id: 7, name: 'web-01', ip: '192.168.9.7', used: 0, limit: 3 }], '7', body => requests.push(body))`, vmContext);
  assert.match(markup, /data-deploy-panel="server"/);
  assert.match(markup, /data-deploy-panel="origin"/);
  assert.match(markup, /data-deploy-panel="publish"/);
  assert.equal(handler({ instanceId: '7', domains: 'example.com, www.example.com' }, form, submitButton), false);
  assert.equal(panels[1].hidden, false);
  assert.equal(handler({ port: '8443' }, form, submitButton), false);
  assert.equal(panels[2].hidden, false);
  assert.match(summary.innerHTML, /https:\/\/192\.168\.9\.7:8443/);
  handler({ instanceId: '7', domains: 'example.com www.example.com', protocol: 'https', port: '8443', group: 'Main', notes: 'Public site' }, form, submitButton);
  assert.deepEqual(JSON.parse(JSON.stringify(vmContext.requests[0])), {
    action: 'create', ids: [], instanceId: 7, domains: ['example.com', 'www.example.com'], protocol: 'https', port: 8443,
    group: 'Main', notes: 'Public site', policy: { ports: [], balance: 'round_robin', realIp: true },
    proxy: { forceHttps: true, websocket: true },
  });
});

test('a site awaiting gateway cleanup keeps a retry action after sync failure', () => {
  const websiteSource = readFileSync(new URL('../public/websites.js', import.meta.url), 'utf8');
  assert.ok(websiteSource.includes("if (!admin && site.removing) return"));
  assert.ok(websiteSource.includes("operation(site, 'delete', '重试清理', true)"));
  assert.ok(websiteSource.includes("site.removing || site.status === 'removing'"));
});

test('SSL certificate requests no longer offer self-signed certificates and accept a standalone domain', () => {
  const certificateSource = readFileSync(new URL('../public/website-certificates.js', import.meta.url), 'utf8');
  const toolbarStart = certificateSource.indexOf('export function certificateToolbar');
  const toolbarEnd = certificateSource.indexOf('export function certificateRows', toolbarStart);
  const configureStart = certificateSource.indexOf('function configureCertificate');
  const configureEnd = certificateSource.indexOf('export function certificateAction', configureStart);
  assert.ok(toolbarStart >= 0 && toolbarEnd > toolbarStart && configureStart >= 0 && configureEnd > configureStart);
  const toolbar = certificateSource.slice(toolbarStart, toolbarEnd);
  const configure = certificateSource.slice(configureStart, configureEnd);
  assert.doesNotMatch(toolbar, /self|自签证书/);
  assert.ok(configure.includes("input('domain'"));
  assert.doesNotMatch(configure, /请先创建网站/);
});

test('website review settings show selectable categories and submit only selected category ids', () => {
  const websiteSource = readFileSync(new URL('../public/websites.js', import.meta.url), 'utf8');
  const start = websiteSource.indexOf('function reviewSettings(settings)');
  const end = websiteSource.indexOf('\nasync function rootCertificate', start);
  assert.ok(start >= 0 && end > start);
  let displayed;
  let request;
  vm.runInNewContext(websiteSource.slice(start, end) + '\nreviewSettings(settings)', {
    settings: { baseUrl: 'https://review.test/v1', model: 'test-model', hasApiKey: true, blockedCategories: ['adult'] },
    e: String, t: value => value,
    field: (_label, html) => html,
    input: (name, options) => '<input name="' + name + '" value="' + (options.value || '') + '">',
    alertBox: value => value,
    modal(_title, html, _submitTitle, submit) { displayed = { html, submit }; },
    submitBackgroundTask(task) { task(); },
    api(path, method, body) { request = { path, method, body }; },
  });
  assert.equal((displayed.html.match(/data-review-category=/g) || []).length, 7);
  assert.match(displayed.html, /data-review-category="adult" checked/);
  assert.doesNotMatch(displayed.html, /data-review-category="gambling" checked/);
  assert.match(displayed.html, /data-review-test/);
  assert.match(displayed.html, /data-review-test-status/);
  displayed.submit({ baseUrl: 'https://review.test/v1', model: 'test-model', apiKey: '', blockedCategoryAdult: 'on' }, {
    querySelectorAll: () => [{ dataset: { reviewCategory: 'adult' } }, { dataset: { reviewCategory: 'spam' } }],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(request)), {
    path: '/admin/websites/review', method: 'PATCH',
    body: { baseUrl: 'https://review.test/v1', model: 'test-model', apiKey: '', blockedCategories: ['adult', 'spam'] },
  });
});

test('the instance ledger removes an archived record only after confirmation', async () => {
  const start = source.indexOf("  if (section === 'instances') {");
  const end = source.indexOf("  if (section === 'backups') {", start);
  assert.ok(start >= 0 && end > start);
  const calls = [];
  let onClick, submit, displayed, deletionNotice, background;
  const ledger = await vm.runInNewContext(`${instanceManageSource}\n(async () => { const section = 'instances'; ${source.slice(start, end)} })()`, {
    api(path, method, body) {
      if (method === 'DELETE') { calls.push(path); return { id: 2 }; }
      if (method === 'POST') { calls.push({ path, method, body }); return { id: 1 }; }
      return [
        { id: 1, name: '当前实例', status: 'active', canDestroy: true, canRemoveIpv6: true, resourceLimitsTarget: 'node-1', pve: { vmid: 101 } },
        { id: 2, status: 'deleted', canRemoveRecord: true, name: '历史实例', productId: 0, region: '美国' },
        { id: 3, status: 'deleted', canRemoveRecord: false, productId: 7, region: '香港' },
      ];
    },
    adminTab: (_section, spec) => spec,
    btn: (_label, _style, attrs) => attrs,
    record: (row, cells) => ({ ...row, cells }),
    e: String, expiryDate: String, empty: String, instanceBillingBadge: row => row.status,
    icon: () => '', resourceLimitsButton: () => 'data-resource-limits="node-1:101"',
    t: (message, params = {}) => Object.entries(params).reduce((text, [key, value]) => text.replaceAll('{' + key + '}', String(value)), message),
    dialog: { close() {}, querySelector() { return null; } }, flash() {},
    zNoticeCard: message => message, field: (label, html) => label + html, input: name => name,
    submitBackgroundTask(task, options) { background = { task, options }; },
    modal(title, html, _button, confirm) {
      if (title === '删除实例（高危操作）') deletionNotice = html;
      else assert.match(html, /历史实例.*#2/);
      submit = confirm;
    },
  });
  assert.match(ledger.rows[0].cells.at(-1), /data-register-ip=/);
  assert.match(ledger.rows[0].cells.at(-1), /data-destroy-instance="1"/);
  assert.match(ledger.rows[0].cells.at(-1), /popovertarget="instance-manage-1"[^>]*>管理/);
  assert.match(ledger.rows[0].cells.at(-1), /popover="auto">[\s\S]*data-register-ip="1"[\s\S]*data-resource-limits=[\s\S]*data-admin-remove-ipv6="1"[\s\S]*data-destroy-instance="1"[\s\S]*<\/div>/);
  assert.match(ledger.rows[1].cells.at(-1), /data-remove-instance-record="2"/);
  assert.equal(ledger.rows[2].cells.at(-1), '—');
  assert.equal(ledger.rows[1].cells[3], '—');
  assert.equal(ledger.rows[2].cells[3], '香港');
  ledger.afterMount({ isConnected: true, addEventListener(_type, handler) { onClick = handler; } }, rows => { displayed = rows; });
  onClick({ target: { closest: selector => selector === '[data-remove-instance-record]' ? { dataset: { removeInstanceRecord: '2' } } : null } });
  assert.deepEqual(calls, []);
  await submit();
  assert.deepEqual(calls, ['/admin/instances/2']);
  assert.deepEqual(Array.from(displayed, row => row.id), [1, 3]);
  onClick({ target: { closest: selector => selector === '[data-destroy-instance]' ? { dataset: { destroyInstance: '1' } } : null } });
  assert.match(deletionNotice, /当前实例.*关联虚拟机 #101/);
  assert.match(deletionNotice, /强制删除.*name="force"/);
  await assert.rejects(() => submit({ confirmText: '' }), /DELETE/);
  assert.equal(background, undefined);
  await submit({ confirmText: 'DELETE', force: '1' });
  assert.equal(calls.length, 1);
  assert.match(background.options.pending, /后台/);
  await background.task();
  assert.equal(JSON.stringify(calls[1]), JSON.stringify({ path: '/admin/instances/1/destroy', method: 'POST', body: { force: true } }));
});

test('revoking VM ownership requires confirmation and explains the effect on the VM and orders', async () => {
  const path = '/admin/users/7/instances/3';
  const users = [{ id: 7, name: 'Owner' }];
  const calls = [];
  let displayed;
  const unclaim = vm.runInNewContext(source.slice(source.indexOf('async function adminUserVmUnclaimModal'), source.indexOf('function couponModal'))
    + '\nadminUserVmUnclaimModal;', {
    api: async (url, method, body) => {
      if (method) { calls.push({ url, method, body: JSON.parse(JSON.stringify(body)) }); return {}; }
      return url === '/admin/users' ? users : { id: 3, userId: 7, name: 'VM' };
    },
    e: String, info: JSON.stringify, alertBox: String, vmAccountLabel: user => user.name,
    modal(title, html, button, submit) { displayed = { title, html, button, submit }; },
    dialog: { close() {} }, flash() {}, rerender() {},
  });
  await unclaim(path, { isConnected: true });
  assert.equal(displayed.title, '确认撤销归属');
  assert.match(displayed.html, /解除账户绑定，回到未认领列表/);
  assert.match(displayed.html, /虚拟机保持当前电源状态，磁盘、网络和带宽配置不变/);
  assert.match(displayed.html, /不会退款或修改历史订单，退款由管理员另行处理/);
  assert.deepEqual(calls, []);
  await displayed.submit();
  assert.deepEqual(calls, [{ url: path + '/unclaim', method: 'POST', body: {} }]);
});

test('PVE template bindings suggest a canonical OS and release name', () => {
  const start = source.indexOf('const OS_FAMILIES = [');
  const end = source.indexOf('\nconst osIconImage =', start);
  assert.ok(start >= 0 && end > start, 'OS mapping helpers must remain grouped in app.js');
  const helpers = vm.runInNewContext(`${source.slice(start, end)}; ({ templateMappingSuggestion })`);
  for (const [template, expected] of [
    [{ name: 'tpl-idc-ubuntu-2404' }, 'Ubuntu 24.04 LTS'],
    [{ name: 'tpl-idc-ubuntu-24-04-lts-102' }, 'Ubuntu 24.04 LTS'],
    [{ name: 'Ubuntu 24.04 LTS' }, 'Ubuntu 24.04 LTS'],
    [{ name: 'tpl-idc-ubuntu-2204-amd64' }, 'Ubuntu 22.04 LTS'],
    [{ name: 'tpl-idc-ubuntu-2004-cloud' }, 'Ubuntu 20.04 LTS'],
    [{ name: 'tpl-idc-debian-13' }, 'Debian 13'],
    [{ name: 'tpl-idc-debian-12-bookworm' }, 'Debian 12'],
    [{ name: 'tpl-idc-rocky-9' }, 'Rocky Linux 9'],
    [{ name: 'tpl-idc-windows-server-2022-standard' }, 'Windows Server 2022 Standard'],
    [{ name: 'tpl-idc-windows-server-2022-standard-core' }, 'Windows Server 2022 Standard Core'],
    [{ name: 'tpl-idc-windows-server-2022-standard-desktop' }, 'Windows Server 2022 Standard Desktop Experience'],
    [{ name: 'tpl-idc-windows-11-pro' }, 'Windows 11 Pro'],
  ]) assert.equal(helpers.templateMappingSuggestion(template), expected, template.name);
  assert.equal(helpers.templateMappingSuggestion({ name: 'custom', cachedAlias: 'Ubuntu 24.04 LTS' }), 'Ubuntu 24.04 LTS');
  assert.equal(helpers.templateMappingSuggestion({ name: 'Ubuntu 22.04 LTS', aliases: ['Ubuntu 22.04', 'Ubuntu'] }), 'Ubuntu 22.04');
  assert.equal(helpers.templateMappingSuggestion({ name: 'custom-template-v2' }), 'custom-template-v2');
});

test('multipart tasks expose queue, live download bytes, import state, failure and cleanup', () => {
  const helpers = vm.runInNewContext(source.slice(source.indexOf('const templateJobPhases'), source.indexOf('const categories ='))
    + '; ({ jobProgressHtml, multipartJobActions })', { progressBar: value => value, btn: (label, style, attrs) => label + attrs });
  const job = { id: 1, status: 'pending', payload: { archiveKind: 'multipart', manual: true, sizeBytes: 400 } };
  assert.equal(helpers.jobProgressHtml(job).stage, '排队等待执行');
  assert.match(helpers.multipartJobActions(job), /取消/);
  job.status = 'running';
  job.progress = { phase: 'downloading', bytes: 120, total: 400, percent: 30, part: 1, parts: 3 };
  const state = helpers.jobProgressHtml(job);
  assert.equal(state.stage, '下载分卷（1/3）');
  assert.equal(state.bytes, 120);
  assert.equal(state.total, 400);
  assert.equal(state.indeterminate, false);
  job.progress.phase = 'importing';
  assert.equal(helpers.jobProgressHtml(job).indeterminate, true);
  assert.equal(helpers.multipartJobActions(job), '');
  job.status = 'failed';
  job.progress.phase = 'verifying';
  assert.equal(helpers.jobProgressHtml(job).stage, '校验模板失败');
  assert.match(helpers.multipartJobActions(job), /重试.*清理暂存/);
});

test('backup progress shows the same PVE generation, upload and restore phases in both views', () => {
  const helpers = vm.runInNewContext(source.slice(source.indexOf('const e ='), source.indexOf('const categories ='))
    + '; ({ backupProgressHtml, jobProgressHtml })');
  const backup = { id: 4, name: 'backup', status: 'running' };
  const task = { type: 'backup_create', status: 'running', progress: { phase: 'backup_generating' } };
  for (const [type, phase, stage, bytes, percent] of [
    ['backup_create', 'backup_generating', '备份卷生成中', 0, null],
    ['backup_create', 'uploading', '正在上传云端', 40, 40],
    ['backup_create', 'backup_cleanup', '清理本地暂存', 100, null],
    ['backup_restore', 'downloading', '从云端下载归档', 30, 30],
    ['backup_restore', 'restoring', '正在恢复虚拟机', 100, null],
  ]) {
    task.type = type;
    task.progress = { phase, bytes, total: bytes ? 100 : 0, percent: bytes || null };
    const html = helpers.jobProgressHtml(task);
    assert.equal(helpers.backupProgressHtml(backup, task), html);
    assert.match(html, new RegExp(stage));
    assert.equal(/aria-valuenow="(\d+)"/.exec(html)?.[1] ?? null, percent === null ? null : String(percent));
  }
});

test('the template bind prompt opens with the standard name and confirms replacing an existing mapping', async () => {
  const templates = [
    { vmid: '102', name: 'tpl-ubuntu-24-04-lts-102', aliases: ['Ubuntu 24.04 LTS'] },
    { vmid: '9301', name: 'tpl-idc-ubuntu-2404', aliases: [] },
  ];
  const submissions = [];
  let content;
  let answer = null;
  let allowReplacement = false;
  let shownPrompt;
  let shownConfirmation;
  const dialog = {
    open: true, classList: { add() {} }, addEventListener() {},
    querySelector: selector => selector === '.modal-content' ? content : null,
  };
  const helpers = source.slice(source.indexOf('const e = '), source.indexOf('const categories = '));
  const modalSource = source.slice(source.indexOf('async function nodeComponentsModal('), source.indexOf('async function bindingModal('));
  const mappingHelpers = source.slice(source.indexOf('const OS_FAMILIES = ['), source.indexOf('\nconst osIconImage ='));
  await vm.runInNewContext(helpers + mappingHelpers + modalSource + 'nodeComponentsModal("pve-test")', {
    dialog, ...componentFormHelpers, btn: (label, _style, attrs) => `<button ${attrs}>${label}</button>`,
    alertBox: message => message, flash() {}, runAction: (_button, action) => action(), templateOsLabel: label => label, pveGiB: () => '1',
    modal(_title, html) {
      const buttons = Array.from(html.matchAll(/data-bind-template="([^"]+)" data-bind-name="([^"]*)"/g), ([, bindTemplate, bindName]) => ({
        dataset: { bindTemplate, bindName },
        addEventListener(_type, callback) { this.click = callback; },
      }));
      content = {
        querySelector: () => null,
        querySelectorAll: selector => selector === '[data-bind-template]' ? buttons : [],
      };
    },
    prompt(message, suggested) { shownPrompt = { message, suggested }; return answer; },
    async confirmAction(message) { shownConfirmation = message; return allowReplacement; },
    async api(path, method, body) {
      if (path.endsWith('/components')) return { templates };
      if (path.includes('/github-templates?')) return { templates: [] };
      if (path.endsWith('/templates/bind')) { submissions.push([method, body.vmid, body.alias]); return {}; }
      assert.fail(path);
    },
  });
  const bind = () => content.querySelectorAll('[data-bind-template]').find(button => button.dataset.bindTemplate === '9301').click();
  await bind();
  assert.match(shownPrompt.message, /#9301/);
  assert.equal(shownPrompt.suggested, 'Ubuntu 24.04 LTS');
  assert.equal(shownConfirmation, undefined);
  assert.deepEqual(submissions, []);
  answer = shownPrompt.suggested;
  await bind();
  assert.match(shownConfirmation, /#102.*#9301/);
  assert.deepEqual(submissions, []);
  allowReplacement = true;
  await bind();
  assert.deepEqual(submissions, [['POST', '9301', 'Ubuntu 24.04 LTS']]);
});

async function boot(path, currentSession = guest, { emailVerification = false, fixtures = {}, elements = {} } = {}) {
  const location = new URL(path, 'http://localhost');
  const requests = [];
  const windowEvents = new Map();
  const documentEvents = new Map();
  const status = {};
  const app = { innerHTML: '' };
  const tableEvents = new Map();
  const tableForm = { values: {}, contains: target => target === tableForm, addEventListener() {} };
  const tableBody = {};
  const pager = {};
  const table = {
    querySelector: selector => ({ tbody: tableBody, '.pager': pager, '.filters': tableForm })[selector] ?? null,
    querySelectorAll: () => [],
    addEventListener(type, listener) { tableEvents.set(type, listener); },
  };
  const dialog = { addEventListener() {} };
  const submit = {};
  const back = { addEventListener(_type, listener) { this.click = listener; } };
  const logout = {};
  const formError = {};
  const form = {
    isConnected: true,
    addEventListener(type, listener) { assert.ok(['invalid', 'submit'].includes(type)); this[type] = listener; },
    querySelector: selector => ({ '[type="submit"]': submit, '[data-logout]': logout, '.form-error': formError })[selector],
  };
  const document = {
    documentElement: { dataset: {} },
    querySelector(selector) {
      if (selector === '#auth-form' || selector === '#change-password-form') return form;
      if (selector === '[data-login-back]') return back;
      if (selector === '#auth-form [type="submit"]') return submit;
      return elements[selector] ?? ({ '#app': app, '#dialog': dialog, '#status': status, '#list': table })[selector] ?? null;
    },
    querySelectorAll() { return []; },
    addEventListener(type, listener) { documentEvents.set(type, listener); }
  };
  await vm.runInNewContext(source, {
    ...i18nStubs, AbortController, URL, URLSearchParams, document, location, matchMedia: () => ({ matches: false }),
    window: { addEventListener: (type, listener) => windowEvents.set(type, listener) },
    localStorage: { getItem: () => null }, sessionStorage: new MapWithStorage(),
    history: { replaceState: go, pushState: go },
    FormData: class {
      constructor(target) { this.values = target.values; }
      [Symbol.iterator]() { return Object.entries(this.values)[Symbol.iterator](); }
    },
    async fetch(path, options) {
      // 侧边栏角标的后台请求不计入页面本身的接口调用。
      if (path === '/api/v1/nav-counts') return { ok: true, json: async () => ({ data: fixtures[path] || {} }) };
      requests.push(path);
      let data;
      if (path === '/api/v1/session') data = currentSession;
      else if (path === '/api/v1/login') {
        const credentials = JSON.parse(options.body);
        if (credentials.password !== 'admin') return { ok: false, status: 401, json: async () => ({ error: { code: 'INVALID_CREDENTIALS', message: '密码错误' } }) };
        assert.deepEqual(credentials, { account: 'admin', password: 'admin' });
        data = emailVerification ? { requiresEmailVerification: true, challengeId: 'challenge', maskedEmail: 'a***@example.test', expiresIn: 600 } : restricted;
      } else if (path === '/api/v1/login/verification/confirm') {
        assert.equal(options.headers['X-CSRF-Token'], undefined);
        const { challengeId, code } = JSON.parse(options.body);
        assert.equal(challengeId, 'challenge');
        if (code === '123456') data = fixtures[path] ?? admin;
        else return { ok: false, status: 400, json: async () => ({ error: code === '000000' ? { code: 'LOGIN_EMAIL_CODE_EXPIRED', message: '验证码已失效' } : { code: 'LOGIN_EMAIL_CODE_INVALID', message: '验证码错误' } }) };
      } else if (path === '/api/v1/account/password') {
        assert.equal(options.headers['X-CSRF-Token'], restricted.csrf);
        assert.deepEqual(JSON.parse(options.body), { currentPassword: 'admin', password: 'updated-password' });
        data = admin;
      } else if (path === '/api/v1/logout') {
        assert.equal(options.headers['X-CSRF-Token'], restricted.csrf);
        data = { ok: true };
      } else if (Object.hasOwn(fixtures, path)) {
        const fixture = fixtures[path];
        if (typeof fixture === 'function') return fixture(options);
        data = fixture;
      }
      else if (path.startsWith('/api/v1/admin/')) {
        assert.equal(options.headers['X-CSRF-Token'], admin.csrf);
        data = [];
      } else assert.fail(`Unexpected request ${path}`);
      return { ok: true, json: async () => ({ data }) };
    }
  });
  function go(_state, _title, path) { location.href = new URL(path, location).href; }
  return {
    location, requests, back,
    get html() { return app.innerHTML; },
    get tableMarkup() { return table.innerHTML; },
    get tableRows() { return tableBody.innerHTML; },
    get error() { return formError.textContent; },
    filterTable(values) { tableForm.values = values; tableEvents.get('input')({ target: tableForm }); },
    async submit(values) { form.values = values; await form.submit({ preventDefault() {} }); },
    async visit(path) { go(null, null, path); await windowEvents.get('popstate')(); },
    async logout() { await documentEvents.get('click')({ target: { closest: selector => selector === 'button[data-logout]' ? logout : null } }); },
  };
}

test('the dashboard shows live nodes and platform management links to pending work and resource pages', async () => {
  const fixtures = {
    '/api/v1/nav-counts': { orders: 2, tickets: 0, withdrawals: 3, realnames: 7, ipChanges: 1 },
    '/api/v1/admin/products': [], '/api/v1/admin/orders': [], '/api/v1/admin/users': [],
    '/api/v1/admin/tickets': [], '/api/v1/admin/withdrawals': [], '/api/v1/admin/ip-changes': [],
    '/api/v1/admin/system-status': { database: 'sqlite', nodes: 2, enabledNodes: 1 },
    '/api/v1/admin/config-center': { runtime: { host: '127.0.0.1', port: 4180 } },
  };
  for (const path of ['/admin/overview', '/admin/overview/']) {
    const dashboard = await boot(path, admin, { fixtures });
    assert.match(dashboard.html, /<h1>数据看板<\/h1>/);
    assert.match(dashboard.html, /服务器实时情况/);
    assert.match(dashboard.html, /data-node-overview-grid/);
    assert.match(dashboard.html, /data-refresh-nodes/);
  }

  const management = await boot('/admin', admin, { fixtures });
  assert.match(management.html, /<h1>平台管理<\/h1>/);
  assert.match(management.html, /href="\/admin\/realnames" class="platform-task has-work">[^]*?待审实名<\/span>\s*<strong>7<\/strong>/);
  assert.match(management.html, /href="\/admin\/tickets" class="platform-task">[^]*?待处理工单<\/span>\s*<strong>0<\/strong>/);
  assert.match(management.html, /资源概况[\s\S]*?已启用节点<\/span><strong>1 \/ 2<\/strong>/);
  assert.match(management.html, /运行环境[\s\S]*?127\.0\.0\.1:4180/);
  assert.equal(management.requests.includes('/api/v1/admin/orders'), false);
  assert.doesNotMatch(management.html, /服务器实时情况|data-node-overview-grid/);
});

test('compute node diagnostics combines connectivity checks and resource discovery', async () => {
  const ui = await boot('/admin/compute-nodes', admin, { fixtures: {
    '/api/v1/admin/compute-nodes': { nodes: [{ id: 'pve-main', name: '测试节点', driverType: 'pve', enabled: true }] },
    '/api/v1/admin/capacity': [],
  } });
  assert.equal((ui.tableRows.match(/data-test-all="pve-main"/g) || []).length, 1);
  assert.match(ui.tableRows, /节点综合测试/);
  assert.doesNotMatch(ui.tableRows, /data-discover-node/);

  const start = source.indexOf("    if (el.matches('[data-test-all]'))");
  const end = source.indexOf("    if (el.matches('[data-sync-storage]'))", start);
  assert.ok(start >= 0 && end > start);
  const calls = [];
  const submit = {};
  const pending = { isConnected: true };
  let result;
  let discoveryFails = false;
  const run = vm.runInNewContext(`(async () => {${source.slice(start, end)}})`, {
    el: { matches: selector => selector === '[data-test-all]', dataset: { testAll: 'pve-main' } },
    dialog: {
      open: true, classList: { add() {} },
      querySelector: selector => ({ '[type="submit"]': submit, '.dialog-busy-bar': pending })[selector],
    },
    runAction: (_button, action) => action(),
    t: (message, { node }) => message.replace('{node}', node),
    e: String, statusBadge: (_status, label) => label,
    alertBox: (label, status) => `${status}: ${label}`,
    zPanel: rows => rows.map(row => row.join(' ')).join('\n'),
    modal: (title, html, button, retry) => { result = { title, html, button, retry }; },
    async api(path, method, body) {
      assert.equal(method, 'POST');
      assert.equal(Object.keys(body).length, 0);
      const suffix = path.slice('/admin/compute-nodes/pve-main'.length);
      calls.push(suffix);
      if (suffix === '/test') return { ok: true, nodeName: 'pve-main' };
      if (suffix === '/ssh/test') return { ok: false, message: '节点 SSH 未启用' };
      if (suffix === '/backup-storage/test') return { ok: true, protocol: 'nfs' };
      if (suffix !== '/discover') assert.fail(path);
      if (discoveryFails) throw new Error('无权读取节点网卡');
      return { node: 'pve-main', networks: [{ iface: 'vmbr0', bridge: 'eno1' }], storage: [{ storage: 'local', avail: 90 * 1024 ** 3 }, { storage: 'archive' }] };
    },
  });
  const runPromise = run();
  assert.equal(submit.disabled, true);
  assert.match(result.html, /正在检测连接并探测节点资源/);
  await runPromise;
  assert.equal(result.title, '节点综合测试 · pve-main');
  assert.match(result.html, /info: 节点连接测试和资源探测均已通过/);
  assert.match(result.html, /vmbr0 → eno1/);
  assert.match(result.html, /local · 90 GB/);
  assert.match(result.html, /archive · —/);
  assert.equal(result.button, '重新测试');

  discoveryFails = true;
  await result.retry();
  assert.deepEqual(calls, ['/test', '/ssh/test', '/backup-storage/test', '/discover', '/test', '/ssh/test', '/backup-storage/test', '/discover']);
  assert.match(result.html, /warning: 部分检测项未通过/);
  assert.match(result.html, /PVE API.*连接正常/);
  assert.match(result.html, /备份存储链路.*存储可用/);
  assert.match(result.html, /节点资源探测 无权读取节点网卡/);
});

test('the node wizard discards outdated WAN results and keeps manual entries', async () => {
  const start = source.indexOf('  let ikuaiWanInterfaces = [];');
  const end = source.indexOf("  form.querySelector('[data-ssh-host-key]')", start);
  assert.ok(start >= 0 && end > start);
  const control = value => ({ value, addEventListener(type, handler) { this[type] = handler; } });
  const wan = Object.assign(control('wan1'), { replaceChildren(...options) { this.options = options; } });
  const host = control('');
  const status = {};
  const requests = [];
  const dialog = { open: true };
  const button = control();
  button.addEventListener = (_type, handler) => { button.listener = handler; };
  button.click = () => { button.pending = button.listener({ currentTarget: button }); };
  const form = Object.assign(control(), {
    isConnected: true,
    elements: {
      ikuaiPublicHost: host, ikuaiEndpoint: control('first-router'), ikuaiTlsInsecure: {}, ikuaiAccessMethod: control('direct'),
    },
    querySelector: selector => selector === '[data-ikuai-wan]' ? button : status,
  });
  vm.runInNewContext(`(() => {
    let autoLoadWanInterfaces, autoPublicHost = '', explicitWan = false;
    ${source.slice(start, end)}
  })()`, {
    form, dialog, savedWanInterface: 'wan1', ikuaiWanSelect: wan, ikuaiWanName: control(''), existing: null,
    draftStep: 3, currentStep: 3,
    Option: class { constructor(label, value) { Object.assign(this, { label, value }); } },
    FormData: class { *[Symbol.iterator]() { yield ['ikuaiAuthMethod', 'password']; yield ['ikuaiPassword', 'draft-password']; } },
    nodeWizardCredential: (values, name) => values[name],
    persistDraft() {}, syncWanManual() {}, flash() {}, t: String,
    api: (_path, _method, body) => new Promise(resolve => requests.push({ body, resolve })),
    async runAction(trigger, action) {
      trigger.disabled = true;
      try { await action(); } finally { trigger.disabled = false; }
    },
  });
  const complete = async (index, name, address) => {
    requests[index].resolve({ interfaces: [{ name, address, publicAddress: address, enabled: true }] });
    await button.pending;
  };
  const switchRouter = value => {
    form.elements.ikuaiEndpoint.value = value;
    form.change({ target: { name: 'ikuaiEndpoint' } });
  };
  await complete(0, 'wan2', '203.0.113.8');
  assert.equal(wan.value, 'wan2');
  assert.equal(host.value, '203.0.113.8');

  switchRouter('second-router');
  assert.deepEqual(wan.options.map(option => option.value), ['wan1', '__manual__']);
  assert.equal(host.value, '');
  switchRouter('third-router');
  await complete(1, 'wan4', '198.51.100.12');
  assert.equal(requests[2].body.endpoint, 'third-router');
  assert.deepEqual(wan.options.map(option => option.value), ['wan1', '__manual__']);
  assert.equal(host.value, '');

  host.value = 'custom.example.test';
  host.input();
  await complete(2, 'wan3', '198.51.100.16');
  wan.change();
  assert.equal(host.value, 'custom.example.test');
  switchRouter('fourth-router');
  assert.equal(wan.value, '__manual__');
  switchRouter('fifth-router');
  dialog.open = false;
  await complete(3, 'wan5', '198.51.100.20');
  assert.equal(requests.length, 4);
  assert.equal(wan.value, '__manual__');
  assert.equal(host.value, 'custom.example.test');
});

class MapWithStorage extends Map {
  getItem(key) { return this.get(key); }
  setItem(key, value) { this.set(key, value); }
  removeItem(key) { this.delete(key); }
}

test('cloud template names can be set at binding and edited from the downloaded mapping', async () => {
  const cloudAsset = { alias: 'Debian 13', tag: 'v1', format: 'vma.zst', bindingKey: 'release-key' };
  const requests = [];
  const prompts = [];
  const messages = [];
  let binding;
  let content, markup, downloaded = false;
  const dialog = {
    open: true, classList: { add() {} }, addEventListener() {},
    querySelector: selector => selector === '.modal-content' ? content : null,
  };
  const helpers = source.slice(source.indexOf('const e = '), source.indexOf('const categories = '));
  const modalSource = source.slice(source.indexOf('async function nodeComponentsModal('), source.indexOf('async function bindingModal('));
  await vm.runInNewContext(helpers + modalSource + 'nodeComponentsModal("pve-test")', {
    dialog, ...componentFormHelpers, btn: (label, _style, attrs) => `<button ${attrs}>${label}</button>`,
    alertBox: message => message, flash: message => messages.push(message), templateOsLabel: label => label, pveGiB: () => '1',
    t: (message, params = {}) => Object.entries(params).reduce((text, [key, value]) => text.replaceAll(`{${key}}`, value), message),
    modal(_title, html) {
      markup = html;
      const buttons = Array.from(html.matchAll(/data-(bind|rename|unbind|prefetch)-cloud="(\d+)"/g), ([, op, index]) => ({
        dataset: { [`${op}Cloud`]: index },
        hasAttribute: name => name === `data-${op}-cloud`,
        addEventListener(_type, callback) { this.click = callback; },
      }));
      content = {
        querySelector: () => null,
        querySelectorAll: selector => selector.startsWith('[data-bind-cloud]') ? buttons : [],
      };
    },
    prompt(_message, suggested) {
      prompts.push(suggested);
      return prompts.length === 1 ? '我的 Debian' : '生产 Debian';
    },
    async api(path, method, body) {
      if (path.endsWith('/components')) return {
        canPrefetchCloud: true,
        cloudBindings: binding ? [{ ...binding, cachedVmid: downloaded ? '101' : '' }] : [],
        templates: downloaded ? [{ vmid: '101', name: 'tpl-cache', aliases: [], cachedAlias: 'Debian 13' }] : [],
      };
      if (path.includes('/github-templates?')) return { templates: [cloudAsset] };
      if (path.endsWith('/templates/bind-cloud')) {
        requests.push({ method, ...body });
        binding = { alias: cloudAsset.alias, key: body.key, bindingAlias: body.bindingAlias, tag: cloudAsset.tag };
        return { binding, ...(!body.previousKey && { job: { id: 1 } }) };
      }
      assert.fail(path);
    },
  });
  const button = op => content.querySelectorAll('[data-bind-cloud]').find(row => row.dataset[`${op}Cloud`] !== undefined);
  await button('bind').click();
  assert.equal(requests[0].bindingAlias, '我的 Debian');
  downloaded = true;
  await button('rename').click();
  assert.deepEqual(prompts, ['Debian 13', '我的 Debian']);
  assert.equal(requests[1].previousKey, 'release-key');
  assert.deepEqual(messages, ['已绑定「我的 Debian」，下载任务 #1', '云端模板已改名为「生产 Debian」']);
  assert.match(markup, /云端映射：生产 Debian/);
  assert.match(markup, /已下载 · #101/);
  assert.doesNotMatch(markup, /data-bind-template="101"/);
});

test('gateway services enable deployment after downloading and link failed restores to the reserved VM', async () => {
  const gateway = { id: 'idc-web-gateway', downloadId: 'idc-web-gateway-image', version: '0.1.0',
    sha256: 'gateway-hash', canDownload: true, installed: false, ready: false, size: 100, path: '/gateway.vma.zst', storage: 'local-lvm',
    network: { addressId: 'edge-ip', bridge: 'vmbr7', ip: '192.168.9.8', prefix: 24, vlanTag: 33 },
    networkOptions: [{ addressId: 'edge-ip', bridge: 'vmbr7', ip: '192.168.9.8', prefix: 24, vlanTag: 33 }] };
  const requests = [];
  let job, extraJobs = [], content, markup, tick, destination, confirmation, fieldError;
  const dialog = { open: true, close() { this.open = false; }, classList: { add() {} }, addEventListener() {},
    querySelector: selector => selector === '.modal-content' ? content : null };
  const helpers = source.slice(source.indexOf('const e = '), source.indexOf('const categories = '));
  const modalSource = source.slice(source.indexOf('async function nodeComponentsModal('), source.indexOf('async function bindingModal('));
  await vm.runInNewContext(helpers + modalSource + 'nodeComponentsModal("edge")', {
    dialog, ...componentFormHelpers, document: { activeElement: null }, btn: (label, _style, attrs) => '<button ' + attrs + '>' + label + '</button>',
    t: message => message, alertBox: message => message, flash() {},
    goTo: path => { destination = path; },
    URL, showConfigError(control, message) { fieldError = { control, message }; },
    runAction: (_button, action) => action(), async confirmAction(message) { confirmation = message; return true; },
    setInterval: callback => { tick = callback; return 1; }, clearInterval() {},
    modal(_title, html) {
      markup = html;
      if (content) content.isConnected = false;
      const nodes = new Map();
      for (const selector of ['[data-download-gateway]', '[data-deploy-gateway]', '[data-inspect-gateway]', '[data-nc-tab="jobs"]']) {
        nodes.set(selector, { addEventListener(_type, listener) { this.click = () => listener({ currentTarget: this }); } });
      }
      for (const [name, value] of Object.entries({
        gatewayAddressId: 'edge-ip', gatewayDefaultGateway: '192.168.9.1', gatewayDnsServers: '1.1.1.1, 8.8.8.8',
        gatewayPublicIngress: 'gateway.example.com', gatewayCpus: '2', gatewayMemoryGB: '4', gatewayDiskGB: '20',
      })) nodes.set(`[name="${name}"]`, { value });
      nodes.set('.nc-modal-body', {});
      content = { isConnected: true, querySelector: selector => nodes.get(selector), querySelectorAll: () => [], contains: () => false };
    },
    async api(path, method, body) {
      if (path.endsWith('/components')) return { gateway: { ...gateway }, jobs: [...extraJobs, ...(job ? [structuredClone(job)] : [])] };
      if (path.endsWith('/jobs')) return { jobs: [...extraJobs, structuredClone(job)] };
      if (path.includes('/github-templates?')) return { templates: [] };
      assert.equal(path, '/admin/compute-nodes/edge/components/install');
      if (body.network?.gateway === '192.168.10.1') {
        throw Object.assign(new Error('默认网关不在同一子网'), { field: 'network.gateway' });
      }
      requests.push({ method, body: JSON.parse(JSON.stringify(body)) });
      job = { id: 12, type: 'node_component_install', status: 'pending', payload: { componentId: body.componentId } };
      return { job };
    },
  });
  assert.match(markup, /data-download-gateway>下载网关模板/);
  assert.match(markup, /data-deploy-gateway disabled/);
  assert.match(markup, /<section class="nc-gateway">/);
  assert.match(markup, /<header class="nc-gateway-head">[\s\S]*<span class="badge warning">未下载网关模板<\/span>[\s\S]*<\/header>/);
  assert.doesNotMatch(markup, /nc-gateway-specs|<dt>模板大小<\/dt>/);
  assert.match(markup, /<div class="nc-gateway-network">[\s\S]*gatewayAddressId[\s\S]*gatewayPublicIngress/);
  assert.match(markup, /<div class="nc-gateway-resources">[\s\S]*gatewayCpus[\s\S]*gatewayDiskGB/);
  await content.querySelector('[data-download-gateway]').click();
  assert.deepEqual(requests, [{ method: 'POST', body: { componentId: gateway.downloadId, applyToNode: false, async: true } }]);
  assert.match(markup, /data-download-gateway disabled/);
  assert.match(markup, /下载网关模板 · #12 · 排队中/);
  assert.match(markup, /<header class="nc-gateway-head">[\s\S]*下载中\.\.\.[\s\S]*<\/header>/);
  job.status = 'running';
  job.progress = { phase: 'downloading', bytes: 50, total: 100, percent: 50 };
  await tick();
  assert.match(markup, /aria-valuenow="50"/);
  job.status = 'completed';
  job.progress = { phase: 'completed', bytes: 100, total: 100, percent: 100 };
  gateway.installed = gateway.ready = true;
  await tick();
  assert.match(markup, /网关模板已就绪/);
  assert.match(markup, /data-deploy-gateway>/);
  assert.match(markup, /重新下载网关模板/);
  assert.doesNotMatch(markup, /#12 · 已完成/);
  const dns = content.querySelector('[name="gatewayDnsServers"]');
  const router = content.querySelector('[name="gatewayDefaultGateway"]');
  for (const value of ['8.8.8.256', '1.1.1.1 8.8.8.8 9.9.9.9 8.8.4.4', '2001:::1']) {
    dns.value = value;
    await content.querySelector('[data-deploy-gateway]').click();
    assert.equal(fieldError.control, dns);
    assert.match(fieldError.message, /DNS/);
    assert.equal(confirmation, undefined);
    assert.equal(requests.length, 1);
  }
  dns.value = '1.1.1.1 2001:4860:4860::8888';
  router.value = '192.168.10.1';
  await content.querySelector('[data-deploy-gateway]').click();
  assert.match(confirmation, /DNS 1.1.1.1, 2001:4860:4860::8888/);
  assert.equal(fieldError.control, router);
  router.value = '192.168.9.1';
  dns.value = '1.1.1.1, 8. 8. 8. 8';
  await content.querySelector('[data-deploy-gateway]').click();
  assert.equal(dns.value, '1.1.1.1, 8.8.8.8');
  assert.match(confirmation, /DNS 1\.1\.1\.1, 8\.8\.8\.8/);
  assert.deepEqual(requests[1], { method: 'POST', body: { componentId: gateway.id, mode: 'public', sha256: 'gateway-hash',
    network: { addressId: 'edge-ip', bridge: 'vmbr7', ip: '192.168.9.8', prefix: 24, vlanTag: 33, gateway: '192.168.9.1',
      dnsServers: ['1.1.1.1', '8.8.8.8'], publicIngress: 'gateway.example.com' }, resources: { cpus: 2, memoryGB: 4, diskGB: 20 } } });
  job = { id: 13, type: 'node_component_install', status: 'running', payload: { componentId: gateway.id, vmid: '108' } };
  await tick();
  assert.doesNotMatch(markup, /data-inspect-gateway/);
  job.status = 'pending';
  job.error = "found no device mapping information for device 'drive-scsi0' Traceback (most recent call last)";
  await tick();
  assert.match(markup, /#13 · 等待重试/);
  assert.match(markup, /网关模板缺少系统盘映射/);
  assert.doesNotMatch(markup, /Traceback/);
  job.status = 'failed';
  job.error = '网关虚拟机身份未确认，请先核对上次恢复结果';
  await tick();
  assert.match(markup, /data-retry-node-job="13">继续任务/);
  assert.match(markup, /网关虚拟机身份未确认，请先核对上次恢复结果/);
  assert.match(markup, /data-inspect-gateway>查看虚拟机/);
  extraJobs = [{ id: 1606, type: 'node_component_delete', status: 'completed', payload: { componentId: gateway.downloadId } }];
  await tick();
  assert.doesNotMatch(markup, /#1606/);
  extraJobs.push({ id: 1607, type: 'node_gateway_upgrade', status: 'failed', payload: { vmid: '301' }, error: '旧网关升级失败' });
  await tick();
  assert.match(markup, /升级网关 · #1607/);
  extraJobs.push({ id: 1608, type: 'node_gateway_upgrade', status: 'completed', payload: { vmid: '301' } });
  await tick();
  assert.doesNotMatch(markup, /#1607|旧网关升级失败/);
  assert.match(markup, /data-inspect-gateway>查看虚拟机/);
  await content.querySelector('[data-inspect-gateway]').click();
  assert.equal(destination, '/cloud-servers/server?nodeId=edge&vmid=108&from=vms');
  assert.equal(dialog.open, false);
});

test('successful gateway work clears recovered failure cards on every render', () => {
  const start = source.indexOf('    const gateway = data.gateway;', source.indexOf('async function nodeComponentsModal('));
  const end = source.indexOf('    const gatewayNetworkOptions =', start);
  const failedUpgrade = { id: 10, type: 'node_gateway_upgrade', status: 'failed',
    payload: { gatewayId: 7, vmid: '301' }, updatedAt: '2026-12-19T01:00:00Z' };
  const failedDeployment = { id: 11, type: 'node_component_install', status: 'failed',
    payload: { componentId: 'idc-web-gateway', vmid: '301' }, updatedAt: failedUpgrade.updatedAt };
  const success = { id: 12, type: 'node_component_install', status: 'completed',
    payload: { componentId: 'idc-web-gateway', vmid: '301' }, updatedAt: '2026-12-19T02:00:00Z' };
  const visible = (jobs, instances = [{ id: 7, vmid: '301' }]) => Array.from(vm.runInNewContext(
    source.slice(start, end) + 'jobsList.map(job => job.id)',
    { data: { gateway: { id: 'idc-web-gateway', instances }, jobs } },
  ));
  assert.deepEqual(visible([failedUpgrade, failedDeployment]), [10, 11]);
  assert.deepEqual(visible([failedUpgrade, failedDeployment, success]), [12]);
  assert.deepEqual(visible([failedUpgrade, { ...success, status: 'running' }]), [10, 12]);
  assert.deepEqual(visible([failedUpgrade, { ...success, type: 'node_gateway_upgrade' }]), [12]);
  const otherVm = { ...success, payload: { ...success.payload, vmid: '302' } };
  assert.deepEqual(visible([failedUpgrade, failedDeployment, otherVm]), [10, 11, 12]);
  assert.deepEqual(visible([failedUpgrade, otherVm], [{ id: 8, vmid: '302' }]), [12]);
  assert.deepEqual(visible([{ ...failedUpgrade, updatedAt: '2026-12-19T03:00:00Z' }, success]), [10, 12]);
  assert.deepEqual(visible([failedUpgrade, { ...success, id: 9 }]), [9]);
  assert.deepEqual(visible([{ ...failedUpgrade, updatedAt: '' }, { ...success, updatedAt: '' }]), [12]);
});

test('gateway upgrade keeps the component modal open and reports background completion or verified rollback', async () => {
  const start = source.indexOf("    content.querySelectorAll('[data-upgrade-gateway]')");
  const end = source.indexOf("    content.querySelector('[data-download-gateway]')", start);
  const background = source.slice(source.indexOf('function submitBackgroundTask('), source.indexOf('function fallbackExecCopy('));
  for (const terminal of ['completed', 'failed']) {
    const messages = [];
    let listener, polls = 0;
    const dialog = { open: true, close() { this.open = false; } };
    const button = { dataset: { upgradeGateway: '9' }, addEventListener(_event, handler) { listener = handler; } };
    vm.runInNewContext(background + source.slice(start, end), {
      dialog, nodeId: 'edge', gateway: { instances: [{ id: 9, vmid: '301' }] },
      content: { querySelectorAll: () => [button] },
      confirmAction: async () => true, isCurrent: () => dialog.open,
      componentFeedbackContext: () => dialog.open ? {} : null, renderModal: async () => {},
      flash: (message, error = false) => messages.push({ message, error }),
      setTimeout: resolve => resolve(),
      async api(path, method) {
        assert.equal(dialog.open, true);
        if (method === 'POST') {
          assert.equal(path, '/admin/compute-nodes/edge/gateways/9/upgrade');
          return { job: { id: 77 } };
        }
        polls++;
        return { jobs: [{ id: 77, status: polls === 1 ? 'running' : terminal,
          error: terminal === 'failed' ? '网关升级失败，旧版本已恢复' : '' }] };
      },
    });
    await listener();
    assert.equal(dialog.open, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(polls, 2);
    assert.equal(messages.at(-1).error, terminal === 'failed');
    assert.match(messages.at(-1).message, terminal === 'failed' ? /旧版本已恢复/ : /服务校验通过/);
  }
});

test('node storage meters stay in name order when PVE changes the order and usage values', () => {
  const start = source.indexOf('const buildLiveMetrics =');
  const end = source.indexOf('const networkNotice =', start);
  const helpers = source.slice(source.indexOf('function nodeMetricNumber('), source.indexOf('function nodeOverviewCard('));
  const buildLiveMetrics = vm.runInNewContext(helpers + source.slice(start, end) + 'buildLiveMetrics', {
    formatBytes: String,
    meterRow: (label, usedText) => `${label}: ${usedText}\n`,
  });
  const local = { storage: 'local', type: 'dir', total: 100, used: 7 };
  const lvm = { storage: 'local-lvm', type: 'lvmthin', total: 800, used: 93 };
  const partial = buildLiveMetrics({ status: { cpu: '', uptime: 0, memory: { total: 200 }, rootfs: { total: 500, used: null } } });
  assert.equal(partial.memText, '— / 200');
  assert.equal(partial.memPct, null);
  assert.equal(partial.cpuPct, null);
  assert.equal(partial.upText, '0 小时 0 分钟');
  assert.match(partial.storageHtml, /— \/ 500/);
  assert.equal(buildLiveMetrics({ storage: [{ ...local, used: null }] }).storageHtml, 'local (dir): — / 100\n');
  assert.equal(buildLiveMetrics({ status: { memory: { total: 200, used: 0 } } }).memText, '0 / 200');
  assert.equal(buildLiveMetrics({ storage: [lvm, local] }).storageHtml, 'local (dir): 7 / 100\nlocal-lvm (lvmthin): 93 / 800\n');
  assert.equal(buildLiveMetrics({ storage: [{ ...local, used: 8 }, lvm] }).storageHtml, 'local (dir): 8 / 100\nlocal-lvm (lvmthin): 93 / 800\n');
});

test('console home omits the standalone account shortcut', () => {
  const start = source.indexOf('async function homePage()');
  const end = source.indexOf('async function withdrawModal()', start);
  const body = source.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(body.includes('${pageHead(`欢迎回来，${data.user.name}`)}'));
  assert.ok(!body.includes("link('/account', '查看账户'"));
});

test('node control modal polls live metrics every half second only while visible', () => {
  const start = source.indexOf('async function nodeControlModal(');
  const end = source.indexOf('async function nodeComponentsModal(', start);
  const body = source.slice(start, end);
  assert.ok(body.includes('const isControlVisible = () => isCurrentControl() && !document.hidden'));
  assert.ok(body.includes("document.addEventListener?.('visibilitychange', onVisibilityChange)"));
  assert.ok(body.includes('if (ctrlBusy || !isControlVisible()) return;'));
  assert.ok(body.includes('}, 500);'));
  assert.ok(!body.includes('}, 2000);'));
});

test('global delivery settings display the saved switch and lock time outside the orders page', async () => {
  const ui = await boot('/admin/system-config?group=delivery', admin, { fixtures: {
    '/api/v1/admin/system-status': {},
    '/api/v1/admin/config-center': {
      groups: [{ id: 'runtime', name: '服务运行参数' }, { id: 'delivery', name: '全局交付设置' }],
      fields: [
        { group: 'delivery', key: 'AUTO_PROVISION_ON_PAYMENT', type: 'boolean', value: '1', label: '支付后自动开通' },
        { group: 'delivery', key: 'UNPAID_ORDER_LOCK_MINUTES', type: 'number', value: '20', label: '未支付订单占用库存时间（分钟）' },
      ],
    },
    '/api/v1/admin/orders': [],
  } });
  assert.match(ui.html, /<h1>全局交付设置<\/h1>/);
  assert.match(ui.html, /name="AUTO_PROVISION_ON_PAYMENT"[^>]*checked/);
  assert.match(ui.html, /name="UNPAID_ORDER_LOCK_MINUTES"[^>]*value="20"/);
  assert.match(ui.html, /data-delivery-overrides/);
  await ui.visit('/admin/orders');
  assert.doesNotMatch(ui.html + ui.tableMarkup, /支付后自动开通|data-delivery-overrides/);
  assert.equal(ui.requests.filter(path => path === '/api/v1/admin/config-center').length, 1);
});

test('purchase page mounts with or without a DDoS grade and with an empty catalog', async () => {
  const baseProduct = { id: 1, name: 'Cloud VM', kind: 'cloud', billingMode: 'fixed', region: 'HK', family: 'General',
    cpu: 2, memory: 4, disk: 40, bandwidth: 100, traffic: 500, monthlyPrice: 1200, stock: 1, images: ['Debian-13'] };
  const resources = Object.fromEntries(['cpu', 'memory', 'disk', 'bandwidth', 'traffic'].map(key =>
    [key, { min: baseProduct[key], max: baseProduct[key] * 2, step: baseProduct[key], unitPrice: 150 }]));
  const dynamicProduct = { ...baseProduct, billingMode: 'dynamic', monthlyPrice: 1990, resources };
  for (const products of [[], [baseProduct], [{ ...baseProduct, ddosProtectionLevel: 20 }], [dynamicProduct]]) {
    const elements = new Map();
    let onInput;
    const root = {
      set innerHTML(html) {
        this.markup = html;
        elements.clear();
        for (const [, selector] of html.matchAll(/\s(data-summary-[\w-]+|data-mobile-total|data-coupon-feedback|data-quantity-step="-?1")(?=[\s=>])/g)) {
          const dt = { tagName: 'DT' };
          const dd = { previousElementSibling: dt };
          elements.set(`[${selector}]`, { dataset: {}, closest: tag => tag === 'dd' ? dd : null });
        }
        elements.set('#buy-total', {});
      },
      querySelector: selector => elements.get(selector) ?? null,
      addEventListener(type, handler) { if (type === 'input') onInput = handler; },
    };
    const ui = await boot('/products/cvm', guest, { fixtures: { '/api/v1/products?kind=cloud': products }, elements: { '#product-config': root } });
    assert.doesNotMatch(ui.html, /加载失败/);
    const dynamic = products[0] === dynamicProduct;
    assert.equal(elements.get('#buy-total').textContent, dynamic ? '￥19.90' : products.length ? '￥12.00' : '—');
    if (dynamic) {
      assert.match(root.markup, /￥19\.90<small> 起<\/small>/);
      onInput({ target: { name: 'config-cpu', value: '4', matches: () => false } });
      assert.equal(elements.get('#buy-total').textContent, '￥22.90');
    }
    assert.equal(elements.get('[data-summary-data-disk]').closest('dd').hidden, true);
    assert.equal(elements.get('[data-summary-security]').closest('dd').previousElementSibling.hidden, true);
    if (products[0]?.ddosProtectionLevel) assert.match(root.markup, /DDoS 防护等级<\/dt><dd>20 Gbps<\/dd>/);
    else assert.doesNotMatch(root.markup, /DDoS 防护等级/);
  }
});

test('purchase flows show a blank security-group selector when the owner has no groups', async () => {
  const product = { id: 1, name: 'Cloud VM', kind: 'cloud', billingMode: 'fixed', region: 'HK', family: 'General',
    cpu: 2, memory: 4, disk: 40, bandwidth: 100, traffic: 500, monthlyPrice: 1200, stock: 1, images: ['Debian-13'] };
  const customer = { user: { id: 7, name: '客户', role: 'customer' }, csrf: 'customer' };
  const adminSession = { user: { ...admin.user }, csrf: admin.csrf };
  const createRoot = () => {
    const elements = new Map();
    const root = {
      set innerHTML(markup) {
        this.markup = markup;
        elements.clear();
        for (const [, selector] of markup.matchAll(/\s(data-summary-[\w-]+|data-mobile-total|data-coupon-feedback|data-quantity-step="-?1")(?=[\s=>])/g)) {
          const dt = { tagName: 'DT' };
          const dd = { previousElementSibling: dt };
          elements.set(`[${selector}]`, { dataset: {}, closest: tag => tag === 'dd' ? dd : null });
        }
        elements.set('#buy-total', {});
      },
      querySelector: selector => elements.get(selector) ?? null,
      addEventListener() {},
    };
    return root;
  };
  const customerRoot = createRoot();
  await boot('/products/cvm', customer, { fixtures: {
    '/api/v1/products?kind=cloud': [product],
    '/api/v1/security/groups': [],
  }, elements: { '#product-config': customerRoot } });
  assert.match(customerRoot.markup, /<select name="securityGroupId" aria-label="选择安全组"><\/select>/);
  assert.doesNotMatch(customerRoot.markup, /暂无可用安全组|去创建安全组|\/security\/groups/);
  assert.match(customerRoot.markup, /name="securityGroup"[^>]*disabled/);

  const adminRoot = createRoot();
  await boot('/admin/vm-purchase', adminSession, { fixtures: {
    '/api/v1/admin/pve/checkout-options': { users: [{ id: 7, name: '客户' }], products: [product], groups: [] },
  }, elements: { '#product-config': adminRoot } });
  assert.match(adminRoot.markup, /<select name="securityGroupId" aria-label="选择安全组"><\/select>/);
  assert.doesNotMatch(adminRoot.markup, /暂无可用安全组|去创建安全组/);
});

test('claim form omits blank bandwidth, submits explicit values and only syncs limits on request', async () => {
  let submit, markup;
  const requests = [];
  const fixtures = {
    '/admin/users': [{ id: 1, name: 'Admin', role: 'admin' }],
    '/admin/products': [],
    '/admin/compute-nodes': { nodes: [] },
    '/admin/pve/claim-options?nodeId=direct&vmid=108': {},
  };
  const claimSource = source.slice(source.indexOf('async function pveClaimModal('), source.indexOf('const nodeWizardDraftKey'));
  await vm.runInNewContext(claimSource + '\npveClaimModal("direct", "108", "Test VM");', {
    ...explicitLimitTestHelpers,
    t: String, zTipIcon: () => '',
    api(path, method, body) {
      if (path === '/admin/pve/claim') {
        requests.push({ method, ...body });
        return { instance: { id: 3 } };
      }
      assert.ok(Object.hasOwn(fixtures, path), path);
      return Promise.resolve(fixtures[path]);
    },
    modal(_title, fields, _label, handler) { markup = fields; submit = handler; },
    dialog: {
      classList: { add() {} }, close() {},
      querySelectorAll: () => [],
      querySelector: selector => ({
        '[name="expiryMode"]': { value: 'unlimited', addEventListener() {} },
        '[data-claim-term]': {},
        '[data-claim-billing]': {},
      }[selector] ?? null),
    },
    e: String, field: (_label, html) => html, fieldGroup: (_label, html) => html,
    select: (name, choices, value) => name === 'productId' ? `<select value="${value}">${choices.map(([, label]) => label)}</select>` : '',
    input: (name, { type = 'text' } = {}) => `<input name="${name}" type="${type}">`, area: () => '', info: () => '', flash() {}, rerender() {}, goTo() {}, periods: [],
  });
  assert.match(markup, /<input type="checkbox" name="applyPveBandwidth">/);
  assert.match(markup, /name="currentPassword" type="password"/);
  assert.match(markup, /<select value="0">不关联商品<\/select>/);
  assert.match(markup, /name="claimType" value="instance" checked/);
  assert.match(markup, /data-claim-pane="infra" hidden disabled/);
  assert.match(markup, /name="infraProtected" checked/);
  const values = { claimType: 'instance', userId: '1', productId: '0', expiryMode: 'unlimited', months: '1', cpu: '1', memory: '1', disk: '10', networkMode: 'nat',
    maxNatRulesMode: 'inherit', maxNatRulesValue: '', maxSnapshotsMode: 'inherit', maxSnapshotsValue: '', maxBackupsMode: 'inherit', maxBackupsValue: '', ikuaiAction: 'none' };
  await submit({ ...values, bandwidth: '' });
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].productId, 0);
  assert.equal(requests[0].expiryMode, 'unlimited');
  assert.equal(Object.hasOwn(requests[0], 'months'), false);
  assert.equal(Object.hasOwn(requests[0], 'monthlyPrice'), false);
  assert.equal(Object.hasOwn(requests[0], 'bandwidth'), false);
  assert.equal(requests[0].applyPveBandwidth, false);
  assert.equal(Object.hasOwn(requests[0], 'maxNatRules'), false);
  assert.equal(Object.hasOwn(requests[0], 'currentPassword'), false);
  await submit({ ...values, bandwidth: '200', applyPveBandwidth: 'on', deletionLocked: 'on', currentPassword: 'Existing-VM-Password' });
  assert.equal(requests[1].bandwidth, 200);
  assert.equal(requests[1].applyPveBandwidth, true);
  assert.equal(requests[1].deletionLocked, true);
  assert.equal(requests[1].currentPassword, 'Existing-VM-Password');
  await submit({ ...values, expiryMode: 'fixed', months: '3' });
  assert.equal(requests[2].expiryMode, 'fixed');
  assert.equal(requests[2].months, 3);
  await submit({ ...values, networkMode: 'dedicated', maxNatRules: '4' });
  assert.equal(Object.hasOwn(requests[3], 'maxNatRules'), false);
  await submit({ ...values, maxNatRulesMode: 'unlimited' });
  assert.equal(requests[4].maxNatRules, 0);
  await submit({ ...values, maxSnapshotsMode: 'limited', maxSnapshotsValue: '4' });
  assert.equal(requests[5].maxSnapshots, 4);
});

test('claim form shows the iKuai IP picker and port mapping quota only for NAT and honors the selected validity mode', async () => {
  const control = value => ({ value, addEventListener(_type, handler) { this.change = handler; } });
  const networkMode = control('dedicated');
  const product = control('0');
  const expiry = control('unlimited');
  const term = {}, billing = {};
  const picker = {};
  const natLimit = { disabled: false };
  const natLink = { open: false };
  const action = control('none');
  const ip = control('');
  const bind = {};
  const create = {};
  const rules = ['192.168.9.200', '192.168.9.200', '192.168.9.201'].map((lanAddr, index) => ({
    ...control(String(index + 3)), dataset: { lanAddr }, parentElement: {}, checked: false,
  }));
  let submit, markup, request;
  const controls = new Map([
    ['[name="productId"]', product],
    ['[name="expiryMode"]', expiry],
    ['[data-claim-term]', term],
    ['[data-claim-billing]', billing],
    ['[name="networkMode"]', networkMode],
    ['[name="ip"]', ip],
    ['[data-claim-ikuai-ip-wrap]', picker],
    ['[data-claim-nat-limit]', natLimit],
    ['[data-claim-nat-link]', natLink],
    ['[name="ikuaiAction"]', action],
    ['[data-claim-bind-wrap]', bind],
    ['[data-claim-create-wrap]', create],
  ]);
  const products = [
    { id: 2, name: 'Public VM', kind: 'cloud', networkMode: 'dedicated' },
    { id: 3, name: 'NAT VM', kind: 'cloud', networkMode: 'nat' },
  ];
  const claimSource = source.slice(source.indexOf('async function pveClaimModal('), source.indexOf('const nodeWizardDraftKey'));
  await vm.runInNewContext(claimSource + '\npveClaimModal("direct", "108", "Test VM");', {
    ...explicitLimitTestHelpers,
    t: String, zTipIcon: () => '',
    api: async (path, _method, body) => {
      if (path === '/admin/pve/claim') {
        request = body;
        return { instance: { id: 1 } };
      }
      if (path === '/admin/products') return products;
      if (path === '/admin/users') return [{ id: 1, name: 'Admin', role: 'admin' }];
      if (!path.startsWith('/admin/pve/claim-options')) return {};
      return { ikuaiConfigured: true, addresses: [{ ip: '192.168.9.2' }], dnatRules: rules.map((rule, index) => ({
        id: Number(rule.value), lanAddr: rule.dataset.lanAddr, interfaceName: 'wan1', protocol: 'tcp+udp',
        wanPort: index === 1 ? '20001-20200' : '20000', lanPort: index === 1 ? '20001-20200' : '22',
      })) };
    },
    modal(_title, fields, _label, handler) { markup = fields; submit = handler; },
    dialog: {
      classList: { add() {} }, close() {}, querySelector: selector => controls.get(selector),
      querySelectorAll: selector => selector === '[name="ikuaiRuleIds"]' ? rules
        : selector === '[name="ikuaiRuleIds"]:checked:not(:disabled)' ? rules.filter(rule => rule.checked && !rule.disabled && !bind.disabled) : [],
    },
    e: String, field: (_label, html) => html, fieldGroup: (_label, html) => html,
    select: () => '', input: () => '', area: () => '', info: () => '', flash() {}, rerender() {}, periods: [],
  });
  assert.equal(picker.hidden, true);
  assert.equal(natLimit.hidden, true);
  assert.equal(natLimit.disabled, true);
  assert.equal(natLink.hidden, true);
  assert.equal(action.disabled, true);
  assert.equal(term.hidden, true);
  networkMode.value = 'nat';
  networkMode.change();
  assert.equal(picker.hidden, false);
  assert.equal(natLimit.hidden, false);
  assert.equal(natLimit.disabled, false);
  assert.equal(natLink.hidden, false);
  assert.equal(action.disabled, false);
  assert.match(markup, /name="ikuaiRuleIds" value="4".*\n\s*<span>#4 wan1:20001-20200 → 192\.168\.9\.200:20001-20200 \(TCP\+UDP\)/);
  action.value = 'bind_existing';
  action.change();
  assert.equal(bind.disabled, false);
  const values = { claimType: 'instance', userId: '1', networkMode: 'nat', ikuaiAction: 'bind_existing' };
  await assert.rejects(submit(values), /请至少勾选一条/);
  rules[0].checked = true;
  rules[0].change();
  assert.equal(ip.value, '192.168.9.200');
  assert.equal(rules[2].disabled, true);
  rules[1].checked = true;
  rules[1].change();
  await submit({ ...values, ip: ip.value });
  assert.deepEqual([...request.ikuaiRuleIds], [3, 4]);
  ip.value = '192.168.9.201';
  ip.change();
  assert.equal(rules[2].disabled, false);
  assert.equal(rules[0].checked, false);
  assert.equal(rules[1].checked, false);
  rules[2].checked = true;
  action.value = 'create_nat';
  action.change();
  assert.equal(create.disabled, false);
  assert.equal(bind.disabled, true);
  assert.equal(rules[2].checked, false);
  await submit({ ...values, ikuaiAction: 'create_nat', protocol: 'tcp+udp' });
  assert.equal(request.protocol, 'tcp+udp');
  networkMode.value = 'dedicated';
  networkMode.change();
  assert.equal(picker.hidden, true);
  assert.equal(create.disabled, true);
  assert.equal(action.value, 'none');
  product.value = '3';
  product.change();
  assert.equal(picker.hidden, false);
  assert.equal(natLimit.hidden, false);
  assert.equal(expiry.value, 'fixed');
  assert.equal(term.hidden, false);
  assert.equal(billing.hidden, false);
  expiry.value = 'unlimited';
  expiry.change();
  assert.equal(term.hidden, true);
  assert.equal(billing.hidden, true);
  product.value = '2';
  product.change();
  assert.equal(picker.hidden, true);
  assert.equal(natLimit.hidden, true);
  assert.equal(natLimit.disabled, true);
  assert.equal(expiry.value, 'unlimited');
});

test('disk I/O presets submit numeric limits and reopen as the selected tier', () => {
  const start = source.indexOf('const DISK_IO_FORM_FIELDS');
  const end = source.indexOf('const VM_PREFERENCE_FIELDS', start);
  const diskHelpers = vm.runInNewContext(source.slice(start, end) + '\n({ diskIoFields, readDiskIoFields })', {
    explicitLimitField: (name, label) => `<label>${label}<select name="${name}Mode"></select><input name="${name}Value"></label>`,
    field: (_label, content) => content,
    select: (name, choices, selected) => `<select name="${name}" data-selected="${selected}">${choices.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select>`,
    readExplicitLimit: (values, name) => values[`${name}Mode`] === 'unlimited' ? 0 : Number(values[`${name}Value`]),
  });
  const scope = 'dedicatedDiskIo';
  for (const [mode, label, limits] of [
    ['low', '低档 · 50 / 25 MiB/s · 1500 / 750 IOPS', { readMiB: 50, writeMiB: 25, readIops: 1500, writeIops: 750 }],
    ['medium', '中档 · 100 / 50 MiB/s · 3000 / 1500 IOPS', { readMiB: 100, writeMiB: 50, readIops: 3000, writeIops: 1500 }],
    ['high', '高档 · 200 / 100 MiB/s · 6000 / 3000 IOPS', { readMiB: 200, writeMiB: 100, readIops: 6000, writeIops: 3000 }],
  ]) {
    const saved = diskHelpers.readDiskIoFields({ dedicatedDiskIoMode: mode }, scope);
    assert.deepEqual({ ...saved }, limits);
    const reopened = diskHelpers.diskIoFields(saved, {}, '使用系统默认', scope);
    assert.ok(reopened.includes(`name="dedicatedDiskIoMode" data-selected="${mode}"`));
    assert.ok(reopened.includes(`<option value="${mode}">${label}</option>`));
    assert.match(reopened, /data-disk-io-values="dedicatedDiskIo" disabled hidden/);
  }
  assert.equal(diskHelpers.readDiskIoFields({ diskIoMode: 'inherit' }), null);
  assert.deepEqual({ ...diskHelpers.readDiskIoFields({ diskIoMode: 'unlimited' }) },
    { readMiB: 0, writeMiB: 0, readIops: 0, writeIops: 0 });
  const markup = diskHelpers.diskIoFields({ readMiB: 0, writeMiB: 50, readIops: 0, writeIops: 1500 }, {}, '使用预设');
  assert.match(markup, /data-selected="custom"/);
  assert.match(markup, /name="diskIo-readMiBMode"/);
  assert.match(markup, /name="diskIo-writeMiBValue"/);
  assert.deepEqual({ ...diskHelpers.readDiskIoFields({ diskIoMode: 'custom',
    'diskIo-readMiBMode': 'unlimited', 'diskIo-writeMiBMode': 'limited', 'diskIo-writeMiBValue': '25',
    'diskIo-readIopsMode': 'limited', 'diskIo-readIopsValue': '2000', 'diskIo-writeIopsMode': 'unlimited' }) },
  { readMiB: 0, writeMiB: 25, readIops: 2000, writeIops: 0 });
});

test('admin VM settings only submit an explicitly entered extension for a finite term', async () => {
  const modalSource = source.slice(source.indexOf('function adminInstanceEditModal('), source.indexOf('async function adminUserVmUnclaimModal('));
  let submit, markup, draftExclude;
  const patches = [];
  const errors = [];
  const form = { elements: { maxSnapshotsMode: {} } };
  const render = vm.runInNewContext(modalSource + '\nadminInstanceEditModal;', {
    ...explicitLimitTestHelpers,
    e: String,
    t: String,
    field: (label, control) => label + control,
    input: name => '<input name="' + name + '">',
    info: fields => fields.map(([label, value]) => label + value).join(''),
    expiryDate: value => value || '无限期',
    alertBox: String,
    modal(_title, fields, _label, handler, options) {
      markup = fields;
      submit = handler;
      draftExclude = options.draftExclude;
    },
    api: async (path, method, body) => {
      if (body.maxSnapshots === null) throw Object.assign(new Error('未配置快照上限'), { code: 'SNAPSHOT_LIMIT_NOT_CONFIGURED' });
      patches.push({ path, method, ...body });
    },
    bindConfigErrors() {},
    showConfigError: (control, message) => errors.push({ control, message }),
    dialog: { close() {}, querySelector: () => form }, flash() {}, rerender() {},
  });
  const instance = { id: 3, kind: 'cloud', name: 'VM', expiresAt: '2027-01-10T00:00:00.000Z' };
  const path = '/admin/instances/3';
  render(instance, path);
  assert.match(markup, /当前有效期2027-01-10/);
  assert.match(markup, /name="extendDays"/);
  assert.ok(draftExclude.includes('extendDays'));
  await submit({ extendDays: '' });
  await submit({ extendDays: '4' });
  assert.deepEqual(patches, [{ path, method: 'PATCH' }, { path, method: 'PATCH', extendDays: 4 }]);
  assert.equal(await submit({ maxSnapshotsMode: 'inherit' }, form), false);
  assert.deepEqual(errors, [{ control: form.elements.maxSnapshotsMode, message: '未配置快照上限' }]);
  render({ ...instance, expiresAt: '' }, path);
  assert.match(markup, /当前有效期无限期/);
  assert.doesNotMatch(markup, /name="extendDays"/);
});

test('claim edit prepopulates settings and saves changed fields without resubmitting the password mask', async () => {
  const helpers = source.slice(source.indexOf('function claimEditSection('), source.indexOf('async function infraVmEditModal('));
  let markup, submit, options;
  const patches = [];
  const makeControl = value => ({
    value, label: {}, closest() { return this.label; },
    addEventListener(type, callback) { this[type] = callback; },
  });
  const form = { elements: {
    expiryMode: makeControl('fixed'), expiresAt: makeControl(''), productId: makeControl('20'),
    monthlyPrice: makeControl('15.75'), currentPassword: makeControl(''),
  }, querySelector: () => null, querySelectorAll: () => [] };
  const render = vm.runInNewContext(helpers + '\nclaimedInstanceEditModal;', {
    ...explicitLimitTestHelpers, e: value => String(value ?? ''), info: () => '',
    field: (label, body) => label + body,
    input: (name, { value = '' }) => `<input name="${name}" value="${value}">`,
    select: (name, choices, value) => `<select name="${name}" data-selected="${value}">${choices.map(row => row.join(' ')).join(' ')}</select>`,
    instancesLink: () => '/cloud-servers/server?id=3', legacyUpstreamProduct: () => false,
    link: () => '', btn: () => '', bindConfigErrors() {}, flash() {}, rerender() {},
    modal(_title, html, _save, handler, config) { markup = html; submit = handler; options = config; },
    dialog: { classList: { add() {} }, close() {}, querySelector: () => form },
    api: (path, method, body) => patches.push({ path, method, body: JSON.parse(JSON.stringify(body)) }),
  });
  const path = '/admin/instances/3';
  render({ id: 3, userId: 7, name: 'VM', hasInitialPassword: true, expiresAt: '2027-01-10T00:00:20.000Z',
    productId: 20, monthlyPrice: 1575, product: { traffic: 50, addonPrices: { dataDisk: 300 } }, image: 'Debian 13' },
  path, [{ id: 20, kind: 'cloud', name: 'Cloud product' }]);
  const mask = '••••••••••••••••';
  assert.match(markup, new RegExp(mask));
  assert.equal(options.draft, false);
  const values = { name: 'VM', remark: '', productId: '20', monthlyPrice: '15.75', expiresAt: /name="expiresAt" value="([^"]+)"/.exec(markup)[1],
    expiryMode: 'fixed', trafficMode: 'limited', trafficValue: '50', dataDiskUnitPrice: '3.00',
    maxNatRulesMode: 'inherit', maxSnapshotsMode: 'inherit', maxBackupsMode: 'inherit', initialUser: 'root', image: 'Debian 13', currentPassword: mask };
  await submit(values, form);
  assert.deepEqual(patches, []);
  form.elements.expiryMode.value = 'unlimited';
  form.elements.expiryMode.change();
  assert.equal(form.elements.expiresAt.disabled, true);
  await submit({ ...values, expiryMode: 'unlimited', image: 'Debian 14', trafficMode: 'unlimited' }, form);
  assert.deepEqual(patches, [{ path, method: 'PATCH', body: { claim: { traffic: 0, expiryMode: 'unlimited', image: 'Debian 14' } } }]);
});

test('image download progress and inventory update without rebuilding the focused form', async () => {
  const job = { id: 32, type: 'node_image_download', status: 'running', payload: { filename: 'rescue.iso' },
    progress: { phase: 'downloading', bytes: 10, total: 100 } };
  const document = { activeElement: null };
  let content;
  let rendered = 0;
  let tick;
  let inventory = [];
  const dialog = { open: true, classList: { add() {} }, addEventListener() {}, querySelector: x => x === '.modal-content' ? content : null };
  const makeElement = (dataset = {}) => ({ dataset, events: {}, addEventListener(type, listener) { this.events[type] = listener; } });
  const btn = (label, _style, attrs) => `<button type="button" ${attrs}>${label}</button>`;
  const helpers = source.slice(source.indexOf('const e = '), source.indexOf('const categories = '));
  const modalSource = source.slice(source.indexOf('async function nodeComponentsModal('), source.indexOf('async function bindingModal('));
  await vm.runInNewContext(helpers + modalSource + 'nodeComponentsModal("pve-test")', {
    dialog, document, URL, btn, icon: () => '', alertBox: message => message, field: (label, body) => label + body,
    input: () => '', select: () => '', t: value => value,
    runAction: (_el, action) => action(), setInterval: callback => { tick = callback; return 1; }, clearInterval() {},
    modal() {
      rendered += 1;
      if (content) content.isConnected = false;
      const tab = makeElement({ ncTab: 'images' });
      const nodes = new Map([
        ['.nc-modal-body', {}], ['[data-nc-tab="images"]', tab], ['[data-nc-tab="jobs"]', {}],
        ['[data-node-image-jobs]', {}], ['[data-node-image-list]', makeElement()], ['[data-node-image-count]', {}],
        ['[data-node-image-notices]', {}], ['[name="node-image-url"]', makeElement()],
      ]);
      content = {
        isConnected: true,
        querySelector: selector => nodes.get(selector), querySelectorAll: selector => selector === '[data-nc-tab]' ? [tab] : [],
        contains: element => [...nodes.values()].includes(element),
      };
    },
    async api(path) {
      if (path.endsWith('/components')) return { jobs: [structuredClone(job)] };
      if (path.endsWith('/jobs')) return { jobs: [structuredClone(job)] };
      if (path.endsWith('/images')) return { images: inventory, sshEnabled: true };
      if (path.includes('/github-templates?')) return { templates: [], repo: '', repoUrl: '' };
      assert.fail(path);
    },
  });
  await content.querySelector('[data-nc-tab="images"]').events.click();
  const count = rendered;
  const field = content.querySelector('[name="node-image-url"]');
  field.value = 'https://example.org/next.iso';
  field.events.input();
  document.activeElement = field;
  Object.assign(job.progress, { bytes: 50 });
  await tick();
  assert.match(content.querySelector('[data-node-image-jobs]').innerHTML, /aria-valuenow="50"/);
  job.status = 'completed';
  Object.assign(job.progress, { bytes: 100 });
  inventory = [{ filename: 'rescue.iso', group: 'iso', storage: 'local', size: 100 }];
  await tick();
  assert.match(content.querySelector('[data-node-image-jobs]').innerHTML, /aria-valuenow="100"/);
  assert.match(content.querySelector('[data-node-image-list]').innerHTML, /rescue[.]iso/);
  assert.equal(content.querySelector('[data-node-image-count]').textContent, '节点镜像（1）');
  assert.equal(rendered, count);
  assert.equal(content.querySelector('[name="node-image-url"]'), document.activeElement);
  assert.equal(field.value, 'https://example.org/next.iso');
});

function assertLocked(ui) {
  assert.equal(ui.location.pathname, '/change-password');
  assert.match(ui.html, /<h1>修改初始密码<\/h1>/);
  assert.match(ui.html, /data-toggle-password/);
  assert.match(ui.html, /data-logout/);
  assert.doesNotMatch(ui.html, /id="sidebar"|class="user-menu"|data-notifications|href="\/admin"/);
}

test('login accepts the initial password and blocks direct navigation until it is changed', async () => {
  const ui = await boot('/login');
  assert.match(ui.html, /name="account" type="text"/);
  assert.doesNotMatch(ui.html, /name="password"[^>]*minlength/);
  assert.match(ui.html, /type="submit">登录<\/button>\s*<p class="form-error auth-form-error" role="alert"><\/p>/);
  await ui.submit({ account: 'admin', password: 'incorrect-password' });
  assert.equal(ui.error, '密码错误');
  await ui.submit({ account: 'admin', password: 'admin' });
  assert.equal(ui.error, '');
  assertLocked(ui);
  await ui.visit('/admin/products');
  assertLocked(ui);
  await ui.visit('/products');
  assertLocked(ui);
  assert.deepEqual(ui.requests, ['/api/v1/session', '/api/v1/login', '/api/v1/login']);
  await ui.submit({ currentPassword: 'admin', password: 'updated-password', confirm: 'wrong-confirmation' });
  assert.match(ui.error, /输入的新密码不一致/);
  assert.equal(ui.requests.length, 3);
  await ui.submit({ currentPassword: 'admin', password: 'updated-password', confirm: 'updated-password' });
  assert.equal(ui.location.pathname, '/admin');
  assert.match(ui.html, /<h1>平台管理<\/h1>/);
  assert.ok(ui.requests.includes('/api/v1/admin/products'));
});

test('reloading with a restricted session keeps the user locked and allows logout', async () => {
  const ui = await boot('/admin', restricted);
  assertLocked(ui);
  assert.deepEqual(ui.requests, ['/api/v1/session']);
  await ui.logout();
  assert.equal(ui.location.pathname, '/login');
  assert.match(ui.html, /<h1>欢迎回来<\/h1>/);
});

test('login email prompts for a code, recovers from errors, and resumes the original destination', async () => {
  const ui = await boot('/admin', guest, { emailVerification: true });
  const signIn = () => ui.submit({ account: 'admin', password: 'admin' });
  await signIn();
  assert.equal(ui.location.pathname, '/login');
  assert.match(ui.html, /<h1>验证登录<\/h1>/);
  assert.match(ui.html, /a\*\*\*@example\.test/);
  assert.match(ui.html, /inputmode="numeric".*autocomplete="one-time-code"/);
  assert.doesNotMatch(ui.html, /name="password"/);
  await ui.back.click();
  assert.match(ui.html, /name="account"[^>]+value="admin"/);
  await signIn();
  await ui.submit({ code: '999999' });
  assert.match(ui.error, /验证码错误/);
  await ui.submit({ code: '000000' });
  assert.match(ui.html, /验证码已失效/);
  assert.match(ui.html, /name="password"/);
  await signIn();
  await ui.submit({ code: '123456' });
  assert.equal(ui.location.pathname, '/admin');
  assert.match(ui.html, /<h1>平台管理<\/h1>/);
});

test('login continues from email verification to the opted-in authenticator prompt', async () => {
  const ui = await boot('/admin', guest, { emailVerification: true, fixtures: {
    '/api/v1/login/verification/confirm': { requiresTotp: true, challengeId: 'totp-challenge', expiresIn: 300 },
    '/api/v1/login/totp/confirm': options => JSON.parse(options.body).code === '654321'
      ? { ok: true, json: async () => ({ data: admin }) }
      : { ok: false, status: 400, json: async () => ({ error: { code: 'TOTP_INVALID', message: 'TOTP 验证码错误' } }) },
  } });
  await ui.submit({ account: 'admin', password: 'admin' });
  await ui.submit({ code: '123456' });
  assert.equal(ui.location.pathname, '/login');
  assert.match(ui.html, /<h1>两步验证<\/h1>/);
  assert.doesNotMatch(ui.html, /a\*\*\*@example\.test/);
  await ui.submit({ code: '000000' });
  assert.match(ui.html, /<h1>两步验证<\/h1>/);
  assert.equal(ui.error, 'TOTP 验证码错误');
  await ui.submit({ code: '654321' });
  assert.ok(ui.requests.includes('/api/v1/login/totp/confirm'));
  assert.equal(ui.location.pathname, '/admin');
});

test('the old VM claim page redirects to the inventory and the claim filter separates bindings', async () => {
  const vmRow = { nodeId: 'pve-main', nodeName: '测试节点', status: 'stopped', cpus: 1, maxmem: 2 ** 30, maxdisk: 20 * 2 ** 30 };
  const ui = await boot('/admin/pve-direct', admin, { fixtures: {
    '/api/v1/admin/pve/inventory': {
      nodes: [{ nodeName: '测试节点', ok: true }, { nodeName: '离线节点', ok: false, error: '连接超时' }],
      vms: [
        { ...vmRow, vmid: 100, name: '客户主机', instanceId: 1, userId: 7, canEditClaim: true, status: 'running',
          canReassignUser: true, canRevokeOwnership: true, resourceLimitsAvailable: true, canSetDeletionLock: true },
        { ...vmRow, vmid: 101, name: '网关主机', infraId: 2, infraRole: 'gateway', infraProtected: true, canSetDeletionLock: true, deletionLockTargetId: 2, deletionLocked: true },
        { ...vmRow, vmid: 102, name: '待认领主机' },
        { ...vmRow, vmid: 103, name: '模板主机', template: true },
      ],
    },
  } });
  assert.equal(ui.location.pathname, '/admin/vms');
  assert.doesNotMatch(ui.html, /全平台虚拟机总览|运行中 \/ 已停止|模板镜像 \(Template\)/);
  assert.match(ui.html, /部分节点扫描失败：离线节点: 连接超时/);
  assert.doesNotMatch(ui.html, /href="\/admin\/pve-direct"/);
  assert.doesNotMatch(ui.html, /模板主机/);
  assert.match(ui.tableMarkup, /name="claimStatus"[\s\S]*>全部认领状态<.*>已认领<.*>未认领</);
  assert.match(ui.tableRows, /客户主机.*网关主机.*待认领主机/);
  assert.match(ui.tableRows, /网关主机[\s\S]*已开启销毁保护/);
  assert.doesNotMatch(ui.tableRows, /模板主机/);
  assert.equal((ui.tableRows.match(/data-instance-manage/g) || []).length, 3);
  assert.equal((ui.tableRows.match(/class="z-more-dropdown instance-manage-dropdown" popover="auto"/g) || []).length, 3);
  for (const row of ui.tableRows.match(/<tr>[\s\S]*?<\/tr>/g) || []) {
    const menu = row.match(/<button[^>]*data-instance-manage[\s\S]*?<\/div>/)?.[0];
    assert.ok(menu, 'each VM should expose a single 管理 menu');
    assert.match(menu, /data-vm-detail=/);
    assert.doesNotMatch(menu, /data-user-vm-transfer|转移虚拟机/);
    if (row.includes('客户主机')) {
      assert.match(menu, /data-vm-detail=.*data-register-ip="1".*data-vm-power="pve-main:100:stop".*data-vm-power="pve-main:100:reboot".*data-resource-limits=.*data-vm-deletion-lock="1".*data-user-vm-unclaim="\/admin\/users\/7\/instances\/1".*data-vm-delete="pve-main:100"/s);
    }
    assert.doesNotMatch(row.replace(menu, ''), /data-vm-detail|data-vm-power|data-claim-node|data-vm-delete/);
  }
  assert.match(ui.tableRows, /popover="auto">[\s\S]*data-register-ip="1"[\s\S]*data-vm-power="pve-main:100:stop"[\s\S]*data-unclaim-infra="2"/);
  assert.match(ui.tableRows, /popover="auto">[\s\S]*data-claim-node="pve-main" data-claim-vmid="102"[\s\S]*data-vm-delete="pve-main:102"/);
  assert.match(ui.tableRows, /popover="auto">[\s\S]*data-vm-deletion-lock="2" data-locked="true"/);
  ui.filterTable({ claimStatus: 'claimed' });
  assert.match(ui.tableRows, /客户主机.*网关主机/);
  assert.doesNotMatch(ui.tableRows, /待认领主机|data-claim-node/);
  ui.filterTable({ claimStatus: 'unclaimed' });
  assert.match(ui.tableRows, /data-claim-node="pve-main" data-claim-vmid="102"/);
  assert.doesNotMatch(ui.tableRows, /客户主机|网关主机|模板主机/);
});

test('the per-user VM list also puts row actions inside 管理', async () => {
  const ui = await boot('/admin/users/7/instances', admin, { fixtures: {
    '/api/v1/admin/users/7/instances': {
      owner: { id: 7, name: '测试用户' },
      instances: [{ id: 31, kind: 'cloud', name: '用户主机', nodeName: 'PVE', vmid: 1031, cpu: 2, memory: 4, disk: 40,
        ip: '192.0.2.31', status: 'active', expiresAt: '2099-01-01T00:00:00.000Z', canEditClaim: true,
        resourceLimitsTarget: 'pve-main', canRevokeOwnership: true }],
    },
  } });
  assert.match(ui.html, /虚拟机 · 测试用户 \(#7\)/);
  assert.equal((ui.tableRows.match(/data-instance-manage/g) || []).length, 1);
  const menu = ui.tableRows.match(/<button[^>]*data-instance-manage[\s\S]*?<\/div>/)?.[0];
  assert.ok(menu);
  assert.match(menu, /href="\/cloud-servers\/server\?/);
  assert.match(menu, /data-user-vm-edit="\/admin\/users\/7\/instances\/31"/);
  assert.match(menu, /data-resource-limits="pve-main:1031"/);
  assert.doesNotMatch(menu, /data-user-vm-transfer|转移虚拟机/);
  assert.match(menu, /data-user-vm-unclaim=/);
});

test('administrator uses the same detail tabs and controls for unclaimed and infrastructure VMs', async () => {
  const path = '/cloud-servers/server?nodeId=pve-main&vmid=100&from=vms';
  const detail = {
    nodeName: '测试节点', summary: { name: '待认领主机' }, status: { status: 'running', cpu: 0.12 },
    config: { net0: 'virtio,bridge=vmbr0', scsi0: 'local:vm-100,size=10G', scsi1: 'local:vm-100-data,size=32G', nameserver: '1.1.1.1 8.8.8.8' },
    networkInterfaces: [{ slot: 'net0', bridge: 'vmbr0', purpose: 'public', ip: '38.147.105.194', prefix: 29, gateway: '38.147.105.193', ipv6: '2602:294::100', ipv6Prefix: 64, ipv6Gateway: '2602:294::1' }],
    disks: [{ slot: 'scsi0', system: true, sizeGB: 10 }, { slot: 'scsi1', system: false, sizeGB: 32 }],
    resourceLimitsAvailable: true,
    capabilities: { serial: true },
  };
  const detailPath = '/api/v1/admin/pve/vms/pve-main/100';
  const ui = await boot(path, admin, { fixtures: {
    [detailPath]: detail,
    [detailPath + '?timeframe=hour']: detail,
    [detailPath + '?timeframe=day']: { ...detail, metrics: [
      { time: 1700000000000, cpu: 10, memUsedGB: 0.7 },
      { time: 1700000060000, cpu: 29, memUsedGB: 1.4 },
    ] },
  } });
  assert.match(ui.html, /<h1[^>]*>待认领主机<\/h1>/);
  assert.match(ui.html, /返回虚拟机列表/);
  assert.match(ui.html, /data-claim-node="pve-main" data-claim-vmid="100"/);
  assert.doesNotMatch(ui.html, /data-unclaim-infra|加载失败/);
  assert.match(ui.html, /scsi0[\s\S]*10 GB[\s\S]*scsi1[\s\S]*32 GB/);
  assert.doesNotMatch(ui.html, /z-spark-svg/);
  await ui.visit(path + '&tab=monitor');
  assert.match(ui.html, /暂无采样数据/);
  assert.doesNotMatch(ui.html, /z-chart-svg/);
  await ui.visit(path + '&tab=monitor&tf=day');
  assert.ok(ui.requests.includes(detailPath + '?timeframe=day'));
  assert.match(ui.html, /24小时<\/a>/);
  assert.equal((ui.html.match(/z-chart-svg/g) || []).length, 4);
  assert.match(ui.html, /29\.00%/);
  const infra = {
    id: 20, role: 'ikuai', name: '主路由爱快', boundNodeId: 'pve-main', managementIp: '192.0.2.10 2001:db8::10',
    managementUrl: 'https://[2001:db8::10]:8443/admin', notes: '<ops>',
  };
  for (const claim of [null, infra]) {
    detail.infra = claim;
    await ui.visit(path);
    assert.match(ui.html, /data-vm-op-power="stop"/);
    const adminMenu = ui.html.match(/<details class="z-more-menu" data-admin-options>([\s\S]*?)<\/details>/)?.[1];
    assert.ok(adminMenu);
    assert.match(adminMenu, /管理员选项[\s\S]*data-resource-limits="pve-main:100"/);
    assert.match(adminMenu, claim ? /data-edit-infra="20"[\s\S]*data-unclaim-infra="20"/ : /data-claim-node="pve-main"/);
    const moreMenu = ui.html.match(/<details class="z-more-menu">\s*<summary[^>]*>[\s\S]*?<span>更多<\/span><\/summary>([\s\S]*?)<\/details>/)?.[1];
    assert.ok(moreMenu);
    assert.doesNotMatch(moreMenu, /data-resource-limits|data-edit-infra|data-unclaim-infra|data-claim-node/);
    assert.equal((ui.html.match(/<span>远程控制<\/span>/g) || []).length, 1);
    if (claim) {
      assert.match(ui.html, /<h1[^>]*>主路由爱快<\/h1>/);
      assert.match(ui.html, /已开启销毁保护/);
      assert.match(ui.html, /data-unclaim-infra="20" data-infra-name="主路由爱快"/);
      assert.doesNotMatch(ui.html, /data-claim-node|>未认领</);
    }
    await ui.visit(path + '&tab=access');
    assert.match(ui.html, /访问信息/);
    assert.match(ui.html, /进入救援模式/);
    const menus = Array.from(ui.html.matchAll(/<details class="z-more-menu">(?:(?!<\/details>)[\s\S])*?<span>远程控制<\/span>([\s\S]*?)<\/details>/g));
    assert.equal(menus.length, 2);
    for (const [, menu] of menus) assert.match(menu, /data-vm-op-vnc[\s\S]*data-vm-op-serial/);
    if (claim) {
      assert.match(ui.html, /基础设施管理[\s\S]*爱快软路由/);
      assert.match(ui.html, /<code>192\.0\.2\.10<\/code><code>2001:db8::10<\/code>/);
      assert.match(ui.html, /href="https:\/\/\[2001:db8::10\]:8443\/admin" target="_blank" rel="noopener noreferrer">打开爱快管理界面/);
      assert.match(ui.html, /&lt;ops&gt;/);
    } else assert.doesNotMatch(ui.html, /基础设施管理/);
    await ui.visit(path + '&tab=disks');
    assert.match(ui.html, /data-vm-op-resize/);
    assert.match(ui.html, /scsi0<\/strong><\/td><td>系统盘<\/td><td>10 GB/);
    assert.match(ui.html, /scsi1<\/strong><\/td><td>数据盘<\/td><td>32 GB/);
    assert.match(ui.html, /<details class="z-vm-config"><summary>查看 PVE 磁盘配置[\s\S]*local:vm-100,size=10G/);
    await ui.visit(path + '&tab=network');
    assert.match(ui.html, /公网[\s\S]*38\.147\.105\.194\/29[\s\S]*2602:294::100\/64[\s\S]*38\.147\.105\.193[\s\S]*2602:294::1/);
    assert.match(ui.html, /1\.1\.1\.1<\/span>.*8\.8\.8\.8<\/span>/);
    assert.match(ui.html, /<details class="z-vm-config"><summary>查看 Cloud-Init 与 PVE 原始配置[\s\S]*virtio,bridge=vmbr0/);
    await ui.visit(path + '&tab=backups');
    assert.match(ui.html, /id="vm-snapshot-list"/);
  }
  infra.protected = false;
  for (const url of ['javascript:alert(1)', 'https://user:password@router.test', '', 'router.test']) {
    infra.managementUrl = url;
    await ui.visit(path + '&tab=access');
    assert.match(ui.html, /销毁保护[\s\S]*>未启用</);
    assert.doesNotMatch(ui.html, /已开启销毁保护|管理入口|打开爱快管理界面|加载失败/);
  }
  detail.infra = null;
  detail.capabilities.serial = false;
  await ui.visit(path + '&tab=access');
  assert.match(ui.html, /data-claim-node="pve-main" data-claim-vmid="100"/);
  assert.match(ui.html, /data-vm-op-vnc/);
  assert.doesNotMatch(ui.html, /data-unclaim-infra|基础设施管理|data-vm-op-serial/);
});

test('claimed VM shows the rescue banner only in rescue mode', async () => {
  const instance = {
    id: 1002, name: '已认领主机', kind: 'cloud', status: 'active', expiresAt: '2099-01-01T00:00:00.000Z',
    product: { name: '测试规格', cpu: 2, memory: 4, disk: 40, bandwidth: 100 },
  };
  const path = '/cloud-servers/server?id=1002&from=vms';
  const ui = await boot(path, admin, { fixtures: {
    '/api/v1/admin/pve/vms/pve-main/100': { instance: { id: instance.id } },
    '/api/v1/instances/1002': instance,
    '/api/v1/instances/1002/metrics?timeframe=hour': { source: 'none', points: [] },
    '/api/v1/security/groups': [],
  } });
  assert.match(ui.html, /<h1>已认领主机<\/h1>/);
  assert.doesNotMatch(ui.html, /z-rescue-banner|加载失败/);
  Object.assign(instance, { rescueMode: true, rescueOs: 'windows' });
  await ui.visit(path + '&tab=access');
  assert.match(ui.html, /class="z-rescue-banner" role="status"/);
  assert.match(ui.html, /当前处于救援模式中（Windows PE）/);
  assert.match(ui.html, /data-rescue/);
  assert.match(ui.html, /退出救援模式/);
  await ui.visit('/cloud-servers/server?nodeId=pve-main&vmid=100&from=vms&tab=access');
  assert.match(ui.html, /<h1>已认领主机<\/h1>/);
  assert.doesNotMatch(ui.html, /data-claim-node|基础设施管理|加载失败/);
});

test('an administrator sees the customer bandwidth controls from every own VM detail entry', async () => {
  const instance = {
    id: 1002, userId: admin.id, name: '自有虚拟机', kind: 'cloud', status: 'active', networkMode: 'nat',
    product: { cpu: 2, memory: 4, disk: 40, bandwidth: 100 },
    capabilities: { nodeControls: true, nicBandwidth: true, config: true },
  };
  const path = '/cloud-servers/server?tab=network';
  const ui = await boot(path + '&id=1002', admin, { fixtures: {
    '/api/v1/admin/pve/vms/pve-main/100': { instance: { id: instance.id } },
    ['/api/v1/admin/users/' + admin.id + '/instances/1002']: instance,
    '/api/v1/instances/1002': instance,
    '/api/v1/instances/1002/metrics?timeframe=hour': { source: 'none', points: [] },
    '/api/v1/instances/1002/security-groups': [],
    '/api/v1/instances/1002/nat-rules': { maxRules: 1, rules: [] },
  } });
  for (const entry of ['&id=1002', '&id=1002&from=vms', '&nodeId=pve-main&vmid=100&from=vms', '&id=1002&owner=' + admin.id]) {
    await ui.visit(path + entry);
    assert.match(ui.html, /data-nic-bandwidth/);
    assert.doesNotMatch(ui.html, /data-admin-options|data-resource-limits=|加载失败/);
  }
});

test('an owned NAT VM can manage port mappings without general configuration access', async () => {
  const customer = { user: { id: 7, name: '客户', role: 'customer' }, csrf: 'customer' };
  const instance = {
    id: 1002, userId: customer.user.id, name: '已认领 NAT 主机', kind: 'cloud', status: 'active', networkMode: 'nat', productless: true,
    product: { cpu: 2, memory: 4, disk: 40, bandwidth: 100 },
    capabilities: { nodeControls: true, config: false, natRules: true },
  };
  const path = '/cloud-servers/server?id=1002&tab=network';
  const natBody = {};
  const natPager = {};
  const natTable = { focus() { this.focused = true; } };
  const natRoot = {
    isConnected: true,
    querySelector: selector => ({ tbody: natBody, '.pager': natPager, '.table-wrap': natTable })[selector] ?? null,
    addEventListener() {},
  };
  const natStatus = { addEventListener(_type, handler) { this.click = handler; } };
  const addButton = { addEventListener() {} };
  const nat = { maxRules: 20, rules: [
    { id: 'ssh-rule', publicIp: '203.0.113.1', publicPort: 20000, privateIp: '192.168.9.200', privatePort: 22, protocol: 'tcp+udp', status: 'active' },
  ] };
  let natReadFailed = true;
  const ui = await boot(path, customer, { elements: { '#instance-nat': natRoot, '#nat-load-status': natStatus, '[data-nat-add]': addButton }, fixtures: {
    '/api/v1/instances/1002': instance,
    '/api/v1/instances/1002/metrics?timeframe=hour': { source: 'none', points: [] },
    '/api/v1/instances/1002/nat-rules': () => natReadFailed
      ? { ok: false, status: 503, json: async () => ({ error: { message: '暂时无法读取端口映射' } }) }
      : { ok: true, json: async () => ({ data: nat }) },
  } });
  assert.match(ui.html, /data-nat-add/);
  assert.match(ui.html, /新增端口映射/);
  assert.equal(addButton.disabled, true);
  assert.equal(natRoot.hidden, true);
  assert.match(natStatus.innerHTML, /端口映射加载失败.*data-nat-retry/);
  assert.doesNotMatch(ui.html, /<h1>加载失败<\/h1>/);
  natReadFailed = false;
  await natStatus.click({ target: { closest: () => ({ disabled: false }) } });
  assert.equal(natStatus.hidden, true);
  assert.equal(natTable.focused, true);
  assert.equal(natRoot.hidden, false);
  assert.equal(addButton.disabled, false);
  assert.match(natRoot.innerHTML, /<th scope="col">操作<\/th>/);
  assert.match(natBody.innerHTML, /data-nat-delete="ssh-rule"/);
  assert.doesNotMatch(ui.html, /data-instance-edit|data-add-ipv4|data-add-ipv6|加载失败/);

  nat.maxRules = 1;
  await ui.visit(path);
  assert.equal(addButton.disabled, true);
  assert.match(addButton.innerHTML, /已达上限/);
});

test('a claimed VM exposes security group choices and recovers from list errors', async () => {
  const customer = { user: { id: 7, name: '客户', role: 'customer' }, csrf: 'customer' };
  const instance = {
    id: 1002, userId: customer.user.id, name: '已认领主机', kind: 'cloud', status: 'active', productless: true,
    product: { cpu: 2, memory: 4, disk: 40, bandwidth: 100 },
    capabilities: { nodeControls: true, config: false, securityGroup: true },
  };
  const path = '/cloud-servers/server?id=1002&tab=network';
  const groupPath = '/api/v1/instances/1002/security-groups';
  const refresh = { disabled: false, dataset: {}, addEventListener(_type, handler) { this.click = handler; } };
  let groups = [];
  let readFailed = false;
  const ui = await boot(path, customer, { elements: { '[data-sg-refresh]': refresh }, fixtures: {
    '/api/v1/instances/1002': instance,
    '/api/v1/instances/1002/metrics?timeframe=hour': { source: 'none', points: [] },
    [groupPath]: () => readFailed
      ? { ok: false, status: 503, json: async () => ({ error: { message: '暂时无法读取安全组' } }) }
      : { ok: true, json: async () => ({ data: groups }) },
  } });
  assert.match(ui.html, /<select name="sgSelectId" aria-label="选择安全组"><\/select>/);
  assert.match(ui.html, /data-sg-refresh/);
  assert.match(ui.html, /data-sg-join disabled/);
  assert.doesNotMatch(ui.html, /暂无可用安全组|去创建安全组/);

  readFailed = true;
  await ui.visit(path);
  assert.match(ui.html, /暂时无法读取安全组[\s\S]*data-sg-refresh[^>]*>[\s\S]*重试/);
  assert.doesNotMatch(ui.html, /name="sgSelectId"/);

  readFailed = false;
  groups = [{ id: 12, name: '默认安全组' }, { id: 13, name: '另一安全组' }];
  await refresh.click({ currentTarget: refresh });
  assert.match(ui.html, /name="sgSelectId"[\s\S]*默认安全组[\s\S]*另一安全组/);
  assert.match(ui.html, /data-sg-join/);
  assert.doesNotMatch(ui.html, /data-sg-join disabled/);
  assert.doesNotMatch(ui.html, /暂时无法读取安全组/);

  const refreshIcon = ui.html.match(/<button[^>]*data-sg-refresh[^>]*>(<svg[^]*?<\/svg>)<\/button>/)?.[1];
  assert.ok(refreshIcon);
  Object.assign(refresh, { innerHTML: refreshIcon, textContent: '' });
  const pendingRefresh = refresh.click({ currentTarget: refresh });
  assert.equal(refresh.disabled, true);
  assert.equal(refresh.innerHTML, '<span class="btn-spinner" aria-hidden="true"></span>');
  await pendingRefresh;
  assert.equal(refresh.disabled, false);
  assert.equal(refresh.innerHTML, refreshIcon);

  Object.assign(instance, { securityGroupId: 12, firewallSyncStatus: 'synced' });
  await ui.visit(path);
  assert.match(ui.html, /<option value="12" selected>默认安全组<\/option>/);
  assert.match(ui.html, /data-firewall-sync[\s\S]*data-sg-unbind/);

  instance.capabilities.securityGroup = false;
  await ui.visit(path);
  assert.match(ui.html, /默认安全组[\s\S]*当前实例不支持安全组同步/);
  assert.doesNotMatch(ui.html, /data-sg-join|data-sg-unbind|data-firewall-sync/);

  delete instance.securityGroupId;
  const listRequests = ui.requests.filter(url => url === groupPath).length;
  await ui.visit(path);
  assert.equal(ui.requests.filter(url => url === groupPath).length, listRequests);
  assert.doesNotMatch(ui.html, /<h2>安全组<\/h2>/);
});

test('VM details separate administrator actions from the customer menu', async () => {
  const instance = {
    id: 1002, userId: 7, name: '客户主机', kind: 'cloud', status: 'active',
    product: { cpu: 2, memory: 4, disk: 40, bandwidth: 100 },
    capabilities: { nodeControls: true, config: true, password: true, console: true, resize: true, upgrade: true, rescue: true, terminate: true },
    hasInitialPassword: true,
    canEditClaim: true, resourceLimitsTarget: 'pve-main', resourceLimitsVmid: 100, diskIoAvailable: true,
  };
  const fixtures = {
    '/api/v1/instances/1002': instance,
    '/api/v1/admin/users/7/instances/1002': instance,
    '/api/v1/instances/1002/metrics?timeframe=hour': { source: 'none', points: [] },
    '/api/v1/instances/1002/security-groups': [],
  };
  const path = '/cloud-servers/server?id=1002&tab=network';
  const ui = await boot(path, admin, { fixtures });
  for (const entry of ['', '&from=vms', '&owner=7']) {
    await ui.visit(path + entry);
    assert.doesNotMatch(ui.html, /加载失败/);
    const adminMenu = ui.html.match(/<details class="z-more-menu" data-admin-options>([\s\S]*?)<\/details>/)?.[1];
    assert.match(adminMenu, /管理员选项[\s\S]*data-user-vm-edit="\/admin\/users\/7\/instances\/1002"[\s\S]*data-resource-limits="pve-main:100"/);
    assert.match(adminMenu, /data-resource-limits-instance="1002"/);
    assert.equal((ui.html.match(/data-resource-limits=/g) || []).length, 1);
    const moreMenu = ui.html.match(/<span>更多<\/span><\/summary>([\s\S]*?)<\/details>/)?.[1];
    assert.match(moreMenu, /data-resize[\s\S]*disabled[\s\S]*重装系统/);
    assert.doesNotMatch(moreMenu, /data-user-vm-edit|data-resource-limits/);
    assert.match(ui.html, /<\/details><details class="z-more-menu" data-admin-options>/);
  }
  instance.canEditClaim = false;
  delete instance.resourceLimitsTarget;
  await ui.visit(path);
  assert.doesNotMatch(ui.html, /data-admin-options|加载失败/);
  instance.canEditClaim = true;
  instance.capabilities.reinstall = true;
  const customer = await boot(path, { user: { id: 7, name: '客户', role: 'user' }, csrf: 'customer' }, { fixtures });
  assert.match(customer.html, /重装系统/);
  assert.doesNotMatch(customer.html, /data-password/);
  const moreMenuWithReinstall = customer.html.match(/<span>更多<\/span><\/summary>([\s\S]*?)<\/details>/)?.[1];
  assert.match(moreMenuWithReinstall, /data-reinstall/);
  assert.match(moreMenuWithReinstall, /btn text-btn danger/);
  assert.ok(moreMenuWithReinstall.indexOf('data-show-credentials') < moreMenuWithReinstall.indexOf('data-upgrade-open'));
  assert.ok(moreMenuWithReinstall.indexOf('data-upgrade-open') < moreMenuWithReinstall.indexOf('data-resize'));
  assert.ok(moreMenuWithReinstall.indexOf('data-resize') < moreMenuWithReinstall.indexOf('data-rescue'));
  assert.ok(moreMenuWithReinstall.indexOf('data-rescue') < moreMenuWithReinstall.indexOf('data-reinstall'));
  assert.ok(moreMenuWithReinstall.indexOf('data-reinstall') < moreMenuWithReinstall.indexOf('data-terminate-instance'));
  assert.doesNotMatch(customer.html.match(/<div class="z-hero-actions">([\s\S]*?)<\/div>/)?.[1] || '', /data-reinstall/);
  instance.capabilities = { config: false, reinstall: true };
  await customer.visit(path);
  assert.match(customer.html, /<span>更多<\/span>[\s\S]*data-reinstall/);
  assert.match(customer.html, /btn text-btn danger[\s\S]*data-reinstall/);
  instance.capabilities.reinstall = false;
  await customer.visit(path);
  assert.doesNotMatch(customer.html, /data-reinstall/);
  assert.doesNotMatch(customer.html, /data-admin-options|data-user-vm-edit|data-resource-limits|加载失败/);
});

test('template inventory stays separate from the VM list', async () => {
  const namedTemplate = { nodeName: '测试节点', nodeId: 'test', template: true, cpus: 2, maxmem: 1024 ** 3, maxdisk: 1024 ** 3 };
  const templates = [
    { ...namedTemplate, vmid: '200', name: 'template-200', templateAliases: ['w2k22'] },
    { ...namedTemplate, vmid: '201', name: 'mirror_AlmaLinux9' },
    { ...namedTemplate, vmid: '202', name: 'Rocky-Linux-9' },
    { ...namedTemplate, vmid: '203', name: 'private-appliance' },
  ];
  const ui = await boot('/admin/vms', admin, { fixtures: {
    '/api/v1/admin/pve/inventory': { nodes: [], vms: templates },
  } });
  assert.doesNotMatch(ui.html, /template-200|mirror_AlmaLinux9|Rocky-Linux-9|private-appliance/);
  assert.match(ui.html, /<h1>虚拟机列表<\/h1>/);
  assert.doesNotMatch(ui.html, /加载失败/);
});

test('IPv4 and IPv6 pools count addresses per node and restore or clear the node filter', async () => {
  const location = new URL('/admin/ip-addresses?node=sg-1', 'http://localhost');
  const nodes = [{ id: 'hk-1', name: '香港' }, { id: 'sg-1', name: '新加坡' }, { id: 'empty-1', name: '空池' }];
  const addresses = [
    { id: 'a', nodeId: 'hk-1', poolType: 'nat', ip: '192.0.2.10', status: 'available' },
    { id: 'b', nodeId: 'sg-1', poolType: 'public', ip: '203.0.113.10', status: 'available' },
    { id: 'c', nodeId: 'sg-1', poolType: 'ipv6', ip: '2001:db8::10', status: 'available' },
  ];
  const nodeSelect = Object.assign(new EventTarget(), { value: '', form: new EventTarget(), options: ['', ...nodes.map(node => node.id)].map(value => ({ value })) });
  let filterApplied = false;
  nodeSelect.addEventListener('input', () => { filterApplied = true; });
  const section = source.slice(source.indexOf('const ipPoolStatuses ='), source.indexOf('const userVmsPath ='));
  const requests = [];
  let confirmDelete;
  const backgroundTask = source.slice(source.indexOf('function submitBackgroundTask('), source.indexOf('function fallbackExecCopy('));
  const getPool = vm.runInNewContext(backgroundTask + section + '\nadminIpPoolPage', {
    Event, URL, URLSearchParams, location,
    history: { replaceState(_state, _title, url) { location.href = new URL(url, location).href; } },
    document: { querySelector: () => nodeSelect },
    api: (path, method, body) => {
      requests.push(path);
      if (path === '/admin/ip-addresses/batch-delete') {
        assert.equal(method, 'POST');
        assert.deepEqual(Array.from(body.ids), ['a', 'b']);
        return { deleted: 1, deletedIds: ['a'], skipped: 1 };
      }
      return { addresses, nodes };
    },
    adminTab: (_section, spec) => spec,
    modal: (_title, _content, _label, submit) => { confirmDelete = submit; },
    dialog: { close() {} }, flash() {},
    filters: (name, label, options) => ({ name, label, options }),
    record: (row, cells) => ({ ...row, cells }),
    btn: String, e: String, empty: String, statusBadge: String, alertBox: String,
  });
  const ipv4 = await getPool('ipam');
  const ipv6 = await getPool('ipv6-pool');
  assert.deepEqual(requests, ['/admin/ip-addresses', '/admin/ip-addresses?pool=ipv6']);
  assert.deepEqual(Array.from(ipv4.rows, row => row.id), ['a', 'b']);
  assert.deepEqual(Array.from(ipv6.rows, row => row.id), ['c']);
  assert.equal(ipv4.filters[0].label, '全部节点（2）');
  assert.deepEqual(Array.from(ipv4.filters[0].options, ([, label]) => label), ['香港 · hk-1（1）', '新加坡 · sg-1（1）', '空池 · empty-1（0）']);
  assert.deepEqual(Array.from(ipv6.filters[0].options, ([, label]) => label), ['香港 · hk-1（0）', '新加坡 · sg-1（1）', '空池 · empty-1（0）']);
  const root = Object.assign(new EventTarget(), {
    isConnected: true,
    querySelector: selector => selector === '.filters select[name="nodeId"]' ? nodeSelect : null,
  });
  let refreshedRows;
  ipv4.afterMount(root, rows => { refreshedRows = rows; });
  assert.equal(nodeSelect.value, 'sg-1');
  assert.equal(filterApplied, true);
  nodeSelect.value = 'empty-1';
  nodeSelect.dispatchEvent(new Event('change'));
  assert.equal(location.search, '?node=empty-1');
  nodeSelect.form.dispatchEvent(new Event('reset'));
  assert.equal(location.search, '');
  await ipv4.onBulk('delete', ipv4.rows);
  confirmDelete();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(Array.from(refreshedRows, row => row.id), ['b'], 'the list keeps the address that became unavailable before deletion');
});

test('node discovery sends the draft SSH route without posting saved credential masks', async () => {
  const start = source.indexOf("form.querySelector('[data-node-autofill]')?.addEventListener");
  const end = source.indexOf("}, '探测中...'));", start) + "}, '探测中...'));".length;
  const helperStart = source.indexOf('function readNodeSsh(');
  const helperEnd = source.indexOf('function nodeModal(', helperStart);
  const existing = { id: 'node-1', driverType: 'pve', pve: { endpoint: 'https://pve.example.test:8006' } };
  const mask = '••••••••••••••••';
  const values = new Map(Object.entries({
    pveEndpoint: existing.pve.endpoint, pvePassword: mask, pveAuthMethod: 'password', pveAccessMethod: 'ssh', pveTlsVerify: 'on',
    sshEnabled: 'on', sshHost: 'pve-ssh.example.test', sshPort: '2222', sshUsername: 'root', sshAuthType: 'password',
    sshHostKeyFingerprint: 'SHA256:test', sshPassword: mask,
  }));
  const calls = [];
  let discover;
  vm.runInNewContext(source.slice(helperStart, helperEnd) + source.slice(start, end), {
    existing, SAVED_SECRET_MASK: mask,
    FormData: class { [Symbol.iterator]() { return values.entries(); } },
    form: { elements: {}, querySelector: () => ({ addEventListener(_event, action) { discover = action; } }) },
    api(path, method, body) { calls.push({ path, method, body }); return {}; },
    runAction(_el, action) { return action(); }, persistDraft() {}, flash() {},
  });
  await discover({});
  assert.equal(calls[0].path, '/admin/compute-nodes/discover');
  assert.equal(calls[0].body.nodeId, existing.id);
  assert.equal(calls[0].body.pve.proxyViaSsh, true);
  assert.equal(calls[0].body.pve.tlsVerify, true);
  assert.equal(calls[0].body.ssh.host, 'pve-ssh.example.test');
  assert.equal(calls[0].body.ssh.port, 2222);
  assert.equal(calls[0].body.sshPassword, undefined);
  values.set('pveEndpoint', 'https://another-pve.example.test:8006');
  await discover({});
  assert.equal(calls[1].path, '/admin/compute-nodes/discover');
  assert.equal(calls[1].body.pve.endpoint, values.get('pveEndpoint'));
  assert.equal(calls[1].body.pvePassword, undefined);
  values.set('pveEndpoint', existing.pve.endpoint);
  values.delete('pvePassword');
  values.set('pveToken', 'root@pam!idc=test-secret');
  values.set('pveAuthMethod', 'token');
  values.set('pveAccessMethod', 'direct');
  await discover({});
  assert.equal(calls[2].path, '/admin/compute-nodes/discover');
  assert.equal(calls[2].body.pveToken, 'root@pam!idc=test-secret');
  assert.equal(calls[2].body.pve.proxyViaSsh, false);
  assert.equal(calls[2].body.ssh, undefined);
});
