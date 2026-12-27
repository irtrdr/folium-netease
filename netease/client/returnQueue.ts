import type { FoliumPlaybackService, FoliumQueueSnapshot, FoliumSong } from '@folia/folium';

// A queue snapshot only lives in this window. Folium issues at most 500 refs
// per page and will only accept a replacement while every ref still resolves.
export type QueueSnapshot = { songs: FoliumSong[]; index: number };
export const sameSong = (a?: FoliumSong | null, b?: FoliumSong | null): boolean => Boolean(a && b
    && (a.ref && a.ref === b.ref || a.source === b.source && a.id !== null && a.id === b.id));

export function readQueue(player: FoliumPlaybackService, page: FoliumQueueSnapshot): QueueSnapshot | null {
    if (page.length > 5000 || page.kind === 'stage') return null;
    const songs: FoliumSong[] = [];
    while (songs.length < page.length) {
        const next = player.getQueue({ offset: songs.length, limit: 500 });
        if (next.version !== page.version || !next.items.length || next.items.some(row => !row.song.ref)) return null;
        songs.push(...next.items.map(row => row.song));
    }
    return { songs, index: page.currentIndex };
}

/** Insert the playing song before the return point until playback leaves it.
 * The host locates the first occurrence, so move a match instead of duplicating it. */
export function queueForExit(original: QueueSnapshot, current: FoliumSong, finished = false): FoliumSong[] {
    const { songs, index } = original;
    if (songs.length === 0) return songs;
    if (sameSong(songs[index], current)) {
        // Folia always finds the first occurrence. Repeating the same key
        // immediately after it would loop instead of advancing to a new song.
        let after = index + 1;
        while (sameSong(songs[after], current)) after++;
        return after === index + 1 ? songs : [...songs.slice(0, index + 1), ...songs.slice(after)];
    }
    // The player button lets the original track finish before recommendations.
    // The station card can interrupt it, so only that path resumes it by default.
    const cursor = Math.max(0, finished ? index + 1 : index);
    if (sameSong(songs[cursor], current) && !sameSong(songs[cursor + 1], current)
        && !songs.slice(0, cursor).some(row => sameSong(row, current))) return songs;
    const other = (row: FoliumSong) => !sameSong(row, current);
    return [...songs.slice(0, cursor).filter(other), current, ...songs.slice(cursor).filter(other)];
}

/** A sign-out removes that source's songs from every queue, including ours. */
export function omitSource(snapshot: QueueSnapshot, source: string) {
    const { songs, index } = snapshot;
    const filtered = songs.filter(song => song.source !== source);
    if (filtered.length === songs.length) return;
    const before = songs.slice(0, Math.max(index, 0)).filter(song => song.source !== source).length;
    snapshot.index = index === -1 || !filtered.length ? -1 : Math.min(before, filtered.length - 1);
    snapshot.songs = filtered;
}

/** The host only says 'fm'. A request (also made for covers) isn't evidence
 * that playback changed. Match the batch by source, order and song ids. */
export function isBatch(
    player: FoliumPlaybackService, queue: FoliumQueueSnapshot, source: string, ids: string[],
): boolean {
    if (queue.kind !== 'fm' || queue.length !== ids.length || queue.currentIndex < 0) return false;
    for (let offset = 0; offset < ids.length; offset += 500) {
        const page = player.getQueue({ offset, limit: Math.min(500, ids.length - offset) });
        if (page.version !== queue.version || page.items.length !== Math.min(500, ids.length - offset)) return false;
        if (!page.items.every(({ song }, i) => song.source === source && song.id === ids[offset + i])) return false;
    }
    return true;
}
