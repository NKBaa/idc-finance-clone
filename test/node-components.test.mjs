import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTestStore } from './test-store.mjs';
import { SecretVault } from '../src/vault.mjs';
import { normalizeComputeNode } from '../src/node-management.mjs';
import { inspectNodeComponents, installNodeComponent, createNodeComponentJobHandlers } from '../src/node-components.mjs';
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
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(source, /btn\('删除模板', 'text-btn danger', `data-delete-node-template=/);
  assert.match(source, /nodeId, vmid: tpl\.vmid, name: tpl\.name, template: true/);
  assert.match(source, /请输入 DELETE 以确认销毁/);
  assert.match(source, /template \? '\?templateOnly=1' : ''/);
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

  const rebootRes = await runNodeMaintenance({ store, node, vault, action: 'reboot', sshRunner: fakeSsh });
  assert.equal(rebootRes.ok, true);
  assert.equal(rebootRes.via, 'pve-api');

  const refreshRes = await runNodeMaintenance({ store, node, vault, action: 'apt_refresh', sshRunner: fakeSsh });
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
  });
  const app = createApp({ store, bootstrapAdmin: false, epay: { options: { enabled: false } }, email: { enabled: false, configured: false, operatorAddresses: [] } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const login = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@example.test', password: 'admin-password-123' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const csrf = (await login.json()).data.csrf;
    const nodeUrl = base + '/admin/compute-nodes/pve-metrics';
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
    assert.equal((await setPort('eno1', { totalMbps: null })).status, 200);
    assert.equal((await control()).network.interfaces[0].totalMbps, null);
    assert.equal(store.read().computeNodes[0].bandwidth.maxMbps, 250);
    assert.equal(store.read().computeNodes[0].bandwidth.interfaces.eno2.totalMbps, 100);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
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
