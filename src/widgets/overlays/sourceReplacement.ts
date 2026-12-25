/**
 * 换源面板 → 播放器队列的接线：试听 / 采用都把队列里原曲那一项原地换成新来源（保位置）
 * 不能追加到队尾：那样播完会回绕到歌单第一首，当前播放位置也丢了
 * 连续试听多个结果时锚点跟着换到上一个结果，始终替换同一个队列位置
 */
import { useCallback, useRef } from 'react';

import { player } from '@/core/player';

import type { MediaRef, MusicItem } from '@/types';

const refOf = (item: MusicItem): MediaRef => ({
    platform: item.platform,
    id: item.id,
});

export function useSourceReplacement(target: MusicItem) {
    const anchorRef = useRef<MediaRef>(refOf(target));

    /** 试听：替换锚点所在那一项并播放该结果（跳过本地同名文件优先）；resolve = 是否原地替换 */
    const previewReplacing = useCallback(
        (item: MusicItem): Promise<void> =>
            player
                .playReplacingSource(anchorRef.current, item, {
                    skipLocalFiles: true,
                })
                .then(replaced => {
                    if (replaced) {
                        anchorRef.current = refOf(item);
                    }
                }),
        [],
    );

    /** 采用：同步播放器队列（正在播的当前曲直接改播新来源）；不命中队列时为 no-op */
    const replaceInQueue = useCallback(
        (item: MusicItem): Promise<void> =>
            player
                .replaceMusicInQueue(anchorRef.current, item)
                .then(replaced => {
                    if (replaced) {
                        anchorRef.current = refOf(item);
                    }
                }),
        [],
    );

    return { previewReplacing, replaceInQueue };
}
