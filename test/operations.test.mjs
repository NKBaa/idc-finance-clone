import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { addRow, addUser, createEmptyState } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';
import { buildReconcileReport } from '../src/daily-reconcile.mjs';
import { createEmailWorker } from '../src/email-outbox.mjs';
import { runLifecycle } from '../src/lifecycle.mjs';
import { recordMappings, lookupMappings, usage, enforceLimit } from '../src/operations-state.mjs';
import { monitorFleet, updateAlerts, scheduleBackups, tracked, deliverEvents } from '../src/operations-worker.mjs';
import { revenue } from '../src/operations-routes.mjs';

const at = Date.parse('2026-03-01T02:00:00+08:00');
const iso = (hours=0) => new Date(at+hours*3600000).toISOString();

test('reconcile discounts and all 201 rows, isolate timeouts and flag genuine discrepancies',async()=>{
  const rechargeOrders = Array.from({ length:201 },(_,i)=>({ id:i+1, status:'credited', amount:10000, payAmount:9000, outTradeNo:String(i), tradeNo:'T'+i, paidAt:iso() }));
  const epay = { configured:true, account:'merchant', query: async n=>{
    if (n==='1') throw Error('timeout');
    return { status:'SUCCESS',out_trade_no:n,trade_no:'T'+n,money:n==='2'?'10':'90' };
  }};
  const report = await buildReconcileReport({ rechargeOrders },{ day:'2026-03-01',epay });
  assert.equal(report.checks.channelMatched,199);
  assert.deepEqual(report.checks.channelFailed,[2]);
  assert.deepEqual(report.checks.channelMismatched,[3]);
  assert.equal(report.recharge.discount,201000);
});

test('add-on charges do not count as sales and downgrade credits do not require a debit',async()=>{
  const db = createEmptyState();
  const order = { createdAt: iso(), payment: '钱包', status: 'fulfilled', userId: 1 };
  db.orders.push({ ...order, id: 1, total: 3000, quantity: 2, type: '新订单' },
    { ...order, id: 2, total: 0, type: '升降级订单' });
  const tx = { createdAt: iso(), userId: 1, orderId: 1 };
  db.transactions.push({ ...tx, type: '新订单', amount: -3000 },
    { ...tx, type: '升降级订单', amount: -500 },
    { ...tx, type: '升降级订单', orderId: 2, amount: 200 });
  const day = '2026-03-01';
  const [row] = revenue(db,day,day).days;
  assert.equal(row.sales,2);
  assert.equal(row.consumed,3500);
  assert.equal(row.refunded,200);
  assert.deepEqual((await buildReconcileReport(db,{day})).checks.unmatchedWalletOrders,[]);
});

test('NAT ranges record ownership changes, release gaps and TCP / UDP separately',()=>{
  const db=createEmptyState();
  db.natRules.push({id:'a',nodeId:'n',userId:1,publicPort:1000,publicPortEnd:2000,status:'active',protocol:'tcp'});
  recordMappings(db,iso());
  db.natRules[0].userId=2; recordMappings(db,iso(1));
  db.natRules=[]; recordMappings(db,iso(2));
  const find=(h,protocol='tcp')=>lookupMappings(db,{at:iso(h),protocol,port:1999});
  assert.equal(find(0)[0].userId,1); assert.equal(find(1)[0].userId,2);
  assert.equal(find(2).length,0); assert.equal(find(0,'udp').length,0);
  assert.equal(find(-1).length,0);
});

test('expiry and traffic reset notifications deduplicate, cancel after renewal and survive repeated lifecycle scans',async()=>{
  const store=await createTestStore();
  const sent=[];
  const email={ enabled:true,configured:true,send:async m=>sent.push(m) };
  store.write(db=>{
    db.users.push({ id:1,email:'customer@example.test',emailVerifiedAt:iso() });
    db.instances.push({ id:2,userId:1,status:'active',expiresAt:iso(168),monthlyPrice:1000,trafficResetAt:iso(200),trafficLimitBytes:100,trafficUsedBytes:90 });
  });
  const tick=h=>runLifecycle(store,{ currentTime:at+3600000*h,email,warningDays:7,trafficWarnRatio:0.8 });
  tick(0); tick(0); assert.equal(store.read().operationsNotices.length,2);
  tick(96); tick(144); assert.equal(store.read().operationsNotices.length,4);
  store.write(db=>{db.instances[0].expiresAt=iso(900);});
  await createEmailWorker(store,email).drain();
  assert.equal(sent.length,1); assert.match(sent[0].text,/流量/);
  store.write(db=>{ db.instances[0].expiresAt=iso(168); });
  tick(168); tick(312);
  assert.ok(store.read().operationsNotices.some(n=>n.serviceKey.includes('final')));
});

