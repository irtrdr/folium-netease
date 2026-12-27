import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FoliumSourceDef } from '@folia/folium';
import { capabilityOf } from '../helpers/neteaseSource';

// test/core\neteaseClient.test.ts
// 网易云音乐音源模组的 client 入口（netease/client/index.ts）：folium 是替身。钉住的是
//   - 它交回 disposer：模组停用时，core 记着的端口与后端状态跟着丢掉，不再往已经关掉的端口发请求；
//   - 启动和问一首歌能不能放都不去问 main 入口（只用于匹配时 main 入口要等到真用到才加载，提早问就提早拉起了服务）；
//   - main 入口推来的状态（rpc.on('status')）直接用：运行中的端口不再问一次；
//   - 登录 cookie 与匿名 cookie 在页面存储 netease 的 cookie / anonymous_cookie 下（宿主把更早的旧名搬到这里）。

interface FakeFolium {
    folium: unknown;
    calls: unknown[][];
    defs: FoliumSourceDef[];
    page: Map<string, string>;
    pageStoresAsked: string[];
    push: (status: unknown) => void;
}

const fakeFolium = (): FakeFolium => {
    const calls: unknown[][] = [];
    const defs: FoliumSourceDef[] = [];
    const page = new Map<string, string>();
    const pageStoresAsked: string[] = [];
    let listener: ((payload: unknown) => void) | null = null;
    const folium = {
        modId: 'netease',
        rpc: {
            call: vi.fn(async (...args: unknown[]) => {
                calls.push(args);
                return { status: 'running', port: 41000, error: null, updatedAt: 1 };
            }),
            on: (name: string, handler: (payload: unknown) => void) => {
                if (name === 'status') listener = handler;
                return () => { listener = null; };
            },
        },
        i18n: { key: (key: string) => ({ i18nKey: key }), text: (key: string) => key },
        sources: {
            register: (def: FoliumSourceDef) => {
                defs.push(def);
                return { id: 'netease', notify: () => undefined, unregister: () => undefined };
            },
            error: (code: string, message: string) => Object.assign(new Error(message), { code }),
            pageStore: (sourceId: string) => {
                pageStoresAsked.push(sourceId);
                return {
                    get: (key: string) => page.get(key) ?? null,
                    set: (key: string, value: string | null) => {
                        if (value === null) page.delete(key);
                        else page.set(key, value);
                    },
                    keys: () => [...page.keys()],
                };
            },
        },
        lyrics: { isPureMusicText: () => false },
    };
    return { folium, calls, defs, page, pageStoresAsked, push: (status) => listener?.(status) };
};

