const RESOURCE_FIELDS = Object.freeze({ cpu: 1024, memory: 1048576, disk: 1048576, bandwidth: 1000000, traffic: 100000000 });
const resourceKeys = Object.keys(RESOURCE_FIELDS);
const record = value => value && typeof value === 'object' && !Array.isArray(value);

// 升降级与自动购流单价只来自商品：固定规格看 upgradeUnitPrices，自选规格看对应资源的 unitPrice。
// 两者都没有配置时返回 null，由调用方拒绝操作并提示补全商品配置，而不是悄悄按某个默认价收费。
export function upgradeUnitPrice(product, key) {
  const custom = product?.upgradeUnitPrices?.[key];
  if (Number.isSafeInteger(custom) && custom >= 0) return custom;
  const dynamic = product?.resources?.[key]?.unitPrice;
  if (product?.billingMode === 'dynamic' && Number.isSafeInteger(dynamic) && dynamic >= 0) return dynamic;
  return null;
}

export function normalizePricing(value, mode, integer, invalid) {
  if (mode === 'fixed') return null;
  if (!record(value) || Object.keys(value).length !== resourceKeys.length) invalid('resources');
  return Object.fromEntries(resourceKeys.map(key => {
    const rule = value[key];
    if (!record(rule)) invalid(`resources.${key}`);
    const min = integer(rule.min, `${key}.min`, key === 'traffic' ? 0 : 1, RESOURCE_FIELDS[key]);
    const max = integer(rule.max, `${key}.max`, min, RESOURCE_FIELDS[key]);
    const step = integer(rule.step, `${key}.step`, 1, RESOURCE_FIELDS[key]);
    if (rule.allowUnlimited != null && (key !== 'traffic' || typeof rule.allowUnlimited !== 'boolean')) invalid(`${key}.allowUnlimited`);
    let choices;
    if (rule.choices != null) {
      if (!Array.isArray(rule.choices) || !rule.choices.length || rule.choices.length > 8) invalid(`${key}.choices`);
      choices = [...new Set(rule.choices.map(choice => integer(choice, `${key}.choices`, min, max)))].sort((a, b) => a - b);
      if (choices[0] !== min || choices.at(-1) !== max) invalid(`${key}.choices`);
    } else if ((max - min) % step) invalid(`${key}.step`, '最大值减去最小值必须能被步长整除');
    return [key, {
      min, max, step, unitPrice: integer(rule.unitPrice, `${key}.unitPrice`, 0, 100000000),
      stock: rule.stock == null ? null : integer(rule.stock, `${key}.stock`, 0, Number.MAX_SAFE_INTEGER),
      ...(choices ? { choices } : {}),
      ...(rule.allowUnlimited ? { allowUnlimited: true } : {})
    }];
  }));
}

export function configuration(product, input, integer, invalid) {
  if (input != null && (!record(input) || Object.keys(input).some(key => !Object.hasOwn(RESOURCE_FIELDS, key)))) invalid('config');
  if (product.billingMode !== 'dynamic' && input && Object.keys(input).length) invalid('config');
  let monthlyPrice = product.monthlyPrice;
  const reservedResources = {};
  const config = Object.fromEntries(resourceKeys.map(key => {
    if (product.billingMode !== 'dynamic') return [key, product[key]];
    const rule = product.resources[key];
    const supplied = input && Object.hasOwn(input, key) ? input[key] : product[key];
    if (key === 'traffic' && supplied === 0 && rule.allowUnlimited) return [key, 0];
    const amount = integer(supplied, `config.${key}`, rule.min, rule.max);
    if (rule.choices ? !rule.choices.includes(amount) : (amount - rule.min) % rule.step) invalid(`config.${key}`);
    monthlyPrice += (amount - rule.min) * rule.unitPrice;
    if (rule.stock !== null) reservedResources[key] = amount;
    return [key, amount];
  }));
  if (!Number.isSafeInteger(monthlyPrice) || monthlyPrice > Math.floor(Number.MAX_SAFE_INTEGER / (36 * 20))) invalid('monthlyPrice');
  return { config, monthlyPrice, reservedResources };
}

const CLOUD_OPTION_DEFAULTS = Object.freeze({
  dataDisk: 0,
  ipv4: 1,
  ipv6: 0,
  securityGroup: false,
  discountCode: ''
});
const IPV6_CHOICES = new Set([0, 1, 2, 3, 4, 5, 8, 16]);
const DDOS_PROTECTION_LEVELS = new Set([10, 20, 50, 100]);

export function normalizeDdosProtectionLevel(value, integer, invalid) {
  if (value == null || value === '') return null;
  const level = integer(value, 'ddosProtectionLevel', 10, 100);
  if (!DDOS_PROTECTION_LEVELS.has(level)) invalid('ddosProtectionLevel');
  return level;
}
// Ignore the retired selector so older checkouts can still submit their payloads.
const CLOUD_OPTION_KEYS = new Set([...Object.keys(CLOUD_OPTION_DEFAULTS), 'securityGroupId', 'ddos']);

// Historical snapshots retain the per-Gbps add-on for accounting review only.
export function hasLegacyDdosCharge(order) {
  if (order?.ddosPricingMode === 'label-only') return false;
  const rawLevel = order?.options?.ddos;
  if (rawLevel == null) return false;
  const level = Number(rawLevel);
  if (!Number.isSafeInteger(level)) return true;
  if (level <= 10) return false;
  const rawUnitPrice = order?.product?.addonPrices?.ddos;
  if (rawUnitPrice == null) return true;
  const unitPrice = Number(rawUnitPrice);
  if (!Number.isSafeInteger(unitPrice) || unitPrice < 0) return true;
  if (unitPrice === 0) return false;
  return unitPrice > 0;
}

