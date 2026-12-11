import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoliumSourceCollection, FoliumSourceSong, FoliumSourceUser } from '@folia/folium';
import { NeteaseLoginHttpError, neteaseApi } from '../../netease/core/netease';
import { describeNeteaseFailure } from '../../netease/core/neteaseFailure';
import { NETEASE_SONG_DETAIL_BATCH } from '../../netease/core/neteaseProvider';
import { TestSourceError, capabilityOf, createNeteaseCore, type NeteaseTestCore } from '../helpers/neteaseSource';

// test/core/neteaseProvider.test.ts
// 网易云音源的定义（netease/core/neteaseProvider.ts 的 createNeteaseSource）：直接调 createSource 交回的各项能力，
// core/netease.ts 的 neteaseApi 用替身；断言的是音源交给宿主的东西（歌和集合的 DTO、FoliumSourceError 的 code 与 cause）。
// （取自 Folia 的 test/unit/onlineMusic/neteaseProvider.test.ts：原来经宿主的 provider 断言宿主的歌、sourceRef 和 providerId，
// 这里改成对音源定义本身的断言。）

vi.mock('../../netease/core/netease', async (importOriginal) => {
    const original = await importOriginal<typeof import('../../netease/core/netease')>();
    return {
        ...original,
        isSongMarkedUnavailable: (candidate: { privilege?: { st?: number } }) => candidate.privilege?.st === -200,
        getNeteaseRemoteApiBase: () => null,
        neteaseApi: {
            // The module's own pure helpers: the source reads every song through them.
            normalizeSongResult: vi.fn(original.neteaseApi.normalizeSongResult),
            getProcessedLyricPayload: original.neteaseApi.getProcessedLyricPayload,
            getSongUrl: vi.fn(),
            getLyric: vi.fn(),
            getChorus: vi.fn(async () => ({ code: 200, chorus: [] })),
            getUnavailableSongReplacement: vi.fn(),
            cloudSearch: vi.fn(),
            getSongDetail: vi.fn(),
            getAlbum: vi.fn(),
            getArtistDetail: vi.fn(),
            getArtistAlbums: vi.fn(),
            getArtistSongs: vi.fn(),
            getPersonalizedPlaylists: vi.fn(),
            getLikedSongs: vi.fn(),
            getUserPlaylists: vi.fn(),
            getUserRecord: vi.fn(),
            checkQr: vi.fn(),
            getQrKey: vi.fn(),
            createQr: vi.fn(),
            scrobbleV1: vi.fn(),
            getLoginStatus: vi.fn(),
            getUserAccount: vi.fn(),
            updatePlaylistTracks: vi.fn(),
            getDailyStyleConfigs: vi.fn(),
            getDailyStyleSongs: vi.fn(),
            setDailyStyle: vi.fn(),
        },
    };
});

let core: NeteaseTestCore;
beforeAll(async () => {
    core = await createNeteaseCore({ desktop: true });
});

const search = () => capabilityOf(core.def, 'search@1');
const songs = () => capabilityOf(core.def, 'songs@1');
const audio = () => capabilityOf(core.def, 'playback.audio@1');
const lyrics = () => capabilityOf(core.def, 'lyrics@1');
const catalog = () => capabilityOf(core.def, 'catalog@1');
const library = () => capabilityOf(core.def, 'library@1');
const recommendations = () => capabilityOf(core.def, 'recommendations@1');
const reports = () => capabilityOf(core.def, 'reports@1');
const mutations = () => capabilityOf(core.def, 'mutations@1');
const auth = () => capabilityOf(core.def, 'auth@1');

// What the host hands the source: the song as the source gave it (id as text).
const song: FoliumSourceSong = {
    id: '42',
    title: 'Song',
    artists: [],
    album: { id: '1', name: 'Album' },
    durationMs: 1000,
};
// NetEase's own song, as its API answers it.
const rawSong = { id: 42, name: 'Song', artists: [], album: { id: 1, name: 'Album' }, durationMs: 1000 };