const searchOf = (def: FoliumSourceDef) => (def.capabilities['search@1'] as { searchSongs: (query: string, limit: number, offset: number) => Promise<unknown> });

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('NetEase client entry', () => {
    it('a new launch from another playlist supersedes a pending refill for the same account', async () => {
        vi.resetModules();
        const { default: activate } = await import('../../netease/client/index');
        const fake = fakeFolium();
        fake.page.set('cookie', 'fixture-session');
        const item = (id: number) => ({ song: { id: String(id), source: 'netease' } });
        const song = (id: number) => ({ id, name: `Track ${id}` });
        let current = 10;
        let fm = false;
        let release!: () => void;
        const delayed = new Promise<void>(resolve => { release = resolve; });
        const requested: string[] = [];
        const playback = {
            getState: () => item(current),
            getQueue: ({ offset }: { offset: number }) => ({
                version: String(current), length: 2, kind: fm ? 'fm' : 'queue', items: [item(current + offset)],
            }),
        };
        vi.stubGlobal('fetch', async (input: string) => {
            const url = new URL(input);
            switch (url.pathname) {
                case '/user/account': return Response.json({ code: 200, profile: { userId: 7 } });
                case '/user/playlist': return Response.json({ code: 200, playlist: [{ id: 1, specialType: 5, userId: 7 }] });
                case '/playlist/detail': return Response.json({ code: 200, playlist: { tracks: [song(10),song(20)] } });
                case '/playmode/intelligence/list': {
                    const id = url.searchParams.get('id')!;
                    requested.push(id);
                    if (id === '11') await delayed;
                    return Response.json({ code: 200, data: [{ songInfo: song(Number(id) + 1) }] });
                }
                default: throw new Error(`Unexpected call to ${url.pathname}`);
            }
        });
        const dispose = activate(Object.assign({}, fake.folium, { playback }) as never);
        const station = () => capabilityOf(fake.defs[0], 'recommendations@1').getPersonalFm!({ station: 'heartbeat' });
        await station();
        fm = true;
        const old = station();
        await vi.waitFor(() => expect(requested).toEqual(['10','11']));
        fm = false;
        current = 20;
        const fresh = station();
        release();
        expect(await fresh).toMatchObject([{ id: '20' }, { id: '21' }]);
        expect(await old).toEqual([]);
        fm = true;
        expect(await station()).toMatchObject([{ id: '22' }]);
        dispose();
    });

    it('retries a stalled song lookup and reoffers a prefetched batch the host never queued', async () => {
        vi.useFakeTimers();
        vi.resetModules();
        const { default: activate } = await import('../../netease/client/index');
        const fake = fakeFolium();
        fake.page.set('cookie', 'fixture-session');
        const song = (id: number) => ({ id, name: `Track ${id}` });
        const item = (id: number) => ({ song: { id: String(id), source: 'netease' } });
        let fm = false;
        let lookups = 0;
        const playback = {
            getState: () => item(10),
            getQueue: ({ offset }: { offset: number }) => ({
                version: 'unchanged', length: 2, kind: fm ? 'fm' : 'queue', items: [item(offset === 0 ? 10 : 11)],
            }),
        };
        vi.stubGlobal('fetch', async (input: string) => {
            const url = new URL(input);
            switch (url.pathname) {
                case '/user/account': return Response.json({ code: 200, profile: { userId: 7 } });
                case '/user/playlist': return Response.json({ code: 200, playlist: [{ id: 1, specialType: 5, userId: 7 }] });
                case '/playlist/detail': return Response.json({ code: 200, playlist: { tracks: [], trackIds: [{ id: 10 }] } });
                case '/song/detail':
                    if (++lookups === 1) return new Promise(() => {});
                    return Response.json({ code: 200, songs: [song(10)] });
                case '/playmode/intelligence/list':
                    return Response.json({ code: 200, data: [{ songInfo: song(fm ? 12 : 11) }] });
                default: throw new Error(`Unexpected call to ${url.pathname}`);
            }
        });
        const dispose = activate(Object.assign({}, fake.folium, { playback }) as never);
        const station = () => capabilityOf(fake.defs[0], 'recommendations@1').getPersonalFm!({ station: 'heartbeat' });
        const first = station().then(() => 'played', error => error.code);
        await vi.advanceTimersByTimeAsync(60001);
        expect(await Promise.race([first, Promise.resolve('stalled')])).toBe('network');
        expect(await station()).toMatchObject([{ id: '10' }, { id: '11' }]);
        fm = true;
        expect(await station()).toMatchObject([{ id: '12' }]);
        // A track change discarded the lookahead, so the real queue still ends at 11.
        expect(await station()).toMatchObject([{ id: '12' }]);
        dispose();
    });

    it('seeds Heartbeat with a playing like, continues from the actual FM queue, then starts fresh outside FM', async () => {
        vi.resetModules();
        const { default: activate } = await import('../../netease/client/index');
        const fake = fakeFolium();
        fake.page.set('cookie', 'test-session');
        const calls: URL[] = [];
        let detailCode = 200;
        const song = (id: number) => ({ id, name: `Song ${id}` });
        let current = { id: '44', source: 'netease' };
        let fmQueue: string[] = [];
        const playback = {
            getState: () => ({ song: current }),
            getQueue: ({ offset, limit }: { offset: number; limit: number }) => ({
                version: 'test', length: fmQueue.length, kind: fmQueue.length ? 'fm' : 'queue',
                items: fmQueue.slice(offset, offset + limit).map(id => ({ song: { source: 'netease', id } })),
            }),
        };
        vi.stubGlobal('fetch', vi.fn(async (input: string) => {
            const url = new URL(input);
            switch (url.pathname) {
                case '/user/account': return Response.json({ code: 200, profile: { userId: 8 } });
                case '/user/playlist': return Response.json({ code: 200, playlist: [{ id: 12, specialType: 5, userId: 8 }] });
                case '/playlist/detail': return Response.json({
                    code: 200, privileges: [{ id: 33, st: 0 }, { id: 47, st: -200 }],
                    playlist: { tracks: [song(33), song(47), { id: 48, name: '\u2062' }], trackIds: [{ id: 33 }, { id: 44 }, { id: 47 }] },
                });
                case '/song/detail': return Response.json({ code: detailCode, songs: [song(44)] });
                case '/playmode/intelligence/list':
                    calls.push(url);
                    return Response.json({ code: 200, data: [{ songInfo: song(50 + calls.length) }] });
                default: throw new Error(`Unexpected call to ${url.pathname}`);
            }
        }));
        const dispose = activate(Object.assign({}, fake.folium, { playback }) as never);
        const station = () => capabilityOf(fake.defs[0], 'recommendations@1').getPersonalFm!({ station: 'heartbeat' });
        expect(await station()).toMatchObject([{ id: '44' }, { id: '51' }]);
        fmQueue = ['44', '51', '55'];
        expect(await station()).toMatchObject([{ id: '52' }]);
        // The first track was removed after it played. Still use the original
        // liked seed, and advance the radio from the new tail.
        fmQueue = ['51', '55', '52'];
        current = { id: '51', source: 'netease' };
        expect(await station()).toMatchObject([{ id: '53' }]);
        fmQueue = [];
        current = { id: '44', source: 'another-provider' };
        expect(await station()).toMatchObject([{ id: '33' }, { id: '54' }]);
        current = { id: '47', source: 'netease' };
        expect(await station()).toMatchObject([{ id: '33' }, { id: '55' }]);
        current = { id: '48', source: 'netease' };
        detailCode = 502;
        expect(await station()).toMatchObject([{ id: '33' }, { id: '56' }]);
        detailCode = 301;
        await expect(station()).rejects.toMatchObject({ code: 'auth-required' });
        expect(calls.map(url => [url.searchParams.get('id'), url.searchParams.get('sid')])).toEqual([
            ['44', '44'], ['55', '44'], ['52', '44'], ['33', '33'], ['33', '33'], ['33', '33'],
        ]);
        dispose();
    });

    it('asks the main entry nothing to start, nor to say whether a song can play', async () => {
        vi.resetModules();
        const { default: activate } = await import('../../netease/client/index');
        const fake = fakeFolium();
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        const dispose = activate(fake.folium as never);
        expect(dispose).toBeTypeOf('function');
        expect(fake.defs).toHaveLength(1);
        const [def] = fake.defs;
        expect(def.id).toBe('netease');

        const songs = def.capabilities['songs@1'] as { getAvailability: (song: unknown) => unknown };
        const song = { id: '42', title: 'Song', artists: [{ id: '1', name: 'Artist' }], data: { fee: 1, privilege: { st: 0, fee: 1, pl: 0 } } };
        songs.getAvailability(song);
        expect(fake.calls).toEqual([]);
        expect(fetchMock).not.toHaveBeenCalled();
        dispose();
    });

    it('uses the port the main entry pushed, and forgets it with the state once disposed', async () => {
        vi.resetModules();
        const { default: activate } = await import('../../netease/client/index');
        const fake = fakeFolium();
        fake.page.set('cookie', 'MUSIC_U=opaque');
        const fetchMock = vi.fn(async () => Response.json({ code: 200, result: { songs: [] } }));
        vi.stubGlobal('fetch', fetchMock);
        const dispose = activate(fake.folium as never);
        const [def] = fake.defs;

        fake.push({ status: 'running', port: 35001, error: null, updatedAt: 2 });
        await searchOf(def).searchSongs('hello', 5, 0);
        expect(fake.calls).toEqual([]);
        const [url] = fetchMock.mock.calls[0] as unknown as [string];
        expect(url).toMatch(/^http:\/\/127\.0\.0\.1:35001\/cloudsearch\?/);
        // The sign-in's cookie, from the page store of `netease`.
        expect(url).toContain(`cookie=${encodeURIComponent('MUSIC_U=opaque')}`);
        expect(fake.pageStoresAsked.every(id => id === 'netease')).toBe(true);

        dispose();
        // Made again (enabled again): the old port is not used; the main entry is asked.
        activate(fake.folium as never);
        await searchOf(fake.defs[1]).searchSongs('hello', 5, 0);
        expect(fake.calls).toEqual([['status']]);
        const [again] = fetchMock.mock.calls[1] as unknown as [string];
        expect(again).toMatch(/^http:\/\/127\.0\.0\.1:41000\//);
    });

    it('keeps the anonymous cookie it is given under anonymous_cookie', async () => {
        vi.resetModules();
        const { default: activate } = await import('../../netease/client/index');
        const fake = fakeFolium();
        const fetchMock = vi.fn(async (url: string) => (url.includes('/register/anonimous')
            ? Response.json({ code: 200, cookie: 'MUSIC_A=anon' })
            : Response.json({ code: 200, result: { songs: [] } })));
        vi.stubGlobal('fetch', fetchMock);
        activate(fake.folium as never);
        fake.push({ status: 'running', port: 35001, error: null, updatedAt: 2 });
        await searchOf(fake.defs[0]).searchSongs('hello', 5, 0);
        expect(fake.page.get('anonymous_cookie')).toBe('MUSIC_A=anon');
        expect(fake.page.has('cookie')).toBe(false);
        const last = String(fetchMock.mock.calls.at(-1)?.[0]);
        expect(last).toContain(`cookie=${encodeURIComponent('MUSIC_A=anon')}`);
    });
});
