import type { FoliumSourceCollection, FoliumSourceFmCatalog, FoliumSourceSong } from '@folia/folium';
import { NETEASE_ONLINE_REQUEST_LIMIT_MS, NETEASE_SONG_DETAIL_BATCH, neteaseApi, resolveNeteaseSongAvailability, withOnlineRequestLimit, type NeteaseAnswer } from './netease';
import { isNeteaseError, neteaseEnv, neteaseError, neteaseText, neteaseTextKey, readNeteaseCookie, type RadioPlayback } from './neteaseEnv';
import { isRefusedNeteaseAnswer, neteaseAnswerError } from './neteaseFailure';

// A Heartbeat station and a queue started from the desktop player share the feed, not their cursors.
export const HEARTBEAT_STATION = 'heartbeat';

export const heartbeatCatalog = (): FoliumSourceFmCatalog => ({
    name: neteaseTextKey('heartbeat.station'),
    modes: [{ id: 'DEFAULT', label: neteaseTextKey('heartbeat.name'), keywords: ['heartbeat', 'xindong', 'xd'] }],
    scenes: [],
    categories: [],
});

type LikedPlaylist = { id: number; coverUrl?: string };
type Cursor = { start: number; anchor: number; recent: number[] };
type Stream = { cursor?: Cursor; keepCurrent?: boolean };
type Session = {
    cookie: string;
    playlist?: Promise<LikedPlaylist | null>;
    cursor?: Cursor;
    pending?: { key: string; songs: Promise<FoliumSourceSong[]> };
};

const validId = (raw: unknown): number | null => {
    if (typeof raw !== 'number' && !(typeof raw === 'string' && /^\d+$/.test(raw))) return null;
    const id = Number(raw);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
};

// Every request for a batch belongs to one sign-in. A late result cannot become the
// next account's starting point, even when the source was disposed and enabled again.
let active: Session | undefined;
export const resetHeartbeat = (): void => { active = undefined; };

const session = (): Session | undefined => {
    const cookie = readNeteaseCookie();
    if (!cookie) resetHeartbeat();
    else if (active?.cookie !== cookie) active = { cookie };
    return active;
};

const signedOut = () => neteaseError('auth-required', 'NetEase Heartbeat needs a signed-in account');
const currentSession = (owner: Session) => active === owner && owner.cookie === readNeteaseCookie();

const checked = (owner: Session, response: NeteaseAnswer, what: string): NeteaseAnswer => {
    if (!currentSession(owner)) throw signedOut();
    if (!response || typeof response !== 'object') throw neteaseError('invalid-response', `NetEase returned no answer for ${what}`);
    if (isRefusedNeteaseAnswer(response)) throw neteaseAnswerError(response, what);
    return response;
};

type OwnLikes = (item: unknown, userId: string) => boolean;

const readLikes = async (owner: Session, isOwnLikes: OwnLikes, signal: AbortSignal): Promise<LikedPlaylist | null> => {
    const account = checked(owner, await neteaseApi.getUserAccount(signal), 'the signed-in account');
    const userId = validId(account.profile?.userId);
    if (!userId || (account.account?.id != null && validId(account.account.id) !== userId)) throw signedOut();

    const limit = 100;
    const pages = new Set<unknown>();
    for (let offset = 0; ; ) {
        signal.throwIfAborted();
        const page = checked(owner, await neteaseApi.getUserPlaylists(userId, limit, offset, signal), 'the user playlists');
        const items = page.playlist;
        if (!Array.isArray(items)) throw neteaseError('invalid-response', 'NetEase returned no playlists');
        const liked = items.find(item => isOwnLikes(item, String(userId)));
        if (liked) {
            const id = validId(liked.id);
            if (!id || liked.trackCount === 0) return null;
            return { id, ...(liked.coverImgUrl ? { coverUrl: liked.coverImgUrl } : {}) };
        }
        // Stop on servers that ignore offset or report another page after the last one.
        if (!items.length || !(page.more ?? items.length === limit) || pages.has(items[0]?.id)) return null;
        pages.add(items[0]?.id);
        offset += items.length;
    }
};

// The home feed waits for the station and playlists together. Budget the entire
// optional discovery, including pagination, and let the next refresh retry a failure.
const OPTIONAL_LOOKUP_MS = 3000;
const likedPlaylist = (owner: Session, isOwnLikes: OwnLikes, timeout = NETEASE_ONLINE_REQUEST_LIMIT_MS): Promise<LikedPlaylist | null> => {
    owner.playlist ??= withOnlineRequestLimit(signal => readLikes(owner, isOwnLikes, signal), timeout).then(playlist => {
        if (!playlist) owner.playlist = undefined;
        return playlist;
    }).catch(error => {
        owner.playlist = undefined;
        throw error;
    });
    return owner.playlist;
};

