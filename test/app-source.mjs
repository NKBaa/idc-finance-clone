import { readFile } from 'node:fs/promises';

// 前端拆成了 app.js（页面与路由）和 ui.js（展示层辅助函数）。
// 有些用例把源码当普通脚本整段执行或按标记切片，这里提供拼接后的源码与语言函数替身。
const read = async (name) => readFile(new URL('../public/' + name, import.meta.url), 'utf8');
// 去掉 import 语句时按「import … from '…'; / import '…';」整句匹配，允许跨行书写；
// 只按单行正则删除会漏掉多行 import，被漏掉的语句会让后续用例莫名其妙地失败。
// 如果遇到既不是可识别的 import、又不是顶层 export 的 import 关键字，直接报错而不是悄悄放过。
const stripImports = (source) => source.replace(/^import\s+(?:[\s\S]*?\s+from\s+)?(['"])[^'"\n]+\1\s*;?[ \t]*\n?/gm, '');
// context.js 提供 session / brand 等共享状态，必须排在 app.js 之前。
const appSource = stripImports([(await read('ui.js')), (await read('catalog.js')), (await read('admin-nav.js')), (await read('context.js')), (await read('app.js'))].join('\n'))
  .replace(/^export (?=(?:const|let|function|async function))/gm, '');
if (/^import\b/m.test(appSource)) throw new Error('app-source.mjs 未能移除全部 import 语句，请检查 public/*.js 的 import 写法');
export { appSource };
export const i18nStubs = { language: () => 'zh', setLanguage() {}, t: (text) => String(text ?? '') };