describe('the NetEase source', () => {
    beforeEach(() => vi.clearAllMocks());

    it('maps semantic high quality to the NetEase exhigh value', async () => {
        vi.mocked(neteaseApi.getSongUrl).mockResolvedValue({ data: [{ url: 'http://music.test/song.mp3' }] } as any);
        await expect(audio().getAudioSource(song, 'high')).resolves.toMatchObject({
            url: 'https://music.test/song.mp3',
            quality: 'high',
        });
        expect(neteaseApi.getSongUrl).toHaveBeenCalledWith(42, 'exhigh');
    });

    it('maps NetEase track gain from the URL response and keeps negative dB values', async () => {
        vi.mocked(neteaseApi.getSongUrl).mockResolvedValue({
            data: [{ url: 'https://music.test/song.flac', gain: -7.25 }],
        } as any);

        await expect(audio().getAudioSource(song, 'lossless')).resolves.toMatchObject({
            replayGain: { trackGain: -7.25 },
        });
    });

    it('does not create ReplayGain metadata when NetEase omits gain', async () => {
        vi.mocked(neteaseApi.getSongUrl).mockResolvedValue({
            data: [{ url: 'https://music.test/song.mp3' }],
        } as any);

        const source = await audio().getAudioSource(song, 'high');

        expect(source).not.toHaveProperty('replayGain');
    });

    // The host parses the tracks; the source hands NetEase's romanization on the line-timed track.
    it('hands NetEase romanization and translation on the lyrics track', async () => {
        vi.mocked(neteaseApi.getLyric).mockResolvedValue({
            lrc: { lyric: '[00:01.00]君のことが好き' },
            tlyric: { lyric: '[00:01.00]我喜欢你' },
            romalrc: { lyric: '[00:01.00]Kimi no koto ga suki' },
        } as any);

        await expect(lyrics().getLyrics(song)).resolves.toMatchObject({
            main: {
                format: 'lrc',
                text: '[00:01.00]君のことが好き',
                translationText: '[00:01.00]我喜欢你',
                romanizationText: '[00:01.00]Kimi no koto ga suki',
            },
            chorusRanges: [],
        });
        expect(neteaseApi.getLyric).toHaveBeenCalledWith(42);
    });

    it('normalizes search results and paging metadata', async () => {
        vi.mocked(neteaseApi.cloudSearch).mockResolvedValue({
            result: { songs: [rawSong], songCount: 2 },
        } as any);
        const page = await search().searchSongs('song', 1, 0);
        expect(page.items[0]).toMatchObject({ id: '42', title: 'Song' });
        expect(page).toMatchObject({ total: 2, hasMore: true, nextOffset: 1 });
    });

    // 歌手的 tns / alias 取自 2026-11-05 cloudsearch type 1 的实测回答。
    it('keeps the other spelling of the artists from cloudsearch for the lyric search', async () => {
        const withArtists = (ar: Array<{ name: string; tns?: string[]; alias?: string[] }>) => ({
            ...rawSong, ar, artists: ar.map((artist, index) => ({ id: index, name: artist.name })),
        });
        vi.mocked(neteaseApi.cloudSearch).mockResolvedValue({
            result: {
                songs: [
                    withArtists([{ name: '陈奕迅', tns: [], alias: ['Eason Chan'] }]),
                    withArtists([{ name: 'Oasis', tns: ['绿洲乐队'], alias: [] }]),
                    // 王菲的 alias 先列旧名「王靖雯」：要的是另一种文字的写法。
                    withArtists([{ name: '王菲', tns: [], alias: ['王靖雯', 'Faye Wong', 'Shirley Wong'] }, { name: '那英', tns: [], alias: [] }]),
                    withArtists([{ name: '周杰伦', tns: [], alias: ['周董'] }]),
                ],
                songCount: 4,
            },
        } as any);
        const page = await search().searchSongs('song', 4, 0);
        const other = (index: number) => lyrics().getAlternateArtistName!(page.items[index]);

        await expect(other(0)).resolves.toBe('Eason Chan');
        await expect(other(1)).resolves.toBe('绿洲乐队');
        await expect(other(2)).resolves.toBe('Faye Wong, 那英');
        await expect(other(3)).resolves.toBeNull();
        expect(page.items[3].id).toBe('42');
        // The other spelling travels on the song's data, which the host stores and hands back.
        expect(page.items[0].data).toMatchObject({ otherArtistNames: 'Eason Chan' });
        await expect(lyrics().getAlternateArtistName!(song)).resolves.toBeNull();
    });

    // 字段取自 2026-10-31 cloudsearch type 10 / 1000 的实测回答（裁剪过）。
    it('searches albums and playlists through cloudsearch and normalizes them as collections', async () => {
        vi.mocked(neteaseApi.cloudSearch).mockResolvedValueOnce({
            result: {
                albums: [{
                    id: 18909, name: 'Partners 拍档', type: '专辑', size: 13, publishTime: 1019750400000,
                    picUrl: 'https://p4.music.126.net/cover.jpg', company: '北京亚歆',
                    artists: [{ id: 6452, name: '周杰伦' }, { id: 12203406, name: '方文山' }],
                }],
                albumCount: 592,
            },
        } as any);
        const albums = await search().searchAlbums!('周杰伦', 30, 0);
        expect(neteaseApi.cloudSearch).toHaveBeenLastCalledWith('周杰伦', 30, 0, 10);
        expect(albums).toMatchObject({ total: 592, hasMore: true, nextOffset: 1 });
        expect(albums.items[0]).toMatchObject({
            id: '18909', type: 'album', name: 'Partners 拍档', trackCount: 13,
            coverUrl: 'https://p4.music.126.net/cover.jpg', publishedAt: 1019750400000,
            artists: [{ name: '周杰伦' }, { name: '方文山' }],
        });

        vi.mocked(neteaseApi.cloudSearch).mockResolvedValueOnce({
            result: {
                playlists: [{
                    id: 6792103822, name: '周杰伦-Jay', coverImgUrl: 'http://p1.music.126.net/list.jpg', trackCount: 144,
                    playCount: 34324836, creator: { nickname: 'Buradarrr', userId: 361038766 },
                }],
                playlistCount: 1,
            },
        } as any);
        const playlists = await search().searchPlaylists!('周杰伦', 30, 0);
        expect(neteaseApi.cloudSearch).toHaveBeenLastCalledWith('周杰伦', 30, 0, 1000);
        expect(playlists).toMatchObject({ total: 1, hasMore: false, nextOffset: 1 });
        expect(playlists.items[0]).toMatchObject({
            id: '6792103822', type: 'playlist', trackCount: 144, playCount: 34324836,
            creator: { nickname: 'Buradarrr' },
        });
    });

    // `/song/detail` takes many ids: songs looked up together go 50 to a request, one request after another.
    it('looks many songs up 50 to a request, in the order of the ids, null for one NetEase does not have', async () => {
        const detail = (id: number) => ({ ...rawSong, id, name: `Song ${id}` });
        let running = 0;
        let most = 0;
        vi.mocked(neteaseApi.getSongDetail).mockImplementation(async (ids: number[] | number) => {
            running += 1;
            most = Math.max(most, running);
            await new Promise(resolve => setTimeout(resolve, 1));
            running -= 1;
            // NetEase leaves out an id it has no song by, and need not answer in the order asked.
            const asked = (Array.isArray(ids) ? ids : [ids]).filter(id => id !== 404);
            return { songs: asked.reverse().map(detail) } as any;
        });
        const ids = [...Array.from({ length: 119 }, (_, index) => index + 1), 404];
        ids.splice(3, 0, 2);

        const found = await songs().getSongs!([...ids.map(String), 'not-a-number']);

        expect(vi.mocked(neteaseApi.getSongDetail).mock.calls.map(([asked]) => (asked as number[]).length)).toEqual([50, 50, 20]);
        expect(most).toBe(1);
        expect(found).toHaveLength(ids.length + 1);
        expect(found[0]).toMatchObject({ id: '1', title: 'Song 1' });
        expect(found[3]?.title).toBe('Song 2');
        expect(found[ids.length - 2]?.title).toBe('Song 119');
        expect(found.slice(-2)).toEqual([null, null]);
    });

    // A refusing answer says nothing of which songs NetEase has: the call fails, it does not answer
    // "none of these" (a lookup would take every id for gone). `/song/detail` still leaves `songs`
    // on it, empty (netease.ts's getSongDetail).
    it.each([
        ['the local service cannot reach NetEase', { code: 502, msg: 'getaddrinfo ENOTFOUND interfacepc.music.163.com' }, 'unavailable'],
        ['NetEase refuses the request', { code: -462, message: '绑定手机号后才能继续操作' }, 'unavailable'],
        ['the session is signed out', { code: 301 }, 'auth-required'],
    ])('rejects a batch when %s, instead of answering null for every id', async (_label, response, errorCode) => {
        vi.mocked(neteaseApi.getSongDetail).mockResolvedValue({ ...response, songs: [] } as any);
        await expect(songs().getSongs!(['1', '2'])).rejects.toMatchObject({
            code: errorCode,
            cause: { code: response.code },
        });
    });

    it('rejects when a later batch is refused, though an earlier one was answered', async () => {
        vi.mocked(neteaseApi.getSongDetail)
            .mockResolvedValueOnce({ code: 200, songs: [{ ...rawSong, id: 1 }] } as any)
            .mockResolvedValueOnce({ code: 502, songs: [] } as any);
        const ids = Array.from({ length: 51 }, (_, index) => String(index + 1));

        await expect(songs().getSongs!(ids)).rejects.toMatchObject({ code: 'unavailable' });
        expect(neteaseApi.getSongDetail).toHaveBeenCalledTimes(2);
    });

    // The host hands it groups of this many, each its own request through the caller's runner.
    it('says how many ids one song detail request carries', () => {
        expect(songs().songsPerRequest).toBe(NETEASE_SONG_DETAIL_BATCH);
        expect(NETEASE_SONG_DETAIL_BATCH).toBe(50);
    });

    it('normalizes album collection metadata into provider fields', async () => {
        vi.mocked(neteaseApi.getArtistAlbums).mockResolvedValue({
            hotAlbums: [{
                id: 7,
                name: 'Album',
                picUrl: 'https://example.test/album.jpg',
                artist: { id: 9, name: 'Artist' },
                alias: ['Alias'],
                publishTime: 1704067200000,
                company: 'Publisher',
            }],
            more: false,
        } as any);

        const page = await catalog().getArtistAlbums!('9', 10, 0);
        expect(page.items[0]).toMatchObject({
            id: '7',
            coverUrl: 'https://example.test/album.jpg',
            artists: [{ id: '9', name: 'Artist' }],
            aliases: ['Alias'],
            publishedAt: 1704067200000,
            publisher: 'Publisher',
        });
    });

    it("pages an artist's songs with the whole count NetEase answers (#918)", async () => {
        vi.mocked(neteaseApi.getArtistSongs).mockResolvedValue({ songs: [{ id: 1, name: 'One', ar: [], al: { id: 0, name: '' } }], more: true, total: 418 } as any);
        await expect(catalog().getArtistSongs!('9', 50, 50)).resolves.toMatchObject({ hasMore: true, nextOffset: 51, total: 418 });
        expect(neteaseApi.getArtistSongs).toHaveBeenCalledWith(9, 50, 50);

        // 没给总数（或给的不是正数）时不编一个出来：补页照 more 走。
        vi.mocked(neteaseApi.getArtistSongs).mockResolvedValue({ songs: [], more: false, total: '0' } as any);
        const page = await catalog().getArtistSongs!('9', 50, 0);
        expect(page.total).toBeUndefined();
        expect(page.hasMore).toBe(false);
    });

    it('reads an album as an album whatever release type NetEase gives it', async () => {
        vi.mocked(neteaseApi.getAlbum).mockResolvedValue({
            album: { id: 7, name: 'Album', type: '专辑', subType: '录音室版', size: 10 },
            songs: [],
        } as any);
        vi.mocked(neteaseApi.getArtistAlbums).mockResolvedValue({
            hotAlbums: [{ id: 8, name: 'Single', type: 'EP/Single' }, { id: 9, name: 'LP', type: '专辑' }],
            more: false,
        } as any);

        await expect(catalog().getAlbumDetail!('7')).resolves.toMatchObject({ id: '7', type: 'album' });
        const page = await catalog().getArtistAlbums!('3', 10, 0);
        expect(page.items.map((album) => album.type)).toEqual(['album', 'album']);
    });

    // As for the song details: a refusal says nothing of whether the album or the artist is there. It
    // used to come back as the collection asked with (an album) or null (an artist), which a caller that
    // asks with an id alone reads as "no such album / artist".
    it.each([
        ['the local service cannot reach NetEase', { code: 502, msg: 'getaddrinfo ENOTFOUND interfacepc.music.163.com' }, 'unavailable'],
        ['NetEase refuses the request', { code: -462, message: '绑定手机号后才能继续操作' }, 'unavailable'],
        ['the session is signed out', { code: 301 }, 'auth-required'],
    ])('rejects an album or artist detail when %s, instead of answering none', async (_label, response, errorCode) => {
        vi.mocked(neteaseApi.getAlbum).mockResolvedValue(response as any);
        vi.mocked(neteaseApi.getArtistDetail).mockResolvedValue(response as any);
        const asked: FoliumSourceCollection = { id: '7', type: 'album', name: '' };
        await expect(catalog().getAlbumDetail!('7', asked)).rejects.toMatchObject({
            code: errorCode,
            cause: { code: response.code },
        });
        await expect(catalog().getArtistDetail!('9')).rejects.toMatchObject({
            code: errorCode,
            cause: { code: response.code },
        });
    });

    it('still answers none for an album or artist NetEase answers without one', async () => {
        const asked: FoliumSourceCollection = { id: '7', type: 'album', name: 'Kept' };
        vi.mocked(neteaseApi.getAlbum).mockResolvedValue({ code: 200, songs: [] } as any);
        vi.mocked(neteaseApi.getArtistDetail).mockResolvedValue({ code: 200, data: {} } as any);
        // The collection asked with comes back as it was.
        await expect(catalog().getAlbumDetail!('7', asked)).resolves.toEqual(asked);
        await expect(catalog().getArtistDetail!('9')).resolves.toBeNull();
    });

    it('normalizes artist and full album biographies into the unified description field', async () => {
        vi.mocked(neteaseApi.getArtistDetail).mockResolvedValue({
            data: {
                artist: {
                    id: 9,
                    name: 'Artist',
                    briefDesc: 'Artist biography',
                    musicSize: 12,
                    albumSize: 3,
                },
            },
        } as any);
        vi.mocked(neteaseApi.getAlbum).mockResolvedValue({
            album: {
                id: 7,
                name: 'Album',
                picUrl: 'https://example.test/album.jpg',
                briefDesc: 'Album biography',
                artist: { id: 9, name: 'Artist' },
                size: 10,
            },
            songs: [],
        } as any);

        await expect(catalog().getArtistDetail!('9')).resolves.toMatchObject({
            description: 'Artist biography',
        });
        await expect(catalog().getAlbumDetail!('7')).resolves.toMatchObject({
            description: 'Album biography',
            artists: [{ id: '9', name: 'Artist' }],
        });
    });

    it('maps personalized playlist copywriter into the unified description field', async () => {
        vi.mocked(neteaseApi.getPersonalizedPlaylists).mockResolvedValue({
            result: [{
                id: 7,
                name: 'Recommended Playlist',
                picUrl: 'https://example.test/playlist.jpg',
                copywriter: '猜你喜欢的歌单',
            }],
        } as any);

        const collections = await recommendations().getRecommendedCollections!(10);
        expect(collections[0]).toMatchObject({
            name: 'Recommended Playlist',
            description: '猜你喜欢的歌单',
        });
    });

    // What NetEase's answer means is said in neteaseFailure.ts; the source throws, and asks once: no
    // lower level on the client's side.
    it('throws what the song URL request threw where it never reached the API, or got no JSON back', async () => {
        const tagged = Object.assign(
            new Error('NetEase API request /song/url/v1 failed: fetch failed', { cause: new TypeError('fetch failed') }),
            { networkFailure: true },
        );
        vi.mocked(neteaseApi.getSongUrl).mockRejectedValue(tagged);
        const unreached = await audio().getAudioSource(song, 'high').catch((thrown: unknown) => thrown);
        expect(unreached).toBe(tagged);
        expect(describeNeteaseFailure('audio', unreached)).toEqual({ case: 'unreachable' });

        const unread = Object.assign(new Error('NetEase API /song/url/v1 returned HTTP 503 without a JSON body: (empty)'), { httpStatus: 503 });
        vi.mocked(neteaseApi.getSongUrl).mockRejectedValue(unread);
        const error = await audio().getAudioSource(song, 'high').catch((thrown: unknown) => thrown);
        expect(describeNeteaseFailure('audio', error)).toEqual({ case: 'unknown', httpStatus: 503 });
    });

    it.each([
        [{ code: 200, data: [{ url: null, code: -110, fee: 1 }] }, { case: 'subscription-required', code: '-110' }],
        [{ code: 200, data: [{ url: null, code: -110, fee: 4 }] }, { case: 'purchase-required', code: '-110' }],
        [{ code: 200, data: [{ url: null, code: -110, fee: 8 }] }, { case: 'entitlement-required', code: '-110' }],
        [{ code: 200, data: [{ url: null, code: 404 }] }, { case: 'no-audio', code: '404' }],
        [{ code: 200, data: [] }, { case: 'no-audio' }],
        [{ code: 301, msg: '需要登录' }, { code: '301', message: '需要登录' }],
    ])('throws for the song URL answer %j, which reads as %j', async (response, detail) => {
        vi.mocked(neteaseApi.getSongUrl).mockResolvedValue(response as any);
        const error = await audio().getAudioSource(song, 'high').catch((thrown: unknown) => thrown);
        expect(error).toBeInstanceOf(TestSourceError);
        expect(describeNeteaseFailure('audio', error)).toEqual(detail);
        expect(neteaseApi.getSongUrl).toHaveBeenCalledTimes(1);
    });

    it('decides availability from the privilege itself, not from isSongMarkedUnavailable', () => {
        // The mock of isSongMarkedUnavailable takes st === -200 alone; the source says unknown for -300, and for a -200
        // with a playable level.
        const withData = (data: NonNullable<FoliumSourceSong['data']>): FoliumSourceSong => ({ ...song, data });
        expect(songs().getAvailability!(withData({ privilege: { st: -300 } }))).toEqual({
            state: 'unknown',
            reason: 'restricted',
        });
        expect(songs().getAvailability!(withData({ privilege: { st: -200, pl: 320000 } }))).toEqual({
            state: 'unknown',
            reason: 'restricted',
        });
        expect(songs().getAvailability!(withData({ privilege: { st: -200, cs: true } }))).toEqual({
            state: 'unknown',
            reason: 'restricted',
        });
        expect(songs().getAvailability!(withData({
            privilege: { st: -200 },
            noCopyrightRcmd: { typeDesc: '其它版本可播' },
        }))).toEqual({ state: 'unavailable', reason: 'taken-down', label: '其它版本可播' });
        expect(songs().getAvailability!(song)).toEqual({ state: 'playable' });
    });

    // The host says what a failed lookup means: the source hands the error on.
    it('throws a failed replacement lookup as it was thrown', async () => {
        const unavailableSong: FoliumSourceSong = { ...song, data: { privilege: { st: -200 } } };
        const tagged = Object.assign(new Error('NetEase API request /song/copyright/rcmd failed: fetch failed'), { networkFailure: true });
        vi.mocked(neteaseApi.getUnavailableSongReplacement).mockRejectedValueOnce(tagged);
        await expect(songs().getReplacement!(unavailableSong)).rejects.toBe(tagged);
    });

    it('owns unavailable status and replacement normalization inside the source', async () => {
        const unavailableSong: FoliumSourceSong = { ...song, data: { privilege: { st: -200 } } };
        expect(songs().getAvailability!(unavailableSong)).toMatchObject({
            state: 'unavailable',
        });

        vi.mocked(neteaseApi.getUnavailableSongReplacement).mockResolvedValue({
            replacementSong: { ...rawSong, id: 43 },
            replacementSongId: 43,
            typeDesc: '版权替代版本',
        } as any);
        await expect(songs().getReplacement!(unavailableSong)).resolves.toMatchObject({
            label: '版权替代版本',
            song: { id: '43' },
        });
        expect(neteaseApi.getUnavailableSongReplacement).toHaveBeenLastCalledWith({ id: 42, privilege: { st: -200 }, noCopyrightRcmd: null });
    });

    it.each([
        [801, 'waiting'],
        [802, 'scanned'],
        [803, 'confirmed'],
        [800, 'expired'],
    ])('maps QR code %s to %s', async (code, state) => {
        vi.mocked(neteaseApi.checkQr).mockResolvedValue({ code } as any);
        await expect(auth().checkLogin!('key')).resolves.toMatchObject({ state });
    });

    // NetEase's own 502, which its docs say can follow a scan: the local backend hands it on with HTTP 200
    // (util/request.js lets 502 through as an answer), so it reaches checkLogin as an answer, not a throw.
    it('keeps NetEase\'s code and words on an unmapped QR response', async () => {
        vi.mocked(neteaseApi.checkQr).mockResolvedValue({ code: 502, message: 'NetEase said 502' } as any);
        await expect(auth().checkLogin!('key')).resolves.toEqual({
            state: 'error',
            message: 'code 502: NetEase said 502',
            failure: { code: '502', message: 'NetEase said 502' },
        });
    });

    // The local backend could not reach NetEase (a reset connection, a refused proxy): it answers HTTP 502,
    // and the code is still good at NetEase, so the window checks again.
    it.each(['read ECONNRESET', 'socket hang up', 'connect ECONNREFUSED 127.0.0.1:7890'])(
        'reads a check the local backend answered 502 (%s) as a passing error, with the backend\'s words',
        async msg => {
            vi.mocked(neteaseApi.checkQr).mockRejectedValue(new NeteaseLoginHttpError(502, { code: 502, msg }));
            await expect(auth().checkLogin!('key')).resolves.toEqual({
                state: 'error',
                message: `HTTP 502: code 502: ${msg}`,
                failure: { httpStatus: 502, code: '502', message: msg },
                transient: true,
            });
        },
    );

    it('throws instead of handing out an empty QR key or image, carrying the backend response', async () => {
        vi.mocked(neteaseApi.getQrKey).mockResolvedValue({ code: 200, data: { unikey: 'k1' } } as any);
        await expect(auth().startLogin!()).resolves.toBe('k1');
        const refused = { code: 400, msg: 'no key' };
        vi.mocked(neteaseApi.getQrKey).mockResolvedValue(refused as any);
        await expect(auth().startLogin!()).rejects.toMatchObject({
            code: 'invalid-response',
            message: 'NetEase gave no QR key: code 400: no key',
            cause: refused,
        });

        vi.mocked(neteaseApi.createQr).mockResolvedValue({ code: 200, data: { qrimg: 'data:image/png;base64,AAAA' } } as any);
        await expect(auth().createQr!('k1')).resolves.toBe('data:image/png;base64,AAAA');
        vi.mocked(neteaseApi.createQr).mockResolvedValue({ code: 400, msg: 'key is required' } as any);
        await expect(auth().createQr!('k1')).rejects.toMatchObject({
            code: 'invalid-response',
            message: 'NetEase QR image request failed: code 400: key is required',
        });
    });
});