test('live load coalesces admin reads without changing inventory or background alert sampling', async t => {
  const store = await createTestStore();
  const login = {email:'load@example.test', password:'test-load-password'};
  store.write(db => {
    addUser(db, {...login, role:'admin', name:'Admin'});
    db.instances.push({id:33, status:'running', pve:{vmid:100}}, {id:34, status:'running', pve:{vmid:101}});
  });
  const calls = [];
  const directPve = {nodeName:'west', async listVms({full = false} = {}) {
    calls.push(full);
    await new Promise(resolve => setTimeout(resolve, 20));
    return [{vmid:'100', status:'running', cpu:0.25, sampledAt:Date.now(), diskread: full ? 4096 : null, diskwrite:full ? 0 : null}];
  }};
  const app = createApp({store, directPve, bootstrapAdmin:false});
  const server = createServer(app);
  server.listen(0,'127.0.0.1'); await once(server,'listening'); t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  const url = base + '/admin/pve/inventory';
  assert.equal((await fetch(url + '?view=load')).status, 401);
  const auth = await fetch(base + '/login', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(login)});
  const headers = {cookie:auth.headers.get('set-cookie').split(';')[0]};
  const live = async () => (await (await fetch(url + '?view=load', {headers})).json()).data.vms[0];
  const [a,b] = await Promise.all([live(), live()]);
  assert.deepEqual(a,b);
  assert.equal(a.diskread,4096);
  assert.equal(a.diskwrite,0);
  assert.equal(a.instanceId,33);
  assert.equal('canReassignUser' in a,false);
  assert.deepEqual(await live(),a);
  const basic = (await (await fetch(url,{headers})).json()).data.vms[0];
  assert.equal(basic.diskread,null);
  assert.equal('canReassignUser' in basic,true);
  assert.deepEqual(calls,[true,false]);
  assert.equal(store.read().vmWatch?.length || 0,0);
  await monitorFleet(app);
  assert.deepEqual(calls,[true,false,false]);
  assert.deepEqual(store.read().vmWatch.map(row=>[row.key,row.state]),[['direct/100','正常'],['direct/101','缺采样']]);
  directPve.listVms = async () => { throw new Error('offline'); };
  await monitorFleet(app);
  assert.deepEqual(store.read().vmWatch.map(row=>row.key),['direct/节点']);
});

test('sustained VM load, recovery, SLA escalation and scheduler heartbeat',async()=>{
  const store=await createTestStore();
  const sample={nodeId:'pve',vmid:42,status:'running',cpu:.9};
  store.write(db=>{
    db.tickets.push({ id:1,status:'open',slaDueAt:iso(),messages:[{author:'admin',internal:true}] });
    for(let m=0;m<=8;m++) updateAlerts(db,[sample],null,at+m*60000);
    assert.equal(db.alerts.length,2);
    updateAlerts(db,[{...sample,cpu:.1}],null,at+9*60000);
    assert.equal(db.alerts.length,3);assert.match(db.alerts[0].content,/解除/);
    assert.equal(db.tickets[0].priority,'urgent');
  });
  await assert.rejects(tracked(store,'job',1000,()=>{throw Error('failed');})());
  assert.equal(store.read().taskHealth.job.failed,true);
  await tracked(store,'job',1000,async()=>1)();assert.ok(store.read().taskHealth.job.success);
});

test('daily backup queues once and rotates only completed scheduled copies',async()=>{
  const store=await createTestStore();
  store.write(db=>{
    db.computeNodes.push({id:'n',enabled:true,driverType:'pve'});
    db.users.push({id:1});
    db.instances.push({id:11,userId:1,status:'running',pve:{nodeId:'n',vmid:'101'},maxBackups:4});
    db.backupPlans.push({id:12,userId:1,instanceId:11,enabled:true,keep:1,hour:2});
    for (const [id,requestId] of [[13,'plan-12-2026-02-28'],[14,'manual']]) db.instanceBackups.push({id,instanceId:11,userId:1,status:'completed',requestId});
  });
  await scheduleBackups({store},at); await scheduleBackups({store},at);
  assert.equal(store.read().asyncJobs.length,1,JSON.stringify(store.read().backupPlans));
  assert.equal(store.read().asyncJobs[0].type,'backup_create');
  store.write(db=>{db.asyncJobs[0].status='completed';db.instanceBackups[0].status='completed';});
  await scheduleBackups({store},at);
  assert.equal(store.read().asyncJobs[0].type,'backup_delete');
  assert.equal(store.read().asyncJobs[0].targetId,'13');
});

