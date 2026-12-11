import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { capabilityOf, createNeteaseCore, type NeteaseTestCore } from '../helpers/neteaseSource';

// test/core/neteaseAccountKept.test.ts
// 网易云音源在这台机器上留下的登录：页面存储（env.pageStore）里的 cookie，键和成为模组之前一样，以及它什么时候删。
// 页面存储是一张文字表，存下的东西逐字可见；网易云本身是 `fetch`（桌面版：main 入口答的内嵌 API 端口），由测试回答。
// （取自 Folia 的 test/unit/onlineMusic/neteaseAccountKept.test.ts；经宿主 omni 与宿主缓存的部分留在 Folia。）

const COOKIE_KEY = 'online_provider:netease:cookie';

const page = new Map<string, string>();
const fetchMock = vi.fn();
let core: NeteaseTestCore;
const auth = () => capabilityOf(core.def, 'auth@1');
// A request the test answers when it chooses to.
const held = () => {
    let refuse!: (error: unknown) => void;
    const promise = new Promise<never>((_resolve, reject) => { refuse = reject; });
    return { promise, refuse };
};

beforeEach(async () => {
    vi.resetModules();
    page.clear();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => page.get(key) ?? null,
        setItem: (key: string, value: string) => { page.set(key, value); },
        removeItem: (key: string) => { page.delete(key); },
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    core = await createNeteaseCore({ desktop: true });
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('what NetEase keeps of a sign-in', () => {
    it('signs out: NetEase is told with the cookie, which has left the page before the first wait', async () => {
        page.set(COOKIE_KEY, 'MUSIC_U=abc');
        const request = held();
        fetchMock.mockReturnValue(request.promise);

        const signedOut = auth().logout!();
        expect(page.has(COOKIE_KEY)).toBe(false);
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        // Only the path and the cookie.
        expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/logout\?cookie=MUSIC_U%3Dabc$/);
        request.refuse(new Error('offline'));

        await expect(signedOut).rejects.toThrow('offline');
        expect(page.size).toBe(0);
    });

    it('a sign-in that ran out: the cookie it was asked with goes, and NetEase is asked nothing more', async () => {
        page.set(COOKIE_KEY, 'MUSIC_U=abc');
        // NetEase says the cookie signs nobody in.
        fetchMock.mockImplementation(async () => Response.json({ code: 301 }));
        await expect(auth().getLoginStatus()).resolves.toBeNull();

        await auth().signInRanOut!();

        expect(page.size).toBe(0);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    // A cookie the login status came with would be that request's own, maybe without MUSIC_U.
    it('keeps the cookie of the sign-in where the login status comes with a cookie of its own', async () => {
        page.set(COOKIE_KEY, 'MUSIC_U=abc');
        const profile = { userId: 7, nickname: 'Listener' };
        fetchMock.mockImplementation(async (url: unknown) => Response.json(String(url).includes('/login/status')
            ? { data: { code: 200, account: { id: 7 }, profile }, cookie: '__csrf=x' }
            : { code: 200, account: { id: 7 }, profile }));

        await expect(auth().getLoginStatus()).resolves.toMatchObject({ id: '7', nickname: 'Listener' });
        expect(page.get(COOKIE_KEY)).toBe('MUSIC_U=abc');
    });

    it('a sign-in that ran out while a sign-in by QR code wrote a new cookie: the new cookie stays', async () => {
        let answer!: (response: Response) => void;
        fetchMock.mockReturnValue(new Promise<Response>(resolve => { answer = resolve; }));

        const read = auth().getLoginStatus();
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        // The sign-in is confirmed (checkLogin writes the cookie) before the answer to the status comes.
        page.set(COOKIE_KEY, 'MUSIC_U=new');
        answer(Response.json({ data: { code: 200, account: null, profile: null } }));

        await expect(read).resolves.toBeNull();
        await auth().signInRanOut!();
        expect(page.get(COOKIE_KEY)).toBe('MUSIC_U=new');
    });
});
