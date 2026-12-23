import assert from 'node:assert/strict';
import { appSource } from './app-source.mjs';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTestStore } from './test-store.mjs';
import { SecretVault } from '../src/vault.mjs';
import { normalizeComputeNode } from '../src/node-management.mjs';
import { nodeBandwidthSummary } from '../src/node-network-metrics.mjs';
import { gatewayImageComponent, inspectNodeComponents, createNodeComponentJobHandlers, installNodeComponent } from '../src/node-components.mjs';
import { gatewayComponent } from '../src/web-gateway.mjs';
import { templateNodeScope } from '../src/template-delivery.mjs';
import { enqueueJob, runJobs } from '../src/jobs.mjs';

test('inspectNodeComponents checks PVE/SSH tools, file presence and snippet status', async () => {
  const vault = new SecretVault('node-comp-test-vault-key-32-bytes');
  const node = normalizeComputeNode({
    id: 'pve-comp', name: 'PVE Comp', driverType: 'mock',
    pve: { endpoint: 'https://192.0.2.10:8006', importFrom: '/var/lib/vz/template/iso/jammy-server-cloudimg-amd64.img', rescueIso: 'local:iso/systemrescue-11.03-amd64.iso' },
    ssh: { enabled: true, host: '192.0.2.10', port: 22, username: 'root', authType: 'password' },
    sshPassword: 'ssh-password',
  }, null, { vault });

  const status = await inspectNodeComponents(node, vault, {
    sshRunner: async () => ({
      stdout: JSON.stringify({
        files: {
          '/var/lib/vz/template/iso/jammy-server-cloudimg-amd64.img': { exists: true, size: 728760320 },
          '/var/lib/vz/template/iso/systemrescue-11.03-amd64.iso': { exists: false, size: 0 },
        },
        tools: { curl: true, wget: true, python3: true, pvesm: true, qm: true },
        snippetsEnabled: true,
      }),
    }),
  });

  assert.equal(status.pve.ok, true);
  assert.equal(status.ssh.ok, true);
  assert.equal(status.ssh.snippetsEnabled, true);
  assert.equal(status.components.some((c) => c.kind === 'cloud_image'), false);
  const rescue = status.components.find((c) => c.id === 'rescue-systemrescue');
  assert.equal(rescue.installed, false);
  assert.equal(rescue.canDownload, true);
});

test('installNodeComponent downloads official rescue image and updates node config via async job', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-node-comp-'));
  const store = await createTestStore();
  const vault = new SecretVault('node-comp-test-vault-key-32-bytes');
  const node = normalizeComputeNode({
    id: 'pve-comp-2', name: 'PVE Comp 2', driverType: 'mock',
    pve: { endpoint: 'https://192.0.2.11:8006' },
    ssh: { enabled: true, host: '192.0.2.11', port: 22, username: 'root', authType: 'password' },
    sshPassword: 'ssh-password',
  }, null, { vault });
  store.write((db) => { db.computeNodes.push(node); });

  const commands = [];
  const fakeSsh = async (_cred, cmd) => {
    commands.push(cmd);
    return { stdout: '12345678\n', stderr: '', exitCode: 0 };
  };

  const handlers = createNodeComponentJobHandlers({ store, vault, sshRunner: fakeSsh });
  enqueueJob(store, { type: 'node_component_install', targetType: 'node', targetId: 'pve-comp-2', payload: { nodeId: 'pve-comp-2', componentId: 'rescue-systemrescue', applyToNode: true } });
  const results = await runJobs(store, handlers);
  assert.equal(results.length, 1);
  assert.equal(results[0].status, 'completed');

  const { bindNodeTemplate, unbindNodeTemplate } = await import('../src/node-components.mjs');
  bindNodeTemplate({ store, nodeId: 'pve-comp-2', vmid: '9002', alias: 'Debian-12', asDefault: true });
  bindNodeTemplate({ store, nodeId: 'pve-comp-2', vmid: '9002', alias: 'Ubuntu-24.04' });
  unbindNodeTemplate({ store, nodeId: 'pve-comp-2', alias: 'Ubuntu-24.04' });
  assert.equal(store.read().computeNodes[0].pve.imageSources['Ubuntu-24.04'], undefined);

  const updated = store.read().computeNodes[0];
  assert.equal(updated.pve.rescueIso, 'local:iso/systemrescue-11.03-amd64.iso');
  assert.equal(updated.pve.templateVmid, '9002');
  assert.equal(updated.pve.imageSources['Debian-12'], 'template:9002');
  assert.ok(commands.some((c) => /systemrescue-11\.03-amd64\.iso/.test(c)));

  await rm(root, { recursive: true, force: true });
});

test('gateway inspection offers download before an archive is present and deployment after it arrives', async () => {
  const node = { id: 'edge', enabled: true, driverType: 'pve', pve: { storage: 'local-lvm' }, ssh: { enabled: true } };
  let archiveSize = 0;
  const options = {
    driverFactory: () => ({ testConnection: async () => ({ ok: true }) }),
    sshRunner: async () => ({ stdout: JSON.stringify({
      files: { [gatewayComponent.path]: { exists: archiveSize > 0, size: archiveSize } },
      tools: { curl: true, python3: true, qmrestore: true },
    }) }),
  };
  const missing = (await inspectNodeComponents(node, null, options)).gateway;
  assert.equal(missing.downloadId, gatewayImageComponent.id);
  assert.equal(missing.installed, false);
  assert.equal(missing.canDownload, true);
  assert.equal(missing.ready, false);
  archiveSize = gatewayComponent.size;
  const ready = (await inspectNodeComponents(node, null, options)).gateway;
  assert.equal(ready.installed, true);
  assert.equal(ready.ready, true);
  archiveSize--;
  assert.equal((await inspectNodeComponents(node, null, options)).gateway.installed, false);
  node.enabled = false;
  assert.equal((await inspectNodeComponents(node, null, options)).gateway.canDownload, false);
});

test('gateway download pins the archive, verifies it and keeps customer template defaults', async () => {
  const node = { id: 'edge', enabled: true, driverType: 'pve', pve: { importFrom: '/customer.img' }, ssh: { enabled: true } };
  const db = { sequence: 0, computeNodes: [node], users: [], asyncJobs: [] };
  const store = { read: () => db, write: fn => fn(db) };
  const requests = [];
  const handler = createNodeComponentJobHandlers({ store, sshRunner: async (_credentials, command, options) => {
    requests.push(command);
    options.onLine({ type: 'progress', phase: 'downloading', bytes: 100, total: gatewayComponent.size });
    return { stdout: String(gatewayComponent.size) };
  } }).node_component_install;
  const job = enqueueJob(store, { type: 'node_component_install', targetType: 'node', targetId: node.id,
    payload: { componentId: gatewayImageComponent.id, nodeScope: templateNodeScope(node), applyToNode: true } });
  const result = await handler(job);
  assert.equal(result.path, gatewayComponent.path);
  assert.equal(result.applied, false);
  assert.deepEqual(node.pve, { importFrom: '/customer.img' });
  assert.equal(job.progress.phase, 'completed');
  assert.ok(requests[0].includes(gatewayImageComponent.url));
  assert.ok(requests[0].includes(gatewayComponent.sha256));
  assert.match(requests[0], /https_only = True/);
  assert.match(requests[0], /fcntl.flock/);
  assert.match(requests[0], /os.replace/);
  assert.ok(requests[0].includes('h.hexdigest() != sha256'));
  for (const overrides of [{ customUrl: 'https://example.test/image' }, { filename: 'other.zst' }, { kind: 'cloud_image' }]) {
    await assert.rejects(installNodeComponent({ node, componentId: gatewayImageComponent.id, ...overrides }), { code: 'GATEWAY_DOWNLOAD_INVALID' });
  }
  node.ssh.host = 'changed.example.test';
  await assert.rejects(handler(job), /网关下载目标已变更或停用/);
  assert.equal(requests.length, 1);
});

