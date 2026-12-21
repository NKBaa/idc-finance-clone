import assert from 'node:assert/strict';
import test from 'node:test';
import { appSource } from './app-source.mjs';

const section = (start, end) => {
  const from = appSource.indexOf(start);
  const to = appSource.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return appSource.slice(from, to);
};
const bind = new Function('env', `with (env) {
  ${section('function finishInstanceIpChange(', 'function vmDeletionModal(')}
  ${section('    const openAddIpModal = ', "    document.querySelector('[data-terminate-instance]')")}
  return finishInstanceIpChange;
}`);

function mount({ powerStatus = 'running', restartRequired = false, ownerId, power = true, failedMethod, refundCents = 320, alreadyRemoved } = {}) {
  const requests = [];
  const refreshes = [];
  const flashes = [];
  const triggers = {};
  let confirm;
  let onClose;
  const later = { focus() { this.focused = true; } };
  const dialog = {
    classList: { add() {} },
    close() {
      const listener = onClose;
      onClose = null;
      listener?.();
    },
    addEventListener(type, cb, options) {
      assert.equal(type, 'close');
      assert.equal(options.once, true);
      onClose = cb;
    },
    querySelector(selector) { return selector === '.modal-footer [data-close-dialog]' ? later : null; },
  };
  const finish = bind({
    id: 42, item: { ipv6: '2001:db8::10', ipv6Addresses: ['2001:db8::10', '2001:db8::11'] }, liveStatus: 'running', ownerId, cap: { power }, dialog, routeVersion: { value: 0 },
    document: { querySelector: selector => ({ addEventListener: (_type, handler) => { triggers[selector] = handler; } }) },
    runAction: (_trigger, action) => action(),
    zNoticeCard: () => '',
    formatMoney: amount => `¥${(amount / 100).toFixed(2)}`,
    field: (_label, markup) => markup,
    select: (name, choices, selected) => `<select name="${name}">${choices.map(([value]) => `<option value="${value}"${value === selected ? ' selected' : ''}></option>`).join('')}</select>`,
    e: String,
    t: (message, params = {}) => message.replace(/\{(\w+)\}/g, (_, key) => params[key]),
    modal(title, markup, button, submit) { confirm = { title, markup, button, submit }; },
    flash: message => flashes.push(message),
    rerender: options => refreshes.push(options),
    async api(path, method, body) {
      requests.push([path, method, body]);
      if (method === failedMethod || (failedMethod === 'power' && path.endsWith('/power'))) throw new Error('PVE failed');
      return { added: [path.endsWith('/ipv4') ? '192.0.2.10' : '2001:db8::10'], removed: ['2001:db8::10'], refundCents, powerStatus, restartRequired, alreadyRemoved };
    },
  });
  const change = async selector => {
    await triggers[selector]({ currentTarget: {} });
    await confirm.submit({ address: '2001:db8::10' });
  };
  return { requests, refreshes, flashes, dialog, later, change, finish, get confirm() { return confirm; } };
}

for (const kind of ['ipv4', 'ipv6']) {
  test(`adding ${kind} waits for confirmation before restarting the VM`, async () => {
    const ui = mount();
    await ui.change(`[data-add-${kind}]`);
    assert.equal(ui.confirm.button, '立即重启');
    assert.equal(ui.later.textContent, '稍后');
    assert.equal(ui.later.focused, true);
    assert.match(ui.confirm.markup, kind === 'ipv4' ? /192\.0\.2\.10/ : /2001:db8::10/);
    assert.deepEqual(ui.requests, [[`/instances/42/${kind}`, 'POST', { count: 1 }]]);
    await ui.confirm.submit();
    assert.deepEqual(ui.requests[1], ['/instances/42/power', 'POST', { action: 'reboot' }]);
    assert.deepEqual(ui.refreshes, [{ preserveScroll: true }]);
  });
}

test('deferring a power action still refreshes the IP list', async () => {
  const ui = mount({ powerStatus: 'stopped' });
  await ui.change('[data-add-ipv6]');
  assert.equal(ui.confirm.button, '立即开机');
  ui.dialog.close();
  assert.equal(ui.requests.length, 1);
  assert.deepEqual(ui.refreshes, [{ preserveScroll: true }]);
});

test('an unverified power state still reports a successful IP assignment without offering a power action', async () => {
  const ui = mount({ powerStatus: null });
  await ui.change('[data-add-ipv6]');
  assert.equal(ui.confirm.button, '确认');
  assert.deepEqual(ui.flashes, ['已自动分配 IPv6：2001:db8::10']);
  assert.deepEqual(ui.refreshes, [{ preserveScroll: true }]);
  assert.equal(ui.requests.length, 1);
});

