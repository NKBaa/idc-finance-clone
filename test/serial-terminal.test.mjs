import assert from 'node:assert/strict';
import { appSource } from './app-source.mjs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { createApp } from '../server.mjs';
import { attachVncWebSocket, VncSessionBroker } from '../src/vnc-proxy.mjs';
import { PveClient } from '../src/compute/pve-client.mjs';
import { PveDriver } from '../src/compute/pve-driver.mjs';
import { addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';
import { runJobs } from '../src/jobs.mjs';

async function call(base, path, options = {}, state = {}) {
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

async function provision(server, store, app, directPve) {
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = {}, customer = {};
  await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
  const product = await call(base, '/admin/products', { method: 'POST', body: { name: 'Serial VM', kind: 'cloud', region: 'HK', family: 'General', monthlyPrice: 1000, stock: 1, cpu: 1, memory: 1, disk: 10, bandwidth: 10, traffic: 100, maxNatRules: 10, maxSnapshots: 5, maxBackups: 3, images: ['Ubuntu'], active: true } }, admin);
  assert.equal(product.response.status, 200, JSON.stringify(product.data.error));
  await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
  const users = await call(base, '/admin/users', {}, admin);
  const customerId = users.data.data.find((row) => row.email === 'user@example.test').id;
  await call(base, `/admin/users/${customerId}/credit`, { method: 'POST', body: { amount: 1000, note: 'test', requestId: 'serial-credit-1234' } }, admin);
  const order = await call(base, '/orders', { method: 'POST', body: { productId: product.data.data.id, months: 1, quantity: 1, image: 'Ubuntu', requestId: 'serial-order-1234' } }, customer);
  await call(base, `/admin/orders/${order.data.data.id}/pve-provision`, { method: 'POST', body: { importFrom: '/tmp/ubuntu.img' } }, admin);
  await runJobs(store, app.jobHandlers);
  return { base, admin, customer, instance: (await call(base, '/instances', {}, customer)).data.data[0] };
}

test('the serial proxy authenticates with the PVE ticket and translates data and size frames', { timeout: 5000 }, async () => {
  const fakeClient = Object.assign(Object.create(PveClient.prototype), {
    createTermProxy: async () => ({ port: '5901', user: 'user@pam!token', ticket: 'PVEVNC:term' }),
    websocketInfo: PveClient.prototype.websocketInfo,
  });
  Object.defineProperty(fakeClient, 'endpoint', { value: 'https://192.0.2.1:8006', configurable: true });
  Object.defineProperty(fakeClient, 'tlsVerify', { value: true, configurable: true });
  Object.defineProperty(fakeClient, 'apiToken', { value: 'user@pam!token=secret', configurable: true });
  const driver = new PveDriver({ client: fakeClient, nodeName: 'pve' });
  const proxy = await driver.serial(101);
  assert.equal(proxy.node, 'pve');
  assert.equal(proxy.vmid, '101');
  const info = driver.websocketInfo(proxy);
  assert.match(info.url, /^wss:\/\/192\.0\.2\.1:8006\/api2\/json\/nodes\/pve\/qemu\/101\/vncwebsocket\?port=5901&vncticket=/);
  assert.ok(!info.url.includes('PVEVNC:term'), 'the ticket is percent-encoded');
  assert.equal(info.options.headers.Authorization, 'PVEAPIToken=user@pam!token=secret');
  Object.defineProperty(fakeClient, 'apiToken', { value: '', configurable: true });
  Object.defineProperty(fakeClient, 'ticket', { value: 'login-ticket' });
  assert.equal(driver.websocketInfo(proxy).options.headers.Cookie, 'PVEAuthCookie=login-ticket');

  const upstreamServer = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(upstreamServer, 'listening');
  const received = [];
  let upstreamReady;
  const framed = new Promise(resolve => { upstreamReady = resolve; });
  upstreamServer.on('connection', socket => {
    socket.on('message', data => {
      received.push(data.toString());
      if (received.length === 1 && received[0] === 'user@pam!token:PVEVNC:term\n') {
        socket.send(Buffer.from('O'));
        socket.send(Buffer.from('K串口登录提示 login:'));
      }
      if (received.length === 3) upstreamReady();
    });
  });
  const broker = new VncSessionBroker();
  const token = broker.issue({ userId: 7, instanceId: 1, driver: { websocketInfo: () => ({ url: `ws://127.0.0.1:${upstreamServer.address().port}`, options: {} }) }, proxy, serial: true });
  const http = createServer();
  const tunnel = attachVncWebSocket(http, { broker, sessionStore: { get: async () => ({ userId: 7 }) } });
  http.listen(0, '127.0.0.1'); await once(http, 'listening');
  let client;
  try {
    client = new WebSocket(`ws://127.0.0.1:${http.address().port}/api/pve/ws?token=${token}`);
    client.binaryType = 'arraybuffer';
    const messages = [];
    client.on('message', (data, isBinary) => {
      messages.push([Buffer.from(data).toString('utf8'), isBinary]);
      if (!isBinary && data.toString() === 'ready') {
        client.send('100:32');
        client.send(new TextEncoder().encode('中文\r\n'));
      }
    });
    await framed;
    assert.deepEqual(messages, [['ready', false], ['串口登录提示 login:', true]]);
    assert.deepEqual(received, ['user@pam!token:PVEVNC:term\n', '1:100:32:', '0:8:中文\r\n']);
    assert.equal(broker.consume(token, 7), null, 'the token is single use');
    client.close();
  } finally {
    client.close?.();
    tunnel.close();
    http.close();
    upstreamServer.close();
  }
});

test('customers get a one-time serial terminal ticket for their own instance', async () => {
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  store.write(db => addUser(db, { email: 'other@example.test', name: 'Other', password: 'other-password-123' }));
  let vmDescription;
  let consoleConfig = { serial0: 'socket', vga: 'std', ostype: 'l26' };
  const directPve = {
    nodeName: 'pve',
    nextVmId: async () => '200',
    create: async (options) => {
      vmDescription = `idc-instance:${options.vmIdentity}`;
      return { vmid: options.vmid, name: options.name };
    },
    config: async () => ({ description: vmDescription, ...consoleConfig }),
    start: async () => ({}),
    vnc: async () => ({ port: 5900, ticket: 'ticket' }),
    serial: async () => ({ port: 5901, ticket: 'serial-ticket' }),
  };
  const broker = new VncSessionBroker();
  const app = createApp({ store, directPve, vncBroker: broker, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const { base, admin, customer, instance } = await provision(server, store, app, directPve);
    const detail = await call(base, `/instances/${instance.id}`, {}, customer);
    assert.equal(detail.response.status, 200);
    assert.equal(detail.data.data.capabilities.serial, true);
    assert.equal(detail.data.data.capabilities.console, true);
    const result = await call(base, `/instances/${instance.id}/serial`, { method: 'POST', body: {} }, customer);
    assert.equal(result.response.status, 200);
    assert.match(result.data.data.wsUrl, /^\/api\/pve\/ws\?token=/);
    assert.equal(result.data.data.expiresIn, 60);
    assert.equal(result.data.data.password, undefined, 'a serial ticket is not a password');
    assert.equal(broker.get(result.data.data.token).serial, true);
    const proxy = broker.get(result.data.data.token).proxy;
    assert.deepEqual({ port: proxy.port, ticket: proxy.ticket }, { port: 5901, ticket: 'serial-ticket' });

    const other = {};
    await call(base, '/login', { method: 'POST', body: { email: 'other@example.test', password: 'other-password-123' } }, other);
    assert.equal((await call(base, `/instances/${instance.id}/serial`, { method: 'POST', body: {} }, other)).response.status, 404);

    for (const [description, config, serial] of [
      ['no socket', { vga: 'std' }, false],
      ['physical serial port', { serial0: '/dev/ttyS0', vga: 'std' }, false],
      ['alternate socket', { serial2: 'socket', vga: 'std' }, true],
      ['serial display', { serial1: 'socket', vga: 'type=serial1' }, true],
      ['missing display socket', { serial0: 'socket', vga: 'serial1' }, false],
      ['Windows guest', { serial0: 'socket', vga: 'std', ostype: 'win11' }, false],
    ]) {
      consoleConfig = config;
      const { data } = await call(base, `/instances/${instance.id}`, {}, customer);
      assert.equal(data.data.capabilities.serial, serial, description);
      assert.equal(data.data.capabilities.console, true, description);
      const vmid = store.read().instances.find(row => row.id === instance.id).pve.vmid;
      const vm = await call(base, `/admin/pve/vms/direct/${vmid}`, {}, admin);
      assert.equal(vm.response.status, 200, JSON.stringify(vm.data));
      assert.equal(vm.data.data.capabilities.serial, serial, description);
    }

    consoleConfig = { serial0: 'socket', vga: 'std', ostype: 'l26' };
    // 节点报告实例没有串口时，返回可读的错误而不是原始报错。
    directPve.serial = async () => { throw new Error("No serial0 configured"); };
    const missing = await call(base, `/instances/${instance.id}/serial`, { method: 'POST', body: {} }, customer);
    assert.equal(missing.response.status, 409);
    assert.equal(missing.data.error.code, 'INSTANCE_SERIAL_UNAVAILABLE');
  } finally {
    server.close();
  }
});

test('the terminal page and its components are served from the project itself', async () => {
  const store = await createTestStore();
  const app = createApp({ store, bootstrapAdmin: false });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const script = await fetch(base + '/vendor/xterm/xterm.js');
    assert.equal(script.status, 200);
    assert.match(script.headers.get('content-type'), /javascript/);
    assert.match(await script.text(), /Terminal/);
    assert.equal((await fetch(base + '/vendor/xterm/xterm.css')).status, 200);
    assert.equal((await fetch(base + '/vendor/xterm/addon-fit.js')).status, 200);
    // 未知路径统一返回单页应用的首页；这里确认的是没有读出其他文件。
    const isShell = async (path) => /text\/html/.test((await fetch(base + path)).headers.get('content-type') || '');
    assert.ok(await isShell('/vendor/xterm/xterm.js.map'), 'only the three needed files are exposed');
    assert.ok(await isShell('/vendor/xterm/../../package.json'));
    const html = await (await fetch(base + '/terminal.html')).text();
    assert.match(html, /\/vendor\/xterm\/xterm\.js/);
    assert.match(html, /\/terminal\.js/);
    // 页面跟随已保存的语言，并提供切换入口；终端屏幕不参与翻译。
    assert.match(html, /\/i18n\.js/);
    assert.match(html, /id="btn-language"[^>]*data-lang-toggle/);
    assert.match(html, /id="terminal"[^>]*data-i18n-skip/);
  } finally {
    server.close();
  }
  const js = await readFile(new URL('../public/terminal.js', import.meta.url), 'utf8');
  assert.match(js, /\/serial'/);
  assert.match(js, /binaryType = 'arraybuffer'/);
  assert.match(js, /setStatus\('已连接'\)/);
  assert.doesNotMatch(js, /term\.writeln\(t\('正在连接串口终端…'\)\)/, 'the live connection state belongs in the header, not a permanent terminal line');
  assert.doesNotMatch(js, /https?:\/\//, 'the page must not load anything from another origin');
  assert.match(js, /setLanguage\(language\(\) === 'en' \? 'zh' : 'en'\)/, 'the language button toggles the interface language');
  const appJs = appSource;
  assert.match(appJs, /openSerialTerminal\(\{ instance: id \}\)/);
});
