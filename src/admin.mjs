import { mailbox } from './email.mjs';
import { loginEmailEnabled } from './login-email-verification.mjs';
import { openApplicationStore } from './db/state-store.mjs';
import { addUser, INITIAL_ADMIN_USERNAME, normalizeUsername } from './store.mjs';

const email = process.argv[2]?.trim().toLowerCase();
const password = process.env.IDC_ADMIN_PASSWORD;
const username = process.argv[3] === undefined ? undefined : normalizeUsername(process.argv[3]);
if (username === null || username === INITIAL_ADMIN_USERNAME) {
  console.error('用户名应为 3–32 个英文字母、数字、下划线、点或连字符，以字母或数字开头。admin 为保留账号。');
  process.exit(1);
}
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !password || password.length < 12 || password.length > 128) {
  console.error('用法需提供管理员邮箱及 12–128 字符的 IDC_ADMIN_PASSWORD 环境变量。');
  process.exit(1);
}
const store = await openApplicationStore();
try {
  store.write(db => {
    if (loginEmailEnabled(db) && !mailbox(email)) throw new Error('全站登录邮箱验证已开启，请提供有效的管理员邮箱');
    if (db.users.some(user => user.email === email)) throw new Error('邮箱已存在');
    if (username && db.users.some(user => user.username === username)) throw new Error('用户名已被使用');
    addUser(db, { email, username, password, name: '平台管理员', role: 'admin' });
  });
} finally {
  await store.close();
}
console.log('管理员已创建。');
