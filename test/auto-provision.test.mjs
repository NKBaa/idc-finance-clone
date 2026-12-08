import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTestStore } from './test-store.mjs';
import { automaticProvisionEnabled, enqueueAutomaticProvision } from '../src/provisioning.mjs';

test('automatic delivery enablement follows product > node > global with explicit false overrides', () => {
  assert.equal(automaticProvisionEnabled({ autoProvision: false }, { autoProvision: true }, { AUTO_PROVISION_ON_PAYMENT: '1' }), false);
  assert.equal(automaticProvisionEnabled({ autoProvision: null }, { autoProvision: true }, { AUTO_PROVISION_ON_PAYMENT: '0' }), true);
  assert.equal(automaticProvisionEnabled({ autoProvision: null }, { autoProvision: null }, { AUTO_PROVISION_ON_PAYMENT: '1' }), true);
  assert.equal(automaticProvisionEnabled({ autoProvision: null }, { autoProvision: null }, { AUTO_PROVISION_ON_PAYMENT: '0' }), false);
});

test('paid orders can enqueue node-scoped PVE provisioning automatically', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-auto-provision-'));
  const store = await createTestStore();
  const previous = { auto: process.env.AUTO_PROVISION_ON_PAYMENT, image: process.env.PVE_IMPORT_FROM };
  try {
    store.write((db) => {
      db.users.push({ id: 1, name: 'User', role: 'customer', createdAt: new Date().toISOString() });
      db.computeNodes.push({ id: 'hk-1', name: 'HK', enabled: true, driverType: 'pve', pve: { nodeName: 'pve' }, capacity: { cpuBase: 8, memMbBase: 16384, diskGbBase: 200 }, createdAt: new Date().toISOString() });
      const product = { id: 1, name: 'VM', kind: 'cloud', nodeId: 'hk-1', cpu: 1, memory: 1, disk: 10, bandwidth: 100, monthlyPrice: 1000, createdAt: new Date().toISOString() };
      db.products.push(product);
      db.orders.push({ id: 2, userId: 1, productId: 1, product, status: 'pending', quantity: 1, months: 1, instanceIds: [], createdAt: new Date().toISOString() });
    });
    process.env.AUTO_PROVISION_ON_PAYMENT = '1';
    process.env.PVE_IMPORT_FROM = '/tmp/ubuntu.img';
    store.write(db => { db.products[0].autoProvision = false; });
    assert.equal(enqueueAutomaticProvision(store, 2, { actorId: 1 }).jobs.length, 0);
    store.write(db => {
      db.products[0].autoProvision = null;
      db.computeNodes[0].autoProvision = true;
    });
    process.env.AUTO_PROVISION_ON_PAYMENT = '0';
    store.write(db => { db.orders[0].quantity = 9; });
    assert.equal(enqueueAutomaticProvision(store, 2, { actorId: 1 }).skipped, 'NODE_CAPACITY_INSUFFICIENT');
    store.write(db => { db.orders[0].quantity = 1; db.computeNodes[0].bandwidth = { maxMbps: 50 }; });
    assert.equal(enqueueAutomaticProvision(store, 2, { actorId: 1 }).skipped, 'NODE_BANDWIDTH_LIMIT_EXCEEDED');
    store.write(db => { db.computeNodes[0].bandwidth.maxMbps = 100; });
    const result = enqueueAutomaticProvision(store, 2, { actorId: 1 });
    assert.equal(result.order.status, 'provisioning');
    assert.equal(result.jobs.length, 1);
    assert.equal(result.jobs[0].type, 'provision_instance');
    assert.equal(result.jobs[0].payload.nodeId, 'hk-1');
  } finally {
    if (previous.auto === undefined) delete process.env.AUTO_PROVISION_ON_PAYMENT; else process.env.AUTO_PROVISION_ON_PAYMENT = previous.auto;
    if (previous.image === undefined) delete process.env.PVE_IMPORT_FROM; else process.env.PVE_IMPORT_FROM = previous.image;
    await rm(root, { recursive: true, force: true });
  }
});
