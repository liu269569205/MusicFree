/**
 * 自动下载：开播的在线曲，下载目录里没有同名音频才入队
 * 本地文件与来源试听（isPreviewing）跳过；索引读失败宁可多下一份
 */
jest.mock('@/core/download', () => ({
    download: { enqueue: jest.fn(() => 1) },
}));
jest.mock('@/core/player', () => ({
    player: {
        subscribePlaybackStarted: jest.fn(),
        isPreviewing: jest.fn(() => false),
    },
}));
jest.mock('@/core/songFiles', () => ({
    songFiles: { getMatchedFiles: jest.fn(async () => []) },
}));

import { download } from '@/core/download';
import { player } from '@/core/player';
import { songFiles } from '@/core/songFiles';
import { LOCAL_MEDIA_PLATFORM } from '@/utils/media';

import { installAutoDownload } from './autoDownload';

import type { MusicItem } from '@/types';

/** 让 then / catch 链跑完 */
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

let onStart: (item: MusicItem) => void = () => undefined;

const track = (over: Partial<MusicItem> = {}): MusicItem =>
    ({ platform: 'other', id: 'a', title: '标题', ...over } as MusicItem);

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(player.subscribePlaybackStarted).mockImplementation(cb => {
        onStart = cb;
        return () => undefined;
    });
    jest.mocked(player.isPreviewing).mockReturnValue(false);
    jest.mocked(songFiles.getMatchedFiles).mockResolvedValue([]);
    installAutoDownload();
});

describe('自动下载', () => {
    it('开播的在线曲没有同名文件 → 入队下载', async () => {
        const item = track();

        onStart(item);
        await flush();

        expect(songFiles.getMatchedFiles).toHaveBeenCalledWith(item, false);
        expect(download.enqueue).toHaveBeenCalledWith([item]);
    });

    it('下载目录里已有同名音频 → 不重复下', async () => {
        jest.mocked(songFiles.getMatchedFiles).mockResolvedValue([
            { name: '标题 - 歌手.mp3', path: '/dl/标题 - 歌手.mp3' },
        ] as never);

        onStart(track());
        await flush();

        expect(download.enqueue).not.toHaveBeenCalled();
    });

    it('本地文件不下', async () => {
        onStart(track({ platform: LOCAL_MEDIA_PLATFORM }));
        await flush();

        expect(songFiles.getMatchedFiles).not.toHaveBeenCalled();
        expect(download.enqueue).not.toHaveBeenCalled();
    });

    it('来源试听（isPreviewing）不下：试听不该把磁盘塞满', async () => {
        jest.mocked(player.isPreviewing).mockReturnValue(true);

        onStart(track());
        await flush();

        expect(download.enqueue).not.toHaveBeenCalled();
    });

    it('索引读失败 → 宁可多下一份也别无声漏掉', async () => {
        jest.mocked(songFiles.getMatchedFiles).mockRejectedValue(
            new Error('boom'),
        );

        onStart(track());
        await flush();

        expect(download.enqueue).toHaveBeenCalledTimes(1);
    });
});
