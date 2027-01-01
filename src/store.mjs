import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { DEFAULT_AUTH_SETTINGS } from './auth-settings.mjs';
import { DEFAULT_BILLING_SETTINGS } from './billing-settings.mjs';
import { DEFAULT_LLM_SETTINGS } from './llm-assistant.mjs';

export const now = () => new Date().toISOString();
export const secret = (length = 32) => randomBytes(length).toString('hex');
export function hashPassword(password, salt = secret(16)) {
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}
export function verifyPassword(password, hash) {
  if (!hash) return false;
  const a = Buffer.from(hashPassword(password, hash.split(':')[0]));
  const b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function asUser({ passwordHash, totpSecretEnc, totpPendingEnc, realnameDataEnc, realnameCertifyId, telegram, mustChangePassword = false, emailVerifiedAt = null, emailNotifications = true, ...user }) {
  return { ...user, mustChangePassword, emailVerifiedAt, emailNotifications };
}
export function addRow(db, collection, row) {
  const record = { id: ++db.sequence, createdAt: now(), ...row };
  db[collection].unshift(record);
  return record;
}
export function log(db, user, description, related = {}) {
  addRow(db, 'logs', { userId: user.id, description, ...related });
}
export const INITIAL_ADMIN_USERNAME = 'admin';
export const INITIAL_ADMIN_PASSWORD = 'admin';

export function normalizeUsername(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$/.test(normalized) ? normalized.toLowerCase() : null;
}

export function addUser(db, { email, name, username, password, role = 'customer' }) {
  return addRow(db, 'users', {
    email, name, ...(username ? { username } : {}), passwordHash: hashPassword(password), role, balance: 0,
    organization: '', country: '', address: '', telegram: '', transferCode: secret(12).toUpperCase()
  });
}

export function initializeAdmin(db) {
  if (db.initialAdminCreated || db.testAdminInitialized || db.users.length) return;
  const user = addUser(db, { email: '', name: '平台管理员', username: INITIAL_ADMIN_USERNAME, password: INITIAL_ADMIN_PASSWORD, role: 'admin' });
  user.mustChangePassword = true;
  db.initialAdminCreated = true;
  log(db, user, '初始化管理员（待修改密码）');
}

const DEFAULT_HELP_DOCS = Object.freeze([
  { id: 1, category: '产品指南', icon: '⚡', title: '云服务器与镜像说明', summary: '了解 Cloud-Init、SSH 密钥与网络模式（NAT / 独立公网）', content: '本平台云服务器支持固定规格与自选规格，开通后可在实例详情查看系统用户与初始密码，支持重装系统、在线扩容、救援模式与快照/云端备份。', sortOrder: 1, published: true },
  { id: 2, category: '用户指南', icon: '🧑', title: '账户安全与实名认证', summary: '邮箱绑定、两步验证（TOTP）与钱包充值说明', content: '建议在「账户」页绑定邮箱并开启两步验证；充值支持在线网关或管理员人工入账，所有余额变动可在钱包流水核对。', sortOrder: 2, published: true },
  { id: 3, category: '操作指南', icon: '📘', title: '订购、续费与端口映射', summary: 'NAT 端口映射添加与安全组规则配置指引', content: 'NAT 实例开通时会自动分配 SSH 端口映射；您可在实例「网络与安全」页新增 TCP/UDP 端口转发或绑定安全组规则。', sortOrder: 3, published: true },
  { id: 4, category: '疑难解答', icon: '🛠', title: '常见连接问题与工单支持', summary: '无法 SSH 连接或控制台异常时的排查步骤', content: '若实例无法通过 SSH 连接，请先在实例详情确认电源状态、端口映射及安全组入站规则；仍无法解决可提交工单联系技术支持。', sortOrder: 4, published: true },
]);

export const DEFAULT_BRANDING = Object.freeze({
  siteName: 'IDC 控制台',
  serverUrl: '',
  asyncTaskUrl: '',
  docsUrl: '/api-docs.md',
  logoUrl: '',
  footerText: '',
  aboutHtml: '',
  homeContent: '',
  userAgreement: '',
  privacyPolicy: '',
  helpEnabled: true,
  helpIntro: '',
  helpShowApiDocs: true,
  availabilityEnabled: true,
  availabilityProbeNodes: true,
  availabilityNote: '',
});

export function normalizeBranding(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const str = (key, max = 500) => (typeof src[key] === 'string' ? src[key].trim().slice(0, max) : DEFAULT_BRANDING[key]);
  const logoRaw = typeof src.logoUrl === 'string' ? src.logoUrl.trim() : '';
  const logoUrl = /^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,/i.test(logoRaw) || /^https?:\/\//i.test(logoRaw) || logoRaw.startsWith('/')
    ? logoRaw.slice(0, 524288)
    : '';
  return {
    siteName: str('siteName', 80) || DEFAULT_BRANDING.siteName,
    serverUrl: str('serverUrl', 240),
    asyncTaskUrl: str('asyncTaskUrl', 240),
    docsUrl: str('docsUrl', 240),
    logoUrl,
    footerText: typeof src.footerText === 'string' ? src.footerText.trim().slice(0, 1000) : '',
    aboutHtml: typeof src.aboutHtml === 'string' ? src.aboutHtml.trim().slice(0, 8000) : '',
    homeContent: typeof src.homeContent === 'string' ? src.homeContent.trim().slice(0, 12000) : '',
    userAgreement: typeof src.userAgreement === 'string' ? src.userAgreement.trim().slice(0, 40000) : '',
    privacyPolicy: typeof src.privacyPolicy === 'string' ? src.privacyPolicy.trim().slice(0, 40000) : '',
    availabilityEnabled: src.availabilityEnabled === undefined ? true : Boolean(src.availabilityEnabled),
    availabilityProbeNodes: src.availabilityProbeNodes === undefined ? true : Boolean(src.availabilityProbeNodes),
    availabilityNote: typeof src.availabilityNote === 'string' ? src.availabilityNote.trim().slice(0, 1000) : '',
    helpEnabled: src.helpEnabled === undefined ? true : Boolean(src.helpEnabled),
    helpIntro: typeof src.helpIntro === 'string' ? src.helpIntro.trim().slice(0, 1000) : '',
    helpShowApiDocs: src.helpShowApiDocs === undefined ? true : Boolean(src.helpShowApiDocs),
  };
}

export function createEmptyState() {
  return {
    sequence: 1000, loginEmailVerification: false, branding: { ...DEFAULT_BRANDING }, authSettings: structuredClone(DEFAULT_AUTH_SETTINGS), billingSettings: structuredClone(DEFAULT_BILLING_SETTINGS), llmSettings: structuredClone(DEFAULT_LLM_SETTINGS), users: [], products: [], instances: [], orders: [], transactions: [],
    withdrawals: [], rechargeOrders: [], emailOutbox: [], emailDeliveryKeys: {}, groups: [], keys: [], tickets: [], logs: [], notices: [], helpDocs: DEFAULT_HELP_DOCS.map((d) => ({ ...d })), transfers: [], ipChanges: [],
    settings: {}, natHistory: [], alerts: [], backupPlans: [], staff: [], approvals: [], invoices: [], accountLimits: [], apiKeys: [], webhookEvents: [], referrals: [], statements: [],
    idempotency: [], orderCredentials: {}, operationsNotices: [], noticeReceipts: [], computeNodes: [], nodeNetworkBindings: [], ipAddresses: [], natRules: [], coupons: [], couponUsages: [], asyncJobs: [], providers: [], instanceSnapshots: [], instanceBackups: [], infraVms: []
  };
}

