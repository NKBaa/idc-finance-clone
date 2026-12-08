import { PveDriver } from './pve-driver.mjs';
import { MockDriver } from './mock-driver.mjs';

export function createComputeDriver(node = {}, options = {}) {
  const driverType = String(node.driverType || node.driver_type || 'pve').toLowerCase();
  if (driverType === 'mock') return new MockDriver({ nodeId: node.id, ...options });
  if (driverType === 'pve') {
    return new PveDriver({
      nodeId: node.id,
      nodeName: node.pveNodeName || node.pve?.nodeName || node.pve?.node || 'pve',
      storage: node.storage || node.pve?.storage || 'local-lvm',
      defaultBridge: node.defaultBridge || node.pve?.bridge || 'vmbr0',
      endpoint: node.endpoint || node.pve?.endpoint,
      username: node.username || node.pve?.username || 'root@pam',
      password: node.password || node.pve?.password,
      apiToken: node.apiToken || node.pve?.apiToken,
      tlsVerify: node.tlsVerify ?? node.pve?.tlsVerify ?? false,
      timeoutMs: node.timeoutMs || options.timeoutMs || 30000,
    });
  }
  throw new Error(`暂不支持的计算驱动：${driverType}`);
}

export { PveDriver } from './pve-driver.mjs';
export { MockDriver } from './mock-driver.mjs';
export { PveClient, PveError } from './pve-client.mjs';
