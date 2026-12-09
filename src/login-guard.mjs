// 密码登录防滥用，用两把锁配合：
// 1. 「账号 + 来源 IP」：同一来源连续输错才会锁定该账号，别人知道账号也无法从别的 IP 把对方锁住；
//    换 IP 后账号重新计数，正常的用户仍受保护。
// 2. 「来源 IP」：不管账号对不对，同一来源在窗口内错误达到上限后锁定该来源的密码登录，
//    防止分布式或轮换账号的猜测。
// 计数只保存在内存中：服务重启即清空，避免用户被长期锁死。
const MINUTE = 60000;
export const DEFAULT_LOGIN_IP_FAILURES = 20;

// 策略来自后台「身份验证与安全」，loginMaxFailures / loginIpMaxFailures 为 0 表示对应的锁不启用。
export function loginPolicy(settings) {
  const failures = Number(settings?.loginMaxFailures);
  const ipFailures = Number(settings?.loginIpMaxFailures);
  const windowMinutes = Number(settings?.loginWindowMinutes);
  const lockMinutes = Number(settings?.loginLockMinutes);
  return {
    maxFailures: Number.isFinite(failures) && failures > 0 ? Math.min(1000, Math.trunc(failures)) : 0,
    maxIpFailures: Number.isFinite(ipFailures) && ipFailures > 0 ? Math.min(10000, Math.trunc(ipFailures)) : 0,
    windowMs: (Number.isFinite(windowMinutes) && windowMinutes >= 1 ? Math.min(1440, windowMinutes) : 15) * MINUTE,
    lockMs: (Number.isFinite(lockMinutes) && lockMinutes >= 1 ? Math.min(10080, lockMinutes) : 10) * MINUTE,
  };
}

export function createLoginGuard({ now = Date.now, maxEntries = 20000 } = {}) {
  const entries = new Map();
  const accountKey = (key, ip) => `${key}\n${ip || ''}`;
  const ipKey = ip => `ip:${ip || ''}`;

  function current(key, policy, time) {
    const entry = entries.get(key);
    if (!entry) return null;
    if (time >= entry.lockedUntil && time - entry.firstAt >= policy.windowMs) {
      entries.delete(key);
      return null;
    }
    return entry;
  }
  function evict(policy, time) {
    if (entries.size < maxEntries) return;
    for (const [name, item] of entries) if (current(name, policy, time) !== item) entries.delete(name);
    if (entries.size >= maxEntries) entries.delete(entries.keys().next().value);
  }
  function bump(key, policy, time, limit) {
    let entry = current(key, policy, time);
    if (!entry) {
      evict(policy, time);
      entry = { count: 0, firstAt: time, lockedUntil: 0 };
      entries.set(key, entry);
    }
    entry.count += 1;
    if (limit && entry.count >= limit) {
      entry.lockedUntil = time + policy.lockMs;
      // 锁定结束后从新的统计窗口重新计数，避免用户解锁后再输错一次就被立刻锁住。
      entry.count = 0;
      entry.firstAt = entry.lockedUntil;
      return entry.lockedUntil;
    }
    return 0;
  }

  return {
    // 返回剩余锁定秒数；未锁定或策略关闭时返回 0。账号锁和来源锁任一命中即视为锁定。
    lockedFor(key, policy, ip = '', time = now()) {
      if (!policy.maxFailures && !policy.maxIpFailures) return 0;
      const remaining = k => {
        const entry = current(k, policy, time);
        return entry && time < entry.lockedUntil ? Math.ceil((entry.lockedUntil - time) / 1000) : 0;
      };
      return Math.max(policy.maxFailures ? remaining(accountKey(key, ip)) : 0, policy.maxIpFailures ? remaining(ipKey(ip)) : 0);
    },
    // 记录一次密码错误；本次错误触发账号锁时返回 { account, ip } 中的锁定截止时间戳（未触发为 0）。
    recordFailure(key, policy, ip = '', time = now()) {
      const account = policy.maxFailures ? bump(accountKey(key, ip), policy, time, policy.maxFailures) : 0;
      const source = policy.maxIpFailures ? bump(ipKey(ip), policy, time, policy.maxIpFailures) : 0;
      return { account, ip: source };
    },
    reset(key, ip = '') {
      entries.delete(accountKey(key, ip));
    },
  };
}