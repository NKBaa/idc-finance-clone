import { now } from './store.mjs';

export const DEFAULT_PAYMENT_METHODS = Object.freeze([
  { id: 'alipay', name: '支付宝', type: 'alipay', icon: 'SiAlipay', minAmount: null, enabled: true },
  { id: 'wxpay', name: '微信支付', type: 'wxpay', icon: 'SiWechat', minAmount: null, enabled: true },
  { id: 'cloudpay', name: '云闪付', type: 'cloudpay', icon: 'LuCreditCard', minAmount: null, enabled: true },
]);

export const DEFAULT_BILLING_SETTINGS = Object.freeze({
  displayCurrency: 'CNY',
  currencySymbol: '￥',
  complianceConfirmedAt: '',
  complianceConfirmedBy: null,
  minTopupYuan: 1,
  maxTopupYuan: 10000,
  presetAmounts: [10, 50, 100, 200, 500],
  amountDiscounts: [], // [{ minAmountYuan: 100, rate: 0.95 }] or bonusPercent
  payMethods: DEFAULT_PAYMENT_METHODS.map((m) => ({ ...m })),
  gateways: {
    epay: {
      enabled: false,
      url: '',
      queryUrl: '',
      publicUrl: '',
      pid: '',
      keyEnc: '',
      types: 'alipay,wxpay',
    },
    stripe: { enabled: false, publishableKey: '', secretKeyEnc: '', webhookSecretEnc: '' },
    creem: { enabled: false, apiKeyEnc: '', webhookSecretEnc: '', productId: '' },
    waffoPancake: { enabled: false, endpoint: '', merchantId: '', secretKeyEnc: '' },
    waffo: { enabled: false, endpoint: '', merchantId: '', secretKeyEnc: '' },
  },
});

const cleanStr = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const bool = (v, fb) => (v === undefined || v === null) ? fb : (v === true || v === 'true' || v === '1' || v === 1 || v === 'on');
const num = (v, fb, min, max) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : fb;
};

function normalizePayMethods(input) {
  if (!Array.isArray(input)) return DEFAULT_PAYMENT_METHODS.map((m) => ({ ...m }));
  const seen = new Set();
  const list = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const type = cleanStr(item.type || item.id, 32).replace(/[^a-zA-Z0-9_-]/g, '');
    const name = cleanStr(item.name, 40);
    if (!type || !name || seen.has(type)) continue;
    seen.add(type);
    const minVal = item.minAmount === '' || item.minAmount === null || item.minAmount === undefined ? null : num(item.minAmount, null, 0.01, 1000000);
    list.push({
      id: cleanStr(item.id || type, 32) || type,
      name,
      type,
      icon: cleanStr(item.icon || 'LuCreditCard', 40) || 'LuCreditCard',
      minAmount: minVal,
      enabled: bool(item.enabled, true),
    });
  }
  return list;
}

function normalizePresetAmounts(input) {
  if (!Array.isArray(input)) return [10, 50, 100, 200, 500];
  const nums = input.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n >= 1 && n <= 1000000);
  return [...new Set(nums)].sort((a, b) => a - b).slice(0, 12);
}

function normalizeDiscounts(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter((d) => d && typeof d === 'object')
    .map((d) => ({
      minAmountYuan: num(d.minAmountYuan, 0, 1, 1000000),
      discountPercent: num(d.discountPercent, 100, 1, 100), // e.g. 95 = 95折 (pay 95%, credit 100%)
    }))
    .filter((d) => d.minAmountYuan > 0 && d.discountPercent > 0 && d.discountPercent <= 100)
    .sort((a, b) => a.minAmountYuan - b.minAmountYuan);
}

