import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { IKuaiClient } from '../src/ikuai.mjs';
import { checkGatewayRemoval, confirmGatewayAbsent, gatewayComponent, gatewayDeploymentCommand, gatewayRemovalCommand, gatewayNetwork, gatewayReleaseTarget, productionGatewayNetwork, productionGatewayResources, recoverGateway, releaseGatewayAddress } from '../src/web-gateway.mjs';
import { previewLogCleanup } from '../src/log-cleanup.mjs';
import { websiteAgent } from '../src/website-agent.mjs';
import { isAddressAvailable, releaseAddress } from '../src/ipam.mjs';
import { createNodeComponentJobHandlers } from '../src/node-components.mjs';
import { templateNodeScope } from '../src/template-delivery.mjs';
import { addPendingJob, runJobs } from '../src/jobs.mjs';

function fixture() {
  const node = { id: 'edge', driverType: 'pve', enabled: true, pve: { nodeName: 'pve', storage: 'local-lvm' }, ssh: { enabled: true } };
  const db = { sequence: 0, computeNodes: [node], instances: [], infraVms: [], asyncJobs: [], logs: [] };
  db.nodeNetworkBindings = [{ nodeId: node.id, natBridge: 'vmbr7', natVlanTag: 33 }];
  db.ipAddresses = [{ id: 'edge-ip', nodeId: node.id, ip: '192.168.9.8', prefix: 24, poolType: 'nat', status: 'available' }];
  const store = { read: () => db, write: fn => fn(db) };
  const job = addPendingJob(db, { type: 'node_component_install', targetType: 'node', targetId: node.id,
    payload: { nodeId: node.id, storage: node.pve.storage, componentId: gatewayComponent.id,
      network: gatewayNetwork(db, node), nodeScope: templateNodeScope(node), sha256: gatewayComponent.sha256, actorId: 1 } });
  let allocated = 0;
  const requests = [];
  const handler = createNodeComponentJobHandlers({ store,
    driverFactory: () => ({ nextVmId: async () => String(300 + ++allocated) }),
    sshRunner: async (_credentials, command, { onLine }) => {
      const spec = JSON.parse(Buffer.from(command.split(' ')[2], 'base64'));
      requests.push(spec);
      onLine({ type: 'progress', percent: 85 });
      if (requests.length === 1) throw new Error('connection lost');
      return { stdout: JSON.stringify({ vmid: spec.vmid, name: 'idc-web-gateway-' + spec.vmid, version: spec.version, identity: spec.identity, ingress: 'node' }) };
    },
  }).node_component_install;
  return { node, db, store, job, requests, deploy: () => handler(structuredClone(job)) };
}

test('gateway image metadata matches the published 0.3.3 template', () => {
  assert.equal(gatewayComponent.version, '0.3.3');
  assert.equal(gatewayComponent.path, '/var/lib/vz/idc-gateway/idc-web-gateway-0.3.3.vma.zst');
  assert.equal(gatewayComponent.sha256, 'a27593fbf537a628cd01bfc163876f7b1abd57ec78630e8664a7f1fa45f412a7');
  assert.equal(gatewayComponent.size, 228602411);
});

test('production gateway deployment validates and records administrator network and VM settings', async () => {
  const { node, db, job } = fixture();
  Object.assign(node, { ikuai: { mode: 'mock', publicHost: '203.0.113.10', wanInterface: 'wan1', srcAddr: '' } });
  job.payload.nodeScope = templateNodeScope(node);
  const base = gatewayNetwork(db, node);
  const network = { ...base, gateway: '192.168.9.1', dnsServers: ['1.1.1.1', '2001:4860:4860::8888'], publicIngress: 'gateway.example.com' };
  const resources = { cpus: 4, memoryGB: 8, diskGB: 32 };
  assert.deepEqual(productionGatewayNetwork(db, node, network), network);
  assert.equal(productionGatewayNetwork(db, node, { ...network, gateway: '192.168.10.1' }), null);
  assert.equal(productionGatewayNetwork(db, node, { ...network, publicIngress: '192.168.9.10' }), null);
  assert.deepEqual(productionGatewayResources(resources), resources);
  assert.equal(productionGatewayResources({ ...resources, diskGB: 7 }), null);
  Object.assign(job.payload, { gatewayMode: 'public', network, resources });
  const commandSettings = [];
  const handler = createNodeComponentJobHandlers({ store: { read: () => db, write: fn => fn(db) },
    driverFactory: () => ({ nextVmId: async () => '301' }),
    sshRunner: async (_credentials, command) => {
      commandSettings.push(JSON.parse(Buffer.from(command.split(' ')[2], 'base64')));
      return { stdout: JSON.stringify({ vmid: '301', name: 'idc-web-gateway-301', version: gatewayComponent.version,
        identity: commandSettings[0].identity, ingress: 'guest' }) };
    },
  }).node_component_install;
  await handler(structuredClone(job));
  assert.equal(commandSettings[0].resources.cpus, 4);
  assert.equal(commandSettings[0].resources.memoryGB, 8);
  assert.equal(commandSettings[0].network.publicIngress, 'gateway.example.com');
  assert.equal(db.infraVms[0].gatewayMode, 'public');
  assert.equal(db.infraVms[0].cpus, 4);
  assert.equal(db.infraVms[0].diskGB, 32);
});

