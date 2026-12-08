import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { SqliteAdapter } from '../src/db/sqlite.mjs';
import { createDatabaseStateStore } from '../src/db/state-store.mjs';
import { enqueueEmail } from '../src/email-outbox.mjs';
import { addRow, addUser } from '../src/store.mjs';

test('log cleanup verifies permissions and exact preview, and preserves active records and email deduplication', async t => {
  const db = new SqliteAdapter(':memory:');
  const store = await createDatabaseStateStore({ db });
  const old = new Date(Date.now() - 40 * 86400000).toISOString();
  const recent = new Date().toISOString();
  const email = { enabled: true, configured: false };
  const ids = store.write(state => {
    addUser(state, { email: 'admin@cleanup.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    const owner = addUser(state, { email: 'customer@cleanup.test', name: 'Customer', password: 'customer-password-123' });
    owner.emailVerifiedAt = old;
    state.computeNodes.push({ id: 'node-a', name: 'Node A' }, { id: 'node-b', name: 'Node B' });
    const job = (type, status, attrs = {}) => addRow(state, 'asyncJobs', { type, status, createdAt: old, updatedAt: old, ...attrs }).id;
    const forNode = (type, status, targetId = 'node-a', attrs = {}) => job(type, status, { targetType: 'node', targetId, ...attrs });
    const order = addRow(state, 'orders', { status: 'pending' });
    const backup = addRow(state, 'instanceBackups', { status: 'failed', transferState: { uploadedBytes: 2048 } });
    const sentEmail = enqueueEmail(state, email, { type: 'ticket_reply', eventId: 'ticket:2', userId: owner.id });
    Object.assign(sentEmail, { status: 'sent', createdAt: old, updatedAt: old, sentAt: old });
    const emailJob = (status, attrs = {}) => addRow(state, 'emailOutbox', { status, createdAt: old, updatedAt: old, ...attrs }).id;
    return {
      nodeDownload: forNode('node_image_download', 'completed'),
      changed: forNode('node_template_import', 'failed'),
      pending: forNode('node_component_install', 'pending'),
      running: forNode('node_image_download', 'running'),
      newDownload: forNode('node_image_download', 'completed', 'node-a', { updatedAt: recent }),
      otherNode: forNode('node_template_import', 'completed', 'node-b'),
      maintenance: forNode('node_maintenance', 'cancelled'),
      snapshot: job('snapshot_create', 'completed'),
      unresolvedBackup: job('backup_upload', 'failed', { targetType: 'backup', targetId: String(backup.id) }),
      unresolvedDelivery: job('provision_instance', 'failed', { targetType: 'order', targetId: String(order.id) }),
      delivery: job('provision_upstream_order', 'completed'),
      system: job('traffic_collect', 'completed'),
      otherTask: job('custom_task', 'failed'),
      lifecycle: addRow(state, 'logs', { source: 'lifecycle', createdAt: old }).id,
      audit: addRow(state, 'logs', { source: 'epay', createdAt: old }).id,
      transaction: addRow(state, 'transactions', { amount: 100 }).id,
      sent: sentEmail.id,
      failedEmail: emailJob('failed'),
      queued: emailJob('queued'),
      uncertain: emailJob('uncertain'),
      recentTest: emailJob('sent', { type: 'smtp_test', createdAt: recent, updatedAt: recent }),
      owner: owner.id,
    };
  });
  const server = createServer(createApp({ store, email, epay: { options: { enabled: false } } }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await store.close();
  });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const path = '/admin/log-cleanup';
  async function request(route, { cookie, csrf } = {}, body, status = 200) {
    const response = await fetch(base + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(cookie && { cookie }), ...(csrf && { 'x-csrf-token': csrf }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      body: JSON.stringify(body),
    });
    const json = await response.json();
    assert.equal(response.status, status, JSON.stringify(json));
    return { ...json, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  async function login(account, password) {
    const result = await request('/login', {}, { account, password });
    return { cookie: result.cookie, csrf: result.data.csrf };
  }
  const admin = await login('admin@cleanup.test', 'admin-password-123');
  const customer = await login('customer@cleanup.test', 'customer-password-123');
  await request(path, {}, undefined, 401);
  await request(path, customer, undefined, 403);
  assert.equal((await request(path, { cookie: admin.cookie }, {}, 403)).error.code, 'CSRF_REQUIRED');
  for (const filter of ['?keepDays=', '?keepDays=-1', '?includeFailed=1']) await request(path + filter, admin, undefined, 400);
  await request(path + '?nodeId=missing', admin, undefined, 404);

  const preview = async (query = '') => (await request(path + query, admin)).data;
  const category = (result, id) => result.categories.find(row => row.id === id);
  const confirm = (result, id) => {
    const { keepDays, nodeId, includeFailed, before } = result;
    return { keepDays, nodeId, includeFailed, before, category: id, revision: category(result, id)?.revision, confirm: true };
  };
  const scoped = await preview('?keepDays=30&nodeId=node-a&includeFailed=true');
  assert.equal(category(scoped, 'node-downloads').count, 2);
  assert.equal(category(scoped, 'node-maintenance').count, 1);
  assert.equal(category(scoped, 'lifecycle').scopeBlocked, true);
  await request(path, admin, confirm(scoped, 'lifecycle'), 400);
  const payload = confirm(scoped, 'node-downloads');
  await request(path, admin, { ...payload, confirm: false }, 400);
  await request(path, admin, { ...payload, category: 'audit' }, 400);
  await request(path, admin, { ...payload, before: payload.before - 3600000 }, 409);
  await request(path, admin, { ...payload, nodeId: 'node-b' }, 409);
  store.write(state => { state.asyncJobs.find(row => row.id === ids.changed).status = 'pending'; });
  assert.equal((await request(path, admin, payload, 409)).error.code, 'LOG_CLEANUP_CHANGED');
  assert.deepEqual((await request(path, admin, confirm(await preview('?nodeId=node-a'), 'node-downloads'))).data, { deleted: 1 });

  for (const id of ['node-maintenance', 'instance-tasks', 'delivery-tasks', 'system-tasks', 'other-tasks', 'lifecycle', 'email']) {
    const current = await preview(id === 'email' ? '' : '?includeFailed=true');
    assert.equal(category(current, id).count, 1, id);
    assert.deepEqual((await request(path, admin, confirm(current, id))).data, { deleted: 1 }, id);
  }
  assert.equal(category(await preview('?keepDays=0&includeFailed=true'), 'email').count, 1);
  const current = await preview('?includeFailed=true');
  assert.equal(category(current, 'email').count, 1);
  await request(path, admin, confirm(current, 'email'));
  assert.deepEqual((await request(path, admin, confirm(await preview(), 'email'))).data, { deleted: 0 });
  const saved = JSON.parse((await db.get('SELECT payload FROM state_documents WHERE id = 1')).payload);
  assert.deepEqual(saved.asyncJobs.map(row => row.id).sort(), [
    ids.changed, ids.pending, ids.running, ids.newDownload, ids.otherNode, ids.unresolvedBackup, ids.unresolvedDelivery,
  ].sort());
  assert.deepEqual(saved.emailOutbox.map(row => row.id).sort(), [ids.queued, ids.uncertain, ids.recentTest].sort());
  assert.equal(saved.instanceBackups[0].transferState.uploadedBytes, 2048);
  assert.equal(saved.transactions[0].id, ids.transaction);
  assert.equal(saved.logs.some(row => row.id === ids.audit), true);
  assert.equal(saved.logs.some(row => row.id === ids.lifecycle), false);
  const audits = saved.logs.filter(row => row.source === 'log-cleanup');
  assert.equal(audits.length, 9);
  assert.equal(audits.find(row => row.meta.category === 'node-downloads').meta.nodeId, 'node-a');
  assert.equal(enqueueEmail(saved, email, { type: 'ticket_reply', eventId: 'ticket:2', userId: ids.owner }), undefined);
  assert.equal(saved.emailOutbox.length, 3);
});

test('admin navigation exposes only the central task history cleanup controls', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /if \(section === 'log-cleanup'\) return adminLogCleanupPage\(section\)/);
  assert.match(app, /data-log-cleanup-category/);
  assert.doesNotMatch(app, /data-clear-node-jobs/);
});
