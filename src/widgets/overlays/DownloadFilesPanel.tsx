/**
 * 本地下载文件面板：列出下载目录里与这首歌宽匹配到的全部音频文件
 * 点一行试听该文件（不改播放源）；行尾 link 按钮才把该文件设为这首歌的播放源；
 * 顶部可一键恢复自动选择。每行显示实测时长，便于在多个候选里判断哪个是对的
 */
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { definePanel, showToast } from '@/components/overlay';
import { ContentUnavailable } from '@/components/ui/ContentUnavailable';
import { IconButton, iconButtonEdgeInset } from '@/components/ui/IconButton';
import { ListItem } from '@/components/ui/ListItem';
import { PanelRow } from '@/components/ui/PanelRow';
import { Spinner } from '@/components/ui/Spinner';
import { Text } from '@/components/ui/Text';
import { localMusic, localRefOfPath } from '@/core/localMusic';
import { player } from '@/core/player';
import { songFiles } from '@/core/songFiles';
import { layout, space } from '@/design';
import { useT } from '@/i18n';
import { localPathToUri } from '@/utils/media';
import { stripAudioExtension } from '@/utils/songFileMatch';
import { firstNonBlank } from '@/utils/text';
import { formatDuration } from '@/utils/time';
import { showConfirmDialog } from '@/widgets/overlays/ConfirmDialog';

import type { OverlayProps } from '@/components/overlay';
import type { MusicItem } from '@/types';
import type { SongFileEntry } from '@/utils/songFileMatch';

export interface DownloadFilesInput {
    /** 目标歌曲（按标题宽匹配下载目录文件） */
    item: MusicItem;
}

