import { enforceLimit } from './operations-state.mjs';
import { now } from './store.mjs';
import { normalizeDnatProtocol, normalizeNatRule } from './ipam.mjs';
import { isIPv4 } from 'node:net';
import { createHash } from 'node:crypto';
import { addPendingJob } from './jobs.mjs';
import { withInstanceLock } from './snapshot-backup.mjs';
import { verifyVmBinding } from './instance-guard.mjs';
import { guestFamily } from './windows-release-templates.mjs';

export const NAT_SYNC_JOB = 'instance_nat_sync';

export function queueInstanceNat(db, instance, node, input = {}, automaticSsh = true) {
  instance.natSyncStatus = 'pending';
  return addPendingJob(db, { type: NAT_SYNC_JOB, targetType: 'instance', targetId: String(instance.id),
    payload: { nodeId: node.id, input, automaticSsh } });
}

function routerScope(node) {
  const { mode, endpoint, proxyViaSsh, srcAddr } = node.ikuai || {};
  const ssh = proxyViaSsh ? node.ssh : null;
  return createHash('sha256').update(JSON.stringify([node.id, node.createdAt, mode, endpoint,
    proxyViaSsh === true, ssh?.host, ssh?.port, ssh?.hostKeyFingerprint, srcAddr || ''])).digest('hex');
}

export function sameNatRouter(a, b) {
  if (a.id === b.id) return true;
  const left = a.ikuai;
  const right = b.ikuai;
  if (!left?.endpoint || left.endpoint !== right?.endpoint || left.mode === 'mock' || right.mode === 'mock'
    || Boolean(left.proxyViaSsh) !== Boolean(right.proxyViaSsh)) return false;
  return !left.proxyViaSsh || (a.ssh?.host === b.ssh?.host && a.ssh?.port === b.ssh?.port);
}

const sourceAddresses = value => String(value || '').split(',').map(item => item.trim()).filter(Boolean).sort().join(',');

function portSpan(value) {
  const match = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2] ?? start);
  return start >= 1 && end >= start && end <= 65535 ? [start, end] : null;
}

export function natPortInUse(rule, port, protocol) {
  return natRulesOverlap(rule, { publicPort: port, protocol });
}

export function natRulesOverlap(left, right) {
  return left.publicPort <= (right.publicPortEnd ?? right.publicPort)
    && right.publicPort <= (left.publicPortEnd ?? left.publicPort)
    && (left.protocol === right.protocol || left.protocol === 'tcp+udp' || right.protocol === 'tcp+udp');
}

export function normalizeImportedDnat(remote, node, publicIp) {
  const wan = portSpan(remote.wanPort);
  const lan = portSpan(remote.lanPort);
  const protocol = normalizeDnatProtocol(remote.protocol);
  if (!wan || !lan || !protocol || !remote.interfaceName) {
    throw Object.assign(new Error('爱快规则的网口、端口或协议无法绑定'), { status: 400, code: 'NAT_RULE_INVALID' });
  }
  return {
    ...normalizeNatRule({ nodeId: node.id, wanInterface: remote.interfaceName, publicIp, publicPort: wan[0],
      privateIp: remote.lanAddr, privatePort: lan[0], protocol, ikuaiRuleId: remote.id, status: remote.enabled === 'no' ? 'disabled' : 'active' }),
    ...(wan[1] > wan[0] ? { publicPortEnd: wan[1] } : {}),
    ...(lan[1] > lan[0] ? { privatePortEnd: lan[1] } : {}),
    automaticSsh: lan[0] === 22 && lan[1] === 22 && wan[0] === wan[1] && protocol !== 'udp' && remote.enabled !== 'no',
    importedDnat: { comment: remote.comment || '', srcAddr: sourceAddresses(remote.srcAddr) },
  };
}

