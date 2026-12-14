import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { mailbox } from './email.mjs';
import { secret } from './store.mjs';

const TTL = 10 * 60_000;
const COOLDOWN = 60_000;
const MAX_ATTEMPTS = 5;
const digest = value => createHash('sha256').update(value).digest();
const error = (status, code, message) => Object.assign(new Error(message), { status, code });
const expired = () => error(400, 'LOGIN_EMAIL_CODE_EXPIRED', '验证码已失效，请重新输入密码获取');
export const loginEmailEnabled = db => db.loginEmailVerification === true;

function matchingUser(db, challenge) {
  if (challenge.cancelled || !loginEmailEnabled(db)) return;
  const user = db.users.find(row => row.id === challenge.userId);
  if (user && !user.disabled && user.role === challenge.role && user.passwordHash === challenge.passwordHash && user.email === challenge.email &&
      user.username === challenge.username && user.emailVerifiedAt === challenge.emailVerifiedAt) return user;
}

function mask(address) {
  const [local, domain] = address.split('@');
  return `${local[0]}***@${domain}`;
}

export function createLoginEmailVerifier(service) {
  const challenges = new Map();
  let budget = { until: 0, count: 0 };
  return {
    async issue(user, ip, read) {
      const to = mailbox(user.email);
      if (!to) throw error(403, 'LOGIN_EMAIL_REQUIRED', '账户缺少有效邮箱，请联系管理员');
      if (!service.configured) throw error(503, 'SMTP_NOT_CONFIGURED', '验证码邮件服务不可用，请联系管理员');
      const time = Date.now();
      for (const [userId, challenge] of challenges) {
        if (!challenge.sending && Math.max(challenge.expiresAt, challenge.resendAt) <= time) challenges.delete(userId);
      }
      const previous = challenges.get(user.id);
      if (previous?.sending || previous?.resendAt > time) {
        const seconds = Math.max(1, Math.ceil((previous.resendAt - time) / 1000));
        throw error(429, 'LOGIN_EMAIL_CODE_COOLDOWN', `请在 ${seconds} 秒后重新获取验证码`);
      }
      if (budget.until <= time) budget = { until: time + COOLDOWN, count: 0 };
      if (budget.count >= 20) throw error(429, 'LOGIN_EMAIL_CODE_COOLDOWN', '验证码发送繁忙，请稍后重试');
      budget.count++;
      const code = String(randomInt(1_000_000)).padStart(6, '0');
      const challenge = {
        id: secret(), userId: user.id, email: user.email, username: user.username,
        passwordHash: user.passwordHash, role: user.role, emailVerifiedAt: user.emailVerifiedAt, ip,
        digest: digest(code), attempts: 0, expiresAt: 0, resendAt: time + COOLDOWN, sending: true
      };
      challenges.set(user.id, challenge);
      try {
        // 登录验证码按账户记录的界面语言发送。
        await service.send(user.language === 'en'
          ? { to, subject: 'IDC Console · Sign-in verification code', text: `Your sign-in code is ${code}. It expires in 10 minutes. If you did not try to sign in, you can ignore this email.` }
          : { to, subject: 'IDC 控制台 · 登录验证码', text: `你的登录验证码是 ${code}，10 分钟内有效。如非本人操作，请忽略此邮件。` });
      } catch {
        throw error(502, 'LOGIN_EMAIL_SEND_FAILED', '登录验证码发送失败，请稍后重试');
      } finally {
        challenge.sending = false;
      }
      if (challenges.get(user.id) !== challenge || !matchingUser(read(), challenge)) throw expired();
      challenge.expiresAt = Date.now() + TTL;
      return { requiresEmailVerification: true, challengeId: challenge.id, maskedEmail: mask(to), expiresIn: TTL / 1000 };
    },
    confirm(id, code, ip, db) {
      if (!loginEmailEnabled(db) || typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw expired();
      const challenge = [...challenges.values()].find(item => item.id === id);
      if (!challenge || challenge.sending || challenge.ip !== ip || challenge.expiresAt <= Date.now()) throw expired();
      const user = matchingUser(db, challenge);
      if (!user) {
        challenge.expiresAt = 0;
        throw expired();
      }
      challenge.attempts++;
      if (typeof code === 'string' && /^\d{6}$/.test(code) && timingSafeEqual(challenge.digest, digest(code))) {
        challenge.expiresAt = 0;
        return user;
      }
      if (challenge.attempts >= MAX_ATTEMPTS) {
        challenge.expiresAt = 0;
        throw expired();
      }
      throw error(400, 'LOGIN_EMAIL_CODE_INVALID', '验证码错误，请核对后重试');
    },
    clearForUser(id) {
      const challenge = challenges.get(id);
      if (challenge) Object.assign(challenge, { cancelled: true, expiresAt: 0 });
    },
    clear() { challenges.clear(); }
  };
}