function formatSize(bytes: number): string {
    if (!(bytes > 0)) {
        return '';
    }
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(0)} KB`;
    }
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function DownloadFilesPanelView({
    payload,
    close,
}: OverlayProps<DownloadFilesInput, void>) {
    const { item } = payload;
    const t = useT();
    const targetTitle = firstNonBlank(item.title) ?? t('media.unknownTitle');
    // null = 加载中；加载完是匹配列表（可能为空）
    const [files, setFiles] = useState<SongFileEntry[] | null>(null);
    const [overridePath, setOverridePath] = useState<string | null>(() =>
        songFiles.getOverride(item),
    );
    // 路径 → 实测时长（秒）。异步逐条补齐，读不出的文件不进表，副标题只显示大小
    const [durations, setDurations] = useState<Record<string, number>>({});

    useEffect(() => {
        let cancelled = false;
        setOverridePath(songFiles.getOverride(item));
        songFiles
            .getMatchedFiles(item, true)
            .then(list => {
                if (cancelled) {
                    return;
                }
                setFiles(list);
                // 时长异步补齐：一个文件读失败不影响其他行；面板关掉后不再回写 state
                Promise.all(
                    list.map(async file => {
                        const seconds = await songFiles.getDuration(file.path);
                        if (!cancelled && seconds != null) {
                            setDurations(prev => ({
                                ...prev,
                                [file.path]: seconds,
                            }));
                        }
                    }),
                ).catch(() => undefined);
                // 指定文件已不在匹配列表里（被删 / 改名）→ 清掉陈旧指向，免得面板显示一个不存在的选中项
                const current = songFiles.getOverride(item);
                if (current && !list.some(file => file.path === current)) {
                    songFiles.clearOverride(item);
                    setOverridePath(null);
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setFiles([]);
                }
            });
        return () => {
            cancelled = true;
        };
    }, [item]);

    /** 点行 = 试听：用本地平台身份构造临时条目，只播出该文件，不改这首歌的播放源 */
    const previewFile = async (file: SongFileEntry) => {
        const previewItem: MusicItem = {
            ...localRefOfPath(file.path),
            title: stripAudioExtension(file.fullName),
            artist: '',
            album: '',
            artwork: '',
            duration: durations[file.path] ?? 0,
            url: localPathToUri(file.path),
        };
        try {
            await player.play(previewItem);
            showToast(
                t('downloadFilesPanel.previewing', { name: file.fullName }),
                { type: 'info' },
            );
        } catch {
            showToast(t('feedback.operationFailed'), { type: 'error' });
        }
    };

    /** 行尾 link = 把该文件设为这首歌的播放源（原「指定使用文件」入口） */
    const linkFile = (file: SongFileEntry) => {
        songFiles.setOverride(item, file.path);
        setOverridePath(file.path);
        showToast(t('downloadFilesPanel.linked', { name: file.fullName }), {
            type: 'success',
        });
        close();
    };

    const restoreAuto = () => {
        songFiles.clearOverride(item);
        setOverridePath(null);
        showToast(t('downloadFilesPanel.autoRestored'), { type: 'info' });
        close();
    };

    /**
     * 删除文件（不可撤销）：确认 → 写权限 → 走 localMusic 删盘并同步本地库/下载记录，
     * 再刷新文件索引与列表。删的是当前指定文件时一并清掉 override。
     */
    const deleteFile = async (file: SongFileEntry) => {
        const ok = await showConfirmDialog({
            title: t('downloadFilesPanel.deleteConfirm.title'),
            message: t('downloadFilesPanel.deleteConfirm.message', {
                name: file.fullName,
            }),
            confirmText: t('downloadFilesPanel.deleteConfirm.confirm'),
            danger: true,
        });
        if (!ok) {
            return;
        }
        try {
            const perm = await localMusic.requestFileWriteAccess();
            if (perm !== 'granted') {
                if (perm === 'blocked') {
                    const go = await showConfirmDialog({
                        title: t('musicItemOptionsPanel.writePermission.title'),
                        message: t(
                            'musicItemOptionsPanel.writePermission.message',
                        ),
                        confirmText: t(
                            'musicItemOptionsPanel.writePermission.openSettings',
                        ),
                    });
                    if (go) {
                        await localMusic
                            .openPermissionSettings()
                            .catch(() => undefined);
                    }
                } else {
                    showToast(
                        t('musicItemOptionsPanel.writePermission.denied'),
                        {
                            type: 'info',
                        },
                    );
                }
                return;
            }
            const report = await localMusic.deleteFilesAt([file.path]);
            if (report.deleted > 0) {
                if (overridePath === file.path) {
                    songFiles.clearOverride(item);
                    setOverridePath(null);
                }
                setFiles(prev =>
                    prev
                        ? prev.filter(entry => entry.path !== file.path)
                        : prev,
                );
                await songFiles.refresh().catch(() => undefined);
                showToast(
                    t('downloadFilesPanel.deleted', { name: file.fullName }),
                    { type: 'success' },
                );
            } else {
                const code = report.failures[0]?.code ?? 'unknown';
                showToast(t(`musicItemOptionsPanel.deleteFailed.${code}`), {
                    type: 'error',
                });
            }
        } catch {
            showToast(t('musicItemOptionsPanel.deleteFailed.unknown'), {
                type: 'error',
            });
        }
    };

    return (
        <View style={styles.root}>
            <View style={styles.header}>
                <View style={styles.headerText}>
                    <Text
                        size="xl"
                        weight="bold"
                        numberOfLines={1}
                        accessibilityRole="header"
                    >
                        {t('downloadFilesPanel.title')}
                    </Text>
                    <Text
                        size="sm"
                        color="textSecondary"
                        numberOfLines={1}
                        style={styles.subtitle}
                    >
                        {t('downloadFilesPanel.subtitle', {
                            title: targetTitle,
                            count: files?.length ?? 0,
                        })}
                    </Text>
                </View>
                <IconButton
                    icon="x"
                    tone="textSecondary"
                    onPress={() => close()}
                    accessibilityLabel={t('common.close')}
                />
            </View>
            <ScrollView style={styles.body}>
                {overridePath ? (
                    <PanelRow
                        icon="rotate-ccw"
                        label={t('downloadFilesPanel.autoRestore')}
                        onPress={restoreAuto}
                    />
                ) : null}
                {files === null ? (
                    <View style={styles.center}>
                        <Spinner size="lg" color="textSecondary" />
                    </View>
                ) : files.length === 0 ? (
                    <ContentUnavailable
                        icon="folder-open"
                        title={t('downloadFilesPanel.empty')}
                        description={t('downloadFilesPanel.emptyHint')}
                        style={styles.empty}
                    />
                ) : (
                    files.map(file => {
                        const current = overridePath === file.path;
                        const seconds = durations[file.path];
                        const sizeText = formatSize(file.size);
                        // 时长放在文件下面（副标题），与大小并列：多个候选靠时长判断哪个才是目标歌曲
                        const detail = [
                            // 读不出也给占位：每一行都有时长列，不至于让人以为漏显示
                            seconds != null ? formatDuration(seconds) : '--:--',
                            sizeText,
                        ]
                            .filter(Boolean)
                            .join(' · ');
                        return (
                            <ListItem
                                key={file.path}
                                selected={current}
                                title={
                                    <Text size="md" numberOfLines={2}>
                                        {file.fullName}
                                    </Text>
                                }
                                subtitle={
                                    detail ? (
                                        <Text
                                            size="sm"
                                            color="textSecondary"
                                            numberOfLines={1}
                                        >
                                            {detail}
                                        </Text>
                                    ) : undefined
                                }
                                trailing={
                                    <View style={styles.trailing}>
                                        <IconButton
                                            compact
                                            icon={
                                                current
                                                    ? 'circle-check'
                                                    : 'link'
                                            }
                                            tone={
                                                current
                                                    ? 'primary'
                                                    : 'textSecondary'
                                            }
                                            accessibilityLabel={t(
                                                'downloadFilesPanel.a11yLink',
                                                { name: file.fullName },
                                            )}
                                            onPress={() => linkFile(file)}
                                        />
                                        <IconButton
                                            compact
                                            icon="trash-2"
                                            tone="danger"
                                            accessibilityLabel={t(
                                                'downloadFilesPanel.a11yDelete',
                                                { name: file.fullName },
                                            )}
                                            onPress={() => {
                                                deleteFile(file).catch(
                                                    () => undefined,
                                                );
                                            }}
                                        />
                                    </View>
                                }
                                accessibilityLabel={[
                                    file.fullName,
                                    seconds != null
                                        ? formatDuration(seconds)
                                        : '',
                                    current
                                        ? t('downloadFilesPanel.inUse')
                                        : '',
                                ]
                                    .filter(Boolean)
                                    .join('，')}
                                onPress={() => {
                                    previewFile(file).catch(() => undefined);
                                }}
                            />
                        );
                    })
                )}
            </ScrollView>
        </View>
    );
}

/** 打开本地下载文件面板 */
export const showDownloadFilesPanel = definePanel(DownloadFilesPanelView);

const styles = StyleSheet.create({
    root: {
        flexGrow: 1,
        flexShrink: 1,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingLeft: layout.screenGutter,
        paddingRight: iconButtonEdgeInset(layout.screenGutter),
        marginBottom: space.sm,
    },
    headerText: {
        flex: 1,
        marginRight: space.sm,
    },
    subtitle: {
        marginTop: space.xs,
    },
    body: {
        flexGrow: 1,
        flexShrink: 1,
    },
    trailing: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    center: {
        paddingVertical: space['3xl'],
        alignItems: 'center',
    },
    empty: {
        paddingVertical: space['2xl'],
    },
});