export function legacyDdosRefundError(order) {
  if (!hasLegacyDdosCharge(order)) return null;
  return Object.assign(new Error('此历史订单包含已计价的 DDoS 附加费，请由管理员手动退款；订单金额及记录未自动更改'), {
    status: 409, code: 'LEGACY_DDOS_REFUND_REQUIRED', retryable: false,
  });
}

export function normalizeOptions(value, integer, invalid, ddosProtectionLevel = null) {
  const input = value == null ? {} : value;
  if (!record(input)) invalid('options');
  if (Object.keys(input).some(key => !CLOUD_OPTION_KEYS.has(key))) invalid('options');
  const dataDisk = input.dataDisk == null ? CLOUD_OPTION_DEFAULTS.dataDisk : integer(input.dataDisk, 'options.dataDisk', 0, 4096);
  if (dataDisk % 100) invalid('options.dataDisk');
  const ipv4 = input.ipv4 == null ? CLOUD_OPTION_DEFAULTS.ipv4 : integer(input.ipv4, 'options.ipv4', 1, 6);
  const ipv6 = input.ipv6 == null ? CLOUD_OPTION_DEFAULTS.ipv6 : integer(input.ipv6, 'options.ipv6', 0, 16);
  if (!IPV6_CHOICES.has(ipv6)) invalid('options.ipv6');
  if (input.securityGroup != null && typeof input.securityGroup !== 'boolean') invalid('options.securityGroup');
  const hasGroupId = Object.hasOwn(input, 'securityGroupId') && input.securityGroupId != null && input.securityGroupId !== '';
  const securityGroupId = hasGroupId ? integer(Number(input.securityGroupId), 'options.securityGroupId', 1, Number.MAX_SAFE_INTEGER) : null;
  if (input.discountCode != null && typeof input.discountCode !== 'string') invalid('options.discountCode');
  const discountCode = String(input.discountCode ?? '').trim().toUpperCase();
  if (discountCode && !/^[A-Z0-9]{4,32}$/.test(discountCode)) invalid('options.discountCode');
  return {
    dataDisk, ipv4, ipv6,
    ...(ddosProtectionLevel == null ? {} : { ddosProtectionLevel }),
    securityGroup: input.securityGroup === true,
    ...(securityGroupId != null ? { securityGroupId } : {}),
    discountCode,
  };
}

export function optionPrice(product, options, invalid) {
  const addons = record(product.addonPrices) ? product.addonPrices : {};
  const price = key => Number.isSafeInteger(addons[key]) && addons[key] >= 0 ? addons[key] : 0;
  const monthly = Math.trunc(options.dataDisk / 100) * price('dataDisk') +
    Math.max(0, options.ipv4 - 1) * price('ipv4') +
    Math.max(0, options.ipv6) * price('ipv6');
  if (!Number.isSafeInteger(monthly) || monthly < 0) invalid('options');
  const discountRate = options.discountCode === 'SAVE20' ? 20 : options.discountCode === 'SAVE10' ? 10 : 0;
  return { monthly, discountRate };
}

// 价格类设置以「元」为单位、可带小数，内部换算成「分」参与计算。
// 旧版以「分」为单位的 *_PRICE_CENTS 变量仍兼容读取；新变量有值时以新变量为准。
export function priceCents(raw, fallbackCents) {
  // 按十进制字符串逐位换算，避免 1.005 * 100 这类浮点误差；第三位小数四舍五入。
  const match = /^(\d+)(?:\.(\d+))?$/.exec(String(raw ?? '').trim());
  if (!match) return fallbackCents;
  const fraction = Number((match[2] || '').padEnd(3, '0').slice(0, 3));
  const cents = Number(match[1]) * 100 + Math.round(fraction / 10);
  return Number.isSafeInteger(cents) ? cents : fallbackCents;
}

export function priceEnv(env, name, fallbackCents) {
  const modern = env[`${name}_YUAN`];
  if (modern !== undefined && String(modern).trim() !== '') return priceCents(modern, fallbackCents);
  const legacy = env[`${name}_CENTS`];
  if (legacy === undefined || String(legacy).trim() === '') return fallbackCents;
  const cents = Number(String(legacy).trim());
  return Number.isSafeInteger(cents) && cents >= 0 ? cents : fallbackCents;
}

// 解析「元」字符串为「分」。返回 { cents } 或 { error }；不静默回退默认价，
// 运营填错价格时应该看到错误，而不是悄悄按默认价收费。
export function parsePriceYuan(raw) {
  const text = String(raw ?? '').trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return { error: `不是合法的金额：${text || '（空）'}` };
  if (match[1].length > 14) return { error: `金额过大：${text}` };
  const fraction = Number((match[2] || '').padEnd(3, '0').slice(0, 3));
  const cents = Number(match[1]) * 100 + Math.round(fraction / 10);
  if (!Number.isSafeInteger(cents)) return { error: `金额过大：${text}` };
  return { cents };
}

// 与 priceEnv 相同的优先级（新变量 *_YUAN 优先于旧变量 *_CENTS），但变量有值却不合法时抛错。
// 未设置任何变量时才使用 fallbackCents。
export function priceEnvStrict(env, name, fallbackCents) {
  const modern = env[`${name}_YUAN`];
  if (modern !== undefined && String(modern).trim() !== '') {
    const parsed = parsePriceYuan(modern);
    if (parsed.error) throw new Error(`${name}_YUAN ${parsed.error}`);
    return parsed.cents;
  }
  const legacy = env[`${name}_CENTS`];
  if (legacy === undefined || String(legacy).trim() === '') return fallbackCents;
  const cents = Number(String(legacy).trim());
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error(`${name}_CENTS 不是合法的非负整数分：${String(legacy).trim()}`);
  return cents;
}
