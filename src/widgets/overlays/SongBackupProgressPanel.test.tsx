/** 备份 / 恢复进度面板：锁住「一共 / 重复 / 待传 / 已传 / 失败」完整统计 */
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { showSongBackupProgressPanel } from './SongBackupProgressPanel';

import type {
    SongBackupProgress,
    SongBackupResult,
    SongBackupTask,
} from '@/core/songBackup';

const mockStart = {
    backup: jest.fn(),
    restore: jest.fn(),
};

jest.mock('@/core/songBackup', () => ({
    songBackup: {
        startBackup: () => mockStart.backup(),
        startRestore: () => mockStart.restore(),
    },
}));
jest.mock('@/components/overlay', () => ({
    definePanel: (view: unknown) => view,
}));
jest.mock('@/components/ui/Button', () => ({ Button: 'Button' }));
jest.mock('@/components/ui/ProgressBar', () => ({
    ProgressBar: 'ProgressBar',
}));
jest.mock('@/components/ui/Text', () => ({ Text: 'Text' }));
jest.mock('@/design', () => {
    const token = new Proxy({}, { get: () => 8 });
    return { space: token };
});
jest.mock('@/i18n', () => ({
    useT: () => (key: string, params?: Record<string, unknown>) =>
        `${key}${params ? JSON.stringify(params) : ''}`,
}));

const Panel = showSongBackupProgressPanel as unknown as React.ComponentType<{
    payload: { kind: 'backup' | 'restore' };
    close: () => void;
}>;

let renderer: ReactTestRenderer;

function makeTask(progress: SongBackupProgress): {
    task: SongBackupTask;
    finish: (result: SongBackupResult) => void;
} {
    let finish: (result: SongBackupResult) => void = () => undefined;
    const promise = new Promise<SongBackupResult>(resolve => {
        finish = resolve;
    });
    return {
        task: {
            type: progress.direction === 'upload' ? 'backup' : 'restore',
            promise,
            progress,
            subscribe(listener) {
                listener(progress);
                return () => undefined;
            },
            cancel: jest.fn(),
        },
        finish,
    };
}

function render(kind: 'backup' | 'restore', task: SongBackupTask) {
    mockStart[kind].mockReturnValue(task);
    act(() => {
        renderer = create(<Panel payload={{ kind }} close={jest.fn()} />);
    });
}

function text(): string {
    return JSON.stringify(renderer.toJSON()).replace(/\\"/g, '"');
}

const baseProgress: SongBackupProgress = {
    done: 7,
    total: 231,
    all: 307,
    name: 'song.mp3',
    uploaded: 0,
    downloaded: 7,
    skipped: 76,
    failed: 0,
    transferredBytes: 40 * 1024 * 1024,
    totalBytes: 800 * 1024 * 1024,
    speed: 2 * 1024 * 1024,
    direction: 'download',
};

beforeEach(() => {
    jest.clearAllMocks();
});

it('恢复中显示总数、重复、待下载、已下载、失败与字节进度', () => {
    render('restore', makeTask(baseProgress).task);

    const output = text();
    expect(output).toContain('songBackup.progress.all{"count":307}');
    expect(output).toContain('songBackup.progress.duplicates{"count":76}');
    expect(output).toContain(
        'songBackup.progress.pendingDownload{"count":224}',
    );
    expect(output).toContain('songBackup.progress.downloaded{"count":7}');
    expect(output).toContain('songBackup.progress.failed{"count":0}');
    expect(output).toContain('songBackup.progress.bytes');
    expect(output).toContain('songBackup.progress.speed');
});

it('备份中同样显示完整统计，方向与用词切换为上传', () => {
    const progress: SongBackupProgress = {
        ...baseProgress,
        direction: 'upload',
        uploaded: 7,
        downloaded: 0,
    };
    render('backup', makeTask(progress).task);

    const output = text();
    expect(output).toContain('songBackup.progress.all{"count":307}');
    expect(output).toContain('songBackup.progress.pendingUpload{"count":224}');
    expect(output).toContain('songBackup.progress.uploaded{"count":7}');
    expect(output).not.toContain('songBackup.progress.pendingDownload');
});

it('完成后以结果口径显示统计，并给出完成状态', async () => {
    const { task, finish } = makeTask(baseProgress);
    render('restore', task);

    const result: SongBackupResult = {
        all: 307,
        total: 307,
        uploaded: 0,
        downloaded: 231,
        skipped: 76,
        failed: 0,
        cancelled: false,
    };
    await act(async () => {
        finish(result);
    });

    const output = text();
    expect(output).toContain('songBackup.progress.finishedRestore');
    expect(output).toContain('songBackup.progress.all{"count":307}');
    expect(output).toContain('songBackup.progress.duplicates{"count":76}');
    expect(output).toContain('songBackup.progress.downloaded{"count":231}');
});