test('gateway retries use one VMID and register exactly one protected infrastructure VM', async () => {
  const { deploy, job, db, requests } = fixture();
  await assert.rejects(deploy, /connection lost/);
  assert.equal(job.progress.percent, 85);
  assert.equal(job.payload.vmid, '301');
  assert.equal(db.infraVms.length, 0);
  await deploy();
  await deploy();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(db.ipAddresses[0].status, 'reserved');
  assert.equal(db.ipAddresses[0].gatewayReservation, job.id);
  assert.equal(db.infraVms[0].managementIp, '192.168.9.8');
  assert.equal(db.infraVms[0].gatewayIngress, 'node');
  assert.deepEqual(db.infraVms[0].gatewayNetwork, job.payload.network);
  assert.equal(db.infraVms.length, 1);
  assert.equal(db.infraVms[0].protected, true);
  assert.equal(db.infraVms[0].role, 'gateway');
  assert.equal(job.progress.percent, 100);
  assert.equal(db.logs.length, 1);
});

test('production gateway deployment creates TCP 80 and 443 mappings to the selected address', async () => {
  const { deploy, db, node, job } = fixture();
  Object.assign(node, { createdAt: new Date().toISOString(), ikuai: { mode: 'mock', publicHost: '203.0.113.10', wanInterface: 'wan1', srcAddr: '' } });
  job.payload.nodeScope = templateNodeScope(node);
  db.asyncJobs[0].payload.gatewayMode = 'public';
  db.asyncJobs[0].payload.network = { ...db.asyncJobs[0].payload.network, gateway: '192.168.9.1', dnsServers: ['1.1.1.1'], publicIngress: 'gateway.example.com' };
  db.asyncJobs[0].payload.resources = { cpus: 2, memoryGB: 1, diskGB: 8 };
  await assert.rejects(deploy, /connection lost/);
  await deploy();
  assert.deepEqual(db.natRules.map(row => [row.publicPort, row.privateIp, row.privatePort, row.protocol, row.status]), [
    [80, '192.168.9.8', 80, 'tcp', 'active'],
    [443, '192.168.9.8', 443, 'tcp', 'active'],
  ]);
  assert.ok(db.natRules.every(row => row.gatewayIdentity === db.infraVms[0].gatewayIdentity));
});

test('production gateway mapping automatically uses the public IPv4 reported by the selected iKuai WAN', async () => {
  const { node, db, job } = fixture();
  node.ikuai = { mode: 'mock', wanInterface: 'wan2', publicHost: '' };
  job.payload.gatewayMode = 'public';
  job.payload.network = { ...job.payload.network, gateway: '192.168.9.1', dnsServers: ['1.1.1.1'], publicIngress: '198.51.100.28' };
  job.payload.resources = { cpus: 2, memoryGB: 1, diskGB: 8 };
  const mappings = [];
  const handler = createNodeComponentJobHandlers({
    store: { read: () => db, write: fn => fn(db) },
    driverFactory: () => ({ nextVmId: async () => '301' }),
    ikuaiFactory: () => ({ configured: true, getWanInterfaces: async () => [
      { name: 'wan1', enabled: true, publicAddress: '198.51.100.10' },
      { name: 'wan2', enabled: true, publicAddress: '198.51.100.28' },
    ], getDnatRules: async () => [], addDnat: async rule => { mappings.push(rule); return { id: mappings.length }; } }),
    sshRunner: async (_credentials, command) => {
      const spec = JSON.parse(Buffer.from(command.split(' ')[2], 'base64'));
      return { stdout: JSON.stringify({ vmid: spec.vmid, name: 'idc-web-gateway-' + spec.vmid, version: spec.version, identity: spec.identity, ingress: 'guest' }) };
    },
  }).node_component_install;
  await handler(structuredClone(job));
  assert.equal(db.natRules.length, 2);
  assert.deepEqual(db.natRules.map(row => row.publicIp), ['198.51.100.28', '198.51.100.28']);
  assert.deepEqual(mappings.map(row => row.interfaceName), ['wan2', 'wan2']);
});

test('gateway deployment resumes the same VM after a public port conflict is released', async () => {
  const { node, db, job } = fixture();
  node.ikuai = { mode: 'mock', publicHost: '203.0.113.10', wanInterface: 'wan1' };
  job.payload.gatewayMode = 'public';
  job.payload.network = { ...job.payload.network, gateway: '192.168.9.1', dnsServers: ['1.1.1.1'], publicIngress: '203.0.113.10' };
  job.payload.resources = { cpus: 2, memoryGB: 1, diskGB: 8 };
  db.natRules = [{ nodeId: node.id, wanInterface: 'wan1', publicIp: '203.0.113.10', publicPort: 80, privateIp: '192.168.9.2', privatePort: 8080, protocol: 'tcp', status: 'active' }];
  const mappings = [];
  const requests = [];
  const handler = createNodeComponentJobHandlers({
    store: { read: () => db, write: fn => fn(db) },
    driverFactory: () => ({ nextVmId: async () => '301' }),
    ikuaiFactory: () => ({ configured: true, getWanInterfaces: async () => [], getDnatRules: async () => [],
      addDnat: async rule => { mappings.push(rule); return { id: mappings.length }; } }),
    sshRunner: async (_credentials, command) => {
      const spec = JSON.parse(Buffer.from(command.split(' ')[2], 'base64'));
      requests.push(spec.vmid);
      return { stdout: JSON.stringify({ vmid: spec.vmid, name: 'idc-web-gateway-' + spec.vmid, version: spec.version, identity: spec.identity, ingress: 'guest' }) };
    },
  }).node_component_install;
  await assert.rejects(handler(structuredClone(job)), /公网端口已被占用/);
  assert.equal(job.payload.vmid, '301');
  assert.equal(db.infraVms.length, 0);
  db.natRules.shift();
  await handler(structuredClone(job));
  assert.deepEqual(requests, ['301', '301']);
  assert.equal(db.infraVms.length, 1);
  assert.equal(mappings.length, 2);
});

