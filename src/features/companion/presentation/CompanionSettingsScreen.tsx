/** 所有 AI 共用的日程与主动联系设置入口。 */

import { listAIAssistantSummaries } from '@features/assistants';
import { ThemedSurface, useTheme, useThemedStyles } from '@shared/theme';
import { Button, KeyboardAvoidingContainer, ModalSheet, ToggleDetailRow, ToggleField } from '@shared/ui';
import { AutoSaveErrors } from '@shared/ui/AutoSaveErrors';
import { useAutoSaveNavigation } from '@shared/ui/useAutoSaveDraft';
import NavigationHeader from '@shared/ui/NavigationHeader';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, InteractionManager, RefreshControl, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  activateCompanionProductState,
  CompanionError,
  disableCompanionProductState,
  getCompanionNotificationDiagnostics,
  loadCompanionProductState,
  normalizeCompanionErrorCode,
  requestCompanionNotificationPermission,
  resolveCompanionErrorMessage,
  updateCompanionProductSettings,
} from '../application';
import type { CompanionActivationStatus } from '../domain/CompanionState';
import type { CompanionSettings, UpdateCompanionSettingsInput } from '../domain/CompanionSettings';
import { QuietHoursWheel } from './CompanionControls';
import { getLongingSettings, updateLongingSettings } from '../application/LongingEngine';
import CompanionEntryCard from './CompanionEntryCard';
import { createStyles } from './CompanionSettingsShared.styles';
import { CompanionFollowUpSettings, useCompanionFollowUpDraft } from './CompanionFollowUpSettings';

interface CompanionSettingsScreenProps {
  onBack: () => void;
  onOpenScreen: (screen: CompanionSettingsSubScreen) => void;
  refreshRevision?: number;
}

export type CompanionSettingsSubScreen = 'recent' | 'longing' | 'blacklist' | 'schedules';
type CompanionActivationStage = 'preconditions' | 'activation';

