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

test('dynamic CPU and memory use fixed-value selects for discrete choices and ranges', () => {
  const start = app.indexOf('const memoryChoicesPerRange =');
  const end = app.indexOf('const optionChoices =', start);
  const resources = {
    cpu: { min: 1, max: 8, step: 1, choices: [1, 2, 4, 8], unitPrice: 1400 },
    memory: { min: 4, max: 64, step: 4, unitPrice: 300 },
    disk: { min: 30, max: 100, step: 1, unitPrice: 300 },
  };
  const config = { cpu: 4, memory: 16, disk: 30 };
  const renderResources = runInNewContext([
    app.slice(app.indexOf('const field ='), app.indexOf('const overrideSelect =')),
    app.slice(app.indexOf('const select ='), app.indexOf('const area =')),
    app.slice(start, end),
    'resourceForm',
  ].join('\n'), { chosen: { resources }, config, e: String, input: () => '<input type="number">' });
  const fields = [['cpu', 'CPU', '核'], ['memory', '内存', 'GB'], ['disk', '系统盘', 'GB']];
  const selectOptions = (html, key) => [...(html.match(new RegExp(`<select name="config-${key}"[^>]*>(.*?)</select>`))?.[1] || '')
    .matchAll(/<option value="(\d+)" (selected)?>([^<]*)<\/option>/g)];
  const values = options => options.map(([, value]) => Number(value));
  const html = renderResources(fields);
  const cpu = selectOptions(html, 'cpu');
  const memory = selectOptions(html, 'memory');
  assert.deepEqual(values(cpu), [1, 2, 4, 8]);
  assert.deepEqual(values(memory), Array.from({ length: 16 }, (_, i) => 4 * (i + 1)));
  assert.equal(cpu.find(([, , selected]) => selected)?.[3], '4 vCPU');
  assert.equal(memory.find(([, , selected]) => selected)?.[3], '16 GB');
  assert.doesNotMatch(html, /data-resource-slider="(?:cpu|memory)"|name="config-(?:cpu|memory)" type="number"/);
  assert.match(html, /type="range"[^>]*data-resource-slider="disk"/);

  delete resources.cpu.choices;
  resources.memory.choices = [4, 16, 64];
  const switched = renderResources(fields);
  assert.deepEqual(values(selectOptions(switched, 'cpu')), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(values(selectOptions(switched, 'memory')), [4, 16, 64]);

  delete resources.memory.choices;
  resources.memory.max = 8196;
  config.memory = 8192;
  const grouped = renderResources(fields);
  assert.match(grouped, /内存范围/);
  const ranges = selectOptions(grouped, 'memory-range');
  const block = selectOptions(grouped, 'memory');
  assert.deepEqual(values(ranges), [4, 4100, 8196]);
  assert.equal(ranges[1][2], 'selected');
  assert.equal(block.length, 1024);
  assert.equal(block.at(-1)[2], 'selected');
  assert.equal(block.at(-1)[1], '8192');
  config.memory = 8196;
  assert.deepEqual(values(selectOptions(renderResources(fields), 'memory')), [8196]);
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
