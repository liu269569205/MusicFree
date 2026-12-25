/**
 * 换源面板：采用成功立刻入队下载、结果行时长按需向来源补
 * UI 全部替换成字符串/极简渲染，只看交互回调
 */
import { useQuery } from '@tanstack/react-query';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { showToast } from '@/components/overlay';
import { download } from '@/core/download';
import { player } from '@/core/player';
import { playlist } from '@/core/playlist';

import { showSwitchSourcePanel } from './SwitchSourcePanel';

import type { SwitchSourceInput } from './SwitchSourcePanel';
import type { MusicItem } from '@/types';

const target = {
    platform: 'old',
    id: 't-1',
    title: '祈祷',
    artist: '王杰',
} as MusicItem;
const result = {
    platform: 'new',
    id: 'r-1',
    title: '祈祷',
    artist: '王杰&王韵婵',
} as MusicItem;

jest.mock('@/core/plugin', () => ({
    pluginQueryKey: (...parts: unknown[]) => parts.join(':'),
    useSearchablePlugins: () => [
        {
            platform: 'new',
            hash: 'h1',
            supportedMethods: new Set(['getMusicInfo']),
            methods: { getMusicInfo: jest.fn() },
        },
    ],
}));
jest.mock('@tanstack/react-query', () => ({
    useInfiniteQuery: () => ({
        data: { pages: [{ data: [result], isEnd: true }] },
        isLoading: false,
        isError: false,
        hasNextPage: false,
        isFetchingNextPage: false,
        isFetchNextPageError: false,
        fetchNextPage: jest.fn(),
        refetch: jest.fn(),
    }),
    useQuery: jest.fn(() => ({ data: undefined })),
}));
jest.mock('@/core/player', () => ({
    player: {
        play: jest.fn(() => Promise.resolve()),
        playReplacingSource: jest.fn(() => Promise.resolve(true)),
        replaceMusicInQueue: jest.fn(() => Promise.resolve(true)),
    },
}));
jest.mock('@/core/playlist', () => ({
    playlist: { replaceMusicInLocalPlaylist: jest.fn() },
}));
jest.mock('@/core/download', () => ({
    download: { enqueue: jest.fn(() => 1) },
}));
jest.mock('@/hooks/useOrientation', () => ({
    useOrientation: () => 'portrait',
}));
jest.mock('@/i18n', () => ({
    useT: () => (key: string, params?: Record<string, unknown>) =>
        params ? `${key}:${JSON.stringify(params)}` : key,
}));
jest.mock('@/components/overlay', () => ({
    definePanel: (view: unknown) => view,
    showToast: jest.fn(),
    useOverlayStatus: () => ({ contentMaxHeight: 800 }),
}));
jest.mock('@/components/ui/Box', () => ({
    Box: (props: { children?: React.ReactNode }) =>
        require('react').createElement(
            require('react').Fragment,
            null,
            props.children,
        ),
}));
jest.mock('@/components/ui/Button', () => ({ Button: 'Button' }));
jest.mock('@/components/ui/ChipRow', () => ({ ChipRow: 'ChipRow' }));
jest.mock('@/components/ui/ContentUnavailable', () => ({
    ContentUnavailable: 'ContentUnavailable',
}));
jest.mock('@/components/ui/IconButton', () => ({ IconButton: 'IconButton' }));
jest.mock('@/components/ui/Input', () => ({ Input: 'Input' }));
jest.mock('@/components/ui/ListItem', () => ({
    // 把 trailing 摊出来：换源按钮在 trailing 里，字符串替身不会渲染它；
    // onPress 挂到可查找的替身上，供「点结果行 = 试听」用例按下
    ListItem: (props: {
        children?: unknown;
        trailing?: unknown;
        onPress?: unknown;
    }) =>
        require('react').createElement(
            require('react').Fragment,
            null,
            require('react').createElement('ListItemStub', {
                onPress: props.onPress,
            }),
            props.trailing ?? null,
            props.children ?? null,
        ),
}));
jest.mock('@/components/ui/MediaList', () => ({
    MediaList: (props: {
        data: readonly MusicItem[];
        renderItem: (info: { item: MusicItem; index: number }) => unknown;
    }) =>
        require('react').createElement(
            require('react').Fragment,
            null,
            ...props.data.map((item, index) =>
                require('react').createElement(
                    require('react').Fragment,
                    { key: index },
                    props.renderItem({ item, index }),
                ),
            ),
        ),
}));
jest.mock('@/components/ui/Tag', () => ({ Tag: 'Tag' }));
jest.mock('@/components/ui/Text', () => ({ Text: 'Text' }));
jest.mock('@/design', () => {
    const token = new Proxy({}, { get: () => 8 });
    return { layout: token, space: token };
});

