/**
 * 本地下载文件索引与「指定使用文件」
 *
 * 下载目录里的音频文件与歌曲按「文件名含完整歌名」宽匹配（见 utils/songFileMatch），
 * 为列表行的数字角标与文件面板提供数据；用户可在文件面板里为某首歌手动指定使用哪个文件，
 * 播放解析时该文件优先级最高（缺失则自动回退自动匹配）。
 *
 * 覆盖映射按 mediaKey(platform+id) 存 MMKV，与旧版 0.6.x 的「歌名@作者」映射不共用键，
 * 旧数据不会被误读；不匹配目录扫描结果不影响解析回退。
 *
 * 单独成文件：index 只做 barrel，instance / hooks 从此文件取类型，避免 barrel 回环
 */
import { readDir } from '@dr.pogodin/react-native-fs';

import { readTags } from '@/infra/audioTags';
import { getObject, getOrCreateMMKV, setObject } from '@/infra/storage';
import { mediaKey } from '@/utils/media';
import {
    isAudioFileName,
    looseMatchSongFiles,
    normalizeSongText,
    stripAudioExtension,
    type SongFileEntry,
} from '@/utils/songFileMatch';

import type { MediaRef } from '@/types';

const OVERRIDE_STORE_ID = 'App.SongFileOverride';
const OVERRIDE_MAP_KEY = 'overridesByRef';

/** 同名兜底查不到时，距上次扫描超过这个时长就重扫一次目录（毫秒） */
const RESCAN_INTERVAL_MS = 30_000;

/**
 * 宽匹配命中里的最佳候选：优先同时含歌手的那一份（同名不同歌手很常见），否则取第一个
 * 目录扫描本身保序，同名多份（mp3 / flac）时取扫描顺序靠前的一份
 */
function pickBestMatch(
    matched: readonly SongFileEntry[],
    song: { artist?: unknown },
): SongFileEntry | null {
    const artist = normalizeSongText(song.artist);
    if (artist) {
        const withArtist = matched.find(file =>
            normalizeSongText(stripAudioExtension(file.fullName)).includes(
                artist,
            ),
        );
        if (withArtist) {
            return withArtist;
        }
    }
    return matched[0] ?? null;
}

export interface SongFilesDeps {
    /** 当前下载目录（裸路径或 file:// 前缀均可）；由组合根包 download 单例现问现取 */
    getDownloadDir(): string;
}

/** 播放解析侧只需要这一条能力：查某首歌的指定文件 */
export interface SongFileOverrideSource {
    getOverride(ref: MediaRef): string | null;
}

export class SongFiles implements SongFileOverrideSource {
    readonly #getDownloadDir: () => string;
    #files: readonly SongFileEntry[] = [];
    #loaded = false;
    #loading: Promise<void> | null = null;
    #version = 0;
    readonly #listeners = new Set<() => void>();
    #overrides: Map<string, string> | null = null;
    /** 上次目录扫描完成的时间戳（毫秒）；用于同名兜底时的节流重扫 */
    #scannedAt = 0;
    /** 文件路径 → 时长（秒）；null = 读不出。同一文件只读一次，refresh 时清空 */
    readonly #durations = new Map<string, number | null>();

    constructor(deps: SongFilesDeps) {
        this.#getDownloadDir = deps.getDownloadDir;
    }

    /** 订阅目录 / 指定文件变化（供 useSyncExternalStore 用；首个订阅者接入时懒触发一次扫描） */
    subscribe = (cb: () => void): (() => void) => {
        this.#listeners.add(cb);
        this.ensureLoaded().catch(() => undefined);
        return () => {
            this.#listeners.delete(cb);
        };
    };

    /** 版本号快照：目录扫描完成 / 指定文件变化时自增 */
    getVersion = (): number => this.#version;

    getFiles = (): readonly SongFileEntry[] => this.#files;

    /** 首次扫描（已有结果直接返回；并发共享同一次扫描） */
    ensureLoaded(): Promise<void> {
        if (this.#loaded) {
            return Promise.resolve();
        }
        return this.#load();
    }

    /** 强制重扫下载目录（打开文件面板 / 删除文件后调用） */
    refresh(): Promise<void> {
        // 文件可能已被替换：旧时长不再可信，随目录重扫一起作废
        this.#durations.clear();
        return this.#load();
    }

    /**
     * 读取单个音频文件的时长（秒）；读不出返回 null，不抛给 UI
     * 原生 TagLib 只对受支持格式给时长，失败一律按「未知」处理，不影响试听与关联
     */
    async getDuration(path: string): Promise<number | null> {
        if (this.#durations.has(path)) {
            return this.#durations.get(path) ?? null;
        }
        let seconds: number | null = null;
        try {
            const { durationMs } = await readTags(path);
            if (Number.isFinite(durationMs) && durationMs > 0) {
                seconds = durationMs / 1000;
            }
        } catch {
            // 格式不支持 / 文件被删 / 无权限：时长未知即可
        }
        this.#durations.set(path, seconds);
        return seconds;
    }