test('gateway downloads stop and reap the child before releasing the lock after a broken progress pipe', async () => {
  let command;
  await installNodeComponent({
    node: { enabled: true, driverType: 'pve', pve: {}, ssh: { enabled: true } },
    componentId: gatewayImageComponent.id,
    sshRunner: async (_credentials, script) => { command = script; return { stdout: '1' }; },
  });
  const program = command.slice("python3 -u -c '".length, -1).replaceAll("'\"'\"'", "'");
  const harness = String.raw`import builtins, json, os, pathlib, signal, subprocess, sys, tempfile, types
from unittest.mock import patch
spec = json.loads(sys.stdin.buffer.read().decode('utf-8'))
for stubborn in (False, True):
    with tempfile.TemporaryDirectory() as folder:
        root = pathlib.Path(folder)
        archive = root / 'image.zst'
        partial = root / 'image.zst.part'
        partial.write_bytes(b'partial download')
        namespace = {}
        calls = []
        locks = []
        output = []
        def flock(stream, flags):
            locks.append(stream)
        def check_lock():
            assert len(locks) == 1 and not locks[0].closed
            os.fstat(locks[0].fileno())
        class Download:
            returncode = None
            def poll(self): return self.returncode
            def terminate(self):
                check_lock()
                calls.append('terminate')
            def kill(self):
                check_lock()
                calls.append('kill')
                self.returncode = -9
            def wait(self, timeout=None):
                check_lock()
                calls.append(('wait', timeout))
                if stubborn and timeout is not None:
                    raise subprocess.TimeoutExpired('curl', timeout)
                if self.returncode is None: self.returncode = -15
                return self.returncode
        def start(args, **options):
            check_lock()
            assert options.get('pass_fds') == (locks[0].fileno(),)
            calls.append('start')
            return Download()
        def progress(*args, **kwargs):
            output.append(args)
            if len(output) == 2: raise BrokenPipeError('SSH disconnected')
        script = spec['program'].replace(spec['path'], archive.as_posix())
        script = script.replace('/var/lib/vz/idc-gateway/.download.lock', (root / '.download.lock').as_posix())
        try:
            with patch.dict(sys.modules, {'fcntl': types.SimpleNamespace(flock=flock, LOCK_EX=2)}), patch.object(signal, 'SIGHUP', getattr(signal, 'SIGHUP', signal.SIGINT), create=True), patch.object(signal, 'signal'), patch('shutil.which', return_value='curl'), patch.object(subprocess, 'Popen', start), patch.object(builtins, 'print', progress):
                try: exec(script, namespace)
                except BrokenPipeError: pass
                else: raise AssertionError('the progress pipe must fail')
            expected = ['start', 'terminate', ('wait', 5)]
            if stubborn: expected += ['kill', ('wait', None)]
            assert calls == expected, calls
            assert partial.read_bytes() == b'partial download'
            assert not archive.exists()
        finally:
            for lock in locks: lock.close()
`;
  const result = spawnSync(process.env.IDC_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    ['-c', harness], { input: JSON.stringify({ program, path: gatewayComponent.path }), encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test('gateway component APIs queue admin-only downloads and deletions with reference and concurrency guards', async () => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { createApp } = await import('../server.mjs');
  const { addUser } = await import('../src/store.mjs');
  const store = await createTestStore();
  const node = { id: 'gateway-route', enabled: true, driverType: 'pve', pve: { nodeName: 'pve' }, ssh: { enabled: true } };
  store.write(db => {
    db.computeNodes.push(node);
    addUser(db, { email: 'gateway-admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    addUser(db, { email: 'gateway-customer@example.test', name: 'Customer', password: 'admin-password-123', role: 'customer' });
  });
  const server = createServer(createApp({ store, bootstrapAdmin: false }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  const loginAs = async email => {
    const response = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'admin-password-123' }) });
    assert.equal(response.status, 200);
    return { cookie: response.headers.get('set-cookie').split(';')[0], csrf: (await response.json()).data.csrf };
  };
  try {
    const admin = await loginAs('gateway-admin@example.test');
    const post = (session, extra = {}) => fetch(base + '/admin/compute-nodes/' + node.id + '/components/install', {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: session.cookie, 'x-csrf-token': session.csrf },
      body: JSON.stringify({ componentId: gatewayImageComponent.id, ...extra }),
    });
    const first = await post(admin);
    assert.equal(first.status, 200);
    const job = (await first.json()).data.job;
    assert.equal(job.payload.nodeScope, templateNodeScope(node));
    assert.equal(job.payload.applyToNode, false);
    const duplicate = await post(admin);
    assert.equal((await duplicate.json()).data.job.id, job.id);
    assert.equal((await post(admin, { customUrl: 'https://example.test/foreign.vma.zst' })).status, 409);
    assert.equal((await post(admin, { filename: 'foreign.vma.zst' })).status, 409);
    assert.equal((await post(admin, { async: false })).status, 409);
    const customer = await loginAs('gateway-customer@example.test');
    assert.equal((await post(customer)).status, 403);
    assert.equal(store.read().asyncJobs.length, 1);
    assert.equal(store.read().infraVms.length, 0);
    assert.equal(store.read().ipAddresses.filter(row => row.gatewayReservation).length, 0);
    const remove = (session, componentId = gatewayImageComponent.id, query = '') => fetch(base
      + '/admin/compute-nodes/' + node.id + '/components/' + componentId + query, { method: 'DELETE',
      headers: { cookie: session.cookie, 'x-csrf-token': session.csrf } });
    assert.equal((await remove(customer)).status, 403);
    assert.equal((await remove(admin)).status, 409);
    store.write(db => { db.asyncJobs[0].status = 'completed'; });
    assert.equal((await remove(admin, 'unknown')).status, 400);
    const removed = await remove(admin);
    assert.equal(removed.status, 200);
    const deletion = (await removed.json()).data.job;
    assert.equal(deletion.type, 'node_component_delete');
    assert.equal((await (await remove(admin)).json()).data.job.id, deletion.id);
    assert.equal((await post(admin)).status, 409);
    const handlers = createNodeComponentJobHandlers({ store, sshRunner: async () => ({ stdout: JSON.stringify({ deleted: true, identity: '' }) }) });
    await runJobs(store, handlers, { limit: 1 });
    assert.equal(store.read().asyncJobs.find(row => row.id === deletion.id).status, 'completed');
    const gateway = { id: 900, nodeId: node.id, vmid: '301', name: 'idc-web-gateway-301', gatewayIdentity: 'a'.repeat(64),
      gatewayScope: templateNodeScope(node), gatewayMode: 'isolated', protected: true };
    store.write(db => {
      db.infraVms.push(gateway);
      db.websites.push({ id: 901, gatewayId: gateway.id });
    });
    assert.equal((await remove(admin, gatewayComponent.id, '?gatewayId=900')).status, 409);
    store.write(db => { db.websites.length = 0; });
    const vmDeletion = (await (await remove(admin, gatewayComponent.id, '?gatewayId=900')).json()).data.job;
    assert.equal(vmDeletion.payload.gateway.gatewayIdentity, gateway.gatewayIdentity);
    assert.equal((await (await remove(admin, gatewayComponent.id, '?gatewayId=900')).json()).data.job.id, vmDeletion.id);
    const current = store.read().infraVms.find(row => row.id === gateway.id);
    assert.equal(current.gatewayDeleting, vmDeletion.id);
    const change = await fetch(base + '/admin/infra-vms/900', { method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: admin.cookie, 'x-csrf-token': admin.csrf }, body: JSON.stringify({ protected: false }) });
    assert.equal(change.status, 409);
    const jobs = await fetch(base + '/admin/compute-nodes/' + node.id + '/jobs', { headers: { cookie: admin.cookie } });
    assert.ok((await jobs.json()).data.jobs.some(row => row.id === vmDeletion.id));
    store.write(db => {
      db.asyncJobs.find(row => row.id === vmDeletion.id).status = 'completed';
      db.nodeNetworkBindings.push({ nodeId: node.id, natBridge: 'vmbr1' });
      db.ipAddresses.push({ id: 'gateway-ip', nodeId: node.id, ip: '192.168.9.202', prefix: 24, poolType: 'nat', status: 'available' });
    });
    const network = { addressId: 'gateway-ip', bridge: 'vmbr1', ip: '192.168.9.202', prefix: 24, vlanTag: null,
      gateway: '192.168.9.1', dnsServers: ['1.1.1.1', '8. 8. 8. 8'], publicIngress: '203.0.113.10' };
    const resources = { cpus: 1, memoryGB: 2, diskGB: 8 };
    const deploy = overrides => post(admin, { componentId: gatewayComponent.id, mode: 'public', sha256: gatewayComponent.sha256,
      network, resources, ...overrides });
    for (const [field, value] of [['network.addressId', 'stale'], ['network.gateway', '192.168.10.1'],
      ['network.dnsServers', ['8.8.8.999']], ['network.publicIngress', '192.168.9.1'],
      ['resources.cpus', 0], ['resources.memoryGB', 65], ['resources.diskGB', 7]]) {
      const [group, key] = field.split('.');
      const response = await deploy({ [group]: { ...(group === 'network' ? network : resources), [key]: value } });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.field, field);
    }
    const deployment = await deploy();
    assert.equal(deployment.status, 200);
    assert.deepEqual((await deployment.json()).data.job.payload.network.dnsServers, ['1.1.1.1', '8.8.8.8']);
  } finally {
    server.close();
  }
});

