import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { IKuaiClient, sanitizeIKuaiJson } from '../src/ikuai.mjs';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(server.address().port); });
  });
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

test('bare nil is sanitized without changing quoted strings', () => {
  const raw = '{"code":0,"data":{"empty":nil,"label":"nil","nested":[nil,{"value":"a nil b"}]}}';
  assert.deepEqual(JSON.parse(sanitizeIKuaiJson(raw)), {
    code: 0,
    data: { empty: null, label: 'nil', nested: [null, { value: 'a nil b' }] },
  });
});

test('iKuai mock mode creates, lists and deletes DNAT rules', async () => {
  const client = new IKuaiClient({ mode: 'mock', baseUrl: '', interface: 'wan1', srcAddr: '', timeoutMs: 1000, tlsInsecure: false });
  const created = await client.addDnat({ interfaceName: 'wan1', lanAddr: '192.168.9.200', lanPort: 22, wanPort: 30001, protocol: 'tcp', comment: 'test' });
  assert.ok(created.id);
  const rules = await client.getDnatRules();
  assert.equal(rules.length, 1);
  assert.equal(rules[0].wanPort, '30001');
  await client.deleteDnat(created.id);
  assert.equal((await client.getDnatRules()).length, 0);
});

test('iKuai 4.0 adapter uses Bearer token and native DNAT endpoints', async (t) => {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
    res.setHeader('Content-Type', 'application/json;charset=UTF-8');
    if (req.method === 'GET' && req.url.startsWith('/api/v4.0/network/dnat/rules')) {
      res.end('{"code":0,"message":"ok","results":{"total":1,"data":[{"id":7,"tagname":"测试规则","enabled":"yes","lan_addr":"192.168.1.23","lan_port":"80","wan_port":"30000","protocol":"tcp","interface":"wan1","comment":nil,"src_addr":{"custom":[],"object":[]}}]}}');
      return;
    }
    if (req.method === 'POST' && req.url === '/api/v4.0/network/dnat/rules') { res.end('{"code":0,"message":"Success","rowid":42}'); return; }
    if (req.method === 'DELETE' && req.url === '/api/v4.0/network/dnat/rules/42') { res.end('{"code":0,"message":"Success"}'); return; }
    res.statusCode = 404;
    res.end('{"code":404,"message":"not found"}');
  });
  const port = await listen(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const client = new IKuaiClient({ mode: 'v4', baseUrl: `http://127.0.0.1:${port}`, apiToken: 'test-token', interface: 'wan1', srcAddr: '', timeoutMs: 3000, tlsInsecure: false });
  assert.equal(client.configured, true);
  const rules = await client.getDnatRules();
  assert.equal(rules.length, 1);
  assert.equal(rules[0].id, 7);
  assert.equal(rules[0].srcAddr, '');
  assert.equal(requests[0].auth, 'Bearer test-token');
  const created = await client.addDnat({ interfaceName: 'wan1', srcAddr: '', lanAddr: '192.168.1.23', lanPort: 8080, wanPort: 30001, protocol: 'tcp+udp', comment: 'test' });
  assert.equal(created.id, 42);
  assert.equal(JSON.parse(requests.find(item => item.method === 'POST').body).protocol, 'tcp+udp');
  await client.deleteDnat(42);
  assert.ok(requests.some((item) => item.method === 'DELETE' && item.url.endsWith('/42')));
});

test('iKuai keeps both custom and object source restrictions when reading DNAT rules', async t => {
  const server = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ code: 0, results: { total: 2, data: [
      { id: 1, src_addr: { custom: ['192.0.2.1'], object: ['trusted-clients'] } },
      { id: 2, src_addr: { custom: [], object: ['office'] } },
    ] } }));
  });
  const port = await listen(server);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const client = new IKuaiClient({ mode: 'v4', baseUrl: `http://127.0.0.1:${port}`, apiToken: 'test-token', timeoutMs: 3000 });
  assert.deepEqual((await client.getDnatRules()).map(rule => rule.srcAddr), ['192.0.2.1,trusted-clients', 'office']);
});
