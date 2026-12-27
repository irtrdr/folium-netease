import type { FoliumClientApi, FoliumSong } from '@folia/folium';
import { visibleTitle } from '../core/neteaseHeartbeat';
import { createHeartbeatFeed } from '../core/neteaseProvider';

// Unlike a radio opened from the library, a run started on the player cannot use
// the host's FM queue: entering FM would start the seed over. Resolve a short
// window of upcoming tracks to real Folium refs and let the player advance.
export function heartbeatQueue(folium: FoliumClientApi, source: string, first: FoliumSong) {
    const feed = createHeartbeatFeed();
    const seen = new Set([first.id]);
    let tracks = [first];

    async function more(current: FoliumSong, cancelled: () => boolean) {
        const batch = await feed({
            current: current.id, first: first.id, last: tracks.at(-1)!.id,
        }, cancelled);
        if (cancelled()) return;
        const keys = batch.filter(song => !seen.has(song.id)).slice(0, 50).map(({ id }) => ({ id, source }));
        if (!keys.length) return;
        const results = await folium.omni.resolveSongs(keys);
        if (cancelled()) return;
        const extra: FoliumSong[] = [];
        results.forEach((row, index) => {
            if (row.status !== 'found') return;
            const { song } = row;
            if (!song.ref || song.source !== source || song.id !== keys[index]?.id || seen.has(song.id)
                || !visibleTitle(song.title) || folium.omni.describeSong(song)?.availability === 'taken-down') return;
            seen.add(song.id);
            extra.push(song);
        });
        if (!extra.length) return;
        // Keep the queue and the set of recent ids bounded on long runs.
        tracks = [...tracks.slice(-100), ...extra];
        if (seen.size > 250) {
            seen.clear();
            for (const song of tracks) seen.add(song.id);
        }
        return tracks;
    }

    return { more };
}
