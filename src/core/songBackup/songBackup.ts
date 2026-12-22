/**
 * 歌曲备份与恢复（独立于通用「备份与恢复」的 WebDAV 配置）
 *
 * 两个方向都按「磁盘上的完整文件名」精确比对差集，不做前缀剥离 / 模糊匹配：
 *  - 备份：本地有、远端没有同名文件 → 上传
 *  - 恢复：远端有、本地没有同名或大小不一致 → 下载
 *
 * 任务单例可取消：在途请求真中断、半成品删除；重复点击同类任务直接复用进度。
 */
import {
    exists,
    mkdir,
    readDir,
    readFile,
    stopDownload,
} from '@dr.pogodin/react-native-fs';

import {
    createSongWebdavStore,
    type SongWebdavStore,
} from '@/infra/songWebdav';
import { WebdavRequestError } from '@/infra/webdav';
import { isAudioFileName } from '@/utils/songFileMatch';

import {
    createSpeedMeter,
    emitProgress,
    removeQuietly,
    runPool,
    type RunContext,
} from './context';
import { downloadRemoteFile } from './transfer';

import type {
    SongBackupConnectionResult,
    SongBackupCredentials,
    SongBackupDeps,
    SongBackupResult,
    SongBackupTask,
} from './types';
import type { IConfig } from '@/core/config';

const DEFAULT_REMOTE_DIR = '/MusicFree/SongBackup';

/** 配置缺失：面板据此提示先去 WebDAV 设置 */
export class SongBackupNotConfiguredError extends Error {
    constructor() {
        super('song backup WebDAV not configured');
        this.name = 'SongBackupNotConfiguredError';
    }
}

interface LocalEntry {
    fullName: string;
    path: string;
    size: number;
}

function localCredentials(
    config: IConfig,
    override?: SongBackupCredentials,
): { url: string; username: string; password: string; dir: string } {
    const url = (
        override?.url ??
        config.get('songBackup.webdav.url') ??
        ''
    ).trim();
    const username =
        override?.username ?? config.get('songBackup.webdav.username') ?? '';
    const password =
        override?.password ?? config.get('songBackup.webdav.password') ?? '';
    if (!(url && username && password)) {
        throw new SongBackupNotConfiguredError();
    }
    const raw = (
        override?.path ??
        config.get('songBackup.webdav.path') ??
        ''
    ).trim();
    const dir =
        (raw || DEFAULT_REMOTE_DIR).replace(/\/+$/, '') || DEFAULT_REMOTE_DIR;
    return { url, username, password, dir: `${dir}/` };
}

export class SongBackup {
    readonly #deps: SongBackupDeps;
    #active: { ctx: RunContext; task: SongBackupTask } | null = null;

    constructor(deps: SongBackupDeps) {
        this.#deps = deps;
    }

