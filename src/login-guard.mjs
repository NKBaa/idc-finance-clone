// 按登录标识统计密码错误次数，达到阈值后临时拒绝该标识的密码登录。
// 计数只保存在内存中：服务重启即清空，避免用户被长期锁死。
const MINUTE = 60000;

// 策略来自后台「身份验证与安全」，loginMaxFailures 为 0 表示不锁定。
export function loginPolicy(settings) {
  const failures = Number(settings?.loginMaxFailures);
  const windowMinutes = Number(settings?.loginWindowMinutes);
  const lockMinutes = Number(settings?.loginLockMinutes);
  return {
    maxFailures: Number.isFinite(failures) && failures > 0 ? Math.min(1000, Math.trunc(failures)) : 0,
    windowMs: (Number.isFinite(windowMinutes) && windowMinutes >= 1 ? Math.min(1440, windowMinutes) : 15) * MINUTE,
    lockMs: (Number.isFinite(lockMinutes) && lockMinutes >= 1 ? Math.min(10080, lockMinutes) : 10) * MINUTE,
  };
}

export function createLoginGuard({ now = Date.now, maxEntries = 10000 } = {}) {
  const entries = new Map();

  function current(key, policy, time) {
    const entry = entries.get(key);
    if (!entry) return null;
    if (time >= entry.lockedUntil && time - entry.firstAt >= policy.windowMs) {
      entries.delete(key);
      return null;
    }
    return entry;
  }

  return {
    // 返回剩余锁定秒数；未锁定或策略关闭时返回 0。
    lockedFor(key, policy, time = now()) {
      if (!policy.maxFailures) return 0;
      const entry = current(key, policy, time);
      return entry && time < entry.lockedUntil ? Math.ceil((entry.lockedUntil - time) / 1000) : 0;
    },
    // 记录一次密码错误；本次错误触发锁定时返回锁定截止时间戳，否则返回 0。
    recordFailure(key, policy, time = now()) {
      let entry = current(key, policy, time);
      if (!entry) {
        if (entries.size >= maxEntries) {
          for (const [name, item] of entries) if (current(name, policy, time) !== item) entries.delete(name);
          if (entries.size >= maxEntries) entries.delete(entries.keys().next().value);
        }
        entry = { count: 0, firstAt: time, lockedUntil: 0 };
        entries.set(key, entry);
      }
      entry.count += 1;
      if (policy.maxFailures && entry.count >= policy.maxFailures) {
        entry.lockedUntil = time + policy.lockMs;
        // 锁定结束后从新的统计窗口重新计数，避免用户解锁后再输错一次就被立刻锁住。
        entry.count = 0;
        entry.firstAt = entry.lockedUntil;
        return entry.lockedUntil;
      }
      return 0;
    },
    reset(key) {
      entries.delete(key);
    },
  };
}
