/* eslint-disable no-bitwise -- base64 编解码必须用位运算 */
/**
 * 歌曲备份专用 WebDAV 端口
 *
 * 与文本备份的 WebdavStore 分开：歌曲是二进制且体量大，走原生 XHR 的
 * base64 请求体上传 / RNFS 流式下载，不能把整首歌读进 JS 字符串。
 * 凭据由 core 从 config 读出后传入，本模块不碰配置。
 */
import {
    AuthType,
    createClient,
    type FileStat,
    type WebDAVClient,
} from 'webdav';

import { delay } from './timer';
import { createWebdavStore, WebdavRequestError } from './webdav';

/** 远端歌曲文件条目：完整文件名 + 字节数（精确去重与进度总量） */
export interface SongWebdavFile {
    name: string;
    size: number;
}

export interface SongWebdavCredentials {
    url: string;
    username: string;
    password: string;
}

export interface SongWebdavStore {
    /** 探测连接并列出远端目录文件数；目录不存在视为 0（还没备份过） */
    testConnection(dir: string): Promise<number>;
    /** 逐级创建远端目录 */
    ensureDir(path: string): Promise<void>;
    /** 列出目录下的文件（不递归） */
    listFiles(dir: string): Promise<SongWebdavFile[]>;
    /**
     * 远端文件的完整下载 URL；`path` 传**未编码**的原始路径，
     * 由 webdav 库的 encodePath 统一编码（调用方不要再 encodeURIComponent，否则双重编码）
     */
    fileUrl(path: string): string;
    /** Basic 认证头（RN 无 Buffer，自己编码） */
    authHeader(): string;
    /**
     * 上传二进制：RN 原生层识别 `{ base64 }` 请求体，绕开 webdav 库在 RN 下
     * 不收 Uint8Array、RN Blob 不支持 ArrayBuffer 两个坑
     * `path` 传**未编码**的原始路径（同上，库内部会编码一次）
     */
    uploadBinary(
        path: string,
        base64: string,
        byteCount: number,
        onBytes?: (bytes: number) => void,
    ): Promise<void>;
}

const METADATA_TIMEOUT_MS = 20_000;
const TRANSFER_TIMEOUT_BASE_MS = 20_000;
/** 16 KiB/s 的吞吐地板：比任何还能用的链路都慢，避免慢网被误掐 */
const TRANSFER_FLOOR_BYTES_PER_MS = 16;

function transferTimeoutFor(bytes: number): number {
    const count = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
    return TRANSFER_TIMEOUT_BASE_MS + count / TRANSFER_FLOOR_BYTES_PER_MS;
}

/**
 * 元数据请求：自带超时预算，且预算到点 promise 一定 reject
 * webdav 库的列目录不透传 signal，光 abort 无法保证请求结束——
 * 所以取消走独立的 race 腿，不让 UI 跟着悬住
 */
async function runRequest<T>(
    budgetMs: number,
    external: AbortSignal | undefined,
    run: () => Promise<T>,
    method: string,
): Promise<T> {
    if (external?.aborted) {
        throw new WebdavRequestError('cancelled');
    }
    const controller = new AbortController();
    const timer = new AbortController();
    let timedOut = false;
    const budget = delay(budgetMs, {
        runInBackground: true,
        signal: timer.signal,
    }).then(() => {
        timedOut = true;
        controller.abort();
        throw new WebdavRequestError('timeout');
    });
    budget.catch(() => undefined);

    let rejectCancelled: ((error: WebdavRequestError) => void) | undefined;
    const cancellation = external
        ? new Promise<never>((_resolve, reject) => {
              rejectCancelled = reject;
          })
        : undefined;
    cancellation?.catch(() => undefined);
    const onAbort = () => {
        controller.abort();
        rejectCancelled?.(new WebdavRequestError('cancelled'));
    };
    external?.addEventListener('abort', onAbort, { once: true });

    try {
        const racers: Promise<T>[] = [run(), budget];
        if (cancellation) {
            racers.push(cancellation);
        }
        return await Promise.race(racers);
    } catch (error) {
        if (error instanceof WebdavRequestError) {
            throw error;
        }
        if (external?.aborted) {
            throw new WebdavRequestError('cancelled');
        }
        if (timedOut) {
            throw new WebdavRequestError('timeout');
        }
        if (
            error instanceof Error &&
            typeof (error as { status?: unknown }).status === 'number'
        ) {
            const status = (error as Error & { status: number }).status;
            throw Object.assign(new Error(`WebDAV ${method}: HTTP ${status}`), {
                status,
            });
        }
        throw error;
    } finally {
        timer.abort();
        external?.removeEventListener('abort', onAbort);
    }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 字符串 → UTF-8 字节（Basic 认证里的中文用户名/密码） */
function utf8Bytes(text: string): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c < 0x80) {
            out.push(c);
        } else if (c < 0x800) {
            out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
        } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
            const next = text.charCodeAt(++i);
            const cp = 0x10000 + ((c - 0xd800) << 10) + (next - 0xdc00);
            out.push(
                0xf0 | (cp >> 18),
                0x80 | ((cp >> 12) & 63),
                0x80 | ((cp >> 6) & 63),
                0x80 | (cp & 63),
            );
        } else {
            out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        }
    }
    return new Uint8Array(out);
}

