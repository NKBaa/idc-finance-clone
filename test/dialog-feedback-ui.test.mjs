import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { appSource } from './app-source.mjs';

function section(start, end) {
  const from = appSource.indexOf(start);
  const to = appSource.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return appSource.slice(from, to);
}

const feedback = section('function localErrorForm(', 'function fallbackExecCopy(');
const formErrors = section('const configErrorOptions =', 'function initialTheme(');
const action = section('async function runAction(', "if (typeof window !== 'undefined'");
const deletion = '';
const modal = section('function modal(', 'async function notifications(');

function mount(extra = {}) {
  const status = { textContent: '', className: '' };
  let form, content, box, feedbackBox;
  let nextTimer = 0;
  const timers = new Map();
  const dialog = {
    open: true,
    isConnected: true,
    classList: { remove() {}, contains() { return false; } },
    setAttribute() {},
    matches: selector => selector === 'dialog',
    closest: () => null,
    close() { this.open = false; },
    showModal() { this.open = true; },
    querySelector(selector) {
      return ({ form, '.modal-content': content, '.form-error': box, '.dialog-feedback': feedbackBox })[selector] || null;
    },
  };
  const env = {
    dialog, status, statusTimer: null, document: { activeElement: null },
    t: String, clearTimeout(id) { timers.delete(id); }, rerender() { assert.fail('unexpected page refresh'); },
    setTimeout(callback, delay) {
      if (delay === 2000) { callback(); return 0; }
      timers.set(++nextTimer, callback);
      return nextTimer;
    },
    e: String, btn: () => '', modalHasFormFields: () => false,
    activeModalDraftKey: '', session: { user: { id: 1 } },
    setBtnLoading(button, loading) { button.disabled = loading; },
    ...extra,
  };
  const runtime = vm.createContext(env);
  vm.runInContext([feedback, formErrors, action].join('\n'), runtime);
  vm.runInContext(modal, runtime);
  const redraw = () => {
    if (form) form.isConnected = content.isConnected = false;
    box = { textContent: '' };
    feedbackBox = {
      textContent: '', className: 'dialog-feedback',
      setAttribute(name, value) { this[name] = value; },
      replaceWith(previous) { feedbackBox = previous; },
    };
    const currentForm = {
      isConnected: true, elements: [],
      addEventListener() {},
      matches: selector => selector === 'form',
      closest: selector => selector === 'dialog' ? dialog : null,
      querySelector: selector => ({ '.form-error': box, '.dialog-feedback': feedbackBox })[selector] || null,
    };
    form = currentForm;
    content = { isConnected: true, closest: selector => ({ form: currentForm, dialog })[selector] || null };
    env.componentContent = content;
    return {
      disabled: false, isConnected: true,
      closest: selector => selector === 'form' ? currentForm : null,
    };
  };
  Object.defineProperty(dialog, 'innerHTML', { set: redraw });
  const button = redraw();
  env.componentFeedbackContext = () => env.dialog.open ? env.componentContent : null;
  return { env, runtime, button, redraw, dialog, status, timers, get box() { return box; },
    get feedbackBox() { return feedbackBox; },
    flash: env.flash, runAction: env.runAction };
}

test('an open dialog receives unscoped errors even after focus is lost', () => {
  const ui = mount();
  ui.flash('下载失败', true);
  assert.equal(ui.box.textContent, '下载失败');
  assert.equal(ui.status.textContent, '');
  ui.dialog.close();
  ui.flash('页面操作失败', true);
  assert.equal(ui.status.textContent, '页面操作失败');
  assert.equal(ui.status.className, 'toast error');
});

test('a disabled dialog action displays its failure inside the dialog', async () => {
  const ui = mount();
  await ui.runAction(ui.button, async () => {
    assert.equal(ui.button.disabled, true);
    throw new Error('部署失败');
  });
  assert.equal(ui.box.textContent, '部署失败');
  assert.equal(ui.button.disabled, false);
  assert.equal(ui.status.textContent, '');
});

test('dialog feedback remains available after retiring the legacy hosting workflow', () => {
  const ui = mount();
  ui.flash('正在提交服务组件删除任务');
  assert.equal(ui.feedbackBox.textContent, '正在提交服务组件删除任务');
  assert.equal(ui.feedbackBox.role, 'status');
});

