import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { appSource, i18nStubs } from './app-source.mjs';

const start = appSource.indexOf('const monitorPlot =');
const end = appSource.indexOf('async function serviceDetail(', start);
const formatters = appSource.match(/^const (?:date|e) = .+$/gm).join('\n');
const { renderVmMonitorCharts, mountVmMonitorCharts } = vm.runInNewContext(
  formatters + '\n' + appSource.slice(start, end) + '\n({ renderVmMonitorCharts, mountVmMonitorCharts });',
  { empty: String, ...i18nStubs },
);

test('VM monitor hover snaps to the actual timestamp and displays each series without inventing zeroes', () => {
  const first = Date.UTC(2026, 11, 19, 4);
  const points = [
    { time: first, netInMbps: 1.234, netOutMbps: 8.765 },
    { time: first + 60_000, netInMbps: 0, netOutMbps: null },
    { time: first + 240_000, netInMbps: 2.5, netOutMbps: 3 },
  ];
  const html = renderVmMonitorCharts(points);
  assert.deepEqual([...html.matchAll(/data-vm-monitor-chart="([^"]+)"/g)].map(match => match[1]), ['cpu', 'memory', 'network', 'disk']);
  assert.match(html, /d="M20\.0,[\d.]+h0M700\.0,[\d.]+h0" fill="none" stroke="#fbbf24"/);

  const listeners = new Map();
  const attributes = new Map();
  const guide = { setAttribute: (key, value) => attributes.set(key, value) };
  const tooltip = { hidden: true, innerHTML: '', offsetWidth: 130, offsetHeight: 64, style: {} };
  const plot = {
    dataset: { vmMonitorChart: 'network' },
    querySelector: selector => selector === '[data-monitor-guide]' ? guide : tooltip,
    getBoundingClientRect: () => ({ left: 100, top: 200, width: 360, height: 160 }),
    addEventListener: (kind, handler) => listeners.set(kind, handler),
  };
  mountVmMonitorCharts(points, { querySelectorAll: () => [plot] });
  const move = (clientX, clientY) => listeners.get('pointermove')({ pointerType: 'mouse', clientX, clientY });

  move(195, 230);
  assert.equal(tooltip.hidden, false);
  assert.equal(attributes.get('x1'), 190);
  assert.equal(attributes.get('visibility'), 'visible');
  assert.match(tooltip.innerHTML, /2026-12-19T04:01:00.000Z">2026-12-19 12:01:00 \(UTC\+8\)/);
  assert.match(tooltip.innerHTML, /下行<\/dt><dd>0\.000 Mbps<\/dd>/);
  assert.match(tooltip.innerHTML, /上行<\/dt><dd>—<\/dd>/);
  assert.equal(tooltip.style.transform, 'translate(107px, 42px)');

  move(450, 350);
  assert.equal(attributes.get('x1'), 700);
  assert.match(tooltip.innerHTML, /上行<\/dt><dd>3\.000 Mbps<\/dd>/);
  assert.equal(tooltip.style.transform, 'translate(208px, 74px)');
  listeners.get('pointerleave')();
  assert.equal(tooltip.hidden, true);
  assert.equal(attributes.get('visibility'), 'hidden');
});

test('VM monitor handles no samples or a single sample without drawing a fabricated baseline', () => {
  assert.match(renderVmMonitorCharts([]), /暂无采样数据/);
  assert.match(renderVmMonitorCharts([{ time: 1700000000000, cpu: 25 }]), /d="M360\.0,20\.0h0"/);
});
