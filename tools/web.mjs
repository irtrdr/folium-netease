#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bundleEntry } from './bundle.mjs';
import { readSourcePackage } from './dependencies.mjs';
import { toTraditionalLocale } from './locales.mjs';
// tools/web.mjs
// 构建网页版模块 dist/web/web.mjs：netease/web/index.ts 连同 core、清单和语言表打成一个浏览器里能 import 的 ES 模块。
// Folia 的网页版不跑模组，从部署者配置的地址 import 它（“外部网页音源模块”接口，版本 1，见 netease/web/index.ts）。
// 依赖规则和桌面版的 client 一样（tools/bundle.mjs）：不能有 Node 内置模块，不能带宿主注入的库。
//
//   npm run build:web    → dist/web/web.mjs

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_DIR = path.join(ROOT, 'netease');
export const WEB_OUT = path.join(ROOT, 'dist', 'web', 'web.mjs');

const VIRTUAL_ID = 'virtual:folia-web-package';
const RESOLVED_ID = '\0folia-web-package';

/** 清单与语言表（zh-TW 由 zh-CN 生成，和桌面包同一条转换）。 */
export const readWebPackage = (sourceDir = SOURCE_DIR) => {
    const manifest = JSON.parse(fs.readFileSync(path.join(sourceDir, 'mod.json'), 'utf8'));
    const dir = path.join(sourceDir, 'locales');
    const locales = {};
    for (const name of fs.readdirSync(dir).filter((file) => file.endsWith('.json')).sort()) {
        locales[name.slice(0, -'.json'.length)] = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    }
    if (!locales['zh-CN']) throw new Error(`${dir} 里要有 zh-CN.json（zh-TW 由它生成）`);
    locales['zh-TW'] = toTraditionalLocale(locales['zh-CN']);
    return { manifest, locales };
};

const webPackagePlugin = (webPackage) => ({
    name: 'folia-web-package',
    resolveId: (specifier) => (specifier === VIRTUAL_ID ? RESOLVED_ID : null),
    load: (id) => (id === RESOLVED_ID ? `export default ${JSON.stringify(webPackage)};` : null),
});

/** 构建 web.mjs，交回它的路径与大小。 */
export const buildWeb = async ({ sourceDir = SOURCE_DIR, out = WEB_OUT } = {}) => {
    const { specs, modes } = readSourcePackage(sourceDir);
    const webPackage = readWebPackage(sourceDir);
    const context = { sourceDir, specs, modes, asarName: null, vendorSpecifiers: new Set() };
    const result = await bundleEntry({
        input: path.join(sourceDir, 'web', 'index.ts'),
        kind: 'client',
        context,
        plugins: [webPackagePlugin(webPackage)],
    });
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, result.code);
    return { out, bytes: Buffer.byteLength(result.code), warnings: result.warnings, version: webPackage.manifest.version };
};

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
    try {
        const result = await buildWeb();
        for (const warning of result.warnings) console.log(`[web] 警告 ${warning}`);
        console.log(`[web] ${path.relative(ROOT, result.out)}（${(result.bytes / 1024).toFixed(1)} KB，版本 ${result.version}）`);
    } catch (error) {
        console.error(`[web] ${error instanceof Error ? error.message : error}`);
        process.exitCode = 1;
    }
}
