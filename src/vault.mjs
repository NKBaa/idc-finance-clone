import crypto from 'node:crypto';

const PREFIX = 'v1';
const AAD = Buffer.from('idc-finance-vault-v1', 'utf8');

function parseKey(value) {
  const raw = String(value || '').trim();
  if (!raw) throw new Error('VAULT_KEY 或 MASTER_KEY 未配置');
  if (/^[a-f0-9]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  try {
    const decoded = Buffer.from(raw, 'base64');
    if (decoded.length === 32) return decoded;
  } catch { /* fall through */ }
  const bytes = Buffer.from(raw, 'utf8');
  if (bytes.length === 32) return bytes;
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

export class SecretVault {
  constructor(key = process.env.VAULT_KEY || process.env.MASTER_KEY) {
    this.key = parseKey(key);
  }

  encrypt(plaintext) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(AAD);
    const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [PREFIX, iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join('.');
  }

  decrypt(payload) {
    const parts = String(payload || '').split('.');
    if (parts.length !== 4 || parts[0] !== PREFIX) throw new Error('加密配置格式不正确');
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  encryptJson(value) {
    return this.encrypt(JSON.stringify(value));
  }

  decryptJson(payload) {
    return JSON.parse(this.decrypt(payload));
  }

  fingerprint(value) {
    return crypto.createHmac('sha256', this.key).update(JSON.stringify(['idc-checkout-idempotency-v1', value])).digest('hex');
  }

  redact(payload) {
    return payload ? '••••••••' : '';
  }
}

export function createVault(key) {
  return new SecretVault(key);
}