    /** 用当前输入（未保存也算）探测；返回远端文件数供面板显示 */
    async testConnection(
        override?: SongBackupCredentials,
    ): Promise<SongBackupConnectionResult> {
        const cred = localCredentials(this.#deps.config, override);
        const store = createSongWebdavStore(cred);
        const count = await store.testConnection(cred.dir);
        return { ok: true, count };
    }

    /** 当前任务（同类重复点击时面板直接复用它） */
    getActiveTask(): SongBackupTask | null {
        return this.#active?.task ?? null;
    }

    /** 取消当前任务；在途下载立即中断，半成品删除 */
    cancel(): void {
        const active = this.#active;
        if (!active || active.ctx.cancelled) {
            return;
        }
        const ctx = active.ctx;
        ctx.cancelled = true;
        ctx.controller.abort();
        if (ctx.ticker) {
            clearInterval(ctx.ticker);
            ctx.ticker = null;
        }
        ctx.jobs.forEach(jobId => {
            try {
                stopDownload(jobId);
            } catch {
                // 任务可能已结束
            }
        });
        ctx.jobs.clear();
        ctx.partials.forEach(path => {
            removeQuietly(path).catch(() => undefined);
        });
    }

    startBackup(): SongBackupTask {
        const existing = this.#active;
        if (existing?.task.type === 'backup') {
            return existing.task;
        }
        if (existing) {
            this.cancel();
        }
        const cred = localCredentials(this.#deps.config);
        const ctx = this.#newContext('backup', cred.dir, signal =>
            createSongWebdavStore(cred, { signal }),
        );
        return this.#makeTask(ctx, () => this.#backup(ctx, ctx.store));
    }

    startRestore(): SongBackupTask {
        const existing = this.#active;
        if (existing?.task.type === 'restore') {
            return existing.task;
        }
        if (existing) {
            this.cancel();
        }
        const cred = localCredentials(this.#deps.config);
        const ctx = this.#newContext('restore', cred.dir, signal =>
            createSongWebdavStore(cred, { signal }),
        );
        return this.#makeTask(ctx, () => this.#restore(ctx, ctx.store));
    }

    #newContext(
        type: 'backup' | 'restore',
        remoteDir: string,
        makeStore: (signal: AbortSignal) => SongWebdavStore,
    ): RunContext {
        const localDir = `${this.#deps
            .getDownloadDir()
            .replace(/[/\\]+$/, '')}/`;
        const controller = new AbortController();
        return {
            type,
            cancelled: false,
            controller,
            store: makeStore(controller.signal),
            remoteDir,
            localDir,
            partsDir: `${localDir}songbackup_parts`,
            jobs: new Set(),
            partials: new Set(),
            listeners: new Set(),
            progress: {
                done: 0,
                total: 0,
                all: 0,
                name: '',
                uploaded: 0,
                downloaded: 0,
                skipped: 0,
                failed: 0,
                transferredBytes: 0,
                totalBytes: 0,
                speed: 0,
                direction: type === 'backup' ? 'upload' : 'download',
            },
            lastEmitAt: 0,
            meter: createSpeedMeter(),
            ticker: null,
        };
    }

