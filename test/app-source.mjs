import { readFile } from 'node:fs/promises';

// app.js 在浏览器里是 ES 模块；有些用例会把它当普通脚本整段执行，所以这里去掉 import 行，
// 并把它导入的界面语言函数作为替身提供出来（替身一律按中文原样返回）。
export const appSource = (await readFile(new URL('../public/app.js', import.meta.url), 'utf8')).replace(/^import [^\n]*\n/gm, '');
export const i18nStubs = { language: () => 'zh', setLanguage() {}, t: (text) => String(text ?? '') };
