import { requireLiveInstance, verifyVmBinding } from './instance-guard.mjs';
import { transferReservesVm } from './instance-transfer.mjs';
import { withInstanceLock } from './snapshot-backup.mjs';
import { createNodeDriver } from './node-management.mjs';
import { addRow, log, now } from './store.mjs';

export const DEFAULT_LLM_SETTINGS = Object.freeze({
  enabled: false,
  provider: 'openai_compatible', // 'openai_compatible' | 'anthropic'
  baseUrl: 'https://api.openai.com/v1',
  apiKeyEnc: '',
  model: 'gpt-4o-mini',
  temperature: 0.2,
  maxTokens: 2048,
});

const cleanStr = (v, max = 1000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const bool = (v, fb) => (v === undefined || v === null) ? fb : (v === true || v === 'true' || v === '1' || v === 1 || v === 'on');
const num = (v, fb, min, max) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : fb;
};

export function normalizeLlmSettings(input = {}, existing = null, { vault = null } = {}) {
  const base = existing || DEFAULT_LLM_SETTINGS;
  const src = input && typeof input === 'object' ? input : {};
  let apiKeyEnc = base.apiKeyEnc || ''; 
  if (src.clearApiKey) {
    apiKeyEnc = '';
  } else if (typeof src.apiKey === 'string' && src.apiKey.trim()) {
    if (!vault) throw Object.assign(new Error('VAULT_KEY 未配置，无法加密保存大模型 API Key'), { status: 503, code: 'VAULT_NOT_CONFIGURED' });
    apiKeyEnc = vault.encrypt(src.apiKey.trim());
  }
  const baseUrlRaw = src.baseUrl !== undefined ? cleanStr(src.baseUrl, 500) : (base.baseUrl || DEFAULT_LLM_SETTINGS.baseUrl);
  const baseUrl = baseUrlRaw.replace(/\/+$/, '') || DEFAULT_LLM_SETTINGS.baseUrl;
  return {
    enabled: bool(src.enabled, base.enabled ?? false),
    provider: ['openai_compatible', 'anthropic'].includes(src.provider) ? src.provider : (base.provider || 'openai_compatible'),
    baseUrl,
    apiKeyEnc,
    model: src.model !== undefined ? (cleanStr(src.model, 120) || DEFAULT_LLM_SETTINGS.model) : (base.model || DEFAULT_LLM_SETTINGS.model),
    temperature: num(src.temperature ?? base.temperature, 0.2, 0, 2),
    maxTokens: Math.round(num(src.maxTokens ?? base.maxTokens, 2048, 256, 16384)),
  };
}

export function adminLlmSettingsView(raw) {
  const s = normalizeLlmSettings({}, raw);
  return {
    enabled: s.enabled,
    provider: s.provider,
    baseUrl: s.baseUrl,
    hasApiKey: Boolean(s.apiKeyEnc),
    model: s.model,
    temperature: s.temperature,
    maxTokens: s.maxTokens,
  };
}

function endpointFor(baseUrl, provider) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (provider === 'anthropic') return base.endsWith('/messages') ? base : `${base.endsWith('/v1') ? base : `${base}/v1`}/messages`;
  return base.endsWith('/chat/completions') ? base : `${base.endsWith('/v1') ? base : `${base}/v1`}/chat/completions`;
}

function upstreamMessage(json, provider) {
  return provider === 'anthropic'
    ? (json?.content || []).map(item => item?.text || '').join('').trim()
    : String(json?.choices?.[0]?.message?.content || '').trim();
}

