import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { nicAllocationMessages, nicAllocationProblem, nicBandwidthTotal } from '../public/nic-allocation.js';
import { appSource } from './app-source.mjs';

test('the NAT bandwidth dialog prefills dynamic NICs and submits their decimal limits', async () => {
  const start = appSource.indexOf("document.querySelector('[data-nic-bandwidth]')");
  const end = appSource.indexOf("document.querySelector('[data-switch-dedicated]')", start);
  assert.ok(start >= 0 && end > start);
  const escapeHelper = appSource.slice(appSource.indexOf('const e = '), appSource.indexOf('const formatMoney = '));
  const inputHelpers = appSource.slice(appSource.indexOf('const field = '), appSource.indexOf('const select = '));
  let click, submit, markup;
  let closed = false;
  const requests = [];
  const controls = new Map();
  const totalLabel = { textContent: '', classList: { toggle() {} } };
  const trigger = { addEventListener(event, handler) { assert.equal(event, 'click'); click = handler; } };
  vm.runInNewContext(escapeHelper + inputHelpers + appSource.slice(start, end), {
    id: 42, nicAllocationMessages, nicAllocationProblem, nicBandwidthTotal,
    t: (text, args = {}) => text.replace(/\{(\w+)\}/g, (part, key) => args[key] ?? part),
    document: { querySelector: selector => selector === '[data-nic-bandwidth]' ? trigger : null },
    runAction: (_trigger, action) => action(),
    dialog: {
      close() { closed = true; },
      querySelector(selector) {
        if (selector === '[data-nic-bandwidth-total]') return totalLabel;
        const match = selector.match(/^\[(?:data-nic-bandwidth-slider|name)="([^"]+)"\]$/);
        if (!match) return null;
        const key = `${selector.startsWith('[name=') ? 'number' : 'slider'}:${match[1]}`;
        if (!controls.has(key)) controls.set(key, { value: match[1] === 'net0' || match[1] === 'net3' ? '50.5' : '', max: '', validity: { valid: true }, listeners: {}, addEventListener(event, handler) { this.listeners[event] = handler; } });
        return controls.get(key);
      },
    },
    flash() {}, rerender() {},
    modal(_title, fields, _button, handler) { markup = fields; submit = handler; },
    async api(path, method, body) {
      requests.push([path, method, structuredClone(body)]);
      if (!method) return { totalMbps: 101, nics: [{ slot: 'net0', bandwidthMbps: 50.5 }, { slot: 'net3', bandwidthMbps: 50.5 }] };
    },
  });
  await click({ currentTarget: trigger });
  assert.match(markup, /101 Mbps/);
  for (const slot of ['net0', 'net3']) {
    assert.match(markup, new RegExp(`type="number" name="${slot}" min="0\\.001" max="101" step="0\\.001" value="50\\.5" required`));
    assert.match(markup, new RegExp(`type="range" data-nic-bandwidth-slider="${slot}"`));
  }
  const net0 = controls.get('slider:net0');
  net0.value = '60.25';
  net0.listeners.input();
  assert.equal(controls.get('number:net0').value, '60.25');
  assert.equal(controls.get('number:net3').value, '40.75');
  assert.match(totalLabel.textContent, /101 \/ 101 Mbps/);
  await submit({ net0: controls.get('number:net0').value, net3: controls.get('number:net3').value });
  assert.deepEqual(requests, [
    ['/instances/42/network-bandwidth', undefined, undefined],
    ['/instances/42/network-bandwidth', 'PATCH', { allocation: { net0: 60.25, net3: 40.75 } }],
  ]);
  assert.equal(closed, true);
});
