/**
 * 换源面板：为某首歌从其他插件搜一个版本
 * 点结果行 = 试听（播放该结果、原地替换队列里原曲那一项，不改歌单）；尾部换源按钮 / 无歌单上下文 = 采用该结果
 * 带 playlistId（歌单详情、分栏歌单）时，采用 = 原地替换歌单里这首歌（保位置与加入时间）并同步播放器队列
 * 打开即按**歌名**自动搜一次（免空白态）；不带歌手——各家对歌手的署名（合唱 / 译名 / 后缀）常与本仓不一致，
 * 带上反而搜不到，歌名本身已足够定位；默认选中非原平台的来源，多源经 chip 行切换
 */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Keyboard, StyleSheet, View, useWindowDimensions } from 'react-native';

import { definePanel, showToast, useOverlayStatus } from '@/components/overlay';
import { Box } from '@/components/ui/Box';
import { Button } from '@/components/ui/Button';
import { ChipRow } from '@/components/ui/ChipRow';
import { ContentUnavailable } from '@/components/ui/ContentUnavailable';
import { IconButton } from '@/components/ui/IconButton';
import { Input } from '@/components/ui/Input';
import { ListItem } from '@/components/ui/ListItem';
import { MediaList } from '@/components/ui/MediaList';
import { Tag } from '@/components/ui/Tag';
import { Text } from '@/components/ui/Text';
import { download } from '@/core/download';
import { playlist } from '@/core/playlist';
import { pluginQueryKey, useSearchablePlugins } from '@/core/plugin';
import { layout, space } from '@/design';
import { useOrientation } from '@/hooks/useOrientation';
import { useT } from '@/i18n';
import { isFiniteNumber } from '@/utils/guards';
import { isSameMediaRef, mediaKey } from '@/utils/media';
import { firstNonBlank } from '@/utils/text';
import { formatDuration } from '@/utils/time';

import { useSourceReplacement } from './sourceReplacement';

import type { OverlayProps } from '@/components/overlay';
import type { Plugin } from '@/core/plugin';
import type { MusicItem, SearchResult } from '@/types';

/** 竖屏内容区高占比：给输入 / 来源 / 结果一个有界高度，仍露出背景 */
const PORTRAIT_CONTENT_RATIO = 0.72;

/** 单源音乐搜索（TanStack 无限分页）；无源 / 空词禁用请求 */
function useMusicSearch(plugin: Plugin | undefined, query: string) {
    const queryKey = useMemo(
        () =>
            pluginQueryKey(
                plugin?.platform,
                'search',
                plugin?.hash,
                'music',
                query,
            ),
        [plugin?.platform, plugin?.hash, query],
    );
    const canSearch = query !== '' && plugin != null;
    const {
        data,
        isLoading,
        isError,
        hasNextPage,
        isFetchingNextPage,
        isFetchNextPageError,
        fetchNextPage,
        refetch,
    } = useInfiniteQuery({
        queryKey,
        enabled: canSearch,
        initialPageParam: 1,
        queryFn: ({ pageParam }): Promise<SearchResult<'music'>> =>
            plugin
                ? plugin.methods.search(query, pageParam, 'music')
                : Promise.resolve({ data: [] }),
        getNextPageParam: (last, all) =>
            last.isEnd ? undefined : all.length + 1,
    });
    // 聚合类插件常在页内 / 跨页返回同 id；按 platform+id 去重，避免 FlashList keyExtractor 撞键
    const items = useMemo<MusicItem[]>(() => {
        const pages = data?.pages;
        if (!pages) {
            return [];
        }
        const seen = new Set<string>();
        const out: MusicItem[] = [];
        for (const page of pages) {
            for (const item of page.data) {
                const key = mediaKey(item);
                if (seen.has(key)) {
                    continue;
                }
                seen.add(key);
                out.push(item);
            }
        }
        return out;
    }, [data]);
    return {
        items,
        isLoading,
        isError,
        hasNextPage,
        isFetchingNextPage,
        isFetchNextPageError,
        fetchNextPage,
        refetch,
    };
}

interface SourceResultRowProps {
    item: MusicItem;
    /** 该行结果的来源插件（搜出它的那个）：缺时长时向它要一次 getMusicInfo */
    source: Plugin | undefined;
    /** 试听（播放该结果，不改歌单） */
    onPreview: (item: MusicItem) => void;
    /** 采用（给了 playlistId 时原地换源；否则等同试听） */
    onReplace?: (item: MusicItem) => void;
    replacing?: boolean;
}

