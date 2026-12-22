import {
    downloadFile,
    exists,
    readDir,
    readFile,
    unlink,
} from '@dr.pogodin/react-native-fs';

import { createSongWebdavStore } from '@/infra/songWebdav';

import { SongBackup, SongBackupNotConfiguredError } from '.';

import type { SongBackupDeps } from './types';
import type { IConfig } from '@/core/config';

jest.mock('@/infra/webdav', () => ({
    WebdavRequestError: class extends Error {
        readonly kind: string;
        constructor(kind: string) {
            super(kind);
            this.name = 'WebdavRequestError';
            this.kind = kind;
        }
    },
}));
jest.mock('@/infra/songWebdav', () => ({
    createSongWebdavStore: jest.fn(),
}));

jest.mock('@dr.pogodin/react-native-fs', () => ({
    appendFile: jest.fn(() => Promise.resolve()),
    downloadFile: jest.fn(),
    exists: jest.fn(() => Promise.resolve(true)),
    mkdir: jest.fn(() => Promise.resolve()),
    readDir: jest.fn(() => Promise.resolve([])),
    readFile: jest.fn(() => Promise.resolve('')),
    stopDownload: jest.fn(),
    unlink: jest.fn(() => Promise.resolve()),
    writeFile: jest.fn(() => Promise.resolve()),
}));

const mockCreateStore = jest.mocked(createSongWebdavStore);
const mockReadDir = jest.mocked(readDir);
const mockReadFile = jest.mocked(readFile);
const mockDownload = jest.mocked(downloadFile);

const store = {
    testConnection: jest.fn(),
    ensureDir: jest.fn(() => Promise.resolve()),
    listFiles: jest.fn(() =>
        Promise.resolve([] as { name: string; size: number }[]),
    ),
    fileUrl: jest.fn((path: string) => `https://dav${path}`),
    authHeader: jest.fn(() => 'Basic xxx'),
    uploadBinary: jest.fn((_path: string, _base64: string, _bytes: number) =>
        Promise.resolve(),
    ),
};

const values: Record<string, string> = {
    'songBackup.webdav.url': 'https://dav',
    'songBackup.webdav.username': 'u',
    'songBackup.webdav.password': 'p',
    'songBackup.webdav.path': '/MusicFree/SongBackup',
};

const config = {
    get: jest.fn((key: string) => values[key]),
} as unknown as IConfig;

const deps: SongBackupDeps = {
    config,
    getDownloadDir: () => '/sdcard/Download/music',
    onFilesChanged: jest.fn(),
};

const localEntry = (name: string, size: number) => ({
    name,
    path: `/sdcard/Download/music/${name}`,
    size,
    isFile: () => true,
    isDirectory: () => false,
});

beforeEach(() => {
    jest.clearAllMocks();
    values['songBackup.webdav.url'] = 'https://dav';
    store.listFiles.mockResolvedValue([]);
    store.uploadBinary.mockResolvedValue(undefined);
    mockReadDir.mockResolvedValue([]);
    mockReadFile.mockResolvedValue('base64');
    mockCreateStore.mockReturnValue(store as never);
    mockDownload.mockImplementation(() => ({
        jobId: 1,
        promise: Promise.resolve({
            jobId: 1,
            statusCode: 200,
            bytesWritten: 0,
        }),
    }));
    jest.mocked(exists).mockResolvedValue(true);
    jest.mocked(unlink).mockResolvedValue(undefined);
});

describe('歌曲备份', () => {
    it('未配置 WebDAV 时直接拒绝，不发任何请求', () => {
        values['songBackup.webdav.url'] = '';
        expect(() => new SongBackup(deps).startBackup()).toThrow(
            SongBackupNotConfiguredError,
        );
        expect(mockCreateStore).not.toHaveBeenCalled();
    });

    it('按完整文件名去重：远端已有的不上传，进度只算待传文件', async () => {
        mockReadDir.mockResolvedValue([
            localEntry('a.mp3', 100),
            localEntry('b.flac', 200),
        ] as never);
        store.listFiles.mockResolvedValue([{ name: 'a.mp3', size: 100 }]);

        const task = new SongBackup(deps).startBackup();
        const result = await task.promise;

        expect(store.uploadBinary).toHaveBeenCalledTimes(1);
        expect(store.uploadBinary.mock.calls[0]![0]).toContain('b.flac');
        expect(result).toMatchObject({
            all: 2,
            total: 2,
            uploaded: 1,
            skipped: 1,
            failed: 0,
            cancelled: false,
        });
        expect(task.progress.all).toBe(2);
        expect(task.progress.total).toBe(1);
        expect(task.progress.skipped).toBe(1);
        expect(task.progress.done).toBe(1);
    });

    it('上传路径传原始文件名，不预编码（否则 webdav 库会二次编码导致 404）', async () => {
        mockReadDir.mockResolvedValue([
            localEntry('纯音乐 A@B.mp3', 100),
        ] as never);

        const task = new SongBackup(deps).startBackup();
        await task.promise;

        expect(store.uploadBinary).toHaveBeenCalledTimes(1);
        expect(store.uploadBinary.mock.calls[0]![0]).toBe(
            '/MusicFree/SongBackup/纯音乐 A@B.mp3',
        );
    });

    it('取消后任务以 cancelled 结束，不再启动新上传', async () => {
        mockReadDir.mockResolvedValue([
            localEntry('a.mp3', 100),
            localEntry('b.flac', 200),
        ] as never);
        let release: (() => void) | undefined;
        store.uploadBinary.mockImplementation(
            () =>
                new Promise<void>(resolve => {
                    release = resolve;
                }),
        );
        const backup = new SongBackup(deps);
        const task = backup.startBackup();
        await Promise.resolve();
        backup.cancel();
        // 放行在途上传，让任务走到收尾
        release?.();
        const result = await task.promise;
        expect(result.cancelled).toBe(true);
        expect(result.uploaded).toBeLessThan(2);
    });
});

describe('歌曲恢复', () => {
    it('本地已有且大小一致的文件跳过，只下载缺失文件', async () => {
        store.listFiles.mockResolvedValue([
            { name: 'a.mp3', size: 100 },
            { name: 'b.flac', size: 200 },
        ]);
        mockReadDir.mockResolvedValue([localEntry('a.mp3', 100)] as never);

        const task = new SongBackup(deps).startRestore();
        const result = await task.promise;

        expect(mockDownload).toHaveBeenCalledTimes(1);
        expect(mockDownload.mock.calls[0]![0]!.toFile).toContain('b.flac');
        expect(result).toMatchObject({
            all: 2,
            total: 2,
            downloaded: 1,
            skipped: 1,
            failed: 0,
        });
        expect(task.progress.all).toBe(2);
        expect(task.progress.total).toBe(1);
        expect(deps.onFilesChanged).toHaveBeenCalled();
    });

    it('同名但大小不一致视为半成品，重新下载', async () => {
        store.listFiles.mockResolvedValue([{ name: 'a.mp3', size: 100 }]);
        mockReadDir.mockResolvedValue([localEntry('a.mp3', 50)] as never);

        const result = await new SongBackup(deps).startRestore().promise;
        expect(mockDownload).toHaveBeenCalledTimes(1);
        expect(result.skipped).toBe(0);
        expect(result.downloaded).toBe(1);
    });
});
