import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';

test('nav counts report pending work per role for the sidebar badges', async t => {
  const store = await createTestStore();
  let customerId, otherId;
  store.write(db => {
    const admin = addUser(db, { email: 'admin@example.test', name: 'Admin', username: 'admin', password: 'admin-password-123', role: 'admin' });
    admin.emailVerifiedAt = new Date().toISOString();
    const customer = addUser(db, { email: 'alice@example.test', name: 'Alice', username: 'alice', password: 'correct-password-123' });
    customer.emailVerifiedAt = new Date().toISOString(); customerId = customer.id;
    const other = addUser(db, { email: 'bob@example.test', name: 'Bob', username: 'bob', password: 'correct-password-123' });
    other.emailVerifiedAt = new Date().toISOString(); otherId = other.id;
    other.realnameStatus = 'pending';
    // 客户：1 笔待支付订单、1 个未关闭工单、1 笔待审提现；另一客户各有自己的记录。
    addRow(db, 'orders', { userId: customerId, type: '新订单', status: 'unpaid', months: 1, quantity: 1, total: 100, payment: '钱包', instanceIds: [] });
    addRow(db, 'orders', { userId: customerId, type: '新订单', status: 'fulfilled', months: 1, quantity: 1, total: 100, payment: '钱包', instanceIds: [] });
    addRow(db, 'orders', { userId: otherId, type: '新订单', status: 'pending', months: 1, quantity: 1, total: 100, payment: '钱包', instanceIds: [] });
    addRow(db, 'tickets', { userId: customerId, title: 'Help', category: '技术支持', priority: 'normal', status: 'open', messages: [] });
    addRow(db, 'tickets', { userId: otherId, title: 'Closed', category: '技术支持', priority: 'normal', status: 'closed', messages: [] });
    addRow(db, 'withdrawals', { userId: customerId, amount: 500, destination: '支付宝', status: 'pending' });
    addRow(db, 'withdrawals', { userId: otherId, amount: 500, destination: '支付宝', status: 'approved' });
    addRow(db, 'ipChanges', { userId: customerId, instanceId: 1, status: 'pending' });
  });
  const app = createApp({ store, bootstrapAdmin: false });
  const server = createServer(app);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const signIn = async (account, password) => {
    const response = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account, password }) });
    return response.headers.get('set-cookie').split(';')[0];
  };
  const counts = async cookie => (await (await fetch(base + '/nav-counts', { headers: { cookie } })).json()).data;

  const alice = await counts(await signIn('alice', 'correct-password-123'));
  assert.deepEqual(alice, { orders: 1, tickets: 1, withdrawals: 1, ipChanges: 1 }, 'customers only see their own pending work');
  const admin = await counts(await signIn('admin', 'admin-password-123'));
  assert.deepEqual(admin, { orders: 1, tickets: 1, withdrawals: 1, ipChanges: 1, realnames: 1 }, 'admins see platform-wide pending work');
  assert.equal((await fetch(base + '/nav-counts')).status, 401, 'the endpoint requires a session');
});
