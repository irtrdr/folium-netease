import { vi } from 'vitest';
import type {
    FoliumSourceCapabilities,
    FoliumSourceDef,
    FoliumSourceError,
    FoliumSourceErrorCode,
    FoliumSourceErrorDetails,
    FoliumSourceNotice,
    FoliumSourcePageStore,
    FoliumTextKey,
} from '@folia/folium';

// test/helpers/neteaseSource.ts
// 单测里的网易云音源：不经 Folia 宿主，直接调 netease/core 的 createSource，交给它一份假的 env（Folia 的
// test/unit/helpers/neteaseSource.ts 的 createNeteaseCore 换成这里的独立版本）。
//   - 文字：text 交回 { i18nKey, params }，translate 把键名原样写出（带参数的括上参数：`key(a=1,b=2)`）。
//   - 错：TestSourceError，形状同 folium.sources.error（code / httpStatus / retryAfterMs / cause），不认的 code 抛 TypeError。
//   - 纯音乐判定：isPureMusicText 是宿主判定的简化替身（整行是「纯音乐，请欣赏」一类提示语，其余只有「字段：内容」行）。
//   - 页面存储：pageStore 读写 `online_provider:<音源 id>:<键>`；全局有能用的 localStorage（测试 stubGlobal 的）时用它，
//     否则用这份 core 自己的内存表（`page`）。
//   - 桌面版 / 网页版：缺省是网页版，apiBase 每次现读 process.env.VITE_NETEASE_API_BASE（测试用 vi.stubEnv 换）；
//     desktop() 换成桌面版，到 main 入口的 call 由这里的假 rpc 接住（status / restart / diagnostics / selfCheck）。

const ERROR_CODES: ReadonlySet<string> = new Set<FoliumSourceErrorCode>([
    'auth-required', 'unsupported', 'not-public', 'unavailable', 'not-playable', 'preview-only',
    'subscription-required', 'region-restricted', 'network', 'invalid-response',
]);

/** folium.sources.error 的替身：宿主那一份是 OnlineProviderError，这里只要同样的字段。 */
export class TestSourceError extends Error implements FoliumSourceError {
    readonly code: FoliumSourceErrorCode;
    readonly httpStatus?: number;
    readonly retryAfterMs?: number;

    constructor(code: FoliumSourceErrorCode, message: string, details: FoliumSourceErrorDetails = {}) {
        super(message, details.cause === undefined ? undefined : { cause: details.cause });
        this.name = 'OnlineProviderError';
        this.code = code;
        if (typeof details.httpStatus === 'number') this.httpStatus = details.httpStatus;
        if (typeof details.retryAfterMs === 'number') this.retryAfterMs = details.retryAfterMs;
    }
}

const createError = (code: FoliumSourceErrorCode, message: string, details?: FoliumSourceErrorDetails): FoliumSourceError => {
    if (!ERROR_CODES.has(code)) throw new TypeError(`sources.error: unknown code ${String(code)}`);
    return new TestSourceError(code, message, details);
};

const writeKey = (key: string, params?: Record<string, string | number>): string => (
    params && Object.keys(params).length > 0
        ? `${key}(${Object.entries(params).map(([name, value]) => `${name}=${value}`).join(',')})`
        : key
);

const textKey = (key: string, params?: Record<string, string | number>): FoliumTextKey => (
    params ? { i18nKey: key, params } : { i18nKey: key }
);

// 宿主 isPureMusicLyricText 的简化替身：去掉时间标签后，至少一行整行是纯音乐提示语，别的行只有「字段：内容」。
const PURE_MUSIC_NOTICE = /^(?:[此本](?:首)?(?:歌曲|曲目|作品|乐曲|曲)?[为是]?)?(?:(?:没有|无)(?:填词|歌词)的)?[纯純]音[乐樂]敬?[请請][您你]?欣[赏賞]$/;
const isPureMusicText = (text: string | null | undefined): boolean => {
    const lines = (text ?? '').split(/\r?\n/)
        .map(line => line.replace(/\[[^\]]*]/g, '').replace(/<[\d:.,\s]*>|\(\d+,\d+,\d+\)/g, '').trim())
        .filter(Boolean);
    let notice = false;
    for (const line of lines) {
        if (PURE_MUSIC_NOTICE.test(line.replace(/[\s\p{P}\p{S}]+/gu, ''))) notice = true;
        else if (!/[:：]/.test(line)) return false;
    }
    return notice;
};

export interface NeteaseBackendStatusAnswer {
    status?: string;
    port?: number | null;
    error?: string | null;
    offline?: boolean;
    updatedAt?: number;
}

const statusOf = (answer: NeteaseBackendStatusAnswer) => ({
    status: answer.status ?? (answer.port === null ? 'error' : 'running'),
    port: answer.port === undefined ? 3000 : answer.port,
    error: answer.error ?? null,
    updatedAt: answer.updatedAt ?? 1,
    ...(answer.offline === undefined ? {} : { offline: answer.offline }),
});

