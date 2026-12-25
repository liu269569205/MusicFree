/**
 * skipLocalFiles：来源试听（换源面板 / 搜索结果）跳过「本地文件优先」——
 * 指定文件 / 下载锚点 / 同名兜底都不查，直接向插件要源，也不把这份文件记成本地关联；
 * 本地曲库的歌（platform=本地）不受开关影响，仍从文件播
 */
import { LOCAL_MEDIA_PLATFORM } from '@/utils/media';

import { SourceResolver } from './sourceResolver';

import type { SourceCache } from './sourceCache';
import type { IConfig } from '@/core/config';
import type { IMediaMeta } from '@/core/mediaMeta';
import type { IPluginManager, Plugin } from '@/core/plugin';
import type { MusicItem } from '@/types';

jest.mock('@/native/audioEngine', () => ({
    StreamType: { Progressive: 'progressive', Hls: 'hls', Dash: 'dash' },
}));
// sourceCache 构造即开 MMKV（ESM，Jest 不转译）；本用例用假 cache，切断这条 import 链即可
jest.mock('@/infra/storage', () => ({
    getOrCreateMMKV: () => ({}),
    getObject: () => undefined,
    setObject: () => true,
}));
jest.mock('@/infra/network', () => ({
    getNetworkClass: async () => 'nonCellular',
    onNetworkClassChange: () => () => undefined,
}));
const exists = jest.fn<Promise<boolean>, [string]>();
jest.mock('@dr.pogodin/react-native-fs', () => ({
    exists: (path: string) => mockExists(path),
}));
const mockExists = (path: string) => exists(path);
jest.mock('@/infra/timer', () => {
    class TimeoutError extends Error {}
    return {
        TimeoutError,
        delay: () => Promise.resolve(),
        withTimeout: <T>(promise: Promise<T>) => promise,
    };
});

// import 已提到顶部（import/order）；此处只需常量

const item = { platform: 'demo', id: 's1', title: 't' } as MusicItem;

function createResolver(
    over: {
        localFiles?: { path: string; quality?: string }[];
        overridePath?: string | null;
        sameNamePath?: string | null;
        pluginUrl?: string;
    } = {},
) {
    const plugin = {
        platform: 'demo',
        supportedMethods: new Set(['getMediaSource']),
        methods: {
            getMediaSource: jest
                .fn()
                .mockResolvedValue({
                    url: over.pluginUrl ?? 'https://demo/s1.mp3',
                }),
        },
        definition: {},
    } as unknown as Plugin;
    const config = {
        get: (key: string) =>
            key === 'basic.useCelluarNetworkPlay' ? true : undefined,
    } as unknown as IConfig;
    const cache = {
        rememberStreamType: jest.fn(),
        resolveWith: async (
            _key: string,
            factory: () => Promise<{ resolved: unknown } | null>,
        ) => (await factory())?.resolved ?? null,
    } as unknown as SourceCache;
    const getLocalFiles = jest.fn(() => over.localFiles ?? []);
    const setLocalPath = jest.fn();
    const getOverride = jest.fn(() => over.overridePath ?? null);
    const setOverride = jest.fn();
    const findLocalFileBySong = jest.fn(async () => over.sameNamePath ?? null);
    const resolver = new SourceResolver({
        pluginManager: {
            pickSourcePlugin: () => plugin,
            getAll: () => [plugin],
            isEnabled: () => true,
        } as unknown as IPluginManager,
        mediaMeta: { getLocalFiles, setLocalPath } as unknown as IMediaMeta,
        config,
        cache,
        songFiles: { getOverride, setOverride, findLocalFileBySong },
    });
    return {
        resolver,
        plugin,
        getLocalFiles,
        setLocalPath,
        getOverride,
        setOverride,
        findLocalFileBySong,
    };
}

beforeEach(() => {
    exists.mockReset();
    exists.mockResolvedValue(true);
});

describe('SourceResolver skipLocalFiles', () => {
    it('不带开关：照旧优先本地锚点，不问插件', async () => {
        const { resolver, plugin } = createResolver({
            localFiles: [{ path: '/download/a.mp3', quality: 'high' }],
        });

        expect(await resolver.resolve(item, 'standard')).toMatchObject({
            ok: true,
            source: {
                source: { url: 'file:///download/a.mp3' },
                quality: 'high',
            },
        });
        expect(plugin.methods.getMediaSource).not.toHaveBeenCalled();
    });

    it('带开关：跳过指定文件 / 下载锚点，拿插件的源', async () => {
        const { resolver, plugin, getLocalFiles, getOverride } = createResolver(
            {
                localFiles: [{ path: '/download/a.mp3', quality: 'high' }],
                overridePath: '/download/chosen.mp3',
                pluginUrl: 'https://demo/s1.mp3',
            },
        );

        expect(
            await resolver.resolve(item, 'standard', { skipLocalFiles: true }),
        ).toMatchObject({
            ok: true,
            source: {
                source: { url: 'https://demo/s1.mp3' },
                streamType: 'progressive',
                quality: 'standard',
            },
        });
        expect(plugin.methods.getMediaSource).toHaveBeenCalled();
        expect(getLocalFiles).not.toHaveBeenCalled();
        expect(getOverride).not.toHaveBeenCalled();
        expect(exists).not.toHaveBeenCalled();
    });

    it('带开关：同名兜底也不查，不把同名文件记成这首歌的本地关联', async () => {
        const { resolver, findLocalFileBySong, setLocalPath, setOverride } =
            createResolver({ sameNamePath: '/download/同名.mp3' });

        expect(
            await resolver.resolve(item, 'standard', { skipLocalFiles: true }),
        ).toMatchObject({
            ok: true,
            source: { source: { url: 'https://demo/s1.mp3' } },
        });
        expect(findLocalFileBySong).not.toHaveBeenCalled();
        expect(setLocalPath).not.toHaveBeenCalled();
        expect(setOverride).not.toHaveBeenCalled();
    });

    it('不带开关时同名兜底仍生效（对照）', async () => {
        const { resolver, setOverride, setLocalPath } = createResolver({
            sameNamePath: '/download/same.mp3',
        });

        expect(await resolver.resolve(item, 'standard')).toMatchObject({
            ok: true,
            source: { source: { url: 'file:///download/same.mp3' } },
        });
        expect(setOverride).toHaveBeenCalledWith(item, '/download/same.mp3');
        expect(setLocalPath).toHaveBeenCalledWith(item, '/download/same.mp3');
    });

    it('本地曲库的歌不受开关影响：仍播本地文件', async () => {
        const local = {
            platform: LOCAL_MEDIA_PLATFORM,
            id: 'l1',
            title: '本地曲',
        } as MusicItem;
        const { resolver, plugin } = createResolver({
            localFiles: [{ path: '/music/local.mp3' }],
        });

        expect(
            await resolver.resolve(local, 'standard', { skipLocalFiles: true }),
        ).toMatchObject({
            ok: true,
            source: {
                source: { url: 'file:///music/local.mp3' },
                streamType: 'progressive',
            },
        });
        expect(plugin.methods.getMediaSource).not.toHaveBeenCalled();
    });
});