    #makeTask(
        ctx: RunContext,
        run: () => Promise<SongBackupResult>,
    ): SongBackupTask {
        let resolveTask: ((result: SongBackupResult) => void) | undefined;
        const promise = new Promise<SongBackupResult>(resolve => {
            resolveTask = resolve;
        });
        const task: SongBackupTask = {
            type: ctx.type,
            promise,
            get progress() {
                return ctx.progress;
            },
            subscribe(listener) {
                ctx.listeners.add(listener);
                listener(ctx.progress);
                return () => ctx.listeners.delete(listener);
            },
            cancel: () => this.cancel(),
        };
        this.#active = { ctx, task };
        run()
            .then(result => {
                emitProgress(ctx, true);
                resolveTask?.(result);
            })
            .catch(() => {
                resolveTask?.({
                    all: ctx.progress.all,
                    total: ctx.progress.total,
                    uploaded: ctx.progress.uploaded,
                    downloaded: ctx.progress.downloaded,
                    skipped: ctx.progress.skipped,
                    failed: ctx.progress.failed + 1,
                    cancelled: ctx.cancelled,
                });
            })
            .finally(() => {
                if (ctx.ticker) {
                    clearInterval(ctx.ticker);
                    ctx.ticker = null;
                }
                if (this.#active?.ctx === ctx) {
                    this.#active = null;
                }
            });
        return task;
    }

    async #backup(
        ctx: RunContext,
        store: SongWebdavStore,
    ): Promise<SongBackupResult> {
        await store.ensureDir(ctx.remoteDir);
        const remote = await store.listFiles(ctx.remoteDir);
        const remoteSet = new Set(remote.map(item => item.name));
        const local = await this.#listLocalFiles(ctx.localDir);
        const pending = local.filter(item => !remoteSet.has(item.fullName));
        const skipped = local.length - pending.length;
        ctx.progress = {
            ...ctx.progress,
            done: 0,
            // 进度条只统计真正要传的文件；重复的单独计数，不占进度
            total: pending.length,
            all: local.length,
            skipped,
            totalBytes: pending.reduce((sum, item) => sum + item.size, 0),
        };
        emitProgress(ctx, true);
        if (!pending.length) {
            return {
                all: local.length,
                total: local.length,
                uploaded: 0,
                downloaded: 0,
                skipped,
                failed: 0,
                cancelled: false,
            };
        }
        ctx.ticker = setInterval(() => emitProgress(ctx), 500);
        let uploaded = 0;
        let failed = 0;
        await runPool(pending, ctx, async item => {
            ctx.progress = { ...ctx.progress, name: item.fullName };
            try {
                const base64 = await readFile(item.path, 'base64');
                if (ctx.cancelled) {
                    throw new Error('CANCELLED');
                }
                await store.uploadBinary(
                    // 传原始文件名：webdav 库的 getFileUploadLink 内部会用 encodePath 编码一次，
                    // 这里再 encodeURIComponent 会变成双重编码（含中文/空格/@ 的文件名 404）
                    `${ctx.remoteDir}${item.fullName}`,
                    base64,
                    item.size,
                    bytes => ctx.meter.add(bytes),
                );
                uploaded++;
            } catch (error) {
                if (!ctx.cancelled) {
                    failed++;
                    ctx.progress = {
                        ...ctx.progress,
                        error: `${item.fullName}: ${String(
                            error instanceof Error ? error.message : error,
                        )}`,
                    };
                }
            }
            ctx.progress = {
                ...ctx.progress,
                uploaded,
                failed,
                done: ctx.progress.done + 1,
            };
            emitProgress(ctx, true);
        });
        return {
            all: local.length,
            total: local.length,
            uploaded,
            downloaded: 0,
            skipped,
            failed,
            cancelled: ctx.cancelled,
        };
    }

    async #restore(
        ctx: RunContext,
        store: SongWebdavStore,
    ): Promise<SongBackupResult> {
        const remote = await store.listFiles(ctx.remoteDir);
        if (!remote.length) {
            throw new Error('SONGBACKUP_REMOTE_EMPTY');
        }
        await this.#ensureLocalDir(ctx.localDir);
        const local = await this.#listLocalFiles(ctx.localDir);
        const localMap = new Map(local.map(item => [item.fullName, item.size]));
        const pending = remote.filter(item => {
            const size = localMap.get(item.name);
            return size === undefined || (item.size > 0 && size !== item.size);
        });
        const skipped = remote.length - pending.length;
        ctx.progress = {
            ...ctx.progress,
            done: 0,
            // 同上：进度条只算待下载文件，本地已有的重复项不占进度
            total: pending.length,
            all: remote.length,
            skipped,
            totalBytes: pending.reduce((sum, item) => sum + item.size, 0),
        };
        emitProgress(ctx, true);
        try {
            if (pending.length) {
                await this.#ensureLocalDir(ctx.partsDir);
                ctx.ticker = setInterval(() => emitProgress(ctx), 500);
                let downloaded = 0;
                let failed = 0;
                await runPool(pending, ctx, async item => {
                    ctx.progress = { ...ctx.progress, name: item.name };
                    try {
                        await downloadRemoteFile(ctx, item);
                        downloaded++;
                    } catch (error) {
                        if (!ctx.cancelled) {
                            failed++;
                            ctx.progress = {
                                ...ctx.progress,
                                error: `${item.name}: ${String(
                                    error instanceof Error
                                        ? error.message
                                        : error,
                                )}`,
                            };
                        }
                    }
                    ctx.progress = {
                        ...ctx.progress,
                        downloaded,
                        failed,
                        done: ctx.progress.done + 1,
                    };
                    emitProgress(ctx, true);
                });
            }
        } finally {
            if (ctx.ticker) {
                clearInterval(ctx.ticker);
                ctx.ticker = null;
            }
            // 落盘完成（或中途取消）都让文件索引重扫，角标跟上真实文件
            this.#deps.onFilesChanged?.();
        }
        return {
            all: remote.length,
            total: remote.length,
            uploaded: 0,
            downloaded: ctx.progress.downloaded,
            skipped,
            failed: ctx.progress.failed,
            cancelled: ctx.cancelled,
        };
    }

    async #listLocalFiles(dir: string): Promise<LocalEntry[]> {
        try {
            const items = await readDir(dir);
            return items
                .filter(item => item.isFile() && isAudioFileName(item.name))
                .map(item => ({
                    fullName: item.name,
                    path: item.path,
                    size: Number(item.size) || 0,
                }));
        } catch {
            return [];
        }
    }

    async #ensureLocalDir(dir: string) {
        try {
            if (!(await exists(dir))) {
                await mkdir(dir);
            }
        } catch {
            // 交给后续写入报错
        }
    }
}

/** webdav 取消错误也只是取消，不让面板当成失败 */
export function isSongBackupCancelled(error: unknown): boolean {
    return error instanceof WebdavRequestError && error.kind === 'cancelled';
}
