import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { addRow, addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';
import { runJobs } from '../src/jobs.mjs';
import { runLifecycle, processLifecycleActions } from '../src/lifecycle.mjs';
import { SecretVault } from '../src/vault.mjs';
import { PveDriver } from '../src/compute/pve-driver.mjs';
import { withInstanceLock } from '../src/snapshot-backup.mjs';

async function call(base, path, options = {}, state = {}) {
  const headers = { ...options.headers, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...(state.cookie ? { cookie: state.cookie } : {}), ...(state.csrf ? { 'x-csrf-token': state.csrf } : {}) };
  const response = await fetch(base + '/api/v1' + path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json();
  const cookie = response.headers.get('set-cookie');
  if (cookie) state.cookie = cookie.split(';')[0];
  if (data.data?.csrf) state.csrf = data.data.csrf;
  return { response, data };
}

test('dashboard finds upcoming expirations beyond the five recent instances for this customer only', async () => {
  const store = await createTestStore();
  const credentials = { email: 'expiry@example.test', password: 'expiry-customer-password' };
  const expected = store.write(db => {
    const owner = addUser(db, { ...credentials, name: 'Owner' });
    const other = addUser(db, { email: 'other@example.test', password: 'other-customer-password', name: 'Other' });
    const add = (days, fields = {}) => addRow(db, 'instances', {
      userId: owner.id, name: 'Server', kind: 'cloud', status: 'active',
      expiresAt: new Date(Date.now() + days * 86400000).toISOString(), ...fields,
    }).id;
    const first = add(1, { kind: 'dedicated' });
    const second = add(7, { status: 'stopped' });
    add(1, { userId: other.id });
    add(1, { status: 'deleted' });
    add(1, { recordRemovedAt: new Date().toISOString() });
    add(1, { lifecycleAction: 'refund_destroy' });
    add(1, { expiresAt: '' });
    add(-1);
    add(8);
    return [first, second];
  });
  const server = createServer(createApp({ store, secureCookie: false }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const customer = {};
    await call(base, '/login', { method: 'POST', body: credentials }, customer);
    const { data: { data } } = await call(base, '/dashboard', {}, customer);
    assert.equal(data.instances.length, 5);
    assert.deepEqual(data.expiringInstances.map(row => row.id), expected);
  } finally {
    server.close();
  }
});

test('customer cloud power status reflects PVE without changing the stored instance status', async () => {
  const store = await createTestStore();
  const statuses = new Map([['201', 'running'], ['202', 'stopped']]);
  const statusCalls = [];
  const directPve = {
    config: async vmid => ({ description: vmid === '204' ? 'idc-instance:other' : `idc-instance:vm-${vmid}` }),
    status: async vmid => {
      statusCalls.push(vmid);
      if (!statuses.has(vmid)) throw new Error('PVE unavailable');
      return { status: statuses.get(vmid) };
    },
  };
  const ids = store.write(db => {
    const owner = addUser(db, { email: 'power@example.test', name: 'Owner', password: 'power-owner-password-123' });
    const other = addUser(db, { email: 'other@example.test', name: 'Other', password: 'power-other-password-123' });
    const add = (vmid, status, fields = {}) => addRow(db, 'instances', {
      userId: owner.id, kind: 'cloud', status, expiresAt: '', name: `cloud-${vmid}`,
      pve: { nodeId: 'direct', vmid, identity: `vm-${vmid}` }, ...fields,
    }).id;
    const tracked = [add('201', 'stopped'), add('202', 'running'), add('203', 'active'), add('204', 'active')];
    add('205', 'active', { userId: other.id });
    add('206', 'suspended');
    add('207', 'stopped', { lifecycleAction: 'refund_destroy' });
    add('208', 'deleted');
    return tracked;
  });
  const server = createServer(createApp({ store, directPve, bootstrapAdmin: false }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'power@example.test', password: 'power-owner-password-123' } }, customer);
    const read = async () => {
      const { response, data } = await call(base, '/instances/power-status', {}, customer);
      assert.equal(response.status, 200);
      return data.data.sort((a, b) => a.id - b.id);
    };
    assert.deepEqual(await read(), [
      { id: ids[0], powerStatus: 'running' },
      { id: ids[1], powerStatus: 'stopped' },
      { id: ids[2], powerStatus: null },
      { id: ids[3], powerStatus: null },
    ]);
    assert.deepEqual(statusCalls.sort(), ['201', '202', '203']);
    statuses.set('201', 'stopped');
    assert.equal((await read())[0].powerStatus, 'stopped');
    assert.deepEqual(ids.map(id => store.read().instances.find(row => row.id === id).status), ['stopped', 'running', 'active', 'active']);
  } finally {
    server.close();
  }
});

test('customers can power, reset password, resize and rescue their cloud instance', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-instance-ops-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  const calls = [];
  let diskGB = 10;
  const directPve = {
    nodeName: 'pve',
    status: async () => ({ status: 'running' }),
    nextVmId: async () => '200',
    create: async (options) => ({ vmid: options.vmid, name: options.name }),
    setDiskIoLimits: async () => ({ status: 'applied' }),
    start: async (vmid) => { calls.push(['start', vmid]); },
    stop: async (vmid) => { calls.push(['stop', vmid]); },
    reboot: async (vmid) => { calls.push(['reboot', vmid]); },
    agentSetPassword: async (vmid, user, password) => { calls.push(['password', vmid, user, password]); },
    configure: async (vmid, body) => { calls.push(['configure', vmid, body]); },
    resizeSystemDisk: async (vmid, size) => { calls.push(['resize', vmid, size]); diskGB = size; },
    rescue: async (vmid, options) => { calls.push(['rescue', vmid, options.mode]); },
    destroy: async () => ({}),
  };
  const app = createApp({ store, directPve, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const product = await call(base, '/admin/products', { method: 'POST', body: { name: 'Ops VM', kind: 'cloud', region: 'HK', family: 'General', monthlyPrice: 1000, stock: 1, cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 1000, images: ['Ubuntu'], maxNatRules: 0, maxSnapshots: 0, maxBackups: 0, active: true } }, admin);
    await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    const users = await call(base, '/admin/users', {}, admin);
    const customerId = users.data.data.find((row) => row.email === 'user@example.test').id;
    await call(base, `/admin/users/${customerId}/credit`, { method: 'POST', body: { amount: 1000, note: 'test', requestId: 'ops-credit-1234' } }, admin);
    const order = await call(base, '/orders', { method: 'POST', body: { productId: product.data.data.id, months: 1, quantity: 1, image: 'Ubuntu', requestId: 'ops-order-1234' } }, customer);
    await call(base, `/admin/orders/${order.data.data.id}/pve-provision`, { method: 'POST', body: { importFrom: '/tmp/ubuntu.img' } }, admin);
    await runJobs(store, app.jobHandlers);
    const instances = await call(base, '/instances', {}, customer);
    const id = instances.data.data[0].id;
    const started = await call(base, `/instances/${id}/power`, { method: 'POST', body: { action: 'start' } }, customer);
    assert.equal(started.response.status, 200);
    const password = await call(base, `/instances/${id}/password`, { method: 'POST', body: { password: 'new-root-password-123' } }, customer);
    assert.equal(password.response.status, 200);
    assert.equal(password.data.data.passwordMethod, 'guest-agent');
    assert.equal(password.data.data.rootPasswordSet, true);
    assert.equal(JSON.stringify(password.data).includes('new-root-password-123'), false);
    store.write(db => Object.assign(db.instances.find(row => row.id === id), { initialUser: 'Administrator', guestOsFamily: 'windows' }));
    const weakWindowsPassword = await call(base, `/instances/${id}/password`, { method: 'POST', body: { password: 'alllowercasepassword' } }, customer);
    assert.equal(weakWindowsPassword.data.error.code, 'INVALID_WINDOWS_PASSWORD');
    const windowsPassword = await call(base, `/instances/${id}/password`, { method: 'POST', body: { password: 'Windows#Pass55' } }, customer);
    assert.equal(windowsPassword.response.status, 200);
    assert.ok(calls.some(call => call[0] === 'password' && call[2] === 'Administrator' && call[3] === 'Windows#Pass55'));
    const credentials = await call(base, `/instances/${id}/credentials`, {}, customer);
    assert.equal(credentials.data.data.username, 'Administrator');
    directPve.config = async () => ({ scsi0: 'local-lvm:vm-200-disk-0,size=' + diskGB + 'G' });
    const unpriced = await call(base, `/instances/${id}/resize-disk`, { method: 'POST', body: { sizeGB: 20 } }, customer);
    assert.equal(unpriced.data.error.code, 'SYSTEM_DISK_PRICE_UNAVAILABLE');
    store.write(db => { db.instances.find(row => row.id === id).product.addonPrices.dataDisk = 800; });
    const unfunded = await call(base, `/instances/${id}/resize-disk`, { method: 'POST', body: { sizeGB: 20 } }, customer);
    assert.equal(unfunded.data.error.code, 'INSUFFICIENT_FUNDS');
    assert.equal(diskGB, 10);
    await call(base, `/admin/users/${customerId}/credit`, { method: 'POST', body: { amount: 80, note: 'test', requestId: 'ops-disk-credit' } }, admin);
    const resize = await call(base, `/instances/${id}/resize-disk`, { method: 'POST', body: { sizeGB: 20, restartConfirmed: true } }, customer);
    assert.equal(resize.response.status, 200, JSON.stringify(resize.data));
    assert.equal(resize.data.data.restartStatus, 'restarted');
    assert.equal(resize.data.data.chargedCents, 80);
    assert.equal(resize.data.data.monthlyPrice, 1080);
    assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, 0);
    assert.deepEqual(calls.slice(-2).map(row => row[0]), ['resize', 'reboot']);
    await call(base, `/instances/${id}/rescue`, { method: 'POST', body: { mode: 'enter' } }, customer);
    assert.ok(calls.some((call) => call[0] === 'start'));
    assert.ok(calls.some((call) => call[0] === 'password'));
    assert.ok(calls.some((call) => call[0] === 'resize' && call[2] === 20));
    assert.ok(calls.some((call) => call[0] === 'rescue' && call[2] === 'enter'));
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('customer reinstall uses the mapped template and keeps the real VM network, shape and root password', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-reinstall-'));
  const store = await createTestStore();
  const vault = new SecretVault('customer-reinstall-test-vault-key-32');
  const user = store.write(db => addUser(db, { email: 'reinstall@example.test', name: 'Reinstall', password: 'reinstall-password-123' }));
  const calls = [];
  const liveConfig = {
    name: 'cloud-test-401', cores: 2, memory: 4096,
    scsi0: 'local-lvm:vm-401-disk-0,size=20G',
    scsi1: 'local-lvm:vm-401-disk-1,size=100G',
    net0: 'virtio=BC:24:11:AA:BB:01,bridge=vmbr0,rate=125',
    net1: 'virtio=BC:24:11:AA:BB:02,bridge=vmbr1',
    ipconfig0: 'ip=192.0.2.41/24,gw=192.0.2.1',
    ipconfig1: 'ip6=2001:db8::41/64,gw6=2001:db8::1',
    sshkeys: encodeURIComponent('ssh-ed25519 AAAATEST customer@example.test'),
    nameserver: '192.0.2.53',
  };
  const directPve = new PveDriver();
  directPve.config = async vmid => { calls.push(['config', String(vmid)]); return liveConfig; };
  directPve.reinstall = async (vmid, options) => { calls.push(['reinstall', String(vmid), options]); };
  const instance = store.write(db => {
    const product = { name: 'Ubuntu test', kind: 'cloud', images: ['Ubuntu-24.04'], pveImageSources: { 'Ubuntu-24.04': 'template:9000' }, cpu: 2, memory: 4, disk: 20, bandwidth: 1000 };
    return addRow(db, 'instances', {
      userId: user.id, kind: 'cloud', name: 'cloud-test-401', status: 'active', node: 'direct', deletionLocked: true,
      product, image: 'Ubuntu-24.04', ip: '192.0.2.41', ipv6: '2001:db8::41',
      initialUser: 'root', initialPasswordEnc: vault.encrypt('OldRoot-Password123!'),
      dualNic: true, bridge1: 'vmbr1', networkProfile: { bridge: 'vmbr0', bridge1: 'vmbr1', gateway: '192.0.2.1', prefix: 24, ipv6Gateway: '2001:db8::1', ipv6Prefix: 64 },
      pve: { nodeId: 'direct', node: 'pve', vmid: '401', name: 'cloud-test-401' },
      options: { dataDisk: 100, ipv4: 1, ipv6: 1, securityGroup: false, discountCode: '' },
    });
  });
  const app = createApp({ store, vault, directPve, bootstrapAdmin: false, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'reinstall@example.test', password: 'reinstall-password-123' } }, customer);
    const detail = await call(base, '/instances/' + instance.id, {}, customer);
    assert.equal(detail.response.status, 200);
    assert.equal(detail.data.data.capabilities.reinstall, true);
    calls.length = 0;
    const response = await call(base, `/instances/${instance.id}/reinstall`, { method: 'POST', body: {} }, customer);
    assert.equal(response.response.status, 200, JSON.stringify(response.data));
    assert.equal(response.data.data.image, 'Ubuntu-24.04');
    assert.equal(response.data.data.deletionLocked, true);
    assert.equal(calls[0][0], 'config');
    const [, vmid, options] = calls[1];
    assert.equal(vmid, '401');
    assert.equal(options.templateVmid, '9000');
    assert.equal(options.cloudUser, 'root');
    assert.match(options.password, /^OldRoot-Password123!$/);
    assert.equal(options.cores, 2);
    assert.equal(options.memoryMB, 4096);
    assert.equal(options.diskGB, 20);
    assert.equal(options.bridge, 'vmbr0');
    assert.equal(options.bridge1, 'vmbr1');
    assert.equal(options.vlanTag, undefined);
    assert.equal(options.bandwidthMbps, 1000);
    assert.equal(options.ipconfig0, liveConfig.ipconfig0);
    assert.equal(options.ipconfig1, liveConfig.ipconfig1);
    assert.equal(options.mac, 'BC:24:11:AA:BB:01');
    assert.equal(options.mac1, 'BC:24:11:AA:BB:02');
    assert.equal(vault.decrypt(store.read().instances.find(row => row.id === instance.id).initialPasswordEnc), 'OldRoot-Password123!');
    const changedImage = await call(base, `/instances/${instance.id}/reinstall`, { method: 'POST', body: { image: 'Not-Mapped' } }, customer);
    assert.equal(changedImage.response.status, 400);
    assert.equal(calls.filter(([name]) => name === 'reinstall').length, 1);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('GET /instances/:id/metrics and PATCH remark/autoTrafficPurchase work for Zouter detail UI', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-metrics-'));
  const store = await createTestStore();
  store.write((db) => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    const cust = addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-1234', role: 'customer' });
    cust.balance = 50000;
  });
  const directPve = {
    nodeName: 'pve',
    nextVmId: async () => '401',
    create: async (opts) => ({ vmid: opts.vmid, name: opts.name }),
    start: async () => ({}),
    status: async () => ({ status: 'running', cpu: 0.12, mem: 512 * 1024 ** 2, maxmem: 1024 ** 3, uptime: 3600 }),
    metrics: async () => ([
      { time: 1700000000, cpu: 0.1, mem: 400 * 1024 ** 2, maxmem: 1024 ** 3, netin: 100000, netout: 200000, diskread: 1024, diskwrite: 2048 },
      { time: 1700000060, cpu: 0.12, mem: 512 * 1024 ** 2, maxmem: 1024 ** 3, netin: 150000, netout: 250000, diskread: 2048, diskwrite: 4096 },
      { time: 1700000120 },
      { time: 1700000180, cpu: 0, netout: 123456 },
    ]),
  };
  const app = createApp({ store, directPve, bootstrapAdmin: false });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const admin = {};
    const cust = {};
    const login = async (email, password, s) => {
      const r = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: email, password }) });
      s.cookie = r.headers.get('set-cookie').split(';')[0];
      s.csrf = (await r.json()).data.csrf;
    };
    await login('admin@example.test', 'admin-password-123', admin);
    await login('user@example.test', 'user-password-1234', cust);
    const prod = await (await fetch(base + '/admin/products', {
      method: 'POST', headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'HK BGP', kind: 'cloud', region: '香港', family: 'BGP', monthlyPrice: 1980, stock: 5, cpu: 1, memory: 1, disk: 15, bandwidth: 1000, traffic: 2048, images: ['Ubuntu-22.04'], maxNatRules: 0, maxSnapshots: 0, maxBackups: 0, active: true, upgradeUnitPrices: { traffic: 1 } }),
    })).json();
    const order = await (await fetch(base + '/orders', {
      method: 'POST', headers: { cookie: cust.cookie, 'x-csrf-token': cust.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ productId: prod.data.id, months: 1, quantity: 1, image: 'Ubuntu-22.04', requestId: 'zouter-ui-order-1' }),
    })).json();
    await fetch(base + `/admin/orders/${order.data.id}/pve-provision`, {
      method: 'POST', headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ importFrom: '/tmp/u.img' }),
    });
    await runJobs(store, app.jobHandlers);
    const inst = (await (await fetch(base + '/instances', { headers: { cookie: cust.cookie } })).json()).data[0];

    const mRes = await fetch(base + `/instances/${inst.id}/metrics?timeframe=hour`, { headers: { cookie: cust.cookie } });
    assert.equal(mRes.status, 200);
    const m = (await mRes.json()).data;
    assert.equal(m.source, 'pve');
    assert.equal(m.live.status, 'running');
    assert.equal(m.points.length, 4);
    assert.equal(m.points[1].cpu, 12);
    assert.equal(m.points[2].time, 1700000120000);
    assert.equal(m.points[2].cpu, null);
    assert.equal(m.points[3].cpu, 0);
    assert.equal(m.points[3].memUsedGB, null);
    assert.equal(m.points[3].netOutMbps, 0.988);

    const releaseMetricsLock = Promise.withResolvers();
    const heldLock = withInstanceLock(store, inst.id, () => releaseMetricsLock.promise);
    const concurrentMetrics = await fetch(base + "/instances/" + inst.id + "/metrics?timeframe=hour", { headers: { cookie: cust.cookie } });
    assert.equal(concurrentMetrics.status, 200);
    releaseMetricsLock.resolve();
    await heldLock;

    const pRes = await fetch(base + `/instances/${inst.id}`, {
      method: 'PATCH', headers: { cookie: cust.cookie, 'x-csrf-token': cust.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ remark: '主力节点', autoTrafficPurchase: true, autoTrafficPackageGB: 10, autoTrafficCycleLimitCents: 500 }),
    });
    assert.equal(pRes.status, 200);
    const patched = (await pRes.json()).data;
    assert.equal(patched.remark, '主力节点');
    assert.equal(patched.autoTrafficPurchase, true);

    store.write(db => { db.instances.find(row => row.id === inst.id).trafficPurchaseError = '钱包余额不足'; });
    const disabled = await call(base.replace(/\/api\/v1$/, ''), `/instances/${inst.id}`, {
      method: 'PATCH', body: { autoTrafficPurchase: false },
    }, cust);
    assert.equal(disabled.response.status, 200);
    assert.equal(disabled.data.data.autoTrafficPurchase, false);
    assert.equal(disabled.data.data.autoTrafficPackageGB, 10);
    assert.equal(disabled.data.data.autoTrafficCycleLimitCents, 500);
    assert.equal(disabled.data.data.trafficPurchaseError, undefined);

    const path = '/instances/' + inst.id + '/traffic-packages';
    const before = (await call(base.replace(/\/api\/v1$/, ''), '/wallet', {}, cust)).data.data.balance;
    const body = { packageGB: 50, totalCents: 50, resetAt: inst.trafficResetAt, requestId: 'manual-traffic-1' };
    const buy = changes => call(base.replace(/\/api\/v1$/, ''), path, { method: 'POST', body: { ...body, ...changes } }, cust);
    assert.equal((await buy({ totalCents: 1 })).response.status, 409);
    assert.equal((await buy({ resetAt: new Date().toISOString() })).response.status, 409);
    const purchase = await buy();
    assert.equal(purchase.response.status, 200, JSON.stringify(purchase.data));
    assert.equal(purchase.data.data.order.type, '流量包订单');
    assert.equal(purchase.data.data.instance.trafficLimitBytes, (2048 + 50) * 1024 ** 3);
    assert.equal(purchase.data.data.instance.monthlyPrice, inst.monthlyPrice);
    assert.equal(purchase.data.data.instance.trafficPurchaseSpentCents || 0, 0);
    assert.equal((await buy()).data.data.order.id, purchase.data.data.order.id);
    assert.equal((await call(base.replace(/\/api\/v1$/, ''), '/wallet', {}, cust)).data.data.balance, before - 50);
    store.write(db => { db.instances.find(row => row.id === inst.id).trafficResetAt = new Date().toISOString(); });
    runLifecycle(store);
    assert.equal(store.read().instances.find(row => row.id === inst.id).trafficLimitBytes, 2048 * 1024 ** 3);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});