export function normalizeBillingSettings(input = {}, existing = null, { vault = null, env = process.env, actorId = null } = {}) {
  const base = existing || DEFAULT_BILLING_SETTINGS;
  const src = input && typeof input === 'object' ? input : {};
  const encSecret = (plain, clearFlag, prevEnc, existingEnc) => {
    if (clearFlag) return '';
    const val = cleanStr(plain, 2000);
    if (!val) return existingEnc || prevEnc || '';
    if (!vault) throw Object.assign(new Error('VAULT_KEY 未配置，无法保存支付密钥'), { status: 503, code: 'VAULT_NOT_CONFIGURED' });
    return vault.encrypt(val);
  };

  const displayCurrency = 'CNY';
  const currencySymbol = '￥';

  const prevGw = base.gateways || DEFAULT_BILLING_SETTINGS.gateways;
  const inGw = src.gateways && typeof src.gateways === 'object' ? src.gateways : {};
  const epIn = inGw.epay || {};
  const epOld = prevGw.epay || {};

  // Fallback initial values from process.env if DB hasn't stored epay yet
  const epay = {
    enabled: bool(epIn.enabled, epOld.enabled ?? (env.EPAY_ENABLED === '1')),
    url: epIn.url !== undefined ? cleanStr(epIn.url, 500) : (epOld.url || cleanStr(env.EPAY_URL, 500)),
    queryUrl: epIn.queryUrl !== undefined ? cleanStr(epIn.queryUrl, 500) : (epOld.queryUrl || cleanStr(env.EPAY_QUERY_URL, 500)),
    publicUrl: epIn.publicUrl !== undefined ? cleanStr(epIn.publicUrl, 500) : (epOld.publicUrl || cleanStr(env.EPAY_PUBLIC_URL, 500)),
    pid: epIn.pid !== undefined ? cleanStr(epIn.pid, 64) : (epOld.pid || cleanStr(env.EPAY_PID, 64)),
    keyEnc: encSecret(epIn.key, epIn.clearKey, epOld.keyEnc, epIn.keyEnc),
    types: epIn.types !== undefined ? cleanStr(epIn.types, 120) : (epOld.types || cleanStr(env.EPAY_TYPES, 120) || 'alipay,wxpay'),
  };

  const stIn = inGw.stripe || {};
  const stOld = prevGw.stripe || {};
  const stripe = {
    enabled: bool(stIn.enabled, stOld.enabled ?? false),
    publishableKey: stIn.publishableKey !== undefined ? cleanStr(stIn.publishableKey, 200) : (stOld.publishableKey || ''),
    secretKeyEnc: encSecret(stIn.secretKey, stIn.clearSecret, stOld.secretKeyEnc, stIn.secretKeyEnc),
    webhookSecretEnc: encSecret(stIn.webhookSecret, stIn.clearWebhookSecret, stOld.webhookSecretEnc, stIn.webhookSecretEnc),
  };

  const crIn = inGw.creem || {};
  const crOld = prevGw.creem || {};
  const creem = {
    enabled: bool(crIn.enabled, crOld.enabled ?? false),
    productId: crIn.productId !== undefined ? cleanStr(crIn.productId, 200) : (crOld.productId || ''),
    apiKeyEnc: encSecret(crIn.apiKey, crIn.clearSecret, crOld.apiKeyEnc, crIn.apiKeyEnc),
    webhookSecretEnc: encSecret(crIn.webhookSecret, crIn.clearWebhookSecret, crOld.webhookSecretEnc, crIn.webhookSecretEnc),
  };

  const wpIn = inGw.waffoPancake || {};
  const wpOld = prevGw.waffoPancake || {};
  const waffoPancake = {
    enabled: bool(wpIn.enabled, wpOld.enabled ?? false),
    endpoint: wpIn.endpoint !== undefined ? cleanStr(wpIn.endpoint, 500) : (wpOld.endpoint || ''),
    merchantId: wpIn.merchantId !== undefined ? cleanStr(wpIn.merchantId, 120) : (wpOld.merchantId || ''),
    secretKeyEnc: encSecret(wpIn.secretKey, wpIn.clearSecret, wpOld.secretKeyEnc, wpIn.secretKeyEnc),
  };

  const wfIn = inGw.waffo || {};
  const wfOld = prevGw.waffo || {};
  const waffo = {
    enabled: bool(wfIn.enabled, wfOld.enabled ?? false),
    endpoint: wfIn.endpoint !== undefined ? cleanStr(wfIn.endpoint, 500) : (wfOld.endpoint || ''),
    merchantId: wfIn.merchantId !== undefined ? cleanStr(wfIn.merchantId, 120) : (wfOld.merchantId || ''),
    secretKeyEnc: encSecret(wfIn.secretKey, wfIn.clearSecret, wfOld.secretKeyEnc, wfIn.secretKeyEnc),
  };

  let complianceConfirmedAt = src.complianceConfirmedAt || base.complianceConfirmedAt || '';
  let complianceConfirmedBy = src.complianceConfirmedBy ?? base.complianceConfirmedBy ?? null;
  if (src.confirmCompliance === true) {
    complianceConfirmedAt = now();
    complianceConfirmedBy = actorId ?? complianceConfirmedBy;
  }

  return {
    displayCurrency,
    currencySymbol,
    complianceConfirmedAt,
    complianceConfirmedBy,
    minTopupYuan: num(src.minTopupYuan ?? base.minTopupYuan, 1, 0.01, 100000),
    maxTopupYuan: num(src.maxTopupYuan ?? base.maxTopupYuan, 10000, 1, 1000000),
    presetAmounts: src.presetAmounts !== undefined ? normalizePresetAmounts(src.presetAmounts) : normalizePresetAmounts(base.presetAmounts),
    amountDiscounts: src.amountDiscounts !== undefined ? normalizeDiscounts(src.amountDiscounts) : normalizeDiscounts(base.amountDiscounts),
    payMethods: src.payMethods !== undefined ? normalizePayMethods(src.payMethods) : normalizePayMethods(base.payMethods),
    gateways: { epay, stripe, creem, waffoPancake, waffo },
  };
}

