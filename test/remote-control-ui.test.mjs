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
const instanceMenu = section('const serialAvailable = cap.serial', 'const heroHeader =');
const instanceAccess = section('<h2>访问控制</h2>', '    disks:');

test('the top action bars open one Remote control menu that lists VNC and the serial console', () => {
  for (const [name, bar, vncButton, serialButton] of [
    ['unclaimed VM page', unclaimedTopBar, "btn('VNC 控制台', 'text-btn', 'data-vm-op-vnc', 'desktop')", "btn('串口终端', 'text-btn', 'data-vm-op-serial', 'desktop')"],
    ['instance page', instanceMenu, "btn('VNC 控制台', 'text-btn', 'data-vnc', 'desktop')", "btn('串口终端', 'text-btn', 'data-serial', 'desktop')"],
  ]) {
    assert.ok(bar.includes(remoteControlMenu), name + ': has a Remote control menu');
    assert.ok(bar.includes(vncButton), name + ': the menu offers the VNC console');
    assert.ok(bar.includes(serialButton), name + ': the menu offers the serial console');
    assert.ok(!bar.includes("btn('VNC', 'secondary'"), name + ': the separate VNC button is gone');
  }
  assert.ok(instanceTopBar.includes('${remoteControlMenu}'), 'the instance action bar uses the shared menu');
});

test('instance access uses the same menu in a single Remote control row', () => {
  assert.ok(instanceAccess.includes("remoteControlMenu ? zSettingRow('远程控制', remoteControlMenu"));
  assert.doesNotMatch(instanceAccess, /zSettingRow\('(?:VNC 控制台|串口终端)'/);

  const renderMenu = new Function('cap', 'item', 'btn', 'icon', `${instanceMenu}\nreturn remoteControlMenu;`);
  const menu = (cap, image) => renderMenu(cap, { image }, (label, type, attr) => `<button ${attr}>${label}</button>`, () => '');
  assert.match(menu({ console: true, serial: true }, 'Debian'), /data-vnc[\s\S]*data-serial/);
  const windowsMenu = menu({ console: true, serial: true }, 'Windows Server');
  assert.match(windowsMenu, /data-vnc/);
  assert.doesNotMatch(windowsMenu, /data-serial/);
  const serialOnly = menu({ serial: true }, 'Debian');
  assert.match(serialOnly, /data-serial/);
  assert.doesNotMatch(serialOnly, /data-vnc/);
  assert.equal(menu({}, 'Debian'), '');
});

test('the menu items keep the attributes their click handlers are bound to', () => {
  for (const selector of ['[data-vm-op-vnc]', '[data-vm-op-serial]', '[data-vnc]', '[data-serial]']) {
    assert.ok(appSource.includes("document.querySelectorAll('" + selector + "')"), 'a click handler is bound to ' + selector);
  }
});