    /** 宽匹配到的文件数（同步读缓存；未扫描完成前为 0） */
    countForSong(song: { title?: unknown; artist?: unknown }): number {
        return looseMatchSongFiles(this.#files, song).length;
    }

    /** 宽匹配到的文件列表；默认强制刷新目录后再匹配 */
    async getMatchedFiles(
        song: { title?: unknown; artist?: unknown },
        force = true,
    ): Promise<SongFileEntry[]> {
        if (force) {
            await this.refresh().catch(() => undefined);
        } else {
            await this.ensureLoaded().catch(() => undefined);
        }
        return looseMatchSongFiles(this.#files, song);
    }

    getOverride(ref: MediaRef): string | null {
        return this.#readOverrides().get(mediaKey(ref)) ?? null;
    }

    /**
     * 「同名文件」兜底：本地锚点全部失效（文件被外部改名 / 移动 / 删除）时，
     * 按歌名（+歌手）在下载目录里找一份存在的文件，供播放解析回退使用
     *
     * 命中与否都不写任何持久化（锚点、指定文件都不动）：目录可能被外部改动，
     * 一次探测失败不足以说明用户的下载记录该被改写
     */
    async findLocalFileBySong(song: {
        title?: unknown;
        artist?: unknown;
    }): Promise<string | null> {
        await this.ensureLoaded().catch(() => undefined);
        let matched = looseMatchSongFiles(this.#files, song);
        // 首次没命中时重扫一次（节流）：目录可能刚被外部改名 / 拷入新文件
        if (
            matched.length === 0 &&
            Date.now() - this.#scannedAt >= RESCAN_INTERVAL_MS
        ) {
            await this.refresh().catch(() => undefined);
            matched = looseMatchSongFiles(this.#files, song);
        }
        return pickBestMatch(matched, song)?.path ?? null;
    }

    setOverride(ref: MediaRef, path: string): void {
        if (!path) {
            return;
        }
        const map = this.#readOverrides();
        map.set(mediaKey(ref), path);
        this.#persistOverrides(map);
        this.#bump();
    }

    clearOverride(ref: MediaRef): void {
        const map = this.#readOverrides();
        if (!map.delete(mediaKey(ref))) {
            return;
        }
        this.#persistOverrides(map);
        this.#bump();
    }

    #bump(): void {
        this.#version += 1;
        this.#listeners.forEach(cb => {
            try {
                cb();
            } catch {
                // 单个订阅者出错不影响其它订阅者与写入
            }
        });
    }

    #load(): Promise<void> {
        if (this.#loading) {
            return this.#loading;
        }
        const run = (async () => {
            try {
                this.#files = await this.#scan();
            } catch {
                // 目录不可读：保留旧缓存（没有就是空），下一次 force 刷新再试
            } finally {
                this.#loaded = true;
                this.#scannedAt = Date.now();
                this.#loading = null;
                this.#bump();
            }
        })();
        this.#loading = run;
        return run;
    }

    /** 扫下载目录 + 旧版前缀式文件（上级目录里以目录名开头的音频） */
    async #scan(): Promise<SongFileEntry[]> {
        const raw = this.#getDownloadDir();
        const bare = raw.startsWith('file://')
            ? raw.slice('file://'.length)
            : raw;
        const dir = bare.replace(/[\\/]+$/, '');
        const out: SongFileEntry[] = [];
        const seen = new Set<string>();
        const collect = async (path: string, prefix?: string) => {
            let entries;
            try {
                entries = await readDir(path);
            } catch {
                return;
            }
            for (const file of entries) {
                if (file.isDirectory()) {
                    continue;
                }
                if (typeof file.name !== 'string' || !file.name) {
                    continue;
                }
                if (prefix !== undefined && !file.name.startsWith(prefix)) {
                    continue;
                }
                if (!isAudioFileName(file.name)) {
                    continue;
                }
                if (seen.has(file.path)) {
                    continue;
                }
                seen.add(file.path);
                out.push({
                    fullName: file.name,
                    path: file.path,
                    size: Number(file.size) || 0,
                });
            }
        };
        await collect(dir);
        // 旧版本下载器把目录名当文件名前缀落在上级目录，如 Download/music元力QQ@...mp3
        if (!/[\\/]$/.test(bare)) {
            const slash = dir.lastIndexOf('/');
            if (slash > 0) {
                const prefix = dir.slice(slash + 1);
                if (prefix) {
                    await collect(dir.slice(0, slash), prefix);
                }
            }
        }
        return out;
    }

    #readOverrides(): Map<string, string> {
        if (this.#overrides) {
            return this.#overrides;
        }
        const map = new Map<string, string>();
        try {
            const raw = getObject<unknown>(
                getOrCreateMMKV(OVERRIDE_STORE_ID),
                OVERRIDE_MAP_KEY,
            );
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                for (const [key, value] of Object.entries(raw)) {
                    if (typeof value === 'string' && value) {
                        map.set(key, value);
                    }
                }
            }
        } catch {
            // 存储损坏按无指定处理
        }
        this.#overrides = map;
        return map;
    }

    #persistOverrides(map: Map<string, string>): void {
        const record: Record<string, string> = {};
        map.forEach((value, key) => {
            record[key] = value;
        });
        try {
            setObject(
                getOrCreateMMKV(OVERRIDE_STORE_ID),
                OVERRIDE_MAP_KEY,
                record,
            );
        } catch {
            // 写失败只影响持久化，本次会话内存映射仍生效
        }
    }
}
