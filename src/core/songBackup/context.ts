/** 传输上下文与共享工具：被主流程与下载实现共同使用 */
import { exists, unlink } from '@dr.pogodin/react-native-fs';

import type { SongBackupProgress } from './types';
import type { SongWebdavStore } from '@/infra/songWebdav';

export const CONCURRENCY = 3;
export const MULTIPART_THRESHOLD = 4 * 1024 * 1024;
export const PART_SIZE = 4 * 1024 * 1024;
const PROGRESS_THROTTLE_MS = 400;

export interface RemoteEntry {
    name: string;
    size: number;
}

/** 一次任务一份；取消时只动这一份 */
export interface RunContext {
    type: 'backup' | 'restore';
    cancelled: boolean;
    controller: AbortController;
    store: SongWebdavStore;
    remoteDir: string;
    localDir: string;
    partsDir: string;
    /** 在途下载 jobId：取消时逐个 stopDownload */
    jobs: Set<number>;
    /** 已写 / 正在写的目标文件：取消时删半成品 */
    partials: Set<string>;
    listeners: Set<(progress: SongBackupProgress) => void>;
    progress: SongBackupProgress;
    lastEmitAt: number;
    meter: ReturnType<typeof createSpeedMeter>;
    ticker: ReturnType<typeof setInterval> | null;
}

/** 最近 3 秒的字节增量/时间差；传输停下来时速度会自然衰减到 0 */
export function createSpeedMeter() {
    const WINDOW = 3000;
    const startedAt = Date.now();
    let total = 0;
    const samples: { t: number; b: number }[] = [];

    const trim = (now: number) => {
        while (samples.length > 1 && now - samples[0]!.t > WINDOW) {
            samples.shift();
        }
    };

    return {
        add(bytes: number) {
            if (!(bytes > 0)) {
                return;
            }
            total += bytes;
            const now = Date.now();
            samples.push({ t: now, b: total });
            if (samples.length > 300) {
                samples.splice(0, samples.length - 300);
            }
            trim(now);
        },
        get total() {
            return total;
        },
        speed(): number {
            if (!total) {
                return 0;
            }
            const now = Date.now();
            trim(now);
            const base = samples.length ? samples[0]! : { t: startedAt, b: 0 };
            const dt = (now - base.t) / 1000;
            if (dt < 0.3) {
                return total / Math.max(0.3, (now - startedAt) / 1000);
            }
            return (total - base.b) / dt;
        },
    };
}

export function emitProgress(ctx: RunContext, force = false) {
    if (!ctx.listeners.size) {
        return;
    }
    const now = Date.now();
    if (!force && now - ctx.lastEmitAt < PROGRESS_THROTTLE_MS) {
        return;
    }
    ctx.lastEmitAt = now;
    ctx.progress = {
        ...ctx.progress,
        transferredBytes: ctx.meter.total,
        speed: ctx.meter.speed(),
    };
    ctx.listeners.forEach(listener => {
        try {
            listener(ctx.progress);
        } catch {
            // 一个坏订阅者不能拖垮整次传输
        }
    });
}

export async function removeQuietly(path: string) {
    try {
        if (await exists(path)) {
            await unlink(path);
        }
    } catch {
        // 文件可能已不在，忽略
    }
}

/** 简单并发池：取消后停在安全点，不再启动新文件 */
export async function runPool<T>(
    items: readonly T[],
    ctx: RunContext,
    worker: (item: T) => Promise<void>,
) {
    let cursor = 0;
    const runners: Promise<void>[] = [];
    const size = Math.max(1, Math.min(CONCURRENCY, items.length));
    for (let i = 0; i < size; i++) {
        runners.push(
            (async () => {
                for (;;) {
                    if (ctx.cancelled) {
                        return;
                    }
                    const index = cursor++;
                    if (index >= items.length) {
                        return;
                    }
                    await worker(items[index]!);
                }
            })(),
        );
    }
    await Promise.all(runners);
}

export function authHeaders(ctx: RunContext): Record<string, string> {
    return {
        Authorization: ctx.store.authHeader(),
        'Content-Type': 'application/octet-stream',
    };
}

/** 取消信号：让在途传输不必等它自然结束 */
export function cancelledPromise(ctx: RunContext): Promise<never> {
    if (ctx.controller.signal.aborted) {
        return Promise.reject(new Error('CANCELLED'));
    }
    return new Promise((_resolve, reject) => {
        ctx.controller.signal.addEventListener(
            'abort',
            () => reject(new Error('CANCELLED')),
            { once: true },
        );
    });
}
