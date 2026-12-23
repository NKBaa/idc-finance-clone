import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gatewayAgentVersion, gatewayOperationLocks, gatewayUpgradeCommand, supportedGatewayVersion, upgradeGateway } from '../src/web-gateway.mjs';
import { createNodeComponentJobHandlers } from '../src/node-components.mjs';
import { templateNodeScope } from '../src/template-delivery.mjs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createApp } from '../server.mjs';
import { addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';

test('upgrade API enforces administrator access, deduplicates one gateway and rejects conflicting tasks', async () => {
  const store = await createTestStore();
  const node = { id: 'upgrade-node', enabled: true, driverType: 'pve', ssh: { enabled: true }, pve: { nodeName: 'pve' } };
  const gateway = { id: 901, role: 'gateway', nodeId: node.id, vmid: '301', gatewayVersion: '0.1.0',
    gatewayScope: templateNodeScope(node), gatewayIdentity: 'a'.repeat(64) };
  store.write(db => {
    addUser(db, { email: 'upgrade-admin@example.test', name: 'Admin', role: 'admin', password: 'gateway-password-123' });
    addUser(db, { email: 'upgrade-user@example.test', name: 'User', password: 'gateway-password-123' });
    db.computeNodes.push(node);
    db.infraVms.push(gateway, { ...gateway, id: 902, vmid: '302' });
  });
  const server = createServer(createApp({ store, secureCookie: false, bootstrapAdmin: false }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  async function login(email) {
    const response = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'gateway-password-123' }) });
    return { 'content-type': 'application/json', cookie: response.headers.get('set-cookie').split(';')[0],
      'x-csrf-token': (await response.json()).data.csrf };
  }
  try {
    const admin = await login('upgrade-admin@example.test');
    const customer = await login('upgrade-user@example.test');
    const url = base + '/admin/compute-nodes/upgrade-node/gateways/901/upgrade';
    assert.equal((await fetch(url, { method: 'POST', headers: customer, body: '{}' })).status, 403);
    const response = await fetch(url, { method: 'POST', headers: admin, body: '{}' });
    assert.equal(response.status, 200);
    const job = (await response.json()).data.job;
    assert.equal(job.payload.identity, gateway.gatewayIdentity);
    const duplicate = await fetch(url, { method: 'POST', headers: admin, body: '{}' });
    assert.equal((await duplicate.json()).data.job.id, job.id);
    assert.equal((await fetch(url.replace('/901/', '/902/'), { method: 'POST', headers: admin, body: '{}' })).status, 409);
    const listed = await fetch(base + '/admin/compute-nodes/upgrade-node/jobs', { headers: admin });
    assert.ok((await listed.json()).data.jobs.some(row => row.id === job.id));
    store.write(db => { db.asyncJobs.find(row => row.id === job.id).type = 'node_component_delete'; });
    assert.equal((await fetch(url, { method: 'POST', headers: admin, body: '{}' })).status, 409);
    store.write(db => {
      Object.assign(db.asyncJobs.find(row => row.id === job.id), { type: 'node_gateway_upgrade', status: 'failed' });
    });
    const retried = await fetch(base + '/admin/jobs/' + job.id + '/retry', { method: 'POST', headers: admin, body: '{}' });
    assert.equal(retried.status, 200);
    const retry = (await retried.json()).data;
    assert.notEqual(retry.id, job.id);
    assert.equal(retry.status, 'pending');
    assert.equal((await fetch(base + '/admin/jobs/' + job.id + '/retry', { method: 'POST', headers: admin, body: '{}' })).status, 409);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('gateway upgrade transfers the binary intact and validates the acknowledgement', async () => {
  const node = { id: 'n', enabled: true, driverType: 'pve', ssh: { enabled: true }, pve: { nodeName: 'pve' } };
  const gateway = { id: 1, nodeId: 'n', vmid: '301', gatewayScope: templateNodeScope(node), gatewayIdentity: 'a'.repeat(64) };
  const binary = Buffer.from([0, 255, 13, 10, 1, 128]);
  const report = { version: gatewayAgentVersion, oldVersion: '0.1.0', active: true, revision: 4, routes: 2, configDigest: 'b'.repeat(64) };
  const sshRunner = async (_, command, options) => {
    assert.deepEqual(Buffer.from(options.input, 'base64'), binary);
    const spec = JSON.parse(Buffer.from(command.split(' ').at(-1), 'base64'));
    assert.equal(spec.jobId, '77');
    assert.equal(spec.binarySha256, createHash('sha256').update(binary).digest('hex'));
    assert.match(spec.guestProgram, /fsync/);
    return { stdout: JSON.stringify(report) };
  };
  assert.deepEqual(await upgradeGateway({ node, gateway, binary, jobId: 77, sshRunner }), report);
  await assert.rejects(upgradeGateway({ node, gateway, binary, jobId: 77,
    sshRunner: async () => ({ stdout: JSON.stringify({ ...report, active: false }) }) }), /尚未确认/);
  assert.equal(supportedGatewayVersion('99.0.0'), false);
  assert.equal(supportedGatewayVersion('0.3.0'), true);
});

test('PVE upgrade transport unwraps guest results and refuses a changed VM identity', () => {
  const command = gatewayUpgradeCommand({ nodeName: 'pve', vmid: '301', identity: 'a'.repeat(64),
    version: gatewayAgentVersion, binarySha256: 'b'.repeat(64), jobId: 77 });
  const spec = command.split(' ').at(-1);
  const source = readFileSync(new URL('../tools/web-gateway/upgrade-host.py', import.meta.url), 'utf8');
  const harness = String.raw`import base64,io,json,pathlib,socket,subprocess,sys,types
from unittest.mock import patch,mock_open
source, encoded, mode = json.load(sys.stdin)
sys.modules['fcntl'] = types.SimpleNamespace(LOCK_EX=2,flock=lambda *args: None)
sys.modules['signal'] = types.SimpleNamespace(SIGHUP=1,SIG_IGN=1,signal=lambda *args: None)
sys.argv = ['upgrade',encoded]
row = dict(name='idc-web-gateway-301',description='idc-infrastructure:'+'a'*64,protection=1,net0='virtio=AA',ipconfig0='ip=dhcp')
def execute(args, **options):
    if args[0] == 'pvesh':
        if mode == 'identity': row['description'] = 'foreign'
        return json.dumps(row)
    assert args[:4] == ['qm','guest','exec','301']
    assert options['input'] == b'encoded-binary'
    assert json.loads(args[-1])['jobId'] == '77'
    return json.dumps({'exitcode':1 if mode == 'failure' else 0,'out-data':json.dumps({'code':'GATEWAY_UPGRADE_FAILED'} if mode == 'failure' else {'version':'0.2.0'})})
with patch.object(socket,'gethostname',return_value='pve'),patch.object(pathlib.Path,'mkdir'),patch.object(pathlib.Path,'open',mock_open()),patch.object(subprocess,'check_output',execute),patch.object(sys,'stdin',types.SimpleNamespace(buffer=io.BytesIO(b'encoded-binary'))):
    exec(source,{})
`;
  for (const mode of ['success', 'failure', 'identity']) {
    const result = spawnSync(process.env.IDC_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
      ['-c', harness], { input: JSON.stringify([source, spec, mode]), encoding: 'utf8' });
    assert.equal(result.status, mode === 'success' ? 0 : 1, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(mode === 'success' ? report.version : report.code,
      mode === 'success' ? '0.2.0' : mode === 'failure' ? 'GATEWAY_UPGRADE_FAILED' : 'GATEWAY_VM_UNCONFIRMED');
  }
});

test('upgrade jobs pin target identity and defer while website synchronization owns the gateway', async () => {
  const node = { id: 'n', enabled: true, driverType: 'pve', ssh: { enabled: true }, pve: { nodeName: 'pve' } };
  const gateway = { id: 1, role: 'gateway', nodeId: node.id, vmid: '301', gatewayVersion: '0.1.0',
    gatewayScope: templateNodeScope(node), gatewayIdentity: 'a'.repeat(64) };
  const db = { computeNodes: [node], infraVms: [gateway], asyncJobs: [], users: [] };
  const store = { read: () => db, write: fn => fn(db) };
  const job = { id: 77, targetId: node.id, payload: { nodeId: node.id, gatewayId: gateway.id,
    nodeScope: templateNodeScope(node), identity: gateway.gatewayIdentity, vmid: gateway.vmid,
    fromVersion: '0.1.0', toVersion: gatewayAgentVersion } };
  const handler = createNodeComponentJobHandlers({ store, sshRunner: () => assert.fail('SSH must stay idle') }).node_gateway_upgrade;
  gatewayOperationLocks(store).add(gateway.id);
  assert.equal((await handler(job)).deferred, true);
  gatewayOperationLocks(store).clear();
  job.payload.identity = 'b'.repeat(64);
  await assert.rejects(handler(job), /目标已变更/);
});

test('guest upgrade verifies rollback, failed recovery, interruption and acknowledgement retry', () => {
  const source = readFileSync(new URL('../tools/web-gateway/upgrade.py', import.meta.url), 'utf8');
  const harness = String.raw`import base64, contextlib, hashlib, io, json, pathlib, sys, tempfile, types
from unittest.mock import patch
source = sys.stdin.read()
sys.modules['fcntl'] = types.SimpleNamespace(LOCK_EX=2, flock=lambda *args: None)
with tempfile.TemporaryDirectory() as directory:
    directory = pathlib.Path(directory).as_posix()
    source = source.replace('/usr/local/bin/', directory + '/').replace('/run/idc-gateway-maintenance.lock', directory + '/maintenance.lock')
    ns = {'__name__': 'test_upgrade'}
    exec(source, ns)
    path = pathlib.Path(directory) / 'idc-gateway'
    path.write_bytes(b'old')
    baseline = dict(version='0.1.0', active=True, revision=3, routes=2, configDigest='a'*64)
    calls = [0]
    mode = ['success']
    def attest(program):
        calls[0] += 1
        if mode[0] in ('failure','recovery_failure') and calls[0] == 3:
            raise RuntimeError('post-install failure')
        if mode[0] == 'recovery_failure' and calls[0] == 4:
            raise RuntimeError('restore verification failure')
        return dict(baseline, version='0.2.0' if program.read_bytes() == b'new' else '0.1.0')
    def atomic(path, data, mode=0o600):
        path.write_bytes(data)
    ns['attest'], ns['atomic_write'] = attest, atomic
    spec = dict(jobId='one',version='0.2.0',supportedVersions=['0.1.0','0.2.0'],binarySha256=hashlib.sha256(b'new').hexdigest())
    def run():
        sys.argv = ['upgrade', json.dumps(spec)]
        calls[0] = 0
        output = io.StringIO()
        with patch.object(sys,'stdin',types.SimpleNamespace(buffer=io.BytesIO(base64.b64encode(b'new')))), contextlib.redirect_stdout(output):
            try:
                ns['main']()
            except SystemExit:
                pass
        return json.loads(output.getvalue())
    mode[0] = 'failure'
    assert run()['code'] == 'GATEWAY_UPGRADE_FAILED'
    assert path.read_bytes() == b'old'
    baseline['revision'] = 4
    assert run()['code'] == 'GATEWAY_UPGRADE_FAILED'
    spec['jobId'] = 'two'
    mode[0] = 'recovery_failure'
    assert run()['code'] == 'GATEWAY_UPGRADE_RECOVERY_FAILED'
    state = path.with_name('.idc-gateway-upgrade.json')
    assert json.loads(state.read_text())['phase'] == 'installing'
    spec['jobId'] = 'three'
    mode[0] = 'success'
    assert run()['version'] == '0.2.0'
    baseline['revision'] = 5
    assert run()['replayed'] is True
    baseline['revision'] = 4
    journal = json.loads(state.read_text())
    journal['phase'] = 'installing'
    state.write_text(json.dumps(journal))
    spec['jobId'] = 'four'
    assert run()['version'] == '0.2.0'
    assert path.read_bytes() == b'new'
print('verified')
`;
  const result = spawnSync(process.env.IDC_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    ['-c', harness], { input: source, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
