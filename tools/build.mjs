#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { VENDOR_ENTRY, VENDOR_PLACEHOLDER, bundleEntry } from './bundle.mjs';
import {
    checkPinnedVersion, closureFiles, closureFingerprint, closureShape, dependencyClosure, locatePackage, packArchive, readSourcePackage,
} from './dependencies.mjs';
import { toTraditionalLocale } from './locales.mjs';
// tools/build.mjs
// 把音源目录（netease/）构建成 Folia 能加载的模组目录（dist/netease/）。取自 Folia 的 dev/sources/build.mjs 里构建一个
// 音源的那部分，产物布局与 Folia 自己的内置音源相同：mod.json、client.mjs、index.cjs、<worker>.cjs、deps.<指纹>.asar、
// locales/（zh-TW.json 由 zh-CN.json 生成）、README.md，最后写 build.json（产物的指纹与文件表，打包时核对）。
//
//   npm run build        构建 netease/ → dist/netease/

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE_DIR = path.join(ROOT, 'netease');
export const DEFAULT_OUT_ROOT = path.join(ROOT, 'dist');
export const BUILD_STAMP = 'build.json';

export { toTraditionalLocale };

const ENTRY_EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.mjs', '.cjs'];
const firstExisting = (base) => ENTRY_EXTENSIONS.map((extension) => `${base}${extension}`).find((file) => fs.existsSync(file)) ?? null;
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const log = (message) => console.log(`[build] ${message}`);

const listFilesUnder = (dir) => {
    const found = [];
    const walk = (relative) => {
        for (const entry of fs.readdirSync(path.join(dir, relative), { withFileTypes: true })) {
            const child = relative ? `${relative}/${entry.name}` : entry.name;
            if (entry.isDirectory()) walk(child);
            else if (entry.isFile()) found.push(child);
        }
    };
    walk('');
    return found.sort();
};

/*
 * 读并核对音源目录的 mod.json：Folium 2 的音源类模组；入口字段与源码目录对得上（有 client/ 就得写 "client.mjs"，
 * 有 main/ 就得写 "index.cjs"，有 locales/、assets/ 就得写同名目录），反过来写了的目录也得在。
 */
const readSourceManifest = (sourceDir, entries) => {
    const file = path.join(sourceDir, 'mod.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const problems = [];
    if (typeof raw.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(raw.id)) problems.push('mod.id 要是小写字母、数字和连字符');
    if (typeof raw.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(raw.version)) problems.push('mod.version 要写成 x.y.z');
    if (raw.folium !== 2) problems.push('mod.folium 必须是 2（音源模组只给 Folium 2）');
    if (!Array.isArray(raw.sources) || raw.sources.length === 0) problems.push('mod.sources 要列出这个模组提供的音源');
    const expect = (field, present, value) => {
        if (present && raw[field] !== value) problems.push(`有 ${field === 'main' ? 'main/' : `${field}/`} 目录，mod.${field} 要写成 "${value}"`);
        if (!present && raw[field] !== undefined && raw[field] !== null) problems.push(`mod.${field} 写了 "${raw[field]}"，源码目录里却没有对应的入口或目录`);
    };
    expect('client', Boolean(entries.client), 'client.mjs');
    expect('main', Boolean(entries.main), 'index.cjs');
    expect('locales', fs.existsSync(path.join(sourceDir, 'locales')), 'locales');
    expect('assets', fs.existsSync(path.join(sourceDir, 'assets')), 'assets');
    if (problems.length > 0) throw new Error(`${file}:\n  ${problems.join('\n  ')}`);
    return raw;
};

/** 语言表：原样带上，再由 zh-CN.json 生成 zh-TW.json；源码里手写 zh-TW.json 算错。 */
const localeOutputs = (sourceDir) => {
    const dir = path.join(sourceDir, 'locales');
    if (!fs.existsSync(dir)) return [];
    const names = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
    if (names.includes('zh-TW.json')) {
        throw new Error(`${path.join(dir, 'zh-TW.json')}：繁体由构建从 zh-CN.json 生成，不手写`);
    }
    if (!names.includes('zh-CN.json')) throw new Error(`${dir} 里要有 zh-CN.json（zh-TW.json 由它生成）`);
    const outputs = names.map((name) => ({ name: `locales/${name}`, data: fs.readFileSync(path.join(dir, name)) }));
    const simplified = JSON.parse(fs.readFileSync(path.join(dir, 'zh-CN.json'), 'utf8'));
    outputs.push({ name: 'locales/zh-TW.json', data: Buffer.from(`${JSON.stringify(toTraditionalLocale(simplified), null, 2)}\n`) });
    return outputs;
};

/** 一个音源目录的源码入口：client/index.*、main/index.*、package.json 的 folia.workers。 */
const sourceEntries = (sourceDir, workers) => ({
    client: firstExisting(path.join(sourceDir, 'client', 'index')),
    main: firstExisting(path.join(sourceDir, 'main', 'index')),
    workers: Object.entries(workers).map(([name, entry]) => ({ name, input: path.join(sourceDir, entry) })),
});

/** 产物写出：内容没变的不重写（mtime 不动），返回这次实际改了的文件。 */
const writeIfChanged = (file, data) => {
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (fs.existsSync(file) && fs.readFileSync(file).equals(buffer)) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, buffer);
    fs.renameSync(temporary, file);
    return true;
};