export default function CompanionSettingsScreen({
  onBack,
  onOpenScreen,
  refreshRevision = 0,
}: CompanionSettingsScreenProps) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const glass = theme.effects.glass.enabled;
  const hasLoadedRef = useRef(false);
  const previousRefreshRevisionRef = useRef(refreshRevision);
  const activationFlowActiveRef = useRef(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [companionPending, setCompanionPending] = useState(false);
  const [longingPending, setLongingPending] = useState(false);
  const [quietHoursPending, setQuietHoursPending] = useState(false);
  const [quietHoursSavePending, setQuietHoursSavePending] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [hasAssistants, setHasAssistants] = useState(false);
  const [settings, setSettings] = useState<CompanionSettings | null>(null);
  const [toggleState, setToggleState] = useState<CompanionActivationStatus>('disabled');
  const [longingEnabled, setLongingEnabled] = useState<boolean>();
  const [showQuietHours, setShowQuietHours] = useState(false);
  const [quietDraft, setQuietDraft] = useState<{ start: number; end: number } | null>(null);
  const [followUpBlocked, setFollowUpBlocked] = useState(false);

  const saveSettingsPatch = useCallback(async (patch: Omit<UpdateCompanionSettingsInput, 'userScreenCaptureBlacklist'>) => {
    await updateCompanionProductSettings(patch);
    // 不同设置可同时保存，只更新本次写入拥有的字段。
    setSettings(current => current && { ...current, ...patch });
  }, []);
  const followUp = useCompanionFollowUpDraft(settings, saveSettingsPatch);
  const { back, leave } = useAutoSaveNavigation(followUp.flush, onBack, () => setFollowUpBlocked(true), settings !== null);

  const toggleEnabled = toggleState === 'enabled' || toggleState === 'enabling';

  const refresh = useCallback(async () => {
    setRefreshing(hasLoadedRef.current);
    try {
      const [product, nextAssistants, longing] = await Promise.all([
        loadCompanionProductState(),
        listAIAssistantSummaries(),
        getLongingSettings(),
      ]);
      setHasAssistants(nextAssistants.length > 0);
      setLongingEnabled(longing.enabled);
      setSettings(product.settings);
      if (product.state.activationStatus === 'paused_error') {
        await disableCompanionProductState({
          failureCode: normalizeFailureCode(product.state.lastFailureCode),
        });
        setToggleState('disabled');
      } else {
        setToggleState(product.state.activationStatus);
      }
      // 持久化失败码用于运行诊断；页面由当前开关表达状态，不重放旧错误。
      setErrorMessage(null);
    } catch (error) {
      setErrorMessage(toMessage(error, '无法读取日程与主动联系状态。'));
    } finally {
      hasLoadedRef.current = true;
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const task = InteractionManager.runAfterInteractions(() => { void refresh(); });
    return () => task.cancel();
  }, [refresh]);
  useEffect(() => {
    if (previousRefreshRevisionRef.current === refreshRevision) return;
    previousRefreshRevisionRef.current = refreshRevision;
    if (hasLoadedRef.current) void refresh();
  }, [refresh, refreshRevision]);

  const disableCompanion = useCallback(async () => {
    setToggleState('disabling');
    setCompanionPending(true);
    try {
      await disableCompanionProductState();
      setToggleState('disabled');
      setErrorMessage(null);
    } catch (error) {
      setToggleState('disabled');
      setErrorMessage(toMessage(error, '关闭 AI 日程失败。'));
    } finally {
      setCompanionPending(false);
    }
  }, []);

  const enableCompanion = useCallback(async () => {
    if (activationFlowActiveRef.current) return;
    activationFlowActiveRef.current = true;
    setToggleState('enabling');
    setCompanionPending(true);
    setErrorMessage(null);
    let activationStage: CompanionActivationStage = 'preconditions';
    try {
      const notification = await getCompanionNotificationDiagnostics();
      if (!notification.postNotificationsGranted || !notification.notificationsEnabled) {
        if (!await requestCompanionNotificationPermission()) {
          throw new CompanionError('notification_permission_missing');
        }
      }
      const availableNotification = await getCompanionNotificationDiagnostics();
      if (
        !availableNotification.postNotificationsGranted
        || !availableNotification.notificationsEnabled
        || availableNotification.channelImportance <= 0
      ) {
        throw new CompanionError('notification_permission_missing');
      }
      activationStage = 'activation';
      await activateCompanionProductState();
      setToggleState('enabled');
    } catch (error) {
      const failure = classifyCompanionActivationError(error);
      console.error('[RavenCatCompanionActivation] 开启失败', {
        stage: activationStage,
        code: failure.code,
        message: redactActivationErrorMessage(failure.message),
      });
      if (activationStage !== 'activation') {
        await disableCompanionProductState({
          failureCode: failure.code,
        }).catch(() => undefined);
      }
      setToggleState('disabled');
      setErrorMessage(resolveCompanionErrorMessage(failure.code));
    } finally {
      activationFlowActiveRef.current = false;
      setCompanionPending(false);
    }
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active' && !activationFlowActiveRef.current) void refresh();
    });
    return () => subscription.remove();
  }, [refresh]);

  const toggleLonging = async (enabled: boolean) => {
    if (longingPending) return;
    setLongingPending(true);
    try {
      await updateLongingSettings({ enabled });
      setLongingEnabled(enabled);
      setErrorMessage(null);
    } catch (error) {
      setErrorMessage(toMessage(error, '思念引擎开关保存失败。'));
    } finally {
      setLongingPending(false);
    }
  };

  const updateQuietHoursEnabled = useCallback(async (value: boolean) => {
    if (!settings || quietHoursPending) return;
    setQuietHoursPending(true);
    try {
      await saveSettingsPatch({ quietHoursEnabled: value });
    } catch (error) {
      setErrorMessage(toMessage(error, '勿扰开关保存失败。'));
    } finally {
      setQuietHoursPending(false);
    }
  }, [quietHoursPending, saveSettingsPatch, settings]);

  const saveQuietHours = useCallback(async () => {
    if (!quietDraft || quietDraft.start === quietDraft.end) {
      setErrorMessage('勿扰开始时间和结束时间不能相同。');
      return;
    }
    if (quietHoursSavePending) return;
    setQuietHoursSavePending(true);
    try {
      await saveSettingsPatch({
        quietHoursStartMinutes: quietDraft.start,
        quietHoursEndMinutes: quietDraft.end,
      });
      setShowQuietHours(false);
    } catch (error) {
      setErrorMessage(toMessage(error, '勿扰时段保存失败。'));
    } finally {
      setQuietHoursSavePending(false);
    }
  }, [quietDraft, quietHoursSavePending, saveSettingsPatch]);

  if (loading) {
    return (
      <SafeAreaView style={styles.screenContainer} edges={glass ? ['left', 'right'] : ['top', 'left', 'right']}>
        <NavigationHeader title="日程与主动联系" onGoBack={onBack} includeTopInset={glass} />
        <View style={styles.loading}><ActivityIndicator color={theme.colors.brand.primary} /><Text style={styles.muted}>正在读取日程与设置…</Text></View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screenContainer} edges={glass ? ['left', 'right'] : ['top', 'left', 'right']}>
      <NavigationHeader title="日程与主动联系" onGoBack={back} includeTopInset={glass} />
      <KeyboardAvoidingContainer style={styles.keyboardContainer}>
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
        >
          <ThemedSurface variant="card" style={[styles.card, styles.sectionCard]}>
            <ToggleDetailRow title="AI 日程" description="查看所有 AI 的未来日程和日程记录"
              value={toggleEnabled} disabled={companionPending || (!toggleEnabled && !hasAssistants)}
              onValueChange={value => void (value ? enableCompanion() : disableCompanion())}
              onOpenDetail={() => void leave(() => onOpenScreen('schedules'))} divider />
            {longingEnabled !== undefined ? <ToggleDetailRow title="思念引擎"
              description="设置默认自然积满时间或单独调整。唤醒会消耗模型额度。"
              value={longingEnabled} disabled={longingPending} onValueChange={value => void toggleLonging(value)}
              onOpenDetail={() => void leave(() => onOpenScreen('longing'))} /> : null}
          </ThemedSurface>

          {errorMessage ? <ThemedSurface variant="card" style={styles.errorCard}><Text style={styles.errorText}>{errorMessage}</Text></ThemedSurface> : null}

          {settings ? <>
            <Text style={styles.sectionTitle}>通用设置</Text>
            <AutoSaveErrors error={followUp.saveError} blocked={followUpBlocked && Object.keys(followUp.errors).length > 0}
              retry={() => void followUp.commit()} restore={() => { void followUp.restore(); setFollowUpBlocked(false); }} />
            <CompanionFollowUpSettings {...followUp} />
            <ThemedSurface variant="card" style={styles.card}>
              <View style={styles.cardContent}>
                <TouchableOpacity style={styles.settingRow} onPress={() => { setQuietDraft({ start: settings.quietHoursStartMinutes, end: settings.quietHoursEndMinutes }); setShowQuietHours(true); }} accessibilityRole="button">
                  <View style={styles.featureCopy}><Text style={styles.settingLabel}>勿扰时段</Text><Text style={styles.settingHint}>{settings.quietHoursEnabled ? '告诉 AI 你通常希望安静的时段' : '当前未提供勿扰偏好'}</Text></View><Text style={styles.settingValue}>{formatTime(settings.quietHoursStartMinutes)}–{formatTime(settings.quietHoursEndMinutes)}</Text>
                </TouchableOpacity>
                <ToggleField label="启用勿扰" hint="用于表达你通常希望安静的时段" value={settings.quietHoursEnabled} onValueChange={(value) => void updateQuietHoursEnabled(value)} disabled={quietHoursPending} />
              </View>
            </ThemedSurface>
            <CompanionEntryCard
              title="窥屏黑名单"
              hint={`已选择 ${settings.userScreenCaptureBlacklist.length} 个应用 · 系统保护固定开启`}
              onPress={() => void leave(() => onOpenScreen('blacklist'))}
            />
          </> : null}

          <CompanionEntryCard title="最近活动" hint="查看所有 AI 的日程、思念唤醒和后续行动" onPress={() => void leave(() => onOpenScreen('recent'))} />
        </ScrollView>
      </KeyboardAvoidingContainer>

      <ModalSheet visible={showQuietHours} onClose={() => setShowQuietHours(false)} title="勿扰时段">
        {quietDraft ? <View style={styles.timeSheet}><View style={styles.quietWheels}><QuietHoursWheel label="开始" value={quietDraft.start} onChange={(start) => setQuietDraft({ ...quietDraft, start })} /><QuietHoursWheel label="结束" value={quietDraft.end} onChange={(end) => setQuietDraft({ ...quietDraft, end })} /></View><Text style={styles.timeHint}>上下滑动选择时间，支持跨午夜。</Text><Button title="保存" onPress={() => void saveQuietHours()} disabled={quietHoursSavePending || quietDraft.start === quietDraft.end} /></View> : null}
      </ModalSheet>
    </SafeAreaView>
  );
}

function formatTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function toMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function normalizeFailureCode(code: string | null) {
  return normalizeCompanionErrorCode(code);
}

function classifyCompanionActivationError(error: unknown): CompanionError {
  if (error instanceof CompanionError) return error;
  const message = error instanceof Error ? error.message : String(error || '');
  return new CompanionError('database_unavailable', message || undefined, error);
}

function redactActivationErrorMessage(message: string): string {
  return message
    .replace(/(api[_ -]?key\s*[:=]\s*)\S+/gi, '$1[已隐藏]')
    .slice(0, 500);
}