for (const mode of ['legacy', 'v4']) {
  for (const previous of ['none', 'partial', 'lost-acknowledgement', 'lost-new-acknowledgement', 'conflicting-target']) {
    test(mode + ' gateway mappings have distinct short names and recover ' + previous, async t => {
      const { store, db, node, job } = fixture();
      const remoteRules = [];
      let nextId = 1;
      let fail443 = previous !== 'none';
      const server = createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const request = raw ? JSON.parse(raw) : {};
        res.setHeader('Content-Type', 'application/json');
        const reply = body => res.end(JSON.stringify(body));
        if (req.url === '/Action/login') return reply({ Result: 10000 });
        const action = mode === 'legacy' ? request.action : req.method === 'GET' ? 'show' : 'add';
        if (action === 'show') return reply({ code: 0, results: { total: remoteRules.length, data: remoteRules } });
        const fields = mode === 'legacy' ? request.param : request;
        if (!fields?.tagname || fields.tagname.length > 15 || remoteRules.some(row => row.tagname === fields.tagname)) {
          return reply({ code: 10002, message: '请求参数不合法' });
        }
        if (fields.wan_port === '443' && fail443) {
          fail443 = false;
          if (previous !== 'partial') remoteRules.push({ id: nextId++, ...fields });
          return reply({ code: 10002, message: '模拟提交失败' });
        }
        const row = { id: nextId++, ...fields };
        remoteRules.push(row);
        return reply({ code: 0, rowid: row.id });
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      t.after(() => new Promise(resolve => server.close(resolve)));
      const client = new IKuaiClient({ mode, baseUrl: 'http://127.0.0.1:' + server.address().port,
        username: 'test', password: 'test', apiToken: 'test', timeoutMs: 3000 });
      Object.assign(node, { ikuai: { mode, publicHost: '203.0.113.10', wanInterface: 'wan1', srcAddr: '' } });
      Object.assign(job.payload, { nodeScope: templateNodeScope(node), gatewayMode: 'public',
        network: { ...job.payload.network, gateway: '192.168.9.1', dnsServers: ['1.1.1.1'], publicIngress: 'gateway.example.com' },
        resources: { cpus: 2, memoryGB: 1, diskGB: 8 } });
      let restores = 0;
      const handlers = createNodeComponentJobHandlers({ store, ikuaiFactory: () => client,
        driverFactory: () => ({ nextVmId: async () => '301' }),
        sshRunner: async (_credentials, command) => {
          restores++;
          const spec = JSON.parse(Buffer.from(command.split(' ')[2], 'base64'));
          return { stdout: JSON.stringify({ vmid: spec.vmid, name: 'idc-web-gateway-' + spec.vmid,
            version: spec.version, identity: spec.identity, ingress: 'guest' }) };
        },
      });
      const deploy = () => handlers.node_component_install(structuredClone(job));
      if (previous !== 'none') {
        await assert.rejects(deploy, /443.*模拟提交失败/);
        assert.equal(db.infraVms.length, 0);
        assert.equal(db.natRules[0].status, 'active');
        assert.equal(db.natRules[1].status, 'failed');
        // Reproduce records written before port names were shortened.
        for (const rule of previous === 'lost-new-acknowledgement' ? [] : db.natRules) {
          rule.routerComment = 'IDCGW-' + rule.gatewayIdentity.slice(0, 12) + '-' + rule.publicPort;
          const remote = remoteRules.find(row => Number(row.wan_port) === rule.publicPort);
          if (remote) {
            remote.tagname = rule.routerComment.slice(0, 15);
            remote.comment = mode === 'v4' ? remote.tagname : rule.routerComment;
          }
        }
      }
      if (previous === 'conflicting-target') {
        remoteRules.find(row => row.wan_port === '443').lan_addr = '192.168.9.99';
        const snapshot = structuredClone(remoteRules);
        await assert.rejects(deploy, /现有网关映射目标不一致/);
        assert.deepEqual(remoteRules, snapshot);
        assert.equal(db.natRules[1].status, 'failed');
        assert.equal(db.infraVms.length, 0);
        return;
      }
      await deploy();
      const completedRestores = restores;
      await deploy();
      assert.equal(restores, completedRestores);
      assert.equal(job.payload.vmid, '301');
      assert.equal(db.infraVms.length, 1);
      assert.equal(db.natRules.length, 2);
      assert.deepEqual(remoteRules.map(row => [row.wan_port, row.lan_addr, row.lan_port]), [
        ['80', '192.168.9.8', '80'], ['443', '192.168.9.8', '443'],
      ]);
      assert.ok(db.natRules.every(row => row.status === 'active' && row.ikuaiRuleId));
      assert.ok(remoteRules.every(row => row.tagname.length <= 15));
      if (previous !== 'lost-acknowledgement') assert.notEqual(remoteRules[0].tagname, remoteRules[1].tagname);
    });
  }
}

test('an unconfirmed gateway VM fails immediately and retains its VMID and address for inspection', async () => {
  const { store, db, job, node } = fixture();
  const handlers = createNodeComponentJobHandlers({
    store,
    driverFactory: () => ({ nextVmId: async () => '301' }),
    sshRunner: async () => {
      throw Object.assign(new Error('VM 301 identity mismatch'), { code: 'GATEWAY_VM_UNCONFIRMED' });
    },
  });
  await runJobs(store, handlers, { limit: 1 });
  assert.equal(job.status, 'failed');
  assert.equal(job.attempts, 1);
  assert.equal(job.error, '网关虚拟机身份未确认，请先核对上次恢复结果');
  assert.equal(job.payload.vmid, '301');
  assert.equal(db.infraVms.length, 0);
  assert.equal(db.ipAddresses[0].gatewayReservation, job.id);
  assert.equal(gatewayReleaseTarget(db, db.ipAddresses[0]).node, node);
});