test('reserved CPU and disk count against account limits, revenue distinguishes credit from spend',()=>{
  const db=createEmptyState();
  db.accountLimits.push({userId:2,cpu:3});
  db.orders.push({id:3,userId:2,status:'unpaid',type:'新订单',quantity:2,product:{cpu:2,disk:10},options:{dataDisk:5}});
  assert.equal(usage(db,2).disk,30);assert.throws(()=>enforceLimit(db,2),{code:'ACCOUNT_QUOTA'});
  db.orders[0].status='fulfilled';enforceLimit(db,2);
  db.rechargeOrders.push({id:4,userId:2,amount:10000,payAmount:9000,paidAt:iso(),status:'credited'});
  db.transactions.push({orderId:3,amount:-10000,type:'新订单',createdAt:iso()});
  const {days:[day]}=revenue(db,'2026-03-01','2026-03-01');
  assert.equal(day.received,9000);assert.equal(day.consumed,10000);assert.equal(day.credited,10000);
});

test('dashboard totals cover all current customer resources while previews stay limited to five', async t => {
  const store = await createTestStore();
  const login = { email:'dashboard@example.test', password:'dashboard-password-123' };
  store.write(db => {
    const { id:userId } = addUser(db, { ...login, name:'Dashboard', role:'customer' });
    for (let i = 0; i < 8; i++) {
      const owner = { userId: i === 7 ? userId + 1 : userId };
      addRow(db, 'instances', { ...owner, kind:i === 0 ? 'dedicated' : 'cloud', status:'running' });
      addRow(db, 'orders', { ...owner, status:i ? 'pending' : 'fulfilled' });
      addRow(db, 'tickets', { ...owner, status:i ? 'open' : 'closed' });
    }
    for (const status of ['deleted', 'unclaimed']) addRow(db, 'instances', { userId, status, kind:'cloud' });
    addRow(db, 'instances', { userId, status:'running', kind:'cloud', recordRemovedAt:iso() });
    addRow(db, 'orders', { userId, status:'pending', instanceIds:[1] });
  });
  const server = createServer(createApp({store, secureCookie:false, bootstrapAdmin:false}));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  const auth = await fetch(base + '/login', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(login) });
  assert.equal(auth.status, 200);
  const response = await fetch(base + '/dashboard', {headers:{cookie:auth.headers.get('set-cookie').split(';')[0]}});
  const {data} = await response.json();
  assert.deepEqual(data.counts, { cloud:6, dedicated:1, pendingOrders:6, openTickets:6 });
  for (const rows of [data.instances, data.pendingOrders, data.tickets]) assert.equal(rows.length, 5);
  assert.ok(data.instances.every(vm => vm.status === 'running' && !vm.recordRemovedAt));
});