test('removing a node template clears only its matching aliases and default VMID', async () => {
  const { removeNodeTemplateBindings } = await import('../src/node-components.mjs');
  const pve = {
    templateVmid: '9002',
    imageSources: {
      Debian: 'template:9002',
      Ubuntu: '9002',
      Fedora: 'template:9003',
      localImage: '/var/lib/vz/template/iso/custom.img',
    },
  };

  assert.equal(removeNodeTemplateBindings(pve, '9002'), true);
  assert.equal(pve.templateVmid, '');
  assert.deepEqual(pve.imageSources, {
    Fedora: 'template:9003',
    localImage: '/var/lib/vz/template/iso/custom.img',
  });
  assert.equal(removeNodeTemplateBindings(pve, '9002'), false);
});

test('template management exposes a destructive delete action with typed confirmation', async () => {
  const source = appSource;
  assert.match(source, /btn\('删除模板', 'text-btn danger', `data-delete-node-template=/);
  assert.match(source, /nodeId, vmid: tpl\.vmid, name: tpl\.name, template: true/);
  assert.match(source, /请输入 DELETE 以确认销毁/);
  assert.match(source, /query\.set\('templateOnly', '1'\)/);
  assert.match(source, /query\.set\('forcePendingChanges', '1'\)/);
});

test('runNodeMaintenance supports node reboot, apt_refresh and pve_upgrade with async job', async () => {
  const { runNodeMaintenance } = await import('../src/node-components.mjs');
  const root = await mkdtemp(join(tmpdir(), 'idc-node-maint-'));
  const store = await createTestStore();
  const vault = new SecretVault('node-maint-test-vault-key-32-bytes');
  const node = normalizeComputeNode({
    id: 'pve-maint', name: 'PVE Maint', driverType: 'mock',
    ssh: { enabled: true, host: '192.0.2.15', port: 22, username: 'root', authType: 'password' },
    sshPassword: 'ssh-password',
  }, null, { vault });
  store.write((db) => { db.computeNodes.push(node); });

  const calls = [];
  const fakeSsh = async (_cred, cmd) => {
    calls.push(cmd);
    return { stdout: 'pve-manager/9.2.12 (running kernel: 7.0.14)\n', stderr: '', exitCode: 0 };
  };

  const rebootRes = await runNodeMaintenance({ node, vault, action: 'reboot', sshRunner: fakeSsh });
  assert.equal(rebootRes.ok, true);
  assert.equal(rebootRes.via, 'pve-api');

  const refreshRes = await runNodeMaintenance({ node, vault, action: 'apt_refresh', sshRunner: fakeSsh });
  assert.equal(refreshRes.ok, true);
  assert.equal(refreshRes.updateCount, 0);

  const handlers = createNodeComponentJobHandlers({ store, vault, sshRunner: fakeSsh });
  enqueueJob(store, { type: 'node_maintenance', targetType: 'node', targetId: 'pve-maint', payload: { nodeId: 'pve-maint', action: 'pve_upgrade' } });
  const results = await runJobs(store, handlers);
  assert.equal(results[0].status, 'completed');
  const savedJob = store.read().asyncJobs.find((j) => j.id === results[0].id);
  assert.match(savedJob.result.pveVersion, /pve-manager\/9\.2\.12/);
  assert.match(calls[0], /dist-upgrade/);

  await rm(root, { recursive: true, force: true });
});


test('listGitHubTemplates parses templates.json manifest and release assets', async () => {
  const { listGitHubTemplates, parseGitHubRepo } = await import('../src/node-components.mjs');
  assert.equal(parseGitHubRepo('https://github.com/NKBaa/pve-vm-templates.git'), 'NKBaa/pve-vm-templates');
  const fakeFetch = async (url) => {
    if (url.includes('templates.json')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          version: 1,
          templates: [
            {
              id: 'ubuntu-22.04',
              name: 'Ubuntu 22.04 Root',
              alias: 'Ubuntu-22.04',
              format: 'vma.zst',
              filename: 'vzdump-qemu-9001-ubuntu22.vma.zst',
              url: 'https://github.com/NKBaa/pve-vm-templates/releases/download/v1.0.0/vzdump-qemu-9001-ubuntu22.vma.zst',
              recommendedVmid: 9001,
            },
          ],
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ([
        {
          tag_name: 'v1.0.0',
          name: 'Templates v1.0.0',
          assets: [
            {
              name: 'vzdump-qemu-9001-ubuntu22.vma.zst',
              browser_download_url: 'https://github.com/NKBaa/pve-vm-templates/releases/download/v1.0.0/vzdump-qemu-9001-ubuntu22.vma.zst',
              size: 512000000,
            },
            {
              name: 'debian-12-root-amd64.qcow2',
              browser_download_url: 'https://github.com/NKBaa/pve-vm-templates/releases/download/v1.0.0/debian-12-root-amd64.qcow2',
              size: 380000000,
            },
            {
              name: 'checksums.txt',
              browser_download_url: 'https://github.com/NKBaa/pve-vm-templates/releases/download/v1.0.0/checksums.txt',
              size: 256,
            },
          ],
        },
      ]),
    };
  };

  const catalog = await listGitHubTemplates({ repo: 'NKBaa/pve-vm-templates', fetchImpl: fakeFetch });
  assert.equal(catalog.repo, 'NKBaa/pve-vm-templates');
  assert.equal(catalog.templates.length, 4);
  assert.equal(catalog.templates.filter(template => template.archiveKind === 'multipart').length, 2);
  assert.equal(catalog.templates[0].source, 'manifest');
  assert.equal(catalog.templates[0].kind, 'vzdump');
  assert.equal(catalog.templates[0].alias, 'Ubuntu-22.04');
  assert.equal(catalog.templates[1].source, 'release');
  assert.equal(catalog.templates[1].kind, 'disk');
  assert.equal(catalog.templates[1].format, 'qcow2');
  assert.equal(catalog.templates[1].alias, 'debian-12');
});

test('GitHub template catalog authenticates Release API requests without exposing the token', async (t) => {
  const { listGitHubTemplates } = await import('../src/node-components.mjs');
  const previous = process.env.GITHUB_TOKEN;
  t.after(() => {
    if (previous === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previous;
  });
  const cases = [
    { token: 'github_pat_example', status: 200 },
    { token: 'github_pat_example', status: 401, warning: /令牌无效/ },
    { token: '', status: 403, quotaHeaders: { 'x-ratelimit-remaining': '0' }, warning: /已达限额/ },
    { token: 'github_pat_example', status: 403, quotaHeaders: { 'retry-after': '60' }, warning: /已达限额/ },
    { token: 'github_pat_example', status: 429, warning: /已达限额/ },
    { token: 'github_pat_example', status: 302, warning: /无法读取 GitHub Release API/ },
  ];
  for (const { token, status, quotaHeaders, warning } of cases) {
    if (token) process.env.GITHUB_TOKEN = token;
    else delete process.env.GITHUB_TOKEN;
    const requests = [];
    const catalog = await listGitHubTemplates({ fetchImpl: async (url, options) => {
      requests.push({ url: new URL(url), options });
      if (url.endsWith('/templates.json')) return new Response(null, { status: 404 });
      if (status === 302) throw new Error('Unexpected redirect with credential ' + token);
      return new Response(JSON.stringify([]), { status, headers: quotaHeaders });
    } });
    assert.equal(requests.length, 2);
    const [manifest, releases] = requests;
    assert.equal(manifest.url.origin, 'https://raw.githubusercontent.com');
    assert.equal(manifest.options.headers.Authorization, undefined);
    assert.equal(releases.url.origin, 'https://api.github.com');
    assert.equal(releases.options.headers.Authorization, token ? 'Bearer ' + token : undefined);
    assert.equal(releases.options.redirect, token ? 'error' : undefined);
    if (warning) assert.match(catalog.warnings.join(' '), warning);
    else assert.deepEqual(catalog.warnings, []);
    if (token) assert.ok(!JSON.stringify(catalog).includes(token));
  }
});

test('importGitHubTemplate supports vzdump qmrestore and qcow2 importdisk via async job and binds node template', async () => {
  const { createNodeComponentJobHandlers } = await import('../src/node-components.mjs');
  const root = await mkdtemp(join(tmpdir(), 'idc-gh-tpl-'));
  const store = await createTestStore();
  const vault = new SecretVault('node-gh-tpl-test-vault-key-32-bytes');
  const node = normalizeComputeNode({
    id: 'pve-gh', name: 'PVE GH', driverType: 'mock',
    pve: { endpoint: 'https://192.0.2.20:8006', storage: 'local-lvm', bridge: 'vmbr0' },
    ssh: { enabled: true, host: '192.0.2.20', port: 22, username: 'root', authType: 'password' },
    sshPassword: 'ssh-password',
  }, null, { vault });
  store.write((db) => { db.computeNodes.push(node); });

  const cmds = [];
  const fakeSsh = async (_cred, cmd) => {
    cmds.push(cmd);
    const vmidMatch = cmd.match(/VMID='(\d+)'/);
    const vmid = vmidMatch ? vmidMatch[1] : '9005';
    return { stdout: `IMPORTED_VMID:${vmid}:409600000\n`, stderr: '', exitCode: 0 };
  };
  const fakeDriverFactory = () => ({
    nextVmId: async () => '9005',
  });

  const handlers = createNodeComponentJobHandlers({ store, vault, sshRunner: fakeSsh, driverFactory: fakeDriverFactory });
  enqueueJob(store, {
    type: 'node_template_import',
    targetType: 'node',
    targetId: 'pve-gh',
    payload: {
      nodeId: 'pve-gh',
      url: 'https://github.com/NKBaa/pve-vm-templates/releases/download/v1.0.0/ubuntu-22.04-root.vma.zst',
      filename: 'ubuntu-22.04-root.vma.zst',
      alias: 'Ubuntu-22.04',
      vmid: '9001',
      asDefault: true,
    },
  });
  enqueueJob(store, {
    type: 'node_template_import',
    targetType: 'node',
    targetId: 'pve-gh',
    payload: {
      nodeId: 'pve-gh',
      url: 'https://github.com/NKBaa/pve-vm-templates/releases/download/v1.0.0/debian-12.qcow2',
      filename: 'debian-12.qcow2',
      alias: 'Debian-12',
      asDefault: false,
    },
  });

  const res = await runJobs(store, handlers);
  assert.equal(res.length, 2);
  assert.equal(res[0].status, 'completed');
  assert.equal(res[1].status, 'completed');
  assert.ok(cmds.some((c) => /qmrestore/.test(c)));
  assert.ok(cmds.some((c) => /qmrestore/.test(c) && /qm template/.test(c)));
  assert.ok(cmds.some((c) => /qm importdisk/.test(c)));
  assert.ok(cmds.some((c) => /--ciuser root/.test(c)));
  assert.ok(cmds.some((c) => /qm importdisk/.test(c) && /qm template/.test(c)));

  const updatedNode = store.read().computeNodes[0];
  assert.equal(updatedNode.pve.templateVmid, '9001');
  assert.equal(updatedNode.pve.imageSources['Ubuntu-22.04'], 'template:9001');
  assert.equal(updatedNode.pve.imageSources['Debian-12'], 'template:9005');

  await rm(root, { recursive: true, force: true });
});

test('GET /admin/compute-nodes/:id/github-templates returns catalog for existing node', async () => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { createApp } = await import('../server.mjs');
  const { addUser } = await import('../src/store.mjs');
  const root = await mkdtemp(join(tmpdir(), 'idc-gh-route-'));
  const store = await createTestStore();
  const vault = new SecretVault('gh-route-test-vault-key-32-bytes');
  store.write((db) => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    db.computeNodes.push(normalizeComputeNode({ id: 'pve-node-1', name: 'PVE 1', driverType: 'mock' }, null, { vault }));
  });
  const server = createServer(createApp({ store, vault, bootstrapAdmin: false }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const login = await fetch(base + '/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: 'admin@example.test', password: 'admin-password-123' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const res = await fetch(base + '/admin/compute-nodes/pve-node-1/github-templates?repo=NKBaa%2Fpve-vm-templates', {
      headers: { cookie },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()).data;
    assert.equal(body.repo, 'NKBaa/pve-vm-templates');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('node_component_install and node_template_import persist job.progress updates', async () => {
  const { createNodeComponentJobHandlers } = await import('../src/node-components.mjs');
  const root = await mkdtemp(join(tmpdir(), 'idc-node-progress-'));
  const store = await createTestStore();
  const vault = new SecretVault('node-progress-test-vault-key-32-bytes');
  const node = normalizeComputeNode({
    id: 'pve-prog', name: 'PVE Prog', driverType: 'mock',
    pve: { endpoint: 'https://192.0.2.30:8006', storage: 'local-lvm', bridge: 'vmbr0' },
    ssh: { enabled: true, host: '192.0.2.30', port: 22, username: 'root', authType: 'password' },
    sshPassword: 'ssh-password',
  }, null, { vault });
  store.write((db) => { db.computeNodes.push(node); });

  const fakeSsh = async (_cred, cmd, options = {}) => {
    options.onLine?.({ type: 'progress', phase: 'downloading', bytes: 500, total: 1000 });
    options.onLine?.({ type: 'progress', phase: 'downloaded', bytes: 1000, total: 1000 });
    if (cmd.includes('qmrestore') || cmd.includes('qm importdisk')) {
      options.onLine?.({ type: 'progress', phase: 'importing', bytes: 1000, total: 1000 });
      return { stdout: 'IMPORTED_VMID:9010:1000\n', stderr: '', exitCode: 0 };
    }
    return { stdout: '1000\n', stderr: '', exitCode: 0 };
  };
  const fakeDriverFactory = () => ({ nextVmId: async () => '9010' });
  const handlers = createNodeComponentJobHandlers({ store, vault, sshRunner: fakeSsh, driverFactory: fakeDriverFactory });

  const compJob = enqueueJob(store, {
    type: 'node_component_install',
    targetType: 'node',
    targetId: 'pve-prog',
    payload: { nodeId: 'pve-prog', componentId: 'rescue-systemrescue', applyToNode: true },
  });
  const tplJob = enqueueJob(store, {
    type: 'node_template_import',
    targetType: 'node',
    targetId: 'pve-prog',
    payload: {
      nodeId: 'pve-prog',
      url: 'https://github.com/NKBaa/pve-vm-templates/releases/download/v1.0.0/ubuntu-24.04.vma.zst',
      filename: 'ubuntu-24.04.vma.zst',
      alias: 'Ubuntu-24.04',
      sizeBytes: 1000,
    },
  });

  const results = await runJobs(store, handlers);
  assert.equal(results.length, 2);
  assert.equal(results[0].status, 'completed');
  assert.equal(results[1].status, 'completed');

  const jobs = store.read().asyncJobs;
  const doneComp = jobs.find((j) => j.id === compJob.id);
  const doneTpl = jobs.find((j) => j.id === tplJob.id);
  assert.equal(doneComp.progress.phase, 'completed');
  assert.equal(doneComp.progress.percent, 100);
  assert.equal(doneComp.progress.bytes, 1000);
  assert.equal(doneTpl.progress.phase, 'completed');
  assert.equal(doneTpl.progress.percent, 100);
  assert.equal(doneTpl.progress.total, 1000);

  await rm(root, { recursive: true, force: true });
});

test('installNodeComponent supports Windows PE rescue ISO and records winRescueIso on node', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-node-winpe-'));
  const store = await createTestStore();
  const vault = new SecretVault('node-winpe-test-vault-key-32-by');
  const node = normalizeComputeNode({
    id: 'pve-winpe', name: 'PVE WinPE', driverType: 'mock',
    pve: { endpoint: 'https://192.0.2.19:8006' },
    ssh: { enabled: true, host: '192.0.2.19', port: 22, username: 'root', authType: 'password' },
    sshPassword: 'ssh-password',
  }, null, { vault });
  store.write((db) => { db.computeNodes.push(node); });

  const commands = [];
  const fakeSsh = async (_cred, cmd) => {
    commands.push(cmd);
    return { stdout: '524288000\n', stderr: '', exitCode: 0 };
  };

  const handlers = createNodeComponentJobHandlers({ store, vault, sshRunner: fakeSsh });
  enqueueJob(store, {
    type: 'node_component_install',
    targetType: 'node',
    targetId: 'pve-winpe',
    payload: {
      nodeId: 'pve-winpe',
      componentId: 'rescue-winpe',
      customUrl: 'https://example.test/winpe-rescue.iso',
      filename: 'winpe-rescue.iso',
      kind: 'win_rescue_iso',
      applyToNode: true,
    },
  });
  const results = await runJobs(store, handlers);
  assert.equal(results[0].status, 'completed');
  const updated = store.read().computeNodes[0];
  assert.equal(updated.pve.winRescueIso, 'local:iso/winpe-rescue.iso');
  assert.ok(commands.some((c) => c.includes('winpe-rescue.iso') && c.includes('\\n')));

  await rm(root, { recursive: true, force: true });
});

test('node_component_install and DELETE /admin/compute-nodes/:id/jobs cleans finished history and keeps active jobs', async () => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { createApp } = await import('../server.mjs');
  const { addUser } = await import('../src/store.mjs');
  const root = await mkdtemp(join(tmpdir(), 'idc-node-jobs-clear-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => {
    db.computeNodes.push(normalizeComputeNode({ id: 'pve-clear', name: 'Clear', driverType: 'mock' }));
    db.asyncJobs.push(
      { id: 1, type: 'node_component_install', targetType: 'node', targetId: 'pve-clear', status: 'completed', payload: { componentId: 'rescue-alpine' }, createdAt: new Date().toISOString() },
      { id: 2, type: 'node_component_install', targetType: 'node', targetId: 'pve-clear', status: 'failed', payload: { componentId: 'rescue-systemrescue' }, error: 'err', createdAt: new Date().toISOString() },
      { id: 3, type: 'node_component_install', targetType: 'node', targetId: 'pve-clear', status: 'running', payload: { componentId: 'rescue-winpe-wepe64' }, createdAt: new Date().toISOString() },
    );
  });
  const app = createApp({ store, bootstrapAdmin: false, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const login = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@example.test', password: 'admin-password-123' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const csrf = (await login.json()).data.csrf;
    const del = await fetch(base + '/admin/compute-nodes/pve-clear/jobs', { method: 'DELETE', headers: { cookie, 'x-csrf-token': csrf } });
    assert.equal(del.status, 200);
    assert.equal((await del.json()).data.deleted, 2);
    const list = await (await fetch(base + '/admin/compute-nodes/pve-clear/jobs', { headers: { cookie } })).json();
    assert.equal(list.data.jobs.length, 1);
    assert.equal(list.data.jobs[0].id, 3);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('node control returns host resources and saves independent physical-interface totals', async () => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { createApp } = await import('../server.mjs');
  const { addUser } = await import('../src/store.mjs');
  const root = await mkdtemp(join(tmpdir(), 'idc-node-ctrl-metrics-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => {
    db.computeNodes.push(normalizeComputeNode({ id: 'pve-metrics', name: 'Metrics', driverType: 'mock', bandwidth: { totalMbps: 1000, maxMbps: 200 } }));
    db.computeNodes.push(normalizeComputeNode({ id: '001', name: 'Disabled', driverType: 'mock', enabled: false }));
    for (const driverType of ['manual', 'zmf']) db.computeNodes.push(normalizeComputeNode({ id: driverType, driverType }));
  });
  const app = createApp({ store, bootstrapAdmin: false, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const login = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@example.test', password: 'admin-password-123' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const csrf = (await login.json()).data.csrf;
    const nodeUrl = base + '/admin/compute-nodes/pve-metrics';
    const metricsUrl = base + '/admin/compute-nodes/metrics?nodeId=pve-metrics';
    const metricsResponse = await fetch(metricsUrl, { headers: { cookie } });
    assert.equal(metricsResponse.status, 200);
    const metrics = (await metricsResponse.json()).data;
    assert.equal(metrics.nodeId, 'pve-metrics');
    assert.equal(metrics.enabled, true);
    assert.equal(metrics.metricsSupported, true);
    assert.equal(metrics.status.cpuinfo.model, 'Mock EPYC 7763');
    assert.deepEqual(metrics.network, { status: 'simulated', rxMbps: 6, txMbps: 14.9, totalInMbps: null, totalMbps: null });
    assert.equal(metrics.status.memory.total, 16 * 1024 ** 3);
    assert.ok(metrics.sampledAt);
    const list = await (await fetch(base + '/admin/compute-nodes?view=metrics', { headers: { cookie } })).json();
    assert.deepEqual(Object.keys(list.data.nodes[0]), ['id', 'name', 'driverType', 'enabled', 'metricsSupported', 'configVersion']);
    assert.deepEqual(list.data.nodes.map(node => node.metricsSupported), [true, true, false, false]);
    const configVersionFor = id => list.data.nodes.find(node => node.id === id).configVersion;
    assert.ok(configVersionFor('pve-metrics'));
    assert.equal(metrics.configVersion, configVersionFor('pve-metrics'));
    const disabled = await (await fetch(base + '/admin/compute-nodes/metrics?nodeId=001', { headers: { cookie } })).json();
    assert.deepEqual(disabled.data, { nodeId: '001', enabled: false, metricsSupported: true, configVersion: configVersionFor('001') });
    for (const nodeId of ['manual', 'zmf']) {
      const response = await fetch(base + `/admin/compute-nodes/metrics?nodeId=${nodeId}`, { headers: { cookie } });
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json()).data, { nodeId, enabled: true, metricsSupported: false, configVersion: configVersionFor(nodeId) });
    }
    assert.equal((await fetch(metricsUrl)).status, 401);
    const missing = await fetch(base + '/admin/compute-nodes/metrics?nodeId=removed', { headers: { cookie } });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error.code, 'NOT_FOUND');
    const control = async () => (await (await fetch(nodeUrl + '/control?live=1', { headers: { cookie } })).json()).data;
    const patch = (path, data) => fetch(nodeUrl + path, { method: 'PATCH', headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body: JSON.stringify(data) });
    const setPort = (name, data) => patch('/network-interfaces/' + name + '/bandwidth', data);
    const ctrl1 = await control();
    assert.equal(ctrl1.status.cpuinfo.model, 'Mock EPYC 7763');
    assert.ok(ctrl1.storage.some(s => s.storage === 'local-lvm'));
    assert.equal(ctrl1.network.status, 'simulated');
    assert.deepEqual(ctrl1.network.interfaces.map(p => [p.name, p.txMbps, p.totalMbps]), [['eno1', 12.5, null], ['eno2', 2.4, null]]);
    assert.equal((await setPort('vmbr0', { totalMbps: 1000 })).status, 404);
    assert.equal((await setPort('eno1', { totalMbps: 0 })).status, 400);
    const [first, second] = await Promise.all([
      setPort('eno1', { totalMbps: 2500, totalInMbps: 1200 }),
      setPort('eno2', { totalMbps: 100 }),
    ]);
    assert.equal(first.status, 200);
    assert.deepEqual((await first.json()).data, { name: 'eno1', totalMbps: 2500, totalInMbps: 1200 });
    assert.equal(second.status, 200);
    assert.equal((await patch('', { bandwidth: { maxMbps: 250 } })).status, 200);
    assert.deepEqual((await control()).network.interfaces.map(p => [p.name, p.totalMbps, p.totalInMbps]), [['eno1', 2500, 1200], ['eno2', 100, null]]);
    const updated = await (await fetch(metricsUrl, { headers: { cookie } })).json();
    assert.deepEqual(updated.data.network, { status: 'simulated', rxMbps: 6, txMbps: 14.9, totalInMbps: 1300, totalMbps: 2600 });
    assert.equal((await setPort('eno1', { totalMbps: null })).status, 200);
    assert.equal((await control()).network.interfaces[0].totalMbps, null);
    assert.equal(store.read().computeNodes[0].bandwidth.maxMbps, 250);
    assert.equal(store.read().computeNodes[0].bandwidth.interfaces.eno2.totalMbps, 100);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('dashboard bandwidth excludes disconnected ports and identifies subtotals per direction', () => {
  const network = { status: 'ok', interfaces: [
    { name: 'eno1', link: 'up', rxMbps: 0, txMbps: 4 },
    { name: 'eno2', link: 'up', rxMbps: 0, txMbps: null },
    { name: 'eno3', link: 'down', rxMbps: null, txMbps: null },
  ] };
  const bandwidth = { interfaces: { eno1: { totalMbps: 100 }, eno2: { totalMbps: 100, totalInMbps: 200 } } };
  assert.deepEqual(nodeBandwidthSummary(network, bandwidth), {
    status: 'partial', txPartial: true, rxMbps: 0, txMbps: 4, totalInMbps: 300, totalMbps: null,
  });
  assert.deepEqual(nodeBandwidthSummary({ status: 'ok', interfaces: [network.interfaces[2]] }), { status: 'disconnected' });
});

test('dashboard probes reuse PVE tickets and validate successful and failed samples against the current node', { timeout: 5000 }, async () => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { createApp } = await import('../server.mjs');
  const { addUser } = await import('../src/store.mjs');
  const store = await createTestStore();
  const vault = new SecretVault('dashboard-metrics-test-vault-key');
  const logins = [];
  let storageFailure;
  let storageRequests = 0;
  let pausedStatus;
  let expiredTicket;
  let hostStatus = { cpu: 0.25 };
  let hostStatusCode = 200;
  let storageRows = [{ storage: 'local', total: 100, used: 40 }];
  const pve = createServer(async (req, res) => {
    const send = (data, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ data }));
    if (req.url === '/api2/json/access/ticket') {
      let body = '';
      for await (const chunk of req) body += chunk;
      logins.push(new URLSearchParams(body).get('password'));
      return send({ ticket: `ticket-${logins.length}` });
    }
    if (req.headers.cookie === expiredTicket || req.headers.cookie !== `PVEAuthCookie=ticket-${logins.length}`) return send(null, 401);
    if (req.url.endsWith('/status')) {
      if (pausedStatus) {
        pausedStatus.started.resolve();
        await pausedStatus.release.promise;
      }
      return send(hostStatus, hostStatusCode);
    }
    if (req.url.endsWith('/storage')) {
      storageRequests++;
      return storageFailure ? send(null, storageFailure) : send(storageRows);
    }
    send(null, 404);
  });
  const server = createServer(createApp({ store, vault, bootstrapAdmin: false }));
  pve.listen(0, '127.0.0.1');
  server.listen(0, '127.0.0.1');
  try {
    await Promise.all([once(pve, 'listening'), once(server, 'listening')]);
    store.write(db => {
      addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
      db.computeNodes.push(normalizeComputeNode({
        id: 'pve-dashboard', pveAuthMethod: 'password', pvePassword: 'fixture-password',
        pve: { endpoint: `http://127.0.0.1:${pve.address().port}` },
      }, null, { vault }));
    });
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    const login = await fetch(base + '/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: 'admin@example.test', password: 'admin-password-123' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const { data: { csrf } } = await login.json();
    const readMetrics = () => fetch(base + '/admin/compute-nodes/metrics?nodeId=pve-dashboard', { headers: { cookie } });
    const metrics = async () => {
      const response = await readMetrics();
      assert.equal(response.status, 200);
      return (await response.json()).data;
    };
    const first = await metrics();
    assert.equal(first.storage[0].storage, 'local');
    assert.deepEqual(first.network, { status: 'ssh_disabled' });
    assert.deepEqual(logins, ['fixture-password']);

    for (const status of [503, 403, 403]) {
      storageFailure = status;
      const partial = await metrics();
      assert.equal(partial.status.cpu, 0.25);
      assert.equal(partial.storageUnavailable, true);
      assert.equal(partial.configVersion, first.configVersion);
    }
    assert.equal(storageRequests, 4);
    assert.deepEqual(logins, ['fixture-password']);

    storageFailure = undefined;
    expiredTicket = 'PVEAuthCookie=ticket-1';
    const recovered = await metrics();
    assert.equal(recovered.storage[0].storage, 'local');
    assert.equal(recovered.storageUnavailable, undefined);
    assert.deepEqual(logins, ['fixture-password', 'fixture-password']);

    storageRows = [
      { storage: 'unknown-usage', total: 100 },
      { storage: 'empty', total: '100', used: '0' },
      { storage: 'invalid-usage', total: 100, used: '' },
    ];
    const partialStorage = await metrics();
    assert.deepEqual(partialStorage.storage.map(({ storage, total, used }) => [storage, total, used]), [
      ['unknown-usage', 100, null], ['empty', 100, 0], ['invalid-usage', 100, null],
    ]);
    storageRows = [{ storage: 'local', total: 100, used: 40 }];

    for (const emptyStatus of [null, {}, { memory: {}, loadavg: [] }, {
      cpu: false, uptime: ' ', memory: { total: 100 }, rootfs: { total: 0, used: 0 }, loadavg: ['not available'],
    }]) {
      hostStatus = emptyStatus;
      const unavailable = await readMetrics();
      assert.equal(unavailable.status, 502);
      assert.equal((await unavailable.json()).error.code, 'NODE_STATUS_UNAVAILABLE');
    }
    hostStatus = { memory: { total: '100', used: 0 } };
    assert.equal((await metrics()).status.memory.used, 0);
    hostStatus = { loadavg: ['0.00'] };
    assert.deepEqual((await metrics()).status.loadavg, ['0.00']);
    hostStatus = { cpu: 0 };
    assert.equal((await metrics()).status.cpu, 0);

    hostStatusCode = 503;
    const failed = await readMetrics();
    assert.equal(failed.status, 503);
    assert.equal((await failed.json()).error.code, 'PVE_HTTP_ERROR');

    let configVersion = first.configVersion;
    for (const upstreamStatus of [200, 503]) {
      hostStatusCode = upstreamStatus;
      pausedStatus = { started: Promise.withResolvers(), release: Promise.withResolvers() };
      const outdated = readMetrics();
      await pausedStatus.started.promise;
      const updated = await fetch(base + '/admin/compute-nodes/pve-dashboard', {
        method: 'PATCH', headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
        body: JSON.stringify({ pvePassword: 'fixture-password-' + upstreamStatus }),
      });
      assert.equal(updated.status, 200);
      pausedStatus.release.resolve();
      pausedStatus = undefined;
      const rejected = await outdated;
      assert.equal(rejected.status, 409, 'Outdated probe returned HTTP ' + upstreamStatus + ' from PVE');
      assert.equal((await rejected.json()).error.code, 'NODE_METRICS_CONFIG_CHANGED');

      hostStatusCode = 200;
      const latest = await metrics();
      assert.notEqual(latest.configVersion, configVersion);
      assert.equal(latest.status.cpu, 0);
      configVersion = latest.configVersion;
    }
    assert.deepEqual(logins, ['fixture-password', 'fixture-password', 'fixture-password-200', 'fixture-password-503']);

    // Accept the TCP connection but withhold the SSH greeting until the host metrics arrive.
    const { createServer: createTcpServer } = await import('node:net');
    const ssh = createTcpServer();
    ssh.listen(0, '127.0.0.1');
    await once(ssh, 'listening');
    const connected = once(ssh, 'connection');
    let socket;
    try {
      store.write(db => {
        db.computeNodes[0] = normalizeComputeNode({
          ssh: { enabled: true, host: '127.0.0.1', port: ssh.address().port, username: 'fixture', hostKeyFingerprint: 'SHA256:AAAA' },
          sshPassword: 'test-password',
        }, db.computeNodes[0], { vault });
      });
      const host = await metrics();
      assert.equal(host.status.cpu, 0);
      assert.deepEqual(host.network, { status: 'pending' });
      [socket] = await connected;
      const before = storageRequests;
      const pending = fetch(base + '/admin/compute-nodes/metrics?nodeId=pve-dashboard&view=network', { headers: { cookie } });
      socket.destroy();
      const { data } = await (await pending).json();
      assert.equal(data.configVersion, host.configVersion);
      assert.deepEqual(data.network, { status: 'unavailable' });
      assert.equal(storageRequests, before);
    } finally {
      socket?.destroy();
      ssh.close();
    }
  } finally {
    pausedStatus?.release.resolve();
    await Promise.all([server, pve].map(listener => new Promise(resolve => listener.close(resolve))));
  }
});