/**
 * 结果行时长（秒）：多数插件的 search 不返回 duration，缺了就没得显示
 * 缺则向该来源的 getMusicInfo 要一次（按插件 + 曲目缓存，同曲只问一次）；不支持 / 要不到就返回 null
 * 行是列表惰性渲染的，只有真出现的行才发这次请求
 */
function useRowDuration(
    item: MusicItem,
    source: Plugin | undefined,
): number | null {
    const known =
        isFiniteNumber(item.duration) && item.duration > 0
            ? item.duration
            : null;
    const { data } = useQuery({
        queryKey: pluginQueryKey(
            source?.platform,
            'musicInfo',
            source?.hash,
            mediaKey(item),
        ),
        enabled:
            known === null &&
            source != null &&
            source.supportedMethods.has('getMusicInfo'),
        staleTime: Infinity,
        retry: false,
        queryFn: () => source!.methods.getMusicInfo(item),
    });
    if (known !== null) {
        return known;
    }
    const filled = data?.duration;
    return isFiniteNumber(filled) && filled > 0 ? filled : null;
}

const SourceResultRow = memo(function SourceResultRowView({
    item,
    source,
    onPreview,
    onReplace,
    replacing,
}: SourceResultRowProps) {
    const t = useT();
    const title = firstNonBlank(item.title) ?? t('media.unknownTitle');
    const duration = useRowDuration(item, source);
    const durationText = duration !== null ? formatDuration(duration) : null;
    // 时长单独摆在尾部（跟着换源按钮），不跟歌手 / 专辑挤同一行截断里
    const metaParts = [
        firstNonBlank(item.artist),
        firstNonBlank(item.album),
    ].filter(Boolean) as string[];
    return (
        <ListItem
            title={
                <Box row align="center" gap="sm">
                    <Text
                        weight="medium"
                        numberOfLines={1}
                        style={styles.title}
                    >
                        {title}
                    </Text>
                    <Tag label={item.platform} />
                </Box>
            }
            subtitle={
                metaParts.length > 0 ? (
                    <Text size="sm" color="textSecondary" numberOfLines={1}>
                        {metaParts.join(' · ')}
                    </Text>
                ) : undefined
            }
            trailing={
                durationText !== null || onReplace ? (
                    <Box row align="center" gap="sm">
                        {durationText !== null ? (
                            <Text
                                size="sm"
                                color="textSecondary"
                                numberOfLines={1}
                            >
                                {durationText}
                            </Text>
                        ) : null}
                        {onReplace ? (
                            <IconButton
                                icon="arrow-up-down"
                                accessibilityLabel={t(
                                    'switchSourcePanel.a11y.replace',
                                    {
                                        title,
                                        platform: item.platform,
                                    },
                                )}
                                busy={replacing}
                                onPress={() => onReplace(item)}
                            />
                        ) : null}
                    </Box>
                ) : undefined
            }
            onPress={() => onPreview(item)}
            accessibilityLabel={t('switchSourcePanel.a11y.result', {
                fields: [title, ...metaParts, durationText, item.platform]
                    .filter(Boolean)
                    .join('，'),
            })}
        />
    );
});

export interface SwitchSourceInput {
    /** 要换源 / 试听别源的目标曲 */
    item: MusicItem;
    /** 原曲所属本地歌单 id（含 favorite）；给了才可原地换源，缺省只能试听 */
    playlistId?: string | null;
}