test('a dialog without a form receives local feedback of both severities', () => {
  const ui = mount();
  const content = { isConnected: true, closest: selector => selector === 'dialog' ? ui.dialog : null };
  const originalQuery = ui.dialog.querySelector;
  ui.dialog.querySelector = selector => selector === 'form' ? null : selector === '.modal-content' ? content : originalQuery(selector);
  ui.flash('已确认收到');
  assert.equal(ui.feedbackBox.textContent, '已确认收到');
  ui.flash('确认失败', true);
  assert.equal(ui.feedbackBox.textContent, '确认失败');
  assert.equal(ui.feedbackBox.className, 'dialog-feedback error');
  assert.equal(ui.feedbackBox.role, 'alert');
  assert.equal(ui.status.textContent, '');
});

test('unscoped feedback belongs to the topmost confirmation dialog', () => {
  const ui = mount();
  const child = mount();
  ui.env.document.querySelectorAll = () => [ui.dialog, child.dialog];
  ui.flash('请检查确认内容', true);
  assert.equal(child.box.textContent, '请检查确认内容');
  assert.equal(ui.box.textContent, '');
  assert.equal(ui.status.textContent, '');
});

test('a late action failure does not enter a replacement modal', async () => {
  const ui = mount();
  const gate = Promise.withResolvers();
  const action = ui.runAction(ui.button, () => gate.promise);
  ui.env.modal('新窗口', '', '保存', () => {}, { draft: false });
  gate.reject(new Error('旧操作失败'));
  await action;
  assert.equal(ui.box.textContent, '');
  assert.equal(ui.feedbackBox.textContent, '');
  assert.equal(ui.status.textContent, '旧操作失败');
});

test('background success displays after the originating dialog refresh finishes', async () => {
  const ui = mount();
  const task = Promise.withResolvers();
  ui.env.submitBackgroundTask(() => task.promise, {
    closeDialog: false, context: ui.env.componentFeedbackContext,
    refresh: async () => { ui.redraw(); }, success: '网关已删除',
  });
  assert.equal(ui.feedbackBox.textContent, '任务已提交，正在后台执行');
  assert.equal(ui.status.textContent, '');
  task.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.feedbackBox.textContent, '网关已删除');
  assert.equal(ui.status.textContent, '');
});

test('a component action retains its feedback context across polling redraws', async () => {
  const ui = mount();
  const gate = Promise.withResolvers();
  const pending = ui.runAction(ui.button, () => gate.promise, '', ui.env.componentFeedbackContext);
  ui.env.modal('节点组件', '', '刷新', () => {}, { draft: false, preserveFeedback: true });
  gate.reject(new Error('镜像下载失败'));
  await pending;
  assert.equal(ui.box.textContent, '镜像下载失败');
  assert.equal(ui.status.textContent, '');
});

for (const closeDialog of [false, true]) {
  for (const failure of [false, true]) {
    test('background ' + (failure ? 'failure' : 'success') + ' respects its original scope with closeDialog=' + closeDialog, async () => {
      const ui = mount();
      const task = Promise.withResolvers();
      ui.env.submitBackgroundTask(() => task.promise, { closeDialog, refresh: null });
      ui.dialog.close();
      ui.env.modal('新窗口', '', '保存', () => {}, { draft: false });
      if (failure) task.reject(new Error('原任务失败'));
      else task.resolve();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(ui.box.textContent, '');
      assert.equal(ui.feedbackBox.textContent, '');
      assert.equal(ui.status.textContent, failure ? '原任务失败' : '任务已完成');
    });
  }
}

test('retired gateway deletion controls are absent from the admin node dialog', () => {
  assert.equal(deletion, '');
  assert.doesNotMatch(appSource, /const removeGateway = async/);
});

test('background error context falls back to the page after the originating dialog closes', async () => {
  const ui = mount();
  const task = Promise.withResolvers();
  ui.env.submitBackgroundTask(() => task.promise, {
    closeDialog: false, context: () => ui.dialog.open ? ui.env.componentContent : null,
  });
  ui.dialog.close();
  task.reject(new Error('后台删除失败'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.box.textContent, '');
  assert.equal(ui.status.textContent, '后台删除失败');
});

test('background child task keeps its dialog open and shows failure there', async () => {
  const ui = mount();
  const task = Promise.withResolvers();
  ui.env.submitBackgroundTask(() => task.promise, {
    closeDialog: false, context: () => ui.dialog.open ? ui.env.componentContent : null,
  });
  assert.equal(ui.dialog.open, true);
  task.reject(new Error('后台执行失败'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.dialog.open, true);
  assert.equal(ui.box.textContent, '后台执行失败');
  assert.equal(ui.status.textContent, '');
});