test('live node cards keep refreshing past a slow node and retain stale storage with its original timestamp', async () => {
  const source = appSource;
  const start = source.indexOf('function nodeMetricNumber(');
  const end = source.indexOf('\nconst emailTypes =', start);
  assert.ok(start >= 0 && end > start);
  const grid = { cards: [], markup: '', querySelectorAll() { return this.cards; } };
  Object.defineProperty(grid, 'innerHTML', {
    get() { return this.markup; },
    set(markup) {
      this.markup = markup;
      this.cards = [...markup.matchAll(/<article class="tile node-overview-card" data-node-live-card>([\s\S]*?)<\/article>/g)]
        .map(([, content]) => ({ innerHTML: content }));
    },
  });
  const button = { disabled: false, addEventListener(_type, handler) { this.listener = handler; } };
  const errorBox = { innerHTML: '' };
  const root = {
    isConnected: true,
    querySelector(selector) {
      return ({ '[data-node-overview-grid]': grid, '[data-node-overview-error]': errorBox, '[data-refresh-nodes]': button })[selector];
    },
  };
  const requests = [];
  const slowNode = Promise.withResolvers();
  let slowNetwork = Promise.withResolvers();
  const timers = new Map();
  const pollingSource = source.slice(source.indexOf('function createPollingRefresh('), source.indexOf('const record ='));
  const settle = () => new Promise(setImmediate);
  let nextTimer = 0;
  let nodeARequests = 0;
  let nodeASample = {
    configVersion: 'host-a', sampledAt: '2026-12-15T00:00:00Z',
    network: { status: 'ok', rxMbps: 0, txMbps: 12.5, totalInMbps: null, totalMbps: 100 },
    status: { cpu: 0, uptime: 0, loadavg: [0, 0.1, 0.2], memory: { total: 16, used: 0 }, rootfs: { total: 100, used: 10 } },
    storage: [{ storage: 'local-lvm', total: 100, used: 10 }],
  };
  const refresh = async (next = nodeASample) => {
    nodeASample = next;
    button.listener();
    await settle();
  };
  let listUnavailable = false;
  const nodes = [
    { id: 'node-a', name: '零值节点', enabled: true, driverType: 'pve', metricsSupported: true, configVersion: 'host-a' },
    { id: 'node-b', name: '响应慢的节点', enabled: true, driverType: 'pve', metricsSupported: true, configVersion: 'slow-host' },
    { id: 'node-off', name: '停用节点', enabled: false, driverType: 'pve', metricsSupported: true },
    { id: 'node-manual', name: '人工节点', enabled: true, driverType: 'manual', metricsSupported: false },
  ];
  vm.runInNewContext(`
    ${pollingSource}
    ${source.slice(start, end)}
    mountNodeOverview(root);
  `, {
    root, document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    setTimeout(callback, delay) { assert.equal(delay, 500); timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout(timer) { timers.delete(timer); },
    alertBox: message => message, empty: message => message,
    e: value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]),
    t: (message, params = {}) => Object.entries(params).reduce((text, [key, value]) => text.replaceAll(`{${key}}`, value), message),
    statusBadge: (_status, label) => `<b>${label}</b>`, formatBytes: value => `${Number(value).toFixed(0)} B`, date: value => value,
    async api(path) {
      requests.push(path);
      if (path === '/admin/compute-nodes?view=metrics') {
        if (listUnavailable) throw new Error('Node list unavailable');
        return { nodes };
      }
      if (path.endsWith('?nodeId=node-a&view=network')) return slowNetwork.promise;
      if (path.endsWith('?nodeId=node-a')) {
        nodeARequests++;
        if (nodeASample instanceof Error) throw nodeASample;
        return nodeASample;
      }
      if (path.endsWith('?nodeId=node-b')) return slowNode.promise;
      assert.fail(path);
    },
  });
  await settle();
  assert.deepEqual(requests, ['/admin/compute-nodes?view=metrics', '/admin/compute-nodes/metrics?nodeId=node-a', '/admin/compute-nodes/metrics?nodeId=node-b']);
  assert.equal(grid.cards.length, 4);
  assert.match(grid.cards[0].innerHTML, /CPU 使用率[\s\S]*0\.0%/);
  assert.match(grid.cards[0].innerHTML, /aria-valuenow="0\.0"/);
  assert.match(grid.cards[0].innerHTML, /0 B \/ 16 B/);
  assert.match(grid.cards[0].innerHTML, /入口带宽<\/span><strong>0\.00 Mbps/);
  assert.match(grid.cards[0].innerHTML, /出口带宽<\/span><strong>12\.50 \/ 100 Mbps[\s\S]*aria-valuenow="12\.5"/);
  assert.match(grid.cards[1].innerHTML, /读取节点状态/);
  assert.match(grid.cards[2].innerHTML, /已停用/);
  assert.match(grid.cards[3].innerHTML, /不支持采集/);
  assert.equal(errorBox.innerHTML, '');
  assert.equal(button.disabled, false);
  assert.equal(timers.size, 1);

  await refresh({
    configVersion: 'host-a', sampledAt: '2026-12-15T00:00:10Z', status: { cpu: 0.25 }, storage: [], storageUnavailable: true,
    network: { status: 'waiting' },
  });
  assert.equal(nodeARequests, 2);
  assert.match(grid.cards[0].innerHTML, /等待采样/);
  assert.doesNotMatch(grid.cards[0].innerHTML, /Mbps/);
  assert.match(grid.cards[0].innerHTML, /25\.0%[\s\S]*local-lvm/);
  assert.match(grid.cards[0].innerHTML, /部分采集失败/);
  assert.match(grid.cards[0].innerHTML, /存储池采集失败，保留上次数据[\s\S]*datetime="2026-12-15T00:00:00Z"/);
  assert.match(grid.cards[0].innerHTML, /上次采集[\s\S]*datetime="2026-12-15T00:00:10Z"/);

  const [timer, callback] = timers.entries().next().value;
  timers.delete(timer);
  nodeASample = new Error('node-a temporarily unavailable');
  callback();
  await settle();
  assert.equal(nodeARequests, 3);
  assert.equal(button.disabled, false);
  assert.equal(requests.filter(path => path.endsWith('?nodeId=node-b')).length, 1);
  assert.match(grid.cards[0].innerHTML, /采集失败，保留上次数据/);
  assert.match(grid.cards[0].innerHTML, /25\.0%[\s\S]*local-lvm/);

  listUnavailable = true;
  await refresh();
  assert.equal(nodeARequests, 3);
  assert.equal(errorBox.innerHTML, 'Node list unavailable');
  assert.match(grid.cards[1].innerHTML, /暂时无法读取节点状态/);
  slowNode.resolve({ configVersion: 'slow-host', status: { cpu: 0.6 }, sampledAt: '2026-12-15T00:00:05Z' });
  await settle();
  assert.match(grid.cards[1].innerHTML, /采集失败，保留上次数据/);
  assert.doesNotMatch(grid.cards[1].innerHTML, /<b>在线<\/b>/);
  listUnavailable = false;

  // The node was edited after the list request and the sample is for another host.
  await refresh({
    configVersion: 'host-b', sampledAt: '2026-12-15T00:00:10Z', status: { cpu: 0.9 }, storage: [], storageUnavailable: true,
  });
  assert.match(grid.cards[0].innerHTML, /读取节点状态/);
  assert.doesNotMatch(grid.cards[0].innerHTML, /local-lvm|90\.0%/);

  nodes[0] = { ...nodes[0], name: '新宿主机', configVersion: 'host-b' };
  await refresh();
  assert.match(grid.cards[0].innerHTML, /新宿主机[\s\S]*90\.0%[\s\S]*暂时无法读取存储池/);
  assert.doesNotMatch(grid.cards[0].innerHTML, /local-lvm/);

  await refresh(Object.assign(new Error('Node config changed'), { code: 'NODE_METRICS_CONFIG_CHANGED' }));
  assert.match(grid.cards[0].innerHTML, /读取节点状态/);
  assert.doesNotMatch(grid.cards[0].innerHTML, /90\.0%|保留上次数据/);

  await refresh({
    configVersion: 'host-b', sampledAt: '2026-12-15T00:00:20Z', status: { cpu: 0.5 },
    storage: [{ storage: 'unknown-usage', total: 100, used: null }, { storage: 'empty-pool', total: 100, used: 0 }],
  });
  assert.match(grid.cards[0].innerHTML, /unknown-usage<\/span><strong>— \/ 100 B/);
  assert.match(grid.cards[0].innerHTML, /empty-pool<\/span><strong>0 B \/ 100 B/);
  assert.match(grid.cards[0].innerHTML, /部分存储池用量不可用/);
  assert.match(grid.cards[1].innerHTML, /<b>在线<\/b>/);
  assert.equal(errorBox.innerHTML, '');

  listUnavailable = true;
  await refresh();
  assert.equal(nodeARequests, 7);
  assert.match(grid.cards[1].innerHTML, /采集失败，保留上次数据/);
  assert.match(grid.cards[1].innerHTML, /60\.0%[\s\S]*datetime="2026-12-15T00:00:05Z"/);
  assert.doesNotMatch(grid.cards[1].innerHTML, /<b>在线<\/b>/);
  assert.match(grid.cards[2].innerHTML, /已停用/);
  assert.match(grid.cards[3].innerHTML, /不支持采集/);

  listUnavailable = false;
  [nodes[0], nodes[1]] = [nodes[1], nodes[0]];
  await refresh(Object.assign(new Error('PVE 404'), { status: 404, code: 'PVE_HTTP_ERROR' }));
  assert.match(grid.cards[1].innerHTML, /新宿主机[\s\S]*50\.0%[\s\S]*采集失败，保留上次数据/);
  assert.match(grid.cards[0].innerHTML, /响应慢的节点[\s\S]*60\.0%/);
  await refresh(Object.assign(new Error('Node deleted'), { status: 404, code: 'NOT_FOUND' }));
  assert.doesNotMatch(grid.cards[1].innerHTML, /50\.0%|保留上次数据|unknown-usage/);

  await refresh({ configVersion: 'host-b', status: { cpu: 0.3 }, network: { status: 'pending' } });
  assert.match(grid.cards[1].innerHTML, /30\.0%[\s\S]*正在读取带宽/);
  await refresh({ configVersion: 'host-b', status: { cpu: 0.4 }, network: { status: 'pending' } });
  assert.equal(requests.filter(path => path.endsWith('&view=network')).length, 1);
  slowNetwork.resolve({ configVersion: 'host-b', network: { status: 'partial', rxMbps: 0.008, txMbps: 0.004, txPartial: true } });
  await settle();
  assert.match(grid.cards[1].innerHTML, /部分采集失败[\s\S]*40\.0%[\s\S]*0\.01 Mbps[\s\S]*出口带宽（部分网口）[\s\S]*&lt; 0\.01 Mbps/);

  slowNetwork = Promise.withResolvers();
  await refresh({ configVersion: 'host-b', status: { cpu: 0.4 }, network: { status: 'pending' } });
  assert.match(grid.cards[1].innerHTML, /0.01 Mbps/);
  assert.doesNotMatch(grid.cards[1].innerHTML, /等待采样|正在读取带宽/);
  const oldProbe = Promise.withResolvers();
  await refresh(oldProbe.promise);
  nodes[1] = { ...nodes[1], configVersion: 'replacement', name: '重新添加的节点' };
  await refresh(new Error('First sample failed'));
  oldProbe.resolve({ configVersion: 'host-b', status: { cpu: 0.8 }, sampledAt: '2026-12-15T00:00:30Z' });
  slowNetwork.resolve({ configVersion: 'host-b', network: { status: 'ok', rxMbps: 99, txMbps: 100 } });
  await settle();
  assert.match(grid.cards[1].innerHTML, /重新添加的节点[\s\S]*暂时无法读取节点状态/);
  assert.doesNotMatch(grid.cards[1].innerHTML, /80\.0%|保留上次数据|Mbps/);
  nodes.length = 0;
  await refresh();
  assert.equal(grid.innerHTML, '暂无计算节点');
  root.isConnected = false;
  const count = requests.length;
  await refresh();
  assert.equal(requests.length, count);
});

