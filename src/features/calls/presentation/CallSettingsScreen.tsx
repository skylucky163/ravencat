/** 按角色管理通话截图归档偏好、通话背景与通话铃声的独立设置页。 */
import React, { useCallback, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ThemedSurface, useTheme, useThemedStyles, type PresentationTheme } from '@shared/theme';
import { BackgroundPickerCard, NavigationHeader, showAppDialog, ToggleField } from '@shared/ui';
import { getCallHistorySnapshotSaving, setCallHistorySnapshotSaving } from '../application/CallHistory';
import CallRingtoneSettings from './CallRingtoneSettings';
import useCallBackgroundSettings from './useCallBackgroundSettings';

interface CallSettingsScreenProps {
  assistantId: string;
  onBack(): void;
}

const HELP_SECTIONS = [
  { title: '保存截图', body: '开启后才会保留这个 AI 之后获取的截图；关闭不会删除已保存的图片，可在通话记录详情中单独删除。' },
];

const createStyles = (theme: PresentationTheme) => StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: theme.colors.background.screen,
  },
  content: {
    padding: theme.spacing.lg,
    paddingBottom: 48,
    gap: theme.spacing.md,
  },
  firstSectionLabel: {
    color: theme.colors.text.tertiary,
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 1,
  },
  sectionLabel: {
    paddingTop: theme.spacing.md,
    color: theme.colors.text.tertiary,
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 1,
  },
  toggleCard: {
    borderRadius: theme.radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.light,
    paddingHorizontal: theme.spacing.lg,
  },
  toggleRow: {
    minHeight: 76,
    paddingVertical: theme.spacing.md,
  },
  error: {
    color: theme.colors.feedback.error,
    fontSize: 13,
    paddingBottom: theme.spacing.md,
  },
  backgroundCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.light,
  },
});

export default function CallSettingsScreen({ assistantId, onBack }: CallSettingsScreenProps) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const {
    callBackgroundUri,
    isLoading,
    handlePickCallBackground,
    handleClearCallBackground,
  } = useCallBackgroundSettings(assistantId);

  const mountedRef = useRef(false);
  const snapshotRevisionRef = useRef(0);
  const [saveSnapshots, setSaveSnapshots] = useState(false);
  const [loadingSnapshots, setLoadingSnapshots] = useState(true);
  const [savingSnapshots, setSavingSnapshots] = useState(false);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);

  useFocusEffect(useCallback(() => {
    let active = true;
    mountedRef.current = true;
    const current = ++snapshotRevisionRef.current;
    setLoadingSnapshots(true);
    setSavingSnapshots(false);
    setSnapshotError(null);
    void getCallHistorySnapshotSaving(assistantId)
      .then((enabled) => {
        if (active && current === snapshotRevisionRef.current) setSaveSnapshots(enabled);
      })
      .catch((failure) => {
        if (active && current === snapshotRevisionRef.current) {
          setSnapshotError(failure instanceof Error ? failure.message : '读取截图设置失败');
        }
      })
      .finally(() => {
        if (active && current === snapshotRevisionRef.current) setLoadingSnapshots(false);
      });
    return () => {
      active = false;
      mountedRef.current = false;
    };
  }, [assistantId]));

  const handleChangeSnapshotSaving = async (enabled: boolean) => {
    const current = ++snapshotRevisionRef.current;
    setSavingSnapshots(true);
    try {
      await setCallHistorySnapshotSaving(assistantId, enabled);
      if (mountedRef.current && current === snapshotRevisionRef.current) {
        setSaveSnapshots(enabled);
      }
    } catch (failure) {
      if (mountedRef.current) {
        showAppDialog({
          title: '设置保存失败',
          message: failure instanceof Error ? failure.message : '请稍后再试',
          tone: 'error',
        });
      }
    } finally {
      if (mountedRef.current && current === snapshotRevisionRef.current) {
        setSavingSnapshots(false);
      }
    }
  };

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right', 'bottom']}>
      <NavigationHeader title="通话设置" onGoBack={onBack} help={{ sections: HELP_SECTIONS }} />
      <ScrollView
        style={styles.screen}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.content}
      >
        <Text style={styles.firstSectionLabel}>通话记录</Text>
        <ThemedSurface variant="card" style={styles.toggleCard}>
          <ToggleField
            layout="inline"
            style={styles.toggleRow}
            label="保存 AI 获取的截图"
            hint="默认关闭 · 仅影响之后获取的截图"
            value={saveSnapshots}
            disabled={loadingSnapshots || savingSnapshots || snapshotError !== null}
            onValueChange={(enabled) => { void handleChangeSnapshotSaving(enabled); }}
          />
          {snapshotError ? <Text style={styles.error}>{snapshotError}</Text> : null}
        </ThemedSurface>

        <Text style={styles.sectionLabel}>背景</Text>
        <BackgroundPickerCard
          style={styles.backgroundCard}
          title="通话背景"
          description="这位 AI 的专属通话背景"
          previewSource={callBackgroundUri ? { uri: callBackgroundUri } : null}
          previewFallbackColor={theme.colors.chat.screen}
          previewTitle={callBackgroundUri ? '自定义通话背景' : '默认通话背景'}
          previewSubtitle={callBackgroundUri ? '已选择自定义图片' : '使用系统默认背景'}
          isPicking={isLoading}
          resetDimmed={!callBackgroundUri}
          onPick={handlePickCallBackground}
          onReset={handleClearCallBackground}
        />

        <Text style={styles.sectionLabel}>通话铃声</Text>
        <CallRingtoneSettings assistantId={assistantId} />
      </ScrollView>
    </SafeAreaView>
  );
}
