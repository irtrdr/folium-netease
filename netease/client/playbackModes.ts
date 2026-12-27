import type { FoliumClientApi, FoliumQueueSnapshot, FoliumSong } from '@folia/folium';
import { heartbeatQueue } from './heartbeatQueue';
import { modeButton, nextMode, type Mode } from './modeButton';
import { isBatch, omitSource, queueForExit, readQueue, sameSong, type QueueSnapshot } from './returnQueue';

// The library starts a host station. The player button keeps the current track
// and replaces only its queue. Both paths share the same return to the playlist.
type Radio = { original: QueueSnapshot | null; ids: Set<string> };
type Landing = { ids: string[]; radio: Radio; before: string };
type Stream = { radio: Radio; version: string; feed: ReturnType<typeof heartbeatQueue>; starting: boolean; busy: boolean; last?: string | null };
type Return = { version: string; radio: Radio; departing: FoliumSong };
type Shuffle = { version: string; original: QueueSnapshot };

export function createPlaybackModes(
    folium: FoliumClientApi, sourceId: () => string | undefined, makeFeed = heartbeatQueue,
) {
    const { playback: player, events, ui, i18n } = folium;
    let live: Radio | undefined;
    let landing: Landing | undefined;
    let held: Radio | undefined;
    let accountKey: string | null = null;
    let personal: string[] | undefined;
    let stream: Stream | undefined;
    let shuffled: Shuffle | undefined;
    let returning: Return | undefined;
    let writing = false;
    let signedOut = false;
    let disposed = false;
    let retry: (() => void) | undefined;
    let leaving = false;
    let requested: Mode | undefined;

    const { draw, announce } = modeButton(folium, cycle);
    const notice = (key: string) => ui.toast(i18n.text('heartbeat.' + key), { type: 'error' });
    const outline = () => player.getQueue({ offset: 0, limit: 1 });
    const setLoop = (mode: 'off' | 'one') => {
        if (player.getLoopMode() !== mode) player.setLoopMode(mode);
    };

    function mode(queue: FoliumQueueSnapshot): Mode | undefined {
        if (queue.kind === 'stage' || player.getState().song?.source !== sourceId()) return;
        if (leaving) return 'order';
        if (live || stream) return 'heartbeat';
        if (queue.kind !== 'queue') return;
        if (player.getLoopMode() === 'one') return 'one';
        return shuffled?.version === queue.version ? 'shuffle' : 'order';
    }

    function originalOf(queue: FoliumQueueSnapshot, song?: FoliumSong | null) {
        if (returning?.version === queue.version && sameSong(returning.departing, song)) return returning.radio.original;
        if (stream?.version === queue.version) return stream.radio.original;
        if (shuffled?.version === queue.version) {
            const { songs } = shuffled.original;
            return { songs, index: songs.findIndex(row => sameSong(row, song)) };
        }
        return readQueue(player, queue);
    }

    function reset() {
        retry?.();
        requested = undefined;
        stream = shuffled = returning = undefined;
        landing = personal = held = live = undefined;
        draw();
    }

    // The host allows a queue write once per second. Retrying must never
    // overwrite a playlist edit, a different account or a newer mode choice.
    async function replace(songs: FoliumSong[] | (() => FoliumSong[]), version: string, valid: () => boolean) {
        while (!disposed && valid() && outline().version === version) {
            writing = true;
            let result;
            try {
                result = await player.replaceQueue(typeof songs === 'function' ? songs() : songs, { expectedVersion: version });
            } finally {
                writing = false;
            }
            if (disposed || !valid()) return;
            if (result.status !== 'refused' || result.reason !== 'rate-limited') return result;
            await new Promise<void>(resolve => {
                const done = () => { clearTimeout(timer); retry = undefined; resolve(); };
                const timer = setTimeout(done, Math.max(1, result.retryAfterMs ?? 1000));
                retry = done;
            });
        }
    }

    // Home also requests Personal FM for its cover. Only the batch that
    // actually landed in the FM queue can change which controls we show.
    function observeBatch(ids: string[], heartbeat: boolean) {
        if (disposed || !ids.length) return;
        if (!heartbeat) {
            if (live || landing || held || returning) personal = ids;
            return;
        }
        const queue = outline();
        if (queue.kind === 'stage') return;
        if (live && queue.kind === 'fm') {
            for (const id of ids) live.ids.add(id);
            return;
        }
        const original = originalOf(queue, player.getState().song);
        landing = { ids, before: queue.version, radio: { original, ids: new Set(ids) } };
    }

    async function cleanQueue(task: Return) {
        if (!task.radio.original || retry) return;
        try {
            const result = await replace(task.radio.original.songs, task.version, () => returning === task);
            if (returning !== task) return;
            if (result?.status === 'refused') {
                if (result.reason === 'transition') return;
                if (result.reason !== 'stale-version') notice('orderFailed');
            }
        } catch {
            if (returning === task) notice('orderFailed');
        }
        if (returning === task) returning = undefined;
    }

    function checkStation(queue: FoliumQueueSnapshot, now: FoliumSong | null, source: string) {
        const belongs = (radio: Radio, song?: FoliumSong | null) =>
            song?.source === source && radio.ids.has(song.id ?? '');
        const sameRadio = (radio: Radio) => belongs(radio, now) && belongs(radio, queue.items[0]?.song);
        if (queue.kind === 'stage') {
            held ??= live;
            live = landing = undefined;
            return;
        }
        if (queue.kind !== 'fm') {
            if (landing && queue.version !== landing.before) landing = undefined;
            // Folia first turns FM off when loading an ordinary track. A
            // failed start restores the previous station without a request.
            const candidate = live ?? held;
            held = candidate && sameRadio(candidate) ? candidate : undefined;
            live = undefined;
            return;
        }
        if (personal && isBatch(player, queue, source, personal)) {
            reset();
            return;
        }
        if (landing && isBatch(player, queue, source, landing.ids)) {
            live = landing.radio;
            landing = held = undefined;
            if (player.getLoopMode() === 'one') setLoop('off');
        } else if (!live && !landing && held && sameRadio(held)) {
            live = held;
            held = undefined;
        }
        if (live && !belongs(live, now)) {
            const last = queue.length ? player.getQueue({ offset: queue.length - 1, limit: 1 }).items[0]?.song : undefined;
            if (![queue.items[0]?.song, last].some(song => belongs(live!, song))) live = undefined;
        }
    }

    function reconcile() {
        const source = sourceId();
        if (!source || disposed || writing) return;
        let queue;
        try { queue = outline(); } catch { return; } // No player during startup.
        const { song, state } = player.getState();
        if (stream && (stream.version !== queue.version || song?.source !== source)) {
            stream = undefined;
            retry?.();
        }
        if (shuffled && shuffled.version !== queue.version) shuffled = undefined;
        if (returning) {
            const task = returning;
            if (task.version !== queue.version) {
                returning = undefined;
                if (queue.kind === 'fm' && !landing && sameSong(song, task.departing)) held = task.radio;
            } else if (!sameSong(song, task.departing) || state === 'stopped') {
                void cleanQueue(task);
            }
        }
        checkStation(queue, song, source);
        const active = mode(queue);
        draw(active && (requested ?? active), !!stream?.starting || leaving);
        if (stream && !stream.busy && !leaving && song && song.id !== stream.last
            && queue.currentIndex >= 0 && queue.currentIndex >= queue.length - 3) {
            void refill(stream, song);
        }
    }

    async function refill(run: Stream, from: FoliumSong) {
        run.busy = true;
        run.last = from.id;
        const valid = () => stream === run && !leaving && (!run.starting || sameSong(player.getState().song, from));
        try {
            const tracks = await run.feed.more(from, () => !valid());
            if (!valid()) return;
            if (!tracks) {
                if (run.starting || outline().currentIndex === outline().length - 1) notice('emptyRecommendations');
                return;
            }
            const result = await replace(tracks, run.version, valid);
            if (!valid()) return;
            if (result?.status !== 'replaced') {
                if (result?.status === 'refused' && result.reason !== 'stale-version') notice('switchFailed');
                return;
            }
            run.version = result.version;
            run.starting = false;
            shuffled = returning = undefined;
        } catch {
            if (valid()) notice('failed');
        } finally {
            run.busy = false;
            if (stream === run && run.starting && !leaving) {
                stream = undefined;
                try { await restoreOrder(); } catch { if (!disposed) notice('orderFailed'); }
            }
            reconcile();
        }
    }

    async function restoreOrder() {
        const hold = shuffled;
        if (!hold) return;
        const result = await replace(hold.original.songs, hold.version, () => shuffled === hold);
        if (result?.status === 'refused') notice('orderFailed');
        else if (hold === shuffled) shuffled = undefined;
    }

    async function exit() {
        const queue = outline();
        const current = player.getState().song;
        const radio = live ?? stream?.radio;
        if (!radio || !current) return;
        const valid = () => radio === live || radio === stream?.radio;
        leaving = true;
        retry?.();
        try {
            // A click during the first fetch just cancels it. No recommendation
            // has reached the queue, which may still be in shuffled order.
            if (stream?.starting) {
                stream = undefined;
                await restoreOrder();
                return;
            }
            const original = radio.original;
            let departing = current;
            let cleanUp = false;
            let expired = false;
            const queueToRestore = () => {
                // Advancing within one queue leaves its version unchanged.
                // Recheck the song on each rate-limited retry, too.
                departing = player.getState().song ?? current;
                const next = original ? queueForExit(original, departing, !!stream) : [];
                expired = !original || next.length > 5000;
                cleanUp = next !== original?.songs;
                return expired ? [] : next;
            };
            let result = await replace(queueToRestore, queue.version, valid);
            if (result?.status === 'refused' && result.reason === 'stale-ref') {
                expired = true;
                result = await replace([], queue.version, valid);
            }
            if (!valid() || !result) return;
            if (result.status === 'refused') {
                notice('switchFailed');
                return;
            }
            live = stream = held = landing = undefined;
            if (outline().version !== result.version) return;
            if (expired) notice('expired');
            if (!expired && cleanUp) {
                returning = { radio, version: result.version, departing };
            }
            setLoop('off');
        } finally {
            leaving = false;
        }
    }

    async function step(next: Mode) {
        const queue = outline();
        const current = player.getState().song;
        if (!current || !mode(queue)) return;
        if (next === 'order') {
            if (live || stream) await exit();
            else {
                setLoop('off');
                await restoreOrder();
            }
            return;
        }
        if (next === 'shuffle') {
            const original = originalOf(queue, current);
            if (!original) return notice('orderFailed');
            setLoop('off');
            if (queue.length > 1 && !player.shuffleQueue()) return notice('orderFailed');
            shuffled = { original, version: outline().version };
            returning = undefined;
            return;
        }
        if (next === 'one') {
            setLoop('one');
            return;
        }
        const original = originalOf(queue, current);
        if (!original || !current.ref) return notice('orderFailed');
        const radio = { original, ids: new Set<string>() };
        const feed = makeFeed(folium, sourceId()!, current);
        setLoop('off');
        stream = { radio, version: queue.version, feed, starting: true, busy: false };
        void refill(stream, current);
    }

    // Show every click immediately. If the host is rate-limiting a write,
    // apply only the latest choice once the queue has settled.
    let cycling = false;
    async function cycle() {
        if (disposed) return;
        const before = requested ?? mode(outline());
        if (!before) return;
        requested = signedOut && before === 'one' ? 'order' : nextMode[before];
        draw(requested, cycling || requested === 'heartbeat');
        if (signedOut && before === 'one') notice('signIn');
        else announce(requested);
        if (cycling) return;
        cycling = true;
        try {
            while (requested && !disposed) {
                const target: Mode = requested;
                const current = mode(outline());
                if (!current || current === target) break;
                try { await step(target); } catch { if (!disposed) notice('switchFailed'); break; }
                if (requested === target || disposed || mode(outline()) !== target) break;
                reconcile();
            }
        } finally {
            requested = undefined;
            cycling = false;
            reconcile();
        }
    }

    const off = [
        events.on('playback.queueChanged', reconcile),
        events.on('app.viewChanged', reconcile),
        events.on('playback.stateChanged', ({ state }) => {
            if (state === 'stopped' || !returning) reconcile();
        }),
        events.on('playback.loopModeChanged', reconcile),
        events.on('account.changed', account => {
            if (account.status === 'unknown') return;
            if (account.providerId === sourceId()) {
                signedOut = account.status === 'signed-out';
                if (signedOut || (accountKey && accountKey !== account.accountKey)) reset();
                accountKey = account.accountKey;
            } else if (account.status === 'signed-out') {
                for (const entry of [live, held, landing?.radio, returning?.radio, stream?.radio, shuffled]) {
                    if (entry?.original) omitSource(entry.original, account.providerId);
                }
            }
            reconcile();
        }),
    ];

    try {
        const account = folium.account.getState(sourceId());
        accountKey = account?.accountKey ?? null;
        signedOut = account?.status === 'signed-out';
    } catch { /* Account state can still be starting. */ }
    reconcile();
    return {
        observeBatch, cycle, currentMode: () => mode(outline()),
        dispose() {
            disposed = true;
            off.forEach(unsubscribe => unsubscribe());
            reset();
        },
    };
}
