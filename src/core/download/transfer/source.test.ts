import { getQualityFallbackOrder, resolveDownloadSource } from './source';

import type { Plugin } from '@/core/plugin';
import type { MediaSource, MusicItem, QualityKey } from '@/types';

// withTimeout 的真实现依赖原生计时器桥（测试环境装不上）；按 infra/timer 的契约复刻：超时抛 TimeoutError
jest.mock('@/infra/timer', () => {
    class TimeoutError extends Error {
        constructor() {
            super('timeout');
            this.name = 'TimeoutError';
        }
    }
    return {
        TimeoutError,
        delay: () => Promise.resolve(),
        withTimeout: <T>(promise: Promise<T>, ms: number) => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            return Promise.race([
                promise,
                new Promise<never>((_resolve, reject) => {
                    timer = setTimeout(() => reject(new TimeoutError()), ms);
                }),
            ]).finally(() => clearTimeout(timer));
        },
    };
});

const music = {
    platform: 'demo',
    id: 'song-1',
    title: 't',
    artist: 'a',
} as unknown as MusicItem;

/** 用给定 getMediaSource 造一个最小 Plugin */
const mkPlugin = (
    getMediaSource: (
        m: MusicItem,
        q: QualityKey,
    ) => Promise<MediaSource | null>,
): Plugin => ({ methods: { getMediaSource } } as unknown as Plugin);

describe('getQualityFallbackOrder', () => {
    it('asc：从目标往更高、再往更低', () => {
        expect(getQualityFallbackOrder('standard', 'asc')).toEqual([
            'standard',
            'high',
            'super',
            'low',
        ]);
    });

    it('desc：从目标往更低、再往更高', () => {
        expect(getQualityFallbackOrder('high', 'desc')).toEqual([
            'high',
            'standard',
            'low',
            'super',
        ]);
    });

    it('目标不在排位表则返回完整排位', () => {
        expect(getQualityFallbackOrder('unknown' as QualityKey, 'asc')).toEqual(
            ['low', 'standard', 'high', 'super'],
        );
    });
});

describe('resolveDownloadSource', () => {
    it('返回首个 progressive 直链 + 实际命中音质', async () => {
        const plugin = mkPlugin(async (_m, q) =>
            q === 'high' ? { url: 'https://x/a.mp3', quality: q } : null,
        );
        const r = await resolveDownloadSource(plugin, music, 'standard', 'asc');
        expect(r).toEqual({
            url: 'https://x/a.mp3',
            headers: {},
            resolvedQuality: 'high',
        });
    });

    it('跳过 HLS/DASH 继续回退', async () => {
        const plugin = mkPlugin(async (_m, q) => {
            if (q === 'standard') return { url: 'https://x/a.m3u8' };
            if (q === 'high') return { url: 'https://x/a.flac' };
            return null;
        });
        const r = await resolveDownloadSource(plugin, music, 'standard', 'asc');
        expect(r?.url).toBe('https://x/a.flac');
    });

    it('getMediaSource 抛错视为无源、继续回退', async () => {
        const plugin = mkPlugin(async (_m, q) => {
            if (q === 'standard') throw new Error('boom');
            return q === 'high' ? { url: 'https://x/a.mp3' } : null;
        });
        const r = await resolveDownloadSource(plugin, music, 'standard', 'asc');
        expect(r?.resolvedQuality).toBe('high');
    });

    it('全部音质无源则返 null', async () => {
        const plugin = mkPlugin(async () => null);
        expect(
            await resolveDownloadSource(plugin, music, 'standard', 'asc'),
        ).toBeNull();
    });

    it('采信插件声明的实际命中音质（ms.quality）', async () => {
        const plugin = mkPlugin(async (_m, q) =>
            q === 'standard'
                ? { url: 'https://x/a.flac', quality: 'high' }
                : null,
        );
        const r = await resolveDownloadSource(plugin, music, 'standard', 'asc');
        expect(r?.resolvedQuality).toBe('high');
    });

    it('跳过非 http(s) URL（ftp/file）继续回退', async () => {
        const plugin = mkPlugin(async (_m, q) => {
            if (q === 'standard') return { url: 'ftp://x/a.mp3' };
            if (q === 'high') return { url: 'https://x/a.mp3' };
            return null;
        });
        const r = await resolveDownloadSource(plugin, music, 'standard', 'asc');
        expect(r?.url).toBe('https://x/a.mp3');
    });

    it('并入 userAgent 到 headers', async () => {
        const plugin = mkPlugin(async () => ({
            url: 'https://x/a.mp3',
            userAgent: 'UA/1',
        }));
        const r = await resolveDownloadSource(plugin, music, 'standard', 'asc');
        expect(r?.headers['User-Agent']).toBe('UA/1');
    });
});