// 谁登录着：null 只在网易云自己说没有登录时给（宿主据此删掉保存的登录）。没问到的回答抛错，登录留着。
describe('the NetEase source login status', () => {
    const profile = { userId: 7, nickname: 'Listener' };
    const signedIn = { data: { code: 200, account: { id: 7 }, profile } };
    const account = { code: 200, account: { id: 7 }, profile };

    beforeEach(() => vi.clearAllMocks());

    it('names the user where both checks name the same one', async () => {
        vi.mocked(neteaseApi.getLoginStatus).mockResolvedValue(signedIn as any);
        vi.mocked(neteaseApi.getUserAccount).mockResolvedValue(account as any);
        await expect(auth().getLoginStatus()).resolves.toMatchObject({ id: '7', nickname: 'Listener' });
    });

    // What the local backend answers where it cannot reach NetEase (HTTP 502), and what NetEase refuses with.
    it.each([
        ['the local service cannot reach NetEase', { code: 502, msg: 'connect ECONNREFUSED 127.0.0.1:7890' }],
        ['NetEase answers a server error', { code: 503, msg: 'Request failed with status code 503' }],
        ['NetEase refuses the request', { code: -462, message: '绑定手机号后才能继续操作' }],
        ['NetEase answers another code', { code: 400 }],
    ])('rejects, instead of answering nobody, where %s', async (_label, response) => {
        const refusal = { code: 'unavailable', cause: { code: response.code } };
        vi.mocked(neteaseApi.getLoginStatus).mockResolvedValue(response as any);
        await expect(auth().getLoginStatus()).rejects.toMatchObject(refusal);
        expect(neteaseApi.getUserAccount).not.toHaveBeenCalled();

        vi.mocked(neteaseApi.getLoginStatus).mockResolvedValue(signedIn as any);
        vi.mocked(neteaseApi.getUserAccount).mockResolvedValue(response as any);
        await expect(auth().getLoginStatus()).rejects.toMatchObject(refusal);
    });

    it.each([301, 401, 403])('answers nobody where NetEase says code %s', async code => {
        vi.mocked(neteaseApi.getLoginStatus).mockResolvedValue({ code } as any);
        await expect(auth().getLoginStatus()).resolves.toBeNull();

        vi.mocked(neteaseApi.getLoginStatus).mockResolvedValue(signedIn as any);
        vi.mocked(neteaseApi.getUserAccount).mockResolvedValue({ code } as any);
        await expect(auth().getLoginStatus()).resolves.toBeNull();
    });

    it('answers nobody where NetEase answers without a profile', async () => {
        vi.mocked(neteaseApi.getLoginStatus).mockResolvedValue({ data: { code: 200, account: null, profile: null } } as any);
        await expect(auth().getLoginStatus()).resolves.toBeNull();

        vi.mocked(neteaseApi.getLoginStatus).mockResolvedValue(signedIn as any);
        vi.mocked(neteaseApi.getUserAccount).mockResolvedValue({ code: 200, account: null, profile: null } as any);
        await expect(auth().getLoginStatus()).resolves.toBeNull();
    });

    // A remote API's gateway answering on its own, or an empty answer: NetEase said nothing, so it is not nobody.
    it.each([
        ['an answer without a code', {}],
        ['a gateway error of its own', { error: { message: 'Bad Gateway' } }],
    ])('rejects, instead of answering nobody, where the answer is %s', async (_label, response) => {
        const refusal = { code: 'unavailable' };
        vi.mocked(neteaseApi.getLoginStatus).mockResolvedValue(response as any);
        await expect(auth().getLoginStatus()).rejects.toMatchObject(refusal);

        vi.mocked(neteaseApi.getLoginStatus).mockResolvedValue(signedIn as any);
        vi.mocked(neteaseApi.getUserAccount).mockResolvedValue(response as any);
        await expect(auth().getLoginStatus()).rejects.toMatchObject(refusal);
    });
});

