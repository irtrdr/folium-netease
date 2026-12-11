#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { zipSync } from 'fflate';
import { BUILD_STAMP } from './build.mjs';
// tools/pack.mjs
// 把构建好的 dist/netease/ 打成 Folia「从 zip 安装」能装的包：dist-packs/<模组 id>-<版本>.zip（folium-netease-<版本>.zip）（Awesome-Folia 从 GitHub Release
// 直装也认这个名字）。包里是一个 <模组 id>/ 目录，构建产物原样，不带 build.json。不签名：Folia 只在安装包不带网易云时
// 让这样的包经用户确认接管 `netease` 这个短 id（mod.json 的 sources[].claims），带着内置网易云的 Folia 照旧用内置的。
//
//   npm run pack         先 npm run build

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DIST_DIR = path.join(ROOT, 'dist', 'netease');
export const PACK_ROOT = path.join(ROOT, 'dist-packs');

// Folia「从 zip 安装」的上限（electron/modSystem/zipInstall.cjs 的 INSTALL_LIMITS）：超了装不上，在这里先挡。
export const INSTALL_LIMITS = Object.freeze({
    maxArchiveBytes: 96 * 1024 * 1024,
    maxEntries: 2000,
    maxTotalBytes: 96 * 1024 * 1024,
    maxFileBytes: 64 * 1024 * 1024,
});
// zip 里每一项的时间固定：同一份构建打两次，字节相同（Release 的 sha256 可复现）。
const ZIP_MTIME = new Date('2000-01-01T00:00:00Z');

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const megabytes = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;

const listFiles = (dir) => {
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

/** 打包，交回 zip 的路径、大小与 sha256。 */
export const packSource = (distDir = DIST_DIR, { outRoot = PACK_ROOT, limits = INSTALL_LIMITS } = {}) => {
    if (!fs.existsSync(path.join(distDir, BUILD_STAMP))) throw new Error(`${distDir} 没有构建好（先 npm run build）`);
    const manifest = readJson(path.join(distDir, 'mod.json'));
    const stamp = readJson(path.join(distDir, BUILD_STAMP));
    const files = listFiles(distDir).filter((file) => file !== BUILD_STAMP);
    // build.json 的文件表是这次构建写下的全部：对不上说明目录被手动改过或构建没写完。
    const expected = [...(stamp.files ?? [])].sort();
    const extra = files.filter((file) => !expected.includes(file));
    const missing = expected.filter((file) => !files.includes(file));
    if (extra.length > 0 || missing.length > 0) {
        throw new Error(`${distDir} 的文件和 ${BUILD_STAMP} 对不上（多出 ${extra.join('、') || '无'}；缺 ${missing.join('、') || '无'}），重新 npm run build`);
    }
    if (!manifest.sources?.every((source) => source.claims?.id)) throw new Error('mod.json 的每个音源都要写 claims（接管的短 id）');

    let total = 0;
    const entries = {};
    for (const file of files) {
        const bytes = fs.readFileSync(path.join(distDir, ...file.split('/')));
        if (bytes.byteLength > limits.maxFileBytes) throw new Error(`${file} 有 ${megabytes(bytes.byteLength)}，超过单个文件的上限 ${megabytes(limits.maxFileBytes)}`);
        total += bytes.byteLength;
        entries[`${manifest.id}/${file}`] = [new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), { mtime: ZIP_MTIME }];
    }
    if (files.length > limits.maxEntries) throw new Error(`${files.length} 个文件，超过上限 ${limits.maxEntries}`);
    if (total > limits.maxTotalBytes) throw new Error(`解开 ${megabytes(total)}，超过上限 ${megabytes(limits.maxTotalBytes)}`);
    const archive = zipSync(entries, { level: 6 });
    if (archive.byteLength > limits.maxArchiveBytes) throw new Error(`包有 ${megabytes(archive.byteLength)}，超过上限 ${megabytes(limits.maxArchiveBytes)}`);
    fs.mkdirSync(outRoot, { recursive: true });
    const zipPath = path.join(outRoot, `${manifest.id}-${manifest.version}.zip`);
    fs.writeFileSync(zipPath, archive);
    const sha256 = crypto.createHash('sha256').update(archive).digest('hex');
    return { zipPath, archiveBytes: archive.byteLength, totalBytes: total, files: files.length, sha256, version: manifest.version };
};

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
    try {
        const result = packSource();
        console.log(`[pack] ${path.relative(ROOT, result.zipPath)}  ${megabytes(result.archiveBytes)}（解开 ${megabytes(result.totalBytes)}，${result.files} 个文件）sha256 ${result.sha256}`);
    } catch (error) {
        console.error(`[pack] ${error instanceof Error ? error.message : error}`);
        process.exitCode = 1;
    }
}
