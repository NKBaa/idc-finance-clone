import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import test from 'node:test';
import { once } from 'node:events';
import { createApp } from '../server.mjs';
import { createTestStore } from './test-store.mjs';
import { createStaticAssets } from '../src/static-assets.mjs';

function response() {
  return {
    headers: {},
    status: 0,
    body: undefined,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    writeHead(status, headers = {}) {
      this.status = status;
      for (const [name, value] of Object.entries(headers)) this.setHeader(name, value);
      return this;
    },
    end(body) { this.body = body; return this; },
  };
}

async function serve(assets, file, { method = 'GET', headers = {} } = {}) {
  const res = response();
  await assets.send({ method, headers }, res, file, 'text/plain');
  return res;
}

test('static assets negotiate compression, validate ETags, support HEAD and reload changed files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-static-'));
  const file = join(root, 'asset.txt');
  const original = Buffer.from('static content '.repeat(256));
  await writeFile(file, original);
  const assets = createStaticAssets({ maxEntries: 2 });
  try {
    const plain = await serve(assets, file);
    assert.equal(plain.status, 200);
    assert.equal(plain.headers['vary'], 'Accept-Encoding');
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.deepEqual(plain.body, original);

    const br = await serve(assets, file, { headers: { 'accept-encoding': 'gzip;q=0.5, br;q=0.9' } });
    assert.equal(br.headers['content-encoding'], 'br');
    assert.deepEqual(brotliDecompressSync(br.body), original);
    assert.equal(Number(br.headers['content-length']), br.body.length);

    const gzip = await serve(assets, file, { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(gzip.headers['content-encoding'], 'gzip');
    assert.deepEqual(gunzipSync(gzip.body), original);

    const cached = await serve(assets, file, { headers: { 'accept-encoding': 'br', 'if-none-match': br.headers.etag } });
    assert.equal(cached.status, 304);
    assert.equal(cached.body, undefined);

    const head = await serve(assets, file, { method: 'HEAD', headers: { 'accept-encoding': 'br' } });
    assert.equal(head.status, 200);
    assert.equal(head.body, undefined);
    assert.ok(Number(head.headers['content-length']) > 0);

    const unacceptable = await serve(assets, file, { headers: { 'accept-encoding': 'identity;q=0, gzip;q=0, br;q=0' } });
    assert.equal(unacceptable.status, 406);

    const changed = Buffer.from('updated static content '.repeat(256));
    await writeFile(file, changed);
    const updated = await serve(assets, file);
    assert.notEqual(updated.headers.etag, plain.headers.etag);
    assert.deepEqual(updated.body, changed);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('application serves shell, API docs and allowed noVNC modules over HTTP', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'idc-static-app-'));
  const app = createApp({ store: await createTestStore(), bootstrapAdmin: false });
  const server = createServer(app);
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  for (const [path, text] of [
    ['/', 'id="app"'],
    ['/app.js', 'app-router.js'], ['/app-router.js', 'async function render'], ['/app-core.js', 'export function shell'], ['/app-customer.js', 'async function ordersPage'], ['/app-admin.js', 'async function adminPage'],
    ['/style.css', ':root'], ['/admin.css', 'ops-topbar'], ['/admin-cloud.svg', '<svg'],
    ['/console.html', '实例控制台'],
    ['/console.js', '/vendor/novnc/core/rfb.js'],
    ['/api-docs.md', 'API 接口文档'],
    ['/vendor/novnc/core/rfb.js', 'class RFB'],
  ]) {
    const result = await fetch(base + path);
    assert.equal(result.status, 200, path);
    assert.match(await result.text(), new RegExp(text));
  }

  const source = await readFile(new URL('../docs/api.md', import.meta.url), 'utf8');
  const docs = await fetch(base + '/api-docs.md');
  assert.equal(await docs.text(), source);
  assert.equal((await fetch(base + '/vendor/novnc/secret.txt')).status, 404);
});