describe('resolveDownloadSource 内嵌直链兜底', () => {
    it('插件给不出源时用条目自带的内嵌音源', async () => {
        const plugin = mkPlugin(async () => null);
        const withEmbed = {
            ...music,
            source: { high: { url: 'https://x/embed.flac' } },
        } as unknown as MusicItem;
        const r = await resolveDownloadSource(plugin, withEmbed, 'high', 'asc');
        expect(r).toEqual({
            url: 'https://x/embed.flac',
            headers: {},
            resolvedQuality: 'high',
        });
    });

    it('内嵌音源之后才用 qualities 里的直链', async () => {
        const plugin = mkPlugin(async () => null);
        const withQualities = {
            ...music,
            qualities: { standard: { url: 'https://x/q.mp3' } },
        } as unknown as MusicItem;
        const r = await resolveDownloadSource(
            plugin,
            withQualities,
            'standard',
            'asc',
        );
        expect(r?.url).toBe('https://x/q.mp3');
        expect(r?.resolvedQuality).toBe('standard');
    });

    it('没有插件（null）也能用 item.url 兜底，音质记 standard', async () => {
        const withUrl = {
            ...music,
            url: 'https://x/direct.mp3',
        } as unknown as MusicItem;
        const r = await resolveDownloadSource(null, withUrl, 'high', 'asc');
        expect(r?.url).toBe('https://x/direct.mp3');
        expect(r?.resolvedQuality).toBe('standard');
    });

    it('内嵌直链是 HLS / 非 http 时仍不下载', async () => {
        const withHls = {
            ...music,
            source: { standard: { url: 'https://x/a.m3u8' } },
            url: 'file:///local/a.mp3',
        } as unknown as MusicItem;
        expect(
            await resolveDownloadSource(null, withHls, 'standard', 'asc'),
        ).toBeNull();
    });
});

/** 能跨插件换源的插件替身：search 出候选、getMediaSource 按候选给直链 */
const mkForeignPlugin = (over: {
    platform: string;
    candidates?: MusicItem[];
    search?: () => Promise<{ data: MusicItem[] }>;
    getMediaSource?: (
        m: MusicItem,
        q: QualityKey,
    ) => Promise<MediaSource | null>;
}): Plugin =>
    ({
        platform: over.platform,
        supportedMethods: new Set(['search', 'getMediaSource']),
        methods: {
            search: jest.fn(
                over.search ?? (async () => ({ data: over.candidates ?? [] })),
            ),
            getMediaSource: jest.fn(over.getMediaSource ?? (async () => null)),
        },
    } as unknown as Plugin);

const candidateOf = (id: string, title: string, artist: string) =>
    ({ platform: 'foreign', id, title, artist } as unknown as MusicItem);

describe('resolveDownloadSource 相似歌换源兜底', () => {
    it('本插件给不出源时，用其它插件的相似歌解析出直链', async () => {
        const dead = mkPlugin(async () => null);
        const foreign = mkForeignPlugin({
            platform: 'foreign',
            candidates: [candidateOf('f1', 't', 'a')],
            getMediaSource: async (m, q) =>
                m.id === 'f1' && q === 'standard'
                    ? { url: 'https://y/f1.mp3' }
                    : null,
        });
        const r = await resolveDownloadSource(dead, music, 'standard', 'asc', [
            foreign,
        ]);
        expect(r?.url).toBe('https://y/f1.mp3');
        expect(searchCallOf(foreign)).toEqual(['t', 1, 'music']);
    });

    it('本插件有源时不去别的插件搜', async () => {
        const plugin = mkPlugin(async () => ({ url: 'https://x/a.mp3' }));
        const foreign = mkForeignPlugin({ platform: 'foreign' });
        await resolveDownloadSource(plugin, music, 'standard', 'asc', [
            foreign,
        ]);
        expect(foreign.methods.search).not.toHaveBeenCalled();
        expect(foreign.methods.getMediaSource).not.toHaveBeenCalled();
    });

    it('候选都不像同一首时不下手（不会拿别的歌当下载源）', async () => {
        const dead = mkPlugin(async () => null);
        const foreign = mkForeignPlugin({
            platform: 'foreign',
            candidates: [candidateOf('x1', '完全不同的歌', '别人')],
            getMediaSource: async () => ({ url: 'https://y/other.mp3' }),
        });
        expect(
            await resolveDownloadSource(dead, music, 'standard', 'asc', [
                foreign,
            ]),
        ).toBeNull();
        expect(foreign.methods.getMediaSource).not.toHaveBeenCalled();
    });

    it('一个插件搜不动就换下一个（搜索抛错不拖垮整趟）', async () => {
        const dead = mkPlugin(async () => null);
        const broken = mkForeignPlugin({
            platform: 'broken',
            search: async () => {
                throw new Error('boom');
            },
            getMediaSource: async () => ({ url: 'https://y/broken.mp3' }),
        });
        const works = mkForeignPlugin({
            platform: 'works',
            candidates: [candidateOf('w1', 't', 'a')],
            getMediaSource: async () => ({ url: 'https://y/w1.mp3' }),
        });
        const r = await resolveDownloadSource(dead, music, 'standard', 'asc', [
            broken,
            works,
        ]);
        expect(r?.url).toBe('https://y/w1.mp3');
    });
});

/** 取某插件 `search` 的首次调用实参（替身前三参：query / page / type） */
function searchCallOf(plugin: Plugin): unknown[] {
    const search = plugin.methods.search as unknown as jest.Mock;
    return search.mock.calls[0]?.slice(0, 3) ?? [];
}
