import assert from 'node:assert/strict';
import test from 'node:test';
import { appSource } from './app-source.mjs';

test('cloud server badges follow live power status while inactive services keep their billing status', async () => {
  const start = appSource.indexOf('async function serviceList(kind)');
  const end = appSource.indexOf('async function adminVmDetail(', start);
  const state = appSource.match(/^const serviceState = .+;$/m)?.[0];
  assert.ok(start >= 0 && end > start && state);
  const vm = { kind: 'cloud', deliveryMode: 'pve', name: 'server', expiresAt: '' };
  const instances = [
    { ...vm, id: 1, status: 'stopped' },
    { ...vm, id: 2, status: 'active' },
    { ...vm, id: 3, status: 'suspended' },
    { ...vm, id: 4, status: 'stopped', lifecycleAction: 'refund_destroy' },
    { ...vm, id: 5, status: 'running', expiresAt: '2000-01-01' },
  ];
  let refreshPower;
  let results = [{ id: 1, powerStatus: 'running' }, { id: 2, powerStatus: null }];
  const run = new Function('env', `with (env) {
    ${state}
    ${appSource.slice(start, end)}
    return serviceList('cloud');
  }`);
  const spec = await run({
    api: async path => path === '/instances/power-status' ? results : { instances, pendingOrders: [] },
    list: spec => spec,
    e: String, labels: { stopped: '已停止', suspended: '已暂停', expired: '已逾期' }, filters() {}, empty() {},
    link() {}, aId() {}, instancesLink() {}, listTrafficHtml() {}, expiryDate() {}, osLogoHtml() {},
    deliveryIsActive: () => false,
    deliveryAwaitsScheduling: () => false,
    instanceTraffic: () => ({}),
    statusBadge: (status, label) => `${status} ${label}`,
    record: (item, cells, extra) => ({ ...item, cells, ...extra }),
    createPollingRefresh(_root, readAndRender) {
      return refreshPower = readAndRender;
    },
  });
  const badges = rows => rows.map(row => row.cells.at(-1));
  assert.deepEqual(badges(spec.rows), [
    'unknown 电源状态未知', 'unknown 电源状态未知', 'suspended 已暂停', 'warning 退款处理中', 'expired 已逾期',
  ]);
  let rows;
  spec.afterMount({ isConnected: true }, next => { rows = next; });
  await refreshPower();
  assert.deepEqual(badges(rows), [
    'active 运行中', 'unknown 电源状态未知', 'suspended 已暂停', 'warning 退款处理中', 'expired 已逾期',
  ]);
  assert.match(rows[0].cells[0], /status-dot active/);
  results = [{ id: 1, powerStatus: 'stopped' }];
  await refreshPower();
  assert.equal(rows[0].cells.at(-1), 'stopped 已停止');
});
