import assert from 'node:assert/strict';
import { appSource } from './app-source.mjs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = appSource;
const css = await readFile(new URL('../public/style.css', import.meta.url), 'utf8');

test('order UI exposes advanced cloud options, bulk selection and stable pagination', () => {
  assert.match(app, /data-option="\$\{key\}"/);
  assert.match(app, /quantity-stepper/);
  assert.match(app, /data-select-all/);
  assert.match(app, /bulk-actions/);
  assert.match(app, /btn\(String\(page\), 'page-current'/);
  assert.match(css, /\.billing-card/);
  assert.match(css, /\.status-dot/);
  assert.match(css, /\.selection-bar\{[^}]*margin:0 0 14px/);
  assert.match(app, /toolbarRight: \[spec\.toolbarRight, spec\.action\]\.filter\(Boolean\)\.join\(''\)/);
  assert.match(app, /\}, session\.user \? 'console' : 'product'\);/);
  assert.match(app, /等待开通 \/ 开通中/);
  assert.match(css, /\.cvm-disk-head/);
  assert.match(css, /\.product-summary-card h3/);
  assert.match(app, /couponOpen = cloud/);
  assert.match(app, /config-traffic-mode/);
  assert.match(app, /data-billing-mode/);
  assert.match(css, /\.cvm-route-options/);
  assert.match(css, /\.cvm-traffic-inputs/);
  assert.match(css, /\.catalog\{grid-template-columns:minmax\(0,1fr\)\}/);
  assert.match(app, /id="instance-task-list" class="z-instance-task-list"/);
  assert.match(css, /\.z-setting-content>\.z-instance-task-list\{width:100%;min-width:0\}/);
});

test('dynamic CPU and memory use buttons for discrete choices and sliders for ranges', () => {
  const start = app.indexOf('const resourceForm =');
  const end = app.indexOf('const optionChoices =', start);
  const resources = {
    cpu: { min: 1, max: 8, step: 1, choices: [1, 2, 4, 8], unitPrice: 1400 },
    memory: { min: 2, max: 64, step: 1, unitPrice: 300 },
    disk: { min: 30, max: 100, step: 1, unitPrice: 300 },
  };
  const renderResources = runInNewContext(`${app.slice(start, end)}\nresourceForm`, {
    chosen: { resources }, config: { cpu: 1, memory: 2, disk: 30 },
    e: String, btn: (label, classes, attrs) => `<button class="${classes}" ${attrs}>${label}</button>`,
    fieldGroup: (label, content) => `<fieldset><legend>${label}</legend>${content}</fieldset>`,
    field: (label, control) => `<label>${label}${control}</label>`,
    input: (name, options) => `<input name="${name}" type="${options.type}" value="${options.value}" min="${options.min}" max="${options.max}" step="${options.step}">`,
  });
  const fields = [['cpu', 'CPU', '核'], ['memory', '内存', 'GB'], ['disk', '系统盘', 'GB']];
  const html = renderResources(fields);
  assert.deepEqual([...html.matchAll(/data-resource="cpu" data-resource-value="(\d+)"/g)].map(([, value]) => Number(value)), [1, 2, 4, 8]);
  assert.match(html, /data-resource-value="1" aria-pressed="true"/);
  assert.doesNotMatch(html, /data-resource-slider="cpu"|name="config-cpu"/);
  assert.match(html, /type="range"[^>]*data-resource-slider="memory"/);
  assert.match(html, /type="range"[^>]*data-resource-slider="disk"/);
  assert.match(html, /name="config-memory" type="number" value="2" min="2" max="64" step="1"/);
  assert.doesNotMatch(html, /￥|步长|2–64GB/);

  delete resources.cpu.choices;
  resources.memory.choices = [2, 16, 64];
  const switched = renderResources(fields);
  assert.match(switched, /type="range"[^>]*data-resource-slider="cpu"/);
  assert.deepEqual([...switched.matchAll(/data-resource="memory" data-resource-value="(\d+)"/g)].map(([, value]) => Number(value)), [2, 16, 64]);
  assert.doesNotMatch(switched, /data-resource-slider="memory"|name="config-memory"/);
});


test('order UI exposes deferred payment, unpaid filters and instance traffic', () => {
  assert.match(app, /name="deferPayment"/);
  assert.match(app, /deferPayment: confirmed\.deferPayment === 'on'/);
  assert.match(app, /\['unpaid','待支付'\]/);
  assert.match(app, /\['provisioning','开通中'\]/);
  assert.match(app, /trafficUsedGB/);
});

