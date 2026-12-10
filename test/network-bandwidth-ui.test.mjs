import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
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
  const trigger = { addEventListener(event, handler) { assert.equal(event, 'click'); click = handler; } };
  vm.runInNewContext(escapeHelper + inputHelpers + appSource.slice(start, end), {
    id: 42,
    t: (text, { bandwidth }) => text.replace('{bandwidth}', bandwidth),
    document: { querySelector: selector => selector === '[data-nic-bandwidth]' ? trigger : null },
    runAction: (_trigger, action) => action(),
    dialog: { close() { closed = true; } },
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
    assert.match(markup, new RegExp(`name="${slot}" type="number" value="50\\.5"[^>]*required[^>]*min="0\\.001"[^>]*max="101"[^>]*step="0\\.001"`));
  }
  await submit({ net0: '60.25', net3: '40.75' });
  assert.deepEqual(requests, [
    ['/instances/42/network-bandwidth', undefined, undefined],
    ['/instances/42/network-bandwidth', 'PATCH', { allocation: { net0: 60.25, net3: 40.75 } }],
  ]);
  assert.equal(closed, true);
});