export async function syncInstanceNat(store, ikuaiFactory, job, driverFor) {
  const instanceId = Number(job.targetId);
  return withInstanceLock(store, instanceId, async () => {
    const db = store.read();
    const instance = db.instances.find(row => row.id === instanceId);
    const node = db.computeNodes.find(row => row.id === job.payload.nodeId);
    if (!instance?.pve?.vmid || instance.status === 'deleted' || instance.status === 'unclaimed' || instance.networkMode === 'dedicated'
      || instance.lifecycleAction === 'refund_destroy' || instance.lifecycleAction === 'destroy'
      || (instance.pve?.nodeId || instance.node) !== job.payload.nodeId) return { skipped: true };
    if (job.payload.ruleId && !db.natRules.some(row => row.id === job.payload.ruleId)) return { skipped: true };
    try {
      if (!node?.enabled || instance.pendingNetworkChange) throw new Error('实例节点或网络状态与映射不匹配');
      const config = await verifyVmBinding(db, instance, driverFor(node));
      const input = job.payload.input ?? {};
      const family = config?.ostype ? guestFamily(config) : instance.guestOsFamily;
      // Older automatic jobs also used automaticSsh to request a default login mapping.
      const useRdp = job.payload.automaticSsh && input.privatePort == null && family === 'windows';
      const rule = await createNatMapping(store, ikuaiFactory, node, instance, useRdp ? { ...input, privatePort: 3389 } : input,
        { automaticSsh: job.payload.automaticSsh && !useRdp, jobId: job.id });
      store.write(next => {
        const row = next.instances.find(item => item.id === instanceId);
        Object.assign(row, { natSyncStatus: 'active', natSyncError: '', updatedAt: now() });
        if (rule.automaticSsh) row.sshEndpoint = rule.publicIp + ':' + rule.publicPort;
      });
      return { ruleId: rule.id };
    } catch (error) {
      store.write(next => {
        const row = next.instances.find(item => item.id === instanceId);
        Object.assign(row, { natSyncStatus: 'failed', natSyncError: String(error.message).slice(0, 1000), updatedAt: now() });
      });
      throw error;
    }
  }, { includePending: false });
}

function portRanges(value) {
  const input = String(value || '22000-22999').split(/[\s,，;；]+/).filter(Boolean);
  return input.map(range => range.split('-').map(Number)).filter(range => {
    const [from, to = from] = range;
    return range.length <= 2 && Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to <= 65535 && from <= to;
  });
}

function nextPort(state, node, protocol, requested) {
  const ranges = portRanges(node.ikuai?.portRanges);
  const routerNodes = new Set(state.computeNodes.filter(target => sameNatRouter(node, target)).map(target => target.id));
  routerNodes.add(node.id);
  const isUsed = port => state.natRules.some(row => routerNodes.has(row.nodeId)
    && (row.wanInterface || 'wan1') === (node.ikuai?.wanInterface || 'wan1')
    && natPortInUse(row, port, protocol));
  if (requested != null) {
    if (!Number.isInteger(requested) || !ranges.some(([from, to = from]) => requested >= from && requested <= to)) {
      throw Object.assign(new Error('公网端口必须在节点设置的范围内'), { status: 400, code: 'NAT_PORT_OUT_OF_RANGE' });
    }
    if (isUsed(requested)) throw Object.assign(new Error('该公网端口已存在'), { status: 409, code: 'NAT_PORT_CONFLICT' });
    return requested;
  }
  for (const [from, to = from] of ranges) {
    for (let port = from; port <= to; port += 1) if (!isUsed(port)) return port;
  }
  return null;
}

export function resolveNatRuleLimit(instance = null, node = null, db = null) {
  const instVal = instance?.maxNatRules;
  if (instVal !== undefined && instVal !== null && instVal !== '' && Number.isFinite(Number(instVal)) && Number(instVal) >= 0) {
    return Math.trunc(Number(instVal));
  }
  const product = db?.products?.find((row) => row.id === instance?.productId) || instance?.product;
  const prodVal = product?.maxNatRules;
  if (prodVal !== undefined && prodVal !== null && prodVal !== '' && Number.isFinite(Number(prodVal)) && Number(prodVal) >= 0) {
    return Math.trunc(Number(prodVal));
  }
  const nodeVal = node?.maxNatRulesPerInstance;
  if (nodeVal !== undefined && nodeVal !== null && nodeVal !== '' && Number.isFinite(Number(nodeVal)) && Number(nodeVal) >= 0) {
    return Math.trunc(Number(nodeVal));
  }
  return null;
}

