import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FoliumClientApi, FoliumCommandDef, FoliumLoopMode, FoliumSong } from '@folia/folium';
import { createPlaybackModes } from '../../netease/client/playbackModes';

// Exercise playback modes through the public queue, registration and event surfaces only.
const song = (id: string, source = 'netease'): FoliumSong => ({
    id, ref: 'song-' + source + id, title: id, source, artist: '', album: null,
});
const [a, b, c, x] = ['a', 'b', 'c', 'x'].map(id => song(id));
const radio = [b, x, song('y')];

function setup(original = [a, b, c], current: FoliumSong | null = b) {
    let queue = original;
    let playing = current;
    let kind = 'queue';
    let repeat: FoliumLoopMode = 'off';
    let state = 'playing';
    let version = 1;
    let refusal = '';
    let command: FoliumCommandDef | undefined;
    const callbacks = new Map<string, (event: unknown) => void>();
    const emit = (key: string, event: unknown = {}) => callbacks.get(key)?.(event);
    const notify = () => emit('playback.queueChanged');
    const select = (songs: FoliumSong[], now: FoliumSong | null, mode = 'queue') => {
        version++;
        queue = songs;
        playing = now;
        kind = mode;
        notify();
    };
    const setLoopMode = (mode: FoliumLoopMode) => {
        repeat = mode;
        emit('playback.loopModeChanged', { mode });
    };
    const toast = vi.fn();
    const replaceQueue = vi.fn(async (songs: FoliumSong[], { expectedVersion }: { expectedVersion: string }) => {
        expect(expectedVersion).toBe(String(version));
        if (songs.length > 5000) throw Error('too many songs');
        if (refusal) {
            const reason = refusal;
            refusal = '';
            return { status: 'refused', reason, retryAfterMs: 1000 };
        }
        select(songs, playing);
        return { status: 'replaced', version: String(version) };
    });
    const api = {
        registries: {
            progressButtons: { register: () => ({ unregister() {} }) },
            commands: { register: (def: FoliumCommandDef) => {
                command = def;
                return { unregister: () => { command = undefined; } };
            } },
        },
        ui: { toast }, i18n: { text: (key: string) => key },
        account: { getState: () => ({ accountKey: 'first' }) },
        events: { on: (key: string, fn: (event: unknown) => void) => {
            callbacks.set(key, fn);
            return () => callbacks.delete(key);
        } },
        playback: {
            getState: () => ({ song: playing, state }),
            getLoopMode: () => repeat,
            setLoopMode,
            shuffleQueue: () => {
                const others = queue.filter(row => row !== playing);
                select([...(playing ? [playing] : []), ...others.reverse()], playing);
                return true;
            },
            replaceQueue,
            getQueue: ({ offset, limit }: { offset: number; limit: number }) => ({
                length: queue.length, currentIndex: queue.findIndex(t => t.ref === playing?.ref),
                kind, version: String(version),
                items: queue.slice(offset, offset + limit).map((song, i) => ({ song, index: offset + i })),
            }),
        },
    };
    const more = vi.fn(async (_from: FoliumSong, _cancelled: () => boolean): Promise<FoliumSong[] | undefined> => radio);
    const controller = createPlaybackModes(api as unknown as FoliumClientApi, () => 'netease', () => ({ more }));
    const batch = (songs = radio, heartbeat = true) => controller.observeBatch(songs.map(t => t.id!), heartbeat);
    return {
        ...controller, more, select, setLoopMode, emit, toast, replaceQueue, batch,
        enter: (track = x) => {
            batch();
            select(radio, track, 'fm');
        },
        get active() { return !!command; },
        get mode() { return controller.currentMode(); },
        get queue() { return queue; },
        get current() { return playing; },
        get repeat() { return repeat; },
        advance: (track: FoliumSong) => { playing = track; notify(); },
        stop: () => { state = 'stopped'; emit('playback.stateChanged', { state }); },
        refuse: (reason: string) => { refusal = reason; },
        exit: async () => { await command!.run({ values: {} }); },
    };
}

afterEach(() => { vi.useRealTimers(); });

