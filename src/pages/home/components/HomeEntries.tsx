import { useNavigation } from '@react-navigation/native';
import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/ui/Icon';
import { isDownloadSupported } from '@/core/download';
import { layout, opacity, radius, space, useColors } from '@/design';
import { useT } from '@/i18n';

import { EntryCards } from './EntryCards';
import { HistoryEntryCard } from './HistoryEntryCard';

import type { EntryCardItem } from './EntryCards';

/**
 * 首页入口数据：最近播放 + 四个类型入口，竖屏卡片与横屏图标条共用同一份
 * 顺序按使用频率：先「我的」（最近 / 本地 / 下载），后「发现」（榜单 / 推荐歌单）
 * 本地音乐与下载有平台条件（扫描设备音频与下载引擎目前只有 Android 有），不可用时不占位
 */
export function useHomeEntries(): EntryCardItem[] {
    const t = useT();
    const navigation = useNavigation();
    const items: EntryCardItem[] = [
        {
            key: 'history',
            label: t('history.title'),
            icon: 'history',
            a11yLabel: t('home.a11y.openHistory'),
            onPress: () => navigation.navigate('History'),
        },
    ];
    if (Platform.OS === 'android') {
        items.push({
            key: 'localMusic',
            label: t('localMusic.title'),
            icon: 'folder-open',
            a11yLabel: t('home.a11y.openLocalMusic'),
            onPress: () => navigation.navigate('LocalMusic'),
        });
    }
    if (isDownloadSupported) {
        items.push({
            key: 'downloadManager',
            label: t('downloadManager.title'),
            icon: 'download',
            a11yLabel: t('home.a11y.openDownloadManager'),
            onPress: () => navigation.navigate('DownloadManager'),
        });
    }
    items.push(
        {
            key: 'topList',
            label: t('topList.title'),
            icon: 'trophy',
            a11yLabel: t('home.a11y.openTopList'),
            onPress: () => navigation.navigate('TopList'),
        },
        {
            key: 'recommend',
            label: t('recommendPlaylists.title'),
            icon: 'flame',
            a11yLabel: t('home.a11y.openRecommendPlaylists'),
            onPress: () => navigation.navigate('RecommendPlaylists'),
        },
    );
    return items;
}

/**
 * 首页入口（竖屏）：「最近播放」通栏卡在上，类型入口网格在下；不分组、不带计数
 *
 * 最近播放是「时间」维度、其余是「来源 / 类型」维度，独占一行既表达这层差别，
 * 也让四张类型卡两列排满、不出末行孤卡（见 HistoryEntryCard）。
 * 类型差异不靠区块标题表达——三到五张卡再一分，每组只剩一两张，页面就碎了。
 * 类型卡纯导航、不订阅数据；只有最近播放卡订阅历史（副题），且高度恒定，header 高度不随数据变。
 */
export function HomeEntries() {
    const items = useHomeEntries();
    return (
        <EntryCards featured={<HistoryEntryCard />} items={items.slice(1)} />
    );
}

/**
 * 横屏入口条：五个入口只留图标，与「我的 / 收藏」Tab 同一行
 *
 * 手机横屏一栏只有半屏宽，带文字的卡片要两行、把 Tab 挤出可视区；
 * 这里压成一行图标，a11yLabel 保留完整文案，读屏信息不丢
 */
export function CompactHomeEntries() {
    const colors = useColors();
    const items = useHomeEntries();
    return (
        <View style={styles.compactRow}>
            {items.map(item => (
                <Pressable
                    key={item.key}
                    onPress={item.onPress}
                    accessibilityRole="button"
                    accessibilityLabel={item.a11yLabel}
                    style={({ pressed }) => [
                        styles.compactButton,
                        {
                            backgroundColor: colors.primarySoft,
                            opacity: pressed ? opacity.pressed : 1,
                        },
                    ]}
                >
                    <Icon name={item.icon} size="md" color="onPrimarySoft" />
                </Pressable>
            ))}
        </View>
    );
}

const styles = StyleSheet.create({
    compactRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.xs,
        paddingLeft: layout.screenGutter,
    },
    compactButton: {
        width: 36,
        height: 36,
        borderRadius: radius.md,
        alignItems: 'center',
        justifyContent: 'center',
    },
});