test('POST /admin/compute-nodes/:id/rescue-iso switches active Linux or Windows PE rescue ISO', async () => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { createApp } = await import('../server.mjs');
  const { addUser } = await import('../src/store.mjs');
  const root = await mkdtemp(join(tmpdir(), 'idc-rescue-switch-'));
  const store = await createTestStore();
  store.write(db => addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' }));
  store.write(db => {
    db.computeNodes.push(normalizeComputeNode({
      id: 'pve-iso', name: 'ISO', driverType: 'mock',
      pve: { rescueIso: 'local:iso/alpine-standard-3.21.3-x86_64.iso' },
    }));
  });
  const app = createApp({ store, bootstrapAdmin: false, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const login = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@example.test', password: 'admin-password-123' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const csrf = (await login.json()).data.csrf;
    const sw1 = await fetch(base + '/admin/compute-nodes/pve-iso/rescue-iso', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ osType: 'linux', volid: 'local:iso/systemrescue-11.03-amd64.iso' }),
    });
    assert.equal(sw1.status, 200);
    assert.equal((await sw1.json()).data.pve.rescueIso, 'local:iso/systemrescue-11.03-amd64.iso');
    const sw2 = await fetch(base + '/admin/compute-nodes/pve-iso/rescue-iso', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ osType: 'windows', volid: 'local:iso/WePE_64.iso' }),
    });
    assert.equal(sw2.status, 200);
    assert.equal((await sw2.json()).data.pve.winRescueIso, 'local:iso/WePE_64.iso');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});


