import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { IKuaiClient } from '../src/ikuai.mjs';

// A fake iKuai that answers the WAN list for both interface versions.
async function startIkuai(mode, rows, lines = []) {
  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : null;
      requests.push({ url: req.url, method: req.method, body: parsed });
      res.setHeader('content-type', 'application/json');
      if (mode === 'v4' && req.method === 'GET' && req.url.startsWith('/api/v4.0/network/wan')) {
        return res.end(JSON.stringify({ code: 0, message: 'Success', results: { total: rows.length, data: rows } }));
      }
      if (mode === 'legacy' && req.url === '/Action/call' && parsed?.func_name === 'wan') {
        return res.end(JSON.stringify({ Result: 30000, ErrMsg: 'Success', Data: { data: rows, total: rows.length } }));
      }
      if (mode === 'legacy' && req.url === '/Action/call' && parsed?.func_name === 'monitor_iface') {
        return res.end(JSON.stringify({ Result: 30000, Data: { iface_check: lines } }));
      }
      if (mode === 'legacy' && req.url === '/Action/login') return res.end('{"Result":30000,"ErrMsg":"Success"}');
      res.end(JSON.stringify({ code: 0, message: 'Success' }));
    });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { server, requests, base: `http://127.0.0.1:${server.address().port}` };
}

const rows = [
  { interface: 'wan1', enabled: 'yes', ip_addr: '0.0.0.0', pppoe_ip_addr: '203.0.113.1/24', pppoe_gateway: '203.0.113.254', username: 'pppoe-user', password: 'pppoe-secret' },
  { interface: 'wan2', enabled: 'no', ip_addr: '198.51.100.1', gateway: '198.51.100.254', username: 'user2', password: 'secret2' },
  { interface: 'wan3', enabled: 'yes', ip_addr: '2001:db8::1', gateway: '' },
];

test('WAN interfaces are read from a legacy iKuai and line credentials are left out', async () => {
  const remote = await startIkuai('legacy', rows);
  try {
    const client = new IKuaiClient({ mode: 'legacy', baseUrl: remote.base, username: 'admin', password: 'router-password', timeoutMs: 5000 });
    const interfaces = await client.getWanInterfaces();
    assert.deepEqual(interfaces, [
      { name: 'wan1', enabled: true, address: '203.0.113.1', publicAddress: '203.0.113.1', gateway: '203.0.113.254' },
      { name: 'wan2', enabled: false, address: '198.51.100.1', publicAddress: '198.51.100.1', gateway: '198.51.100.254' },
      { name: 'wan3', enabled: true, address: '2001:db8::1', gateway: '' },
    ]);
    assert.ok(!JSON.stringify(interfaces).includes('pppoe'), 'PPPoE credentials never leave the server side');
    const wan = remote.requests.find(request => request.body?.func_name === 'wan');
    assert.equal(wan.body.action, 'show');
  } finally { remote.server.close(); }
});

test('WAN interfaces are read from an iKuai 4.0 API', async () => {
  const remote = await startIkuai('v4', [
    { interface_name: 'wan1', enabled: true, ip: '0.0.0.0', dhcp_ip_addr: '198.51.100.5', dhcp_gateway: '198.51.100.1' },
  ]);
  try {
    const client = new IKuaiClient({ mode: 'v4', baseUrl: remote.base, apiToken: 'token', timeoutMs: 5000 });
    assert.deepEqual(await client.getWanInterfaces(), [
      { name: 'wan1', enabled: true, address: '198.51.100.5', publicAddress: '198.51.100.5', gateway: '198.51.100.1' },
    ]);
    assert.ok(remote.requests.some(request => request.url.startsWith('/api/v4.0/network/wan')));
  } finally { remote.server.close(); }
});

test('legacy WAN discovery matches live addresses by interface when the configuration has no public address', async () => {
  const remote = await startIkuai('legacy', [
    { interface: 'wan1', ip_addr: '0.0.0.0' },
    { interface: 'wan2', dhcp_ip_addr: '192.168.1.8' },
    { interface: 'wan3', enabled: 'no' },
  ], [
    { interface: 'wan2', ip_addr: '198.51.100.8/24', gateway: '198.51.100.1', passwd: 'line-secret' },
    { interface: 'wan1', ip_addr: '203.0.113.7' },
    { interface: 'wan3', ip_addr: '203.0.113.30' },
    { interface: 'lan1', ip_addr: '192.168.0.1' },
  ]);
  try {
    const client = new IKuaiClient({ mode: 'legacy', baseUrl: remote.base, username: 'admin', password: 'pw', timeoutMs: 5000 });
    assert.deepEqual(await client.getWanInterfaces(), [
      { name: 'wan1', enabled: true, address: '203.0.113.7', publicAddress: '203.0.113.7', gateway: '' },
      { name: 'wan2', enabled: true, address: '198.51.100.8', publicAddress: '198.51.100.8', gateway: '198.51.100.1' },
      { name: 'wan3', enabled: false, address: '', gateway: '' },
    ]);
    assert.equal(remote.requests.find(request => request.body?.func_name === 'monitor_iface').body.param.TYPE, 'iface_check');
  } finally { remote.server.close(); }
});

test('live WAN addresses replace stale configured addresses and skip placeholder gateways', async () => {
  const remote = await startIkuai('legacy', [
    { interface: 'wan1', ip_addr: '203.0.113.7', gateway: '203.0.113.1' },
    { interface: 'wan2', ip_addr: '198.51.100.5', gateway: '198.51.100.1' },
  ], [
    { interface: 'wan1', ip_addr: '100.64.0.2', dhcp_gateway: '0.0.0.0', gateway: '100.64.0.1' },
    { interface: 'wan2', ip_addr: '198.51.100.6' },
  ]);
  try {
    const client = new IKuaiClient({ mode: 'legacy', baseUrl: remote.base, username: 'admin', password: 'pw', timeoutMs: 5000 });
    assert.deepEqual(await client.getWanInterfaces(), [
      { name: 'wan1', enabled: true, address: '100.64.0.2', gateway: '100.64.0.1' },
      { name: 'wan2', enabled: true, address: '198.51.100.6', publicAddress: '198.51.100.6', gateway: '' },
    ]);
  } finally { remote.server.close(); }
});

test('an address that is not an IP is not reported as a line address', async () => {
  const remote = await startIkuai('legacy', [
    { interface: 'wan1', enabled: 'yes', ip_addr: '::::' },
    { interface: 'wan2', enabled: 'yes', ip_addr: '100.64.0.2/24' },
  ]);
  try {
    const client = new IKuaiClient({ mode: 'legacy', baseUrl: remote.base, username: 'admin', password: 'pw', timeoutMs: 5000 });
    assert.deepEqual(await client.getWanInterfaces(), [
      { name: 'wan1', enabled: true, address: '', gateway: '' },
      { name: 'wan2', enabled: true, address: '100.64.0.2', gateway: '' },
    ]);
  } finally { remote.server.close(); }
});
