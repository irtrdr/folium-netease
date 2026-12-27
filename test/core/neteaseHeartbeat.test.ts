import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { disposeSource } from '../../netease/core';
import { capabilityOf, createNeteaseCore, type NeteaseTestCore } from '../helpers/neteaseSource';

// Exercise the actual web source, including URL construction and normalisation, with a fake transport.
const song = (id: number) => ({ id, name: `Song ${id}`, ar: [{ id: 1, name: 'Artist' }], dt: 12000 });
const blank = (id: number) => ({
    ...song(id), name: '\u2062', ar: [{ name: '\u2062' }],
    al: { name: '\u2062', picUrl: 'https://example.test/white.jpg' },
});
const batch = (...ids: number[]) => ({ code: 200, data: ids.map(id => ({ songInfo: song(id) })) });
const liked = { id: 17, specialType: 5, creator: { userId: 42 }, trackCount: 2, coverImgUrl: 'http://example.test/cover' };
const endpoint = '/playmode/intelligence/list';
let core: NeteaseTestCore;
let responses: Record<string, unknown>;
let requests: URL[];
const calls = (route: string) => requests.filter(url => url.pathname === route);
const radio = () => capabilityOf(core.def, 'recommendations@1');
const play = () => radio().getPersonalFm!({ station: 'heartbeat', mode: 'DEFAULT', submode: null });
const cards = () => radio().getRecommendedCollections!(2);

beforeEach(async () => {
    vi.stubEnv('VITE_NETEASE_API_BASE', 'https://api.example.test');
    requests = [];
    responses = {
        '/personalized': { result: [{ id: 10, name: 'First' }, { id: 11, name: 'Second' }] },
        '/personal_fm': { data: [song(901)] },
        '/user/account': { code: 200, profile: { userId: 42 } },
        '/user/playlist': { code: 200, playlist: [{ ...liked, id: 16, creator: { userId: 7 } }, liked] },
        '/playlist/detail': { code: 200, playlist: { tracks: [song(1), song(2)] }, privileges: [{ id: 1, st: -200 }] },
        [endpoint]: batch(3, 4),
    };
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
        const url = new URL(input);
        requests.push(url);
        if (!(url.pathname in responses)) throw new Error(`Unexpected call to ${url.pathname}`);
        return Response.json(await responses[url.pathname]);
    }));
    core = await createNeteaseCore();
    core.signIn();
});