test('customers can upgrade and downgrade CPU, memory, bandwidth (PVE rate MB/s) and traffic automatically', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-upgrade-auto-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-1234' }));
  const calls = [];
  let vmDescription;
  let failConfigure = false;
  let power = 'running';
  let failStart = false;
  const powerEvents = [];
  let pendingOnNode = false;
  let appliedBeforeRestart;
  let onStatus;
  const liveConfig = {
    cores: 1, memory: 1024, net0: 'virtio=AA:BB:CC:DD:EE:01,bridge=vmbr0,rate=12.5', ipconfig0: 'ip=dhcp',
    net1: 'virtio=AA:BB:CC:DD:EE:02,bridge=vmbr0,rate=12.5', ipconfig1: 'ip=10.0.0.12/24',
  };
  const directPve = {
    nodeName: 'pve',
    nextVmId: async () => '250',
    create: async (options) => { vmDescription = 'idc-instance:' + options.vmIdentity; return { vmid: options.vmid, name: options.name }; },
    start: async () => {
      powerEvents.push('start');
      if (failStart) throw Error('start timeout');
      appliedBeforeRestart = undefined;
      power = 'running';
      return { status: power };
    },
    shutdown: async () => { powerEvents.push('shutdown'); power = 'stopped'; return { status: power }; },
    status: async () => { if (onStatus) await onStatus(); return { status: power }; },
    config: async () => ({ description: vmDescription, ...liveConfig }),
    currentConfig: async () => ({ description: vmDescription, ...(appliedBeforeRestart || liveConfig) }),
    setDiskIoLimits: async () => ({ status: 'applied' }),
    configure: async (vmid, body) => {
      calls.push({ vmid, body });
      if (failConfigure) throw Object.assign(new Error('node acknowledgement timed out'), { code: 'PVE_TIMEOUT' });
      if (pendingOnNode) appliedBeforeRestart = { ...liveConfig };
      Object.assign(liveConfig, body);
      return {};
    },
    destroy: async () => ({}),
  };
  const app = createApp({ store, directPve, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    const product = await call(base, '/admin/products', {
      method: 'POST',
      body: { name: 'Upgrade VM', kind: 'cloud', region: 'HK', family: 'General', monthlyPrice: 1000, stock: 2, cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 1000, images: ['Ubuntu'], maxNatRules: 0, maxSnapshots: 0, maxBackups: 0, active: true },
    }, admin);
    await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-1234' } }, customer);
    const users = await call(base, '/admin/users', {}, admin);
    const customerId = users.data.data.find((row) => row.email === 'user@example.test').id;
    await call(base, `/admin/users/${customerId}/credit`, { method: 'POST', body: { amount: 20000, note: 'topup', requestId: 'upg-credit-12345' } }, admin);

    const order = await call(base, '/orders', {
      method: 'POST',
      body: { productId: product.data.data.id, months: 1, quantity: 1, image: 'Ubuntu', requestId: 'upg-order-12345' },
    }, customer);
    await call(base, `/admin/orders/${order.data.data.id}/pve-provision`, { method: 'POST', body: { importFrom: '/tmp/u.img' } }, admin);
    await runJobs(store, app.jobHandlers);
    const inst = (await call(base, '/instances', {}, customer)).data.data[0];

    const optsRes = await call(base, `/instances/${inst.id}/upgrade-options`, {}, customer);
    assert.equal(optsRes.response.status, 200);
    assert.equal(optsRes.data.data.current.bandwidth, 100);
    const beforeUnpriced = (await call(base, '/wallet', {}, customer)).data.data.balance;
    const unpriced = await call(base, '/instances/' + inst.id + '/upgrade', {
      method: 'POST', body: { bandwidth: 105, requestId: 'unpriced-bandwidth-001' },
    }, customer);
    assert.equal(unpriced.response.status, 409);
    assert.equal(unpriced.data.error.code, 'UPGRADE_PRICE_NOT_CONFIGURED');
    assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, beforeUnpriced);
    await call(base, `/admin/products/${product.data.data.id}`, {
      method: 'PATCH', body: { upgradeUnitPrices: { cpu: 500, memory: 300, bandwidth: 0, traffic: 1, unlimitedTraffic: 5000 } },
    }, admin);
    const freeBandwidth = await call(base, `/instances/${inst.id}/upgrade/quote`, {
      method: 'POST', body: { bandwidth: 200 },
    }, customer);
    assert.equal(freeBandwidth.data.data.monthlyDelta, 0);

    const beforeUnsupported = (await call(base, '/wallet', {}, customer)).data.data.balance;
    const unsupported = await call(base, `/instances/${inst.id}/upgrade`, {
      method: 'POST', body: { ddos: 20, requestId: 'unsupported-ddos-123456' },
    }, customer);
    assert.equal(unsupported.response.status, 409);
    assert.equal(unsupported.data.data, undefined);
    assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, beforeUnsupported);

    const quoteRes = await call(base, `/instances/${inst.id}/upgrade/quote`, {
      method: 'POST',
      body: { cpu: 4, memory: 4, bandwidth: 200, traffic: 2048 },
    }, customer);
    assert.equal(quoteRes.response.status, 200);
    assert.equal(quoteRes.data.data.changed, true);
    assert.ok(quoteRes.data.data.proratedCents > 0);

    // Creation locks a quote without debiting or touching the VM; payment applies it once.
    const beforeUpgrade = (await call(base, '/wallet', {}, customer)).data.data.balance;
    const beforeCalls = calls.length;
    const upgRes = await call(base, `/instances/${inst.id}/upgrade`, {
      method: 'POST',
      body: { cpu: 4, memory: 4, bandwidth: 200, traffic: 2048, requestId: 'upg-exec-123456' },
    }, customer);
    assert.equal(upgRes.response.status, 200, JSON.stringify(upgRes.data));
    assert.equal(upgRes.data.data.instance.product.cpu, 1);
    assert.equal(upgRes.data.data.order.status, 'unpaid');
    assert.equal(upgRes.data.data.order.upgradeBaseline, undefined);
    assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, beforeUpgrade);
    assert.equal(calls.length, beforeCalls);
    assert.equal(upgRes.data.data.order.type, '升降级订单');
    const payPath = `/orders/${upgRes.data.data.order.id}/pay`;
    store.write(db => { db.users.find(row => row.id === customerId).balance = 0; });
    assert.equal((await call(base, payPath, { method: 'POST', body: {} }, customer)).data.error.code, 'INSUFFICIENT_FUNDS');
    assert.equal(calls.length, beforeCalls);
    store.write(db => { db.users.find(row => row.id === customerId).balance = beforeUpgrade; });
    const paid = await call(base, payPath, { method: 'POST', body: {} }, customer);
    assert.equal(paid.response.status, 200, JSON.stringify(paid.data));
    assert.equal(paid.data.data.status, 'fulfilled');
    assert.deepEqual(powerEvents.slice(-2), ['shutdown', 'start']);
    assert.equal(power, 'running');
    const paidBalance = (await call(base, '/wallet', {}, customer)).data.data.balance;
    assert.equal((await call(base, payPath, { method: 'POST', body: {} }, customer)).data.data.status, 'fulfilled');
    assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, paidBalance);
    assert.equal(calls.length, beforeCalls + 1);
    assert.equal(store.read().instances.find(row => row.id === inst.id).product.cpu, 4);
    assert.equal(calls.at(-1).body.cores, 4);
    assert.equal(calls.at(-1).body.memory, 4096);
    assert.match(calls.at(-1).body.net0, /rate=25/);
    assert.equal(liveConfig.net1, 'virtio=AA:BB:CC:DD:EE:02,bridge=vmbr0');

    const partialDowngrade = await call(base, '/instances/' + inst.id + '/upgrade/quote', { method: 'POST', body: { cpu: 2 } }, customer);
    assert.equal(partialDowngrade.response.status, 200);
    assert.equal(partialDowngrade.data.data.target.memory, 4);
    // Execute Downgrade & verify wallet refund + PVE net0 rate update
    const beforeWallet = (await call(base, '/wallet', {}, customer)).data.data.balance;
    store.write(db => { db.instances.find(row => row.id === inst.id).nicBandwidthAllocation = { net0: 150 }; });
    const downRes = await call(base, `/instances/${inst.id}/upgrade`, {
      method: 'POST',
      body: { cpu: 2, memory: 2, bandwidth: 100, traffic: 1000, ddos: 10, requestId: 'down-exec-123456' },
    }, customer);
    assert.equal(downRes.response.status, 200, JSON.stringify(downRes.data));
    assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, beforeWallet);
    power = 'stopped';
    const beforePowerEvents = powerEvents.length;
    assert.equal((await call(base, `/orders/${downRes.data.data.order.id}/pay`, { method: 'POST', body: {} }, customer)).data.data.status, 'fulfilled');
    assert.equal(power, 'stopped');
    assert.equal(powerEvents.length, beforePowerEvents);
    assert.match(calls.at(-1).body.net0, /rate=12.5/);
    assert.equal(store.read().instances.find(row => row.id === inst.id).nicBandwidthAllocation, undefined,
      'a saved allocation superseded by downgrade is cleared, so a later upgrade cannot restore it');
    const afterWallet = (await call(base, '/wallet', {}, customer)).data.data.balance;
    assert.ok(afterWallet > beforeWallet, 'downgrade should refund prorated difference to wallet');

    // Unlimited traffic option (0 at end) uses separate upgradeUnitPrices.unlimitedTraffic pricing
    assert.equal(optsRes.data.data.options.traffic.at(-1), 0);
    assert.ok(optsRes.data.data.options.traffic.slice(0, -1).every((v) => v > 0));
    await call(base, `/admin/products/${product.data.data.id}`, {
      method: 'PATCH', body: { upgradeUnitPrices: { traffic: 1, unlimitedTraffic: 8000 } },
    }, admin);
    const unlimitedQuote = await call(base, `/instances/${inst.id}/upgrade/quote`, {
      method: 'POST', body: { traffic: 0 },
    }, customer);
    assert.equal(unlimitedQuote.response.status, 200);
    assert.equal(unlimitedQuote.data.data.monthlyDelta, 8000 - 1000);

    const beforeTimeout = (await call(base, '/wallet', {}, customer)).data.data.balance;
    const attempts = calls.length;
    failConfigure = true;
    const timed = { cpu: 4, requestId: 'upgrade-timeout-123' };
    const target = '/instances/' + inst.id + '/upgrade';
    power = 'running';
    const timeoutOrder = (await call(base, target, { method: 'POST', body: timed }, customer)).data.data.order;
    assert.equal((await call(base, `/orders/${timeoutOrder.id}/pay`, { method: 'POST', body: {} }, customer)).response.status, 502);
    const pendingBalance = (await call(base, '/wallet', {}, customer)).data.data.balance;
    assert.ok(pendingBalance < beforeTimeout);
    const row = store.read().orders.find(r => r.provisionStatus === 'reconciliation_required');
    assert.equal(store.read().instances.find(r => r.id === inst.id).product.cpu, 2);
    assert.equal((await call(base, target, { method: 'POST', body: timed }, customer)).data.data.order.id, timeoutOrder.id);
    assert.equal((await call(base, `/orders/${timeoutOrder.id}/pay`, { method: 'POST', body: {} }, customer)).data.data.provisionStatus, 'reconciliation_required');
    assert.equal((await call(base, target, { method: 'POST', body: { ...timed, requestId: 'other-attempt-123' } }, customer)).response.status, 409);
    assert.equal(calls.length, attempts + 1);
    const orderView = await call(base, '/orders/' + row.id, {}, customer);
    assert.equal(orderView.data.data.hardwareVerification, undefined);
    const review = '/admin/orders/' + row.id + '/reconcile-hardware';
    assert.equal((await call(base, review, { method: 'POST', body: { confirmed: true } }, customer)).response.status, 403);
    store.write(db => { db.users.find(user => user.id === customerId).role = 'admin'; });
    assert.equal((await call(base, '/admin/orders', {}, admin)).data.data.find(order => order.id === row.id).canReconcileHardware, true);
    assert.equal(calls.length, attempts + 1);
    assert.equal(power, 'stopped');
    liveConfig.cores = 3;
    assert.equal((await call(base, review, { method: 'POST', body: { confirmed: true } }, admin)).response.status, 409);
    assert.equal(calls.length, attempts + 1, 'an unrelated change is not overwritten during recovery');
    liveConfig.cores = 2;
    failConfigure = false;
    failStart = true;
    assert.equal((await call(base, review, { method: 'POST', body: { confirmed: true } }, admin)).response.status, 502);
    assert.equal(liveConfig.cores, 4, 'the paid change can resume when the node still has the original configuration');
    assert.equal(calls.length, attempts + 2);
    assert.equal(store.read().instances.find(r => r.id === inst.id).product.cpu, 2);
    failStart = false;
    assert.equal((await call(base, review, { method: 'POST', body: { confirmed: true } }, admin)).data.data.status, 'fulfilled');
    assert.equal(power, 'running');
    assert.equal(calls.length, attempts + 2, 'configuration is not submitted again after a startup failure');
    assert.equal((await call(base, review, { method: 'POST', body: { confirmed: true } }, admin)).data.data.status, 'fulfilled');
    assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, pendingBalance);
    assert.equal(store.read().instances.find(r => r.id === inst.id).product.cpu, 4);

    const gb = 1024 ** 3;
    await call(base, `/admin/products/${product.data.data.id}`, {
      method: 'PATCH', body: { upgradeUnitPrices: { traffic: 1, unlimitedTraffic: 1000 } },
    }, admin);
    store.write(db => Object.assign(db.instances.find(r => r.id === inst.id), {
      autoTrafficAddedBytes: 5 * gb, autoTrafficBaseLimitBytes: 1000 * gb, trafficLimitBytes: 1005 * gb,
      trafficUsedBytes: 1005 * gb, lifecycleAction: 'suspend_traffic', lifecycleActionAt: new Date().toISOString(), suspendReason: 'traffic_limit',
    }));
    const unlimited = await call(base, target, { method: 'POST', body: { traffic: 0 } }, customer);
    assert.equal(unlimited.response.status, 200, JSON.stringify(unlimited.data));
    const eventsBeforeTraffic = powerEvents.length;
    assert.equal((await call(base, `/orders/${unlimited.data.data.order.id}/pay`, { method: 'POST', body: {} }, customer)).data.data.status, 'fulfilled');
    assert.equal(store.read().instances.find(r => r.id === inst.id).trafficLimitBytes, 0);
    assert.equal(store.read().instances.find(r => r.id === inst.id).lifecycleAction, '');
    const finite = await call(base, target, { method: 'POST', body: { traffic: 1000 } }, customer);
    assert.equal(finite.response.status, 200, JSON.stringify(finite.data));
    assert.equal((await call(base, `/orders/${finite.data.data.order.id}/pay`, { method: 'POST', body: {} }, customer)).data.data.status, 'fulfilled');
    assert.equal(store.read().instances.find(r => r.id === inst.id).trafficLimitBytes, 1005 * gb, 'paid quota remains available until the cycle resets');
    assert.equal(powerEvents.length, eventsBeforeTraffic, 'software quota changes need no restart');
    await processLifecycleActions(store, { driverFor: () => directPve });

    failConfigure = false;
    const createChange = async (body = { cpu: 8 }) => {
      const result = await call(base, target, { method: 'POST', body }, customer);
      assert.equal(result.response.status, 200, JSON.stringify(result.data));
      return result.data.data.order;
    };
    const stockBefore = store.read().products.find(row => row.id === product.data.data.id).stock;
    const unchangedBalance = (await call(base, '/wallet', {}, customer)).data.data.balance;
    const cancelled = await createChange();
    assert.equal((await call(base, `/orders/${cancelled.id}/cancel`, { method: 'POST', body: {} }, customer)).data.data.status, 'cancelled');
    assert.equal(store.read().products.find(row => row.id === product.data.data.id).stock, stockBefore);
    assert.equal((await call(base, `/orders/${cancelled.id}/pay`, { method: 'POST', body: {} }, customer)).response.status, 409);
    const expired = await createChange();
    store.write(db => {
      db.orders.find(row => row.id === expired.id).lockedUntil = new Date(Date.now() - 1000).toISOString();
      db.instances.find(row => row.id === inst.id).trafficUsedBytes = 0;
    });
    assert.equal((await call(base, `/orders/${expired.id}/pay`, { method: 'POST', body: {} }, customer)).response.status, 409);
    runLifecycle(store);
    await processLifecycleActions(store, { driverFor: () => directPve });
    assert.equal(store.read().orders.find(row => row.id === expired.id).status, 'cancelled');
    assert.equal(store.read().products.find(row => row.id === product.data.data.id).stock, stockBefore);

    const stale = await createChange();
    store.write(db => { const row = db.instances.find(row => row.id === inst.id); row.expiresAt = new Date(Date.parse(row.expiresAt) + 86400000).toISOString(); });
    assert.equal((await call(base, `/orders/${stale.id}/pay`, { method: 'POST', body: {} }, customer)).response.status, 409);
    await call(base, `/orders/${stale.id}/cancel`, { method: 'POST', body: {} }, customer);
    assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, unchangedBalance);

    const free = await createChange({ bandwidth: 200 });
    assert.equal(free.total, 0);
    pendingOnNode = true;
    assert.equal((await call(base, `/orders/${free.id}/pay`, { method: 'POST', body: {} }, customer)).data.data.status, 'fulfilled');
    assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, unchangedBalance);
    assert.deepEqual(powerEvents.slice(-2), ['shutdown', 'start']);
    pendingOnNode = false;

    const race = await createChange();
    const callsBeforeRace = calls.length;
    onStatus = async () => {
      onStatus = undefined;
      assert.equal((await call(base, `/orders/${race.id}/cancel`, { method: 'POST', body: {} }, customer)).data.data.status, 'cancelled');
    };
    assert.equal((await call(base, `/orders/${race.id}/pay`, { method: 'POST', body: {} }, customer)).response.status, 409);
    assert.equal(calls.length, callsBeforeRace);
    assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, unchangedBalance);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('system disk billing prorates added GB, charges once and reconciles only the original boot volume', async t => {
  const store = await createTestStore();
  const credentials = { email: 'disk@example.test', password: 'disk-user-password' };
  const operator = { email: 'admin@example.test', password: 'disk-admin-password' };
  const id = store.write(db => {
    addUser(db, { ...operator, name: 'Admin', role: 'admin' });
    const owner = addUser(db, { ...credentials, name: 'Owner' });
    owner.balance = 5000;
    return addRow(db, 'instances', {
      userId: owner.id, productId: 1, kind: 'cloud', status: 'active', name: 'disk-502',
      product: { disk: 20, monthlyPrice: 1000, addonPrices: { dataDisk: 800 } },
      spec: { disk: 20 }, options: { dataDisk: 100 }, monthlyPrice: 1000,
      expiresAt: new Date(Date.now() + 15 * 86400000).toISOString(),
      pve: { nodeId: 'direct', vmid: '502', dataDiskSlot: 'scsi0' },
    }).id;
  });
  const config = { digest: 'config-version', boot: 'order=virtio0;scsi0',
    virtio0: 'local:vm-502-disk-0,size=20G', scsi0: 'local:vm-502-disk-1,size=100G' };
  const calls = [];
  const directPve = new PveDriver();
  directPve.client = {
    vmConfig: async () => ({ ...config }),
    resizeDisk: async (node, vmid, slot, size, { digest }) => {
      calls.push([slot, size, digest, store.read().users.find(u => u.email === credentials.email).balance]);
      if (size === '55G') throw Error('timeout');
      config[slot] = 'local:vm-502-disk-0,size=' + size;
    },
  };
  const server = createServer(createApp({ store, directPve, bootstrapAdmin: false }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const customer = {}, admin = {};
  const post = (path, body, actor = customer) => call(base, path, { method: 'POST', body }, actor);
  await post('/login', credentials);
  await post('/login', operator, admin);
  const path = '/instances/' + id;
  const resize = body => post(path + '/resize-disk', body);
  const buy = { sizeGB: 35, requestId: 'system-disk-35', maxChargeCents: 60, monthlyDelta: 120 };
  assert.equal((await resize({ ...buy, maxChargeCents: 59 })).response.status, 409);
  const result = await resize(buy);
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  const { order, chargedCents, monthlyDelta, monthlyPrice, product, spec } = result.data.data;
  assert.equal(chargedCents, 60);
  assert.equal(monthlyDelta, 120);
  assert.equal(monthlyPrice, 1120);
  assert.equal(product.disk, 35);
  assert.equal(spec.disk, 35);
  assert.equal(order.status, 'fulfilled');
  assert.equal((await resize(buy)).data.data.order.id, order.id);
  assert.equal((await resize({ ...buy, sizeGB: 55 })).response.status, 409);
  assert.deepEqual(calls, [['virtio0', '35G', 'config-version', 4940]]);
  const renewal = await post(path + '/renew', { months: 1, requestId: 'renew-after-resize' });
  assert.equal(renewal.data.data.order.total, 1120);

  store.write(db => { db.instances[0].expiresAt = ''; });
  const timed = { sizeGB: 55, requestId: 'system-disk-55' };
  assert.equal((await resize(timed)).data.error.code, 'INSTANCE_BILLING_RECONCILIATION_REQUIRED');
  assert.equal((await resize(timed)).data.error.code, 'INSTANCE_BILLING_PENDING');
  assert.equal((await resize({ sizeGB: 75 })).data.error.code, 'INSTANCE_BILLING_PENDING');
  assert.equal(store.read().instances[0].product.disk, 35);
  const pending = store.read().orders.find(row => row.requestedSystemDiskGB === 55);
  const reconcile = () => post('/admin/orders/' + pending.id + '/reconcile-hardware', { confirmed: true }, admin);
  config.virtio0 = 'local:foreign,size=55G';
  assert.equal((await reconcile()).response.status, 409);
  config.virtio0 = 'local:vm-502-disk-0,size=55G';
  assert.equal((await reconcile()).data.data.status, 'fulfilled');
  const replay = (await resize(timed)).data.data;
  assert.equal(replay.chargedCents, 160);
  assert.equal(replay.monthlyDelta, 0);
  assert.equal(replay.monthlyPrice, 1120);
  assert.equal(replay.diskGB, 55);
  assert.equal(replay.options.dataDisk, 100);
  assert.equal(store.read().instances[0].pve.dataDiskSlot, 'scsi0');
  assert.equal(calls.length, 2);
  assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, 3660);
});

test('customer can attach and upgrade data disk with prorated wallet billing and node capacity check', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-data-disk-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  const custUser = store.write(db => addUser(db, { email: 'user@example.test', name: 'User', password: 'user-password-123' }));
  const calls = [];
  const vmConfig = { scsi0: 'local-lvm:vm-501-disk-0,size=20G' };
  let failResize = false;
  let power = 'stopped';
  const powerEvents = [];
  const directPve = {
    status: async () => ({ status: power }),
    start: async () => { powerEvents.push('start'); power = 'running'; },
    reboot: async () => { powerEvents.push('reboot'); throw Error('reboot failed'); },
    nodeName: 'pve',
    config: async () => ({ ...vmConfig }),
    resizeOrAttachDataDisk: async (vmid, opts) => {
      calls.push([String(vmid), opts.targetSizeGB]);
      const hasData = Boolean(vmConfig.scsi1);
      await opts.onPrepared({ disk: 'scsi1', ...(hasData ? { volume: vmConfig.scsi1.split(',')[0] } : { storage: 'local-lvm' }), action: hasData ? 'resized' : 'attached' });
      if (failResize) throw new Error('timeout');
      vmConfig.scsi1 = `local-lvm:vm-501-disk-1,size=${opts.targetSizeGB}G`;
      return { vmid: String(vmid), sizeGB: opts.targetSizeGB, disk: 'scsi1', action: hasData ? 'resized' : 'attached' };
    },
  };
  const app = createApp({ store, directPve, bootstrapAdmin: false, pve: {}, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = {}, customer = {};
    await call(base, '/login', { method: 'POST', body: { email: 'admin@example.test', password: 'admin-password-123' } }, admin);
    await call(base, '/login', { method: 'POST', body: { email: 'user@example.test', password: 'user-password-123' } }, customer);
    await call(base, `/admin/users/${custUser.id}/credit`, { method: 'POST', body: { amount: 5000, note: 'topup', requestId: 'dd-credit-1234' } }, admin);
    const prodRes = await call(base, '/admin/products', {
      method: 'POST',
      body: {
        name: 'Disk VM', kind: 'cloud', region: 'HK', family: 'General',
        monthlyPrice: 1000, stock: 5, cpu: 2, memory: 2, disk: 20, bandwidth: 100, traffic: 1000,
        images: ['Ubuntu-24.04'], maxNatRules: 0, maxSnapshots: 0, maxBackups: 0, active: true,
        addonPrices: { dataDisk: 800, ipv4: 0, ipv6: 0, ddos: 0 },
      },
    }, admin);
    const prod = prodRes.data.data;
    const inst = store.write(db => addRow(db, 'instances', {
      userId: custUser.id, productId: prod.id, product: structuredClone(prod), name: 'disk-test-501',
      kind: 'cloud', region: 'HK', image: 'Ubuntu-24.04', status: 'active', node: 'direct',
      monthlyPrice: 1000, expiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
      options: { dataDisk: 0, ipv4: 1, ipv6: 0, ddos: 10, securityGroup: false, discountCode: '' },
      pve: { nodeId: 'direct', node: 'pve', vmid: '501', name: 'disk-test-501' },
    }));

    // 1. Invalid non-multiple of 100 rejected
    const badStep = await call(base, `/instances/${inst.id}/data-disk`, { method: 'POST', body: { sizeGB: 150 } }, customer);
    assert.equal(badStep.response.status, 400);

    // 2. Attach first 100GB data disk
    const attachRes = await call(base, `/instances/${inst.id}/data-disk`, {
      method: 'POST',
      body: { sizeGB: 100, requestId: 'dd-attach-100gb', restartConfirmed: true },
    }, customer);
    assert.equal(attachRes.response.status, 200, JSON.stringify(attachRes.data));
    assert.equal(attachRes.data.data.action, 'attached');
    assert.equal(attachRes.data.data.disk, 'scsi1');
    assert.equal(attachRes.data.data.monthlyDelta, 800);
    assert.equal(attachRes.data.data.instance.options.dataDisk, 100);
    assert.equal(attachRes.data.data.instance.monthlyPrice, 1800);
    assert.ok(attachRes.data.data.chargedCents >= 750 && attachRes.data.data.chargedCents <= 800);

    // 3. Idempotent replay returns same order without double-charging
    const walletAfterAttach = (await call(base, '/wallet', {}, customer)).data.data.balance;
    const replayRes = await call(base, `/instances/${inst.id}/data-disk`, {
      method: 'POST',
      body: { sizeGB: 100, requestId: 'dd-attach-100gb', restartConfirmed: true },
    }, customer);
    assert.equal(replayRes.response.status, 200);
    assert.equal(attachRes.data.data.restartStatus, 'started');
    assert.equal(replayRes.data.data.restartStatus, 'started');
    assert.deepEqual(powerEvents, ['start']);
    assert.equal(replayRes.data.data.order.id, attachRes.data.data.order.id);
    assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, walletAfterAttach);

    // 4. Upgrade from 100GB to 300GB (+200GB -> +1600 cents/month)
    const resizeRes = await call(base, `/instances/${inst.id}/data-disk`, {
      method: 'POST',
      body: { sizeGB: 300, requestId: 'dd-resize-300gb', restartConfirmed: true },
    }, customer);
    assert.equal(resizeRes.response.status, 200, JSON.stringify(resizeRes.data));
    assert.equal(resizeRes.data.data.action, 'resized');
    assert.equal(resizeRes.data.data.restartStatus, 'failed');
    assert.deepEqual(powerEvents, ['start', 'reboot']);
    assert.equal(resizeRes.data.data.monthlyDelta, 1600);
    assert.equal(resizeRes.data.data.instance.options.dataDisk, 300);
    assert.equal(resizeRes.data.data.instance.monthlyPrice, 3400);
    assert.deepEqual(calls, [['501', 100], ['501', 300]]);

    // 5. Shrinking to 200GB is rejected
    const shrinkRes = await call(base, `/instances/${inst.id}/data-disk`, {
      method: 'POST', body: { sizeGB: 200 },
    }, customer);
    assert.equal(shrinkRes.response.status, 409);

    failResize = true;
    const diskPath = '/instances/' + inst.id + '/data-disk';
    const timed = { method: 'POST', body: { sizeGB: 400, requestId: 'disk-timeout-400' } };
    assert.equal((await call(base, diskPath, timed, customer)).response.status, 502);
    const reservedBalance = (await call(base, '/wallet', {}, customer)).data.data.balance;
    assert.equal((await call(base, diskPath, timed, customer)).response.status, 409);
    assert.deepEqual(calls, [['501', 100], ['501', 300], ['501', 400]]);
    const pending = store.read().orders.find(row => row.provisionStatus === 'reconciliation_required');
    const review = '/admin/orders/' + pending.id + '/reconcile-hardware';
    const confirm = { method: 'POST', body: { confirmed: true } };
    vmConfig.scsi1 = 'local-lvm:vm-501-foreign,size=400G';
    assert.equal((await call(base, review, confirm, admin)).response.status, 409);
    vmConfig.scsi1 = 'local-lvm:vm-501-disk-1,size=400G';
    assert.equal((await call(base, review, confirm, admin)).data.data.status, 'fulfilled');
    assert.equal(store.read().instances.find(row => row.id === inst.id).options.dataDisk, 400);
    assert.equal((await call(base, '/wallet', {}, customer)).data.data.balance, reservedBalance);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