describe('one mode button on a NetEase queue', () => {
    it('cycles in order without playing a new song and recovers the pre-shuffle order', async () => {
        const f = setup();
        expect(f.mode).toBe('order');
        await f.cycle();
        expect(f.mode).toBe('shuffle');
        expect(f.queue).toEqual([b,c,a]);
        await f.cycle();
        expect(f.mode).toBe('one');
        expect(f.repeat).toBe('one');
        await f.cycle();
        await vi.waitFor(() => expect(f.queue).toEqual(radio));
        expect(f.mode).toBe('heartbeat');
        expect(f.repeat).toBe('off');
        expect(f.current).toBe(b);
        await f.cycle();
        expect(f.mode).toBe('order');
        expect(f.current).toBe(b);
        expect(f.queue).toEqual([a,b,c]);
        await f.cycle();
        expect(f.mode).toBe('shuffle');
    });

    it('returns to the next song in the pre-shuffle order after listening to a recommendation', async () => {
        const f = setup();
        await f.cycle();
        f.advance(a);
        await f.cycle();
        f.more.mockResolvedValueOnce([a, x, song('z')]);
        await f.cycle();
        await vi.waitFor(() => expect(f.queue[1]).toBe(x));
        f.more.mockResolvedValueOnce(undefined);
        f.advance(x);
        await f.cycle();
        expect(f.queue).toEqual([a,x,b,c]);
        f.advance(b);
        expect(f.queue).toEqual([a,b,c]);
    });

    it('lets another click cancel a slow fetch without a late write', async () => {
        const f = setup();
        let finish!: (songs: FoliumSong[]) => void;
        f.more.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        await f.cycle();
        await f.cycle();
        await f.cycle();
        expect(f.mode).toBe('heartbeat');
        await f.cycle();
        expect(f.mode).toBe('order');
        expect(f.queue).toEqual([a,b,c]);
        await f.cycle();
        finish(radio);
        await Promise.resolve();
        expect(f.queue).toEqual([b,c,a]);
        expect(f.mode).toBe('shuffle');
    });

    it('does not lose quick clicks while the host throttles the return to order', async () => {
        vi.useFakeTimers();
        const f = setup();
        await f.cycle();
        await f.cycle();
        await f.cycle();
        await vi.advanceTimersByTimeAsync(1);
        f.refuse('rate-limited');
        const exit = f.cycle();
        await f.cycle();
        await vi.advanceTimersByTimeAsync(1001);
        await exit;
        expect(f.mode).toBe('shuffle');
        expect(f.current).toBe(b);
        expect(f.queue).toEqual([b,c,a]);
        expect(f.repeat).toBe('off');
    });

    it('checks the sounding song again if it changed while the host throttled a write', async () => {
        vi.useFakeTimers();
        const f = setup();
        f.enter();
        f.refuse('rate-limited');
        const leaving = f.cycle();
        await vi.advanceTimersByTimeAsync(20);
        f.advance(radio[2]);
        await vi.advanceTimersByTimeAsync(1000);
        await leaving;
        expect(f.queue).toEqual([a,radio[2],b,c]);
        expect(f.current).toBe(radio[2]);
        expect(f.mode).toBe('order');
    });

    it('ignores late recommendations after skipping to a different song in the same queue', async () => {
        const f = setup();
        let finish!: (songs: FoliumSong[]) => void;
        f.more.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        f.setLoopMode('one');
        await f.cycle();
        f.advance(c);
        finish(radio);
        await vi.waitFor(() => expect(f.mode).toBe('order'));
        expect(f.queue).toEqual([a,b,c]);
        expect(f.current).toBe(c);
    });

    it('does not leave the button stuck on repeat when signed out', async () => {
        const f = setup();
        f.emit('account.changed', { providerId: 'netease', status: 'signed-out' });
        await f.cycle();
        await f.cycle();
        await f.cycle();
        expect(f.mode).toBe('order');
        expect(f.queue).toEqual([a,b,c]);
        expect(f.more).not.toHaveBeenCalled();
        expect(f.toast).toHaveBeenCalledWith('heartbeat.signIn', expect.anything());
    });

    it('leaves a newly opened playlist alone while the previous mode is waiting to restore', async () => {
        vi.useFakeTimers();
        const f = setup();
        f.enter();
        f.refuse('rate-limited');
        const leaving = f.cycle();
        await vi.advanceTimersByTimeAsync(20);
        f.select([b,a],a);
        await vi.advanceTimersByTimeAsync(2000);
        await leaving;
        expect(f.queue).toEqual([b,a]);
        expect(f.current).toBe(a);
        expect(f.mode).toBe('order');
    });

    it('does not restart the player on a single-song queue or keep an empty recommendation list', async () => {
        const f = setup([b], b);
        f.more.mockResolvedValueOnce(undefined);
        await f.cycle();
        expect(f.mode).toBe('shuffle');
        await f.cycle();
        expect(f.mode).toBe('one');
        await f.cycle();
        await vi.waitFor(() => expect(f.mode).toBe('order'));
        expect(f.current).toBe(b);
        expect(f.queue).toEqual([b]);
    });

    it('does not duplicate a recommendation that was already next in the playlist', async () => {
        const f = setup([a,b,x,c], b);
        f.setLoopMode('one');
        await f.cycle();
        await vi.waitFor(() => expect(f.queue).toEqual(radio));
        f.more.mockResolvedValueOnce(undefined);
        f.advance(x);
        await f.cycle();
        expect(f.queue).toEqual([a,b,x,c]);
        expect(f.current).toBe(x);
        f.advance(c);
        expect(f.queue).toEqual([a,b,x,c]);
    });

    it('removes the temporary recommendation when the last song has played', async () => {
        const f = setup([a,b], b);
        f.setLoopMode('one');
        await f.cycle();
        await vi.waitFor(() => expect(f.queue).toEqual(radio));
        f.more.mockResolvedValueOnce(undefined);
        f.advance(x);
        await f.cycle();
        expect(f.queue).toEqual([a,b,x]);
        f.stop();
        expect(f.queue).toEqual([a,b]);
    });

    it('does not publish a top-up that arrived after exiting', async () => {
        const f = setup();
        f.setLoopMode('one');
        await f.cycle();
        await vi.waitFor(() => expect(f.queue).toEqual(radio));
        let finish!: (songs: FoliumSong[]) => void;
        f.more.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        f.advance(x);
        await f.cycle();
        finish([...radio, song('z')]);
        await Promise.resolve();
        expect(f.queue).toEqual([a,b,x,c]);
        expect(f.current).toBe(x);
        f.advance(c);
        expect(f.queue).toEqual([a,b,c]);
    });

    it('drops the request when a different queue starts or the account changes', async () => {
        for (const action of ['queue', 'logout', 'dispose']) {
            const f = setup();
            let finish!: (songs: FoliumSong[]) => void;
            f.more.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
            f.setLoopMode('one');
            await f.cycle();
            if (action === 'queue') f.select([c,b], c);
            if (action === 'logout') f.emit('account.changed', { providerId: 'netease', status: 'signed-out' });
            if (action === 'dispose') f.dispose();
            finish(radio);
            await Promise.resolve();
            expect(f.replaceQueue).not.toHaveBeenCalled();
        }
    });

    it('shows no new control in personal FM, Stage or another source', () => {
        const f = setup();
        expect(f.active).toBe(true);
        f.select([a,b], b, 'fm');
        expect(f.active).toBe(false);
        f.select([a,b], b, 'stage');
        expect(f.active).toBe(false);
        f.select([a,b], song('b', 'other'));
        expect(f.active).toBe(false);
        f.select([b], b);
        expect(f.active).toBe(true);
        f.dispose();
        expect(f.active).toBe(false);
    });
});

