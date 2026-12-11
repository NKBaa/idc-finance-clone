import assert from 'node:assert/strict';
import test from 'node:test';
import { appSource } from './app-source.mjs';

const remoteControlMenu = '<summary class="btn secondary">${icon(\'desktop\')}<span>远程控制</span></summary>';
const section = (startMarker, endMarker) => {
  const start = appSource.indexOf(startMarker);
  const end = appSource.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'the section is found: ' + startMarker);
  return appSource.slice(start, end);
};
const instanceTopBar = section("item.kind === 'cloud' ? `<div class=\"z-hero-actions\">", 'data-renew');
const instanceMenu = section('const serialAvailable = cap.serial', 'const heroHeader =');
const instanceAccess = section('<h2>访问控制</h2>', '    disks:');

test('the instance action bar uses one Remote control menu', () => {
  assert.ok(instanceMenu.includes(remoteControlMenu));
  assert.ok(instanceMenu.includes("btn('VNC 控制台', 'text-btn', 'data-vnc', 'desktop')"));
  assert.ok(instanceMenu.includes("btn('串口终端', 'text-btn', 'data-serial', 'desktop')"));
  assert.ok(!instanceTopBar.includes("btn('VNC', 'secondary'"));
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

test('remote-control menus close on selection, outside click, and Escape', async () => {
  const clickListener = section("document.addEventListener('click', async event => {", "window.addEventListener('popstate'");
  const keyListener = section("document.addEventListener('keydown', event => {", 'applyTheme(initialTheme())');
  let summaryFocused = false;
  const menu = { open: true, querySelector: () => ({ focus: () => { summaryFocused = true; } }) };
  const handlers = {};
  const document = {
    addEventListener: (type, handler) => { handlers[type] = handler; },
    querySelector: selector => selector === '.z-more-menu[open]' && menu.open ? menu : null,
  };
  new Function('document', 'dialog', clickListener + keyListener)(document, { open: false });
  const click = async ({ parent = null, action = false } = {}) => handlers.click({ target: {
    closest: selector => selector === '.z-more-menu' ? parent
      : selector === '.z-more-dropdown :is(button:not(:disabled), a[href])' && action ? {} : null,
  } });

  await click({ parent: menu });
  assert.equal(menu.open, true, 'clicking the summary leaves the native toggle in control');
  await click({ parent: menu, action: true });
  assert.equal(menu.open, false, 'selecting a console closes the menu');
  menu.open = true;
  await click();
  assert.equal(menu.open, false, 'clicking outside closes the menu');
  menu.open = true;
  await click({ parent: { open: false } });
  assert.equal(menu.open, false, 'opening another menu closes this one');
  menu.open = true;
  handlers.keydown({ key: 'Escape' });
  assert.equal(menu.open, false);
  assert.equal(summaryFocused, true);
});
