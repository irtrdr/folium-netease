import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, afterEach, describe, expect, it, vi } from 'vitest';

// The request to the local backend is the one thing replaced: the table and the answer handling run as they are.
vi.mock('../../netease/core/netease', async (importOriginal) => ({
    ...await importOriginal<typeof import('../../netease/core/netease')>(),
    requestNeteaseRoute: vi.fn(),
}));

import { requestNeteaseRoute } from '../../netease/core/netease';
import { NETEASE_RAW_ENDPOINTS, neteaseRaw, neteaseRawQuery, neteaseRouteOf } from '../../netease/core/neteaseRaw';
import { TestSourceError, createNeteaseCore } from '../helpers/neteaseSource';

// test/core/neteaseRaw.test.ts
// NetEase's raw endpoints (raw@1, Folia 的 platform.raw)：表里只写钉住的上游包 module/ 里真有的模块，从不开放登录与凭据模块，
// 写进上游路径的参数只收数字；请求把网易云的拒绝变成音源的错。上游包升级后模块改名、删掉或新加了登录类模块，这里会报出来。
// （取自 Folia 的 test/unit/onlineMusic/neteaseRaw.test.ts；经宿主 omni 的那几组用例留在 Folia，见提交说明。）

const ROOT = path.resolve(__dirname, '../..');
const PACKAGE_DIR = path.join(ROOT, 'node_modules/@neteasecloudmusicapienhanced/api');
const route = vi.mocked(requestNeteaseRoute);
const signal = () => new AbortController().signal;
const readdirModules = (): string[] => readdirSync(path.join(PACKAGE_DIR, 'module')).map((file) => file.replace(/\.js$/, ''));

beforeAll(async () => {
    // neteaseRaw 的错经 env.error 做出来：先有一份 env。
    await createNeteaseCore();
});

afterEach(() => {
    route.mockReset();
});

