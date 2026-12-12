import assert from 'node:assert/strict';
import test from 'node:test';
import { PveDriver } from '../src/compute/pve-driver.mjs';

// A fake PVE that keeps one VM configuration and records every change sent to it.
function fakePve(initial) {
  const config = { ...initial };
  const changes = [];
  const client = {
    vmConfig: async () => ({ ...config }),
    // The "current" configuration is what the running VM uses; it matches the saved one here.
    vmStatus: async () => ({ status: 'running' }),
  };
  const driver = new PveDriver({ nodeId: 'limits-node', nodeName: 'pve', client });
  return {
    driver, changes,
    config: () => config,
    // Replace the two calls the limit methods make on the driver.
    attach() {
      driver.config = async () => ({ ...config });
      driver.currentConfig = async () => ({ ...config });
      driver.configure = async (vmid, patch) => { changes.push(patch); Object.assign(config, patch); };
    },
  };
}

const base = { vmid: '101', name: 'web', template: '0', net0: 'virtio=CA:FE:00:00:00:01,bridge=vmbr0,rate=12.5', cpuunits: '100', digest: 'd1' };

test('bandwidth limits are set per network interface, in the unit PVE uses', async () => {
  const pve = fakePve({ ...base, net1: 'virtio=CA:FE:00:00:00:02,bridge=vmbr1' }); pve.attach();
  // 100 Mbps is 12.5 MB/s. net0 already has that limit, so only net1 is sent.
  await pve.driver.setResourceLimits('101', { bandwidth: { net0: 100, net1: 100 } });
  assert.equal(pve.changes.length, 1);
  assert.ok(pve.changes[0].net1 && pve.changes[0].net0 === undefined, 'only the interface that differs is sent: ' + JSON.stringify(pve.changes[0]));
  assert.ok(pve.config().net0.endsWith('rate=12.5') && pve.config().net1.endsWith('rate=12.5'));
  await pve.driver.setResourceLimits('101', { bandwidth: { net0: 50.5 } });
  assert.equal(pve.config().net0.endsWith('rate=6.3125'), true);
  // The other interface is left alone.
  assert.equal(pve.config().net1.endsWith('rate=12.5'), true);
  // 0 removes the limit from the interface it is set on.
  await pve.driver.setResourceLimits('101', { bandwidth: { net1: 0 } });
  assert.equal(pve.config().net1, 'virtio=CA:FE:00:00:00:02,bridge=vmbr1');
  assert.ok(pve.config().net0.includes('rate=6.3125'), 'net0 keeps its limit');
});

test('isolated VM-to-VM NICs are excluded and legacy rates are removed on routed limit updates', async () => {
  const pve = fakePve({
    ...base,
    net1: 'virtio=CA:FE:00:00:00:02,bridge=vmbr0,rate=6.25',
    ipconfig0: 'ip=203.0.113.8/24,gw=203.0.113.1',
    ipconfig1: 'ip=10.0.0.8/24',
  });
  pve.attach();
  const { pveBandwidthNicSlots } = await import('../src/compute/pve-driver.mjs');
  assert.deepEqual(pveBandwidthNicSlots(pve.config()), ['net0']);
  await pve.driver.setResourceLimits('101', { bandwidth: { net0: 100 } });
  assert.ok(pve.config().net0.endsWith('rate=12.5'));
  assert.equal(pve.config().net1, 'virtio=CA:FE:00:00:00:02,bridge=vmbr0');
});

test('an interface the VM does not have is refused without touching the VM', async () => {
  const pve = fakePve(base); pve.attach();
  await assert.rejects(pve.driver.setResourceLimits('101', { bandwidth: { net5: 100 } }), error => error.code === 'PVE_VM_NIC_NOT_FOUND');
  assert.equal(pve.changes.length, 0);
});

test('a bandwidth limit that cannot be represented is rejected without touching the VM', async () => {
  const pve = fakePve(base); pve.attach();
  await assert.rejects(pve.driver.setResourceLimits('101', { bandwidth: { net0: 1000001 } }), error => error.code === 'PVE_BANDWIDTH_INVALID');
  assert.equal(pve.changes.length, 0);
});

test('a template is refused before anything is changed', async () => {
  const pve = fakePve({ ...base, template: '1' }); pve.attach();
  await assert.rejects(pve.driver.setResourceLimits('101', { bandwidth: { net0: 100 } }), error => error.code === 'PVE_VM_IDENTITY_MISMATCH');
  await assert.rejects(pve.driver.setResourceLimits('101', { cpuUnits: 200 }), error => error.code === 'PVE_VM_IDENTITY_MISMATCH');
  assert.equal(pve.changes.length, 0);
});

test('CPU limits and bandwidth are committed together in one PVE request', async () => {
  const pve = fakePve({ ...base, cpulimit: '0' }); pve.attach();
  // Not set is read as 0; setting it to 0 again sends nothing.
  assert.deepEqual(await pve.driver.setResourceLimits('101', { cpuLimit: 0 }), { vmid: '101', changed: false });
  assert.equal(pve.changes.length, 0);
  await pve.driver.setResourceLimits('101', { bandwidth: { net0: 200 }, cpuUnits: 500, cpuLimit: 2.5 });
  assert.deepEqual(pve.changes[0], { digest: 'd1', net0: 'virtio=CA:FE:00:00:00:01,bridge=vmbr0,rate=25', cpuunits: 500, cpulimit: 2.5 });
  // Out of range and non-numeric values are refused without touching the VM.
  const count = pve.changes.length;
  for (const value of [-1, 129, Number.NaN, 1.234]) {
    await assert.rejects(pve.driver.setResourceLimits('101', { bandwidth: { net0: 300 }, cpuLimit: value }), error => error.code === 'PVE_CPU_LIMIT_INVALID');
  }
  assert.equal(pve.changes.length, count);
});