export const heartbeatCard = async (isOwnLikes: OwnLikes): Promise<FoliumSourceCollection | null> => {
    const owner = session();
    if (!owner) return null;
    // Folia caches a successful radio page even if an optional card is missing.
    // Keep the entry on a transient failure. Clicking it rechecks the account
    // and its likes with the full request budget, before touching the queue.
    const playlist = await likedPlaylist(owner, isOwnLikes, OPTIONAL_LOOKUP_MS)
        .catch(error => isNeteaseError(error, 'auth-required') ? null : undefined);
    if (playlist === null || !currentSession(owner)) return null;
    return {
        id: `station-${HEARTBEAT_STATION}`,
        type: 'radio',
        name: neteaseText('heartbeat.name'),
        description: neteaseText('heartbeat.description'),
        ...(playlist?.coverUrl ? { coverUrl: playlist.coverUrl } : {}),
        personalFm: { mode: 'DEFAULT', scene: null, station: HEARTBEAT_STATION },
    };
};

const playable = (raw: NeteaseAnswer): boolean => (
    validId(raw?.id) !== null && resolveNeteaseSongAvailability(raw).state !== 'unavailable'
);

// NetEase can return U+2062 for the title, artist and album, even in /song/detail.
// Test for a visible title without stripping joiners or selectors from real names.
export const visibleTitle = (name: unknown): boolean =>
    typeof name === 'string' && /[^\s\p{Default_Ignorable_Code_Point}\p{Cc}]/u.test(name);
const hasTitle = (song: NeteaseAnswer): boolean => visibleTitle(song.name);

const pickSeed = async (owner: Session, playlistId: number, current: number | null): Promise<NeteaseAnswer | undefined> => {
    const detail = checked(owner, await neteaseApi.getPlaylistDetail(playlistId), 'the liked playlist');
    const playlist = detail.playlist;
    if (!Array.isArray(playlist?.tracks)) throw neteaseError('invalid-response', 'NetEase returned no liked tracks');
    const preview: NeteaseAnswer[] = playlist.tracks;
    const tracks = preview.filter(track => playable(track) && hasTitle(track));
    const playing = tracks.find(track => track.id === current);
    if (playing) return playing;
    const fallback = tracks[Math.floor(Math.random() * tracks.length)];
    // Large playlists return only a preview. Only look beyond it for a liked
    // current song or when none of the preview can play. Bound the entire search.
    const known = new Set(preview.filter(track => !playable(track) || hasTitle(track)).map(track => track.id));
    const missing = new Set<number>();
    const trackIds = Array.isArray(playlist.trackIds) ? playlist.trackIds : [];
    for (const entry of [...preview, ...trackIds]) {
        const id = validId(entry?.id);
        if (id && !known.has(id) && (!fallback || id === current)) missing.add(id);
    }
    if (!missing.size) return fallback;
    const ids = current && missing.delete(current) ? [current, ...missing] : [...missing];
    return withOnlineRequestLimit(async signal => {
        for (let i = 0; i < ids.length; i += NETEASE_SONG_DETAIL_BATCH) {
            signal.throwIfAborted();
            const batch = ids.slice(i, i + NETEASE_SONG_DETAIL_BATCH);
            const result = checked(owner, await neteaseApi.getSongDetail(batch, signal), 'the liked songs');
            const available = (result.songs as NeteaseAnswer[]).filter(song => batch.includes(song.id) && playable(song) && hasTitle(song));
            if (available.length) return available.find(song => song.id === current) ?? available[0];
        }
        return fallback;
    }, fallback ? OPTIONAL_LOOKUP_MS : NETEASE_ONLINE_REQUEST_LIMIT_MS).catch(error => {
        if (!fallback || isNeteaseError(error, 'auth-required')) throw error;
        return fallback;
    });
};

type NormalizeSong = (value: unknown) => FoliumSourceSong;

// Keep each id's first position, but let a readable duplicate fill an empty slot.
// The radio requests ten rows. A single, bounded detail lookup is enough, and a
// failed lookup should not discard the rest of the recommendations.
async function fillTitles(owner: Session, rows: Map<number, NeteaseAnswer>) {
    const ids = [...rows.values()].filter(row => !hasTitle(row)).map(row => row.id).slice(0, NETEASE_SONG_DETAIL_BATCH);
    if (!ids.length) return;
    try {
        const response = await withOnlineRequestLimit(signal => neteaseApi.getSongDetail(ids, signal), OPTIONAL_LOOKUP_MS);
        const details = checked(owner, response, 'Heartbeat song details');
        for (const song of details.songs) {
            if (!ids.includes(song.id) || !playable(song) || !hasTitle(song)) continue;
            const original = rows.get(song.id)!;
            if (!hasTitle(original)) rows.set(song.id, { ...song, privilege: song.privilege ?? original.privilege });
        }
    } catch (error) {
        if (isNeteaseError(error, 'auth-required')) throw error;
    }
}

// A listener may remove earlier songs, including the original seed. Recognize
// a remaining end of the radio without treating uncommitted batches as heard.
const continuation = (cursor: Cursor | undefined, playback: RadioPlayback | undefined) => {
    if (!cursor || !playback) return cursor;
    const belongs = (id: number | null) => id !== null && (
        id === cursor.start || id === cursor.anchor || cursor.recent.includes(id)
    );
    return belongs(validId(playback.first)) || belongs(validId(playback.last)) ? cursor : undefined;
};