test('PveDriver.nodeHostStatus does not fetch VM/RRD network data and skips maintenance metadata on live=true', async () => {
  const { PveDriver } = await import('../src/compute/pve-driver.mjs');
  const { PveClient } = await import('../src/compute/pve-client.mjs');
  const calls = [];
  const client = new PveClient();
  client.nodeStatus = async () => ({ cpu: 0.1, memory: { used: 1024, total: 4096 }, uptime: 120 });
  client.nodeVersion = async () => { calls.push('version'); return { release: '9.2' }; };
  client.aptUpdates = async () => { calls.push('updates'); return []; };
  client.nodeServices = async () => { calls.push('services'); return []; };
  client.storage = async () => [];
  client.nodeRrdData = async () => { calls.push('rrd'); return []; };
  client.qemu = async () => { calls.push('vms'); return []; };
  const driver = new PveDriver({ nodeId: 'pve-live-test', nodeName: 'pve', client });
  const first = await driver.nodeHostStatus({ live: false });
  assert.equal(first.version.release, '9.2');
  assert.equal(first.networkRate, undefined);
  assert.deepEqual(calls, ['version', 'updates', 'services']);

  calls.length = 0;
  const second = await driver.nodeHostStatus({ live: true });
  assert.equal(second.status.uptime, 120);
  assert.equal(second.networkRate, undefined);
  assert.equal(calls.length, 0);
});
