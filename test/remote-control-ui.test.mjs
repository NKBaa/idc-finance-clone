import assert from 'node:assert/strict';
import test from 'node:test';
import { appSource } from './app-source.mjs';

const remoteControlMenu = '<summary class="btn secondary">${icon(\'desktop\')}<span>远程控制</span></summary>';
// The text of each top action bar, from where it starts to the first claim / renew action after it.
const section = (startMarker, endMarker) => {
  const start = appSource.indexOf(startMarker);
  const end = appSource.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'the section is found: ' + startMarker);
  return appSource.slice(start, end);
};
const unclaimedTopBar = section('<div class="z-hero-actions">', 'data-claim-node=');
const instanceTopBar = section("item.kind === 'cloud' ? `<div class=\"z-hero-actions\">", 'data-renew');

test('the top action bars open one Remote control menu that lists VNC and the serial console', () => {
  for (const [name, bar, vncButton, serialButton] of [
    ['unclaimed VM page', unclaimedTopBar, "btn('VNC 控制台', 'text-btn', 'data-vm-op-vnc', 'desktop')", "btn('串口终端', 'text-btn', 'data-vm-op-serial', 'desktop')"],
    ['instance page', instanceTopBar, "btn('VNC 控制台', 'text-btn', 'data-vnc', 'desktop')", "btn('串口终端', 'text-btn', 'data-serial', 'desktop')"],
  ]) {
    assert.ok(bar.includes(remoteControlMenu), name + ': has a Remote control menu');
    assert.ok(bar.includes(vncButton), name + ': the menu offers the VNC console');
    assert.ok(bar.includes(serialButton), name + ': the menu offers the serial console');
    assert.ok(!bar.includes("btn('VNC', 'secondary'"), name + ': the separate VNC button is gone');
  }
  // On the instance page the serial console keeps the condition the old settings row used.
  assert.ok(instanceTopBar.includes("cap.serial && !/^windows/i.test(item.image || '') ? btn('串口终端'"), 'the serial console is offered only for supported systems');
});

test('the menu items keep the attributes their click handlers are bound to', () => {
  for (const selector of ['[data-vm-op-vnc]', '[data-vm-op-serial]', '[data-vnc]', '[data-serial]']) {
    assert.ok(appSource.includes("document.querySelectorAll('" + selector + "')"), 'a click handler is bound to ' + selector);
  }
});