const nextBatch = async (
    owner: Session, playback: RadioPlayback | undefined, cursor: Cursor | undefined,
    isOwnLikes: OwnLikes, normalize: NormalizeSong, superseded: () => boolean, stream: Stream,
): Promise<FoliumSourceSong[]> => {
    const playlist = await likedPlaylist(owner, isOwnLikes);
    if (!currentSession(owner)) throw signedOut();
    if (superseded()) return [];
    const seed = playlist && !cursor ? await pickSeed(owner, playlist.id, validId(playback?.current)) : undefined;
    if (!currentSession(owner)) throw signedOut();
    if (superseded()) return [];
    const start = cursor?.start ?? validId(seed?.id);
    if (!playlist || !start) {
        owner.playlist = undefined;
        neteaseEnv().notify?.({ type: 'info', text: neteaseTextKey('heartbeat.emptyLikes') });
        return [];
    }
    const last = cursor ? validId(playback?.last) ?? cursor.recent.at(-1)! : start;
    const answer = checked(owner, await neteaseApi.getHeartbeatSongs(last, playlist.id, start), 'Heartbeat');
    if (superseded()) return [];
    if (Number(answer.code) !== 200 || !Array.isArray(answer.data)) {
        throw neteaseError('invalid-response', 'NetEase returned no Heartbeat list');
    }

    // Desktop lookahead can discard a completed request after the listener skips.
    // Only the host knows which answers actually reached its queue (freshFmSongs).
    const seen = new Set([start, last, ...(!playback && cursor ? cursor.recent : [])]);
    const candidates = new Map<number, NeteaseAnswer>();
    let valid = false;
    for (const row of answer.data) {
        // Only songInfo.id identifies the track. The outer id can refer to
        // the recommendation, and the cloud parser would prefer simpleSong.
        const raw = row?.songInfo;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const id = validId(raw.id);
        if (!id) continue;
        valid = true;
        const song = { ...raw, id, simpleSong: undefined, privilege: raw.privilege ?? row.privilege };
        if (seen.has(id) || !playable(song)) continue;
        const previous = candidates.get(id);
        if (!previous || (!hasTitle(previous) && hasTitle(song))) candidates.set(id, song);
    }
    if (!valid && answer.data.length) throw neteaseError('invalid-response', 'NetEase returned no valid Heartbeat songs');
    await fillTitles(owner, candidates);
    if (!currentSession(owner)) throw signedOut();
    if (superseded()) return [];
    const songs = [...candidates.values()].filter(hasTitle).map(normalize);
    if (!songs.length) {
        if (!cursor) neteaseEnv().notify?.({ type: 'info', text: neteaseTextKey('heartbeat.emptyRecommendations') });
        return [];
    }
    // Folia also deduplicates against the live queue. Keep a bounded history for web
    // and never advance it on an empty/failed batch or return the seed by itself.
    stream.cursor = {
        start,
        anchor: cursor ? validId(playback?.first) ?? cursor.anchor : start,
        recent: [...(cursor?.recent ?? []), ...songs.map(song => Number(song.id))].slice(-100),
    };
    // Only the library station starts the seed. The player's current song
    // stays where it is, whether it was a liked seed or not.
    return seed && !stream.keepCurrent ? [normalize(seed), ...songs] : songs;
};

export const heartbeatSongs = async (isOwnLikes: OwnLikes, normalize: NormalizeSong): Promise<FoliumSourceSong[]> => {
    const owner = session();
    if (!owner) throw signedOut();
    // A manual next can share an in-flight prefetch, but a new launch from a
    // different queue must choose its own seed and retire the old result.
    const playback = neteaseEnv().radioPlayback?.();
    const cursor = continuation(owner.cursor, playback);
    const key = cursor ? `refill:${cursor.start}:${playback?.last}` : `launch:${playback?.current}`;
    if (owner.pending?.key === key) return owner.pending.songs;
    const superseded = (): boolean => owner.pending?.songs !== songs;
    const songs: Promise<FoliumSourceSong[]> = nextBatch(owner, playback, cursor, isOwnLikes, normalize, superseded, owner).catch(error => {
        if (superseded()) return [];
        if (currentSession(owner)) {
            if (isNeteaseError(error, 'auth-required')) resetHeartbeat();
            neteaseEnv().notify?.({ type: 'error', text: neteaseTextKey('heartbeat.failed') });
        }
        throw error;
    }).finally(() => { if (!superseded()) owner.pending = undefined; });
    owner.pending = { key, songs };
    return songs;
};

// A progress button cannot start a host FM session without starting a new song.
// Keep the current audio and only ask for the songs that should follow it.
export function queueHeartbeat(isOwnLikes: OwnLikes, normalize: NormalizeSong) {
    const owner = session();
    const stream: Stream = { keepCurrent: true };
    return async (playback: RadioPlayback, cancelled: () => boolean) => {
        if (!owner || !currentSession(owner)) throw signedOut();
        const batch = await nextBatch(owner, playback, stream.cursor, isOwnLikes, normalize, cancelled, stream);
        if (!currentSession(owner)) throw signedOut();
        return batch;
    };
}
