/**
 * 歌曲恢复的传输实现：RNFS 原生流式落盘，大文件 Range 分片并行。
 * 不把整首歌读进 JS 堆；取消会 stopDownload 并删半成品。
 */
import {
    appendFile,
    downloadFile,
    readFile,
    writeFile,
} from '@dr.pogodin/react-native-fs';

import {
    authHeaders,
    cancelledPromise,
    emitProgress,
    MULTIPART_THRESHOLD,
    PART_SIZE,
    removeQuietly,
    runPool,
    type RemoteEntry,
    type RunContext,
} from './context';

/** RNFS 下载文件：进度回调按真实字节增量喂给速度计 */
export async function downloadOne(
    ctx: RunContext,
    entry: RemoteEntry,
    range?: { start: number; end: number },
    targetOverride?: string,
): Promise<void> {
    if (ctx.cancelled) {
        throw new Error('CANCELLED');
    }
    const target = targetOverride ?? `${ctx.localDir}${entry.name}`;
    if (!targetOverride) {
        ctx.partials.add(target);
    }
    const headers = authHeaders(ctx);
    if (range) {
        headers.Range = `bytes=${range.start}-${range.end}`;
    }
    let written = 0;
    const job = downloadFile({
        fromUrl: ctx.store.fileUrl(`${ctx.remoteDir}${entry.name}`),
        toFile: target,
        headers,
        connectionTimeout: 30_000,
        readTimeout: 120_000,
        // 每 512KB 回调一次，既不刷爆桥也能实时看到速度
        progressDivider: 512 * 1024,
        progress: result => {
            const delta = (result.bytesWritten || 0) - written;
            if (delta > 0) {
                written += delta;
                ctx.meter.add(delta);
                emitProgress(ctx);
            }
        },
    });
    job.promise.catch(() => undefined);
    ctx.jobs.add(job.jobId);

    try {
        const result = await Promise.race([job.promise, cancelledPromise(ctx)]);
        if (ctx.cancelled) {
            throw new Error('CANCELLED');
        }
        if (
            result.statusCode &&
            (result.statusCode < 200 || result.statusCode >= 300)
        ) {
            throw new Error(`HTTP ${result.statusCode}`);
        }
        if ((result.bytesWritten || 0) > written) {
            ctx.meter.add((result.bytesWritten || 0) - written);
        }
    } finally {
        ctx.jobs.delete(job.jobId);
        if (!targetOverride) {
            ctx.partials.delete(target);
        }
    }
}

/** 探测服务端是否认 Range；不认就走单线程 */
export async function probeRange(
    ctx: RunContext,
    entry: RemoteEntry,
): Promise<boolean> {
    const probe = `${ctx.partsDir}/probe_${Date.now()}.bin`;
    let supported = false;
    const job = downloadFile({
        fromUrl: ctx.store.fileUrl(`${ctx.remoteDir}${entry.name}`),
        toFile: probe,
        headers: { ...authHeaders(ctx), Range: 'bytes=0-0' },
        connectionTimeout: 30_000,
        readTimeout: 120_000,
        begin: result => {
            supported = result.statusCode === 206;
        },
    });
    job.promise.catch(() => undefined);
    ctx.jobs.add(job.jobId);
    try {
        await Promise.race([job.promise, cancelledPromise(ctx)]);
    } catch {
        // 探测失败按「不支持」处理，不影响后续单线程下载
    } finally {
        ctx.jobs.delete(job.jobId);
        await removeQuietly(probe);
    }
    return supported && !ctx.cancelled;
}

/** 大文件分片并行下载 + 顺序合并；任一片失败则清理并回退单线程 */
export async function downloadMultipart(
    ctx: RunContext,
    entry: RemoteEntry,
): Promise<void> {
    const target = `${ctx.localDir}${entry.name}`;
    ctx.partials.add(target);
    const count = Math.ceil(entry.size / PART_SIZE);
    const parts = Array.from({ length: count }, (_, index) => {
        const start = index * PART_SIZE;
        return {
            index,
            start,
            end: Math.min(start + PART_SIZE - 1, entry.size - 1),
            path: `${ctx.partsDir}/part_${index}_${encodeURIComponent(
                entry.name,
            )}.bin`,
        };
    });

    try {
        // 先建空目标，合并时逐片 append
        await writeFile(target, '');
        await runPool(parts, ctx, async part => {
            let written = 0;
            const job = downloadFile({
                fromUrl: ctx.store.fileUrl(`${ctx.remoteDir}${entry.name}`),
                toFile: part.path,
                headers: {
                    ...authHeaders(ctx),
                    Range: `bytes=${part.start}-${part.end}`,
                },
                connectionTimeout: 30_000,
                readTimeout: 120_000,
                progressDivider: 512 * 1024,
                progress: result => {
                    const delta = (result.bytesWritten || 0) - written;
                    if (delta > 0) {
                        written += delta;
                        ctx.meter.add(delta);
                        emitProgress(ctx);
                    }
                },
            });
            job.promise.catch(() => undefined);
            ctx.jobs.add(job.jobId);
            try {
                const result = await Promise.race([
                    job.promise,
                    cancelledPromise(ctx),
                ]);
                if (ctx.cancelled) {
                    throw new Error('CANCELLED');
                }
                if (
                    result.statusCode &&
                    (result.statusCode < 200 || result.statusCode >= 300)
                ) {
                    throw new Error(`HTTP ${result.statusCode}`);
                }
            } finally {
                ctx.jobs.delete(job.jobId);
            }
        });
        if (ctx.cancelled) {
            throw new Error('CANCELLED');
        }
        // 按序合并：RNFS 没有 concat，只能 base64 读取再追加
        for (const part of parts) {
            const bytes = await readFile(part.path, 'base64');
            if (bytes) {
                await appendFile(target, bytes, 'base64');
            }
        }
    } catch (error) {
        await Promise.all(parts.map(part => removeQuietly(part.path)));
        await removeQuietly(target);
        throw error;
    } finally {
        ctx.partials.delete(target);
        await Promise.all(parts.map(part => removeQuietly(part.path)));
    }
}

/** 调度：大文件先试 Range，能分片就分片，否则单线程 */
export async function downloadRemoteFile(
    ctx: RunContext,
    entry: RemoteEntry,
): Promise<void> {
    if (ctx.cancelled) {
        throw new Error('CANCELLED');
    }
    if (entry.size > MULTIPART_THRESHOLD && (await probeRange(ctx, entry))) {
        try {
            await downloadMultipart(ctx, entry);
            return;
        } catch (error) {
            if (ctx.cancelled) {
                throw error;
            }
            // 分片失败：清理后回退单线程，保证这一首还能拿到
            await removeQuietly(`${ctx.localDir}${entry.name}`);
        }
    }
    await downloadOne(ctx, entry);
}
