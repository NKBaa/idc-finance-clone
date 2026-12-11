import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { createEmailWorker, enqueueEmail } from '../src/email-outbox.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { createTestStore, openTestDatabaseStore } from './test-store.mjs';

test('verified email preferences and transactional notifications cover support, credit, delivery and failure', async t => {
  const store = await createTestStore();
  store.write(db => {
    addUser(db, { email:'operator@example.test', username:'operator', name:'运营', password:'operator-password-123', role:'admin' });
    addUser(db, { email:'customer@example.test', username:'customer', name:'客户', password:'customer-password-123' });
  });
  const sent = [];
  let sendFailure = null;
  const email = {
    enabled:true, configured:true, operatorAddresses:['ops@example.test'],
    async send(message) { if (sendFailure) throw sendFailure; sent.push(message); }
  };
  const app = createApp({ store, email, epay:{ options:{ enabled:false } } });
  const server = createServer(app);
  server.listen(0, '127.0.0.1'); await once(server,'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  async function request(path, state={}, { method='GET', body, expected=200, csrf=true }={}) {
    const headers = {};
    if (state.cookie) headers.cookie = state.cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (csrf && state.csrf && method !== 'GET') headers['x-csrf-token'] = state.csrf;
    const response = await fetch(base+path,{method,headers,body:body === undefined ? undefined : JSON.stringify(body)});
    const result = await response.json();
    assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(result)}`);
    if (result.data?.csrf) { state.csrf=result.data.csrf; state.cookie=response.headers.get('set-cookie').split(';')[0]; }
    return result.data ?? result.error;
  }
  const admin={}, customer={};
  await request('/login',admin,{method:'POST',body:{account:'operator',password:'operator-password-123'}});
  await request('/login',customer,{method:'POST',body:{account:'customer',password:'customer-password-123'}});
  await request('/account/email',customer,{expected:200});
  await request('/account/email/verification/request',customer,{method:'POST',body:{email:'customer@example.test',currentPassword:'customer-password-123'},csrf:false,expected:403});
  await request('/account/email/verification/request',customer,{method:'POST',body:{email:'customer@example.test',currentPassword:'wrong-password'},expected:403});
  await request('/account/email/verification/request',customer,{method:'POST',body:{email:'customer@example.test',currentPassword:'customer-password-123'}});
  const code = /\b(\d{6})\b/.exec(sent.at(-1).text)?.[1];
  assert.ok(code,'verification code must be delivered to the mock transport');
  await request('/account/email/verification/confirm',customer,{method:'POST',body:{email:'customer@example.test',code:code === '000000' ? '000001' : '000000'},expected:400});
  const verified = await request('/account/email/verification/confirm',customer,{method:'POST',body:{email:'customer@example.test',code}});
  assert.ok(verified.emailVerifiedAt);
  await request('/account',customer,{method:'PATCH',body:{email:'',currentPassword:'incorrect-password'},expected:403});
  await request('/account',customer,{method:'PATCH',body:{emailNotifications:false}});
  const product = await request('/admin/products',admin,{method:'POST',body:{name:'邮件测试云主机',kind:'cloud',region:'香港',family:'通用',description:'隔离测试',monthlyPrice:1000,stock:2,cpu:1,memory:1,disk:15,bandwidth:100,traffic:100,images:['Debian-13'],maxNatRules:0,maxSnapshots:0,maxBackups:0,active:true}});
  const user = store.read().users.find(row=>row.username==='customer');
  await request(`/admin/users/${user.id}/credit`,admin,{method:'POST',body:{amount:5000,note:'测试充值',requestId:'email-credit-test-0001'}});
  assert.equal(store.read().emailOutbox.filter(row=>row.type==='recharge_credited').length,0,'opted-out customer must not receive credit emails');
  await request('/account',customer,{method:'PATCH',body:{emailNotifications:true}});
  const ticket = await request('/tickets',customer,{method:'POST',body:{title:'邮件工单',category:'订单财务',content:'需要协助',instanceId:null}});
  await request(`/admin/tickets/${ticket.id}/replies`,admin,{method:'POST',body:{content:'已收到，我们正在处理。'}});
  const order = await request('/orders',customer,{method:'POST',body:{productId:product.id,months:1,quantity:1,image:'Debian-13',requestId:'email-order-test-0001'}});
  assert.equal(order.status,'pending');
  const failure = await request(`/admin/orders/${order.id}/deployment-failure`,admin,{method:'POST',body:{}});
  assert.ok(failure.deploymentFailedAt);
  await request(`/admin/orders/${order.id}/deployment-failure`,admin,{method:'POST',body:{}});
  const duplicateJobs = store.read().emailOutbox.filter(row=>row.type==='deployment_failed');
  assert.deepEqual(duplicateJobs.map(row=>row.to).sort(),['customer@example.test','ops@example.test']);
  await app.drainEmail();
  assert.ok(store.read().emailOutbox.filter(row=>row.type==='ticket_reply').every(row=>row.status==='sent'));
  assert.ok(store.read().emailOutbox.filter(row=>row.type==='deployment_failed').every(row=>row.status==='sent'));
  await request(`/admin/orders/${order.id}/decision`,admin,{method:'POST',body:{action:'fulfill'}});
  await request(`/admin/orders/${order.id}/decision`,admin,{method:'POST',body:{action:'fulfill'}});
  await request(`/admin/users/${user.id}/credit`,admin,{method:'POST',body:{amount:100,note:'测试充值二次',requestId:'email-credit-test-0002'}});
  await app.drainEmail();
  assert.equal(store.read().emailOutbox.filter(row=>row.type==='instance_opened').length,1,'duplicate delivery must enqueue one event');
  assert.equal(store.read().emailOutbox.filter(row=>row.type==='recharge_credited').length,1);
  assert.ok(store.read().emailOutbox.filter(row=>['instance_opened','recharge_credited'].includes(row.type)).every(row=>row.status==='sent'));
  assert.ok(sent.some(row=>row.to==='customer@example.test' && row.subject.includes('工单')));
  assert.ok(sent.some(row=>row.html?.includes('IDC 控制台') && row.html.includes('此邮件由系统自动发送')));
  await request(`/admin/users/${user.id}/credit`,admin,{method:'POST',body:{amount:100,note:'失败重试覆盖',requestId:'email-credit-test-0003'}});
  sendFailure = Object.assign(new Error('redacted SMTP authentication detail'),{code:'EAUTH',command:'AUTH'});
  await app.drainEmail();
  const failed = store.read().emailOutbox.find(row=>row.type==='recharge_credited' && row.status==='failed');
  assert.ok(failed);
  assert.equal(failed.errorCode,'SMTP_CONNECTION_FAILED');
  const failedLogs = await request('/admin/email-logs',admin);
  assert.ok(!JSON.stringify(failedLogs).includes('redacted SMTP authentication detail'));
  await request(`/admin/email-logs/${failed.id}/retry`,customer,{method:'POST',body:{},expected:403});
  await request(`/admin/email-logs/${failed.id}/retry`,admin,{method:'POST',body:{}});
  sendFailure = null;
  await app.drainEmail();
  assert.equal(store.read().emailOutbox.find(row=>row.id===failed.id).status,'sent');
  await request(`/admin/users/${user.id}/credit`,admin,{method:'POST',body:{amount:100,note:'投递未知覆盖',requestId:'email-credit-test-0004'}});
  sendFailure = new Error('simulated connection dropped after DATA');
  await app.drainEmail();
  const uncertain = store.read().emailOutbox.find(row=>row.type==='recharge_credited' && row.status==='uncertain');
  assert.ok(uncertain);
  await request(`/admin/email-logs/${uncertain.id}/retry`,admin,{method:'POST',body:{},expected:409});
  await request(`/admin/email-logs/${uncertain.id}/retry`,admin,{method:'POST',body:{confirmUncertain:true}});
  sendFailure = null;
  await app.drainEmail();
  assert.equal(store.read().emailOutbox.find(row=>row.id===uncertain.id).status,'sent');
  const logs = await request('/admin/email-logs',admin);
  assert.ok(logs.length >= 5);
  await request('/admin/email-logs',customer,{expected:403});
  await request('/admin/smtp/test',admin,{method:'POST',body:{to:'attacker@example.test'},expected:400});
  const status = await request('/admin/smtp/status',admin);
  assert.equal(status.configured,true);
  assert.ok(status.testRecipients.includes('ops@example.test'));
  await request('/admin/smtp/test',admin,{method:'POST',body:{to:'ops@example.test'}});
  const smtpTest = store.read().emailOutbox.find(row=>row.type==='smtp_test');
  assert.ok(smtpTest);
  email.operatorAddresses.splice(0);
  await app.drainEmail();
  assert.equal(store.read().emailOutbox.find(row=>row.id===smtpTest.id).status,'skipped','revoked test recipient must be rechecked before SMTP delivery');
});


test('notification emails follow the language saved on the recipient account', async () => {
  const store = await createTestStore();
  let zhUser, enUser;
  store.write(db => {
    zhUser = addUser(db, { email: 'zh@example.test', username: 'zh', name: '中文用户', password: 'password-123456' });
    enUser = addUser(db, { email: 'en@example.test', username: 'en', name: 'English User', password: 'password-123456' });
    zhUser.emailVerifiedAt = enUser.emailVerifiedAt = new Date().toISOString();
    enUser.language = 'en';
    addRow(db, 'transactions', { userId: zhUser.id, amount: 5000, balance: 5000, type: '人工充值', createdAt: new Date().toISOString() });
    db.transactions[0].userId = enUser.id;
    db.reconcileReports = [{ id: 1, day: '2026-12-08', generatedAt: new Date().toISOString(), orders: { count: 2, total: 3000 }, wallet: { inflow: { total: 5000 }, outflow: { total: -3000 } }, checks: { ledgerBreaks: 0, balanceMismatches: 1, unmatchedWalletOrders: [7], creditedWithoutLedger: [], staleAwaiting: 0, channelChecked: 0, channelMatched: 0, channelMismatched: [] }, withdrawals: { pendingCount: 0, pendingTotal: 0 }, channelEnabled: false, attention: ['1 个账户的钱包余额与流水合计不一致'] }];
  });
  const sent = [];
  const email = { enabled: true, configured: true, operatorAddresses: [], async send(message) { sent.push(message); } };
  store.write(db => {
    enqueueEmail(db, email, { type: 'recharge_credited', eventId: '1', userId: enUser.id, transactionId: db.transactions[0].id });
    enqueueEmail(db, email, { type: 'recharge_credited', eventId: '2', userId: zhUser.id, transactionId: db.transactions[0].id });
    enqueueEmail(db, email, { type: 'login_locked', eventId: '1', userId: enUser.id });
    enqueueEmail(db, email, { type: 'login_locked', eventId: '2', userId: zhUser.id });
    // 对账报告没有收件用户（发给运营邮箱），语言按运营邮箱对应的账户；这里指定英文账户作为收件人。
    enqueueEmail(db, email, { type: 'daily_reconcile', eventId: '2026-12-08', userId: enUser.id, operatorCopy: false });
  });
  await createEmailWorker(store, email).drain();
  const byKey = Object.fromEntries(sent.map(message => [message.to + '|' + message.subject, message]));
  const enTopUp = sent.find(message => message.to === 'en@example.test' && message.subject.includes('Wallet top-up'));
  const zhTopUp = sent.find(message => message.to === 'zh@example.test' && message.subject.includes('钱包充值'));
  assert.ok(enTopUp && zhTopUp, 'each recipient gets the mail in their own language');
  assert.match(enTopUp.subject, /^IDC Console · /);
  assert.match(enTopUp.text, /¥50\.00 was credited to your wallet/);
  assert.match(zhTopUp.text, /人民币 50\.00 元已记入钱包/);
  const enLock = sent.find(message => message.to === 'en@example.test' && message.subject.includes('Sign-in temporarily locked'));
  const zhLock = sent.find(message => message.to === 'zh@example.test' && message.subject.includes('登录已临时锁定'));
  assert.ok(enLock && zhLock);
  assert.match(enLock.text, /someone is trying to sign in/);
  assert.match(zhLock.text, /如非本人操作/);
  const reconcile = sent.find(message => message.subject.includes('Daily financial reconciliation'));
  assert.ok(reconcile, 'the reconciliation report is rendered in English for an English recipient');
  assert.match(reconcile.text, /financial reconciliation report \(Beijing time\)/);
  assert.match(reconcile.text, /1 accounts whose balance does not match/);
  assert.match(reconcile.text, /1 wallet-paid orders without a matching ledger entry \(#7\)/);
  assert.doesNotMatch(reconcile.text, /[\u3400-\u9fff]/, 'English mail must not contain Chinese');
  assert.match(enTopUp.html, /<html lang="en">/);
  assert.match(zhTopUp.html, /<html lang="zh">/);
});

test('restart marks an interrupted send uncertain and skips resolved orders and revoked notifications', async t => {
  const root = await mkdtemp(join(tmpdir(), 'idc-email-recovery-'));
  const file = join(root, 'db.sqlite');
  let store = await openTestDatabaseStore(file);
  t.after(async () => { await store?.close(); await rm(root, { recursive: true, force: true }); });
  const email = { enabled:true, configured:true, operatorAddresses:['ops@example.test'], async send() { assert.fail('outdated jobs must not send'); } };
  const ids = store.write(db => {
    const user = addUser(db,{email:'owner@example.test',name:'Owner',password:'owner-password-123'});
    user.emailVerifiedAt = new Date().toISOString();
    const interrupted = enqueueEmail(db,email,{type:'ticket_reply',eventId:'1:2',userId:user.id,ticketId:1});
    interrupted.status = 'sending';
    const revoked = enqueueEmail(db,email,{type:'ticket_reply',eventId:'1:3',userId:user.id,ticketId:1});
    user.emailNotifications = false;
    const resolved = enqueueEmail(db,email,{type:'deployment_failed',eventId:99,orderId:99,operatorCopy:true});
    db.orders.push({id:99,status:'refunded',deploymentFailedAt:new Date().toISOString()});
    return [interrupted.id,revoked.id,resolved.id];
  });
  await store.close();
  store = null;
  store = await openTestDatabaseStore(file);
  const worker = createEmailWorker(store,email);
  worker.recover();
  await worker.drain();
  assert.deepEqual(ids.map(id=>{
    const { status, errorCode } = store.read().emailOutbox.find(row=>row.id===id);
    return [status,errorCode];
  }),[['uncertain','SMTP_DELIVERY_UNKNOWN'],['skipped','RECIPIENT_CHANGED'],['skipped','ORDER_RESOLVED']]);
});
