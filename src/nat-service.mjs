import { now } from './store.mjs';
import { normalizeNatRule } from './ipam.mjs';
import { isIPv4 } from 'node:net';

function portRanges(value) {
  const input = String(value || '22000-22999').split(/[\s,，;；]+/).filter(Boolean);
  return input.map(range => range.split('-').map(Number)).filter(range => {
    const [from, to = from] = range;
    return range.length <= 2 && Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to <= 65535 && from <= to;
  });
}

function nextPort(state, node, protocol, requested) {
  const ranges = portRanges(node.ikuai?.portRanges);
  const isUsed = port => state.natRules.some(row => row.nodeId === node.id
    && (row.wanInterface || 'wan1') === (node.ikuai?.wanInterface || 'wan1')
    && Number(row.publicPort) === port && row.protocol === protocol);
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

export function resolveNatRuleLimit(instance = null, env = process.env, node = null, db = null) {
  const instVal = instance?.maxNatRules;
  if (instVal !== undefined && instVal !== null && instVal !== '' && Number.isFinite(Number(instVal)) && Number(instVal) >= 0) {
    return Math.trunc(Number(instVal));
  }
  const product = db?.products?.find((row) => row.id === instance?.productId) || instance?.product;
  const prodVal = (db?.products || []).find((row) => row.id === instance?.productId)?.maxNatRules ?? product?.maxNatRules;
  if (prodVal !== undefined && prodVal !== null && prodVal !== '' && Number.isFinite(Number(prodVal)) && Number(prodVal) >= 0) {
    return Math.trunc(Number(prodVal));
  }
  const nodeVal = node?.maxNatRulesPerInstance;
  if (nodeVal !== undefined && nodeVal !== null && nodeVal !== '' && Number.isFinite(Number(nodeVal)) && Number(nodeVal) >= 0) {
    return Math.trunc(Number(nodeVal));
  }
  const raw = env.GLOBAL_MAX_NAT_RULES_PER_INSTANCE;
  if (raw !== undefined && String(raw).trim() !== '' && Number.isFinite(Number(raw)) && Number(raw) >= 0) {
    return Math.trunc(Number(raw));
  }
  return 10;
}

export async function createNatMapping(store, ikuaiFactory, node, instance, input = {}, { automaticSsh = false } = {}) {
  const protocol = input.protocol === 'udp' ? 'udp' : 'tcp';
  const privatePort = Number(input.privatePort ?? 22);
  if (!Number.isInteger(privatePort) || privatePort < 1 || privatePort > 65535) {
    throw Object.assign(new Error('内部端口必须在 1 至 65535 之间'), { status: 400, code: 'NAT_PRIVATE_PORT_INVALID' });
  }
  const state = store.read();
  const natLimit = resolveNatRuleLimit(instance, process.env, node, state);
  const existingNatCount = (state.natRules || []).filter((row) => row.instanceId === instance.id).length;
  if (natLimit > 0 && existingNatCount >= natLimit) {
    throw Object.assign(new Error(`每个实例最多创建 ${natLimit} 条 NAT 端口转发规则`), { status: 409, code: 'NAT_LIMIT_REACHED' });
  }
  const privateIp = instance.ip || instance.ipv4;
  const publicIp = node.ikuai?.publicHost;
  if (!isIPv4(publicIp || '')) throw Object.assign(new Error('请先配置节点的 NAT 公网入口 IPv4'), { status: 409, code: 'PUBLIC_IP_UNAVAILABLE' });
  if (instance.networkMode === 'dedicated' || !isIPv4(privateIp || '') || (input.privateIp && input.privateIp !== privateIp) || (input.publicIp && input.publicIp !== publicIp)) {
    throw Object.assign(new Error('映射地址必须使用该节点的 NAT 公网入口和当前实例的 NAT IPv4'), { status: 400, code: 'NAT_ADDRESS_INVALID' });
  }
  const publicPort = nextPort(state, node, protocol, input.publicPort == null ? null : Number(input.publicPort));
  if (!publicPort) throw Object.assign(new Error('节点没有可用的公网端口'), { status: 409, code: 'PUBLIC_PORT_UNAVAILABLE' });
  const rule = normalizeNatRule({
    nodeId: node.id, instanceId: instance.id, userId: instance.userId, wanInterface: node.ikuai?.wanInterface || 'wan1',
    publicIp, publicPort, privateIp, privatePort, protocol, automaticSsh, status: 'pending',
  });
  const routerComment = rule.automaticSsh ? 'AUTO-SSH-' + instance.id : 'NATP-' + rule.id.slice(0, 8);
  store.write(db => db.natRules.push({ ...rule, routerComment }));
  try {
    await store.persist?.();
    const client = ikuaiFactory(node);
    const created = await client.addDnat({
      interfaceName: rule.wanInterface, srcAddr: node.ikuai?.srcAddr || '', lanAddr: rule.privateIp,
      lanPort: rule.privatePort, wanPort: rule.publicPort, protocol: rule.protocol, comment: routerComment,
    });
    store.write((db) => { const row = db.natRules.find((item) => item.id === rule.id); if (row) Object.assign(row, { ikuaiRuleId: created.id, status: 'active', updatedAt: now() }); });
    return store.read().natRules.find((item) => item.id === rule.id);
  } catch (error) {
    store.write((db) => { const row = db.natRules.find((item) => item.id === rule.id); if (row) Object.assign(row, { status: 'failed', error: error.message, updatedAt: now() }); });
    throw Object.assign(new Error(`爱快创建映射失败：${error.message}`), { status: 502, code: 'IKUAI_CREATE_FAILED' });
  }
}

export async function deleteRemoteNatRule(client, rule) {
  if (!client || typeof client.getDnatRules !== 'function') throw new Error('无法核对节点路由映射');
  const rules = await client.getDnatRules();
  const matchesRule = item => item.interfaceName === rule.wanInterface && item.lanAddr === rule.privateIp
    && Number(item.lanPort) === Number(rule.privatePort) && Number(item.wanPort) === Number(rule.publicPort)
    && String(item.protocol).toLowerCase() === String(rule.protocol).toLowerCase();
  const ruleComment = rule.routerComment || rule.comment;
  const expectedComment = client.ruleComment?.(ruleComment) ?? ruleComment;
  const matchesComment = item => String(item.comment).toLowerCase() === String(expectedComment).toLowerCase();
  const matches = rules.filter(matchesRule);
  let remote = rule.ikuaiRuleId ? rules.find(item => String(item.id) === String(rule.ikuaiRuleId)) : null;
  if (remote && (!matchesRule(remote) || (ruleComment && !matchesComment(remote)))) {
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
  store.write(db => { db.natRules = db.natRules.filter(row => row.id !== rule.id); });
  await store.persist?.();
  return { id: rule.id };
}
