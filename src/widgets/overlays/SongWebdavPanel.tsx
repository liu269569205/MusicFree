/**
 * 歌曲备份 WebDAV 设置面板：独立于通用备份的服务器与目录
 * 测试用的是当前输入（未保存也算），保存只写 config，凭据不进备份文件
 */
import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { definePanel } from '@/components/overlay';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Text } from '@/components/ui/Text';
import { config } from '@/core/config';
import { songBackup } from '@/core/songBackup';
import { space } from '@/design';
import { useT } from '@/i18n';
import { httpHostOf } from '@/utils/url';

import type { OverlayProps } from '@/components/overlay';

type TestResult =
    | { ok: true; count: number }
    | { ok: false; reason: string }
    | null;

function SongWebdavPanelView({ close }: OverlayProps<void, true>) {
    const t = useT();
    const [url, setUrl] = useState(
        () => config.get('songBackup.webdav.url') ?? '',
    );
    const [username, setUsername] = useState(
        () => config.get('songBackup.webdav.username') ?? '',
    );
    const [password, setPassword] = useState(
        () => config.get('songBackup.webdav.password') ?? '',
    );
    const [path, setPath] = useState(
        () => config.get('songBackup.webdav.path') ?? '/MusicFree/SongBackup',
    );
    const [test, setTest] = useState<TestResult>(null);
    const [testing, setTesting] = useState(false);
    const abort = useRef<AbortController | null>(null);

    useEffect(() => () => abort.current?.abort(), []);

    const trimmedUrl = url.trim();
    const canSave = httpHostOf(trimmedUrl) !== undefined;
    const insecure = /^http:\/\//i.test(trimmedUrl);
    const edit =
        <T,>(setter: (value: T) => void) =>
        (value: T) => {
            setter(value);
            setTest(null);
        };

    const handleTest = async () => {
        if (!canSave) {
            setTest({
                ok: false,
                reason: t('songBackup.panel.testNotConfigured'),
            });
            return;
        }
        const controller = new AbortController();
        abort.current = controller;
        setTesting(true);
        setTest(null);
        try {
            const result = await songBackup.testConnection({
                url: trimmedUrl,
                username,
                password,
                path: path.trim(),
            });
            if (!controller.signal.aborted) {
                setTest({ ok: true, count: result.count ?? 0 });
            }
        } catch (error) {
            if (!controller.signal.aborted) {
                setTest({
                    ok: false,
                    reason:
                        error instanceof Error ? error.message : String(error),
                });
            }
        } finally {
            setTesting(false);
            abort.current = null;
        }
    };

    const handleSave = () => {
        config.set('songBackup.webdav.url', trimmedUrl);
        config.set('songBackup.webdav.username', username);
        config.set('songBackup.webdav.password', password);
        config.set('songBackup.webdav.path', path.trim());
        close(true);
    };

    return (
        <ScrollView
            contentContainerStyle={styles.root}
            keyboardShouldPersistTaps="handled"
        >
            <Text size="xl" weight="bold" lineHeight="tight">
                {t('songBackup.panel.title')}
            </Text>
            <Text size="sm" color="textSecondary" style={styles.note}>
                {t('songBackup.panel.pathNote')}
            </Text>

            <View style={styles.field}>
                <Text size="sm" color="textSecondary">
                    {t('songBackup.panel.serverUrl')}
                </Text>
                <Input
                    value={url}
                    onChangeText={edit(setUrl)}
                    placeholder={t('songBackup.panel.serverUrlPlaceholder')}
                    accessibilityLabel={t('songBackup.panel.serverUrl')}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    disabled={testing}
                />
                {insecure ? (
                    <Text size="sm" color="warning">
                        {t('songBackup.panel.insecureWarning')}
                    </Text>
                ) : null}
            </View>

            <View style={styles.field}>
                <Text size="sm" color="textSecondary">
                    {t('songBackup.panel.username')}
                </Text>
                <Input
                    value={username}
                    onChangeText={edit(setUsername)}
                    accessibilityLabel={t('songBackup.panel.username')}
                    autoCapitalize="none"
                    autoCorrect={false}
                    disabled={testing}
                />
            </View>

            <View style={styles.field}>
                <Text size="sm" color="textSecondary">
                    {t('songBackup.panel.password')}
                </Text>
                <Input
                    value={password}
                    onChangeText={edit(setPassword)}
                    accessibilityLabel={t('songBackup.panel.password')}
                    autoCapitalize="none"
                    autoCorrect={false}
                    secureTextEntry
                    disabled={testing}
                />
            </View>

            <View style={styles.field}>
                <Text size="sm" color="textSecondary">
                    {t('songBackup.panel.remotePath')}
                </Text>
                <Input
                    value={path}
                    onChangeText={edit(setPath)}
                    accessibilityLabel={t('songBackup.panel.remotePath')}
                    autoCapitalize="none"
                    autoCorrect={false}
                    disabled={testing}
                />
            </View>

            <View style={styles.field}>
                <View style={styles.testRow}>
                    <Button
                        variant="outline"
                        tone="primary"
                        loading={testing}
                        disabled={!canSave}
                        style={styles.testBtn}
                        onPress={() => {
                            handleTest().catch(() => undefined);
                        }}
                    >
                        {t('songBackup.panel.test')}
                    </Button>
                    {testing ? (
                        <Button
                            variant="outline"
                            tone="neutral"
                            onPress={() => abort.current?.abort()}
                        >
                            {t('common.cancel')}
                        </Button>
                    ) : null}
                </View>
                {test ? (
                    <Text
                        size="sm"
                        color={test.ok ? 'success' : 'danger'}
                        accessibilityLiveRegion="polite"
                    >
                        {test.ok
                            ? t('songBackup.panel.testOk', {
                                  count: test.count,
                              })
                            : t('songBackup.panel.testFail', {
                                  reason: test.reason,
                              })}
                    </Text>
                ) : null}
            </View>

            <View style={styles.actions}>
                <Button
                    variant="filled"
                    tone="neutral"
                    style={styles.actionBtn}
                    onPress={() => close()}
                >
                    {t('common.cancel')}
                </Button>
                <Button
                    variant="filled"
                    tone="primary"
                    style={styles.actionBtn}
                    disabled={!canSave || testing}
                    onPress={handleSave}
                >
                    {t('common.save')}
                </Button>
            </View>
        </ScrollView>
    );
}

export const showSongWebdavPanel = definePanel(SongWebdavPanelView);

const styles = StyleSheet.create({
    root: {
        paddingHorizontal: space.lg,
        gap: space.md,
    },
    note: {
        marginTop: -space.xs,
    },
    field: {
        gap: space.xs,
    },
    testRow: {
        flexDirection: 'row',
        gap: space.md,
    },
    testBtn: {
        flex: 1,
    },
    actions: {
        flexDirection: 'row',
        gap: space.md,
        marginTop: space.xs,
    },
    actionBtn: {
        flex: 1,
    },
});
