/**
 * 横屏分屏的歌单栏：展示一个本地歌单（含「我喜欢」）的紧凑歌曲列表
 * 顶部只有一行标题 + 曲数；长按标题回到列表顶部；列表带定位浮标 / 切歌跟随 / 换源
 * 启动恢复时首次就绪自动定位到正在播放那行（autoLocate），之后切换歌单不抢滚动位置
 */
import { useNavigation } from '@react-navigation/native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ContentUnavailable } from '@/components/ui/ContentUnavailable';
import { IconButton } from '@/components/ui/IconButton';
import { MediaList } from '@/components/ui/MediaList';
import { Spinner } from '@/components/ui/Spinner';
import { Text } from '@/components/ui/Text';
import { download } from '@/core/download';
import { errorLog } from '@/core/errorLog';
import { player, useHasCurrentMusic } from '@/core/player';
import { playlist, useLoadedPlaylistDetail } from '@/core/playlist';
import { songFiles } from '@/core/songFiles';
import { layout, space } from '@/design';
import { useCompactHeight } from '@/hooks/useCompactHeight';
import { useT } from '@/i18n';
import { isLocalPlatform, mediaKey } from '@/utils/media';
import { useCurrentMusicKey } from '@/widgets/hooks/useCurrentMusicKey';
import { MusicRow } from '@/widgets/MusicRow';
import { showMusicItemOptionsPanel } from '@/widgets/overlays/MusicItemOptionsPanel';

import type { MusicItem } from '@/types';

type LoadPhase = 'loading' | 'ready' | 'missing' | 'error';

/** 标题栏内容区高度（不含顶部状态栏安全区） */
const TITLE_BAR_HEIGHT = 44;

interface SplitPlaylistPaneProps {
    /** 要展示的本地歌单 id（含 favorite） */
    playlistId: string;
    /** 首次就绪时自动定位到当前播放曲（启动恢复）；置 false 后不再定位 */
    autoLocate?: boolean;
}

