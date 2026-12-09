import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { session, setSession, clearSession, brand, isAdmin } from '../public/context.js';

test('session state is only changed through setSession and clearSession', async () => {
  // 直接给导入的绑定赋值在 ES 模块里会抛错；这里确认唯一的修改入口行为正确。
  assert.deepEqual(session, { user: null, csrf: null, branding: null, authOptions: null });
  const first = setSession({ user: { id: 1, role: 'customer' }, csrf: 'a', branding: { siteName: 'A' }, authOptions: { x: 1 } });
  assert.equal(first, session, 'setSession returns the live session');
  assert.equal(brand().siteName, 'A');
  assert.equal(isAdmin(session.user), false);
  // 再次登录：没有返回 branding / authOptions 时沿用旧值。
  setSession({ user: { id: 2, role: 'admin' }, csrf: 'b' });
  assert.equal(session.branding.siteName, 'A');
  assert.equal(session.authOptions.x, 1);
  assert.equal(isAdmin(session.user), true);
  // 退出：清掉用户和令牌，保留品牌与登录选项。
  clearSession();
  assert.deepEqual(session, { user: null, csrf: null, branding: { siteName: 'A' }, authOptions: { x: 1 } });
  assert.equal(brand().siteName, 'A');
});

test('app.js no longer assigns the session binding and no page owns session state', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const context = await readFile(new URL('../public/context.js', import.meta.url), 'utf8');
  assert.match(app, /import \{[^}]*\bsession\b[^}]*\} from '\.\/context\.js';/);
  assert.doesNotMatch(app, /(^|[^\w.])session = /m, 'session must only be replaced via setSession/clearSession in context.js');
  assert.doesNotMatch(app, /^let session\b|^const session\b/m);
  assert.doesNotMatch(app, /^const defaultBranding\b/m, 'defaultBranding lives in context.js');
  for (const name of ['export let session', 'export function setSession', 'export function clearSession', 'export const brand', 'export const isAdmin', 'export const defaultBranding']) {
    assert.ok(context.includes(name), `context.js must export ${name}`);
  }
});
