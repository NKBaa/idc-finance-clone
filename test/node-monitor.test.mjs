import assert from 'node:assert/strict';
import test from 'node:test';
import { runNodeMonitor } from '../src/node-monitor.mjs';
import { createEmailWorker } from '../src/email-outbox.mjs';
import { normalizeComputeNode } from '../src/node-management.mjs';
import { addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';

const MINUTE = 60000;
const nodeOf = (store, id = 'node-1') => store.read().computeNodes.find(row => row.id === id);

async function seed() {
  const store = await createTestStore();
  store.write(db => {
    const admin = addUser(db, { email: 'admin@example.test', name: 'Admin', username: 'admin', password: 'admin-password-123', role: 'admin' });
    admin.emailVerifiedAt = new Date().toISOString();
    db.computeNodes.push(normalizeComputeNode({ id: 'node-1', name: '节点一', driverType: 'mock' }));
    db.computeNodes.push(normalizeComputeNode({ id: 'node-off', name: '停用节点', driverType: 'mock', enabled: false }));
  });
  return store;
}

const email = () => ({ enabled: true, configured: true, operatorAddresses: ['ops@example.test'], async send() {} });
const fail = () => { throw new Error('connection refused'); };
// 同一封告警会分别投递给管理员和运营收件人，这里按事件去重。
const alertTypes = store => [...new Set(store.read().emailOutbox.map(row => row.eventKey.split(':').slice(0, 2).join(':')))].map(key => key.split(':')[0]).sort();

test('node monitor flags a node offline after consecutive failures and announces recovery', async () => {
  const sent = [];
  const store = await seed();
  const service = { ...email(), async send(message) { sent.push(message); } };
  const env = { NODE_MONITOR_FAILURES: '2', NODE_MONITOR_ALERT_COOLDOWN_SECONDS: '0' };
  const base = Date.now();
  const run = (probe, offset) => runNodeMonitor(store, { email: service, currentTime: base + offset, env, probe });

  assert.deepEqual(await run(async () => ({ ok: true }), 0), { checked: 1, offline: 0, recovered: 0, alerted: 0 });
  assert.equal(nodeOf(store).monitorStatus, 'online');
  assert.equal(store.read().emailOutbox.length, 0, 'the first successful probe is not a recovery');

  await run(fail, MINUTE);
  assert.equal(nodeOf(store).monitorStatus, 'online', 'a single failure is tolerated');
  assert.equal(nodeOf(store).monitorFailures, 1);

  assert.deepEqual(await run(fail, 2 * MINUTE), { checked: 1, offline: 1, recovered: 0, alerted: 1 });
  assert.equal(nodeOf(store).monitorStatus, 'offline');
  assert.match(nodeOf(store).monitorError, /connection refused/);

  await run(fail, 3 * MINUTE);
  assert.deepEqual(alertTypes(store), ['node_offline'], 'still offline: no repeated alert');
  await createEmailWorker(store, service).drain();
  assert.equal(sent.length, 2, 'the offline alert reaches both recipients');
  assert.match(sent[0].text, /自 .*（北京时间）起探测失败，目前已连续失败 3 次，判定为离线。最近一次错误：connection refused/);

  assert.deepEqual(await run(async () => ({ ok: false }), 4 * MINUTE), { checked: 1, offline: 0, recovered: 0, alerted: 0 });
  assert.equal(nodeOf(store).monitorStatus, 'offline', 'ok: false counts as a failure');

  assert.deepEqual(await run(async () => ({ ok: true }), 5 * MINUTE), { checked: 1, offline: 0, recovered: 1, alerted: 1 });
  assert.equal(nodeOf(store).monitorStatus, 'online');
  assert.equal(nodeOf(store).monitorFailures, 0);
  assert.equal(nodeOf(store).monitorError, '');

  assert.deepEqual(alertTypes(store), ['node_offline', 'node_recovery']);
  assert.deepEqual([...new Set(store.read().emailOutbox.map(row => row.to))].sort(), ['admin@example.test', 'ops@example.test']);
  await createEmailWorker(store, service).drain();
  assert.equal(sent.length, 4);
  const offline = sent.find(message => message.subject.includes('计算节点掉线'));
  const recovery = sent.find(message => message.subject.includes('计算节点已恢复'));
  assert.match(recovery.text, /计算节点「节点一」.*已恢复在线/);

  // 停用的节点不探测。
  assert.equal(nodeOf(store, 'node-off').monitorCheckedAt, undefined);
});

test('node monitor respects the probe interval, alert cooldown and the on/off switches', async () => {
  const store = await seed();
  const service = email();
  const base = Date.now();
  // 探测间隔 10 分钟：时间未到时不重复探测。
  assert.deepEqual(await runNodeMonitor(store, { email: service, currentTime: base, env: { NODE_MONITOR_INTERVAL_SECONDS: '600' }, probe: fail }), { checked: 1, offline: 0, recovered: 0, alerted: 0 });
  assert.deepEqual(await runNodeMonitor(store, { email: service, currentTime: base + MINUTE, env: { NODE_MONITOR_INTERVAL_SECONDS: '600' }, probe: fail }), { checked: 0, offline: 0, recovered: 0, alerted: 0 });
  assert.equal(nodeOf(store).monitorFailures, 1);

  // 默认探测间隔 60 秒、冷却 10 分钟：第二次掉线距上次告警已超过冷却，会再次告警。
  const at = offset => base + offset;
  await runNodeMonitor(store, { email: service, currentTime: at(10 * MINUTE), probe: fail });
  await runNodeMonitor(store, { email: service, currentTime: at(20 * MINUTE), probe: fail });
  await runNodeMonitor(store, { email: service, currentTime: at(30 * MINUTE), probe: async () => ({ ok: true }) });
  await runNodeMonitor(store, { email: service, currentTime: at(40 * MINUTE), probe: fail });
  await runNodeMonitor(store, { email: service, currentTime: at(50 * MINUTE), probe: fail });
  await runNodeMonitor(store, { email: service, currentTime: at(60 * MINUTE), probe: fail });
  assert.equal(nodeOf(store).monitorStatus, 'offline');
  assert.deepEqual(alertTypes(store), ['node_offline', 'node_offline', 'node_recovery'], 'the second outage is outside the alert cooldown');

  assert.deepEqual(await runNodeMonitor(store, { currentTime: base, env: { NODE_MONITOR_ENABLED: '0' }, probe: fail }), { skipped: true });
  await runNodeMonitor(store, { email: service, currentTime: at(70 * MINUTE), env: { NODE_MONITOR_ALERT_ENABLED: '0' }, probe: async () => ({ ok: true }) });
  assert.equal(nodeOf(store).monitorStatus, 'online');
  assert.equal(alertTypes(store).length, 3, 'alerts can be switched off');
});

test('a probe that hangs times out and the real driver path marks a mock node online', async () => {
  const store = await seed();
  const base = Date.now();
  await runNodeMonitor(store, { currentTime: base, probe: () => new Promise(() => {}), timeoutMs: 20 });
  assert.equal(nodeOf(store).monitorFailures, 1);
  assert.equal(nodeOf(store).monitorError, '探测超时');

  await runNodeMonitor(store, { currentTime: base + MINUTE });
  assert.equal(nodeOf(store).monitorStatus, 'online');
  assert.equal(typeof nodeOf(store).monitorLatencyMs, 'number');
});

test('editing a node keeps its monitor result', async () => {
  const store = await seed();
  await runNodeMonitor(store, { currentTime: Date.now(), probe: fail });
  const before = nodeOf(store);
  store.write(db => {
    const index = db.computeNodes.findIndex(row => row.id === 'node-1');
    db.computeNodes[index] = normalizeComputeNode({ name: '新名称' }, db.computeNodes[index]);
  });
  const after = nodeOf(store);
  assert.equal(after.name, '新名称');
  for (const key of ['monitorStatus', 'monitorCheckedAt', 'monitorFailures', 'monitorError', 'monitorLatencyMs']) assert.equal(after[key], before[key], key);
});

test('an offline alert sent after the node recovered describes it as a past event', async () => {
  const sent = [];
  const store = await seed();
  const service = { ...email(), async send(message) { sent.push(message); } };
  const base = Date.now();
  const env = { NODE_MONITOR_FAILURES: '1' };
  await runNodeMonitor(store, { email: service, currentTime: base, env, probe: fail });
  await runNodeMonitor(store, { email: service, currentTime: base + MINUTE, env, probe: async () => ({ ok: true }) });
  assert.equal(nodeOf(store).monitorStatus, 'online');
  await createEmailWorker(store, service).drain();
  const offline = sent.find(message => message.subject.includes('计算节点掉线'));
  assert.match(offline.text, /曾于 .*（北京时间）因连续探测失败被判定为离线，目前状态为已恢复在线/);
  assert.doesNotMatch(offline.text, /连续失败 0 次|未知错误/);
});
