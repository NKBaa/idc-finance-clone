import { readFile } from 'node:fs/promises';

// 前端拆成了 app.js（页面与路由）和 ui.js（展示层辅助函数）。
// 有些用例把源码当普通脚本整段执行或按标记切片，这里提供拼接后的源码与语言函数替身。
const read = async (name) => readFile(new URL('../public/' + name, import.meta.url), 'utf8');
export const appSource = [(await read('ui.js')), (await read('catalog.js')), (await read('admin-nav.js')), (await read('app.js'))].join('\n').replace(/^import [^\n]*\n/gm, '').replace(/^export (?=(?:const|let|function|async function))/gm, '');
export const i18nStubs = { language: () => 'zh', setLanguage() {}, t: (text) => String(text ?? '') };
