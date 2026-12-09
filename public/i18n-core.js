// 纯翻译逻辑，不依赖浏览器，便于测试。
const CJK = /[\u3400-\u9fff]/;

// dict：整段中文 → 英文；patterns：[正则, 替换文本]，用于带变量的文案。
export function createTranslator({ dict = {}, patterns = [] } = {}) {
  return function translate(text) {
    const raw = String(text ?? '');
    if (!CJK.test(raw)) return raw;
    const key = raw.trim();
    if (!key) return raw;
    let output = dict[key];
    if (output === undefined) {
      output = null;
      for (const [expression, replacement] of patterns) {
        if (expression.test(key)) { output = key.replace(expression, replacement); break; }
      }
      if (output === null) return raw;
    }
    // 只替换去掉首尾空白后的部分，保留原有空白；用函数形式避免把译文中的 $ 当作替换符。
    return raw === key ? output : raw.replace(key, () => output);
  };
}
