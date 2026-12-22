import assert from 'node:assert/strict';
import test from 'node:test';
import { appSource } from './app-source.mjs';

const source = appSource.replace(/\r\n/g, '\n');

function section(start, end, includeEnd = false) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to + (includeEnd ? end.length : 0));
}

const bind = new Function('env', 'with (env) {\n' +
  section('function submitBackgroundTask(', 'function fallbackExecCopy(') +
  section('async function ipImportModalWithPool(', 'function userAdminModal(') +
  'return {\n' +
  "importAddresses: () => ipImportModalWithPool('ipv6', onSaved, [{ id: 'node1', name: 'Node' }]),\n" +
  'adminNat: () => natRuleModal({ isConnected: true }, onSaved, refresh),\n' +
  'customerNat() {\n' + section("      natAddBtn?.addEventListener('click'", '      await renderNatTable();') + '},\n' +
  'bulkDelete() {\n' + section("      modal('批量删除 IP 地址'", '      }, { draft: false });', true) + '},\n' +
  'requestIpChange() {\n' + section("      modal('申请更换 IP'", '\n      });', true) + '},\n' +
  'bindNodeNetwork() {\n' + section("  modal('节点网卡绑定 · ' + nodeId, bodyHtml", "  dialog.classList.add('wizard-dialog');") + '}\n' +
  '};\n}');

function mount({ fails = false } = {}) {
  const gate = Promise.withResolvers();
  const requests = [];
  const flashes = [];
  const saved = [];
  const rowUpdates = [];
  let refreshes = 0;
  let submit;
  let natClick;
  const dialog = { open: false, close() { this.open = false; }, querySelector() { return null; } };
  const addresses = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const result = { id: 'nat1', deleted: 1, skipped: 1, deletedIds: ['a'] };
  const actions = bind({
    dialog, id: 42, addresses, removable: addresses.slice(0, 2), skippedNote: '',
    instances: [{ id: 42, name: 'VM' }], nodeId: 'node1', bodyHtml: '', requestId: () => 'local-test-request',
    mounted: { root: { isConnected: true }, replaceRows() {} },
    replaceAddressRows(_root, _replace, rows) { rowUpdates.push(rows); },
    natAddBtn: { addEventListener(_event, callback) { natClick = callback; } },
    selectedIpPoolNode: () => '',
    modal(_title, _html, _label, callback) { dialog.open = true; submit = callback; },
    field: () => '', select: () => '', input: () => '', area: () => '', alertBox: () => '',
    flash: (message, error = false) => flashes.push({ message, error }),
    onSaved: value => saved.push(value),
    refresh: async () => { refreshes++; },
    rerender: async () => { refreshes++; },
    renderNatTable: async () => { refreshes++; },
    async api(path, method, payload) {
      if (path === '/admin/compute-nodes') return { nodes: [{ id: 'node1', name: 'Node' }] };
      requests.push([path, method, payload]);
      await gate.promise;
      if (fails) throw Object.assign(new Error('Network failed'), { status: 500 });
      return path === '/admin/ip-addresses' ? [{ id: 'ip1' }] : result;
    },
  });
  return {
    requests, flashes, saved, rowUpdates, dialog, gate, result,
    async open(kind) { await actions[kind](); if (kind === 'customerNat') natClick(); },
    submit: values => submit(values),
    drain: () => new Promise(resolve => setImmediate(resolve)),
    get refreshes() { return refreshes; },
  };
}

const cases = [
  { kind: 'importAddresses', values: { prefix: '64', addresses: '2001:db8::1', poolType: 'ipv6' }, path: '/admin/ip-addresses', success: '已导入 1 个 IP 地址' },
  { kind: 'adminNat', values: { publicPort: '10022', privatePort: '22', protocol: 'tcp' }, path: '/admin/nat-rules', success: 'NAT 规则已创建' },
  { kind: 'customerNat', values: { publicPort: '', privatePort: '22', protocol: 'tcp' }, path: '/instances/42/nat-rules', success: '端口映射已创建' },
  { kind: 'bulkDelete', values: {}, path: '/admin/ip-addresses/batch-delete', success: '已删除 1 个 IP 地址，1 个因状态已变化未删除' },
  { kind: 'requestIpChange', values: { instanceId: '42', requestId: 'local-test-request' }, path: '/ip-changes', success: 'IP 更换申请已提交' },
  { kind: 'bindNodeNetwork', values: { dedicatedBridge: '__custom__', dedicatedBridge_custom: ' vmbr2 ', dedicatedVlanTag: '', natVlanTag: '8', ipv6VlanTag: '' }, path: '/admin/network-bindings', success: '节点网卡绑定已保存' },
];

for (const scenario of cases) {
  for (const fails of [false, true]) {
    test(scenario.kind + ' closes before completion and reports ' + (fails ? 'failure' : 'success'), async () => {
      const ui = mount({ fails });
      await ui.open(scenario.kind);
      assert.equal(ui.dialog.open, true);
      const submission = ui.submit(scenario.values);
      assert.equal(ui.dialog.open, false);
      await submission;
      await ui.drain();
      assert.equal(ui.requests.length, 1);
      assert.equal(ui.requests[0][0], scenario.path);
      assert.equal(ui.flashes.length, 1);
      assert.equal(ui.saved.length, 0);
      assert.equal(ui.rowUpdates.length, 0);
      assert.equal(ui.refreshes, 0);
      // A completed task must preserve any dialog the user opens in the meantime.
      ui.dialog.open = true;
      ui.gate.resolve();
      await ui.drain();
      assert.deepEqual(ui.flashes.at(-1), { message: fails ? 'Network failed' : scenario.success, error: fails });
      assert.equal(ui.dialog.open, true);
      if (fails) {
        assert.equal(ui.saved.length, 0);
        assert.equal(ui.rowUpdates.length, 0);
        assert.equal(ui.refreshes, scenario.kind === 'adminNat' ? 1 : 0);
      } else if (scenario.kind === 'bulkDelete') {
        assert.deepEqual(ui.rowUpdates, [[{ id: 'b' }, { id: 'c' }]]);
        assert.deepEqual(ui.requests[0][2], { ids: ['a', 'b'] });
      } else if (scenario.kind === 'customerNat') {
        assert.equal(ui.refreshes, 1);
        assert.deepEqual(ui.requests[0][2], { publicPort: null, privatePort: 22, protocol: 'tcp' });
      } else if (scenario.kind === 'adminNat') {
        assert.deepEqual(ui.saved, [ui.result]);
        assert.equal(ui.requests[0][2].publicPort, 10022);
        assert.equal(ui.requests[0][2].privatePort, 22);
      } else if (scenario.kind === 'importAddresses') {
        assert.deepEqual(ui.saved, [[{ id: 'ip1' }]]);
        assert.equal(ui.requests[0][2].prefix, 64);
      } else if (scenario.kind === 'requestIpChange') {
        assert.equal(ui.refreshes, 1);
        assert.deepEqual(ui.requests[0][2], { instanceId: 42, requestId: 'local-test-request' });
      } else {
        assert.equal(ui.refreshes, 1);
        assert.equal(ui.requests[0][2].dedicatedBridge, 'vmbr2');
        assert.equal(ui.requests[0][2].dedicatedVlanTag, null);
        assert.equal(ui.requests[0][2].natVlanTag, 8);
      }
    });
  }
}
