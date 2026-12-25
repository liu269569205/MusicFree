/**
 * 自动下载：任何「开始播放」的在线曲，只要下载目录里没有同名音频就补入下载队列
 * 挂哪儿播都算——首页分栏歌单、歌单详情页、本地音乐列表、歌单内搜索、队列自动续播
 * 判据与列表行上的数字角标同源（looseMatchSongFiles）：有同名文件就不下
 * （再下一份只会多出 `歌名 (1).mp3`，用户要的是「有文件就播本地，没有才补下」）
 * 来源试听跳过（搜索页点播 / 换源面板试听，装槽带 skipLocalFiles）：试听不该把磁盘塞满
 * 订阅「真正开播」而非当前曲变化：重新点播当前这一首（新 slotId occurrence）也会开播一次，
 * 上次下失败的可借此重试；只有切歌才触发的话，重复点同一首永远补不上
 */
import { download } from '@/core/download';
import { player } from '@/core/player';
import { songFiles } from '@/core/songFiles';
import { isLocalPlatform } from '@/utils/media';

import type { MusicItem } from '@/types';

function autoDownloadOnPlayback(item: MusicItem): void {
    // 本地文件没什么好下的；来源试听（当前曲是试听态）也不下
    if (isLocalPlatform(item.platform) || player.isPreviewing()) {
        return;
    }
    songFiles
        .getMatchedFiles(item, false)
        .then(files => {
            if (files.length === 0) {
                download.enqueue([item]);
            }
        })
        .catch(() => {
            // 索引读不出来时宁可多下一份，也别让「该下没下」无声发生
            download.enqueue([item]);
        });
}

/** 启动时调一次（download.setup 之后）；订阅随进程存活，不退订 */
export function installAutoDownload(): void {
    player.subscribePlaybackStarted(autoDownloadOnPlayback);
}
