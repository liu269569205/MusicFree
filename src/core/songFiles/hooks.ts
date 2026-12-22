import { useEffect, useMemo, useSyncExternalStore } from 'react';

import { songFiles } from './instance';

const noopSubscribe = (): (() => void) => () => undefined;
const zeroSnapshot = (): number => 0;

/**
 * 某首歌在下载目录里的本地文件数（宽匹配；0 = 没有）
 * 目录扫描完成 / 指定文件切换后自增版本触发重渲；未扫描前返回 0
 * 单例未装配（单测直接渲染组件）时退化为恒 0，不抛
 */
export function useSongFileCount(item: {
    title?: unknown;
    artist?: unknown;
}): number {
    const title = item.title;
    const artist = item.artist;
    const store = songFiles as typeof songFiles | undefined;
    const version = useSyncExternalStore(
        store ? store.subscribe : noopSubscribe,
        store ? store.getVersion : zeroSnapshot,
        store ? store.getVersion : zeroSnapshot,
    );
    useEffect(() => {
        store?.ensureLoaded().catch(() => undefined);
    }, [store]);
    return useMemo(() => {
        // version 参与判定与依赖：文件列表 / 指定文件变化自增，驱动这里重算
        if (!store || version < 0) {
            return 0;
        }
        return store.countForSong({ title, artist });
    }, [store, version, title, artist]);
}
