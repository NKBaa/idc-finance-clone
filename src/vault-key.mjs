import crypto from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { SecretVault } from './vault.mjs';

export function loadOrCreateVaultKey(file = resolve(process.cwd(), 'runtime', 'vault.key')) {
  if (process.env.VAULT_KEY || process.env.MASTER_KEY) return process.env.VAULT_KEY || process.env.MASTER_KEY;
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const key = crypto.randomBytes(32).toString('hex');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, key, { mode: 0o600 });
  return key;
}

export function createRuntimeVault(file = process.env.VAULT_KEY_FILE || resolve(process.cwd(), 'runtime', 'vault.key')) {
  return new SecretVault(loadOrCreateVaultKey(file));
}