test('gateway deletion retains registration and its IP on failure and releases them only after confirmation', async () => {
  const { store, db, node, job: deployment, deploy } = fixture();
  await assert.rejects(deploy, /connection lost/);
  await deploy();
  deployment.status = 'completed';
  const gateway = structuredClone(db.infraVms[0]);
  const job = addPendingJob(db, { type: 'node_component_delete', targetType: 'node', targetId: node.id,
    payload: { componentId: gatewayComponent.id, nodeScope: templateNodeScope(node), gateway } });
  db.infraVms[0].gatewayDeleting = job.id;
  let fail = true;
  const handler = createNodeComponentJobHandlers({ store, sshRunner: async () => {
    if (fail) throw new Error('connection lost');
    return { stdout: JSON.stringify({ deleted: true, identity: gateway.gatewayIdentity }) };
  } }).node_component_delete;
  await assert.rejects(handler(job), /connection lost/);
  assert.equal(db.infraVms.length, 1);
  assert.equal(db.ipAddresses[0].gatewayReservation, deployment.id);
  fail = false;
  await handler(job);
  assert.equal(db.infraVms.length, 0);
  assert.equal(db.ipAddresses[0].gatewayReservation, undefined);
  assert.equal(db.ipAddresses[0].status, 'cooldown');
  await handler(job);
  assert.equal(db.infraVms.length, 0);
});

test('gateway removal refuses referenced, rebound, busy or changed-node targets', async () => {
  const { store, db, node, job: deployment, deploy } = fixture();
  await assert.rejects(deploy, /connection lost/);
  await deploy();
  deployment.status = 'completed';
  const gateway = structuredClone(db.infraVms[0]);
  db.websites = [{ gatewayId: gateway.id }];
  assert.throws(() => checkGatewayRemoval(db, node, gateway), /请先清理网关上的网站/);
  db.websites.length = 0;
  db.ipAddresses[0].websiteGatewayId = gateway.id;
  assert.throws(() => checkGatewayRemoval(db, node, gateway), /请先清理/);
  delete db.ipAddresses[0].websiteGatewayId;
  db.instances.push({ pve: { nodeId: node.id, vmid: gateway.vmid } });
  assert.throws(() => checkGatewayRemoval(db, node, gateway), /已被占用/);
  db.instances.length = 0;
  deployment.status = 'running';
  assert.throws(() => checkGatewayRemoval(db, node, gateway), /请等待网关任务/);
  deployment.status = 'completed';
  const job = { id: 999, targetId: node.id, payload: { componentId: gatewayComponent.id, nodeScope: templateNodeScope(node), gateway } };
  const handler = createNodeComponentJobHandlers({ store, sshRunner: async () => { throw new Error('must not connect'); } }).node_component_delete;
  node.ssh.host = 'changed';
  await assert.rejects(handler(job), /目标已变更/);
});

test('force gateway removal deletes website bindings and cancels pending website work', async () => {
  const { store, db, node, job: deployment, deploy } = fixture();
  await assert.rejects(deploy, /connection lost/);
  await deploy();
  deployment.status = 'completed';
  const gateway = structuredClone(db.infraVms[0]);
  db.websites = [{ id: 11, gatewayId: gateway.id }, { id: 12, gatewayId: gateway.id }];
  db.ipAddresses[0].websiteGatewayId = gateway.id;
  addPendingJob(db, { type: 'website_sync', targetType: 'web_gateway', targetId: String(gateway.id) });
  addPendingJob(db, { type: 'website_issue', targetType: 'website', targetId: '11' });
  const removal = addPendingJob(db, { type: 'node_component_delete', targetType: 'node', targetId: node.id,
    payload: { componentId: gatewayComponent.id, nodeScope: templateNodeScope(node), actorId: 1, gateway, force: true } });
  db.infraVms[0].gatewayDeleting = removal.id;
  const handler = createNodeComponentJobHandlers({ store, sshRunner: async () => ({
    stdout: JSON.stringify({ deleted: true, identity: gateway.gatewayIdentity }),
  }) }).node_component_delete;
  await handler(removal);
  assert.equal(db.infraVms.length, 0);
  assert.deepEqual(db.websites, []);
  assert.equal(db.ipAddresses[0].websiteGatewayId, undefined);
  assert.ok(db.asyncJobs.filter(job => job.status === 'cancelled').every(job => job.error === '网关已强制删除'));
});

test('an interrupted restore keeps the reservation across job cleanup and requires the original node for release', async () => {
  const { deploy, job, db, node } = fixture();
  await assert.rejects(deploy, /connection lost/);
  const entry = db.ipAddresses[0];
  assert.equal(gatewayReleaseTarget(db, entry), null);
  job.status = 'failed';
  const target = gatewayReleaseTarget(db, entry);
  assert.equal(target.vmid, '301');
  const legacy = { ...entry };
  delete legacy.gatewayTarget;
  assert.deepEqual(gatewayReleaseTarget(db, legacy), target);
  db.asyncJobs.length = 0;
  assert.equal(gatewayReleaseTarget(db, legacy), null);
  assert.deepEqual(gatewayReleaseTarget(db, entry), target);
  releaseAddress(db, entry);
  assert.equal(entry.status, 'reserved');
  assert.equal(isAddressAvailable({ ...entry, status: 'available' }), false);
  assert.equal(await confirmGatewayAbsent(target, null, async () => ({ stdout: '' })), false);
  node.ssh.host = 'different';
  assert.equal(gatewayReleaseTarget(db, entry), null);
  delete node.ssh.host;
  node.ipCooldownMinutes = 0;
  releaseGatewayAddress(db, entry);
  assert.equal(entry.gatewayTarget, undefined);
  assert.equal(isAddressAvailable(entry), true);
});