// 网易云 `/user/playlist` 的「我喜欢的音乐」是 `specialType: 5`（数字）；首页特殊集合靠 isLiked 认它。
describe('the NetEase source user playlists', () => {
    beforeEach(() => vi.clearAllMocks());

    it('marks its own specialType 5 playlist as liked and leaves the rest alone', async () => {
        vi.mocked(neteaseApi.getUserPlaylists).mockResolvedValue({
            playlist: [
                { id: 11, name: 'amtx喜欢的音乐', specialType: 5, subscribed: false, creator: { userId: 7, nickname: 'amtx' } },
                { id: 12, name: '自建歌单', specialType: 0, subscribed: false, creator: { userId: 7, nickname: 'amtx' } },
                // 收藏来的别人的「喜欢的音乐」也是 5：不能当成自己的（移除会变成取消自己的喜欢）。
                { id: 13, name: '别人喜欢的音乐', specialType: 5, subscribed: true, creator: { userId: 8, nickname: 'other' } },
            ],
        } as any);

        const page = await library().getUserPlaylists!('7', 30, 0);

        expect(neteaseApi.getUserPlaylists).toHaveBeenCalledWith(7, 30, 0);
        expect(page.items.map(item => [item.id, item.isLiked])).toEqual([['11', true], ['12', undefined], ['13', undefined]]);
    });
});