test('customer, operator, support and finance isolation, approvals, invoice snapshots, rewards and scoped API keys',async t=>{
  const store=await createTestStore();
  const ids={};
  store.write(db=>{
    for(const name of ['admin','buyer','agent','cashier']) ids[name]=addUser(db,{name,email:name+'@example.test',password:'password-long-123',role:name==='admin'?'admin':'customer'}).id;
    db.instances.push({id:42,name:'owned',userId:ids.buyer,status:'running'},{id:43,name:'other',userId:ids.agent,status:'running'});
    const order=addRow(db,'orders',{userId:ids.buyer,createdAt:iso(),total:3000,type:'新订单',payment:'钱包',status:'fulfilled'});
    addRow(db,'transactions',{userId:ids.buyer,orderId:order.id,createdAt:iso(),amount:-3000,balance:0,type:'新订单'});
    addRow(db,'referrals',{userId:ids.agent,invited:ids.buyer,percent:10,status:'pending'});
  });
  const app=createApp({store,secureCookie:false,bootstrapAdmin:false,pve:{},epay:{options:{enabled:false}},email:{enabled:false,configured:false}});
  const server=createServer(app);server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const cookies={};
  async function call(who,path,body,expect=200) {
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/v1'+path,{
      method:body?'POST':'GET',headers:{'Content-Type':'application/json',...cookies[who]},body:body ? JSON.stringify(body) : undefined});
    const result=await res.json();
    assert.equal(res.status,expect,path + ' ' + JSON.stringify(result).slice(0,200));
    if (path==='/login') cookies[who]={ cookie:res.headers.get('set-cookie').split(';')[0],'X-CSRF-Token':result.data.csrf };
    return result.data;
  }
  for (const name of Object.keys(ids)) await call(name,'/login',{email:name+'@example.test',password:'password-long-123'});
  const url = 'http://127.0.0.1:'+server.address().port;
  assert.match((await fetch(url+'/operations.js')).headers.get('content-type'),/javascript/);
  globalThis.document = { documentElement:{},querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){} };
  globalThis.location = new URL(url+'/admin/insights');
  const { opsPage, statementPage, opsTitles } = await import('../public/operations.js');
  const { setSession } = await import('../public/context.js');
  setSession({user:{id:ids.admin,role:'admin'}});
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (path,options) => original(url+path,{ ...options,headers:cookies.admin });
    for (const [section,title] of Object.entries(opsTitles)) {
      const page = await opsPage(section,true);
      assert.ok(page.body.includes(title));
    }
    assert.match((await statementPage()).body,/账单与发票/);
  } finally { globalThis.fetch = original; delete globalThis.document; delete globalThis.location; }
  await call('buyer','/ops/revenue',null,403);
  await call('admin','/admin/ops/staff',{userId:ids.agent,role:'support'});
  await call('admin','/admin/ops/staff',{userId:ids.cashier,role:'finance'});
  await call('admin','/admin/ops/settings',{approvalCents:1000,referralPercent:10});
  const batch = { userIds:[ids.buyer], creditYuan:10, disabled:true };
  await call('admin','/admin/users/batch',batch,409);
  await call('admin','/admin/assistant/execute',{actions:[{type:'batch_users', ...batch}]},409);
  assert.equal((await call('buyer','/wallet')).balance,0);
  await call('agent','/ops/finance',null,403);
  await call('agent','/admin/ops/settings',null,403);
  const ticket=await call('buyer','/tickets',{title:'help',content:'test',category:'技术支持'});
  await call('admin','/admin/tickets/'+ticket.id+'/replies',{content:'admin note',internal:true});
  const [visible] = await call('agent','/ops/support');
  assert.deepEqual(visible.messages.map(m=>m.content),['test']);
  const replied = await call('agent','/ops/support/'+ticket.id,{content:'answer'});
  assert.deepEqual(replied.messages.map(m=>m.content),['test','answer']);
  assert.equal((await call('admin','/admin/tickets/'+ticket.id)).messages[1].content,'admin note');
  assert.equal((await call('buyer','/tickets/'+ticket.id)).messages.at(-1).author,'admin');
  const {approval}=await call('admin','/admin/users/'+ids.buyer+'/adjust-balance',{mode:'add',amount:1000});
  const adjust = '/admin/users/'+ids.buyer+'/adjust-balance';
  assert.equal((await call('admin',adjust,{mode:'add',amount:1000})).approval.id,approval.id);
  await call('admin',adjust,{mode:'add',amount:1500},409);
  assert.equal(store.read().approvals.length,1);
  const review='/ops/approvals/'+approval.id;
  await call('admin',review,{approve:true},403);
  await call('cashier',review,{approve:true});await call('cashier',review,{approve:true},409);
  assert.equal((await call('buyer','/wallet')).balance,1000);
  store.write(db=>{
    const order = addRow(db,'orders',{userId:ids.buyer,createdAt:iso(),total:0,type:'升降级订单',payment:'钱包',status:'fulfilled'});
    addRow(db,'transactions',{userId:ids.buyer,orderId:order.id,createdAt:iso(),amount:200,type:'升降级订单'});
  });
  const invoice=await call('buyer','/billing/invoices',{month:'2026-03',title:'company'});
  assert.equal(invoice.amount,2800);
  await call('buyer','/billing/invoices',{month:'2026-03',title:'company'},409);
  await call('cashier','/ops/invoices/'+invoice.id,{status:'issued',note:'delivered'});
  assert.equal((await call('buyer','/billing/statement?month=2026-03')).invoices[0].status,'issued');
  const reward='/admin/ops/referrals/'+store.read().referrals[0].id;
  await call('admin',reward,{approve:true});await call('admin',reward,{approve:true},409);
  assert.equal((await call('agent','/wallet')).balance,300);
  const key=await call('admin','/admin/ops/keys',{userId:ids.buyer,instanceId:42});
  cookies.client={authorization:'Bearer '+key.token};
  assert.deepEqual((await call('client','/open/instances')).map(r=>r.id),[42]);
  await call('admin','/admin/ops/keys/'+key.id+'/revoke',{});
  await call('client','/open/instances',null,403);
  assert.equal((await call('cashier','/ops/revenue?from=2026-03-01&until=2026-03-01')).days[0].consumed,3000);
});

test('webhook keeps event id across retry, sends only within scope',async()=>{
  const store=await createTestStore();
  store.write(db=>{db.users.push({id:1});db.apiKeys.push({id:3,userId:1,instanceId:42,webhook:'https://example.test'});});
  store.write(db=>{for (const id of [42,43]) db.instances.push({id,userId:1,status:'active'});});
  const app={store,vault:{decrypt:()=> 'test-key'}};
  const events=[];
  const send=async(_,req)=>{ events.push(JSON.parse(req.body));return {ok:events.length>1}; };
  await deliverEvents(app,send);
  assert.equal(events.length,1);assert.equal(events[0].instanceId,42);
  store.write(db=>{db.webhookEvents[0].next=0;});
  await deliverEvents(app,send);assert.equal(events[0].id,events[1].id);assert.equal(store.read().webhookEvents[0].state,'sent');
});
