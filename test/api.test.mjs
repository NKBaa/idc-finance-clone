import { mkdtemp, rm } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createApp } from '../server.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { createTestStore, persistedPayload } from './test-store.mjs';

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'idc-clone-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: '管理员', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'user@example.test', name: '客户', password: 'user-password-123' }));
  store.write(db => db.notices.push({ id:777, createdAt:new Date().toISOString(), title:'旧版公告', body:'旧版正文兼容', category:'security', pinned:false }));
  const app = createApp({ store, secureCookie: false, bootstrapAdmin: false, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { root, store, server, base: `http://127.0.0.1:${server.address().port}` };
}
async function call(base, path, options = {}, state = {}) {
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  if (options.expect !== undefined && response.status !== options.expect) throw new Error(`${path} ${response.status} ${JSON.stringify(data)}`);
  const cookie = response.headers.get('set-cookie'); if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

const env = await setup();
try {
  for (const icon of ['AlmaLinux', 'Arch', 'Deepin', 'FreeBSD', 'Kali', 'Linux', 'LinuxMint', 'RedHat', 'Windows']) {
    const response = await fetch(new URL('/cvm-os/' + icon + '.png', env.base));
    assert.equal(response.status, 200, icon);
    assert.equal(response.headers.get('content-type')?.split(';')[0], 'image/png', icon);
    assert.equal(Buffer.from(await response.arrayBuffer()).readUInt32BE(0), 0x89504e47, icon);
  }
  const products = await call(env.base, '/products');
  if (!Array.isArray(products.data.data) || products.data.data.length) throw new Error('新库商品目录应为空');
  const admin = {}, customer = {};
  await call(env.base, '/login', { method:'POST', body:{ email:'admin@example.test', password:'admin-password-123' } }, admin);
  const limits = { maxNatRules: 0, maxSnapshots: 0, maxBackups: 0 };
  const productInput = { name:'测试云主机', kind:'cloud', region:'香港', family:'通用', description:'测试商品', monthlyPrice:1980, stock:1, cpu:1, memory:1, disk:15, bandwidth:1000, traffic:2048, images:['Debian-13'], active:true };
  const product = await call(env.base, '/admin/products', { method:'POST', expect: 200, body:{ ...productInput, ...limits } }, admin);
  if (product.data.data.stock !== 1) throw new Error('商品创建失败');
  await call(env.base, '/login', { method:'POST', body:{ email:'user@example.test', password:'user-password-123' } }, customer);
  await call(env.base, '/admin/products', { expect:403 }, customer);
  const spare = (await call(env.base, '/admin/products', { method: 'POST', expect: 200, body: {
    name: '可删除商品', kind: 'cloud', region: '香港', family: '通用', monthlyPrice: 1000,
    stock: 1, cpu: 1, memory: 1, disk: 15, bandwidth: 100, traffic: 100, images: ['Debian-13'], active: true, ...limits,
  } }, admin)).data.data;
  const sparePath = '/admin/products/' + spare.id;
  await call(env.base, sparePath, { method: 'DELETE', expect: 403 }, customer);
  await call(env.base, sparePath, { method: 'DELETE', expect: 403 }, { cookie: admin.cookie });
  assert.deepEqual((await call(env.base, sparePath, { method: 'DELETE', expect: 200 }, admin)).data.data, { id: spare.id });
  assert.ok(!(await call(env.base, '/admin/products', {}, admin)).data.data.some(row => row.id === spare.id));
  assert.ok(!(await call(env.base, '/products')).data.data.some(row => row.id === spare.id));
  await call(env.base, sparePath, { method: 'DELETE', expect: 404 }, admin);
  await call(env.base, '/account', { method:'PATCH', body:{}, headers:{ origin:env.base }, expect:200 }, customer);
  await call(env.base, '/account', { method:'PATCH', body:{}, headers:{ 'sec-fetch-site':'cross-site' }, expect:403 }, customer);
  const order = await call(env.base, '/orders', { method:'POST', body:{ productId:product.data.data.id, months:1, quantity:1, image:'Debian-13', requestId:'order-request-1234' } }, customer);
  if (order.response.status !== 409) throw new Error('余额不足未拒绝');
  const users = await call(env.base, '/admin/users', {}, admin);
  const customerId = users.data.data.find(row => row.email === 'user@example.test').id;
  await call(env.base, `/admin/users/${customerId}/credit`, { method:'POST', expect:200, body:{ amount:5980, note:'测试入账', requestId:'credit-request-1234' } }, admin);
  await call(env.base, '/orders', { method:'POST', expect:403, body:{} }, { cookie:customer.cookie });
  const bought = await call(env.base, '/orders', { method:'POST', body:{ productId:product.data.data.id, months:1, quantity:1, image:'Debian-13', requestId:'order-request-1235' } }, customer);
  if (bought.data.data.status !== 'pending') throw new Error('订单未进入待处理');
  const productPath = '/admin/products/' + product.data.data.id;
  const deletion = await call(env.base, productPath, { method: 'DELETE', expect: 409 }, admin);
  assert.equal(deletion.data.error.code, 'PRODUCT_IN_USE');
  const productBeforeUnlisting = env.store.read().products.find(row => row.id === product.data.data.id);
  await call(env.base, productPath, { method: 'PATCH', body: { active: false }, expect: 403 }, customer);
  const unlisted = await call(env.base, productPath, { method: 'PATCH', body: { active: false }, expect: 200 }, admin);
  assert.deepEqual(unlisted.data.data, { ...productBeforeUnlisting, active: false, revision: productBeforeUnlisting.revision + 1 });
  const retried = await call(env.base, productPath, { method: 'PATCH', body: { active: false }, expect: 200 }, admin);
  assert.deepEqual(retried.data.data, unlisted.data.data);
  assert.ok(!(await call(env.base, '/products')).data.data.some(row => row.id === productBeforeUnlisting.id));
  await call(env.base, '/orders', { method: 'POST', expect: 404, body: {
    productId: productBeforeUnlisting.id, months: 1, quantity: 1, image: 'Debian-13', requestId: 'order-unlisted-product',
  } }, customer);
  await call(env.base, productPath, { method: 'DELETE', expect: 409 }, admin);
  const fulfilled = await call(env.base, `/admin/orders/${bought.data.data.id}/decision`, { method:'POST', body:{ action:'fulfill' } }, admin);
  if (fulfilled.data.data.status !== 'fulfilled') throw new Error('订单未交付');
  const instances = await call(env.base, '/instances', {}, customer);
  if (instances.data.data.length !== 1) throw new Error('实例未创建');
  const reused = await call(env.base, '/orders', { method:'POST', body:{ productId:product.data.data.id, months:1, quantity:1, image:'Debian-13', requestId:'order-request-1235' } }, customer);
  if (reused.data.data.id !== bought.data.data.id) throw new Error('订单幂等失败');

  const instanceId = instances.data.data[0].id;
  const secondCustomer = {};
  await call(env.base, '/register', { method:'POST', expect:200, body:{ email:'second@example.test', name:'隔离验证', password:'second-password-123' } },secondCustomer);
  await call(env.base, `/orders/${bought.data.data.id}`, { expect:404 }, secondCustomer);
  await call(env.base, `/instances/${instanceId}`, { expect:404 }, secondCustomer);
  const renewal = await call(env.base,`/instances/${instanceId}/renew`,{ method:'POST', expect:200, body:{months:1,requestId:'renew-request-1236'} },customer);
  assert.ok(Date.parse(renewal.data.data.instance.expiresAt) > Date.parse(instances.data.data[0].expiresAt));
  await call(env.base, productPath, { method: 'PATCH', body: { active: true }, expect: 403 }, customer);
  const relisted = (await call(env.base, productPath, { method: 'PATCH', body: { active: true }, expect: 200 }, admin)).data.data;
  assert.deepEqual(relisted, { ...unlisted.data.data, active: true, revision: unlisted.data.data.revision + 1 });
  assert.ok((await call(env.base, '/products')).data.data.some(row => row.id === relisted.id));
  await call(env.base,'/orders',{method:'POST',expect:409,body:{productId:product.data.data.id,months:1,quantity:1,image:'Debian-13',requestId:'order-out-of-stock'}},customer);
  await call(env.base,`/admin/products/${product.data.data.id}`,{method:'PATCH',expect:200,body:{stock:1}},admin);
  const pending = await call(env.base,'/orders',{method:'POST',expect:200,body:{productId:product.data.data.id,months:1,quantity:1,image:'Debian-13',requestId:'order-for-refund'}},customer);
  const refundable = (await call(env.base, `/orders/${pending.data.data.id}`, { expect: 200 }, customer)).data.data;
  assert.equal(refundable.canRefundToWallet, true);
  assert.equal(refundable.refundQuote.kind, 'full');
  for (let retry = 0; retry < 2; retry++) {
    await call(env.base,`/orders/${pending.data.data.id}/refund`,{method:'POST',expect:200,body:{}},customer);
  }
  const wallet = (await call(env.base,'/wallet',{},customer)).data.data;
  assert.equal(wallet.balance, 2020);
  assert.equal(wallet.transactions.filter(row=>row.type==='退款').length, 1);
  const restored = JSON.parse(await persistedPayload(env.store));
  assert.equal(restored.products[0].stock,1);
  assert.equal(restored.orders.find(row=>row.id===pending.data.data.id).status,'refunded');

  const request = async (path, state, method='GET', body, expect=200) => (await call(env.base, path, { method, body, expect }, state)).data.data;
  const prevSocial = process.env.SOCIAL_TELEGRAM_ENABLED;
  try {
    delete process.env.SOCIAL_TELEGRAM_ENABLED;
    assert.equal((await request('/account', customer)).features.telegramLinking, false);
    await request('/account', customer, 'PATCH', { telegram:'@blocked_user' }, 409);
    process.env.SOCIAL_TELEGRAM_ENABLED = '1';
    assert.equal((await request('/account', customer)).features.telegramLinking, true);
    const linkedAccount = await request('/account', customer, 'PATCH', { telegram:'@smoke_user' });
    assert.equal(linkedAccount.telegram, '@smoke_user');
    delete process.env.SOCIAL_TELEGRAM_ENABLED;
    const unlinkedAccount = await request('/account', customer, 'PATCH', { telegram:'' });
    assert.equal(unlinkedAccount.telegram, '');
  } finally {
    if (prevSocial === undefined) delete process.env.SOCIAL_TELEGRAM_ENABLED;
    else process.env.SOCIAL_TELEGRAM_ENABLED = prevSocial;
  }
  const ipChange = await request('/ip-changes', customer, 'POST', { instanceId, requestId:'ip-change-request-123' });
  assert.equal(ipChange.status, 'pending');
  assert.equal((await request('/ip-changes', customer)).length, 1);
  const resources = {
    cpu:{ min:1, max:5, step:1, choices:[1, 3, 5], unitPrice:110, stock:7 },
    memory:{ min:2, max:8, step:2, unitPrice:20, stock:null },
    disk:{ min:20, max:40, step:20, unitPrice:2, stock:null },
    bandwidth:{ min:10, max:20, step:10, unitPrice:1, stock:null },
    traffic:{ min:0, max:100, step:100, unitPrice:0, stock:null }
  };
  const dynamic = await request('/admin/products', admin, 'POST', {
    name:'弹性规格测试', kind:'cloud', region:'测试区', family:'弹性', monthlyPrice:500, stock:8, active:true,
    cpu:1, memory:2, disk:20, bandwidth:10, traffic:0, images:['测试镜像'], billingMode:'dynamic', resources, ...limits
  });
  const invalidStep = await call(env.base, `/admin/products/${dynamic.id}`, {
    method: 'PATCH', expect: 400,
    body: { resources: { ...resources, traffic: { ...resources.traffic, step: 3 } } },
  }, admin);
  assert.deepEqual(invalidStep.data.error, {
    code: 'INVALID_INPUT', field: 'traffic.step', message: '最大值减去最小值必须能被步长整除',
  });
  const quoteInput = { productId:dynamic.id, months:1, quantity:2, image:'测试镜像', config:{ cpu:3, memory:4 } };
  const minimum = await request('/quote', {}, 'POST', { ...quoteInput, quantity:1, config:{} });
  assert.equal(minimum.monthlyPrice, 500);
  assert.deepEqual(minimum.resourceReservation, { cpu:1 });
  const quote = await request('/quote', {}, 'POST', quoteInput);
  assert.deepEqual(quote.config, { cpu:3, memory:4, disk:20, bandwidth:10, traffic:0 });
  assert.deepEqual(quote.resourceReservation, { cpu:6 });
  assert.equal(quote.monthlyPrice, 760);
  assert.equal(quote.total, 1520);
  assert.equal(quote.available, true);
  assert.equal((await request('/quote', {}, 'POST', { ...quoteInput, quantity:3 })).available, false);
  await request('/quote', {}, 'POST', { ...quoteInput, config:{ cpu:2 } }, 400);
  await request('/quote', {}, 'POST', { ...quoteInput, config:{ disk:0, price:1 } }, 400);
  const hugeResources = {
    cpu:{ min:1, max:1, step:1, unitPrice:0, stock:null },
    memory:{ min:1, max:1, step:1, unitPrice:0, stock:null },
    disk:{ min:1, max:1, step:1, unitPrice:0, stock:null },
    bandwidth:{ min:1, max:1, step:1, unitPrice:0, stock:null },
    traffic:{ min:0, max:1000000, step:1, unitPrice:12509998, stock:null }
  };
  const edgeProduct = await request('/admin/products', admin, 'POST', { name:'金额边界商品', kind:'cloud', region:'测试区', family:'边界', monthlyPrice:1, stock:20, active:true, cpu:1, memory:1, disk:1, bandwidth:1, traffic:0, images:['边界镜像'], billingMode:'dynamic', resources:hugeResources, addonPrices:{ ipv6:1000000 }, ...limits });
  await request('/quote', {}, 'POST', { productId:edgeProduct.id, months:36, quantity:20, image:'边界镜像', config:{traffic:1000000}, options:{ipv6:1} }, 400);
  const edgeQuote = await request('/quote', {}, 'POST', { productId:edgeProduct.id, months:1, quantity:1, image:'边界镜像', options:{ddos:100} });
  assert.equal(edgeQuote.options.ddosProtectionLevel, undefined);
  const trafficRule = { min:100, max:500, step:100, unitPrice:2, stock:500, choices:[100, 300, 500] };
  const trafficProduct = await request('/admin/products', admin, 'POST', {
    name:'不限流量自选套餐', kind:'cloud', region:'测试区', family:'弹性', monthlyPrice:500, stock:8, active:true,
    cpu:1, memory:2, disk:20, bandwidth:10, traffic:0, images:['测试镜像'], billingMode:'dynamic',
    resources:{ ...resources, traffic:{ ...trafficRule, allowUnlimited:true } }, ...limits,
  });
  const trafficQuoteInput = { ...quoteInput, productId:trafficProduct.id, quantity:1 };
  const unlimited = await request('/quote', {}, 'POST', trafficQuoteInput);
  const minimumTraffic = await request('/quote', {}, 'POST', { ...trafficQuoteInput, config:{ ...trafficQuoteInput.config, traffic:100 } });
  const limited = await request('/quote', {}, 'POST', { ...trafficQuoteInput, config:{ ...trafficQuoteInput.config, traffic:300 } });
  assert.equal(unlimited.config.traffic, 0);
  assert.equal(unlimited.resourceReservation.traffic, undefined);
  assert.equal(minimumTraffic.monthlyPrice, unlimited.monthlyPrice);
  assert.equal(minimumTraffic.resourceReservation.traffic, 100);
  assert.equal(limited.monthlyPrice, unlimited.monthlyPrice + 400);
  assert.equal(limited.resourceReservation.traffic, 300);
  await request('/quote', {}, 'POST', { ...trafficQuoteInput, config:{ traffic:200 } }, 400);
  await request(`/admin/products/${trafficProduct.id}`, admin, 'PATCH', { traffic:100, resources:{ ...resources, traffic:trafficRule } });
  await request('/quote', {}, 'POST', { ...trafficQuoteInput, config:{ traffic:0 } }, 400);
  const dynamicPath = `/admin/products/${dynamic.id}`;
  await request(dynamicPath, admin, 'PATCH', { monthlyPrice:600, expectedRevision:dynamic.revision });
  const key = 'dynamic-order-abc123';
  const changed = await call(env.base, '/orders', { method:'POST', expect:409, body:{ ...quoteInput, requestId:key, quoteKey:quote.quoteKey } }, customer);
  assert.equal(changed.data.error.code, 'QUOTE_CHANGED');
  assert.equal((await request('/wallet', customer)).balance, 2020);
  await request(`/admin/users/${customerId}/credit`, admin, 'POST', { amount:3000, note:'测试购买额度', requestId:'credit-dynamic-1234' });
  const quote2 = await request('/quote', {}, 'POST', quoteInput);
  const payment = { ...quoteInput, quoteKey:quote2.quoteKey, requestId:key };
  const placed = await request('/orders', customer, 'POST', payment);
  assert.equal(placed.total, 1720);
  assert.equal(placed.product.cpu, 3);
  assert.equal(placed.product.monthlyPrice, 860);
  assert.equal((await request('/orders', customer, 'POST', { ...payment, config:{ memory:4, cpu:3 } })).id, placed.id);
  assert.equal((await request('/quote', {}, 'POST', quoteInput)).available, false);
  await request(dynamicPath, admin, 'PATCH', { stock:8, expectedRevision:1 }, 409);
  await request(dynamicPath, admin, 'PATCH', { billingMode:'fixed' }, 409);
  await request(dynamicPath, admin, 'PATCH', { monthlyPrice:900, name:'修改后的商品' });
  const delivered = await request(`/admin/orders/${placed.id}/decision`, admin, 'POST', { action:'fulfill' });
  assert.equal(delivered.instanceIds.length, 2);
  const deliveredId = delivered.instanceIds[0];
  await request('/ip-changes', customer, 'POST', { instanceId:deliveredId, requestId:'ip-change-request-123' }, 409);
  const rejectedIpChange = await request('/ip-changes', customer, 'POST', { instanceId:deliveredId, requestId:'ip-change-dynamic-1234' });
  const adminIpChanges = await request('/admin/ip-changes', admin);
  assert.equal(adminIpChanges.find(row => row.id === rejectedIpChange.id).canApprove, true);
  await request('/admin/ip-changes', customer, 'GET', undefined, 403);
  await request('/admin/ip-changes/'+rejectedIpChange.id+'/decision', admin, 'POST', { action:'reject' });
  const rejectedAgain = await request('/admin/ip-changes/'+rejectedIpChange.id+'/decision', admin, 'POST', { action:'reject' });
  assert.equal(rejectedAgain.status, 'rejected');
  const approvedIpChange = await request('/ip-changes', customer, 'POST', { instanceId:delivered.instanceIds[1], requestId:'ip-change-approve-1234' });
  await request('/admin/ip-changes/'+approvedIpChange.id+'/decision', admin, 'POST', { action:'approve', ip:'not-an-ip' }, 400);
  const approved = await request('/admin/ip-changes/'+approvedIpChange.id+'/decision', admin, 'POST', { action:'approve', ip:'2001:db8::8' });
  assert.equal(approved.ip, '2001:db8::8');
  const approvalPath = '/admin/ip-changes/' + approvedIpChange.id + '/decision';
  assert.deepEqual(await request(approvalPath, admin, 'POST', { action:'approve', ip:'2001:db8::8' }), approved);
  await request(approvalPath, admin, 'POST', { action:'approve', ip:'2001:db8::9' }, 409);
  await request(approvalPath, { cookie:admin.cookie }, 'POST', { action:'reject' }, 403);
  assert.equal((await request('/instances/'+delivered.instanceIds[1], customer)).ip, '2001:db8::8');
  const original = await request(`/instances/${deliveredId}`, customer);
  assert.equal(original.product.name, '弹性规格测试');
  assert.equal(original.product.memory, 4);
  assert.equal(original.monthlyPrice, 860);
  assert.equal(original.activity.length, 3);
  assert.ok(original.activity.some(row => row.description.includes('IP 更换申请')));
  assert.equal(original.orderAccessible, true);
  assert.equal((await request(`/instances/${deliveredId}/renew`, customer, 'POST', { months:1, requestId:'renew-dynamic-1234' })).order.total, 860);

  await request('/admin/instances', secondCustomer, 'GET', undefined, 403);
  await request(`/admin/instances/${deliveredId}`, customer, 'PATCH', { ip:'192.0.2.7' }, 403);
  await request(`/admin/instances/${deliveredId}`, { cookie:admin.cookie }, 'PATCH', { ip:'192.0.2.7' }, 403);
  await request(`/admin/instances/${deliveredId}`, admin, 'PATCH', { ip:'not an address' }, 400);
  await request(`/admin/instances/${deliveredId}`, admin, 'PATCH', { ip:'192.0.2.7' });
  assert.equal((await request(`/instances/${deliveredId}`, customer)).ip, '192.0.2.7');
  assert.ok((await request('/admin/audit', admin)).some(row => row.orderId === placed.id));
  assert.ok((await request('/admin/instances', admin)).some(row => row.id === deliveredId && row.userId === customerId));
  const transferCode = (await request('/transfers', secondCustomer)).code;
  await request('/transfers', customer, 'POST', { instanceId:deliveredId, code:transferCode }, 409);
  assert.equal((await request(`/instances/${deliveredId}`, customer)).orderAccessible, true);
  await request(`/instances/${deliveredId}`, secondCustomer, 'GET', undefined, 404);
  assert.deepEqual((await request(`/orders/${placed.id}`, customer)).visibleInstanceIds, delivered.instanceIds);

  const refundInput = { ...quoteInput, quantity:1, config:{ cpu:1 } };
  const pendingQuote = await request('/quote', {}, 'POST', refundInput);
  const refundOrder = await request('/orders', customer, 'POST', { ...refundInput, requestId:'refund-dynamic-1234', quoteKey:pendingQuote.quoteKey });
  assert.equal(env.store.read().products.find(row => row.id === dynamic.id).resources.cpu.stock, 0);
  for (let i = 0; i < 2; i++) await request(`/admin/orders/${refundOrder.id}/decision`, admin, 'POST', { action:'refund' });
  assert.equal(env.store.read().products.find(row => row.id === dynamic.id).resources.cpu.stock, 1);

  const beforeWithdrawal = await request('/wallet', customer);
  const withdrawalInput = { amount:100, destination:'隔离测试收款账户', requestId:'withdraw-isolated-1234' };
  const withdrawal = await request('/wallet/withdrawals', customer, 'POST', withdrawalInput);
  assert.equal((await request('/wallet/withdrawals', customer, 'POST', withdrawalInput)).id, withdrawal.id);
  assert.equal((await request('/wallet', customer)).balance, beforeWithdrawal.balance - 100);
  const withdrawalPath = '/admin/withdrawals/' + withdrawal.id + '/decision';
  await request(withdrawalPath, secondCustomer, 'POST', { action:'reject' }, 403);
  await request(withdrawalPath, admin, 'POST', { action:'reject' });
  await request(withdrawalPath, admin, 'POST', { action:'reject' });
  await request(withdrawalPath, admin, 'POST', { action:'record_paid' }, 409);
  const reconciled = await request('/wallet', customer);
  assert.equal(reconciled.balance, beforeWithdrawal.balance);
  assert.equal(reconciled.transactions.length, beforeWithdrawal.transactions.length + 2);
  assert.equal(reconciled.transactions.reduce((balance, row) => balance + row.amount, 0), reconciled.balance);

  assert.equal((await request('/notices/777')).content, '旧版正文兼容');
  assert.equal((await request('/admin/notices/777', admin, 'PATCH', { title:'旧版公告修订' })).content, '旧版正文兼容');
  const first = await request('/admin/notices', admin, 'POST', { title:'服务公告一', content:'正文', category:'service' });
  const second = await request('/admin/notices', admin, 'POST', { title:'服务公告二', content:'正文', category:'service' });
  await request(`/admin/notices/${first.id}`, admin, 'PATCH', { pinned:true });
  assert.deepEqual((await request('/notices')).map(row => row.id).slice(0, 2), [first.id, second.id]);
  assert.ok((await request('/notices')).some(row => row.id === 777 && row.content === '旧版正文兼容'));
  await request(`/admin/notices/${first.id}`, customer, 'PATCH', { pinned:false }, 403);
  await request('/operations-notices', {}, 'GET', undefined, 401);
  assert.deepEqual(await request('/operations-notices', customer), []);
  const broadcast = await request('/admin/operations-notices', admin, 'POST', { title:'全站维护信息', content:'测试通知正文' });
  const targeted = await request('/admin/operations-notices', admin, 'POST', { title:'个别维护信息', content:'仅对一个账户可见', userId:customerId });
  const audience = await request('/operations-notices', customer);
  assert.deepEqual(audience.map(row => row.id), [targeted.id, broadcast.id]);
  assert.ok(audience.every(row => row.actorId === undefined && row.userId === undefined));
  assert.deepEqual((await request('/operations-notices', secondCustomer)).map(row => row.id), [broadcast.id]);
  const acknowledge = `/operations-notices/${targeted.id}/acknowledge`;
  await request(acknowledge, secondCustomer, 'POST', {}, 404);
  await request(acknowledge, { cookie:customer.cookie }, 'POST', {}, 403);
  const receipt = await request(acknowledge, customer, 'POST', {});
  assert.deepEqual(await request(acknowledge, customer, 'POST', {}), receipt);
  assert.deepEqual((await request('/operations-notices?state=acknowledged', customer)).map(row => row.id), [targeted.id]);
  assert.deepEqual((await request('/operations-notices?state=pending', customer)).map(row => row.id), [broadcast.id]);
  const withdraw = `/admin/operations-notices/${targeted.id}/withdraw`;
  const done = await request(withdraw, admin, 'POST', {});
  assert.deepEqual(await request(withdraw, admin, 'POST', {}), done);
  await request(acknowledge, customer, 'POST', {}, 404);
  assert.deepEqual((await request('/operations-notices', customer)).map(row => row.id), [broadcast.id]);
  assert.equal((await request('/admin/operations-notices', admin)).find(row => row.id === targeted.id).acknowledgedCount, 1);
  assert.equal(env.store.read().noticeReceipts.length, 1);
  const imported = await request('/admin/products/import', admin, 'POST', {
    mode: 'create',
    products: [
      { name: 'JSON导入主机A', kind: 'cloud', region: '香港', family: '标准', monthlyPrice: 1200, stock: 5, cpu: 1, cpuModel: ' AMD EPYC 9654 ', memory: 1, disk: 10, bandwidth: 50, traffic: 500, images: ['Ubuntu-24.04'], active: true, ...limits },
      { name: 'JSON导入主机B', kind: 'cloud', region: '日本', family: '高频', monthlyPrice: 2400, stock: 8, cpu: 2, memory: 2, disk: 20, bandwidth: 100, traffic: 1024, images: ['Debian-12'], active: false },
    ],
  });
  assert.equal(imported.created, 2);
  assert.equal(imported.updated, 0);
  assert.equal(imported.products[0].cpuModel, 'AMD EPYC 9654');
  assert.equal(imported.products[1].cpuModel, '');
  const upserted = await request('/admin/products/import', admin, 'POST', {
    mode: 'upsert',
    products: [
      { name: 'JSON导入主机A', region: '香港', monthlyPrice: 1500, stock: 12, kind: 'cloud', family: '标准', cpu: 1, memory: 1, disk: 10, bandwidth: 50, traffic: 500, images: ['Ubuntu-24.04'], active: true },
    ],
  });
  assert.equal(upserted.created, 0);
  assert.equal(upserted.updated, 1);
  assert.equal(upserted.products[0].monthlyPrice, 1500);
  assert.equal(upserted.products[0].cpuModel, 'AMD EPYC 9654');
  const importedProductPath = `/admin/products/${upserted.products[0].id}`;
  await request(importedProductPath, admin, 'PATCH', { cpuModel: 'x'.repeat(121) }, 400);
  const changedProduct = await request(importedProductPath, admin, 'PATCH', { cpuModel: ' Intel Xeon Gold 6430 ' });
  assert.equal(changedProduct.cpuModel, 'Intel Xeon Gold 6430');
  assert.equal((await request('/products?kind=cloud')).find(row => row.id === changedProduct.id).cpuModel, changedProduct.cpuModel);
  assert.equal((await request(importedProductPath, admin, 'PATCH', { cpuModel: '' })).cpuModel, '');

  const missingLimitProduct = { ...productInput, name: '配额校验商品', stock: 0 };
  for (const field of Object.keys(limits)) {
    const rejected = await call(env.base, '/admin/products', {
      method: 'POST', expect: 409, body: { ...missingLimitProduct, ...limits, [field]: null },
    }, admin);
    assert.equal(rejected.data.error.code, 'PRODUCT_RESOURCE_LIMIT_REQUIRED');
    assert.equal(rejected.data.error.field, field);
  }
  const draft = imported.products[1];
  const draftPath = `/admin/products/${draft.id}`;
  const rejectedPatch = await call(env.base, draftPath, {
    method: 'PATCH', expect: 409, body: { active: true, networkMode: 'dedicated', maxSnapshots: 0 },
  }, admin);
  assert.equal(rejectedPatch.data.error.field, 'maxBackups');
  const rejectedImport = await call(env.base, '/admin/products/import', {
    method: 'POST', expect: 409, body: { products: [
      { ...missingLimitProduct, name: '应回滚的商品', ...limits },
      missingLimitProduct,
    ] },
  }, admin);
  assert.equal(rejectedImport.data.error.field, 'maxNatRules');
  assert.match(rejectedImport.data.error.message, /^第 2 项：/);
  assert.ok(!env.store.read().products.some(row => row.name === '应回滚的商品'));
  const rejectedUpsert = await call(env.base, '/admin/products/import', {
    method: 'POST', expect: 409, body: { mode: 'upsert', products: [{ id: draft.id, active: true }] },
  }, admin);
  assert.equal(rejectedUpsert.data.error.field, 'maxNatRules');
  assert.equal(env.store.read().products.find(row => row.id === draft.id).active, false);
  const dedicated = await request(draftPath, admin, 'PATCH', { active: true, networkMode: 'dedicated', maxSnapshots: 0, maxBackups: 2 });
  assert.equal(dedicated.maxNatRules, null);
  const node = await request('/admin/compute-nodes', admin, 'POST', {
    id: 'quota-node', driverType: 'mock', maxNatRulesPerInstance: 0,
    backup: { maxSnapshotsPerInstance: 5, maxBackupsPerInstance: 0 },
  });
  const inheritedLimits = await request('/admin/products', admin, 'POST', { ...missingLimitProduct, nodeId: node.id });
  for (const field of Object.keys(limits)) assert.equal(inheritedLimits[field], null);

  env.store.write(db => {
    const legacy = db.products.find(row => row.id === imported.products[0].id);
    for (const field of ['nodeId', 'networkMode', ...Object.keys(limits)]) delete legacy[field];
  });
  const legacyId = imported.products[0].id;
  assert.equal((await request(importedProductPath, admin, 'PATCH', { name: '旧商品改名' })).name, '旧商品改名');
  const legacyImport = await request('/admin/products/import', admin, 'POST', {
    mode: 'upsert', products: [{ id: legacyId, description: '旧商品改描述' }],
  });
  assert.equal(legacyImport.products[0].description, '旧商品改描述');
  await request(importedProductPath, admin, 'PATCH', { maxNatRules: 0 }, 409);
  await request(importedProductPath, admin, 'PATCH', { active: false });
  await request(importedProductPath, admin, 'PATCH', { active: true }, 409);
  assert.equal((await request(importedProductPath, admin, 'PATCH', { active: true, ...limits })).active, true);

  const delivery = env.store.write(db => {
    const order = addRow(db, 'orders', {
      userId: customerId, type: '新订单', status: 'provisioning', quantity: 2, instanceIds: [instanceId, null],
      product: product.data.data, productId: product.data.data.id, provisionStatus: 'queued', total: 3960,
      templateSelection: { asset: { url: 'https://example.test/private-manifest' } },
    });
    const template = addRow(db, 'asyncJobs', {
      type: 'node_template_import', status: 'running', payload: { sizeBytes: 1024 },
      progress: { phase: 'downloading', bytes: 384, total: 1024, percent: 38 },
    });
    const provision = addRow(db, 'asyncJobs', {
      type: 'provision_instance', targetType: 'order', targetId: String(order.id), status: 'pending',
      payload: { index: 1, templateJobId: template.id },
    });
    return { orderId: order.id, provisionId: provision.id };
  });
  const initialDelivery = await request('/instances?kind=cloud&includeDelivery=1', customer);
  assert.equal(initialDelivery.instances.some(row => row.id === instanceId), true);
  assert.equal(initialDelivery.pendingOrders[0].id, delivery.orderId);
  assert.deepEqual(initialDelivery.pendingOrders[0].templateProgress, { phase: 'downloading', bytes: 384, total: 1024, percent: 38 });
  assert.equal(initialDelivery.pendingOrders[0].deliveryActive, true);
  assert.equal(initialDelivery.pendingOrders[0].templateSelection, undefined);
  assert.deepEqual((await request('/orders?deliveryKind=all', customer)).map(row => row.id), [delivery.orderId]);
  assert.deepEqual(await request('/orders?deliveryKind=cloud', secondCustomer), []);
  assert.deepEqual(await request('/orders?deliveryKind=dedicated', customer), []);
  assert.deepEqual(await request('/orders?deliveryKind=all', secondCustomer), []);
  env.store.write(db => {
    Object.assign(db.asyncJobs.find(job => job.id === delivery.provisionId), { status: 'failed' });
    Object.assign(db.orders.find(row => row.id === delivery.orderId), { provisionStatus: 'failed' });
  });
  assert.equal((await request('/orders?deliveryKind=cloud', customer))[0].deliveryActive, false);
  env.store.write(db => {
    Object.assign(db.orders.find(row => row.id === delivery.orderId), { status: 'fulfilled' });
  });
  assert.deepEqual(await request('/orders?deliveryKind=cloud', customer), []);

  await request(productPath, admin, 'PATCH', { active: false });
  const forceDelete = await call(env.base, `${productPath}?force=1`, { method: 'DELETE', expect: 200 }, admin);
  assert.deepEqual(forceDelete.data.data, { id: product.data.data.id });
  assert.ok(!(await call(env.base, '/admin/products', {}, admin)).data.data.some(row => row.id === product.data.data.id));
  assert.ok(!(await call(env.base, '/products')).data.data.some(row => row.id === product.data.data.id));
  const archivedProduct = env.store.read().products.find(row => row.id === product.data.data.id);
  assert.equal(archivedProduct.catalogDeletedAt !== undefined, true);
  assert.equal((await call(env.base, `/orders/${bought.data.data.id}`, {}, customer)).data.data.id, bought.data.data.id);
  assert.equal((await call(env.base, `/instances/${instanceId}`, {}, customer)).data.data.id, instanceId);
  await call(env.base, productPath, { method: 'PATCH', body: { active: true }, expect: 404 }, admin);
  console.log('API smoke passed');
} finally { env.server.close(); await rm(env.root, { recursive:true, force:true }); }