function bytesToBase64(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const b0 = bytes[i]!;
        const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
        const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
        out += B64[b0 >> 2];
        out += B64[((b0 & 3) << 4) | (b1 >> 4)];
        out += i + 1 < bytes.length ? B64[((b1 & 15) << 2) | (b2 >> 6)] : '=';
        out += i + 2 < bytes.length ? B64[b2 & 63] : '=';
    }
    return out;
}

/** 建歌曲备份专用端口；凭据与取消信号都来自调用方 */
export function createSongWebdavStore(
    cred: SongWebdavCredentials,
    options?: { signal?: AbortSignal },
): SongWebdavStore {
    const client: WebDAVClient = createClient(cred.url, {
        authType: AuthType.Password,
        username: cred.username,
        password: cred.password,
    });
    const external = options?.signal;
    const authHeader = () =>
        `Basic ${bytesToBase64(
            utf8Bytes(`${cred.username}:${cred.password}`),
        )}`;

    const list = (dir: string): Promise<FileStat[]> =>
        runRequest(
            METADATA_TIMEOUT_MS,
            external,
            () => client.getDirectoryContents(dir, { deep: false }),
            'PROPFIND',
        );

    return {
        async testConnection(dir) {
            try {
                const items = await list(dir);
                return items.filter(item => item.type === 'file').length;
            } catch (error) {
                // 目录还没建过：连接本身是通的，只是没有文件
                if (
                    error instanceof Error &&
                    (error as { status?: number }).status === 404
                ) {
                    return 0;
                }
                throw error;
            }
        },
        async ensureDir(path) {
            // 文本备份端口已实现逐级 MKCOL，且每级都带 signal，直接复用
            await createWebdavStore(cred, options).ensureDir(path);
        },
        async listFiles(dir) {
            const items = await list(dir);
            return items
                .filter(item => item.type === 'file' && item.basename)
                .map(item => ({
                    name: item.basename,
                    size: Number(item.size) || 0,
                }));
        },
        fileUrl(path) {
            return client.getFileDownloadLink(path);
        },
        authHeader,
        async uploadBinary(path, base64, byteCount, onBytes) {
            if (external?.aborted) {
                throw new WebdavRequestError('cancelled');
            }
            const url = client.getFileUploadLink(path);
            const header = authHeader();
            let xhrRef: XMLHttpRequest | undefined;
            const onAbort = () => {
                try {
                    xhrRef?.abort();
                } catch {
                    // 已经结束
                }
            };
            external?.addEventListener('abort', onAbort, { once: true });

            const upload = new Promise<void>((resolve, reject) => {
                const xhr = new XMLHttpRequest();
                xhrRef = xhr;
                xhr.open('PUT', url);
                xhr.setRequestHeader('Authorization', header);
                xhr.setRequestHeader(
                    'Content-Type',
                    'application/octet-stream',
                );
                xhr.timeout = transferTimeoutFor(byteCount);
                let sent = 0;
                const push = (n: number) => {
                    if (n > 0) {
                        sent += n;
                        onBytes?.(n);
                    }
                };
                try {
                    if (xhr.upload) {
                        xhr.upload.onprogress = (event: ProgressEvent) => {
                            push((event.loaded || 0) - sent);
                        };
                    }
                } catch {
                    // 没有进度事件就靠完成时补差，速度显示退化但不影响传输
                }
                xhr.onload = () => {
                    if (xhr.status >= 200 && xhr.status < 300) {
                        if (byteCount > sent) {
                            onBytes?.(byteCount - sent);
                        }
                        resolve();
                    } else {
                        reject(
                            Object.assign(
                                new Error(`WebDAV PUT: HTTP ${xhr.status}`),
                                { status: xhr.status },
                            ),
                        );
                    }
                };
                xhr.onerror = () =>
                    reject(new Error('WebDAV PUT: network error'));
                xhr.onabort = () => reject(new WebdavRequestError('cancelled'));
                xhr.ontimeout = () => reject(new WebdavRequestError('timeout'));
                xhr.send({ base64 } as unknown as Document);
            });
            upload.catch(() => undefined);
            try {
                await upload;
            } finally {
                external?.removeEventListener('abort', onAbort);
            }
        },
    };
}