afterEach(() => {
    disposeSource();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

describe('Heartbeat as a NetEase station', () => {
    it('offers the signed-in account its own station and preserves the playlist limit without fetching a batch', async () => {
        expect(await cards()).toMatchObject([
            {
                id: 'station-heartbeat', type: 'radio', name: 'heartbeat.name', description: 'heartbeat.description',
                coverUrl: 'https://example.test/cover', personalFm: { mode: 'DEFAULT', scene: null, station: 'heartbeat' },
            },
            { id: '10', name: 'First' },
        ]);
        expect(calls('/user/playlist')[0].searchParams.get('uid')).toBe('42');
        expect(calls('/playlist/detail')).toHaveLength(0);
        expect(calls(endpoint)).toHaveLength(0);
        expect(await radio().getPersonalFmCatalog!('heartbeat')).toEqual({
            name: { i18nKey: 'heartbeat.station' },
            modes: [{ id: 'DEFAULT', label: { i18nKey: 'heartbeat.name' }, keywords: expect.arrayContaining(['heartbeat']) }],
            categories: [], scenes: [],
        });
    });

    it('does not mistake the personal FM for a station or play it when an unknown station was requested', async () => {
        expect((await radio().getPersonalFmCatalog!()).modes.length).toBeGreaterThan(1);
        expect(await radio().getPersonalFm!()).toMatchObject([{ id: '901' }]);
        await expect(radio().getPersonalFmCatalog!('other')).rejects.toMatchObject({ code: 'unsupported' });
        await expect(radio().getPersonalFm!({ station: 'other' })).rejects.toMatchObject({ code: 'unsupported' });
        expect(requests.map(url => url.pathname)).toEqual(['/personal_fm']);
    });

    it('keeps the ordinary FM fallback and accepts real tracks called Unknown Song', async () => {
        responses['/personal_fm'] = { data: [{ id: 7 }] };
        expect(await radio().getPersonalFm!()).toMatchObject([{ id: '7', title: 'Unknown Song' }]);
        responses[endpoint] = { code: 200, data: [{ songInfo: { id: 3, name: 'Unknown Song' } }] };
        expect(await play()).toMatchObject([{ id: '2' }, { id: '3', title: 'Unknown Song' }]);
        expect(calls('/song/detail')).toHaveLength(0);
    });

    it('keeps the station when the unrelated personalized feed is down', async () => {
        delete responses['/personalized'];
        expect(await cards()).toMatchObject([{ id: 'station-heartbeat' }]);
    });

    it('never returns a previous account’s card when the personalized feed lags behind a change of account', async () => {
        await cards();
        let finish!: (answer: unknown) => void;
        responses['/personalized'] = new Promise(resolve => { finish = resolve; });
        const feed = cards();
        await vi.waitFor(() => expect(calls('/personalized')).toHaveLength(2));
        core.signIn('new-test-session');
        finish({ result: [{ id: 14, name: 'Old' }] });
        expect(await feed).toEqual([]);
    });

    it('rejects an old batch after disposal even when a recreated source has the same login', async () => {
        let finish!: (answer: unknown) => void;
        responses[endpoint] = new Promise(resolve => { finish = resolve; });
        const old = play();
        await vi.waitFor(() => expect(calls(endpoint)).toHaveLength(1));
        disposeSource();
        core = await createNeteaseCore();
        core.signIn();
        finish(batch(6));
        await expect(old).rejects.toMatchObject({ code: 'auth-required' });
        expect(core.notices).toEqual([]);
        responses[endpoint] = batch(4);
        expect(await play()).toMatchObject([{ id: '2' }, { id: '4' }]);
    });

    it('keeps a usable entry in the cached home feed after a discovery timeout and retries on click', async () => {
        vi.useFakeTimers();
        const playlists = responses['/user/playlist'];
        responses['/user/playlist'] = new Promise(() => {});
        const feed = cards();
        await vi.advanceTimersByTimeAsync(3001);
        expect(await feed).toMatchObject([{ id: 'station-heartbeat' }, { id: '10' }]);
        responses['/user/playlist'] = playlists;
        expect((await play()).map(item => item.id)).toEqual(['2', '3', '4']);
        expect(await cards()).toMatchObject([{ id: 'station-heartbeat' }, { id: '10' }]);
    });

    it('keeps searching for the owner’s playlist when the first page contains only other people’s likes', async () => {
        const first = responses['/user/playlist'];
        const send = vi.mocked(fetch).getMockImplementation()!;
        vi.mocked(fetch).mockImplementation(async (input, init) => {
            if (String(input).includes('/user/playlist?')) {
                responses['/user/playlist'] = String(input).includes('offset=0')
                    ? { playlist: [{ ...liked, id: 94, creator: { userId: 7 } }], more: true }
                    : first;
            }
            return send(input, init);
        });
        expect(await cards()).toMatchObject([{ id: 'station-heartbeat' }, { id: '10' }]);
        expect(calls('/user/playlist').map(url => url.searchParams.get('offset'))).toEqual(['0', '1']);
    });

    it('makes no station requests for guests and refuses a stale card after logout', async () => {
        core.signIn(null);
        core.page.set('online_provider:netease:anonymous_cookie', 'guest');
        expect(await cards()).toMatchObject([{ id: '10' }, { id: '11' }]);
        await expect(play()).rejects.toMatchObject({ code: 'auth-required' });
        expect(requests.map(url => url.pathname)).toEqual(['/personalized']);
    });

    it.each([
        { code: 301 },
        { code: 200, profile: null },
        { code: 200, account: { id: 7 }, profile: { userId: 42 } },
    ])('rejects an invalid sign-in without touching another library (%j)', async answer => {
        responses['/user/account'] = answer;
        expect(await cards()).toMatchObject([{ id: '10' }, { id: '11' }]);
        await expect(play()).rejects.toMatchObject({ code: 'auth-required' });
        expect(calls('/user/playlist')).toHaveLength(0);
    });

    it.each([
        [{ ...liked, creator: { userId: 13 } }],
        [{ ...liked, trackCount: 0 }],
        [{ ...liked, id: -1 }],
        [{ ...liked, specialType: 0 }],
    ])('requires the account’s own nonempty likes playlist (%j)', async playlist => {
        responses['/user/playlist'] = { code: 200, playlist: [playlist] };
        expect(await cards()).toMatchObject([{ id: '10' }, { id: '11' }]);
        expect(await play()).toEqual([]);
        expect(core.notices.at(-1)?.text).toEqual({ i18nKey: 'heartbeat.emptyLikes' });
        expect(calls('/playlist/detail')).toHaveLength(0);
    });

    it('looks past an unavailable preview of a large liked playlist', async () => {
        responses['/playlist/detail'] = {
            code: 200, playlist: { tracks: [song(1)], trackIds: [{ id: 1 }, { id: 9 }] }, privileges: [{ id: 1, st: -200 }],
        };
        responses['/song/detail'] = { code: 200, songs: [song(9)] };
        expect(await play()).toMatchObject([{ id: '9' }, { id: '3' }, { id: '4' }]);
        expect(calls('/song/detail')[0].searchParams.get('ids')).toBe('9');
    });

    it('keeps one playable liked seed, unwraps songInfo and removes unavailable, malformed and repeated songs', async () => {
        responses[endpoint] = {
            code: 200, data: [
                null, { id: 1 }, { songInfo: song(-1) }, { songInfo: song(2) },
                { id: 91, songInfo: song(3) }, { id: 92, songInfo: song(3) },
                { songInfo: song(4), privilege: { st: -200 } },
                { id: 5, songInfo: { name: 'Song 5' } },
                { id: 6, songInfo: { ...song(6), id: null } },
                { id: 7, songInfo: { ...song(8), id: '8', simpleSong: song(9) } },
            ],
        };
        const songs = await play();
        expect(songs.map(item => item.id)).toEqual(['2', '3', '8']);
        expect(songs[2].title).toBe('Song 8');
        expect(songs[1]).toMatchObject({ title: 'Song 3', artists: [{ name: 'Artist' }], durationMs: 12000 });
        expect(calls('/playlist/detail')[0].searchParams.get('id')).toBe('17');
        expect(Object.fromEntries(calls(endpoint)[0].searchParams)).toMatchObject({
            id: '2', sid: '2', pid: '17', count: '10', timestamp: expect.stringMatching(/^\d+$/),
        });
    });

    it('skips invisible recommendations even when the same playable song comes back from detail', async () => {
        responses[endpoint] = { code: 200, data: [
            { songInfo: song(3) },
            { id: 90, songInfo: { ...blank(4), simpleSong: song(91) } },
            { songInfo: blank(4) },
        ] };
        responses['/song/detail'] = { code: 200, songs: [song(90), blank(4), song(91)] };
        expect((await play()).map(s => s.id)).toEqual(['2', '3']);
        expect(calls('/song/detail').map(url => url.searchParams.get('ids'))).toEqual(['4']);
        responses[endpoint] = batch(4, 5);
        expect((await play()).map(s => s.id)).toEqual(['4', '5']);
        expect(calls(endpoint).at(-1)?.searchParams.get('id')).toBe('3');
    });

    it('repairs only broken titles by id in one request, keeping order, cover and availability', async () => {
        responses[endpoint] = { code: 200, data: [
            { songInfo: blank(3) }, { songInfo: song(4) },
            { songInfo: { id: 5 } }, { songInfo: { id: 6, name: ' \u200b\ufe0f' } },
            { songInfo: blank(7) }, { songInfo: blank(8) },
        ] };
        responses['/song/detail'] = {
            code: 200, songs: [{ id: 8 }, song(7), song(5), { ...song(3), al: { picUrl: 'http://example.test/3.jpg' } }],
            privileges: [{ id: 8 }, { id: 7, st: -200 }, { id: 5 }, { id: 3 }],
        };
        const songs = await play();
        expect(songs.map(s => s.id)).toEqual(['2', '3', '4', '5']);
        expect(songs[1]).toMatchObject({ title: 'Song 3', artists: [{ name: 'Artist' }], album: { coverUrl: 'https://example.test/3.jpg' } });
        expect(calls('/song/detail').map(url => url.searchParams.get('ids'))).toEqual(['3,5,6,7,8']);
    });

    it('prefers a later readable duplicate without stripping joiners or requiring artwork', async () => {
        const name = '🎧\u200d🎵';
        responses[endpoint] = { code: 200, data: [
            { songInfo: blank(3) }, { songInfo: song(4) }, { songInfo: { id: 3, name } }, { songInfo: blank(4) },
        ] };
        expect(await play()).toMatchObject([{ id: '2' }, { id: '3', title: name }, { id: '4', title: 'Song 4' }]);
        expect(calls('/song/detail')).toHaveLength(0);
    });

    it('does not start with an invisible like or accept one from a large playlist', async () => {
        responses['/playlist/detail'] = { code: 200, playlist: { tracks: [blank(2)], trackIds: [{ id: 2 }, { id: 9 }] } };
        responses['/song/detail'] = { code: 200, songs: [blank(2), song(9)] };
        expect((await play())[0].id).toBe('9');
        expect(calls(endpoint)[0].searchParams.get('sid')).toBe('9');
    });

    it('keeps the good rows on a detail timeout, and never queues an invisible-only batch', async () => {
        vi.useFakeTimers();
        responses[endpoint] = { code: 200, data: [{ songInfo: blank(3) }, { songInfo: song(4) }] };
        responses['/song/detail'] = new Promise(() => {});
        const songs = play();
        await vi.advanceTimersByTimeAsync(3001);
        expect((await songs).map(s => s.id)).toEqual(['2', '4']);
        responses[endpoint] = { code: 200, data: [{ songInfo: blank(5) }] };
        responses['/song/detail'] = { code: 502 };
        expect(await play()).toEqual([]);
    });

    it('discards details that arrive after an account switch', async () => {
        let finish!: (answer: unknown) => void;
        responses[endpoint] = { code: 200, data: [{ songInfo: blank(3) }, { songInfo: song(4) }] };
        responses['/song/detail'] = new Promise(resolve => { finish = resolve; });
        const pending = play();
        await vi.waitFor(() => expect(calls('/song/detail')).toHaveLength(1));
        core.signIn('new-account');
        finish({ code: 200, songs: [song(3)] });
        await expect(pending).rejects.toMatchObject({ code: 'auth-required' });
    });

    it('rejects a batch with only recommendation ids and retries from the last real song', async () => {
        await play();
        responses[endpoint] = { code: 200, data: [{ id: 99, songInfo: { name: 'No song id' } }] };
        await expect(play()).rejects.toMatchObject({ code: 'invalid-response' });
        responses[endpoint] = { code: 200, data: [{ id: 99, songInfo: song(8) }] };
        expect((await play()).map(item => item.id)).toEqual(['8']);
        expect(calls(endpoint).map(url => url.searchParams.get('id'))).toEqual(['2', '4', '4']);
    });

    it('coalesces simultaneous requests, advances by the returned tail and retains the original seed across catalog reads', async () => {
        const [first, alsoFirst] = await Promise.all([play(), play()]);
        expect(first.map(item => item.id)).toEqual(['2', '3', '4']);
        expect(alsoFirst).toEqual(first);
        await radio().getPersonalFmCatalog!('heartbeat');
        responses[endpoint] = batch(2, 3, 4, 5, 5, 6);
        const [next, alsoNext] = await Promise.all([play(), play()]);
        expect(next.map(item => item.id)).toEqual(['5', '6']);
        expect(alsoNext).toEqual(next);
        expect(calls(endpoint)).toHaveLength(2);
        expect(Object.fromEntries(calls(endpoint)[1].searchParams)).toMatchObject({ id: '4', sid: '2', pid: '17' });
        expect(calls('/playlist/detail')).toHaveLength(1);
    });

    it('does not replace the queue with just a seed when there are no recommendations', async () => {
        responses[endpoint] = batch(2, 2);
        expect(await play()).toEqual([]);
        expect(core.notices.at(-1)?.text).toEqual({ i18nKey: 'heartbeat.emptyRecommendations' });
        responses[endpoint] = batch(3);
        expect((await play()).map(item => item.id)).toEqual(['2', '3']);
    });

    it.each([
        [{ code: 403 }, 'auth-required'],
        [{ code: 502 }, 'unavailable'],
        [{ code: 200, data: [{}] }, 'invalid-response'],
        [{ code: 200 }, 'invalid-response'],
        [{ data: [] }, 'invalid-response'],
    ])('reports failed batches without falling back to personal FM (%j)', async (answer, code) => {
        responses[endpoint] = answer;
        await expect(play()).rejects.toMatchObject({ code });
        expect(core.notices.at(-1)?.text).toEqual({ i18nKey: 'heartbeat.failed' });
        expect(calls('/personal_fm')).toHaveLength(0);
    });

    it('keeps the continuation on empty and failed top-ups', async () => {
        await play();
        responses[endpoint] = batch(2, 3, 4);
        expect(await play()).toEqual([]);
        responses[endpoint] = { code: 502 };
        await expect(play()).rejects.toMatchObject({ code: 'unavailable' });
        responses[endpoint] = batch(5);
        expect(await play()).toMatchObject([{ id: '5' }]);
        expect(calls(endpoint).map(url => url.searchParams.get('id'))).toEqual(['2', '4', '4', '4']);
    });

    it('drops an in-flight answer after switching accounts, even when a new stream already started', async () => {
        let resolveOld!: (value: unknown) => void;
        responses[endpoint] = new Promise(resolve => { resolveOld = resolve; });
        const stale = play();
        await vi.waitFor(() => expect(calls(endpoint)).toHaveLength(1));
        core.signIn('another-test-session');
        responses['/user/account'] = { code: 200, profile: { userId: 7 } };
        responses['/playlist/detail'] = { code: 200, playlist: { tracks: [song(6)] } };
        responses[endpoint] = batch(7);
        expect(await play()).toMatchObject([{ id: '6' }, { id: '7' }]);
        resolveOld(batch(8));
        await expect(stale).rejects.toMatchObject({ code: 'auth-required' });
        responses[endpoint] = batch(8);
        expect(await play()).toMatchObject([{ id: '8' }]);
        expect(Object.fromEntries(calls(endpoint)[2].searchParams)).toMatchObject({ id: '7', sid: '6', pid: '16' });
        expect(core.notices).toEqual([]);
    });
});
