import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { mailbox } from './email.mjs';
import { asUser, log, now, verifyPassword } from './store.mjs';

const MINUTE = 60_000;
const codeHash = value => createHash('sha256').update(value).digest();
const error = (status, code, message) => Object.assign(new Error(message), { status, code });

export function createEmailVerifier(service) {
  const challenges = new Map();
  let budget = { until: 0, count: 0 };
  function currentPassword(user, value) {
    if (typeof value !== 'string' || value.length < 1 || value.length > 128 || !verifyPassword(value, user.passwordHash)) {
      throw error(403, 'CURRENT_PASSWORD_INVALID', '当前密码不正确');
    }
  }
  function available(email, db, userId) {
    if (db.users.some(row => row.id !== userId && row.email?.toLowerCase() === email)) throw error(409, 'EMAIL_IN_USE', '该邮箱已绑定其他账户');
  }
  return {
    async request(ctx) {
      if (!service.configured) throw error(503, 'SMTP_NOT_CONFIGURED', '邮件服务尚未配置');
      const email = mailbox(ctx.body.email);
      if (!email) throw error(400, 'INVALID_INPUT', '请填写单个有效邮箱');
      const time = Date.now();
      for (const [id, item] of challenges) if (item.until <= time) challenges.delete(id);
      if (challenges.get(ctx.user.id)?.resendAt > time) throw error(429, 'EMAIL_CODE_COOLDOWN', '请等待 60 秒后再获取验证码');
      if (budget.until <= time) budget = { until: time + MINUTE, count: 0 };
      if (budget.count >= 20) throw error(429, 'EMAIL_CODE_COOLDOWN', '验证码发送繁忙，请稍后重试');
      currentPassword(ctx.user, ctx.body.currentPassword);
      available(email, ctx.db, ctx.user.id);
      budget.count++;
      const code = String(randomInt(1_000_000)).padStart(6, '0');
      const challenge = { email, previous: ctx.user.email, passwordHash: ctx.user.passwordHash, session: ctx.session, digest: codeHash(code), until: time + 10 * MINUTE, resendAt: time + MINUTE, attempts: 0, ready: false };
      challenges.set(ctx.user.id, challenge);
      // 验证码邮件按账户记录的界面语言发送。
      const en = ctx.user.language === 'en';
      try { await service.send(en
        ? { to: email, subject: 'IDC Console · Email verification code', text: `Your verification code is ${code}. It expires in 10 minutes.` }
        : { to: email, subject: 'IDC 控制台 · 邮箱验证码', text: `验证码为 ${code}，10 分钟内有效。` }); }
      catch { throw error(502, 'EMAIL_SEND_FAILED', '验证码发送失败，请稍后重试'); }
      challenge.ready = true;
      return { resendAfter: 60 };
    },
    confirm(ctx) {
      const { email, code } = ctx.body;
      const challenge = challenges.get(ctx.user.id);
      if (!challenge?.ready || challenge.session !== ctx.session || challenge.previous !== ctx.user.email || challenge.passwordHash !== ctx.user.passwordHash || challenge.until <= Date.now() || challenge.email !== mailbox(email) || challenge.attempts >= 5) {
        throw error(400, 'EMAIL_CODE_INVALID', '请为当前邮箱重新获取验证码');
      }
      challenge.attempts++;
      if (typeof code !== 'string' || !/^\d{6}$/.test(code) || !timingSafeEqual(challenge.digest, codeHash(code))) throw error(400, 'EMAIL_CODE_INVALID', '验证码错误或已失效');
      const result = ctx.write(db => {
        const user = db.users.find(row => row.id === ctx.user.id);
        available(challenge.email, db, user.id);
        user.email = challenge.email;
        user.emailVerifiedAt = now();
        log(db, user, '验证账户邮箱');
        return asUser(user);
      });
      challenge.ready = false;
      return result;
    },
    currentPassword
  };
}