test('a separate node can reuse the private management IP without blocking reservations or release', async () => {
  const { node, db, job, deploy } = fixture();
  const entry = db.ipAddresses[0];
  const other = { nodeId: 'other', managementIp: entry.ip };
  db.infraVms.push(other);
  assert.equal(gatewayNetwork(db, node).ip, entry.ip);
  await assert.rejects(deploy, /connection lost/);
  job.status = 'failed';
  assert.equal(gatewayReleaseTarget(db, entry).vmid, '301');
  other.nodeId = node.id;
  assert.equal(gatewayReleaseTarget(db, entry), null);
});

test('unresolved deployments survive cleanup and can be recovered even after legacy log deletion', async () => {
  for (const missingJob of [true, false]) {
    const { store, db, job, deploy, requests } = fixture();
    await assert.rejects(deploy, /connection lost/);
    job.status = 'failed';
    const filter = { keepDays: 1, includeFailed: true, before: Date.now() + 1000 };
    assert.equal(previewLogCleanup(db, filter, 'node-downloads').count, 0);
    if (missingJob) db.asyncJobs.length = 0;
    const entry = db.ipAddresses[0];
    const recover = verify => recoverGateway({ store, actor: { id: 5 }, addressId: entry.id, reservation: job.id, verify });
    const status = { active: true, version: gatewayComponent.version, routes: 0, configDigest: 'a'.repeat(64) };
    await assert.rejects(recover(async () => ({ ...status, routes: 2 })), /未确认/);
    await assert.rejects(recover(async () => { throw new Error('VM mismatch'); }), /未确认/);
    assert.equal(db.infraVms.length, 0);
    const result = await recover(async (node, gateway) => {
      assert.equal(gateway.gatewayIdentity, requests[0].identity);
      assert.equal(gateway.vmid, requests[0].vmid);
      assert.deepEqual(gateway.gatewayNetwork, requests[0].network);
      return status;
    });
    assert.equal(result.vmid, '301');
    assert.equal(db.infraVms[0].protected, true);
    assert.equal(entry.gatewayReservation, job.id);
    assert.equal(previewLogCleanup(db, filter, 'node-downloads').count, missingJob ? 0 : 1);
    await assert.rejects(recover(async () => status), /未确认/);
    assert.equal(db.infraVms.length, 1);
  }
});

test('production gateway recovery compares DNS values and detects changes during verification', async () => {
  const { store, db, job, deploy } = fixture();
  job.payload.gatewayMode = 'public';
  job.payload.resources = { cpus: 1, memoryGB: 2, diskGB: 8 };
  Object.assign(job.payload.network, { gateway: '192.168.9.1', dnsServers: ['1.1.1.1', '8.8.8.8'], publicIngress: '203.0.113.10' });
  await assert.rejects(deploy, /connection lost/);
  job.status = 'failed';
  const recover = verify => recoverGateway({ store, actor: { id: 5 }, addressId: db.ipAddresses[0].id, reservation: job.id, verify });
  const status = { active: true, version: gatewayComponent.version, routes: 0, configDigest: 'a'.repeat(64) };
  await assert.rejects(recover(async () => {
    job.payload.network.dnsServers.reverse();
    return status;
  }), /未确认/);
  assert.equal(db.infraVms.length, 0);
  job.payload.network.dnsServers = ['1.1.1.1', '8.8.8.8'];
  await recover(async () => status);
  assert.deepEqual(db.infraVms[0].gatewayNetwork.dnsServers, ['1.1.1.1', '8.8.8.8']);
});

test('a deployment retry during recovery prevents stale registration', async () => {
  const { store, db, job, deploy } = fixture();
  await assert.rejects(deploy, /connection lost/);
  job.status = 'failed';
  await assert.rejects(recoverGateway({ store, actor: { id: 5 }, addressId: db.ipAddresses[0].id, reservation: job.id,
    verify: async () => {
      job.status = 'running';
      return { active: true, version: gatewayComponent.version, routes: 0, configDigest: 'a'.repeat(64) };
    },
  }), /未确认/);
  assert.equal(db.infraVms.length, 0);
  assert.equal(job.status, 'running');
  assert.equal(db.ipAddresses[0].gatewayReservation, job.id);
});

test('recovery checks current VM identity, disk and network before querying the guest', async () => {
  const { store, db, job, deploy } = fixture();
  await assert.rejects(deploy, /connection lost/);
  job.status = 'failed';
  const harness = String.raw`import base64, io, json, socket, subprocess, sys
from unittest.mock import patch
program = base64.b64decode(sys.argv[1])
request = sys.stdin.read()
spec = json.loads(request)
row = dict(name='idc-web-gateway-301',description='idc-infrastructure:' + spec['identity'],protection=1,onboot=1,
           ide2='local-lvm:cloudinit',scsi0='local-lvm:vm-301-disk-0,size=8G',net0='virtio=AA,bridge=vmbr7,tag=33',ipconfig0='ip=192.168.9.8/24')
def run(args, **kwargs):
    if args[0] == 'pvesh':
        if args[2] == '/nodes/pve/network/vmbr7':
            return json.dumps(dict(type='bridge',active=True,bridge_ports='',bridge_vlan_aware=True))
        assert args[2] == '/nodes/pve/qemu/301/config' and args[args.index('--current')+1] == '1'
        return json.dumps(config)
    assert args[:4] == ['qm','guest','exec','301'] and args[-2:] == ['status','verify'] and not invalid
    return json.dumps({'exitcode':0,'out-data':json.dumps(dict(active=True,version='0.1.0',routes=0,revision=0,configDigest='a'*64))})
for invalid in [dict(description='unrelated'),dict(scsi0='local-lvm:disk,size=3G'),dict(net0='virtio=AA,bridge=vmbr7,tag=34'),{}]:
    config = {**row,**invalid}
    with patch.object(socket,'gethostname',return_value='pve'),patch.object(subprocess,'check_output',run),patch.object(sys,'stdin',io.StringIO(request)):
        try: exec(program,{})
        except SystemExit: assert invalid
        else: assert not invalid`;
  const ssh = async (_, command, options) => {
    const result = spawnSync(process.env.IDC_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
      ['-c', harness, command.split("'")[1]], { encoding: 'utf8', input: options.input });
    assert.equal(result.status, 0, result.stderr);
    return result;
  };
  const result = await recoverGateway({ store, actor: { id: 5 }, addressId: db.ipAddresses[0].id, reservation: job.id,
    verify: (node, gateway) => websiteAgent(node, gateway, null, ssh).status({ recover: true }),
  });
  assert.equal(result.vmid, '301');
  assert.equal(job.progress.percent, 100);
});

