export function proratedAddonCents(monthlyCents, expiresAt, now = Date.now()) {
  if (monthlyCents <= 0) return 0;
  const remaining = Date.parse(expiresAt) - now;
  const ratio = Math.min(1, Math.max(0.05, remaining / (30 * 86400000)));
  return Math.max(1, Math.round(monthlyCents * ratio));
}

// System disks grow in whole GB. Round the entire increment once, in cents.
export function systemDiskQuote(unitPer100GB, deltaGB, expiresAt, now = Date.now()) {
  if (!Number.isSafeInteger(unitPer100GB) || unitPer100GB <= 0
    || !Number.isSafeInteger(deltaGB) || deltaGB <= 0 || !Number.isSafeInteger(unitPer100GB * deltaGB)) return null;
  const cost = Math.max(1, Math.round(unitPer100GB * deltaGB / 100));
  if (expiresAt === '') return { chargedCents: cost, monthlyDelta: 0 };
  if (!(Date.parse(expiresAt) > now)) return null;
  return { chargedCents: proratedAddonCents(cost, expiresAt, now), monthlyDelta: cost };
}