export function SplitPlaylistPane({
    playlistId,
    autoLocate = false,
}: SplitPlaylistPaneProps) {
    const t = useT();
    const navigation = useNavigation();
    const insets = useSafeAreaInsets();
    const currentKey = useCurrentMusicKey();
    const detail = useLoadedPlaylistDetail(playlistId);
    // 右栏（首页主栏）底部常驻迷你播放条；左栏没有它，底部垫片要自己留出同高
    const hasCurrent = useHasCurrentMusic();
    const compactHeight = useCompactHeight();
    // phase 绑定发起时的 id：切歌单当帧不泄露上一个歌单的状态
    const [loaded, setLoaded] = useState<{ id: string; phase: LoadPhase }>({
        id: playlistId,
        phase: 'loading',
    });
    const [scrollTopSignal, setScrollTopSignal] = useState(0);
    const [locateSignal, setLocateSignal] = useState(0);
    const locatedRef = useRef(false);

    useEffect(() => {
        let cancelled = false;
        setLoaded({ id: playlistId, phase: 'loading' });
        playlist
            .loadLocalPlaylist(playlistId)
            .then(result => {
                if (!cancelled) {
                    setLoaded({
                        id: playlistId,
                        phase: result ? 'ready' : 'missing',
                    });
                }
            })
            .catch(error => {
                if (!cancelled) {
                    errorLog.capture({ source: 'uncaught', error });
                    setLoaded({ id: playlistId, phase: 'error' });
                }
            });
        return () => {
            cancelled = true;
        };
    }, [playlistId]);

    useEffect(() => {
        locatedRef.current = false;
    }, [playlistId]);

    const phase = loaded.id === playlistId ? loaded.phase : 'loading';

    // 启动恢复：列表就绪、当前曲在歌单里 → 稍等首帧渲染完发一次定位信号
    useEffect(() => {
        if (
            !autoLocate ||
            locatedRef.current ||
            phase !== 'ready' ||
            !detail ||
            currentKey == null
        ) {
            return;
        }
        if (!detail.musicList.some(item => mediaKey(item) === currentKey)) {
            locatedRef.current = true;
            return;
        }
        // 列表首帧刚挂出来时 scrollToIndex 可能还没按真实行高落位，落点会偏几行；
        // 先跳一次、稍后再补一次（间隔 340ms，仍在启动恢复的窗口内）
        const first = setTimeout(() => setLocateSignal(n => n + 1), 80);
        const second = setTimeout(() => {
            locatedRef.current = true;
            setLocateSignal(n => n + 1);
        }, 420);
        return () => {
            clearTimeout(first);
            clearTimeout(second);
        };
    }, [autoLocate, phase, detail, currentKey]);

    const scrollToTop = useCallback(() => setScrollTopSignal(n => n + 1), []);
    // 自动下载：本歌单栏里开始播放的每一首（点播与自动切到下一首同样算）都补入下载队列，
    // 下载完成由容器通知文件索引重扫，角标随之出现。
    // 只有这一处接了自动下载，搜索页等其它列表点播不受影响——故按「在这份歌单里」过滤：
    // 从别处点播的歌即使此刻也在播，不归这里管
    // 判据与角标同源（下载目录里已有同名音频就不再下，与播放解析的同名兜底一致）：
    // 再下一份只会多出 `歌名 (1).mp3`，用户要的是「有文件就播本地，没有才补下」
    const listRef = useRef<readonly MusicItem[]>([]);
    listRef.current = detail?.musicList ?? [];
    const autoDownload = useCallback((item: MusicItem | null) => {
        if (!item || isLocalPlatform(item.platform)) {
            return;
        }
        const key = mediaKey(item);
        if (!listRef.current.some(it => mediaKey(it) === key)) {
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
                download.enqueue([item]);
            });
    }, []);
    const playFrom = useCallback(
        (item: MusicItem) => {
            const list = detail?.musicList ?? [];
            player.replaceQueueAndPlay(item, list).catch(() => {});
            // 点播当场也走一遍：重新点当前这首（比如上次下失败了）不触发切歌回调
            autoDownload(item);
        },
        [autoDownload, detail],
    );
    // 队列自己往前走（放完自动切下一首）不经过点播，故订阅当前曲变化补上
    useEffect(() => player.subscribeCurrentMusic(autoDownload), [autoDownload]);
    const openMenu = useCallback(
        (item: MusicItem) => {
            showMusicItemOptionsPanel({
                item,
                source: { kind: 'localPlaylist', playlistId },
            });
        },
        [playlistId],
    );
    // 横屏歌单栏是紧凑列表，没有详情页那套标题栏菜单；「批量管理」单独给一个入口（同详情页的 ⋮ 项）
    const openMultiSelect = useCallback(() => {
        navigation.navigate('MusicSelection', {
            kind: 'localPlaylist',
            playlistId,
        });
    }, [navigation, playlistId]);
    const renderItem = useCallback(
        ({ item, index }: { item: MusicItem; index: number }) => (
            <MusicRow
                item={item}
                position={index + 1}
                onPress={playFrom}
                onMore={openMenu}
                playlistId={playlistId}
                compact
            />
        ),
        [playFrom, openMenu, playlistId],
    );

    const title = detail
        ? detail.kind === 'favorite'
            ? t('media.favoritePlaylist')
            : detail.title.trim() || t('media.unknownTitle')
        : '';
    // 左栏底部垫片与右栏对齐：右栏底下压着迷你播放条（高度随矮窗档变化），左栏列表底部要留出同高，
    // 否则最后一行会一直滑到系统底栏（车机 dock / 手势条）里被盖住
    const bottomPad =
        insets.bottom +
        (hasCurrent
            ? compactHeight
                ? layout.miniPlayerCompactHeight
                : layout.miniPlayerHeight
            : 0);

    return (
        <View style={styles.root}>
            <View
                style={[
                    styles.titleBar,
                    {
                        paddingTop: insets.top,
                        height: TITLE_BAR_HEIGHT + insets.top,
                    },
                ]}
            >
                <Pressable
                    style={styles.titleText}
                    delayLongPress={350}
                    onLongPress={scrollToTop}
                    accessibilityHint={t(
                        'musicCollectionDetail.a11y.longPressTitleToTop',
                    )}
                >
                    <Text size="lg" weight="bold" numberOfLines={1}>
                        {title}
                    </Text>
                </Pressable>
                {detail ? (
                    <Text size="sm" color="textSecondary" numberOfLines={1}>
                        {t('media.songCount', {
                            count: detail.musicList.length,
                        })}
                    </Text>
                ) : null}
                {detail && detail.musicList.length > 0 ? (
                    <IconButton
                        icon="list-checks"
                        accessibilityLabel={t(
                            'musicCollectionDetail.batchManage',
                        )}
                        onPress={openMultiSelect}
                    />
                ) : null}
            </View>
            {phase === 'loading' ? (
                <View style={styles.center}>
                    <Spinner size="lg" color="textSecondary" />
                </View>
            ) : phase === 'missing' ? (
                <ContentUnavailable
                    icon="list-music"
                    title={t('playlistDetail.notFound')}
                />
            ) : phase === 'error' ? (
                <ContentUnavailable
                    icon="triangle-alert"
                    title={t('feedback.operationFailed')}
                />
            ) : detail ? (
                <MediaList
                    data={detail.musicList}
                    renderItem={renderItem}
                    keyExtractor={mediaKey}
                    inPane
                    locateCurrent
                    followCurrent
                    locateKey={currentKey}
                    // 本栏底下没有 MusicBar（它在首页那侧的栏里），列表下缘就在屏幕底边上：
                    // 不垫 insets.bottom，浮标会整颗落进系统底栏（车机 dock / 三键导航栏）里看不见
                    locateBottomInset={insets.bottom}
                    scrollToTopSignal={scrollTopSignal}
                    locateSignal={autoLocate ? locateSignal : undefined}
                    contentContainerStyle={{ paddingBottom: bottomPad }}
                    empty={{
                        icon: 'list-music',
                        title: t('home.split.emptyTitle'),
                        description: t('home.split.emptyHint'),
                    }}
                />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    root: {
        flex: 1,
        minWidth: 0,
    },
    /** 一行紧凑标题栏：高度对齐触控下限，左右内距与列表内容线一致 */
    titleBar: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: space.sm,
        paddingHorizontal: space.lg,
    },
    titleText: {
        flex: 1,
        height: '100%',
        justifyContent: 'center',
    },
    center: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },
});
