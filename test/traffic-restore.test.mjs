import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestStore, persistedPayload } from './test-store.mjs';
import { rollbackSnapshot, createSnapshotBackupJobHandlers } from '../src/snapshot-backup.mjs';
import { runLifecycle, processLifecycleActions } from '../src/lifecycle.mjs';
import { readPveNicBandwidth } from '../src/disk-io.mjs';

for (const operation of ['snapshot', 'backup']) {
  for (const failure of ['', 'configure', 'unknown']) {
    test(`${operation} restores the traffic cap and retries after ${failure || 'successful restore'}`, async () => {
      const store = await createTestStore();
      const config = { net0: 'virtio,rate=10', ipconfig0: 'ip=192.0.2.2/24,gw=192.0.2.1',
        net1: 'virtio,rate=2.5', ipconfig1: 'ip6=2001:db8::2/64,gw6=2001:db8::1' };
      store.write(db => db.instances.push({ id: 1, status: 'running', node: 'direct', pve: { vmid: '301', nodeId: 'direct' },
        product: { bandwidth: 100 }, trafficLimitBytes: 100, trafficUsedBytes: 100 }));
      let failedConfigure = false;
      let restored = false;
      let power = 'running';
      let starts = 0;
      const restore = async () => {
        const row = JSON.parse(await persistedPayload(store)).instances[0];
        assert.equal(row.lifecycleAction, 'throttle_traffic', 'retry is durable before remote restore');
        assert.deepEqual(row.trafficBandwidthRestore, { net0: 80, net1: 20 });
        restored = true;
        config.net0 = 'virtio,rate=12.5';
        config.net1 = 'virtio,rate=12.5';
        if (failure === 'unknown') throw Error('remote result unknown');
        return { status: power };
      };
      const driver = {
        config: async () => ({ ...config }),
        configure: async (_id, patch) => {
          if (restored && failure === 'configure' && !failedConfigure) { failedConfigure = true; throw Error('configure failed'); }
          Object.assign(config, patch);
        },
        status: async () => ({ status: power }), stop: async () => { power = 'stopped'; },
        start: async () => {
          assert.ok(readPveNicBandwidth(config.net0) + readPveNicBandwidth(config.net1) <= 5, 'cap applied before starting');
          starts++; power = 'running';
        },
        rollbackSnapshot: restore, restoreBackup: restore,
      };
      runLifecycle(store);
      await processLifecycleActions(store, { driverFor: () => driver });
      assert.ok(store.read().instances[0].trafficThrottledAt);
      const instance = store.read().instances[0];
      let execute;
      if (operation === 'snapshot') {
        execute = () => rollbackSnapshot({ store, directPve: driver, user: { id: 1 } }, instance, 'old');
      } else {
        store.write(db => db.instanceBackups.push({ id: 1, instanceId: 1, userId: 1, vmid: '301', nodeId: 'direct',
          status: 'completed', storageMode: 'local', localVolid: 'local:backup/old.vma.zst' }));
        const handlers = createSnapshotBackupJobHandlers({ store, directPve: driver });
        execute = () => handlers.backup_restore({ targetId: '1' });
      }
      if (failure) {
        await assert.rejects(execute, failure === 'unknown' ? /remote result unknown/ : /configure failed/);
        assert.equal(store.read().instances[0].lifecycleAction, 'throttle_traffic');
        if (operation === 'backup') assert.equal(starts, 0, 'failed cap does not start the restored VM');
        runLifecycle(store);
        assert.equal((await processLifecycleActions(store, { driverFor: () => driver }))[0].status, 'completed');
      } else await execute();
      assert.ok(readPveNicBandwidth(config.net0) + readPveNicBandwidth(config.net1) <= 5);
      store.write(db => { db.instances[0].trafficUsedBytes = 0; });
      runLifecycle(store);
      await processLifecycleActions(store, { driverFor: () => driver });
      assert.deepEqual([readPveNicBandwidth(config.net0), readPveNicBandwidth(config.net1)], [80, 20]);
    });
  }
}
