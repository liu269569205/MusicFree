/**
 * 把「一首歌 + 想要的音质」解析成「一条现在能下的直链」
 *
 * 只管「能不能拿到源」，不管「什么时候拿」也不管拿到之后干什么：无状态、不碰队列。
 * 插件是第三方 JS，故本模块只做归一化与逐档回退；**超时由调度方负责**（唯一超时所有者）
 */
import { TimeoutError, withTimeout } from '@/infra/timer';
import { cloneJson } from '@/utils/json';
import { pickLoudness } from '@/utils/loudness';
import {
    isQualityKey,
    pickSimilarMusic,
    QUALITY_KEYS,
    similarSearchTitle,
} from '@/utils/media';

import type { DownloadSource } from './types';
import type { Plugin } from '@/core/plugin';
import type { DeepReadonly, MediaSource, MusicItem, QualityKey } from '@/types';

/** 相似歌换源时每个插件取前几条候选（对齐播放侧） */
const SIMILAR_CANDIDATES = 2;
/** 相似歌换源：单次搜索超时（对齐播放侧） */
const SIMILAR_SEARCH_TIMEOUT_MS = 8000;
/** 相似歌换源：单次 getMediaSource 超时（对齐播放侧） */
const SIMILAR_GET_SOURCE_TIMEOUT_MS = 10000;
/** 相似歌换源：一趟兜底的总预算，遍历多个插件时不能让它无限延长 */
const SIMILAR_BUDGET_MS = 20000;

/**
 * 音质回退顺序：从目标开始，按方向（asc=优先更高、desc=优先更低）依次尝试
 * 例：目标 standard、asc → [standard, high, super, low]
 */
export function getQualityFallbackOrder(
    target: QualityKey,
    direction: 'asc' | 'desc',
): QualityKey[] {
    const t = QUALITY_KEYS.indexOf(target);
    if (t < 0) {
        return [...QUALITY_KEYS];
    }
    const higher = QUALITY_KEYS.slice(t + 1); // 比目标高，升序
    const lower = QUALITY_KEYS.slice(0, t).reverse(); // 比目标低，降序（就近优先）
    return direction === 'asc'
        ? [target, ...higher, ...lower]
        : [target, ...lower, ...higher];
}

/**
 * 下载源解析：按下载音质回退调 `plugin.getMediaSource`，取首个可下载候选（http(s) progressive 直链）
 * 每个候选统一归一化（校验/复制 headers、并入 userAgent、采信插件声明的实际音质）；无效候选跳过继续回退，
 * getMediaSource 抛错视为该档无源；插件给不出源时再兜底：
 * 条目自带的「内嵌音源 / 直链」→ 其它启用插件的相似歌换源（与播放侧同序）
 * 全部失败返 null
 * 注：插件调用本身不另计时（下载调度统一超时）；只有「相似歌换源」自带预算——它要遍历多个插件，
 * 头一个卡死的不能吃掉整段调度预算，否则后面的插件连试都轮不上
 * 注：URL 内嵌 basic auth 归一化（player 有）属边缘场景，暂未做
 */
export async function resolveDownloadSource(
    plugin: Plugin | null,
    music: DeepReadonly<MusicItem>,
    target: QualityKey,
    direction: 'asc' | 'desc',
    similarPlugins: readonly Plugin[] = [],
): Promise<DownloadSource | null> {
    // 传一次性普通快照给插件，避免插件原地修改污染 registry 持有的真相源；不可序列化则无法安全解析
    const snapshot = cloneJson(music) as MusicItem | undefined;
    if (!snapshot) {
        return null;
    }
    const order = getQualityFallbackOrder(target, direction);
    if (plugin) {
        const source = await resolveViaPlugin(plugin, snapshot, order);
        if (source) {
            return source;
        }
    }
    const embedded = resolveEmbeddedSource(snapshot, order);
    if (embedded) {
        return embedded;
    }
    return resolveSimilarSource(snapshot, order, similarPlugins);
}

/** 在给定插件上按音质回退链取首个可下载源；插件缺 getMediaSource / 每档都无源则返 null */
async function resolveViaPlugin(
    plugin: Plugin,
    snapshot: MusicItem,
    order: readonly QualityKey[],
): Promise<DownloadSource | null> {
    const getMediaSource = plugin.methods?.getMediaSource;
    if (typeof getMediaSource !== 'function') {
        return null;
    }
    for (const quality of order) {
        const ms = await getMediaSource
            .call(plugin.methods, snapshot, quality)
            .catch(() => null);
        const source = normalizeSource(ms, quality);
        if (source) {
            return source;
        }
    }
    return null;
}

/**
 * 相似歌换源兜底：跨插件模糊搜同一首，换一个还能给出直链的源
 *
 * 播放侧本来就有这条路（`basic.tryChangeSourceWhenPlayFail`）：本插件下架 / 接口失效时，
 * 播放换到别的插件照样出声。下载不走同一条路的话，就变成「听得到、永远下不来」——
 * 用户点了只能看到一条 sourceUnavailable 的失败记录。同序同口径：`search(query, 1, 'music')`
 * 取前几条候选 → `pickSimilarMusic` 择优 → 该插件按音质回退解析
 */