test('instance help links use published documents and target their entries in the help center', () => {
  assert.match(app, /api\('\/help-docs'\)\.catch\(\(\) => \(\{ enabled: false, docs: \[\] \}\)\)/);
  assert.match(app, /\(helpData\.enabled \? helpData\.docs \|\| \[\] : \[\]\)\.slice\(0, 5\)/);
  assert.match(app, /`\/help#help-doc-\$\{encodeURIComponent\(doc\.id\)\}`/);
  assert.match(app, /class="tile help-doc-entry" id="help-doc-\$\{e\(doc\.id\)\}"/);
  assert.match(app, /getElementById\(location\.hash\.slice\(1\)\).*scrollIntoView/);
});

test('server delivery uses measured download progress and waits for actual instance delivery', () => {
  const section = (begin, end) => app.slice(app.indexOf(begin), app.indexOf(end));
  const { deliveryProgressHtml } = runInNewContext([
    section('const formatBytes =', 'const labels ='),
    section('function progressBar(', 'function backupProgressHtml('),
    section('const templateJobPhases =', 'const jobStateLabel ='),
    section('const deploymentFailed =', 'const ticketPriorityLabel ='),
    '({ deliveryProgressHtml })',
  ].join('\n'), { e: String });
  const order = { type: '新订单', status: 'provisioning', deliveryActive: true, quantity: 2, instanceIds: [81, null] };
  const download = deliveryProgressHtml({ ...order, templateProgress: { phase: 'downloading', bytes: 1024 ** 3, total: 4 * 1024 ** 3 } });
  assert.match(download, /下载系统模板/);
  assert.match(download, /1\.0 GiB \/ 4\.0 GiB · 25%/);
  assert.match(download, /aria-valuenow="25"/);
  assert.match(download, /已交付 1 \/ 2 台/);
  const importing = deliveryProgressHtml({ ...order, templateProgress: { phase: 'importing', percent: 100 } });
  assert.match(importing, /导入系统模板/);
  assert.match(importing, /is-indeterminate/);
  assert.doesNotMatch(importing, /100%|aria-valuenow/);
  assert.match(deliveryProgressHtml({ ...order, deliveryStage: 'creating' }), /正在创建并启动实例/);
  assert.match(deliveryProgressHtml({ ...order, deliveryStage: 'waiting_guest' }), /正在配置 Windows 登录/);
  assert.equal(deliveryProgressHtml({ ...order, status: 'fulfilled' }), '');
  assert.equal(deliveryProgressHtml({ ...order, deliveryActive: false, provisionStatus: 'failed' }), '');
});

test('order list follows active delivery locally and reloads final order states', async () => {
  const section = (begin, end) => app.slice(app.indexOf(begin), app.indexOf(end));
  const base = { type: '新订单', product: { name: '测试主机' }, payment: '余额', total: 1000 };
  const queued = { ...base, id: 2, status: 'provisioning', deliveryActive: true, deliveryStage: 'queued' };
  const alsoQueued = { ...queued, id: 1 };
  const downloading = { ...queued, templateProgress: { phase: 'downloading', bytes: 512, total: 1024 } };
  const failed = { ...alsoQueued, status: 'pending', provisionStatus: 'failed', deliveryActive: false };
  const fulfilled = { ...base, id: 2, status: 'fulfilled', deliveryActive: false };
  const responses = [[queued, alsoQueued], [downloading, failed], [failed], [fulfilled, failed]];
  const calls = [];
  const timers = new Map();
  let nextTimer = 1;
  const getOrdersPage = runInNewContext([
    section('const formatBytes =', 'function backupProgressHtml('),
    section('const templateJobPhases =', 'const jobStateLabel ='),
    section('const deploymentFailed =', 'const upstreamSystemLabel ='),
    section('function createPollingRefresh(', 'const record ='),
    section('async function ordersPage()', 'const rechargeChannel ='),
    'ordersPage',
  ].join('\n'), {
    e: String, date: () => '—', aId: (_, id) => String(id), formatMoney: String,
    record: (row, cells, extra) => ({ ...row, cells, ...extra }), filters: () => {},
    list: spec => spec,
    api: async path => { calls.push(path); return responses.shift(); },
    setTimeout: callback => { timers.set(nextTimer, callback); return nextTimer++; },
    clearTimeout: timer => timers.delete(timer),
  });
  const page = await getOrdersPage();
  assert.match(page.rows[0].cells[5], /等待开通/);
  let rows;
  page.afterMount({ isConnected: true }, updated => { rows = updated; });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(rows[0].cells[5], /512 B \/ 1\.0 KiB · 50%/);
  assert.match(rows[1].cells[5], /部署失败/);
  assert.equal(timers.size, 1);
  const [[timer, tick]] = timers;
  timers.delete(timer);
  tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(rows[0].cells[5], /已开通/);
  assert.match(rows[1].cells[5], /部署失败/);
  assert.equal(timers.size, 0);
  assert.deepEqual(calls, ['/orders', '/orders?deliveryKind=all', '/orders?deliveryKind=all', '/orders']);
});
