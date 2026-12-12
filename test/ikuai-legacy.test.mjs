import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { IKuaiClient } from '../src/ikuai.mjs';

test('legacy iKuai adapter accepts results.data and emits v4-compatible DNAT fields', async () => {
  let rules = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('content-type', 'application/json');
    if (req.url === '/Action/login') return res.end(JSON.stringify({ Result: 10000, ErrMsg: 'Success' }));
    if (req.url === '/Action/call') {
      const request = JSON.parse(body);
      if (request.func_name === 'dnat' && request.action === 'show') return res.end(JSON.stringify({ code: 0, results: { data: rules, total: rules.length } }));
      if (request.func_name === 'dnat' && request.action === 'add') {
        assert.ok(request.param.tagname.length <= 15);
        assert.deepEqual(request.param.src_addr, { custom: [], object: [] });
        assert.equal(request.param.protocol, 'tcp+udp');
        const row = { id: 9, tagname: request.param.tagname, comment: request.param.comment, interface: request.param.interface, src_addr: request.param.src_addr, lan_addr: request.param.lan_addr, lan_port: request.param.lan_port, wan_port: request.param.wan_port, protocol: request.param.protocol, enabled: 'yes' };
        rules = [row];
        return res.end(JSON.stringify({ code: 0, rowid: 9 }));
      }
      if (request.func_name === 'dnat' && request.action === 'del') {
        rules = [];
        return res.end(JSON.stringify({ code: 0 }));
      }
    }
    res.statusCode = 404; res.end('{}');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const client = new IKuaiClient({ mode: 'legacy', baseUrl: `http://127.0.0.1:${server.address().port}`, username: 'admin', password: 'password', interface: 'wan1', timeoutMs: 3000 });
    const created = await client.addDnat({ interfaceName: 'wan1', srcAddr: '', lanAddr: '192.168.9.240', lanPort: 22, wanPort: 22999, protocol: 'tcp+udp', comment: 'IDC-E2E-LONG-COMMENT' });
    assert.equal(created.id, 9);
    const listed = await client.getDnatRules();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].wanPort, '22999');
    assert.equal(listed[0].protocol, 'tcp+udp');
    await client.deleteDnat(created.id);
    assert.equal((await client.getDnatRules()).length, 0);
  } finally { server.close(); }
});
