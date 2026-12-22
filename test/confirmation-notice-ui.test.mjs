import assert from 'node:assert/strict';
import test from 'node:test';
import { appSource } from './app-source.mjs';

const start = appSource.indexOf('function confirmAction(');
const end = appSource.indexOf('function localAction(', start);
assert.ok(start >= 0 && end > start);

function createConfirmAction(editorOpen = false) {
  const listeners = new Map();
  let removed = false;
  const confirmation = {
    className: '', innerHTML: '', returnValue: '',
    setAttribute(name, value) { this[name] = value; },
    addEventListener(name, handler) { listeners.set(name, handler); },
    showModal() { this.open = true; },
    close() { this.open = false; this.returnValue = ''; listeners.get('close')(); },
    remove() { removed = true; },
  };
  const editor = {
    open: editorOpen,
    addEventListener(name, handler, options) {
      assert.equal(name, 'close');
      assert.ok(options.signal instanceof AbortSignal);
      listeners.set('editor-close', handler);
    },
  };
  const bind = new Function('env', `with (env) { ${appSource.slice(start, end)} return confirmAction; }`);
  const confirmAction = bind({
    AbortController, AbortSignal, dialog: editor,
    document: { body: { append() {} }, createElement: () => confirmation },
    e: String, icon: () => '<svg></svg>',
    zNoticeCard: (message, items, tone) => JSON.stringify({ message, items, tone }),
  });
  return {
    confirmation, editor, run: options => confirmAction('删除需要重启。', options),
    removed: () => removed, closeEditor: () => listeners.get('editor-close')(),
    choose: value => { confirmation.returnValue = value; confirmation.open = false; listeners.get('close')(); },
  };
}

test('confirmation dialogs use the shared warning card and action labels', async () => {
  const ui = createConfirmAction();
  const result = ui.run({ title: '删除 IP', confirmTitle: '删除', cancelTitle: '保留', tone: 'warning' });
  assert.match(ui.confirmation.innerHTML, /删除需要重启。/);
  assert.match(ui.confirmation.innerHTML, /"tone":"warning"/);
  assert.equal(ui.confirmation['aria-label'], '删除 IP');
  assert.match(ui.confirmation.innerHTML, /value="cancel" autofocus>保留/);
  assert.match(ui.confirmation.innerHTML, /value="confirm">删除/);
  ui.choose('confirm');
  assert.equal(await result, true);
  assert.equal(ui.removed(), true);
});

test('dangerous confirmations use the shared danger button style', async () => {
  const ui = createConfirmAction();
  const result = ui.run({ tone: 'danger', confirmTitle: '永久删除' });
  assert.match(ui.confirmation.innerHTML, /btn primary danger/);
  ui.choose('cancel');
  assert.equal(await result, false);
});

test('closing an editor also dismisses its open confirmation', async () => {
  const ui = createConfirmAction(true);
  const result = ui.run();
  ui.closeEditor();
  assert.equal(await result, false);
  assert.equal(ui.removed(), true);
});
