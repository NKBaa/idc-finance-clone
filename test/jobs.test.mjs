import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTestStore } from './test-store.mjs';
import { enqueueJob, jobConflictKey, runJobs, startJobWorker } from '../src/jobs.mjs';

test('idle job queues do not clone or persist the full application state', async () => {
  let writes = 0;
  let persists = 0;
  const store = {
    read: () => ({ asyncJobs: [] }),
    write: () => { writes += 1; },
    persist: async () => { persists += 1; },
  };
  assert.deepEqual(await runJobs(store), []);
  assert.equal(writes, 0);
  assert.equal(persists, 0);
});

test('persistent job queue completes and retries jobs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-jobs-'));
  const store = await createTestStore();
  try {
    const job = enqueueJob(store, { type: 'demo', payload: { value: 1 } });
    assert.equal(job.status, 'pending');
    let seen;
    const result = await runJobs(store, { demo: async (item) => { seen = item.payload.value; return { ok: true }; } });
    assert.equal(seen, 1);
    assert.equal(result[0].status, 'completed');
    assert.equal(store.read().asyncJobs[0].status, 'completed');
    const failing = enqueueJob(store, { type: 'fail' });
    await runJobs(store, { fail: async () => { throw new Error('boom'); } });
    assert.equal(store.read().asyncJobs.find((row) => row.id === failing.id).status, 'pending');
    assert.equal(store.read().asyncJobs.find((row) => row.id === failing.id).attempts, 1);
    store.write(db => { db.asyncJobs.find(row => row.id === failing.id).nextRunAt = '2000-01-01T00:00:00.000Z'; });
    const retry = await runJobs(store, { fail: async item => {
      assert.equal(item.error, '');
      assert.equal(store.read().asyncJobs.find(row => row.id === item.id).error, '');
    } });
    assert.equal(retry[0].status, 'completed');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('download and business workers recover and claim only their own tasks', { timeout: 5000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'idc-job-lanes-'));
  const store = await createTestStore();
  const provision = enqueueJob(store, { type: 'provision_instance', autoWake: false });
  const image = enqueueJob(store, { type: 'node_image_download', autoWake: false });
  store.write(db => {
    for (const job of db.asyncJobs) Object.assign(job, { status: 'running', lockedBy: 'old-worker' });
  });
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const calls = [];
  const handlers = {
    async node_image_download() { calls.push(image.id); started.resolve(); await release.promise; },
    async provision_instance() { calls.push(provision.id); },
  };
  const isDownload = job => job.type === 'node_image_download';
  const downloads = startJobWorker(store, handlers, { workerId: 'downloads', matches: isDownload });
  let business;
  const job = id => store.read().asyncJobs.find(row => row.id === id);
  try {
    await started.promise;
    assert.equal(job(provision.id).lockedBy, 'old-worker');
    business = startJobWorker(store, handlers, { workerId: 'business', matches: row => !isDownload(row) });
    await business.tick();
    assert.equal(job(provision.id).status, 'completed');
    assert.equal(job(image.id).status, 'running');
    assert.equal(job(image.id).lockedBy, 'downloads');
    release.resolve();
    await downloads.tick();
    assert.equal(job(image.id).status, 'completed');
    assert.deepEqual(calls, [image.id, provision.id]);
  } finally {
    release.resolve();
    await Promise.all([downloads.stop(), business?.stop()]);
    await rm(root, { recursive: true, force: true });
  }
});

test('job worker runs different instance tasks concurrently and keeps one instance in order', async () => {
  const store = await createTestStore();
  const first = enqueueJob(store, { type: 'demo', targetType: 'instance', targetId: '1', autoWake: false });
  enqueueJob(store, { type: 'demo', targetType: 'instance', targetId: '1', autoWake: false });
  enqueueJob(store, { type: 'demo', targetType: 'instance', targetId: '2', autoWake: false });
  assert.equal(jobConflictKey(first), 'instance:1');
  assert.equal(jobConflictKey({ type: 'epay_reconcile' }), 'type:epay_reconcile');
  const active = new Set(), overlap = [];
  let sameInstanceOverlap = false;
  const result = await runJobs(store, { demo: async job => {
    if (active.has(job.targetId)) sameInstanceOverlap = true;
    active.add(job.targetId);
    overlap.push(active.size);
    await new Promise(resolve => setTimeout(resolve, 20));
    active.delete(job.targetId);
  } }, { concurrency: 2, limit: 3 });
  assert.equal(result.length, 3);
  assert.ok(Math.max(...overlap) >= 2);
  assert.equal(sameInstanceOverlap, false);
  assert.equal(store.read().asyncJobs.every(job => job.status === 'completed'), true);
});