test('gateway reserves only the confirmed private address and explicitly bound NAT bridge', async () => {
  const { deploy, db, requests, node } = fixture();
  const binding = db.nodeNetworkBindings[0];
  binding.dedicatedBridge = 'vmbr7';
  assert.equal(gatewayNetwork(db, node), null);
  binding.dedicatedBridge = 'vmbr0';
  binding.natVlanTag = 7;
  await assert.rejects(deploy, /网桥/);
  assert.equal(db.ipAddresses[0].status, 'available');
  binding.natBridge = '';
  assert.equal(gatewayNetwork(db, node), null);
  binding.natBridge = 'vmbr7';
  db.ipAddresses[0].ip = '203.0.113.5';
  assert.ok(!gatewayNetwork(db, node));
  assert.equal(requests.length, 0);
});

test('release checks the restore lock and PVE inventory even when the gateway archive is missing', async () => {
  const { deploy, job, db } = fixture();
  await assert.rejects(deploy, /connection lost/);
  job.status = 'failed';
  const target = gatewayReleaseTarget(db, db.ipAddresses[0]);
  const harness = String.raw`import base64, json, pathlib, socket, subprocess, sys, tempfile, types
from unittest.mock import patch
program = sys.stdin.read()
spec = json.loads(base64.b64decode(sys.argv[1]))
def flock(stream, flags):
    assert flags == 3
    if busy: raise BlockingIOError()
sys.modules['fcntl'] = types.SimpleNamespace(flock=flock, LOCK_EX=1, LOCK_NB=2)
with tempfile.TemporaryDirectory() as folder:
    archive = pathlib.Path(folder) / 'image.zst'
    spec['path'] = str(archive)
    sys.argv[1] = base64.b64encode(json.dumps(spec).encode())
    marker = archive.with_name('.released-' + spec['identity'])
    for busy, machines, allowed in [(True, [], False), (False, [{'vmid':301}], False), (False, [], True)]:
        with patch.object(socket, 'gethostname', return_value='pve'), patch.object(pathlib.Path, 'glob', return_value=[]), patch.object(subprocess, 'check_output', return_value=json.dumps(machines)):
            try: exec(program, {})
            except (BlockingIOError, SystemExit): assert not allowed
            assert marker.exists() == allowed`;
  const released = await confirmGatewayAbsent(target, null, async (_, command) => {
    const result = spawnSync(process.env.IDC_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
      ['-c', harness, command.split(' ')[2]], { encoding: 'utf8', input: command.split('\n').slice(1, -1).join('\n') });
    assert.equal(result.status, 0, result.stderr);
    return result;
  });
  assert.equal(released, true);
});

test('gateway deployment rejects changed targets, stale images and occupied VMIDs before restore', async () => {
  const { deploy, node, job, db, requests } = fixture();
  node.pve.storage = 'new';
  await assert.rejects(deploy, /变更/);
  node.pve.storage = 'local-lvm';
  job.payload.sha256 = 'outdated';
  await assert.rejects(deploy, /变更/);
  job.payload.sha256 = gatewayComponent.sha256;
  db.instances.push({ pve: { nodeId: node.id, vmid: 301 } });
  await assert.rejects(deploy, /占用/);
  assert.equal(requests.length, 0);
});

