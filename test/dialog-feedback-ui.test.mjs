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
const deletion = section('    const removeGateway = async', "    content.querySelector('[data-delete-gateway-template]')");

function mount(extra = {}) {
  const status = { textContent: '', className: '' };
  let form, content, box;
  const dialog = {
    open: true,
    close() { this.open = false; },
    querySelector(selector) {
      return ({ form, '.modal-content': content, '.form-error': box })[selector] || null;
    },
  };
  const env = {
    dialog, status, statusTimer: null, document: { activeElement: null },
    t: String, clearTimeout() {}, rerender() { assert.fail('unexpected page refresh'); },
    setTimeout(callback, delay) { if (delay === 2000) callback(); return 1; },
    setBtnLoading(button, loading) { button.disabled = loading; },
    ...extra,
  };
  const runtime = vm.createContext(env);
  vm.runInContext([feedback, formErrors, action].join('\n'), runtime);
  const redraw = () => {
    if (form) form.isConnected = content.isConnected = false;
    box = { textContent: '' };
    const currentForm = {
      isConnected: true, elements: [],
      matches: selector => selector === 'form',
      closest: selector => selector === 'dialog' ? dialog : null,
      querySelector: selector => selector === '.form-error' ? box : null,
    };
    form = currentForm;
    content = { isConnected: true, closest: selector => selector === 'form' ? currentForm : null };
    env.componentContent = content;
    return {
      disabled: false, isConnected: true,
      closest: selector => selector === 'form' ? currentForm : null,
    };
  };
  const button = redraw();
  env.componentFeedbackContext = () => env.dialog.open ? env.componentContent : null;
  return { env, runtime, button, redraw, dialog, status, get box() { return box; },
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

for (const target of ['template', 'gateway', 'force']) {
  for (const outcome of ['rejected', 'failed', 'completed']) {
    test(target + ' deletion preserves its parent and handles ' + outcome + ' after redraw', async () => {
      const request = Promise.withResolvers();
      const ui = mount();
      const initialContent = ui.env.componentContent;
      let renders = 0, polls = 0;
      const requests = [];
      Object.assign(ui.env, {
        nodeId: 'edge', gateway: { id: 'gateway', downloadId: 'image' },
        confirmingTemplateDeletion: false, gatewayRemovalPending: false, removingGateway: false,
        isCurrent: () => ui.dialog.open,
        confirmAction: async () => true,
        async renderModal() { renders++; ui.redraw(); },
        async api(path, method) {
          assert.equal(ui.dialog.open, true);
          requests.push([path, method]);
          if (method === 'DELETE') {
            await request.promise;
            if (outcome === 'rejected') throw new Error('删除请求失败');
            return { job: { id: 77 } };
          }
          polls++;
          return { jobs: [{ id: 77, status: outcome, error: '节点删除失败' }] };
        },
      });
      vm.runInContext(deletion + '\nthis.removeGateway = removeGateway;', ui.runtime);
      const gateway = target === 'template' ? undefined : { id: 9, vmid: 301, name: 'edge' };
      await ui.env.removeGateway(ui.button, gateway, target === 'force');
      assert.equal(ui.dialog.open, true);
      assert.equal(ui.button.disabled, true);
      // Repeated clicks while the backend request is pending must submit only once.
      await ui.env.removeGateway(ui.button, gateway, target === 'force');
      assert.equal(requests.length, 1);
      const suffix = target === 'template' ? 'image' : 'gateway?gatewayId=9' + (target === 'force' ? '&force=1' : '');
      assert.equal(requests[0][0], '/admin/compute-nodes/edge/components/' + suffix);
      // Polling can replace the original form before an error response arrives.
      ui.redraw();
      assert.equal(initialContent.isConnected, false);
      request.resolve();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(ui.dialog.open, true);
      assert.equal(ui.env.gatewayRemovalPending, false);
      assert.equal(polls, outcome === 'rejected' ? 0 : 1);
      assert.equal(renders, outcome === 'completed' || outcome === 'failed' ? 2 : 1);
      assert.equal(ui.box.textContent, outcome === 'rejected' ? '删除请求失败' : outcome === 'failed' ? '节点删除失败' : '');
      assert.notEqual(ui.status.className, 'toast error');
    });
  }
}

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