export async function createNatMapping(store, ikuaiFactory, node, instance, input = {}, { automaticSsh = false, jobId = null } = {}) {
  const protocol = normalizeDnatProtocol(input.protocol ?? 'tcp');
  if (!protocol) throw Object.assign(new Error('协议无效'), { status: 400, code: 'NAT_RULE_INVALID' });
  const privatePort = Number(input.privatePort ?? 22);
  if (!Number.isInteger(privatePort) || privatePort < 1 || privatePort > 65535) {
    throw Object.assign(new Error('内部端口必须在 1 至 65535 之间'), { status: 400, code: 'NAT_PRIVATE_PORT_INVALID' });
  }
  const state = store.read();
  const privateIp = instance.ip || instance.ipv4;
  const publicIp = node.ikuai?.publicHost;
  if (!isIPv4(publicIp || '')) throw Object.assign(new Error('请先配置节点的 NAT 公网入口 IPv4'), { status: 409, code: 'PUBLIC_IP_UNAVAILABLE' });
  if (instance.networkMode === 'dedicated' || !isIPv4(privateIp || '') || (input.privateIp && input.privateIp !== privateIp) || (input.publicIp && input.publicIp !== publicIp)) {
    throw Object.assign(new Error('映射地址必须使用该节点的 NAT 公网入口和当前实例的 NAT IPv4'), { status: 400, code: 'NAT_ADDRESS_INVALID' });
  }
  const existing = jobId != null && state.natRules.find(row => row.natJobId === jobId);
  const wanInterface = node.ikuai?.wanInterface || 'wan1';
  const scope = routerScope(node);
  if (existing && (existing.routerScope !== scope || existing.instanceId !== instance.id || existing.userId !== instance.userId
    || existing.wanInterface !== wanInterface || existing.publicIp !== publicIp || existing.privateIp !== privateIp)) {
    throw Object.assign(new Error('NAT 映射的路由配置已变更，请核对原规则'), { retryable: false });
  }
  if (existing?.status === 'active') return existing;
  let rule = existing;
  if (!rule) {
    const natLimit = resolveNatRuleLimit(instance, node, state);
    if (natLimit === null) throw Object.assign(new Error('未配置 NAT 端口映射上限，请先在实例、商品或节点中设置'), { status: 409, code: 'NAT_LIMIT_NOT_CONFIGURED' });
    const existingNatCount = state.natRules.filter(row => row.instanceId === instance.id).length;
    if (natLimit > 0 && existingNatCount >= natLimit) {
      throw Object.assign(new Error(`每个实例最多创建 ${natLimit} 条 NAT 端口转发规则`), { status: 409, code: 'NAT_LIMIT_REACHED' });
    }
    const publicPort = nextPort(state, node, protocol, input.publicPort == null ? null : Number(input.publicPort));
    if (!publicPort) throw Object.assign(new Error('节点没有可用的公网端口'), { status: 409, code: 'PUBLIC_PORT_UNAVAILABLE' });
    rule = normalizeNatRule({ nodeId: node.id, instanceId: instance.id, userId: instance.userId, wanInterface,
      publicIp, publicPort, privateIp, privatePort, protocol, automaticSsh, status: 'pending' });
    rule.routerComment = automaticSsh ? 'AUTO-SSH-' + instance.id : 'NATP-' + rule.id.slice(0, 8);
    if (jobId != null) Object.assign(rule, { natJobId: jobId, routerScope: scope });
    store.write(db => {
      db.natRules.push(rule);
      enforceLimit(db, rule.userId, ['ports']);
      if (jobId != null) db.asyncJobs.find(row => row.id === jobId).payload.ruleId = rule.id;
    });
  }
  try {
    await store.persist?.();
    const client = ikuaiFactory(node);
    let created;
    if (existing) {
      const expected = client.ruleComment?.(rule.routerComment) ?? rule.routerComment;
      const matchesComment = remote => String(remote.comment).toLowerCase() === expected.toLowerCase();
      const usesPort = remote => {
        const wan = portSpan(remote.wanPort);
        return remote.interfaceName === rule.wanInterface && wan
          && natPortInUse({ publicPort: wan[0], publicPortEnd: wan[1], protocol: normalizeDnatProtocol(remote.protocol) }, rule.publicPort, rule.protocol);
      };
      const candidates = (await client.getDnatRules()).filter(remote => matchesComment(remote) || usesPort(remote));
      if (candidates.length) {
        const [remote] = candidates;
        if (candidates.length !== 1 || !remote.id || !matchesComment(remote) || remote.interfaceName !== rule.wanInterface
          || Number(remote.wanPort) !== rule.publicPort || normalizeDnatProtocol(remote.protocol) !== rule.protocol
          || remote.lanAddr !== rule.privateIp || Number(remote.lanPort) !== rule.privatePort
          || sourceAddresses(remote.srcAddr) !== sourceAddresses(node.ikuai?.srcAddr)
          || remote.enabled === 'no') throw new Error('无法确认路由映射的归属，请核对路由配置');
        created = remote;
      }
    }
    created ||= await client.addDnat({
      interfaceName: rule.wanInterface, srcAddr: node.ikuai?.srcAddr || '', lanAddr: rule.privateIp,
      lanPort: rule.privatePort, wanPort: rule.publicPort, protocol: rule.protocol, comment: rule.routerComment,
    });
    if (!created?.id) throw new Error('节点未确认映射创建结果');
    store.write((db) => { const row = db.natRules.find((item) => item.id === rule.id); if (row) Object.assign(row, { ikuaiRuleId: created.id, status: 'active', error: '', updatedAt: now() }); });
    return store.read().natRules.find((item) => item.id === rule.id);
  } catch (error) {
    store.write((db) => { const row = db.natRules.find((item) => item.id === rule.id); if (row) Object.assign(row, { status: 'failed', error: error.message, updatedAt: now() }); });
    throw Object.assign(new Error(`爱快创建映射失败：${error.message}`), { status: 502, code: 'IKUAI_CREATE_FAILED' });
  }
}

