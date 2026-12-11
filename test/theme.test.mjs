import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';

import { appSource, i18nStubs } from './app-source.mjs';
const source = appSource;

async function boot({ saved, prefersDark = false, blocked = false } = {}) {
  let renders = 0;
  let requests = 0;
  let formValue = '';
  const attributes = {};
  const handlers = new Map();
  const root = { dataset: {} };
  const app = { set innerHTML(html) { assert.match(html, /data-theme-toggle/); renders++; formValue = ''; } };
  const toggle = { setAttribute(name, value) { attributes[name] = value; } };
  const document = {
    documentElement: root,
    querySelector: selector => ({ '#app': app, '#dialog': { addEventListener() {} }, '#status': {}, 'button[data-theme-toggle]': toggle })[selector] ?? null,
    addEventListener: (event, fn) => handlers.set(event, fn),
  };
  const localStorage = {
    getItem() { if (blocked) throw new Error('Storage blocked'); return saved; },
    setItem(key, value) { assert.equal(key, 'idc-theme'); if (blocked) throw new Error('Storage blocked'); saved = value; },
  };
  await vm.runInNewContext(source, {
    ...i18nStubs, document, localStorage, window: { addEventListener() {} }, location: new URL('http://localhost/register'), URLSearchParams,
    matchMedia: () => ({ matches: prefersDark }), fetch: async () => { requests++; return { ok: true, json: async () => ({ data: { user: null, csrf: null } }) }; },
  });
  const click = isTheme => handlers.get('click')({ button: 0, target: { closest(selector) {
    // The ordinary click's ancestors include html[data-theme], not the theme button.
    if (selector === '[data-theme]') return root;
    if (isTheme && selector === 'button[data-theme-toggle]') return toggle;
    return null;
  } } });
  return { root, attributes, click, typing: text => { formValue = text; }, get formValue() { return formValue; }, get renders() { return renders; }, get requests() { return requests; }, get saved() { return saved; } };
}

test('ordinary clicks do not toggle theme; the dedicated control preserves the form', async () => {
  const ui = await boot({ saved: 'dark' });
  ui.typing('未提交的内容');
  await ui.click(false);
  assert.equal(ui.root.dataset.theme, 'dark');
  assert.equal(ui.formValue, '未提交的内容');
  await ui.click(true);
  assert.equal(ui.root.dataset.theme, 'light');
  assert.equal(ui.attributes['aria-pressed'], 'false');
  assert.equal(ui.saved, 'light');
  assert.equal(ui.formValue, '未提交的内容');
  assert.equal(ui.renders, 1);
  assert.equal(ui.requests, 1);
  await ui.click(true);
  assert.equal(ui.root.dataset.theme, 'dark');
  assert.equal(ui.attributes['aria-pressed'], 'true');
  assert.equal((await boot({ saved: ui.saved, prefersDark: false })).root.dataset.theme, 'dark');
});

test('invalid or blocked storage falls back safely to the browser preference', async () => {
  assert.equal((await boot({ saved: 'invalid', prefersDark: true })).root.dataset.theme, 'dark');
  const ui = await boot({ blocked: true });
  await ui.click(true);
  assert.equal(ui.root.dataset.theme, 'dark');
  await ui.click(false);
  assert.equal(ui.root.dataset.theme, 'dark');
  assert.equal(ui.renders, 1);
});

test('new UI controls keep data attributes closed', () => {
  for (const match of source.matchAll(/data-(?:view-operation|withdraw-operation)="\$\{[^}]+\}`/g)) {
    assert.match(match[0], /"`$/);
  }
  assert.match(source, /data-view-operation="\$\{row\.id\}"/);
  assert.match(source, /data-withdraw-operation="\$\{row\.id\}"/);
  for (const name of ['data-manage-email','data-unbind-email','data-deployment-failure','data-smtp-test','data-email-refresh']) assert.ok(source.includes(name), `missing email workflow control ${name}`);
  assert.match(source, /data-retry-email="\$\{row\.id\}" data-email-state="\$\{row\.status\}"/);
  assert.match(source, /backupStatus\(backup\), backupProgressHtml\(backup\)/);
  assert.match(source, /function progressBar\(/);
  assert.match(source, /function jobProgressHtml\(/);
  assert.match(source, /user\.features\?\.telegramLinking === true/);
  assert.match(source, /id="system-config-form"/);
  assert.match(source, /role="switch"/);
  assert.match(source, /pill-switch-track/);
  assert.match(source, /\/admin\/config-center\/env-export/);
});

test('nodeModal declares p, ssh, backup, cloud, k and cap before building form', () => {
  const start = source.indexOf('function nodeModal(');
  const end = source.indexOf('async function ipImportModalWithPool(');
  assert.ok(start >= 0 && end > start);
  const body = source.slice(start, end);
  assert.match(body, /data-wizard-step/);
  assert.match(body, /data-wizard-pane/);
  assert.match(source, /wizard-dialog/);
  assert.match(source, /idc-node-wizard-draft/);
  assert.match(source, /NODE_SECRET_KEYS/);
  assert.match(source, /guardAccidentalClose/);
  assert.match(source, /idc-modal-draft/);
  assert.match(source, /MODAL_SECRET_NAMES/);
  for (const name of ['const p =', 'const ssh =', 'const backup =', 'const cloud =', 'const k =', 'const cap =']) {
    assert.ok(body.includes(name), `missing ${name} in nodeModal`);
  }
  assert.ok(!body.includes('pveImageSources'), 'nodeModal should not render manual pveImageSources textarea');
  assert.ok(body.includes('data-node-autofill'), 'nodeModal should allow autofill for both new and existing nodes');
  assert.match(body, /class="ssh-host-key-row"/);
  assert.ok(body.includes('进入模板与组件'), 'new node creation should guide to nodeComponentsModal');
  assert.ok(source.includes('nc-summary-grid'), 'nodeComponentsModal should render read-only defaults summary');
  assert.ok(source.includes('node-tpl-summary'), 'compute-nodes table should render read-only template/rescue summary');
  assert.match(source, /tpl\.aliases\.length \? '重新绑定' : '一键绑定系统映射'/);
  assert.ok(source.includes("/admin/ip-changes/${ipChange}/addresses"), 'IP change registration should load node-scoped address options');
  assert.ok(source.includes("select('ipEntryId'"), 'IP change registration should render an address-pool selector');
});