test('gateway removal script checks identity, resumes partial deletion and removes only template files when requested', () => {
  const node = fixture().node;
  const gateway = { vmid: '301', name: 'idc-web-gateway-301', gatewayIdentity: 'a'.repeat(64) };
  const command = gatewayRemovalCommand(node, gateway);
  const script = command.split('\n').slice(1, -1).join('\n');
  const harness = String.raw`import base64, io, json, pathlib, signal, socket, subprocess, sys, tempfile, types
from unittest.mock import patch
sys.modules['fcntl'] = types.SimpleNamespace(flock=lambda *args: None, LOCK_EX=1, LOCK_NB=2)
signal.SIGHUP = 1
signal.signal = lambda *args: None
spec = json.loads(base64.b64decode(sys.argv[1]))
program = sys.stdin.read()
with tempfile.TemporaryDirectory() as folder:
    archive = pathlib.Path(folder) / 'gateway.vma.zst'
    partial = archive.with_name(archive.name + '.part')
    archive.write_bytes(b'image')
    partial.write_bytes(b'partial')
    unrelated = archive.with_name('other.vma.zst')
    unrelated.write_bytes(b'keep')
    spec['path'] = str(archive)
    row = dict(description='foreign', name=spec['name'], digest='A', protection=1)
    present, running, fail_destroy = True, True, True
    calls = []
    original_open = pathlib.Path.open
    def open_file(path, *args, **kwargs):
        # Linux can unlink an open archive. Keep that behavior on Windows test hosts.
        if path == archive and args and args[0] == 'rb': return io.BytesIO(b'image')
        return original_open(path, *args, **kwargs)
    def fake(args, **kwargs):
        global present, running
        if args[0] == 'pvesh':
            if args[2] == '/cluster/resources': return json.dumps([dict(vmid=301)] if present else [])
            return json.dumps(row)
        assert args[0] == 'qm' and args[2] == '301'
        op = args[1]
        if op == 'status': return 'status: ' + ('running' if running else 'stopped')
        calls.append(op)
        if op == 'set':
            assert args[3:] == ('--digest','A','--protection','0')
            row['protection'] = 0
        elif op == 'stop': running = False
        elif op == 'destroy':
            assert args[3:] == ('--purge','1','--destroy-unreferenced-disks','1')
            if fail_destroy: raise subprocess.CalledProcessError(1,args)
            present = False
        else: raise AssertionError(args)
        return ''
    def remove(expected=None):
        sys.argv[1] = base64.b64encode(json.dumps(spec).encode())
        calls.clear()
        with patch.object(socket,'gethostname',return_value='pve'), patch.object(pathlib.Path,'glob',return_value=[]), patch.object(pathlib.Path,'open',open_file), patch.object(subprocess,'check_output',fake):
            try: exec(program,{})
            except SystemExit as error:
                assert expected == 'identity' and 'identity changed' in str(error)
                return
            except subprocess.CalledProcessError:
                assert expected == 'interrupted'
                return
            assert expected is None
    remove('identity')
    assert not calls and present and row['protection'] == 1
    row['description'] = 'idc-infrastructure:' + spec['identity']
    remove('interrupted')
    assert calls == ['set','stop','destroy'] and present and row['protection'] == 0
    assert archive.with_name('.released-' + spec['identity']).exists()
    fail_destroy = False
    remove()
    assert calls == ['set','destroy'] and not present
    remove()
    assert not calls and archive.exists() and partial.exists()
    del spec['vmid']
    del spec['identity']
    del spec['name']
    remove()
    assert not calls and not archive.exists() and not partial.exists() and unrelated.read_bytes() == b'keep'
    remove()
    assert not calls
`;
  const result = spawnSync(process.env.IDC_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    ['-c', harness, command.split(' ')[2]], { input: script, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stdout, /GATEWAY_VM_UNCONFIRMED/);
});

test('a rejected PVE gateway restore fails once with a readable error', async () => {
  const { store, job } = fixture();
  const commands = [];
  const handlers = createNodeComponentJobHandlers({
    store,
    driverFactory: () => ({ nextVmId: async () => '301' }),
    sshRunner: async (_credentials, command) => {
      commands.push(command);
      if (commands.length === 1) throw Object.assign(new Error('Traceback: qmrestore failed'), { code: 'GATEWAY_RESTORE_FAILED' });
      return { stdout: '{"deleted":true}' };
    },
  });
  await runJobs(store, handlers, { limit: 1 });
  assert.equal(job.status, 'failed');
  assert.equal(job.attempts, 1);
  assert.match(job.error, /PVE 恢复网关失败.*VM 301/);
  assert.doesNotMatch(job.error, /Traceback/);
  assert.equal(commands.length, 2);
  const cleanupSpec = JSON.parse(Buffer.from(commands[1].split(' ')[2], 'base64'));
  assert.equal(cleanupSpec.vmid, '301');
  assert.equal(cleanupSpec.keepTemplate, true);
  assert.equal(cleanupSpec.allowUnconfigured, true);
  assert.equal(cleanupSpec.allowRetry, true);
});

test('restore script exercises a clean restore, resume, foreign VM and partial resize without a PVE host', () => {
  const command = gatewayDeploymentCommand({ nodeName: 'pve', storage: 'local-lvm', vmid: '301', identity: 'test',
    network: fixture().job.payload.network });
  const script = command.split('\n').slice(1, -1).join('\n');
  const harness = String.raw`import base64, hashlib, http.client, json, os, re, socket, sys, subprocess, types, pathlib, signal, tempfile
from unittest.mock import patch
sys.modules['fcntl'] = types.SimpleNamespace(flock=lambda *a: None, LOCK_EX=1)
spec = json.loads(base64.b64decode(sys.argv[1]))
workspace = tempfile.TemporaryDirectory()
archive = pathlib.Path(workspace.name) / 'image.zst'
archive.write_bytes(b'image')
spec['path'] = str(archive)
signal.SIGHUP = 1
signal.signal = lambda *args: None
spec['sha256'] = hashlib.sha256(b'image').hexdigest()
sys.argv[1] = base64.b64encode(json.dumps(spec).encode())
program = sys.stdin.read()
row, calls, power = {}, [], 'stopped'
ports = 'eno1'
interrupted = True
restore_fails = False
restore_paths = []
# Original VMA header from the published 0.1.0 archive, without disk contents.
import zlib
original = zlib.decompress(base64.b64decode(
    'eJzt2zFKA0EUBuBJYzHYCB5gbAQlI7tRLAYWtBINtloFmew+kyG7O3FmsyF23kJLQRBBCxtbRbyAVsETeAJr2UVL6yj8X/Nm'
    '3vCG/wLvYH+bMcYad9dnj5S2329f7pee944uq+Zg9fDifK5z9dre7dwMVqbTrYdlxoLq6ZOxVlUBAADg/2nMOgAAzMzirAMAwJ/2'
    '8XN4mm0OAAAAAAAAAAAAAAAAAAAA+M0CO6FsJD25ktxabPNj9sZ0j/JCiZB3rS2UsC4hF/nYm4DH1pFXosXj4UiJvvUFzyiz'
    'bqJEGLQ2eK4zUsIksRxTV/Z0QWM94dYXkyEpkbY2ef2PEqmNdSrTMlNlJsMgkInxAxk0E+Nj7ZLI5k1ji74jnURh05tTitZ3'
    '6uH+WInSuMJYWV2lN3kvJe7JGZ0GSngbD6jgZU8r8d3k8yxxpqR6oN5gAFb5Am5vaDA='))
direct = False
def fake(args, **kwargs):
    global power, interrupted
    if args[0] == 'zstd':
        assert kwargs['stdin'].read() == b'image'
        pathlib.Path(args[args.index('-o')+1]).write_bytes(original + b'VMAE')
        return b''
    if args[0] == 'ip':
        assert args[1:] == ('-j','route','get','192.168.9.8')
        if direct: return json.dumps([dict(dev='vmbr7.33')])
        return json.dumps([dict(dev='vmbr0',gateway='192.168.1.1')])
    if args[0] == 'pvesh':
        if args[2] == '/nodes/pve/network/vmbr7':
            return json.dumps(dict(type='bridge',active=True,bridge_ports=ports,bridge_vlan_aware=True))
        if args[2] == '/cluster/resources': return json.dumps([{'vmid':301}] if row else [])
        assert args[args.index('--current') + 1] == '1'
        if interrupted:
            interrupted = False
            sys.exit('connection lost')
        return json.dumps(row)
    if args[0] == 'qmrestore':
        assert not row and args[2] == '301' and '--force' not in args
        restore_archive = pathlib.Path(args[1])
        assert re.fullmatch(r'vzdump-qemu-301-\d{4}_\d{2}_\d{2}-\d{2}_\d{2}_\d{2}\.vma', restore_archive.name)
        assert not os.path.samefile(archive, restore_archive)
        with restore_archive.open('rb') as stream:
            header = stream.read(12800)
            assert stream.read() == b'VMAE'
        assert hashlib.md5(header[:32] + bytes(16) + header[48:]).digest() == header[32:48]
        base = int.from_bytes(header[48:52], 'big')
        end = base + int.from_bytes(header[52:56], 'big')
        def blob(pointer):
            start = base + int.from_bytes(header[pointer:pointer+4], 'big')
            length = int.from_bytes(header[start:start+2], 'little')
            assert start + 2 + length <= end <= len(header)
            return header[start+2:start+2+length]
        assert blob(4128).rstrip(bytes(1)) == b'drive-scsi0'
        config = blob(3068).splitlines()
        assert b'boot: order=scsi0' in config
        assert config.count(b'#qmdump#map:scsi0:drive-scsi0:local-lvm:raw:') == 1
        restore_paths.append(restore_archive)
        calls.append('restore')
        if restore_fails:
            raise subprocess.CalledProcessError(1, args)
        row.update(name='idc-web-gateway', scsi0='local-lvm:vm-301-disk-0,size=3G', digest='A')
        return ''
    assert args[0] == 'qm'
    op = args[1]
    if op == 'status': return 'status: ' + power
    if op == 'guest':
        if args[-2] == '-c':
            assert not direct and '192.168.9.8' in args[-1]
            return json.dumps({'exitcode':0,'out-data':'404'})
        return json.dumps({'exitcode':0,'out-data':json.dumps(dict(active=True,version=spec['version'],routes=0))})
    calls.append(op)
    if op == 'set':
        values = dict(zip(args[3::2],args[4::2]))
        assert values['--digest'] == 'A' and values['--net0'] == 'virtio,bridge=vmbr7,tag=33'
        assert values['--ipconfig0'] == 'ip=192.168.9.8/24'
        row.update(description=values['--description'], name=values['--name'], net0='virtio=aa:bb:cc:dd:ee:ff,bridge=vmbr7,tag=33',
                   protection=int(values['--protection']), onboot=int(values['--onboot']), ipconfig0=values['--ipconfig0'],
                   ide2=values['--ide2'], nameserver=values['--nameserver'], cores=int(values['--cores']),
                   memory=int(values['--memory']), digest='B')
    elif op == 'resize':
        assert args[3:] == ('scsi0','8G','--digest','B')
        row['scsi0'] = row['scsi0'].replace('3G','8G')
    elif op == 'start': power = 'running'
    else: raise AssertionError(args)
    return ''
def deploy(failure=None):
    calls.clear()
    with patch.object(socket,'gethostname',return_value='pve'), patch.object(pathlib.Path,'read_bytes',side_effect=lambda:json.dumps(row).encode()), patch.object(subprocess,'check_output',fake):
        try: exec(program,{})
        except SystemExit as err:
            assert failure and failure in str(err), str(err)
            return
        assert failure is None
marker = archive.with_name('.released-' + spec['identity'])
marker.touch()
deploy('reservation released')
assert not calls
marker.unlink()
deploy('active Linux bridge without physical ports')
assert not calls
ports = ''
restore_fails = True
deploy('GATEWAY_RESTORE_FAILED')
assert calls == ['restore'] and not row
assert not restore_paths[-1].parent.exists()
assert archive.exists() and not archive.with_name('.restore-301-test').exists()
restore_fails = False
deploy('connection lost')
assert calls == ['restore']
assert not restore_paths[-1].parent.exists() and archive.exists()
row['digest'] = 'foreign'
deploy('identity mismatch')
assert not calls
row['digest'] = 'A'
deploy()
assert calls == ['set','resize','start']
direct = True
with patch.object(http.client, 'HTTPConnection') as connect:
    connect.return_value.getresponse.return_value.status = 404
    deploy()
    connect.assert_called_once_with('192.168.9.8',80,timeout=3)
    connect.return_value.request.assert_called_once_with('GET','/')
assert not calls
power = 'stopped'
row['net1'] = 'virtio=00,bridge=vmbr0'
deploy('Gateway network or resource configuration changed')
assert not calls
del row['net1']
row['scsi0'] = 'local-lvm:wrong,size=4G'
deploy('Gateway boot disk size differs from deployment settings')
assert not calls
del row['description']
deploy('identity mismatch')
assert not calls`;
  const result = spawnSync(process.env.IDC_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    ['-c', harness, command.split(' ')[2]], { encoding: 'utf8', input: script });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stdout, /"code": "GATEWAY_VM_UNCONFIRMED"/);
});