export async function deleteRemoteNatRule(client, rule) {
  if (!client || typeof client.getDnatRules !== 'function') throw new Error('无法核对节点路由映射');
  const rules = await client.getDnatRules();
  const matchesPort = (value, start, end = start) => {
    const span = portSpan(value);
    return span && span[0] === Number(start) && span[1] === Number(end);
  };
  const matchesRule = item => item.interfaceName === rule.wanInterface && item.lanAddr === rule.privateIp
    && matchesPort(item.lanPort, rule.privatePort, rule.privatePortEnd)
    && matchesPort(item.wanPort, rule.publicPort, rule.publicPortEnd)
    && normalizeDnatProtocol(item.protocol) === rule.protocol;
  const ruleComment = rule.routerComment || rule.comment;
  const expectedComment = client.ruleComment?.(ruleComment) ?? ruleComment;
  const matchesComment = item => String(item.comment).toLowerCase() === String(expectedComment).toLowerCase();
  const matches = rules.filter(matchesRule);
  let remote = rule.ikuaiRuleId ? rules.find(item => String(item.id) === String(rule.ikuaiRuleId)) : null;
  if (remote && (!matchesRule(remote) || (ruleComment && !matchesComment(remote))
    || (rule.importedDnat && ((remote.comment || '') !== rule.importedDnat.comment
      || sourceAddresses(remote.srcAddr) !== rule.importedDnat.srcAddr)))) {
    throw new Error('路由规则 ID 与平台记录不匹配，请核对后再删');
  }
  if (!remote) {
    if (!matches.length) return;
    if (matches.length !== 1 || !ruleComment || !matchesComment(matches[0]) || !matches[0].id) {
      throw new Error('无法确认路由映射的归属，请核对路由配置');
    }
    remote = matches[0];
  }
  try { await client.deleteDnat(remote.id); }
  catch (error) { if (error.status !== 404) throw error; }
  const remaining = await client.getDnatRules();
  if (remaining.some(item => String(item.id) === String(remote.id))) {
    throw new Error('路由仍返回该映射，删除尚未确认');
  }
}

export async function removeNatMapping(store, ikuaiFactory, rule) {
  const node = store.read().computeNodes.find(row => row.id === rule.nodeId);
  try {
    await deleteRemoteNatRule(node && ikuaiFactory(node), rule);
  } catch (error) {
    throw Object.assign(new Error('路由映射删除失败：' + error.message), { status: 502, code: 'IKUAI_DELETE_FAILED' });
  }
  store.write(db => {
    db.natRules = db.natRules.filter(row => row.id !== rule.id);
    const instance = db.instances.find(row => row.id === rule.instanceId);
    if (instance && rule.natJobId != null) {
      delete instance.natSyncStatus;
      delete instance.natSyncError;
    }
    if (instance && rule.automaticSsh && instance.sshEndpoint === rule.publicIp + ':' + rule.publicPort) {
      const alternate = db.natRules.find(row => row.instanceId === instance.id && row.automaticSsh && row.status === 'active');
      if (alternate) instance.sshEndpoint = alternate.publicIp + ':' + alternate.publicPort;
      else delete instance.sshEndpoint;
    }
  });
  await store.persist?.();
  return { id: rule.id };
}
