import crypto from 'node:crypto';
import { now } from './store.mjs';

const text = (value, fallback = '') => value === undefined || value === null ? fallback : String(value).trim();
const integer = (value, fallback) => Number.isInteger(Number(value)) ? Number(value) : fallback;

export function normalizeCoupon(input = {}, existing = null) {
  const code = text(input.code ?? existing?.code).toUpperCase();
  if (!/^[A-Z0-9]{4,32}$/.test(code)) throw new Error('优惠码需为 4-32 位大写字母或数字');
  const discountType = text(input.discountType ?? existing?.discountType, 'percent');
  if (!['percent', 'fixed'].includes(discountType)) throw new Error('优惠类型无效');
  const discountValue = integer(input.discountValue ?? existing?.discountValue, 0);
  if (discountType === 'percent' && (discountValue < 1 || discountValue > 100)) throw new Error('折扣比例需为 1-100');
  if (discountType === 'fixed' && discountValue < 1) throw new Error('立减金额需大于 0');
  return {
    id: existing?.id || crypto.randomUUID(),
    code,
    discountType,
    discountValue,
    minAmount: Math.max(0, integer(input.minAmount ?? existing?.minAmount, 0)),
    validFrom: text(input.validFrom ?? existing?.validFrom),
    validUntil: text(input.validUntil ?? existing?.validUntil),
    maxUses: input.maxUses === null || input.maxUses === '' ? null : Math.max(1, integer(input.maxUses ?? existing?.maxUses, 1)),
    usedCount: existing?.usedCount || 0,
    enabled: input.enabled === undefined ? existing?.enabled !== false : input.enabled === true,
    createdAt: existing?.createdAt || now(),
    updatedAt: now(),
  };
}

export function couponAvailable(coupon, { amount, nowTime = Date.now() } = {}) {
  if (!coupon?.enabled) return false;
  if (coupon.maxUses !== null && coupon.usedCount >= coupon.maxUses) return false;
  if (coupon.validFrom && Date.parse(coupon.validFrom) > nowTime) return false;
  if (coupon.validUntil && Date.parse(coupon.validUntil) < nowTime) return false;
  return Number(amount || 0) >= Number(coupon.minAmount || 0);
}