export function adminBillingSettingsView(raw, { env = process.env } = {}) {
  const s = normalizeBillingSettings(raw, null, { env });
  const hasEnvEpayKey = Boolean(env.EPAY_KEY && String(env.EPAY_KEY).trim());
  return {
    displayCurrency: s.displayCurrency,
    currencySymbol: s.currencySymbol,
    complianceConfirmedAt: s.complianceConfirmedAt,
    complianceConfirmedBy: s.complianceConfirmedBy,
    minTopupYuan: s.minTopupYuan,
    maxTopupYuan: s.maxTopupYuan,
    presetAmounts: s.presetAmounts,
    amountDiscounts: s.amountDiscounts,
    payMethods: s.payMethods,
    gateways: {
      epay: {
        enabled: s.gateways.epay.enabled,
        url: s.gateways.epay.url,
        queryUrl: s.gateways.epay.queryUrl,
        publicUrl: s.gateways.epay.publicUrl,
        pid: s.gateways.epay.pid,
        hasKey: Boolean(s.gateways.epay.keyEnc) || hasEnvEpayKey,
        types: s.gateways.epay.types,
      },
      stripe: { enabled: s.gateways.stripe.enabled, publishableKey: s.gateways.stripe.publishableKey, hasSecret: Boolean(s.gateways.stripe.secretKeyEnc), hasWebhookSecret: Boolean(s.gateways.stripe.webhookSecretEnc) },
      creem: { enabled: s.gateways.creem.enabled, productId: s.gateways.creem.productId, hasSecret: Boolean(s.gateways.creem.apiKeyEnc), hasWebhookSecret: Boolean(s.gateways.creem.webhookSecretEnc) },
      waffoPancake: { enabled: s.gateways.waffoPancake.enabled, endpoint: s.gateways.waffoPancake.endpoint, merchantId: s.gateways.waffoPancake.merchantId, hasSecret: Boolean(s.gateways.waffoPancake.secretKeyEnc) },
      waffo: { enabled: s.gateways.waffo.enabled, endpoint: s.gateways.waffo.endpoint, merchantId: s.gateways.waffo.merchantId, hasSecret: Boolean(s.gateways.waffo.secretKeyEnc) },
    },
  };
}

export function billingDiscountForAmount(raw, creditCents) {
  const s = normalizeBillingSettings(raw);
  const yuan = creditCents / 100;
  let matched = null;
  for (const tier of s.amountDiscounts || []) {
    if (yuan >= tier.minAmountYuan) matched = tier;
  }
  if (!matched || matched.discountPercent >= 100) return { creditCents, payCents: creditCents, discountPercent: 100 };
  const payCents = Math.max(1, Math.round((creditCents * matched.discountPercent) / 100));
  return { creditCents, payCents, discountPercent: matched.discountPercent };
}

export function publicRechargeOptions(epay, rawBilling) {
  const base = epay?.options || { enabled: false, minAmount: 100, maxAmount: 1000000, currency: 'CNY', channels: [] };
  const s = normalizeBillingSettings(rawBilling);
  const methodMap = new Map((s.payMethods || []).map((m) => [m.type, m]));
  const channels = (base.channels || []).map((ch) => {
    const custom = methodMap.get(ch.id);
    return {
      id: ch.id,
      label: custom?.name || ch.label,
      icon: custom?.icon || 'LuCreditCard',
      minAmount: custom?.minAmount ? Math.round(custom.minAmount * 100) : null,
      enabled: custom ? custom.enabled !== false : true,
    };
  }).filter((ch) => ch.enabled);

  return {
    enabled: Boolean(base.enabled && channels.length),
    minAmount: Math.max(base.minAmount || 100, Math.round((s.minTopupYuan || 1) * 100)),
    maxAmount: Math.min(base.maxAmount || 1000000, Math.round((s.maxTopupYuan || 10000) * 100)),
    currency: s.displayCurrency || base.currency || 'CNY',
    currencySymbol: s.currencySymbol || '￥',
    presetAmounts: s.presetAmounts || [10, 50, 100, 200, 500],
    amountDiscounts: s.amountDiscounts || [],
    channels,
  };
}
