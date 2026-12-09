// 供直接读前端源码的用例使用：把入口和页面模块按执行顺序拼成一份连续源码。
// 页面已按领域拆在 public/app-*.js 里，只读 public/app.js 会漏掉全部实现。
import { readFile } from 'node:fs/promises';
const root = new URL('../public/', import.meta.url);
export const pageFiles = ['app-core.js', 'app-home.js', 'app-customer.js', 'app-admin.js', 'app-router.js'];
export const pageSource = (await Promise.all(pageFiles.map(file => readFile(new URL(file, root), 'utf8')))).join('\n');
export const appSource = pageSource;
