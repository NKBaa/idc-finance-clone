import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { addUser, now } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';

async function call(base, path, options = {}, state = {}) {
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

test('ticket SLA, assignment and internal notes stay admin-only', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-tickets-'));
  const store = await createTestStore();
  store.write(db => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    const user = addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' });
    user.emailVerifiedAt = now();
  });
  const email = { enabled: true, configured: false, operatorAddresses: [] };
  const app = createApp({ store, pve: {}, epay: { options: { enabled: false } }, email });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, customer = {};
    const adminLogin = await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const adminId = adminLogin.data.data.user.id;
    await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    const created = await call(base, '/tickets', { method: 'POST', body: { title: '网络异常', category: '技术支持', content: '无法连接', priority: 'high' } }, customer);
    assert.equal(created.response.status, 200);
    const ticket = created.data.data;
    assert.equal(ticket.priority, 'high');
    const slaHours = (Date.parse(ticket.slaDueAt) - Date.parse(ticket.createdAt)) / 3600000;
    assert.ok(slaHours > 1.9 && slaHours < 2.1);

    const assigned = await call(base, `/admin/tickets/${ticket.id}`, { method: 'PATCH', body: { priority: 'urgent', assignedTo: adminId } }, admin);
    assert.equal(assigned.data.data.priority, 'urgent');
    assert.equal(assigned.data.data.assignedTo, adminId);

    const internal = await call(base, `/admin/tickets/${ticket.id}/replies`, { method: 'POST', body: { content: '仅内部排查记录', internal: true } }, admin);
    assert.equal(internal.data.data.messages.at(-1).internal, true);
    assert.equal(store.read().emailOutbox.filter(row => row.type === 'ticket_reply').length, 0);

    const customerDetail = await call(base, `/tickets/${ticket.id}`, {}, customer);
    assert.equal(customerDetail.data.data.messages.some(message => message.content === '仅内部排查记录'), false);
    const customerList = await call(base, '/tickets', {}, customer);
    assert.equal(customerList.data.data[0].messages.some(message => message.internal), false);

    await call(base, `/admin/tickets/${ticket.id}/replies`, { method: 'POST', body: { content: '请补充截图' } }, admin);
    assert.equal(store.read().emailOutbox.filter(row => row.type === 'ticket_reply').length, 1);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
