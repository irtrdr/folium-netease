// types/webPackage.d.ts
// `virtual:folia-web-package` 的类型：tools/web.mjs 构建 web.mjs 时给的虚拟模块，内容是 mod.json 和全部语言表
// （zh-TW 由 zh-CN 生成）。

declare const webPackage: {
    manifest: {
        id: string;
        name: string;
        version: string;
        sources: Array<{ id: string; name: string | Record<string, string>; requires?: string[]; keepForMatching?: boolean }>;
        [field: string]: unknown;
    };
    locales: Record<string, Record<string, unknown>>;
};

export default webPackage;