describe('the NetEase source liked song ids', () => {
    beforeEach(() => vi.clearAllMocks());

    it('returns the ids of a successful response', async () => {
        vi.mocked(neteaseApi.getLikedSongs).mockResolvedValue({ code: 200, ids: [1, 2, 3] } as any);
        await expect(library().getLikedSongIds!('7')).resolves.toEqual({ ids: ['1', '2', '3'], whole: true });
        expect(neteaseApi.getLikedSongs).toHaveBeenCalledWith(7);
    });

    it('keeps an empty list when the account really likes nothing', async () => {
        vi.mocked(neteaseApi.getLikedSongs).mockResolvedValue({ code: 200, ids: [] } as any);
        await expect(library().getLikedSongIds!('7')).resolves.toEqual({ ids: [], whole: true });
    });

    // An error body must not read as "likes nothing": the caller would clear every heart.
    it.each([
        ['a server error', { code: 502 }, 'unavailable'],
        ['a missing ids list', { code: 200 }, 'unavailable'],
        ['no status code', { msg: 'busy' }, 'unavailable'],
        ['a signed-out session', { code: 301 }, 'auth-required'],
    ])('rejects %s instead of answering with no likes', async (_label, response, errorCode) => {
        vi.mocked(neteaseApi.getLikedSongs).mockResolvedValue(response as any);
        await expect(library().getLikedSongIds!('7')).rejects.toMatchObject({ code: errorCode });
    });

    it('counts the liked list by the list itself, in one request, and fails where the list cannot be read', async () => {
        vi.mocked(neteaseApi.getLikedSongs).mockResolvedValue({ code: 200, ids: [1, 2, 3] } as any);
        await expect(library().getLikedSongCount!('7')).resolves.toBe(3);
        expect(neteaseApi.getLikedSongs).toHaveBeenCalledTimes(1);

        // An error body is not a list of no songs.
        vi.mocked(neteaseApi.getLikedSongs).mockResolvedValue({ code: 502 } as any);
        await expect(library().getLikedSongCount!('7')).rejects.toMatchObject({ code: 'unavailable' });
    });
});

