import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';
import { runJobs } from '../src/jobs.mjs';
import { VncSessionBroker } from '../src/vnc-proxy.mjs';
import { PveClient } from '../src/compute/pve-client.mjs';

async function call(base, path, options = {}, state = {}) {
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

test('VNC broker issues one-time user-bound tokens and PVE websocket info hides credentials', () => {
  const broker = new VncSessionBroker({ ttlMs: 1000 });
  const token = broker.issue({ userId: 7, driver: {}, proxy: { node: 'pve', vmid: '100', port: 5900, ticket: 't' } });
  assert.equal(broker.get(token).userId, 7);
  assert.equal(broker.consume(token, 8), null);
  assert.ok(broker.get(token));
  assert.equal(broker.consume(token, 7).proxy.vmid, '100');
  assert.equal(broker.get(token), null);
  const client = new PveClient({ endpoint: 'https://192.0.2.1:8006', apiToken: 'root@pam!t=secret', tlsVerify: false });
  const info = client.websocketInfo({ node: 'pve', vmid: '100', port: 5900, ticket: 'vnc-ticket' });
  assert.match(info.url, /^wss:\/\/192\.0\.2\.1:8006\/api2\/json\/nodes\/pve\/qemu\/100\/vncwebsocket/);
  assert.equal(info.options.headers.Authorization, 'PVEAPIToken=root@pam!t=secret');
});

test('customer can request a one-time noVNC console token for an owned instance', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-vnc-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  const directPve = {
    nodeName: 'pve',
    nextVmId: async () => '200',
    create: async (options) => ({ vmid: options.vmid, name: options.name }),
    start: async () => ({}),
    vnc: async () => ({ node: 'pve', vmid: '200', port: 5900, ticket: 'ticket', password: 'vnc-secret' }),
  };
  const broker = new VncSessionBroker();
  const app = createApp({ store, directPve, vncBroker: broker, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const product = await call(base, '/admin/products', { method: 'POST', body: { name: 'VNC VM', kind: 'cloud', region: 'HK', family: 'General', monthlyPrice: 1000, stock: 1, cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 1000, maxNatRules: 10, maxSnapshots: 5, maxBackups: 3, images: ['Ubuntu'], active: true } }, admin);
    assert.equal(product.response.status, 200, JSON.stringify(product.data.error));
    await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    const users = await call(base, '/admin/users', {}, admin);
    const customerId = users.data.data.find((row) => row.email === 'user@example.test').id;
    await call(base, `/admin/users/${customerId}/credit`, { method: 'POST', body: { amount: 1000, note: 'test', requestId: 'vnc-credit-1234' } }, admin);
    const order = await call(base, '/orders', { method: 'POST', body: { productId: product.data.data.id, months: 1, quantity: 1, image: 'Ubuntu', requestId: 'vnc-order-1234' } }, customer);
    await call(base, `/admin/orders/${order.data.data.id}/pve-provision`, { method: 'POST', body: { importFrom: '/tmp/ubuntu.img' } }, admin);
    await runJobs(store, app.jobHandlers);
    const instances = await call(base, '/instances', {}, customer);
    const result = await call(base, `/instances/${instances.data.data[0].id}/vnc`, { method: 'POST', body: {} }, customer);
    assert.equal(result.response.status, 200);
    assert.match(result.data.data.wsUrl, /^\/api\/pve\/ws\?token=/);
    assert.equal(result.data.data.password, 'vnc-secret');
    assert.ok(broker.get(result.data.data.token));
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('revoking an instance console closes only the former owner connection and invalidates their unused tokens', () => {
  const broker = new VncSessionBroker();
  const previous = { userId: 7, instanceId: 123 };
  const token = broker.issue(previous);
  const otherInstance = broker.issue({ ...previous, instanceId: 124 });
  const newOwner = broker.issue({ ...previous, userId: 8 });
  const closed = [];
  const socket = name => ({ once() {}, terminate() { closed.push(name); } });
  broker.track(previous, socket('client'), socket('upstream'));
  broker.track({ ...previous, userId: 8 }, socket('other client'), socket('other upstream'));
  broker.revokeInstance(123, 7);
  assert.equal(broker.get(token), null);
  assert.ok(broker.get(otherInstance));
  assert.ok(broker.get(newOwner));
  assert.deepEqual(closed, ['client', 'upstream']);
});

test('PveDriver.vnc injects node and vmid so websocketInfo works with raw PVE vncproxy response', async () => {
  const { PveDriver } = await import('../src/compute/pve-driver.mjs');
  const fakeClient = Object.assign(Object.create(PveClient.prototype), {
    createVncProxy: async () => ({ port: '5900', ticket: 'PVEVNC:test', upid: 'UPID:pve:1' }),
    websocketInfo: (proxy) => {
      if (!proxy?.node || !proxy?.vmid || !proxy?.port || !proxy?.ticket) {
        throw new Error('VNC 代理信息不完整');
      }
      return { url: `wss://192.0.2.1:8006/api2/json/nodes/${proxy.node}/qemu/${proxy.vmid}/vncwebsocket`, options: {} };
    },
  });
  const driver = new PveDriver({ client: fakeClient, nodeName: 'pve' });
  const proxy = await driver.vnc(101);
  assert.equal(proxy.node, 'pve');
  assert.equal(proxy.vmid, '101');
  const ws = driver.websocketInfo(proxy);
  assert.match(ws.url, /nodes\/pve\/qemu\/101\/vncwebsocket/);
});

test('console.html and console.js provide clipboard, shortcuts and display resolution controls', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../public/console.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/console.js', import.meta.url), 'utf8');
  assert.match(html, /id="btn-clipboard"/);
  assert.match(html, /id="btn-keys"/);
  assert.match(html, /id="btn-cad"/);
  assert.match(html, /id="sel-display"/);
  assert.match(html, /data-combo="win-r"/);
  assert.match(html, /data-combo="ctrl-shift-esc"/);
  assert.match(js, /clipboardPasteFrom/);
  assert.match(js, /smartSendToRemote/);
  assert.match(js, /setDesktopSize/);
  assert.match(js, /sendCombo/);
  assert.match(js, /new MutationObserver\(updateResolutionBadge\)/, 'the resolution badge must observe framebuffer canvas dimension changes');
  assert.match(js, /clipViewport = false/, '1:1 mode must allow scrolling across the full framebuffer');
  assert.match(html, /id="display-feedback"[^>]*role="status"/, 'display mode feedback must be visible and accessible');
});

test('VNC waits for the negotiated resize capability without resetting the selection', async () => {
  const { readFile } = await import('node:fs/promises');
  const { runInNewContext } = await import('node:vm');
  const source = await readFile(new URL('../public/console.js', import.meta.url), 'utf8');
  const display = source.slice(source.indexOf('let resizeNegotiationTimer;'), source.indexOf("window.addEventListener('paste'"));
  const sizes = [];
  const pending = new Set();
  const rfb = { _supportsSetDesktopSize: false, _sock: {}, focus() {} };
  const selDisplay = { value: '1280x720' };
  const applyMode = runInNewContext(display + '\napplyDisplayMode', {
    rfb, selDisplay, connected: true, screen: { classList: { toggle() {} } },
    RFB: { messages: { setDesktopSize: (_socket, width, height) => sizes.push([width, height]) } },
    setDisplayNote() {},
    setTimeout: callback => { pending.add(callback); return callback; },
    clearTimeout: callback => pending.delete(callback),
  });
  applyMode(selDisplay.value);
  assert.equal(selDisplay.value, '1280x720');
  assert.deepEqual(sizes, []);
  rfb._supportsSetDesktopSize = true;
  const [negotiate] = pending;
  pending.delete(negotiate);
  negotiate();
  assert.deepEqual(sizes, [[1280, 720]]);
  rfb._supportsSetDesktopSize = false;
  applyMode('1920x1080');
  applyMode('scale');
  assert.equal(pending.size, 0);
});

test('the VNC console page follows the interface language and offers a toggle', async () => {
  const { readFile } = await import('node:fs/promises');
  const { createTranslator } = await import('../public/i18n-core.js');
  const { en, patterns } = await import('../public/i18n-en.js');
  const { auto } = await import('../public/i18n-auto.js');
  const translate = createTranslator({ dict: { ...auto, ...en }, patterns });
  const html = await (await readFile(new URL('../public/console.html', import.meta.url), 'utf8'));
  const js = await readFile(new URL('../public/console.js', import.meta.url), 'utf8');
  // 页面接入 i18n 并提供切换入口；远端画面本身不能被翻译。
  assert.match(html, /<script type="module" src="\/i18n\.js"><\/script>/);
  assert.match(html, /id="btn-language"[^>]*data-lang-toggle/);
  assert.match(html, /id="screen"[^>]*data-i18n-skip|id="screen"[^>]*data-i18n-skip/);
  assert.match(js, /import \{ language, setLanguage, t \} from '\.\/i18n\.js';/);
  assert.match(js, /setLanguage\(language\(\) === 'en' \? 'zh' : 'en'\)/);
  // 动态状态、剪贴板提示和标题都按原文 + 占位符生成，而不是拼接半句。
  for (const literal of ['控制台尚未连接', '请输入要发送的文本', '已键入 {count} 个字符', '已从远端同步 {count} 个字符', '已请求切换分辨率至 {size}', '{name} - 实例控制台']) {
    assert.ok(js.includes(literal), `console.js must use the translatable form: ${literal}`);
  }
  assert.doesNotMatch(js, /' \+ \w+(?:\.length)? \+ ' 个字符'/, 'counted messages must use a placeholder, not string concatenation');
  // 页面上所有中文文案都有英文。
  const cjk = /[\u3400-\u9fff]/;
  const texts = new Set();
  for (const m of html.matchAll(/>([^<>]+)</g)) if (cjk.test(m[1])) texts.add(m[1].trim());
  for (const m of html.matchAll(/(?:title|aria-label|placeholder)="([^"]*)"/g)) if (cjk.test(m[1])) texts.add(m[1]);
  for (const m of js.matchAll(/'([^'\n]*[\u3400-\u9fff][^'\n]*)'/g)) texts.add(m[1]);
  const missing = [...texts].filter((text) => translate(text) === text);
  assert.deepEqual(missing, [], 'console page text without an English version');
});