describe('the table of NetEase raw endpoints', () => {
    it('names only modules the pinned backend has', () => {
        const missing = Object.keys(NETEASE_RAW_ENDPOINTS).filter((name) => !existsSync(path.join(PACKAGE_DIR, 'module', `${name}.js`)));
        expect(missing).toEqual([]);
    });

    it('never opens sign-in, session, credential or pass-through modules, and refuses what it does not list', () => {
        const never = [
            'login', 'login_cellphone', 'login_qr_key', 'login_qr_create', 'login_qr_check', 'login_refresh', 'login_status',
            'logout', 'register_anonimous', 'register_cellphone', 'user_account', 'user_binding', 'api', 'batch', 'eapi_decrypt',
        ];
        never.forEach((name) => expect(neteaseRaw.describeEndpoint(name)?.access, name).toBe('denied'));
        // Every module whose name says it signs in or hands out a key is listed, and denied.
        const credentialish = readdirModules().filter((name) => /^(login|logout|register|captcha)/.test(name));
        credentialish.forEach((name) => expect(neteaseRaw.describeEndpoint(name)?.access, name).toBe('denied'));
        expect(neteaseRaw.describeEndpoint('user_update')?.access).toBe('denied');
        expect(neteaseRaw.describeEndpoint('playlist_delete')).toBeNull();
        expect(neteaseRaw.describeEndpoint('constructor')).toBeNull();
        expect(neteaseRaw.describeEndpoint('no_such_module')).toBeNull();
        expect(neteaseRaw.describeEndpoint('user_record')).toEqual({ access: 'read', selfParam: 'uid' });
        expect(neteaseRaw.describeEndpoint('listen_data_total')?.access).toBe('read');
        expect(neteaseRaw.describeEndpoint('listen_data_realtime_report')?.access).toBe('read');
        expect(neteaseRaw.describeEndpoint('like')?.access).toBe('write');
    });

    it('takes digits only for every parameter a listed module writes into the upstream path', () => {
        // `${query.x}` in a module's '/api/…' path, unless the module first replaces query.x itself
        // (follow's `t`, comment_hot's `type`). A new one after a backend update needs `pathParams`.
        const unchecked = Object.entries(NETEASE_RAW_ENDPOINTS)
            .filter(([, row]) => row.access !== 'denied')
            .flatMap(([name, row]) => {
                const source = readFileSync(path.join(PACKAGE_DIR, 'module', `${name}.js`), 'utf8');
                const paths = source.match(/`\/api\/[^`]*`/g) ?? [];
                const used = new Set(paths.flatMap((text) => Array.from(text.matchAll(/\$\{query\.(\w+)\}/g), (match) => match[1])));
                return Array.from(used)
                    .filter((param) => !new RegExp(`query\\.${param}\\s*=[^=]`).test(source))
                    .filter((param) => !(row.pathParams ?? []).includes(param))
                    .map((param) => `${name}.${param}`);
            });
        expect(unchecked).toEqual([]);
        expect(neteaseRaw.checkParams!('album', { id: '../../logout' })).toMatch(/"id"/);
        expect(neteaseRaw.checkParams!('album', { id: 12 })).toBeNull();
        expect(neteaseRaw.checkParams!('cloudsearch', { keywords: 'AC/DC ../?#%' })).toBeNull();
    });

    it('reports the backend the package pins, read from the package itself', () => {
        const pinned = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).dependencies['@neteasecloudmusicapienhanced/api'];
        const modPinned = JSON.parse(readFileSync(path.join(ROOT, 'netease/package.json'), 'utf8')).dependencies['@neteasecloudmusicapienhanced/api'];
        const installed = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8')).version;
        expect(neteaseRaw.backend).toEqual({ name: '@neteasecloudmusicapienhanced/api', version: pinned });
        expect(modPinned).toBe(pinned);
        expect(installed).toBe(pinned);
    });

    it('routes modules as the backend serves them and writes parameters into the query', () => {
        expect(neteaseRouteOf('user_record')).toBe('/user/record');
        expect(neteaseRouteOf('listen_data_realtime_report')).toBe('/listen/data/realtime/report');
        expect(neteaseRouteOf('personal_fm')).toBe('/personal_fm');
        expect(neteaseRawQuery({ uid: 12, type: 1, flag: true, name: 'a&b', ids: [1, 2], skip: null })).toBe('uid=12&type=1&flag=true&name=a%26b&ids=%5B1%2C2%5D');
    });
});

describe('a NetEase raw request', () => {
    it('sends the module\'s route with the parameters and answers with the raw body', async () => {
        route.mockResolvedValue({ code: 200, weekData: [{ score: 1 }] });
        await expect(neteaseRaw.request('user_record', { uid: 5, type: 1 }, signal())).resolves.toEqual({ code: 200, weekData: [{ score: 1 }] });
        expect(route).toHaveBeenCalledWith('/user/record', 'uid=5&type=1', expect.any(AbortSignal));
    });

    it('turns NetEase\'s sign-in refusals and its rate limit into the shared errors', async () => {
        route.mockResolvedValue({ code: 301, msg: 'need login' });
        await expect(neteaseRaw.request('listen_data_total', {}, signal())).rejects.toMatchObject({ code: 'auth-required' });
        route.mockResolvedValue({ code: 405, msg: '操作频繁' });
        await expect(neteaseRaw.request('listen_data_total', {}, signal())).rejects.toMatchObject({ code: 'unavailable', httpStatus: 429 });
        // Another refusal is the platform's raw answer.
        route.mockResolvedValue({ code: -2, msg: 'no right' });
        await expect(neteaseRaw.request('user_record', { uid: 1 }, signal())).resolves.toEqual({ code: -2, msg: 'no right' });
    });

    it('reads a backend that could not be reached as the network\'s failure, and passes an abort on', async () => {
        route.mockRejectedValue(Object.assign(new Error('NetEase API request /listen/data/total failed'), { networkFailure: true }));
        const failed = await neteaseRaw.request('listen_data_total', {}, signal()).catch((error: unknown) => error) as TestSourceError;
        expect(failed).toBeInstanceOf(TestSourceError);
        expect(failed.code).toBe('network');
        const aborted = new DOMException('aborted', 'AbortError');
        route.mockRejectedValue(aborted);
        await expect(neteaseRaw.request('listen_data_total', {}, signal())).rejects.toBe(aborted);
    });
});
