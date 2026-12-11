import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.mjs';
import { createTestStore } from './test-store.mjs';
import { addUser } from '../src/store.mjs';
import { SecretVault } from '../src/vault.mjs';
import { readSshHostFingerprint } from '../src/node-ssh.mjs';
import { createIkuaiClient } from '../src/node-management.mjs';
import ssh2 from 'ssh2';

// One fake iKuai per mode, reached by the app through a real HTTP request.
async function startIkuai(mode) {
  const rows = [{ interface: 'wan1', enabled: 'yes', ip_addr: '203.0.113.1', username: 'pppoe-user', password: 'line-secret' }];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : null;
      res.setHeader('content-type', 'application/json');
      if (req.url === '/Action/login') return res.end('{"Result":30000,"ErrMsg":"Success"}');
      if (parsed?.func_name === 'wan') return res.end(JSON.stringify({ Result: 30000, ErrMsg: 'Success', Data: { data: rows, total: rows.length } }));
      if (parsed?.func_name === 'monitor_iface') return res.end(JSON.stringify({ Result: 30000, Data: { iface_check: [{ interface: 'wan1', ip_addr: '203.0.113.2' }] } }));
      if (mode === 'v4' && req.url.startsWith('/api/v4.0/network/wan')) return res.end(JSON.stringify({ code: 0, message: 'Success', results: { total: rows.length, data: rows } }));
      res.end('{"code":0,"message":"Success"}');
    });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { server, port: server.address().port };
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'idc-ikuai-wan-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const vault = new SecretVault('ikuai-route-vault-key');
  const app = createApp({ store, vault, secureCookie: false, bootstrapAdmin: false, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { root, store, vault, server };
}

test('the admin can read WAN interfaces with the details typed into the node wizard', async () => {
  const remote = await startIkuai('legacy');
  const env = await setup();
  try {
    const base = `http://127.0.0.1:${env.server.address().port}/api/v1`;
    let cookie = '', csrf = '';
    const call = async (method, path, body) => {
      const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(csrf ? { 'x-csrf-token': csrf } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      const data = await response.json();
      const setCookie = response.headers.get('set-cookie'); if (setCookie) cookie = setCookie.split(';')[0];
      if (data.data?.csrf) csrf = data.data.csrf;
      return { status: response.status, data };
    };
    await call('POST', '/login', { email: 'admin@example.test', password: 'admin-password-123' });

    // The address may be typed without a scheme; the line's account and password never reach the browser.
    const ok = await call('POST', '/admin/compute-nodes/ikuai/wan-interfaces', { endpoint: `127.0.0.1:${remote.port}`, authMethod: 'password', username: 'admin', password: 'router-password' });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.data.data, { interfaces: [{ name: 'wan1', enabled: true, address: '203.0.113.2', publicAddress: '203.0.113.2', gateway: '' }] });
    assert.ok(!JSON.stringify(ok.data).includes('line-secret'));

    // Each version asks for its own login details before contacting the router.
    const cases = [
      [{ endpoint: `127.0.0.1:${remote.port}`, authMethod: 'password', password: '' }, '请先填写爱快登录密码'],
      [{ endpoint: `127.0.0.1:${remote.port}`, authMethod: 'token', password: '' }, '请先填写爱快 API Token'],
      [{ endpoint: `127.0.0.1:${remote.port}`, authMethod: 'mock', password: 'x' }, '模拟模式不连接真实爱快，无需获取 WAN 口'],
      [{ endpoint: `127.0.0.1:${remote.port}`, password: 'x' }, '请选择爱快的认证方式'],
      [{ authMethod: 'password', password: 'x', endpoint: '' }, '请先填写爱快地址'],
      [{ authMethod: 'password', password: 'x', endpoint: 'ftp://router' }, '爱快地址格式不正确'],
    ];
    for (const [body, message] of cases) {
      const result = await call('POST', '/admin/compute-nodes/ikuai/wan-interfaces', body);
      assert.equal(result.status, 400, JSON.stringify(body));
      assert.equal(result.data.error.message, message);
    }
  } finally { remote.server.close(); env.server.close(); await rm(env.root, { recursive: true, force: true }); }
});

test('WAN discovery and the saved iKuai client send requests through the configured PVE SSH host', async () => {
  const remote = await startIkuai('legacy');
  const env = await setup();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } });
  const forwards = [];
  const sessions = new Set();
  const ssh = new ssh2.Server({ hostKeys: [privateKey] }, session => {
    sessions.add(session);
    session.on('error', () => {});
    session.once('close', () => sessions.delete(session));
    session.on('authentication', context => {
      if (context.method === 'password' && context.username === 'pve-test' && context.password === 'ssh-password') context.accept();
      else context.reject(['password']);
    });
    session.on('tcpip', (accept, reject, request) => {
      forwards.push([request.destIP, request.destPort]);
      if (request.destIP !== 'ikuai.internal.invalid' || request.destPort !== 8080) return reject();
      const channel = accept();
      const socket = connect(remote.port, '127.0.0.1');
      socket.on('error', () => channel.destroy());
      channel.on('error', () => socket.destroy());
      channel.once('close', () => socket.destroy());
      socket.pipe(channel).pipe(socket);
    });
  });
  ssh.listen(0, '127.0.0.1');
  await once(ssh, 'listening');
  try {
    const port = ssh.address().port;
    const fingerprint = await readSshHostFingerprint('127.0.0.1', port);
    const endpoint = 'http://ikuai.internal.invalid:8080';
    const sshConfig = { enabled: true, host: '127.0.0.1', port, username: 'pve-test', hostKeyFingerprint: fingerprint };
    const body = { endpoint, authMethod: 'password', password: 'router-password', proxyViaSsh: true, ssh: sshConfig, sshAuth: { password: 'ssh-password' } };
    const base = `http://127.0.0.1:${env.server.address().port}/api/v1`;
    const login = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@example.test', password: 'admin-password-123' }) });
    const { data } = await login.json();
    const headers = { 'content-type': 'application/json', cookie: login.headers.get('set-cookie').split(';')[0], 'x-csrf-token': data.csrf };
    const post = (path, values) => fetch(base + path, { method: 'POST', headers, body: JSON.stringify(values) });
    const probe = '/admin/compute-nodes/ikuai/wan-interfaces';
    const wrongKey = await post(probe, { ...body, ssh: { ...sshConfig, hostKeyFingerprint: 'SHA256:AAAA' } });
    assert.equal(wrongKey.status, 502);
    assert.deepEqual(forwards, []);
    const preview = await post(probe, body);
    const previewBody = await preview.json();
    assert.equal(preview.status, 200, JSON.stringify(previewBody));
    assert.equal(previewBody.data.interfaces[0].name, 'wan1');
    assert.equal(previewBody.data.interfaces[0].publicAddress, '203.0.113.2');
    const saved = await post('/admin/compute-nodes', {
      id: 'ssh-proxy', name: 'SSH Proxy', ikuai: { endpoint, proxyViaSsh: true }, ikuaiAuthMethod: 'password', ikuaiPassword: 'router-password',
      ssh: sshConfig, sshAuth: body.sshAuth,
    });
    assert.equal(saved.status, 200, await saved.text());
    const withoutSecrets = await post(probe, { nodeId: 'ssh-proxy', endpoint, authMethod: 'password' });
    assert.equal(withoutSecrets.status, 200, await withoutSecrets.text());
    const node = env.store.read().computeNodes.find(row => row.id === 'ssh-proxy');
    const router = createIkuaiClient(node, env.vault);
    assert.equal((await router.getWanInterfaces())[0].name, 'wan1');
    assert.deepEqual(forwards, Array.from({ length: 9 }, () => ['ikuai.internal.invalid', 8080]));
    const refused = await post(probe, { ...body, endpoint: 'http://unreachable.internal.invalid:8080' });
    assert.equal(refused.status, 502);
    assert.equal((await refused.json()).error.code, 'IKUAI_SSH_FORWARD_FAILED');
  } finally {
    for (const session of sessions) session.end();
    ssh.close();
    remote.server.close();
    env.server.close();
    await rm(env.root, { recursive: true, force: true });
  }
});