function SwitchSourcePanelView({
    payload,
    close,
}: OverlayProps<SwitchSourceInput, void>) {
    const { item: target, playlistId = null } = payload;
    const t = useT();
    const orientation = useOrientation();
    const { height: windowHeight } = useWindowDimensions();
    const { contentMaxHeight } = useOverlayStatus();
    const landscape = orientation === 'landscape';

    // 支持音乐搜索的已启用插件（按用户排序）
    const sources = useSearchablePlugins('music');
    // 默认搜索词只取歌名：带歌手会把搜不到的歌挡在外面（署名差异），用户在输入框里仍可自己补歌手
    const defaultQuery = firstNonBlank(target.title) ?? '';
    // 试听 / 采用都原地替换队列里原曲那一项（保位置），连续换几个结果都落在同一格
    const { previewReplacing, replaceInQueue } = useSourceReplacement(target);

    const [draftQuery, setDraftQuery] = useState(defaultQuery);
    // 打开即搜：默认词非空即首帧提交（免空白态）；空则留 idle
    const [submittedQuery, setSubmittedQuery] = useState(defaultQuery);
    // 默认选非原平台的来源（换源本来就该先看别家），只有原平台可用时再回落到它 / 首个
    const [activePlatform, setActivePlatform] = useState<string | undefined>(
        () =>
            sources.find(p => p.platform !== target.platform)?.platform ??
            sources[0]?.platform,
    );
    // 有效源：渲染期同步派生，当前选中失效（启停 / 更新）立即回落，避免只靠 effect 补正前误显空态
    const activeSource = useMemo(
        () =>
            sources.find(p => p.platform === activePlatform) ??
            sources.find(p => p.platform !== target.platform) ??
            sources[0],
        [sources, activePlatform, target.platform],
    );
    useEffect(() => {
        if (activeSource && activeSource.platform !== activePlatform) {
            setActivePlatform(activeSource.platform);
        }
    }, [activeSource, activePlatform]);
    const sourceItems = useMemo(
        () => sources.map(p => ({ key: p.platform, label: p.platform })),
        [sources],
    );
    const {
        items,
        isLoading,
        isError,
        hasNextPage,
        isFetchingNextPage,
        isFetchNextPageError,
        fetchNextPage,
        refetch,
    } = useMusicSearch(activeSource, submittedQuery);

    // 正在换源的结果行 mediaKey（非空 = 换源进行中）：锁结果区与换源按钮，避免重复提交
    const [replacingKey, setReplacingKey] = useState<string | null>(null);
    const busy = replacingKey !== null;

    const submit = useCallback(() => {
        if (busy) {
            return;
        }
        const q = draftQuery.trim();
        if (q === '') {
            return;
        }
        setSubmittedQuery(q);
        Keyboard.dismiss();
    }, [draftQuery, busy]);

    // 仅当已提交词非空、且输入未被改动（draft 与已提交一致）才显示结果；换源进行中强制保留结果区
    const showResults =
        busy || (submittedQuery !== '' && draftQuery.trim() === submittedQuery);

    const loadMore = useCallback(() => {
        fetchNextPage({ cancelRefetch: false }).catch(() => {});
    }, [fetchNextPage]);

    const retry = useCallback(() => {
        refetch().catch(() => {});
    }, [refetch]);

    const onPreview = useCallback(
        (item: MusicItem) => {
            // 试听结果替换队列里原曲那一项（保位置）并跳过本地同名文件优先
            previewReplacing(item).catch(() => {
                showToast(t('switchSourcePanel.playFailed'), { type: 'error' });
            });
        },
        [previewReplacing, t],
    );

    const onReplace = useCallback(
        async (item: MusicItem) => {
            if (busy) {
                return;
            }
            if (!playlistId) {
                // 无歌单上下文（搜索结果 / 本地库等）：没有可替换的成员，直接播放该来源版本
                onPreview(item);
                return;
            }
            if (isSameMediaRef(target, item)) {
                showToast(t('switchSourcePanel.sameSource'));
                return;
            }
            setReplacingKey(mediaKey(item));
            try {
                const result = await playlist.replaceMusicInLocalPlaylist(
                    playlistId,
                    { platform: target.platform, id: target.id },
                    item,
                );
                if (result === 'replaced') {
                    // 换源成功就立刻下新来源的文件，不等播放：换源后多数时候是要听新来源的这份；
                    // 盘上已有同名旧文件时下载器按 Rename 并存，不覆盖（用户可自行删旧的）
                    download.enqueue([item]);
                    // 播放器队列同步换源（原地替换保位置）：不能只改歌单，队列还是旧源，
                    // 播完会接着播旧源 / 回绕到歌单第一首
                    replaceInQueue(item).catch(() => {});
                    showToast(
                        t('switchSourcePanel.replaceSuccess', {
                            platform: item.platform,
                        }),
                        { type: 'success' },
                    );
                    close();
                    return;
                }
                const reason =
                    result === 'notFound'
                        ? t('switchSourcePanel.notFound')
                        : result === 'duplicate'
                        ? t('switchSourcePanel.duplicate', {
                              platform: item.platform,
                          })
                        : t('switchSourcePanel.invalid');
                showToast(reason, { type: 'error' });
            } catch {
                showToast(t('switchSourcePanel.replaceFailed'), {
                    type: 'error',
                });
            }
            setReplacingKey(null);
        },
        [busy, playlistId, target, t, close, onPreview, replaceInQueue],
    );

    const renderRow = useCallback(
        ({ item }: { item: MusicItem }) => (
            <SourceResultRow
                item={item}
                source={activeSource}
                onPreview={onPreview}
                onReplace={playlistId ? onReplace : undefined}
                replacing={mediaKey(item) === replacingKey}
            />
        ),
        [activeSource, onPreview, onReplace, playlistId, replacingKey],
    );

    const handleSelectSource = useCallback(
        (platform: string) => {
            if (busy) {
                return;
            }
            setActivePlatform(platform);
        },
        [busy],
    );

    // 竖屏内容高度：期望占比，收敛到壳可用高之内，避免溢出被裁；横屏交给 flex
    const portraitHeight = Math.min(
        windowHeight * PORTRAIT_CONTENT_RATIO,
        contentMaxHeight ?? windowHeight,
    );

    const header = (
        <View style={styles.header}>
            <View style={styles.headerText}>
                <Text size="xl" weight="bold" numberOfLines={1}>
                    {t('switchSourcePanel.title')}
                </Text>
                <Text
                    size="sm"
                    color="textSecondary"
                    numberOfLines={1}
                    style={styles.subtitle}
                >
                    {t('switchSourcePanel.targetHint', { title: target.title })}
                </Text>
            </View>
            <IconButton
                icon="x"
                onPress={() => close()}
                accessibilityLabel={t('common.close')}
            />
        </View>
    );

    if (sources.length === 0) {
        return (
            <View
                style={landscape ? styles.rootFill : { height: portraitHeight }}
            >
                {header}
                <View style={styles.content}>
                    <ContentUnavailable
                        icon="triangle-alert"
                        title={t('switchSourcePanel.noSource')}
                        description={t('switchSourcePanel.noSourceHint')}
                    />
                </View>
            </View>
        );
    }

    return (
        <View style={landscape ? styles.rootFill : { height: portraitHeight }}>
            {header}
            <View style={styles.searchRow}>
                <Input
                    value={draftQuery}
                    onChangeText={setDraftQuery}
                    size="md"
                    leadingIcon="search"
                    clearable
                    returnKeyType="search"
                    onSubmitEditing={submit}
                    placeholder={t('switchSourcePanel.placeholder')}
                    accessibilityLabel={t('switchSourcePanel.a11y.input')}
                    style={styles.input}
                />
                <Button
                    size="md"
                    onPress={submit}
                    disabled={draftQuery.trim() === '' || busy}
                >
                    {t('common.search')}
                </Button>
            </View>
            {sources.length > 1 ? (
                <ChipRow
                    items={sourceItems}
                    activeKey={activeSource?.platform ?? ''}
                    onSelect={handleSelectSource}
                />
            ) : null}
            <View style={styles.content} pointerEvents={busy ? 'none' : 'auto'}>
                {showResults ? (
                    <MediaList
                        // 切源即重挂：列表滚动位归顶，不沿用上一来源的偏移
                        key={activeSource?.platform}
                        data={items}
                        renderItem={renderRow}
                        keyExtractor={mediaKey}
                        isLoading={isLoading}
                        hasNextPage={hasNextPage}
                        isFetchingNextPage={isFetchingNextPage}
                        isFetchNextPageError={isFetchNextPageError}
                        onEndReached={loadMore}
                        onRetryNextPage={loadMore}
                        empty={
                            isError
                                ? {
                                      icon: 'circle-x',
                                      title: t('switchSourcePanel.sourceError'),
                                      description: t(
                                          'switchSourcePanel.sourceErrorHint',
                                      ),
                                      action: {
                                          label: t('common.retry'),
                                          onPress: retry,
                                      },
                                  }
                                : {
                                      icon: 'search',
                                      title: t('switchSourcePanel.noResults'),
                                      description: t(
                                          'switchSourcePanel.noResultsHint',
                                      ),
                                  }
                        }
                    />
                ) : (
                    <ContentUnavailable
                        icon="search"
                        title={t('switchSourcePanel.idle')}
                    />
                )}
            </View>
        </View>
    );
}

/** 打开换源面板（payload.playlistId 给了才原地替换歌单成员） */
export const showSwitchSourcePanel = definePanel<SwitchSourceInput, void>(
    SwitchSourcePanelView,
    // 顶部搜索框 + 下方结果列表：键盘 overlap 不避让（面板不被顶起），被盖结果收键盘后可见
    { keyboardBehavior: 'overlap' },
);

const styles = StyleSheet.create({
    // 横屏右侧全高 sheet：整体撑满，让内容区 flex 生效
    rootFill: {
        flex: 1,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: space.sm,
        paddingLeft: layout.screenGutter,
        paddingRight: layout.screenGutter,
        paddingBottom: space.md,
    },
    headerText: {
        flex: 1,
    },
    subtitle: {
        marginTop: space.xs,
    },
    searchRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.sm,
        paddingHorizontal: space.lg,
        paddingBottom: space.md,
    },
    input: {
        flex: 1,
    },
    content: {
        flex: 1,
        minHeight: 0,
    },
    // 标题占主、可省略；来源 Tag 不压缩
    title: {
        flexShrink: 1,
    },
});
