import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { connect } from 'node:net';
import test from 'node:test';
import ssh2 from 'ssh2';
import { WebSocket, WebSocketServer } from 'ws';
import { createNodeDriver, normalizeComputeNode } from '../src/node-management.mjs';
import { readSshHostFingerprint } from '../src/node-ssh.mjs';
import { SecretVault } from '../src/vault.mjs';
import { attachVncWebSocket, VncSessionBroker } from '../src/vnc-proxy.mjs';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

test('PVE HTTPS API and console WebSocket use the node SSH forward', { timeout: 8000 }, async t => {
  const hostname = 'pve.internal.invalid';
  const endpoint = `https://${hostname}:8006`;
  const requests = [];
  // Disposable certificate and key for the local HTTPS fixture only.
  const remote = createHttpsServer({
    cert: readFileSync(new URL('./fixtures/pve-tunnel-test-cert.pem', import.meta.url)),
    key: readFileSync(new URL('./fixtures/pve-tunnel-test-key.pem', import.meta.url)),
  }, (req, res) => {
    requests.push({ path: req.url, host: req.headers.host, sni: req.socket.servername, cookie: req.headers.cookie });
    const data = req.url === '/api2/json/access/ticket' ? { ticket: 'test-ticket' } : [{ node: 'pve', status: 'online' }];
    req.resume();
    req.on('end', () => res.end(JSON.stringify({ data })));
  });
  const consoles = new WebSocketServer({ server: remote });
  let consoleRequest;
  consoles.on('connection', (socket, req) => {
    consoleRequest = req;
    socket.on('message', (data, binary) => socket.send(data, { binary }));
  });
  const targetPort = await listen(remote);
  t.after(() => {
    for (const socket of consoles.clients) socket.terminate();
    consoles.close();
    remote.close();
  });

  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } });
  const sessions = new Set();
  const forwards = [];
  const sshServer = new ssh2.Server({ hostKeys: [privateKey] }, session => {
    sessions.add(session);
    session.on('error', () => {});
    session.once('close', () => sessions.delete(session));
    session.on('authentication', ctx => {
      if (ctx.method === 'password' && ctx.username === 'pve-test' && ctx.password === 'ssh-test-password') ctx.accept();
      else ctx.reject(['password']);
    });
    session.on('tcpip', (accept, reject, { destIP, destPort }) => {
      forwards.push([destIP, destPort]);
      if (destIP !== hostname || destPort !== 8006) return reject();
      const channel = accept();
      const socket = connect(targetPort, '127.0.0.1');
      socket.on('error', () => channel.destroy());
      channel.on('error', () => socket.destroy());
      channel.once('close', () => socket.destroy());
      socket.pipe(channel).pipe(socket);
    });
  });
  const port = await listen(sshServer);
  t.after(() => {
    for (const session of sessions) session.end();
    sshServer.close();
  });
  const vault = new SecretVault('pve-ssh-test-key');
  const ssh = { enabled: true, host: '127.0.0.1', port, username: 'pve-test', hostKeyFingerprint: await readSshHostFingerprint('127.0.0.1', port) };
  const input = {
    id: 'test-node', pve: { endpoint, tlsVerify: false, proxyViaSsh: true },
    pveAuthMethod: 'password', pvePassword: 'pve-test-password', ssh, sshPassword: 'ssh-test-password',
  };
  const saved = normalizeComputeNode(input, null, { vault });
  assert.throws(() => normalizeComputeNode({ ...input, sshPassword: '' }, null, { vault }), { code: 'PVE_SSH_NOT_CONFIGURED' });
  assert.throws(() => normalizeComputeNode({ ssh: { port: port === 2222 ? 2223 : 2222 } }, saved, { vault, preview: true }), { code: 'PVE_SSH_NOT_CONFIGURED' });
  const changedEndpoint = normalizeComputeNode({ pve: { endpoint: 'https://new-pve.internal.invalid:8006' } }, saved, { vault, preview: true });
  await assert.rejects(createNodeDriver(changedEndpoint, vault).testConnection(), { code: 'PVE_NOT_CONFIGURED' });
  const wrongKey = normalizeComputeNode({ ssh: { hostKeyFingerprint: 'SHA256:AAAA' } }, saved, { vault });
  await assert.rejects(createNodeDriver(wrongKey, vault).testConnection(), { code: 'PVE_CONNECT_FAILED' });
  assert.deepEqual(forwards, []);

  const secured = normalizeComputeNode({ pve: { tlsVerify: true } }, saved, { vault });
  await assert.rejects(createNodeDriver(secured, vault).testConnection(), /self.signed|unable to verify|certificate/i);
  const preview = normalizeComputeNode({ pve: { proxyViaSsh: true } }, saved, { vault, preview: true });
  const driver = createNodeDriver(preview, vault);
  assert.equal((await driver.testConnection()).ok, true);
  assert.deepEqual(requests, [
    { path: '/api2/json/access/ticket', host: hostname + ':8006', sni: hostname, cookie: undefined },
    { path: '/api2/json/nodes', host: hostname + ':8006', sni: hostname, cookie: 'PVEAuthCookie=test-ticket' },
  ]);
  assert.deepEqual(forwards, Array.from({ length: 3 }, () => [hostname, 8006]));

  const broker = new VncSessionBroker();
  const gateway = createServer();
  attachVncWebSocket(gateway, { broker, sessionStore: { get: () => ({ userId: 7 }) } });
  const gatewayPort = await listen(gateway);
  t.after(() => gateway.close());
  const token = broker.issue({ userId: 7, instanceId: 12, driver, proxy: { node: 'pve', vmid: '101', port: 5900, ticket: 'console-ticket' } });
  const client = new WebSocket(`ws://127.0.0.1:${gatewayPort}/api/pve/ws?token=${token}`);
  t.after(() => client.terminate());
  await once(client, 'open');
  const message = once(client, 'message');
  client.send(Buffer.from('console'), { binary: true });
  assert.deepEqual(await message, [Buffer.from('console'), true]);
  assert.match(consoleRequest.url, /\/qemu\/101\/vncwebsocket\?port=5900&vncticket=console-ticket$/);
  assert.equal(consoleRequest.headers.cookie, 'PVEAuthCookie=test-ticket');
  assert.equal(consoleRequest.socket.servername, hostname);
  assert.deepEqual(forwards.at(-1), [hostname, 8006]);
  assert.equal(forwards.length, 4);
  const closed = once(client, 'close');
  client.close();
  await closed;
});