for (const ownerId of [undefined, 7]) {
  test(`IPv6 removal (${ownerId ? 'admin' : 'owner'}) refreshes after automatic restart without another power request`, async () => {
    const ui = mount({ ownerId });
    await ui.change('[data-remove-ipv6]');
    assert.match(ui.confirm.markup, /2001:db8::10/);
    assert.match(ui.confirm.markup, /2001:db8::11/);
    assert.deepEqual(ui.flashes, ['IPv6 已移除，已退回 ¥3.20']);
    assert.deepEqual(ui.refreshes, [{ preserveScroll: true }]);
    assert.deepEqual(ui.requests, [[`${ownerId ? '/admin' : ''}/instances/42/ipv6?address=2001%3Adb8%3A%3A10`, 'DELETE', undefined]]);
  });
}

test('failed IP changes do not prompt for power and power failures do not retry the IP change', async () => {
  const failedChange = mount({ failedMethod: 'DELETE' });
  await assert.rejects(failedChange.change('[data-remove-ipv6]'), /PVE failed/);
  assert.equal(failedChange.confirm.button, '删除所选地址');

  const failedPower = mount({ failedMethod: 'power', powerStatus: 'stopped', restartRequired: true });
  await failedPower.change('[data-remove-ipv6]');
  await assert.rejects(failedPower.confirm.submit(), /PVE failed/);
  assert.deepEqual(failedPower.refreshes, []);
  assert.equal(failedPower.confirm.button, '立即开机');
  assert.match(failedPower.confirm.markup, /自动开机未能确认/);
  await assert.rejects(failedPower.confirm.submit(), /PVE failed/);
  assert.deepEqual(failedPower.requests.map(([path]) => path), [
    '/instances/42/ipv6?address=2001%3Adb8%3A%3A10', '/instances/42/power', '/instances/42/power',
  ]);
});

test('when power management is unavailable the IP change still completes and refreshes', async () => {
  const ui = mount({ power: false });
  await ui.change('[data-remove-ipv6]');
  assert.equal(ui.confirm.button, '删除所选地址');
  assert.deepEqual(ui.flashes, ['IPv6 已移除，已退回 ¥3.20']);
  assert.deepEqual(ui.refreshes, [{ preserveScroll: true }]);
  assert.equal(ui.requests.length, 1);
});

test('a repeated IPv6 removal refreshes without claiming another refund or prompting for power', async () => {
  const ui = mount({ alreadyRemoved: true, refundCents: 0, powerStatus: null });
  await ui.change('[data-remove-ipv6]');
  assert.deepEqual(ui.flashes, ['IPv6 已移除']);
  assert.deepEqual(ui.refreshes, [{ preserveScroll: true }]);
  assert.deepEqual(ui.requests, [['/instances/42/ipv6?address=2001%3Adb8%3A%3A10', 'DELETE', undefined]]);
});

for (const alreadyRemoved of [false, true]) {
  test(`the admin instance ledger refreshes after ${alreadyRemoved ? 'a repeated removal' : 'automatic restart'}`, async () => {
    const source = section('        const removeIpv6 = event.target.closest', '        const button = event.target.closest(\'[data-remove-instance-record]\')');
    let submit;
    const calls = [];
    const click = new Function('env', `with (env) { return event => { ${source} }; }`)({
      rows: [{ id: 42, name: 'my-vm', ipv6: '2001:db8::10' }],
      modal(_title, _markup, _label, callback) { submit = callback; },
      field: (_label, markup) => markup,
      select: (name, choices, selected) => `<select name="${name}">${choices.map(([value]) => `<option value="${value}"></option>`).join('')}</select>`,
      api: async (path, method, body) => {
        assert.deepEqual([path, method, body], ['/admin/instances/42/ipv6?address=2001%3Adb8%3A%3A10', 'DELETE', undefined]);
        return { instance: { status: 'running' }, refundCents: alreadyRemoved ? 0 : 320, powerStatus: alreadyRemoved ? null : 'running', restartRequired: false, alreadyRemoved };
      },
      dialog: { querySelector: () => null },
      zNoticeCard: () => '',
      e: String,
      t: String,
      formatMoney: String,
      finishInstanceIpChange: (...args) => calls.push(args),
    });
    click({ target: { closest: () => ({ dataset: { adminRemoveIpv6: '42' } }) } });
    await submit({ address: '2001:db8::10' });
    assert.deepEqual(calls, [[42, alreadyRemoved ? 'IPv6 已移除' : 'IPv6 已移除，已退回 {amount}', null]]);
  });
}

test('removing IPv6 preserves a stopped VM and reports an unconfirmed restart without repeating removal', async () => {
  for (const powerStatus of ['stopped', null]) {
    const ui = mount({ powerStatus, restartRequired: powerStatus === null });
    await ui.change('[data-remove-ipv6]');
    assert.equal(ui.requests.length, 1);
    assert.equal(ui.refreshes.length, 1);
    assert.equal(ui.flashes[0].includes('自动开机未能确认'), powerStatus === null);
  }
});