type PanelComponent = React.ComponentType<{
    payload: SwitchSourceInput;
    close: () => void;
}>;

async function renderPanel(
    playlistId: string | null = 'p1',
): Promise<ReactTestRenderer> {
    const Panel = showSwitchSourcePanel as unknown as PanelComponent;
    let renderer: ReactTestRenderer | undefined;
    await act(async () => {
        renderer = create(
            <Panel payload={{ item: target, playlistId }} close={jest.fn()} />,
        );
    });
    return renderer!;
}

/** 点结果行（试听） */
async function pressPreview(renderer: ReactTestRenderer): Promise<void> {
    const row = renderer.root.findAllByType(
        'ListItemStub' as unknown as React.ElementType,
    )[0]!;
    await act(async () => {
        (row.props.onPress as () => void)();
    });
}

/** 找到结果行尾的换源按钮并按下 */
async function pressReplace(renderer: ReactTestRenderer): Promise<void> {
    const button = renderer.root.findByProps({ icon: 'arrow-up-down' });
    await act(async () => {
        (button.props.onPress as () => void)();
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    // 复位成 0（插件「没有时长」时也常给 0）：让每例都从「没有时长」起
    result.duration = 0;
    jest.mocked(playlist.replaceMusicInLocalPlaylist).mockResolvedValue(
        'replaced',
    );
    jest.mocked(useQuery).mockReturnValue({ data: undefined } as never);
});

describe('换源成功立刻下载', () => {
    it('采用成功 → 新来源入队下载，并弹成功提示', async () => {
        const renderer = await renderPanel();

        await pressReplace(renderer);

        expect(playlist.replaceMusicInLocalPlaylist).toHaveBeenCalledWith(
            'p1',
            { platform: target.platform, id: target.id },
            result,
        );
        expect(download.enqueue).toHaveBeenCalledWith([result]);
        expect(player.replaceMusicInQueue).toHaveBeenCalledWith(
            { platform: target.platform, id: target.id },
            result,
        );
        expect(showToast).toHaveBeenCalledWith(
            expect.stringContaining('switchSourcePanel.replaceSuccess'),
            { type: 'success' },
        );
    });

    it('换源未命中（notFound）→ 不入队下载', async () => {
        jest.mocked(playlist.replaceMusicInLocalPlaylist).mockResolvedValue(
            'notFound',
        );
        const renderer = await renderPanel();

        await pressReplace(renderer);

        expect(download.enqueue).not.toHaveBeenCalled();
    });
});

describe('换源保队列位置', () => {
    it('试听结果 → 原地替换队列里的原曲（不追加到队尾）', async () => {
        const renderer = await renderPanel();

        await pressPreview(renderer);

        expect(player.playReplacingSource).toHaveBeenCalledWith(
            { platform: target.platform, id: target.id },
            result,
            { skipLocalFiles: true },
        );
    });

    it('试听后再采用 → 队列里替换的是试听结果那一项（锚点跟着换）', async () => {
        const renderer = await renderPanel();

        await pressPreview(renderer);
        await pressReplace(renderer);

        expect(player.replaceMusicInQueue).toHaveBeenCalledWith(
            { platform: result.platform, id: result.id },
            result,
        );
    });

    it('无歌单上下文：点结果行 = 原地替换播放（不动歌单）', async () => {
        const renderer = await renderPanel(null);

        await pressPreview(renderer);

        expect(playlist.replaceMusicInLocalPlaylist).not.toHaveBeenCalled();
        expect(player.playReplacingSource).toHaveBeenCalledWith(
            { platform: target.platform, id: target.id },
            result,
            { skipLocalFiles: true },
        );
    });
});

describe('结果行时长', () => {
    it('搜索没带时长 → 按需向该来源的 getMusicInfo 要一次', async () => {
        await renderPanel();

        expect(useQuery).toHaveBeenCalledWith(
            expect.objectContaining({
                enabled: true,
                queryFn: expect.any(Function),
            }),
        );
    });

    it('搜索已带时长 → 直接用，不再问来源', async () => {
        result.duration = 272;

        const renderer = await renderPanel();

        expect(useQuery).toHaveBeenCalledWith(
            expect.objectContaining({ enabled: false }),
        );
        const texts = renderer.root
            .findAll(node => (node.type as unknown) === 'Text')
            .map(node => node.props.children);
        expect(texts).toContain('04:32');
    });

    it('getMusicInfo 补回时长 → 行尾显示', async () => {
        jest.mocked(useQuery).mockReturnValue({
            data: { duration: 272 },
        } as never);

        const renderer = await renderPanel();
        const texts = renderer.root
            .findAll(node => (node.type as unknown) === 'Text')
            .map(node => node.props.children);

        expect(texts).toContain('04:32');
    });
});
