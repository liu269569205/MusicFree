/**
 * 歌曲备份 / 恢复进度面板：订阅任务实时进度，不自己跑传输
 * 关闭面板不取消任务（后台继续）；同类入口再次点击会复用同一任务的进度
 */
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { definePanel } from '@/components/overlay';
import { Button } from '@/components/ui/Button';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Text } from '@/components/ui/Text';
import { songBackup } from '@/core/songBackup';
import { space } from '@/design';
import { useT } from '@/i18n';

import type { OverlayProps } from '@/components/overlay';
import type {
    SongBackupProgress,
    SongBackupResult,
    SongBackupTask,
} from '@/core/songBackup';

export interface SongBackupProgressPayload {
    kind: 'backup' | 'restore';
}

function formatSpeed(bytesPerSecond: number): string {
    const speed = Math.max(0, bytesPerSecond);
    if (speed < 1024) {
        return `${Math.round(speed)} B/s`;
    }
    if (speed < 1024 * 1024) {
        return `${(speed / 1024).toFixed(1)} KB/s`;
    }
    return `${(speed / (1024 * 1024)).toFixed(1)} MB/s`;
}

function formatBytes(bytes: number): string {
    const value = Math.max(0, bytes);
    if (value < 1024) {
        return `${Math.round(value)} B`;
    }
    if (value < 1024 * 1024) {
        return `${(value / 1024).toFixed(1)} KB`;
    }
    if (value < 1024 * 1024 * 1024) {
        return `${(value / (1024 * 1024)).toFixed(1)} MB`;
    }
    return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function SongBackupProgressPanelView({
    payload,
    close,
}: OverlayProps<SongBackupProgressPayload, void>) {
    const t = useT();
    const [task, setTask] = useState<SongBackupTask | null>(null);
    const [progress, setProgress] = useState<SongBackupProgress | null>(null);
    const [result, setResult] = useState<SongBackupResult | null>(null);
    const [cancelling, setCancelling] = useState(false);

    useEffect(() => {
        let alive = true;
        let unsubscribe: (() => void) | undefined;
        const active =
            payload.kind === 'backup'
                ? songBackup.startBackup()
                : songBackup.startRestore();
        if (!alive) {
            return;
        }
        setTask(active);
        unsubscribe = active.subscribe(next => {
            if (alive) {
                setProgress(next);
            }
        });
        active.promise
            .then(value => {
                if (alive) {
                    setResult(value);
                    setCancelling(false);
                }
            })
            .catch(() => {
                if (alive) {
                    setResult({
                        total: 0,
                        all: 0,
                        uploaded: 0,
                        downloaded: 0,
                        skipped: 0,
                        failed: 1,
                        cancelled: false,
                    });
                    setCancelling(false);
                }
            });
        return () => {
            alive = false;
            unsubscribe?.();
        };
    }, [payload.kind]);

    const finished = result !== null;
    const p = progress;
    const isBackup = payload.kind === 'backup';
    const ratio = p && p.total > 0 ? p.done / p.total : undefined;

    // 完成后以结果为口径；进行中以实时进度为口径。两边都展示同一组统计项。
    const all = finished && result ? result.all : p?.all ?? 0;
    const skipped = finished && result ? result.skipped : p?.skipped ?? 0;
    const transferred = finished
        ? isBackup
            ? result?.uploaded ?? 0
            : result?.downloaded ?? 0
        : isBackup
        ? p?.uploaded ?? 0
        : p?.downloaded ?? 0;
    const failed = finished && result ? result.failed : p?.failed ?? 0;
    // 进行中：待传总数 - 已处理数；完成后（多为取消）：全部 - 重复 - 已传 - 失败
    const pending = finished
        ? Math.max(0, all - skipped - transferred - failed)
        : Math.max(0, (p?.total ?? 0) - (p?.done ?? 0));

    const stats = [
        t('songBackup.progress.all', { count: all }),
        t('songBackup.progress.duplicates', { count: skipped }),
        t(
            isBackup
                ? 'songBackup.progress.pendingUpload'
                : 'songBackup.progress.pendingDownload',
            { count: pending },
        ),
        t(
            isBackup
                ? 'songBackup.progress.uploaded'
                : 'songBackup.progress.downloaded',
            { count: transferred },
        ),
        t('songBackup.progress.failed', { count: failed }),
    ].join(' · ');

    return (
        <ScrollView contentContainerStyle={styles.root}>
            <Text size="xl" weight="bold" lineHeight="tight">
                {t(
                    isBackup
                        ? 'songBackup.progress.backupTitle'
                        : 'songBackup.progress.restoreTitle',
                )}
            </Text>

            {finished && result ? (
                <Text
                    size="md"
                    color={result.failed ? 'warning' : 'success'}
                    accessibilityLiveRegion="polite"
                >
                    {result.cancelled
                        ? t('songBackup.progress.cancelled')
                        : t(
                              isBackup
                                  ? 'songBackup.progress.finishedBackup'
                                  : 'songBackup.progress.finishedRestore',
                          )}
                </Text>
            ) : null}

            {!finished ? (
                <View style={styles.section}>
                    <ProgressBar
                        value={ratio}
                        accessibilityLabel={t('songBackup.progress.a11y', {
                            done: p?.done ?? 0,
                            total: p?.total ?? 0,
                        })}
                    />
                    <Text size="sm" color="textSecondary" numberOfLines={1}>
                        {p?.name || t('songBackup.progress.preparing')}
                    </Text>
                    <Text size="sm" color="textSecondary">
                        {t('songBackup.progress.speed', {
                            speed: formatSpeed(p?.speed ?? 0),
                        })}
                    </Text>
                    <Text size="sm" color="textSecondary">
                        {t('songBackup.progress.bytes', {
                            done: formatBytes(p?.transferredBytes ?? 0),
                            total: formatBytes(p?.totalBytes ?? 0),
                        })}
                    </Text>
                </View>
            ) : null}

            <View style={styles.section}>
                <Text size="sm" color="textSecondary">
                    {stats}
                </Text>
                {p?.error ? (
                    <Text size="sm" color="danger" numberOfLines={2}>
                        {p.error}
                    </Text>
                ) : null}
            </View>

            <Button
                variant="filled"
                tone={finished ? 'primary' : 'neutral'}
                disabled={cancelling}
                onPress={() => {
                    if (finished) {
                        close();
                    } else {
                        setCancelling(true);
                        task?.cancel();
                    }
                }}
            >
                {finished
                    ? t('common.done')
                    : cancelling
                    ? t('songBackup.progress.cancelling')
                    : t('common.cancel')}
            </Button>
        </ScrollView>
    );
}

export const showSongBackupProgressPanel = definePanel(
    SongBackupProgressPanelView,
);

const styles = StyleSheet.create({
    root: {
        paddingHorizontal: space.lg,
        gap: space.md,
    },
    section: {
        gap: space.sm,
    },
});