describe('the NetEase source listening reports', () => {
    const reported: FoliumSourceSong = {
        ...song,
        title: '歌名',
        artists: [{ id: '7', name: '歌手 A' }, { id: '8', name: '歌手 B' }],
    };

    beforeEach(() => vi.clearAllMocks());

    // The id must name a track of the catalogue: a play of anything else is a play of no song.
    it.each([
        ['a catalogue track', { id: '186016' }, true],
        ['a cloud-disk upload', { id: '186016', variant: 'cloud' }, false],
        ['an id that is not a number', { id: 'abc' }, false],
        ['the id zero', { id: '0' }, false],
    ])('takes a report of %s: %s', (_label, fields, expected) => {
        expect(reports().canReport!({ ...reported, ...fields })).toBe(expected);
    });

    it('sends the played seconds and never a source id', async () => {
        vi.mocked(neteaseApi.scrobbleV1).mockResolvedValue({ code: 200 } as any);

        await reports().report(reported, {
            playedSeconds: 45.6,
            totalSeconds: 240,
            quality: 'high',
        });

        const params = vi.mocked(neteaseApi.scrobbleV1).mock.calls[0][0];
        expect(params).toEqual({
            id: 42,
            time: 46,
            name: '歌名',
            artist: '歌手 A, 歌手 B',
            level: 'exhigh',
            bitrate: 320,
            total: 240,
        });
        expect(params).not.toHaveProperty('sourceid');
    });

    it.each([
        ['standard', 'standard', 128],
        ['high', 'exhigh', 320],
        ['lossless', 'lossless', 999],
        ['hires', 'hires', 1999],
    ] as const)('maps %s quality to level %s', async (quality, level, bitrate) => {
        vi.mocked(neteaseApi.scrobbleV1).mockResolvedValue({ code: 200 } as any);

        await reports().report(reported, { playedSeconds: 45, quality });

        expect(vi.mocked(neteaseApi.scrobbleV1).mock.calls[0][0]).toMatchObject({ level, bitrate });
    });

    it('rejects a report the account was not signed in for', async () => {
        vi.mocked(neteaseApi.scrobbleV1).mockResolvedValue({ code: 301 } as any);

        await expect(reports().report(reported, { playedSeconds: 45 }))
            .rejects.toMatchObject({ code: 'auth-required' });
    });

    it('rejects a response that carries no status code at all', async () => {
        // A gateway error page, or an API build with no /scrobble/v1 route: valid JSON, no `code`.
        vi.mocked(neteaseApi.scrobbleV1).mockResolvedValue({ message: 'Not Found' } as any);

        await expect(reports().report(reported, { playedSeconds: 45 }))
            .rejects.toMatchObject({ code: 'unavailable' });
    });

    it('rejects any other non-success code', async () => {
        vi.mocked(neteaseApi.scrobbleV1).mockResolvedValue({ code: 500 } as any);

        await expect(reports().report(reported, { playedSeconds: 45 }))
            .rejects.toMatchObject({ code: 'unavailable' });
    });

    const playlist: FoliumSourceCollection = { id: '7', name: 'P', type: 'playlist' };

    it('accepts a playlist change the API wraps as a success', async () => {
        vi.mocked(neteaseApi.updatePlaylistTracks).mockResolvedValue({ status: 200, body: { code: 200, trackIds: '[1,2]' } } as any);

        await expect(mutations().updatePlaylistTracks!('add', playlist, [{ ...song, id: '1' }, { ...song, id: '2' }])).resolves.toBeUndefined();
        expect(neteaseApi.updatePlaylistTracks).toHaveBeenCalledWith('add', 7, [1, 2]);
    });

    it('throws when NetEase refuses a playlist change behind an HTTP 200', async () => {
        // The API passes NetEase's refusal through as the body, with status 200 (a song already in the list).
        vi.mocked(neteaseApi.updatePlaylistTracks).mockResolvedValue({ code: 502, message: '歌单内歌曲重复' } as any);
        await expect(mutations().updatePlaylistTracks!('add', playlist, [{ ...song, id: '1' }]))
            .rejects.toMatchObject({ code: 'unavailable' });

        vi.mocked(neteaseApi.updatePlaylistTracks).mockResolvedValue({ code: 301 } as any);
        await expect(mutations().updatePlaylistTracks!('add', playlist, [{ ...song, id: '1' }]))
            .rejects.toMatchObject({ code: 'auth-required' });
    });

    it('reads the daily style groups and the pick the style songs were made for (#938)', async () => {
        vi.mocked(neteaseApi.getDailyStyleConfigs).mockResolvedValue({
            code: 200,
            data: {
                categorys: [
                    { categoryId: 1000, categoryName: '曲风', tagVOList: [{ categoryId: 1000, tagId: 10004, tagName: '电音' }, { tagName: 'no id' }] },
                    { categoryId: 3000, categoryName: '情绪', tagVOList: [] },
                ],
            },
        } as any);
        await expect(recommendations().getDailyStyleGroups!()).resolves.toEqual([
            { id: '1000', name: '曲风', tags: [{ id: '10004', name: '电音' }] },
        ]);

        vi.mocked(neteaseApi.getDailyStyleSongs).mockResolvedValue({
            code: 200,
            data: { tags: { categoryId: 1000, categoryName: '曲风', tagVOList: [{ tagId: 10004, tagName: '电音' }, { tagId: 10015, tagName: '二次元' }] } },
            songs: [rawSong],
        } as any);
        const answer = await recommendations().getDailyStyleSongs!();
        expect(answer.selection).toEqual({ groupId: '1000', tagIds: ['10004', '10015'] });
        expect(answer.songs).toHaveLength(1);

        vi.mocked(neteaseApi.getDailyStyleSongs).mockResolvedValue({ code: 200, data: { tags: null }, songs: [] } as any);
        await expect(recommendations().getDailyStyleSongs!()).resolves.toEqual({ songs: [], selection: null });
    });

    it('saves a daily style pick as numbers and throws when NetEase refuses it (#938)', async () => {
        vi.mocked(neteaseApi.setDailyStyle).mockResolvedValue({ code: 200, data: { saveSuccess: true } } as any);
        await recommendations().setDailyStyle!({ groupId: '1000', tagIds: ['10004', '10015'] });
        expect(neteaseApi.setDailyStyle).toHaveBeenCalledWith(1000, [10004, 10015]);

        vi.mocked(neteaseApi.setDailyStyle).mockResolvedValue({ code: 200, data: { saveSuccess: false } } as any);
        await expect(recommendations().setDailyStyle!({ groupId: '1000', tagIds: ['10004'] })).rejects.toBeInstanceOf(TestSourceError);
        vi.mocked(neteaseApi.setDailyStyle).mockResolvedValue({ code: 301 } as any);
        await expect(recommendations().setDailyStyle!({ groupId: '1000', tagIds: ['10004'] })).rejects.toMatchObject({ code: 'auth-required' });
    });
});