describe('leaving a live Heartbeat station', () => {
    it('keeps the departure visible until the first original track starts', async () => {
        const f = setup([a, b, c], a);
        f.enter();
        await f.exit();
        expect(f.queue).toEqual([x, a, b, c]);
        f.advance(a);
        expect(f.queue).toEqual([a, b, c]);
    });

    it('selects sequential playback after the station even when the player had repeat one on', async () => {
        const f = setup();
        f.setLoopMode('one');
        f.enter();
        expect(f.mode).toBe('heartbeat');
        expect(f.repeat).toBe('off');
        await f.exit();
        expect(f.mode).toBe('order');
        f.advance(b);
        expect(f.repeat).toBe('off');
    });

    it('stays on the same account and forgets songs belonging to another signed-out provider', async () => {
        const f = setup([a, song('q','qq'), b, c]);
        f.enter();
        f.emit('account.changed', { providerId: 'netease', status: 'unknown', accountKey: null });
        f.emit('account.changed', { providerId: 'netease', status: 'signed-in', accountKey: 'first' });
        expect(f.active).toBe(true);
        f.emit('account.changed', { providerId: 'qq', status: 'signed-out', accountKey: null });
        await f.exit();
        expect(f.queue).toEqual([a, x, b, c]);
        f.advance(b);
        expect(f.queue).toEqual([a, b, c]);
    });

    it.each(['stage', 'queue'])('resumes an interrupted radio after a temporary %s handoff', async kind => {
        const f = setup();
        f.enter();
        if (kind === 'stage') f.select([], null, kind);
        else f.select(radio, x);
        expect(f.mode).not.toBe('heartbeat');
        f.select(radio, x, 'fm');
        expect(f.active).toBe(true);
        await f.exit();
        expect(f.queue).toEqual([a, x, b, c]);
    });

    it('keeps repeat off through an in-place edit until the departing song finishes', async () => {
        const f = setup();
        f.enter();
        f.setLoopMode('one');
        await f.exit();
        f.select([x, a, b], x);
        expect(f.repeat).toBe('off');
        f.advance(a);
        expect(f.repeat).toBe('off');
        expect(f.queue).toEqual([x, a, b]);
    });

    it('exits without restarting when the original references expired', async () => {
        const f = setup();
        f.enter();
        f.refuse('stale-ref');
        await f.exit();
        expect(f.mode).toBe('order');
        expect(f.current).toBe(x);
        expect(f.queue).toEqual([]);
        expect(f.toast).toHaveBeenCalledWith('heartbeat.expired', expect.anything());
    });

    it('never tries a transition with over 5000 references', async () => {
        const f = setup([a,b,...Array<FoliumSong>(4998).fill(c)]);
        f.enter();
        await f.exit();
        expect(f.mode).toBe('order');
        expect(f.current).toBe(x);
        expect(f.queue).toEqual([]);
    });

    it('skips consecutive occurrences of the interrupted track then restores their positions', async () => {
        const f = setup([a,b,b,c]);
        f.enter(b);
        await f.exit();
        expect(f.queue).toEqual([a,b,c]);
        f.advance(c);
        expect(f.queue).toEqual([a,b,b,c]);
    });
    it('waits for the actual station batch, and ignores unrelated FM reads for home covers', async () => {
        const f = setup();
        f.batch();
        f.select([a, b, c], b, 'fm');
        expect(f.active).toBe(false);
        f.select(radio, b, 'fm');
        expect(f.active).toBe(true);
        f.batch([a], false);
        f.advance(x);
        expect(f.active).toBe(true);
        f.select([a], a, 'fm');
        expect(f.active).toBe(false);
        expect(f.replaceQueue).not.toHaveBeenCalled();
    });

    it('keeps the song sounding and returns to the original position, including duplicate and cross-source entries', async () => {
        const other = song('x', 'other');
        const original = [other, x, a, b, c, x];
        const f = setup(original);
        f.enter();
        await f.exit();
        expect(f.current).toBe(x);
        expect(f.queue).toEqual([other, a, x, b, c]);
        expect(f.mode).toBe('order');
        f.advance(b);
        expect(f.queue).toEqual(original);
    });

    it('does not insert the interrupted song twice when it is itself the seed', async () => {
        const f = setup();
        f.enter(b);
        await f.exit();
        expect(f.queue).toEqual([a, b, c]);
        expect(f.current).toBe(b);
        f.advance(c);
        expect(f.replaceQueue).toHaveBeenCalledOnce();
    });

    it('does not leave a radio song on an originally empty queue when the song ends', async () => {
        const f = setup([], null);
        f.enter();
        f.setLoopMode('one');
        await f.exit();
        expect(f.current).toBe(x);
        expect(f.queue).toEqual([]);
        expect(f.repeat).toBe('off');
        f.stop();
        expect(f.repeat).toBe('off');
    });

    it('does not overwrite user edits or a manual loop-mode change while cleaning up', async () => {
        vi.useFakeTimers();
        const f = setup();
        f.enter();
        f.setLoopMode('one');
        await f.exit();
        f.setLoopMode('all');
        f.refuse('rate-limited');
        f.advance(b);
        await vi.advanceTimersByTimeAsync(5);
        f.select([c, b], b);
        await vi.advanceTimersByTimeAsync(1100);
        expect(f.queue).toEqual([c, b]);
        expect(f.repeat).toBe('all');
    });

    it('keeps the exit available when the host refuses during a crossfade', async () => {
        const f = setup();
        f.enter();
        f.refuse('transition');
        await f.exit();
        expect(f.active).toBe(true);
        expect(f.queue).toEqual(radio);
        await f.exit();
        expect(f.queue).toEqual([a, x, b, c]);
    });

    it('cancels an old return when revoked and recovers the exit control on Folia undo', async () => {
        const f = setup();
        f.enter();
        await f.exit();
        f.select(radio, x, 'fm');
        expect(f.active).toBe(true);
        f.emit('account.changed', { providerId: 'netease', status: 'signed-out' });
        expect(f.active).toBe(false);
        f.advance(b);
        expect(f.queue).toEqual(radio);
    });

    it('keeps the real original on re-entry during a pending return', async () => {
        const f = setup();
        f.enter();
        await f.exit();
        f.enter();
        f.advance(radio[2]);
        await f.exit();
        expect(f.queue).toEqual([a, radio[2], b, c]);
        f.advance(b);
        expect(f.queue).toEqual([a, b, c]);
    });

    it('restores across multiple queue pages', async () => {
        const original = Array.from({ length: 1021 }, (_, i) => song(String(i), 'other'));
        const f = setup(original, original[612]);
        f.enter();
        await f.exit();
        expect(f.queue[612]).toBe(x);
        expect(f.queue[613]).toEqual(original[612]);
        f.advance(original[612]);
        expect(f.queue).toEqual(original);
    });

    it('does not apply a delayed cleanup after unload', async () => {
        vi.useFakeTimers();
        const f = setup();
        f.enter();
        await f.exit();
        f.refuse('rate-limited');
        f.advance(b);
        await vi.advanceTimersByTimeAsync(10);
        f.dispose();
        await vi.advanceTimersByTimeAsync(1200);
        expect(f.replaceQueue).toHaveBeenCalledTimes(2);
    });
});
