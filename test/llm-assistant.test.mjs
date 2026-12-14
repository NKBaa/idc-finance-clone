import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { addUser } from '../src/store.mjs';
import { createTestStore } from './test-store.mjs';
import { SecretVault } from '../src/vault.mjs';
import { normalizeComputeNode } from '../src/node-management.mjs';
import { runLlmAssistantChat } from '../src/llm-assistant.mjs';

test('LLM assistant guided mode & API execute create products, batch manage users, and batch control VMs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-assistant-'));
  const store = await createTestStore();
  const vault = new SecretVault('assistant-test-vault-key-32-byte');
  store.write((db) => {
    addUser(db, { email: 'admin@example.test', name: 'Admin', password: 'admin-password-123', role: 'admin' });
    addUser(db, { email: 'c1@example.test', name: 'Cust1', password: 'user-password-1234', role: 'customer' });
    addUser(db, { email: 'c2@example.test', name: 'Cust2', password: 'user-password-1234', role: 'customer' });
    db.computeNodes.push(normalizeComputeNode({
      id: 'node-hk', name: '香港节点', driverType: 'mock', enabled: true,
      pve: { endpoint: 'https://192.0.2.30:8006', imageSources: { 'Ubuntu-22.04': 'template:9001' } },
    }, null, { vault }));
  });
  const app = createApp({ store, vault, bootstrapAdmin: false });
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    const login = await fetch(base + '/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: 'admin@example.test', password: 'admin-password-123' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const csrf = (await login.json()).data.csrf;

    // 1) Save LLM settings & verify secret masked
    const saveLlm = await fetch(base + '/admin/llm-settings', {
      method: 'PUT',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false, provider: 'openai_compatible', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-test-key' }),
    });
    assert.equal(saveLlm.status, 200);
    assert.equal((await saveLlm.json()).data.hasApiKey, true);

    // 2) Guided Q&A for product creation
    const chatProd = await fetch(base + '/admin/assistant/chat', {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: '帮我创建一个 香港 2核 4G内存 40G系统盘 100M带宽 月付39.9元 库存50 NAT 商品' }] }),
    });
    assert.equal(chatProd.status, 200);
    const prodProposal = (await chatProd.json()).data;
    assert.equal(prodProposal.actions.length, 1);
    assert.equal(prodProposal.actions[0].type, 'create_products');

    const execProd = await fetch(base + '/admin/assistant/execute', {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ actions: prodProposal.actions }),
    });
    assert.equal(execProd.status, 200);
    const prodList = (await (await fetch(base + '/admin/products', { headers: { cookie } })).json()).data;
    assert.equal(prodList.length, 1);
    assert.equal(prodList[0].cpu, 2);
    assert.equal(prodList[0].monthlyPrice, 3990);

    // 3) Guided Q&A + batch user endpoint
    const chatUser = await fetch(base + '/admin/assistant/chat', {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: '给所有客户赠送 15 元余额' }] }),
    });
    const userProposal = (await chatUser.json()).data;
    assert.equal(userProposal.actions[0].type, 'batch_users');
    await fetch(base + '/admin/assistant/execute', {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ actions: userProposal.actions }),
    });
    const usersAfter = (await (await fetch(base + '/admin/users', { headers: { cookie } })).json()).data;
    const customers = usersAfter.filter((u) => u.role === 'customer');
    assert.equal(customers.every((u) => u.balance === 1500), true);
    const operator = usersAfter.find(user => user.role === 'admin');
    const restrictedBatch = await fetch(base + '/admin/assistant/execute', {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ actions: [
        { type: 'batch_users', userIds: [operator.id], creditYuan: 100 },
        { type: 'batch_users', userIds: [customers[0].id], set: { role: 'admin' } },
        { type: 'batch_users', match: { role: 'customer' }, set: { disabled: true } },
      ] }),
    });
    assert.equal(restrictedBatch.status, 200);
    assert.deepEqual((await restrictedBatch.json()).data.results.map(result => result.count), [0, 0, 0]);
    assert.ok(store.read().users.every(user => !user.disabled && (user.id === operator.id ? user.balance === 0 : user.role === 'customer')));

    // 4) Batch VM power endpoint on mock node
    const batchVmRes = await fetch(base + '/admin/pve/vms/batch-power', {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'reboot', targets: [{ nodeId: 'node-hk', vmid: '100' }] }),
    });
    assert.equal(batchVmRes.status, 200);
    assert.equal((await batchVmRes.json()).data.action, 'reboot');
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('runLlmAssistantChat calls external OpenAI-compatible API and parses JSON action proposal', async () => {
  const vault = new SecretVault('llm-external-test-vault-key-32by');
  const settings = { enabled: true, provider: 'openai_compatible', baseUrl: 'https://llm.example.test/v1', model: 'gpt-test', apiKeyEnc: vault.encrypt('sk-real-key') };
  const fakeFetch = async (url, init) => {
    assert.equal(url, 'https://llm.example.test/v1/chat/completions');
    assert.match(init.headers.Authorization, /Bearer sk-real-key/);
    return {
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: '好的，方案如下：\n```json\n{"reply":"准备启动 VM #101","actions":[{"type":"batch_vms_power","title":"开机","action":"start","targets":[{"nodeId":"pve-1","vmid":"101"}]}]}\n```',
          },
        }],
      }),
    };
  };
  const out = await runLlmAssistantChat({
    settings,
    vault,
    db: { computeNodes: [], products: [], users: [] },
    inventory: [],
    messages: [{ role: 'user', content: '帮我启动 101' }],
    fetchImpl: fakeFetch,
  });
  assert.equal(out.mode, 'llm');
  assert.equal(out.actions.length, 1);
  assert.equal(out.actions[0].type, 'batch_vms_power');
});