export async function testLlmConnection({ settings, vault = null, fetchImpl = fetch } = {}) {
  const s = normalizeLlmSettings({}, settings);
  if (!s.apiKeyEnc || !vault) throw Object.assign(new Error('请先填写 API Key'), { status: 400, code: 'LLM_API_KEY_REQUIRED' });
  let apiKey;
  try { apiKey = vault.decrypt(s.apiKeyEnc); } catch {
    throw Object.assign(new Error('API Key 无法解密，请重新填写'), { status: 503, code: 'LLM_API_KEY_INVALID' });
  }
  const started = Date.now();
  const endpoint = endpointFor(s.baseUrl, s.provider);
  const headers = s.provider === 'anthropic'
    ? { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    : { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` };
  const body = s.provider === 'anthropic'
    ? { model: s.model, max_tokens: 32, temperature: 0, messages: [{ role: 'user', content: 'Reply with OK.' }] }
    : { model: s.model, temperature: 0, max_tokens: 32, messages: [{ role: 'user', content: 'Reply with OK.' }] };
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000), headers, body: JSON.stringify(body),
    });
  } catch (error) {
    throw Object.assign(new Error(`无法连接大模型接口：${error?.message || '网络错误'}`), { status: 502, code: 'LLM_CONNECTION_FAILED', cause: error });
  }
  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = json?.error?.message || json?.message || `HTTP ${response.status}`;
    throw Object.assign(new Error(`大模型接口返回错误：${detail}`), { status: 502, code: 'LLM_UPSTREAM_ERROR' });
  }
  const message = upstreamMessage(json, s.provider);
  if (!message) throw Object.assign(new Error('接口已响应，但返回格式不包含模型内容'), { status: 502, code: 'LLM_INVALID_RESPONSE' });
  return { ok: true, provider: s.provider, model: s.model, endpoint, latencyMs: Date.now() - started, preview: message.slice(0, 120) };
}

function summarizeContext(db, inventory = []) {
  const nodes = (db.computeNodes || []).map((n) => ({
    id: n.id, name: n.name, driverType: n.driverType, enabled: n.enabled,
    images: Object.keys(n.pve?.imageSources || {}),
    templateVmid: n.pve?.templateVmid || '',
    bridge: n.pve?.bridge || '',
  }));
  const products = (db.products || []).filter((p) => !p.catalogDeletedAt).slice(0, 30).map((p) => ({
    id: p.id, name: p.name, kind: p.kind, region: p.region, family: p.family,
    monthlyPriceYuan: Number(((p.monthlyPrice || 0) / 100).toFixed(2)),
    cpu: p.cpu, memory: p.memory, disk: p.disk, bandwidth: p.bandwidth, traffic: p.traffic,
    stock: p.stock, active: p.active, nodeId: p.nodeId, networkMode: p.networkMode, images: p.images,
  }));
  const users = (db.users || []).slice(0, 60).map((u) => ({
    id: u.id, name: u.name, username: u.username || '', email: u.email || '',
    role: u.role, disabled: Boolean(u.disabled),
    balanceYuan: Number(((u.balance || 0) / 100).toFixed(2)),
  }));
  const vms = (inventory || []).slice(0, 80).map((vm) => ({
    nodeId: vm.nodeId, nodeName: vm.nodeName, vmid: String(vm.vmid), name: vm.name,
    status: vm.status, cpus: vm.cpus, instanceId: vm.instanceId || null,
  }));
  return { nodes, products, users, vms };
}

function buildSystemPrompt(ctx) {
  const fence = '```';
  return [
    '你是 IDC 云平台智能运维配置助手（内置于管理中心），专职通过问答帮管理员完成三类操作：',
    '1) 创建或更新商品（create_products / update_products）',
    '2) 批量管理普通用户（batch_users：支持启用/禁用 disabled、批量赠送余额 creditYuan）',
    '3) 批量操作 PVE 虚拟机（batch_vms_power：支持 start / stop / shutdown / reboot）',
    '',
    '请用简洁中文回答；当参数齐全可以供管理员确认执行时，在末尾附加 ' + fence + 'json ... ' + fence + ' 动作块：',
    fence + 'json',
    '{',
    '  "reply": "给管理员的说明文字",',
    '  "actions": [',
    '    {',
    '      "type": "create_products",',
    '      "title": "批量创建云服务器商品",',
    '      "items": [{ "name": "香港 NAT 2C2G", "kind": "cloud", "region": "香港", "family": "NAT-KVM", "nodeId": "node-1", "networkMode": "nat", "monthlyPriceYuan": 29.9, "stock": 50, "cpu": 2, "memory": 2, "disk": 20, "bandwidth": 100, "traffic": 1000, "images": ["Ubuntu-22.04"], "active": true }]',
    '    }',
    '  ]',
    '}',
    fence,
    '',
    '支持动作规格：',
    '- create_products: items 为商品对象数组（name, kind, region, family, nodeId, networkMode, monthlyPriceYuan, stock, cpu, memory, disk, bandwidth, traffic, images, active, description）',
    '- update_products: items 为 { id, ...待更新字段 } 数组',
    '- batch_users: { userIds: number[], set?: { disabled?: boolean }, creditYuan?: number, note?: string }',
    '- batch_vms_power: { action: "start"|"stop"|"shutdown"|"reboot", targets: [{ nodeId, vmid, name? }] }',
    '',
    '如果信息还不完整，请继续礼貌追问。所有动作都必须等待管理员点击页面上的「确认执行」按钮才会真正生效。',
    '当前平台实时资产上下文（JSON）：',
    JSON.stringify(ctx),
  ].join('\n');
}

function extractJsonProposal(text) {
  const raw = String(text || '').trim();
  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : (raw.startsWith('{') ? raw : '');
  if (!candidate) return { reply: raw, actions: [] };
  try {
    const parsed = JSON.parse(candidate);
    const actions = Array.isArray(parsed?.actions) ? parsed.actions : [];
    const cleanReply = fenceMatch ? raw.replace(fenceMatch[0], '').trim() || String(parsed?.reply || '') : String(parsed?.reply || raw);
    return { reply: cleanReply || '已为您生成配置方案，请核对下方待执行动作并点击确认。', actions };
  } catch {
    return { reply: raw, actions: [] };
  }
}

function localRuleAssistant(messages = [], ctx = {}) {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content || '';
  const text = String(lastUser).trim();
  const nodes = ctx.nodes || [];
  const defaultNode = nodes.find((n) => n.enabled) || nodes[0] || null;
  const defaultImages = defaultNode?.images?.length ? defaultNode.images.slice(0, 3) : ['Ubuntu-22.04'];

  if (/商品|套餐|上架|创建.*(云|服务器)|卖|配置/.test(text) && !/用户|虚拟机|开机|关机|重启/.test(text)) {
    const cMatch = text.match(/(\d+)\s*[核cC]|(\d+)\s*v?cpu/i);
    const mMatch = text.match(/(\d+)\s*[gG](?:B)?\s*(?:内存|ram|mem)?|内存\s*(\d+)/i);
    const dMatch = text.match(/(?:硬盘|磁盘|系统盘)\s*(\d+)|(\d+)\s*[gG](?:B)?\s*(?:硬盘|磁盘|盘)/i);
    const pMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:元|块|￥|rmb|\$)|月付\s*(\d+(?:\.\d+)?)/i);
    const bMatch = text.match(/(?:带宽)\s*(\d+)|(\d+)\s*M(?:bps)?/i);
    const sMatch = text.match(/(?:库存)\s*(\d+)/i);
    const cpus = Number(cMatch?.[1] || cMatch?.[2] || 0);
    const mem = Number(mMatch?.[1] || mMatch?.[2] || 0);
    const disk = Number(dMatch?.[1] || dMatch?.[2] || 20);
    const price = Number(pMatch?.[1] || pMatch?.[2] || 0);
    const bw = Number(bMatch?.[1] || bMatch?.[2] || 100);
    const stock = Number(sMatch?.[1] || 20);
    const networkMode = /独享|独立|公网|dedicated/i.test(text) ? 'dedicated' : 'nat';
    const regionMatch = text.match(/(香港|日本|新加坡|美国|深圳|北京|上海|广州|成都|测试|本地)/);
    const region = regionMatch ? regionMatch[1] : (defaultNode?.name || '默认区域');

    if (!cpus || !price) {
      return {
        reply: [
          '好的，我可以帮您快速生成并上架商品。请补充或确认以下关键参数（直接回复一句话即可）：',
          '- 规格：例如 2核 2G内存 20G系统盘 100M带宽',
          '- 月付价格与库存：例如 月付 19.9 元，库存 50 台',
          '- 网络模式与节点：' + (defaultNode ? `当前可用节点 ${defaultNode.id}（可用系统：${defaultImages.join(' / ')}），默认 NAT 或独立公网` : '例如 NAT / 独立公网'),
        ].join('\n'),
        actions: [],
      };
    }

    const item = {
      name: `${region} ${cpus}C${mem || cpus}G ${networkMode === 'dedicated' ? '独立IP' : 'NAT'}`,
      kind: 'cloud',
      region,
      family: networkMode === 'dedicated' ? '独立公网系列' : 'NAT 轻量系列',
      nodeId: defaultNode?.id || null,
      networkMode,
      monthlyPriceYuan: price,
      stock,
      cpu: cpus,
      memory: mem || Math.max(1, cpus),
      disk,
      bandwidth: bw,
      traffic: 1000,
      images: defaultImages,
      active: true,
      description: `由配置助手生成：${cpus}核 ${mem || cpus}G / ${disk}G 系统盘 / ${bw}Mbps`,
    };
    return {
      reply: `已为您规划商品 ${item.name}（月价 ￥${item.monthlyPriceYuan}，库存 ${item.stock}，节点 ${item.nodeId || '未绑定'}）。请核对下方参数，点击「确认执行」即可自动写入商品列表。`,
      actions: [{ type: 'create_products', title: '创建并上架商品', items: [item] }],
    };
  }

  if (/用户|客户|会员|禁用|启用|余额|充值|赠送/.test(text)) {
    const users = (ctx.users || []).filter((u) => u.role === 'customer');
    const explicitIds = [...text.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
    const creditMatch = text.match(/(?:赠送|发放|增加|充值|加)\s*(\d+(?:\.\d+)?)\s*元/);
    const disable = /禁用|封禁|拉黑|停用/.test(text);
    const enable = /启用|解封|恢复/.test(text);
    const targets = explicitIds.length
      ? users.filter((u) => explicitIds.includes(u.id))
      : (/所有|全部|全体/.test(text) ? users : []);

    if (!targets.length && !creditMatch && !disable && !enable) {
      return {
        reply: `当前共有 ${users.length} 位客户账户。您可以告诉我要对哪些用户（例如「所有客户」或「#1002 #1003」）执行什么批量操作：\n- 批量赠送余额（如 给所有客户赠送 10 元余额）\n- 批量启用 / 禁用账户`,
        actions: [],
      };
    }
    if (!targets.length) {
      return { reply: '请明确操作对象，例如指定「所有客户」或用户编号 #1002 #1003。', actions: [] };
    }
    const set = {};
    if (disable) set.disabled = true;
    else if (enable) set.disabled = false;
    const creditYuan = creditMatch ? Number(creditMatch[1]) : 0;
    return {
      reply: `已匹配 ${targets.length} 个客户账户${creditYuan ? `，每人赠送 ￥${creditYuan}` : ''}${set.disabled === true ? '，批量禁用' : set.disabled === false ? '，批量启用' : ''}。请点击「确认执行」生效。`,
      actions: [{
        type: 'batch_users',
        title: `批量管理 ${targets.length} 位用户`,
        userIds: targets.map((u) => u.id),
        ...(Object.keys(set).length ? { set } : {}),
        ...(creditYuan > 0 ? { creditYuan, note: 'AI 助手批量赠送余额' } : {}),
      }],
    };
  }

  if (/虚拟机|vm|开机|关机|重启|停止|启动/i.test(text)) {
    const vms = ctx.vms || [];
    const power = /重启|reboot/i.test(text) ? 'reboot' : /强制关机|stop/i.test(text) ? 'stop' : /关机|shutdown|停止/i.test(text) ? 'shutdown' : /开机|启动|start/i.test(text) ? 'start' : '';
    const ids = [...text.matchAll(/(?:#|vm\s*)(\d{3,8})/gi)].map((m) => m[1]);
    const matchedVms = ids.length
      ? vms.filter((v) => ids.includes(String(v.vmid)))
      : (/所有|全部/.test(text) ? vms : []);
    if (!power || !matchedVms.length) {
      return {
        reply: `当前共扫描到 ${vms.length} 台虚拟机（运行中 ${vms.filter((v) => v.status === 'running').length} 台）。请说明目标虚拟机与操作，例如：\n- 把所有已停止的虚拟机开机\n- 重启 #100 和 #101`,
        actions: [],
      };
    }
    const filtered = /已停止|关机状态/.test(text)
      ? matchedVms.filter((v) => v.status !== 'running')
      : /运行中/.test(text)
        ? matchedVms.filter((v) => v.status === 'running')
        : matchedVms;
    if (!filtered.length) return { reply: '没有符合条件的虚拟机需要操作。', actions: [] };
    return {
      reply: `已匹配 ${filtered.length} 台虚拟机，将批量执行 ${power} 指令（${filtered.map((v) => `#${v.vmid} ${v.name}`).join('、')}）。请点击「确认执行」。`,
      actions: [{
        type: 'batch_vms_power',
        title: `批量 ${power} ${filtered.length} 台虚拟机`,
        action: power,
        targets: filtered.map((v) => ({ nodeId: v.nodeId, vmid: String(v.vmid), name: v.name })),
      }],
    };
  }

  return {
    reply: [
      '我是平台智能配置助手，您可以直接用自然语言告诉我需求（配置大模型 API Key 后可使用完整对话推理，未配置时也支持引导式快捷指令）：',
      '1. 设置商品：例如「在当前节点新增一个 香港 2核4G 20G盘 100M带宽 月付39元 NAT 商品」',
      '2. 批量管理用户：例如「给所有客户赠送 10 元余额」',
      '3. 批量操作虚拟机：例如「重启 #100 和 #101」或「把所有已停止的虚拟机开机」',
    ].join('\n'),
    actions: [],
  };
}

export async function runLlmAssistantChat({
  settings,
  vault = null,
  db,
  inventory = [],
  messages = [],
  fetchImpl = fetch,
} = {}) {
  const s = normalizeLlmSettings({}, settings);
  const ctx = summarizeContext(db, inventory);
  const cleanMessages = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content.trim())
    .slice(-16)
    .map((m) => ({ role: m.role, content: m.content.trim().slice(0, 4000) }));

  if (!s.enabled || !s.apiKeyEnc || !vault) {
    const fallback = localRuleAssistant(cleanMessages, ctx);
    return { ...fallback, mode: 'local-guided', model: 'built-in-guided' };
  }

  const apiKey = vault.decrypt(s.apiKeyEnc);
  const systemPrompt = buildSystemPrompt({
    nodes: ctx.nodes.map(({ bridge, templateVmid, ...node }) => node),
    products: ctx.products,
    users: ctx.users.map(({ id, role, disabled }) => ({ id, role, disabled })),
    vms: ctx.vms.map(({ nodeId, vmid, status, cpus, instanceId }) => ({ nodeId, vmid, status, cpus, instanceId })),
  });
  let rawText = '';

  if (s.provider === 'anthropic') {
    const res = await fetchImpl(endpointFor(s.baseUrl, s.provider), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: s.model,
        max_tokens: s.maxTokens,
        temperature: s.temperature,
        system: systemPrompt,
        messages: cleanMessages,
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(json?.error?.message || `大模型接口返回 HTTP ${res.status}`), { status: 502, code: 'LLM_UPSTREAM_ERROR' });
    }
    rawText = upstreamMessage(json, s.provider);
  } else {
    const res = await fetchImpl(endpointFor(s.baseUrl, s.provider), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: s.model,
        temperature: s.temperature,
        max_tokens: s.maxTokens,
        messages: [{ role: 'system', content: systemPrompt }, ...cleanMessages],
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(json?.error?.message || `大模型接口返回 HTTP ${res.status}`), { status: 502, code: 'LLM_UPSTREAM_ERROR' });
    }
    rawText = upstreamMessage(json, s.provider);
  }

  const parsed = extractJsonProposal(rawText);
  return { ...parsed, mode: 'llm', model: s.model };
}

export async function executeAssistantActions({
  store,
  vault = null,
  directPve = null,
  actor,
  actions = [],
  productInputFn,
  driverFactory = createNodeDriver,
  revokeSessions,
  includeAdministrators = false,
} = {}) {
  const results = [];
  for (const act of Array.isArray(actions) ? actions : []) {
    if (!act || typeof act !== 'object') continue;
    if (act.type === 'create_products') {
      const createdIds = [];
      store.write((db) => {
        for (const rawItem of Array.isArray(act.items) ? act.items : []) {
          const images = Array.isArray(rawItem.images) && rawItem.images.length ? rawItem.images : ['Ubuntu-22.04'];
          const monthlyPrice = Number.isInteger(rawItem.monthlyPrice)
            ? rawItem.monthlyPrice
            : Math.max(100, Math.round(Number(rawItem.monthlyPriceYuan || 10) * 100));
          const payload = {
            name: String(rawItem.name || '云服务器').slice(0, 80),
            kind: rawItem.kind === 'dedicated' ? 'dedicated' : 'cloud',
            region: String(rawItem.region || '默认区域').slice(0, 40),
            family: String(rawItem.family || '标准系列').slice(0, 40),
            nodeId: rawItem.nodeId || null,
            networkMode: rawItem.networkMode === 'dedicated' ? 'dedicated' : 'nat',
            monthlyPrice,
            stock: Math.max(0, Math.round(Number(rawItem.stock ?? 10))),
            cpu: Math.max(1, Math.round(Number(rawItem.cpu ?? 1))),
            memory: Math.max(1, Math.round(Number(rawItem.memory ?? 1))),
            disk: Math.max(1, Math.round(Number(rawItem.disk ?? 20))),
            bandwidth: Math.max(1, Math.round(Number(rawItem.bandwidth ?? 100))),
            traffic: Math.max(0, Math.round(Number(rawItem.traffic ?? 1000))),
            images,
            active: rawItem.active !== false,
            description: String(rawItem.description || '').slice(0, 500),
          };
          const clean = productInputFn ? productInputFn(payload) : payload;
          const row = addRow(db, 'products', { ...clean, revision: 0 });
          createdIds.push(row.id);
        }
        log(db, actor, `AI 助手批量创建商品：${createdIds.map((id) => '#' + id).join(', ')}`);
      });
      results.push({ type: 'create_products', ok: true, count: createdIds.length, ids: createdIds });
    } else if (act.type === 'update_products') {
      const updatedIds = [];
      store.write((db) => {
        for (const rawItem of Array.isArray(act.items) ? act.items : []) {
          const row = (db.products || []).find((p) => p.id === Number(rawItem.id) && !p.catalogDeletedAt);
          if (!row) continue;
          const patch = { ...rawItem };
          if (rawItem.monthlyPriceYuan !== undefined) patch.monthlyPrice = Math.max(100, Math.round(Number(rawItem.monthlyPriceYuan) * 100));
          delete patch.monthlyPriceYuan;
          delete patch.id;
          const clean = productInputFn ? productInputFn(patch, row) : { ...row, ...patch };
          Object.assign(row, clean, { revision: (row.revision ?? 0) + 1, updatedAt: now() });
          updatedIds.push(row.id);
        }
        log(db, actor, `AI 助手批量更新商品：${updatedIds.map((id) => '#' + id).join(', ')}`);
      });
      results.push({ type: 'update_products', ok: true, count: updatedIds.length, ids: updatedIds });
    } else if (act.type === 'batch_users') {
      const affected = [];
      const disabledIds = [];
      const creditCents = act.creditYuan === undefined ? 0 : Math.round(Number(act.creditYuan) * 100);
      if (!Number.isSafeInteger(creditCents) || creditCents < 0 || creditCents > 100_000_000) {
        throw Object.assign(new Error('批量调整金额无效'), { status: 400, code: 'INVALID_CREDIT' });
      }
      const note = String(act.note || 'AI 助手批量调整').slice(0, 200);
      store.write((db) => {
        if (db.settings?.approvalCents && creditCents >= db.settings.approvalCents) {
          throw Object.assign(new Error('单人充值金额达到复核门槛，请通过调整额度提交复核'), { status: 409, code: 'APPROVAL_REQUIRED' });
        }
        const idSet = new Set(Array.isArray(act.userIds) ? act.userIds.map(Number) : []);
        const targets = db.users.filter(u => idSet.has(u.id) && (u.role === 'customer' || includeAdministrators));
        for (const u of targets) {
          const changeStatus = typeof act.set?.disabled === 'boolean' && u.id !== actor.id
            && Boolean(u.disabled) !== act.set.disabled;
          if (!changeStatus && !creditCents) continue;
          if (changeStatus) {
            u.disabled = act.set.disabled;
            if (u.disabled) disabledIds.push(u.id);
          }
          if (creditCents > 0) {
            const balance = Number(u.balance || 0) + creditCents;
            if (!Number.isSafeInteger(balance)) throw Object.assign(new Error('钱包余额超出支持范围'), { status: 409, code: 'WALLET_LIMIT' });
            u.balance = balance;
            addRow(db, 'transactions', { userId: u.id, amount: creditCents, balance: u.balance, type: '人工充值', note, orderId: null, actorId: actor.id });
          }
          u.updatedAt = now();
          affected.push(u.id);
        }
        if (affected.length) log(db, actor, `批量管理用户（${affected.length} 人）`);
      });
      if (revokeSessions && disabledIds.length) {
        await store.persist?.();
        for (const id of disabledIds) await revokeSessions(id);
      }
      results.push({ type: 'batch_users', ok: true, count: affected.length, ids: affected });
    } else if (act.type === 'batch_vms_power') {
      const powerAction = ['start', 'stop', 'shutdown', 'reboot'].includes(act.action) ? act.action : 'start';
      const targets = Array.isArray(act.targets) ? act.targets : [];
      const vmResults = [];
      const dbSnap = store.read();
      for (const t of targets) {
        const nodeId = String(t.nodeId || 'direct');
        const vmid = String(t.vmid || '');
        if (!/^[1-9]\d{2,8}$/.test(vmid)) continue;
        const node = nodeId !== 'direct' ? (dbSnap.computeNodes || []).find((n) => n.id === nodeId) : null;
        const driver = node ? driverFactory(node, vault) : nodeId === 'direct' ? directPve : null;
        if (!driver) {
          vmResults.push({ nodeId, vmid, ok: false, error: 'PVE 驱动未配置' });
          continue;
        }
        try {
          const linked = store.read().instances.find(row => row.status !== 'deleted' && String(row.pve?.vmid) === vmid &&
            ((row.pve?.nodeId || row.node) === nodeId || (!row.pve?.nodeId && row.pve?.node === driver.nodeName)));
          const apply = async () => {
            if (linked) {
              const db = store.read();
              const current = requireLiveInstance(db.instances.find(row => row.id === linked.id));
              await verifyVmBinding(db, current, driver);
            } else if ((await driver.config?.(vmid))?.template) {
              throw new Error('模板虚拟机不支持电源操作');
            }
            if (transferReservesVm(store.read(), nodeId, vmid)) throw new Error('实例转移正在处理或待核对');
            const status = await driver[powerAction](vmid);
            if (linked && ['running', 'stopped'].includes(status?.status)) store.write(db => {
              Object.assign(db.instances.find(row => row.id === linked.id), { status: status.status, updatedAt: now() });
            });
          };
          if (linked) await withInstanceLock(store, linked.id, apply);
          else await apply();
          vmResults.push({ nodeId, vmid, ok: true, action: powerAction });
        } catch (err) {
          vmResults.push({ nodeId, vmid, ok: false, error: err.message });
        }
      }
      store.write((db) => log(db, actor, `AI 助手批量操作虚拟机 (${powerAction})：${vmResults.filter((r) => r.ok).length}/${vmResults.length} 成功`));
      results.push({ type: 'batch_vms_power', ok: true, action: powerAction, count: vmResults.filter((r) => r.ok).length, results: vmResults });
    }
  }
  return results;
}