describe('the NetEase source listening ranking', () => {
    beforeEach(() => vi.clearAllMocks());

    const listener: FoliumSourceUser = { id: '7', nickname: 'Listener', avatarUrl: 'https://img.test/avatar.jpg' };
    // `/user/record`'s rows, as the upstream module names them: { playCount, score, song }.
    const row = (id: number, playCount: unknown, cover?: string) => ({
        playCount, score: 100,
        song: { id, name: `Song ${id}`, ar: [], album: { id: 1, name: 'Album', ...(cover ? { coverUrl: cover } : {}) }, dt: 1000 },
    });

    it('asks type 1 for the last week and 0 for all time, and makes an entry a span that has songs', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        vi.mocked(neteaseApi.getUserRecord).mockImplementation(async (_uid: number, type: 0 | 1) => (type === 1
            ? { code: 200, weekData: [row(1, 12, 'https://img.test/1.jpg'), row(2, 3)] }
            : { code: 200, allData: [] }) as any);

        const entries = await library().getListeningRankCollections!(listener);

        expect(vi.mocked(neteaseApi.getUserRecord).mock.calls).toEqual([[7, 1], [7, 0]]);
        expect(entries).toEqual([expect.objectContaining({
            id: 'listening-rank-week-7', type: 'listening_rank', listeningRank: 'week',
            trackCount: 2, coverUrl: 'https://img.test/1.jpg', isOwned: false, creator: listener,
        })]);
    });

    it('fails where NetEase refuses, -2 (无权限访问, as an anonymous request is answered) too, rather than reading no songs', async () => {
        const entry: FoliumSourceCollection = {
            id: 'listening-rank-week-7', type: 'listening_rank', name: 'Week', listeningRank: 'week', creator: listener,
        };
        vi.mocked(neteaseApi.getUserRecord).mockResolvedValue({ code: -2, msg: '无权限访问' } as any);
        await expect(library().getListeningRankCollections!(listener)).rejects.toMatchObject({ code: 'unavailable', cause: { code: -2 } });
        await expect(catalog().getListeningRankTracks!('week', 10, 0, entry)).rejects.toMatchObject({ code: 'unavailable' });

        vi.mocked(neteaseApi.getUserRecord).mockResolvedValue({ code: 301 } as any);
        await expect(library().getListeningRankCollections!(listener)).rejects.toMatchObject({ code: 'auth-required' });

        vi.mocked(neteaseApi.getUserRecord).mockResolvedValue({ code: 200 } as any);
        await expect(library().getListeningRankCollections!(listener)).rejects.toMatchObject({ code: 'invalid-response' });
    });

    it("reads the entry's user's songs in NetEase's order, each with its play count, a page a slice", async () => {
        vi.mocked(neteaseApi.getUserRecord).mockResolvedValue({ code: 200, allData: [row(5, 40), row(6, '9'), row(7, null)] } as any);
        const entry: FoliumSourceCollection = {
            id: 'listening-rank-all-7', type: 'listening_rank', name: 'All', listeningRank: 'all', creator: listener,
        };

        const first = await catalog().getListeningRankTracks!('all', 2, 0, entry);
        expect(neteaseApi.getUserRecord).toHaveBeenCalledWith(7, 0);
        expect(first.items.map(item => [item.id, item.row?.listenCount])).toEqual([['5', 40], ['6', 9]]);
        expect(first).toMatchObject({ total: 3, hasMore: true, nextOffset: 2 });

        const rest = await catalog().getListeningRankTracks!('all', 2, 2, entry);
        expect(rest.items.map(item => item.id)).toEqual(['7']);
        expect(rest.items[0].row ?? {}).not.toHaveProperty('listenCount');
        expect(rest).toMatchObject({ hasMore: false, nextOffset: 3 });

        await expect(catalog().getListeningRankTracks!('all', 2, 0, { ...entry, creator: undefined }))
            .rejects.toMatchObject({ code: 'invalid-response' });
    });
});
