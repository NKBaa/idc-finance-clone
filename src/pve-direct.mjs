import { PveDriver } from './compute/pve-driver.mjs';

export function directPveEnabled(env = process.env) {
  return env.PVE_ENABLED !== '0';
}

export function createDirectPveDriver(env = process.env) {
  if (!directPveEnabled(env)) return null;
  const endpoint = String(env.PVE_ENDPOINT || '').trim();
  const apiToken = String(env.PVE_API_TOKEN || '').trim();
  const password = String(env.PVE_PASSWORD || '');
  if (!endpoint || (!apiToken && !password)) return null;
  return new PveDriver({
    nodeId: 'direct',
    nodeName: env.PVE_NODE || 'pve',
    storage: env.PVE_STORAGE || 'local-lvm',
    defaultBridge: env.PVE_BRIDGE || 'vmbr0',
    endpoint,
    username: env.PVE_USER || 'root@pam',
    password,
    apiToken,
    tlsVerify: env.PVE_TLS_VERIFY !== '0',
    timeoutMs: Number(env.PVE_TIMEOUT_MS || 30000),
  });
}
