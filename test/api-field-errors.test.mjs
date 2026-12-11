import assert from 'node:assert/strict';
import vm from 'node:vm';
import test from 'node:test';
import { appSource } from './app-source.mjs';

const start = appSource.indexOf('const configErrorOptions =');
const end = appSource.indexOf('\nfunction initialTheme()', start);
const source = appSource.slice(start, end);

function formFixture() {
  const box = { textContent: '上次保存失败' };
  const form = new EventTarget();
  const control = new EventTarget();
  const details = { parentElement: form, tagName: 'DETAILS', open: false };
  const attributes = new Map([['aria-describedby', 'step-help']]);
  const message = { setAttribute() {}, remove() { wrapper.message = undefined; } };
  const wrapper = { append(error) { this.message = error; } };
  Object.assign(form, {
    elements: [control],
    querySelector: selector => selector === '.form-error' ? box : null,
    querySelectorAll: () => [control],
  });
  Object.assign(control, {
    name: 'traffic-step',
    parentElement: details,
    closest: selector => ({ form, '.field': wrapper })[selector] || null,
    matches: () => true,
    setAttribute: (name, value) => attributes.set(name, value),
    getAttribute: name => attributes.get(name) ?? null,
    removeAttribute: name => attributes.delete(name),
    focus() { assert.equal(details.open, true); this.focused = true; },
    scrollIntoView() { this.scrolled = true; },
  });
  const helpers = vm.runInNewContext(`${source}\n({ showFormError, bindConfigErrors })`, {
    t: value => value,
    document: { createElement: () => message },
    flash: () => assert.fail('expected a form or field error'),
  });
  return { ...helpers, form, control, wrapper, box, attributes };
}

test('API validation reveals, focuses and describes the field until it is edited', () => {
  const { showFormError, bindConfigErrors, form, control, wrapper, box, attributes } = formFixture();
  let revealed;
  bindConfigErrors(form, field => { revealed = field; });
  showFormError(form, { field: 'traffic.step', code: 'INVALID_INPUT', message: '最大值减去最小值必须能被步长整除' });
  assert.equal(revealed, control);
  assert.equal(control.focused, true);
  assert.equal(control.scrolled, true);
  assert.equal(wrapper.message.textContent, '最大值减去最小值必须能被步长整除');
  assert.equal(box.textContent, '');
  assert.equal(attributes.get('aria-invalid'), 'true');
  assert.equal(attributes.get('aria-describedby'), `step-help ${wrapper.message.id}`);
  control.dispatchEvent(new Event('input'));
  assert.equal(wrapper.message, undefined);
  assert.equal(attributes.has('aria-invalid'), false);
  assert.equal(attributes.get('aria-describedby'), 'step-help');
});

test('legacy API field errors and native validation use the same inline message', () => {
  const { showFormError, bindConfigErrors, form, control, wrapper, box } = formFixture();
  bindConfigErrors(form);
  showFormError(form, { code: 'INVALID_INPUT', message: '字段 resources.traffic.step 无效' });
  assert.equal(wrapper.message.textContent, '请检查此项的值');
  control.dispatchEvent(new Event('change'));
  showFormError(form, { code: 'CONFLICT', message: '请重新打开编辑表单' });
  assert.equal(box.textContent, '请重新打开编辑表单');

  control.validity = { valueMissing: true };
  const invalid = new Event('invalid', { cancelable: true });
  Object.defineProperty(invalid, 'target', { value: control });
  form.dispatchEvent(invalid);
  assert.equal(invalid.defaultPrevented, true);
  assert.equal(wrapper.message.textContent, '请填写此配置项');
  assert.equal(box.textContent, '');
});

test('a rejected product quota save opens Advanced and focuses the quota selector', () => {
  const start = appSource.indexOf('const productErrorField =');
  const end = appSource.indexOf('const { kind, billingMode: billing }', start);
  const { showFormError, bindConfigErrors, form, control, wrapper } = formFixture();
  control.name = 'maxBackupsMode';
  form.elements.maxBackupsMode = control;
  const resolveField = vm.runInNewContext(appSource.slice(start, end) + '\nproductErrorField', { form });
  bindConfigErrors(form, undefined, resolveField);
  const message = '商品上架前请在商品或计算节点中设置备份上限';
  showFormError(form, { field: 'maxBackups', code: 'PRODUCT_RESOURCE_LIMIT_REQUIRED', message });
  assert.equal(control.focused, true);
  assert.equal(control.scrolled, true);
  assert.equal(wrapper.message.textContent, message);
});