const readStamp = (outDir) => {
    try {
        return JSON.parse(fs.readFileSync(path.join(outDir, BUILD_STAMP), 'utf8'));
    } catch {
        return null;
    }
};

/*
 * 构建一个音源目录到 `outRoot/<目录名>/`。`cache`（watch 时跨次保留）记着依赖闭包的结构和归档名：
 * 结构没变就不重算内容指纹，也不重新打归档。返回的 `archive` 是 deps 归档的规模与这次花的时间（没有归档时是 null）：
 * `packed` 说这次是不是真打了（false 是沿用已有的同名归档），`closureMs` 是算闭包、文件表和指纹，`packMs` 是打包。
 * @returns {Promise<{ id: string, modId: string, outDir: string, fingerprint: string, changed: string[], warnings: string[],
 *   archive: { name: string, bytes: number, packages: number, files: number, packed: boolean, closureMs: number, packMs: number } | null }>}
 */
export const buildSource = async (sourceDir, { outRoot = DEFAULT_OUT_ROOT, cache = new Map() } = {}) => {
    const id = path.basename(sourceDir);
    const outDir = path.join(outRoot, id);
    const { specs, modes, workers } = readSourcePackage(sourceDir);
    const entries = sourceEntries(sourceDir, workers);
    const manifest = readSourceManifest(sourceDir, entries);
    if (!entries.client) throw new Error(`${sourceDir}: 音源模组要有 client/index.ts（音源只由 client 注册）`);

    for (const [name, spec] of specs) {
        const dir = locatePackage(name, spec, sourceDir);
        if (dir) checkPinnedVersion(name, spec, dir);
        else if (modes.get(name) !== 'native') throw new Error(`${name}: 没有装（从 ${sourceDir} 往上找不到 node_modules/${name}）`);
    }

    const outputs = [];
    const asarRoots = [...modes].filter(([, mode]) => mode === 'asar').map(([name]) => name);
    let asarName = null;
    let archive = null;
    if (asarRoots.length > 0) {
        if (!entries.main && entries.workers.length === 0) throw new Error(`${sourceDir}: 声明了 asar 依赖（${asarRoots.join('、')}），却没有 main 入口或 worker`);
        const closureStartedAt = performance.now();
        const closure = dependencyClosure(asarRoots, specs, sourceDir);
        const shape = closureShape(closure);
        const known = cache.get(id);
        let fileCount = known?.files ?? 0;
        let packMs = 0;
        let packed = false;
        if (known?.shape === shape && fs.existsSync(path.join(outDir, known.asarName))) {
            asarName = known.asarName;
        } else {
            const files = closureFiles(closure);
            fileCount = files.length;
            asarName = `deps.${closureFingerprint(files)}.asar`;
            if (!fs.existsSync(path.join(outDir, asarName))) {
                fs.mkdirSync(outDir, { recursive: true });
                const temporary = path.join(outDir, `.${asarName}.${process.pid}.tmp`);
                const packStartedAt = performance.now();
                await packArchive(files, temporary);
                fs.renameSync(temporary, path.join(outDir, asarName));
                packMs = Math.round(performance.now() - packStartedAt);
                packed = true;
            }
            cache.set(id, { shape, asarName, files: fileCount });
        }
        const bytes = fs.statSync(path.join(outDir, asarName)).size;
        const closureMs = Math.round(performance.now() - closureStartedAt) - packMs;
        archive = { name: asarName, bytes, packages: closure.size, files: fileCount, packed, closureMs, packMs };
        if (packed) {
            log(`${id}: ${asarName}（${closure.size} 个包、${fileCount} 个文件、${(bytes / 1048576).toFixed(1)} MB，闭包 ${closureMs} ms、打包 ${packMs} ms）`);
        }
    }

    const warnings = [];
    const vendorSpecifiers = new Set();
    const context = { sourceDir, specs, modes, asarName, vendorSpecifiers };
    const bundle = async (input, kind, name) => {
        const result = await bundleEntry({ input, kind, context });
        warnings.push(...result.warnings.map((warning) => `${name}: ${warning}`));
        outputs.push({ name, data: Buffer.from(result.code) });
    };
    // main 与 worker 先打：它们用到的 vendor 说明符收齐了才打 vendor 文件。
    if (entries.main) await bundle(entries.main, 'main', 'index.cjs');
    for (const worker of entries.workers) await bundle(worker.input, 'worker', `${worker.name}.cjs`);
    if (vendorSpecifiers.size > 0) {
        // vendor 文件按内容指纹起名，再把 main 与 worker 里的占位换成它（bundle.mjs 的 VENDOR_PLACEHOLDER）。
        const result = await bundleEntry({ input: VENDOR_ENTRY, kind: 'vendor', context });
        warnings.push(...result.warnings.map((warning) => `vendor: ${warning}`));
        const vendorName = `vendor.${sha256(result.code).slice(0, 16)}.mjs`;
        const placeholder = JSON.stringify(VENDOR_PLACEHOLDER);
        for (const output of outputs) output.data = Buffer.from(output.data.toString('utf8').split(placeholder).join(JSON.stringify(`./${vendorName}`)));
        outputs.push({ name: vendorName, data: Buffer.from(result.code) });
    }
    await bundle(entries.client, 'client', 'client.mjs');

    outputs.push(...localeOutputs(sourceDir));
    const assets = path.join(sourceDir, 'assets');
    if (fs.existsSync(assets)) {
        outputs.push(...listFilesUnder(assets).map((name) => ({ name: `assets/${name}`, data: fs.readFileSync(path.join(assets, name)) })));
    }
    if (fs.existsSync(path.join(sourceDir, 'README.md'))) outputs.push({ name: 'README.md', data: fs.readFileSync(path.join(sourceDir, 'README.md')) });
    outputs.push({ name: 'mod.json', data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) });

    // 写出：先所有产物，再删上次有、这次没有的（删不掉的是开着的旧归档，下次再删），最后写 build.json。
    const changed = outputs.filter((output) => writeIfChanged(path.join(outDir, ...output.name.split('/')), output.data)).map((output) => output.name);
    const files = [...outputs.map((output) => output.name), ...(asarName ? [asarName] : [])].sort();
    const previous = readStamp(outDir);
    const stale = [...new Set([...(previous?.files ?? []), ...fs.readdirSync(outDir).filter((name) => /^(deps\.[0-9a-f]+\.asar|vendor\.[0-9a-f]+\.mjs)$/.test(name))])]
        .filter((name) => !files.includes(name));
    for (const name of stale) {
        try {
            fs.rmSync(path.join(outDir, ...name.split('/')), { force: true });
        } catch (error) {
            log(`${id}: 旧文件 ${name} 还删不掉（多半是开着的应用还读着它），下次构建再删：${error.code ?? error.message}`);
        }
    }
    const hash = crypto.createHash('sha256');
    for (const output of [...outputs].sort((a, b) => (a.name < b.name ? -1 : 1))) hash.update(`${output.name}\0${sha256(output.data)}\n`);
    if (asarName) hash.update(`${asarName}\n`);
    const fingerprint = hash.digest('hex').slice(0, 16);
    const stamp = { fingerprint, modId: manifest.id, source: path.relative(ROOT, sourceDir).split(path.sep).join('/'), files };
    if (previous?.fingerprint !== fingerprint || JSON.stringify(previous?.files) !== JSON.stringify(files)) {
        writeIfChanged(path.join(outDir, BUILD_STAMP), `${JSON.stringify(stamp, null, 2)}\n`);
    }
    return { id, modId: manifest.id, outDir, fingerprint, changed: previous?.fingerprint === fingerprint ? [] : changed, warnings, archive };
};

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
    try {
        const result = await buildSource(SOURCE_DIR);
        for (const warning of result.warnings) log(`警告 ${warning}`);
        log(`${result.modId} → ${path.relative(ROOT, result.outDir)}（指纹 ${result.fingerprint}${result.changed.length ? `，改了 ${result.changed.length} 个文件` : '，没有变化'}）`);
    } catch (error) {
        console.error(`[build] ${error instanceof Error ? error.message : error}`);
        process.exitCode = 1;
    }
}
