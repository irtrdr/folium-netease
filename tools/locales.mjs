import { toTaiwanTraditional } from './localeTextRewrite.mjs';
// tools/locales.mjs
// 音源模组语言表的繁体：由 zh-CN.json 生成 zh-TW.json，只换字符串值，键与结构原样。转换取自 Folia 自己的繁中
// （localeTextRewrite.mjs 的 toTaiwanTraditional），桌面包和 web.mjs 都用它。

/** 一份简体语言表（解析过的 JSON）→ 繁体。 */
export const toTraditionalLocale = (value) => {
    if (typeof value === 'string') return toTaiwanTraditional(value);
    if (Array.isArray(value)) return value.map(toTraditionalLocale);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, toTraditionalLocale(child)]));
    return value;
};
