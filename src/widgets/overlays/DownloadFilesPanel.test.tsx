/**
 * 本地下载文件面板的三种候选文件交互：
 * 点行只试听（不改播放源）、行尾 link 才设为播放源、副标题显示实测时长
 */
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { localMusic } from '@/core/localMusic';
import { player } from '@/core/player';
import { songFiles } from '@/core/songFiles';
import { showConfirmDialog } from '@/widgets/overlays/ConfirmDialog';

import { showDownloadFilesPanel } from './DownloadFilesPanel';

import type { MusicItem } from '@/types';

const files = [
    {
        fullName: '稻香 - 周杰伦.mp3',
        path: '/sdcard/Download/music/a.mp3',
        size: 8_000_000,
    },
    {
        fullName: '[music]qq@123@稻香@周杰伦.flac',
        path: '/sdcard/Download/music/b.flac',
        size: 30_000_000,
    },
];

jest.mock('@/core/player', () => ({
    player: { play: jest.fn(() => Promise.resolve()) },
}));
jest.mock('@/core/songFiles', () => ({
    songFiles: {
        getOverride: jest.fn(),
        getMatchedFiles: jest.fn(),
        getDuration: jest.fn(),
        setOverride: jest.fn(),
        clearOverride: jest.fn(),
        refresh: jest.fn(() => Promise.resolve()),
    },
}));
jest.mock('@/core/localMusic', () => ({
    localRefOfPath: (path: string) => ({ platform: '本地', id: path }),
    localMusic: {
        requestFileWriteAccess: jest.fn(() => Promise.resolve('granted')),
        openPermissionSettings: jest.fn(() => Promise.resolve()),
        deleteFilesAt: jest.fn(() =>
            Promise.resolve({ deleted: 1, failures: [] }),
        ),
    },
}));
jest.mock('@/widgets/overlays/ConfirmDialog', () => ({
    showConfirmDialog: jest.fn(() => Promise.resolve(true)),
}));
jest.mock('@/components/overlay', () => ({
    definePanel: (view: unknown) => view,
    showToast: jest.fn(),
}));
jest.mock('@/components/ui/ContentUnavailable', () => ({
    ContentUnavailable: 'ContentUnavailable',
}));
jest.mock('@/components/ui/IconButton', () => ({
    IconButton: 'IconButton',
    iconButtonEdgeInset: () => 8,
}));
jest.mock('@/components/ui/ListItem', () => ({ ListItem: 'ListItem' }));
jest.mock('@/components/ui/PanelRow', () => ({ PanelRow: 'PanelRow' }));
jest.mock('@/components/ui/Spinner', () => ({ Spinner: 'Spinner' }));
jest.mock('@/components/ui/Text', () => ({ Text: 'Text' }));
jest.mock('@/design', () => {
    const token = new Proxy({}, { get: () => 8 });
    return {
        layout: token,
        space: token,
        useColors: () => new Proxy({}, { get: () => '#000' }),
    };
});
jest.mock('@/i18n', () => ({
    useT: () => (key: string, params?: Record<string, unknown>) =>
        `${key}${params ? JSON.stringify(params) : ''}`,
}));

const Panel = showDownloadFilesPanel as unknown as React.ComponentType<{
    payload: { item: MusicItem };
    close: () => void;
}>;

const item: MusicItem = {
    platform: 'netease',
    id: '1',
    title: '稻香',
    artist: '周杰伦',
    album: '',
    artwork: '',
    duration: 0,
};

let renderer: ReactTestRenderer;

async function render() {
    await act(async () => {
        renderer = create(<Panel payload={{ item }} close={jest.fn()} />);
    });
}

function rows() {
    return renderer.root.findAllByType('ListItem' as never);
}

/** mock 成字符串组件后，trailing / subtitle 里的 React element 不会被继续渲染，直接从 props 取 */
function flattenText(node: unknown): string {
    if (typeof node === 'string' || typeof node === 'number') {
        return String(node);
    }
    if (Array.isArray(node)) {
        return node.map(flattenText).join('');
    }
    if (React.isValidElement(node)) {
        return flattenText((node.props as { children?: unknown }).children);
    }
    return '';
}

const mockPlay = jest.mocked(player.play);
const mockSetOverride = jest.mocked(songFiles.setOverride);

/** trailing 是字符串组件 ListItem 的 props，图标按钮作为 element 从 children 里取 */
function trailingButton(rowIndex: number, labelKey: string, name: string) {
    const trailing = rows()[rowIndex]!.props.trailing as React.ReactElement<{
        children?: unknown;
    }>;
    const buttons = React.Children.toArray(
        trailing.props.children as React.ReactNode,
    ) as React.ReactElement<{
        onPress: () => void;
        accessibilityLabel: string;
    }>[];
    return buttons.find(node => {
        const label = node.props.accessibilityLabel;
        return (
            typeof label === 'string' &&
            label.includes(labelKey) &&
            label.includes(name)
        );
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(songFiles.getOverride).mockReturnValue(null);
    jest.mocked(songFiles.getMatchedFiles).mockResolvedValue(files);
    jest.mocked(songFiles.getDuration).mockImplementation(
        async (path: string) => (path.endsWith('a.mp3') ? 212.5 : null),
    );
});

it('点文件行只试听本地文件，不改播放源', async () => {
    await render();
    await act(async () => {
        await rows()[0]!.props.onPress();
    });
    expect(mockPlay).toHaveBeenCalledTimes(1);
    expect(mockPlay.mock.calls[0]![0]).toMatchObject({
        platform: '本地',
        id: files[0]!.path,
        url: expect.stringContaining('a.mp3'),
    });
    expect(mockSetOverride).not.toHaveBeenCalled();
});

it('行尾 link 按钮把该文件设为播放源，不触发试听', async () => {
    await render();
    const button = trailingButton(0, 'a11yLink', files[0]!.fullName)!;
    await act(async () => {
        button.props.onPress();
    });
    expect(mockSetOverride).toHaveBeenCalledWith(item, files[0]!.path);
    expect(mockPlay).not.toHaveBeenCalled();
});

it('行尾删除按钮：确认后删文件、刷新索引并移出列表', async () => {
    await render();
    const button = trailingButton(0, 'a11yDelete', files[0]!.fullName)!;
    await act(async () => {
        await button.props.onPress();
    });

    expect(showConfirmDialog).toHaveBeenCalledWith(
        expect.objectContaining({ danger: true }),
    );
    expect(localMusic.deleteFilesAt).toHaveBeenCalledWith([files[0]!.path]);
    expect(songFiles.refresh).toHaveBeenCalled();
    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.props.title).toBeTruthy();
});

it('取消确认时不会删除文件', async () => {
    jest.mocked(showConfirmDialog).mockResolvedValueOnce(undefined);
    await render();
    const button = trailingButton(0, 'a11yDelete', files[0]!.fullName)!;
    await act(async () => {
        await button.props.onPress();
    });
    expect(localMusic.deleteFilesAt).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(2);
});

it('每个文件行在副标题里显示实测时长，读不出的只显示大小', async () => {
    await render();
    const list = rows();
    expect(list).toHaveLength(2);
    expect(flattenText(list[0]!.props.subtitle)).toContain('03:32');
    expect(flattenText(list[1]!.props.subtitle)).toContain('--:--');
    expect(flattenText(list[1]!.props.subtitle)).toContain('MB');
});
