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
  const tasks = [];
  const triggers = {};
  let confirm;
  let onClose;
  let closed = false;
  const later = { focus() { this.focused = true; } };
  const dialog = {
    classList: { add() {} },
    close() {
      closed = true;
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
    submitBackgroundTask(task, options) {
      dialog.close();
      flashes.push(options.pending);
      const pending = Promise.resolve().then(task).then(async result => {
        flashes.push(typeof options.success === 'function' ? options.success(result) : options.success);
        await options.refresh?.(result);
      }, error => flashes.push(error?.message || options.failure));
      tasks.push(pending);
    },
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
  const waitForTasks = () => Promise.all(tasks);
  return { requests, refreshes, flashes, dialog, later, change, finish, waitForTasks, isClosed: () => closed, get confirm() { return confirm; } };
}

for (const kind of ['ipv4', 'ipv6']) {
  test(`adding ${kind} closes immediately and reports background completion`, async () => {
    const ui = mount();
    await ui.change(`[data-add-${kind}]`);
    assert.equal(ui.isClosed(), true);
    assert.deepEqual(ui.flashes, ['IP 添加任务已提交，正在后台执行']);
    await ui.waitForTasks();
    assert.deepEqual(ui.flashes, [
      'IP 添加任务已提交，正在后台执行',
      `${kind === 'ipv4' ? '已自动分配 IPv4：192.0.2.10' : '已自动分配 IPv6：2001:db8::10'} 请重启服务器以应用新的网络配置。`,
    ]);
    assert.deepEqual(ui.requests, [[`/instances/42/${kind}`, 'POST', { count: 1 }]]);
    assert.deepEqual(ui.refreshes, [{ preserveScroll: true }]);
  });
}

test('adding an IP to a stopped server reports that it must be started', async () => {
  const ui = mount({ powerStatus: 'stopped' });
  await ui.change('[data-add-ipv6]');
  await ui.waitForTasks();
  assert.equal(ui.isClosed(), true);
  assert.match(ui.flashes[1], /请开机以应用新的网络配置/);
  assert.equal(ui.requests.length, 1);
  assert.deepEqual(ui.refreshes, [{ preserveScroll: true }]);
});

test('an unverified power state still reports a successful IP assignment without offering a power action', async () => {
  const ui = mount({ powerStatus: null });
  await ui.change('[data-add-ipv6]');
  await ui.waitForTasks();
  assert.deepEqual(ui.flashes, ['IP 添加任务已提交，正在后台执行', '已自动分配 IPv6：2001:db8::10']);
  assert.deepEqual(ui.refreshes, [{ preserveScroll: true }]);
  assert.equal(ui.requests.length, 1);
});

test('failed IP addition closes immediately and reports the failure', async () => {
  const ui = mount({ failedMethod: 'POST' });
  await ui.change('[data-add-ipv4]');
  assert.equal(ui.isClosed(), true);
  await ui.waitForTasks();
  assert.deepEqual(ui.flashes, ['IP 添加任务已提交，正在后台执行', 'PVE failed']);
  assert.deepEqual(ui.refreshes, []);
});

for (const ownerId of [undefined, 7]) {
  test(`IPv6 removal (${ownerId ? 'admin' : 'owner'}) closes immediately and reports background completion`, async () => {
    const ui = mount({ ownerId });
    await ui.change('[data-remove-ipv6]');
    assert.equal(ui.isClosed(), true);
    assert.deepEqual(ui.flashes, ['IPv6 删除任务已提交，正在后台执行']);
    await ui.waitForTasks();
    assert.match(ui.confirm.markup, /2001:db8::10/);
    assert.match(ui.confirm.markup, /2001:db8::11/);
    assert.deepEqual(ui.flashes, ['IPv6 删除任务已提交，正在后台执行', 'IPv6 已移除，已退回 ¥3.20']);
    assert.deepEqual(ui.refreshes, [{ preserveScroll: true }]);
    assert.deepEqual(ui.requests, [[`${ownerId ? '/admin' : ''}/instances/42/ipv6?address=2001%3Adb8%3A%3A10`, 'DELETE', undefined]]);
  });
}

test('failed IPv6 removal closes immediately and reports the failure without opening another prompt', async () => {
  const failedChange = mount({ failedMethod: 'DELETE' });
  await failedChange.change('[data-remove-ipv6]');
  assert.equal(failedChange.isClosed(), true);
  await failedChange.waitForTasks();
  assert.deepEqual(failedChange.flashes, ['IPv6 删除任务已提交，正在后台执行', 'PVE failed']);
  assert.equal(failedChange.confirm.button, '删除所选地址');
});

test('a completed IPv6 removal refreshes the address list', async () => {
  const ui = mount({ power: false });
  await ui.change('[data-remove-ipv6]');
  await ui.waitForTasks();
  assert.equal(ui.confirm.button, '删除所选地址');
  assert.deepEqual(ui.flashes, ['IPv6 删除任务已提交，正在后台执行', 'IPv6 已移除，已退回 ¥3.20']);
  assert.deepEqual(ui.refreshes, [{ preserveScroll: true }]);
  assert.equal(ui.requests.length, 1);
});

test('a repeated IPv6 removal refreshes without claiming another refund or prompting for power', async () => {
  const ui = mount({ alreadyRemoved: true, refundCents: 0, powerStatus: null });
  await ui.change('[data-remove-ipv6]');
  await ui.waitForTasks();
  assert.deepEqual(ui.flashes, ['IPv6 删除任务已提交，正在后台执行', 'IPv6 已移除']);
  assert.deepEqual(ui.refreshes, [{ preserveScroll: true }]);
  assert.deepEqual(ui.requests, [['/instances/42/ipv6?address=2001%3Adb8%3A%3A10', 'DELETE', undefined]]);
});

for (const alreadyRemoved of [false, true]) {
  test(`the admin instance ledger closes and reports ${alreadyRemoved ? 'a repeated removal' : 'automatic restart'}`, async () => {
    const source = section('        const removeIpv6 = event.target.closest', '        const button = event.target.closest(\'[data-remove-instance-record]\')');
    let submit;
    const tasks = [];
    const flashes = [];
    let closed = false;
    const click = new Function('env', `with (env) { return event => { ${source} }; }`)({
      rows: [{ id: 42, name: 'my-vm', ipv6: '2001:db8::10' }],
      modal(_title, _markup, _label, callback) { submit = callback; },
      field: (_label, markup) => markup,
      select: (name, choices, selected) => `<select name="${name}">${choices.map(([value]) => `<option value="${value}"></option>`).join('')}</select>`,
      api: async (path, method, body) => {
        assert.deepEqual([path, method, body], ['/admin/instances/42/ipv6?address=2001%3Adb8%3A%3A10', 'DELETE', undefined]);
        return { instance: { status: 'running' }, refundCents: alreadyRemoved ? 0 : 320, powerStatus: alreadyRemoved ? null : 'running', restartRequired: false, alreadyRemoved };
      },
      dialog: { close() { closed = true; }, querySelector: () => null },
      zNoticeCard: () => '',
      e: String,
      t: (message, params = {}) => message.replace(/\{(\w+)\}/g, (_, key) => params[key]),
      formatMoney: () => '¥3.20',
      submitBackgroundTask(task, options) {
        closed = true;
        flashes.push(options.pending);
        tasks.push(Promise.resolve().then(task).then(result => {
          flashes.push(options.success(result));
          options.refresh?.(result);
        }));
      },
      rerender: () => flashes.push('refresh'),
    });
    click({ target: { closest: () => ({ dataset: { adminRemoveIpv6: '42' } }) } });
    await submit({ address: '2001:db8::10' });
    assert.equal(closed, true);
    assert.deepEqual(flashes, ['IPv6 删除任务已提交，正在后台执行']);
    await Promise.all(tasks);
    assert.deepEqual(flashes, [
      'IPv6 删除任务已提交，正在后台执行',
      alreadyRemoved ? 'IPv6 已移除' : 'IPv6 已移除，已退回 ¥3.20',
      'refresh',
    ]);
  });
}

test('removing IPv6 preserves a stopped VM and reports an unconfirmed restart without repeating removal', async () => {
  for (const powerStatus of ['stopped', null]) {
    const ui = mount({ powerStatus, restartRequired: powerStatus === null });
    await ui.change('[data-remove-ipv6]');
    await ui.waitForTasks();
    assert.equal(ui.requests.length, 1);
    assert.equal(ui.refreshes.length, 1);
    assert.equal(ui.flashes[1].includes('自动开机未能确认'), powerStatus === null);
  }
});