async function resolveSimilarSource(
    snapshot: MusicItem,
    order: readonly QualityKey[],
    plugins: readonly Plugin[],
): Promise<DownloadSource | null> {
    if (plugins.length === 0) {
        return null;
    }
    const query = similarSearchTitle(snapshot);
    if (!query) {
        return null;
    }
    const deadline = Date.now() + SIMILAR_BUDGET_MS;
    for (const plugin of plugins) {
        const methods = plugin.methods;
        if (
            !plugin.supportedMethods.has('search') ||
            !plugin.supportedMethods.has('getMediaSource') ||
            typeof methods?.search !== 'function' ||
            typeof methods?.getMediaSource !== 'function'
        ) {
            continue;
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
            return null;
        }
        let candidates: MusicItem[];
        try {
            const result = await withTimeout(
                methods.search(query, 1, 'music'),
                Math.min(SIMILAR_SEARCH_TIMEOUT_MS, remaining),
            );
            candidates = (result?.data ?? []).slice(0, SIMILAR_CANDIDATES);
        } catch {
            continue; // 搜不动 / 搜超时：换下一个插件
        }
        const match = pickSimilarMusic(snapshot, candidates);
        if (!match) {
            continue;
        }
        for (const quality of order) {
            const left = deadline - Date.now();
            if (left <= 0) {
                return null;
            }
            let ms: MediaSource | null;
            try {
                ms = await withTimeout(
                    methods.getMediaSource(match, quality),
                    Math.min(SIMILAR_GET_SOURCE_TIMEOUT_MS, left),
                );
            } catch (e) {
                // 后端卡住：别的档位走的是同一个后端，再试只是耗光预算
                if (e instanceof TimeoutError) {
                    break;
                }
                continue; // 这一档报错 → 换下一档
            }
            const source = normalizeSource(ms ?? null, quality);
            if (source) {
                return source;
            }
        }
    }
    return null;
}

/**
 * 条目自带的内嵌音源 / 直链兜底（对齐播放侧 `#tryEmbedded` 的顺序：`source[q]` → `qualities[q].url` → `item.url`）
 * 不少插件把可播直链直接内嵌在条目里、`getMediaSource` 缺实现或要登录 Cookie：
 * 播放能靠这条兜底出声，下载不该因为插件给不出源就整条失败
 */
function resolveEmbeddedSource(
    snapshot: MusicItem,
    order: readonly QualityKey[],
): DownloadSource | null {
    for (const quality of order) {
        const embed = snapshot.source?.[quality];
        const embedSource = embed ? normalizeSource(embed, quality) : null;
        if (embedSource) {
            return embedSource;
        }
        const qualityUrl = snapshot.qualities?.[quality]?.url;
        if (typeof qualityUrl === 'string') {
            const source = normalizeSource({ url: qualityUrl }, quality);
            if (source) {
                return source;
            }
        }
    }
    if (typeof snapshot.url === 'string') {
        // 通用直链没有音质信息，按 standard 记（与播放侧口径一致）
        return normalizeSource({ url: snapshot.url }, 'standard');
    }
    return null;
}

/** 把插件候选归一为可下载源；非法（非字符串 url / 非 http(s) / HLS·DASH）返回 null */
function normalizeSource(
    ms: MediaSource | null,
    requested: QualityKey,
): DownloadSource | null {
    const url = typeof ms?.url === 'string' ? ms.url.trim() : '';
    if (!url || !isDownloadableHttpUrl(url)) {
        return null;
    }

    const headers: Record<string, string> = {};
    if (ms?.headers) {
        for (const [k, v] of Object.entries(ms.headers)) {
            if (typeof v === 'string') {
                headers[k] = v; // 校验 + 复制，切断对插件对象的可变引用
            }
        }
    }
    if (
        typeof ms?.userAgent === 'string' &&
        ms.userAgent &&
        !hasHeaderCI(headers, 'user-agent')
    ) {
        headers['User-Agent'] = ms.userAgent; // 并入，供仅靠 UA 防盗链的源
    }

    // 采信插件声明的实际命中音质（校验属于 QualityKey），否则回退请求档
    const resolvedQuality = isQualityKey(ms?.quality) ? ms.quality : requested;
    return { url, headers, resolvedQuality, ...pickLoudness(ms) };
}

/** 是否可下载的 http(s) progressive 直链：http(s) scheme + 后缀非 HLS/DASH（剥 query/fragment 后判） */
function isDownloadableHttpUrl(url: string): boolean {
    const lower = url.toLowerCase();
    if (!lower.startsWith('http://') && !lower.startsWith('https://')) {
        return false;
    }
    const clean = lower.split('#')[0]?.split('?')[0] ?? '';
    return !clean.endsWith('.m3u8') && !clean.endsWith('.mpd');
}

/** 某 header 是否已存在（大小写不敏感） */
function hasHeaderCI(headers: Record<string, string>, name: string): boolean {
    const lower = name.toLowerCase();
    return Object.keys(headers).some(k => k.toLowerCase() === lower);
}