const rpcHandlersOf = (answer: NeteaseBackendStatusAnswer) => {
    const status = vi.fn<() => unknown>(() => statusOf(answer));
    const restart = vi.fn<(reason?: unknown) => unknown>(() => statusOf(answer));
    const diagnostics = vi.fn<() => unknown>(() => null);
    const selfCheck = vi.fn<() => unknown>(() => null);
    const handlers: Record<string, (...args: unknown[]) => unknown> = {
        status: () => status(),
        restart: (...args: unknown[]) => restart(args[0]),
        diagnostics: () => diagnostics(),
        selfCheck: () => selfCheck(),
    };
    return { status, restart, diagnostics, selfCheck, handlers };
};

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

// 测试 stubGlobal 的 localStorage（Node 25 自带的占位没有 getItem，不算）。
const stubbedLocalStorage = (): StorageLike | null => {
    const storage = (globalThis as { localStorage?: Partial<StorageLike> }).localStorage;
    return storage && typeof storage.getItem === 'function' ? storage as StorageLike : null;
};

/** 只测 core 时那一份 env 的开关。 */
export interface NeteaseTestCore {
    /** 换成桌面版：请求经假 rpc（answer 是 status / restart 的回答）。交回那几个 vi.fn。 */
    desktop(answer?: NeteaseBackendStatusAnswer): ReturnType<typeof rpcHandlersOf>;
    /** 换回网页版（VITE_NETEASE_API_BASE）。 */
    web(): void;
    /** createSource 交回的定义。 */
    def: FoliumSourceDef;
    /** 模组交给 env.notify 的提示。 */
    notices: FoliumSourceNotice[];
    /** 没有 stubGlobal 的 localStorage 时，页面存储的内存表（键是 `online_provider:<音源 id>:<键>`）。 */
    page: Map<string, string>;
    /** 写下（或删掉）登录 cookie：页面存储 netease 的 `cookie`。 */
    signIn(cookie?: string | null): void;
}

/**
 * 现载 netease/core/index.ts，用假的 env 调 createSource。缺省是网页版；`desktop` 为 true 时一开始就是桌面版。
 * core 的状态在模块里：要一份干净的，先 vi.resetModules()。
 */
export const createNeteaseCore = async ({ desktop = false }: { desktop?: boolean } = {}): Promise<NeteaseTestCore> => {
    const core = await import('../../netease/core/index');
    let handlers: Record<string, (...args: unknown[]) => unknown> = {};
    let isDesktop = desktop;
    const notices: FoliumSourceNotice[] = [];
    const page = new Map<string, string>();
    const pageStore = (sourceId: string): FoliumSourcePageStore => {
        const name = (key: string) => `online_provider:${sourceId}:${key}`;
        return {
            get: (key) => {
                const storage = stubbedLocalStorage();
                return storage ? storage.getItem(name(key)) : page.get(name(key)) ?? null;
            },
            set: (key, value) => {
                const storage = stubbedLocalStorage();
                if (storage) {
                    if (value === null) storage.removeItem(name(key));
                    else storage.setItem(name(key), value);
                } else if (value === null) page.delete(name(key));
                else page.set(name(key), value);
            },
            keys: () => {
                const prefix = `online_provider:${sourceId}:`;
                return [...page.keys()].filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length));
            },
        };
    };
    const web = {
        get apiBase() {
            return process.env.VITE_NETEASE_API_BASE ?? '';
        },
    };
    const env = {
        modId: 'netease',
        call: async <T>(name: string, ...args: unknown[]): Promise<T> => {
            const handler = handlers[name];
            if (!handler) throw new Error(`[neteaseSource] core 调了 main 入口的 ${name}，测试没有接住它`);
            // 和真的 rpc 一样只过可以 JSON 化的东西。
            return JSON.parse(JSON.stringify(await handler(...args)) ?? 'null') as T;
        },
        text: textKey,
        translate: writeKey,
        error: createError,
        isPureMusicText,
        pageStore,
        notify: (notice: FoliumSourceNotice) => {
            notices.push(notice);
        },
        get web() {
            return isDesktop ? undefined : web;
        },
    };
    const def = core.createSource(env);
    const result: NeteaseTestCore = {
        desktop: (answer = {}) => {
            isDesktop = true;
            const made = rpcHandlersOf(answer);
            handlers = made.handlers;
            return made;
        },
        web: () => {
            isDesktop = false;
        },
        def,
        notices,
        page,
        signIn: (cookie = 'MUSIC_U=opaque-token') => pageStore('netease').set('cookie', cookie),
    };
    if (desktop) result.desktop();
    return result;
};

/** 定义里的一项能力；没有就抛错（测试写错了能力名）。 */
export const capabilityOf = <K extends keyof FoliumSourceCapabilities>(def: FoliumSourceDef, name: K): NonNullable<FoliumSourceCapabilities[K]> => {
    const capability = def.capabilities[name];
    if (!capability) throw new Error(`[neteaseSource] 音源没有 ${String(name)}`);
    return capability as NonNullable<FoliumSourceCapabilities[K]>;
};
