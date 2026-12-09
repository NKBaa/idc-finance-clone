// 纯翻译逻辑，不依赖浏览器，便于测试。
const CJK = /[\u3400-\u9fff]/;

// dict：整段中文 → 英文；patterns：[正则, 替换文本]，用于带变量的文案。
// 替换文本也可以是函数：(整句, translate, ...捕获组) => 英文，用于需要先翻译捕获到的字段名或标签的场景。
export function createTranslator({ dict = {}, patterns = [] } = {}) {
  // 函数形式的替换在调用时才查找 translate，这样能在词条里引用同一个翻译器。
  let translator;
  const rules = patterns.map(([expression, replacement]) => {
    if (typeof replacement !== 'function') return [expression, replacement];
    return [expression, (match, ...groups) => replacement(match, text => translator(text), ...groups)];
  });
  translator = function translate(text) {
    const raw = String(text ?? '');
    if (!CJK.test(raw)) return raw;
    const key = raw.trim();
    if (!key) return raw;
    let output = dict[key];
    if (output === undefined) {
      output = null;
      for (const [expression, replacement] of rules) {
        if (expression.test(key)) { output = key.replace(expression, replacement); break; }
      }
      if (output === null) return raw;
    }
    // 只替换去掉首尾空白后的部分，保留原有空白；用函数形式避免把译文中的 $ 当作替换符。
    return raw === key ? output : raw.replace(key, () => output);
  };
  return translator;
}
