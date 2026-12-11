/** 汇总 RavenCat 当前已经接入的 Android 系统访问与后台运行能力。 */

import { Ionicons } from '@expo/vector-icons';
import { ThemedSurface, useTheme, useThemedStyles } from '@shared/theme';
import NavigationHeader from '@shared/ui/NavigationHeader';
import { ModalSheet, ToggleField } from '@shared/ui';
import { Check, ChevronDown, Download } from 'lucide-react-native';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  RefreshControl,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  getCompanionNotificationDiagnostics,
  requestCompanionNotificationPermission,
} from '../application';
import {
  getIncomingCallDiagnostics,
  openIncomingCallNotificationSettings,
} from '@features/calls';
import {
  getBatteryOptimizationState,
  isOverlayPermissionGranted,
  openBatteryOptimizationSettings,
  openOverlayPermissionSettings,
  requestIgnoreBatteryOptimizations,
} from '@features/floatingLayer';

import {
  addAssistantDownloadProgressListener,
  discardAssistantDownload,
  downloadAssistantApk,
  getAccessibilityAssistantState,
  getNotificationListenerAccessState,
  installDownloadedAssistantApk,
  openAssistantUninstall,
  openNotificationListenerSettings,
  openDeviceObserverSettings,
  setAccessibilityProvider,
  type AccessibilityAssistantState,
  type AccessibilityProvider,
} from '@features/deviceControl';
import { createStyles } from './CompanionSettingsShared.styles';
import { CompanionDiagnosticsSheet } from './CompanionDiagnosticsSheet';
import {
  getDeviceLocationAccessState,
  isSystemCalendarPermissionGranted,
  manageSystemCalendarPermission,
  isUsageAccessGranted,
  manageDeviceLocationPermission,
  openDeviceLocationSettings,
  openUsageAccessSettings,
  type DeviceLocationAccessState,
  getBackgroundRuntimeState,
  setBackgroundRuntimeEnabled,
  type BackgroundRuntimeState,
} from '@platform/device';
import { isApplicationUpdateInstallAllowed, openApplicationUpdateInstallSettings } from '@platform/updates/DownloadApplicationUpdate';

interface CompanionSystemAccessScreenProps {
  onBack: () => void;
}

interface SystemAccessSnapshot {
  overlayGranted: boolean;
  calendarGranted: boolean;
  notificationGranted: boolean;
  incomingCallBannerEnabled: boolean;
  incomingCallChannelEnabled: boolean;
  batteryGranted: boolean;
  background: BackgroundRuntimeState;
  usageAccessGranted: boolean;
  notificationListenerGranted: boolean;
  updateInstallAllowed: boolean;
  assistant: AccessibilityAssistantState;
  location: DeviceLocationAccessState;
}

type AssistantInstallState =
  | { phase: 'idle' }
  | { phase: 'downloading'; receivedBytes: number; totalBytes: number }
  | { phase: 'ready' }
  | { phase: 'installing' };

const PROVIDER_LABELS = {
  builtin: '直接授权 RavenCat',
  assistant: '使用无障碍助手',
} satisfies Record<AccessibilityProvider, string>;

export default function CompanionSystemAccessScreen({ onBack }: CompanionSystemAccessScreenProps) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [snapshot, setSnapshot] = useState<SystemAccessSnapshot | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [changingBackground, setChangingBackground] = useState(false);
  const [switchingProvider, setSwitchingProvider] = useState(false);
  const [assistantInstall, setAssistantInstall] = useState<AssistantInstallState>({ phase: 'idle' });
  const [showProviderPicker, setShowProviderPicker] = useState(false);

  const refresh = useCallback(async (pullToRefresh = false) => {
    if (pullToRefresh) setRefreshing(true);
    try {
      const [overlayGranted, notification, battery, assistant, incomingCallDiagnostics, usageAccessGranted, notificationListener, location, calendarGranted, background] =
        await Promise.all([
          isOverlayPermissionGranted(),
          getCompanionNotificationDiagnostics(),
          getBatteryOptimizationState(),
          getAccessibilityAssistantState(),
          getIncomingCallDiagnostics(),
          isUsageAccessGranted(),
          getNotificationListenerAccessState(),
          getDeviceLocationAccessState(),
          isSystemCalendarPermissionGranted(),
          getBackgroundRuntimeState(),
        ]);
      setSnapshot({
        overlayGranted,
        calendarGranted,
        notificationGranted: notification.postNotificationsGranted
          && notification.notificationsEnabled
          && notification.channelImportance > 0,
        incomingCallBannerEnabled: incomingCallDiagnostics.incomingCallBannerEnabled,
        incomingCallChannelEnabled: incomingCallDiagnostics.incomingCallChannelImportance > 0,
        batteryGranted: battery.ignoringBatteryOptimizations,
        background,
        usageAccessGranted,
        notificationListenerGranted: notificationListener.status === 'granted',
        updateInstallAllowed: isApplicationUpdateInstallAllowed(),
        assistant,
        location,
      });
      setErrorMessage(null);
    } catch (error) {
      setErrorMessage(toMessage(error, '无法读取系统访问状态。'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const changeBackground = async (enabled: boolean) => {
    setChangingBackground(true);
    let failure: string | null = null;
    try { await setBackgroundRuntimeEnabled(enabled); }
    catch (error) { failure = toMessage(error, '无法更改持续后台运行状态。'); }
    finally {
      // 启动被拒绝时保留已保存的开关，实际运行状态单独展示。
      await refresh();
      if (failure) setErrorMessage(failure);
      setChangingBackground(false);
    }
  };

  useEffect(() => {
    void refresh();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        setAssistantInstall((current) => current.phase === 'installing' ? { phase: 'ready' } : current);
        void refresh();
      }
    });
    return () => subscription.remove();
  }, [refresh]);

  useEffect(() => {
    if (snapshot?.assistant.assistant.installed && assistantInstall.phase === 'ready') {
      setAssistantInstall({ phase: 'idle' });
      void discardAssistantDownload().catch(() => undefined);
    }
  }, [snapshot?.assistant.assistant.installed, assistantInstall.phase]);

  const openNotificationSettings = useCallback(async () => {
    if (!snapshot?.notificationGranted) {
      await requestCompanionNotificationPermission();
      await refresh();
      return;
    }
    await Linking.openSettings();
  }, [refresh, snapshot?.notificationGranted]);

  const openBackgroundPopupSettings = useCallback(async () => {
    try {
      // 厂商首页并不是本应用的权限页；复用系统应用详情入口，由用户确认不可检测的开关。
      await Linking.openSettings();
    } catch (error) {
      setErrorMessage(toMessage(error, '无法打开本应用的系统设置。'));
    }
  }, []);

  /** 切换无障碍能力来源；切换期间结束旧来源的在途请求并清空窗口事实。 */
  const switchProvider = useCallback(async (provider: AccessibilityProvider) => {
    setShowProviderPicker(false);
    if (switchingProvider || provider === snapshot?.assistant.provider) return;
    setSwitchingProvider(true);
    try {
      const assistant = await setAccessibilityProvider(provider);
      setSnapshot((current) => current && { ...current, assistant });
      setErrorMessage(null);
    } catch (error) {
      setErrorMessage(toMessage(error, '无法切换无障碍能力来源。'));
    } finally {
      setSwitchingProvider(false);
    }
  }, [snapshot?.assistant.provider, switchingProvider]);

  const openObserverSettings = () => {
    void openDeviceObserverSettings().catch((error: unknown) => {
      setErrorMessage(toMessage(error, '无法打开无障碍设置。'));
    });
  };

  /** 下载 → 校验 → 打开系统安装确认页；实际安装由回到应用后的重新检测确认。 */
  const installAssistant = useCallback(async () => {
    if (assistantInstall.phase !== 'idle' && assistantInstall.phase !== 'ready') return;
    setAssistantInstall({ phase: 'downloading', receivedBytes: 0, totalBytes: -1 });
    const subscription = addAssistantDownloadProgressListener(({ receivedBytes, totalBytes }) => {
      setAssistantInstall((current) => current.phase === 'downloading'
        ? { phase: 'downloading', receivedBytes, totalBytes }
        : current);
    });
    let verified = false;
    try {
      // 原生安装器会直接复用已经校验的缓存。
      await downloadAssistantApk();
      verified = true;
      setAssistantInstall({ phase: 'installing' });
      if (isApplicationUpdateInstallAllowed()) {
        await installDownloadedAssistantApk();
      } else {
        await openApplicationUpdateInstallSettings();
      }
    } catch (error) {
      setAssistantInstall({ phase: verified ? 'ready' : 'idle' });
      setErrorMessage(toMessage(error, '无法下载或安装无障碍助手。'));
    } finally {
      subscription.remove();
    }
  }, [assistantInstall.phase]);

  if (loading) {
    return (
      <SafeAreaView style={styles.screenContainer} edges={['top', 'left', 'right']}>
        <NavigationHeader title="权限与后台运行" onGoBack={onBack} />
        <View style={styles.loading}>
          <ActivityIndicator color={theme.colors.brand.primary} />
          <Text style={styles.muted}>正在检查系统访问…</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screenContainer} edges={['top', 'left', 'right']}>
      <NavigationHeader title="权限与后台运行" onGoBack={onBack} />
      <ScrollView
        style={styles.scrollView}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh(true)} />}
      >
        {errorMessage ? (
          <View style={styles.errorCard}><Text style={styles.errorText}>{errorMessage}</Text></View>
        ) : null}

        {snapshot ? (
          <>
            <Text style={styles.sectionTitle}>必要系统访问</Text>
            <ThemedSurface variant="card" style={styles.card}>
              <View style={styles.cardContent}>
                <PermissionRow label="通知提醒" value={snapshot.notificationGranted} onPress={() => void openNotificationSettings()} styles={styles} description="用于普通消息、主动联系和后台状态通知。" />
                <PermissionRow label="系统日历" value={snapshot.calendarGranted} onPress={() => {
                  void manageSystemCalendarPermission().then(() => refresh()).catch((error: unknown) => setErrorMessage(toMessage(error, '无法管理系统日历权限。')));
                }} styles={styles} description="允许 AI 日程同时写入手机日历；写入后由系统日历独立提醒，RavenCat 被后台清理也不影响这条系统提醒。" />
                <PermissionRow label="通知使用权" value={snapshot.notificationListenerGranted} onPress={() => {
                  void openNotificationListenerSettings().then((result) => {
                    if (result.status === 'settings_open_failed') setErrorMessage(result.reason);
                  }).catch((error: unknown) => setErrorMessage(toMessage(error, '无法打开通知使用权设置。')));
                }} styles={styles} description="用于读取和控制网易云播放状态。部分手机位于“更多安全设置 → 设备和应用通知”。" />
                <PermissionRow label="悬浮显示" value={snapshot.overlayGranted} onPress={() => void openOverlayPermissionSettings()} styles={styles} description="用于悬浮球与快捷聊天。" />
                <PermissionRow label="使用情况访问" value={snapshot.usageAccessGranted} onPress={() => {
                  void openUsageAccessSettings().catch((error: unknown) => setErrorMessage(toMessage(error, '无法打开使用情况访问设置。')));
                }} styles={styles} description="允许主理 AI 按需查询应用前台使用时长。" />
                <PermissionRow label="定位权限" value={snapshot.location.permission !== 'not_granted'}
                  grantedLabel={snapshot.location.permission === 'precise' ? '精确位置' : '大致位置'} onPress={() => {
                    void manageDeviceLocationPermission().then(() => refresh()).catch((error: unknown) => setErrorMessage(toMessage(error, '无法管理定位权限。')));
                  }} styles={styles} description="允许主理 AI 按需获取一次手机位置；仅申请使用期间权限，支持大致位置，不持续追踪。" />
                <PermissionRow label="系统定位" value={snapshot.location.servicesEnabled} onPress={() => {
                  void openDeviceLocationSettings().catch((error: unknown) => setErrorMessage(toMessage(error, '无法打开系统定位设置。')));
                }} styles={styles} description="手机系统的定位总开关；开启后仍需授予本应用定位权限。" last />
              </View>
            </ThemedSurface>

            <Text style={styles.sectionTitle}>无障碍服务 · 设备观察</Text>
            <ThemedSurface variant="card" style={styles.card}>
              <View style={styles.cardContent}>
                <TouchableOpacity style={styles.permissionRow} onPress={() => setShowProviderPicker(true)}
                  disabled={switchingProvider} accessibilityRole="button" accessibilityHint="选择无障碍来源">
                  <View style={styles.permissionText}>
                    <Text style={styles.permissionLabel}>{formatCurrentProvider(snapshot.assistant)}</Text>
                  </View>
                  {switchingProvider
                    ? <ActivityIndicator color={theme.colors.brand.primary} />
                    : <ChevronDown size={18} color={theme.colors.text.secondary} />}
                </TouchableOpacity>
                <PermissionRow
                  label={PROVIDER_LABELS.builtin}
                  value={snapshot.assistant.builtin.enabled}
                  onPress={openObserverSettings}
                  description={snapshot.assistant.builtin.enabled ? undefined : '在系统设置中开启「RavenCat 设备观察」。'}
                  styles={styles}
                />
                <AssistantLifecycleRow
                  state={snapshot.assistant}
                  install={assistantInstall}
                  onInstall={() => void installAssistant()}
                  onOpenSettings={openObserverSettings}
                  onUninstall={() => {
                    void openAssistantUninstall().catch((error: unknown) => {
                      setErrorMessage(toMessage(error, '无法打开无障碍助手的卸载确认。'));
                    });
                  }}
                  styles={styles}
                />
              </View>
            </ThemedSurface>

            <Text style={styles.sectionTitle}>应用更新</Text>
            <ThemedSurface variant="card" style={styles.card}>
              <View style={styles.cardContent}>
                <PermissionRow label="安装未知应用" value={snapshot.updateInstallAllowed} onPress={() => {
                  void openApplicationUpdateInstallSettings().catch((error: unknown) => setErrorMessage(toMessage(error, '无法打开安装未知应用设置。')));
                }} styles={styles} description="允许 RavenCat 打开系统安装页更新自身。每次安装仍需手动确认。" last />
              </View>
            </ThemedSurface>

            <Text style={styles.sectionTitle}>后台可靠性</Text>
            <ThemedSurface variant="card" style={styles.card}>
              <View style={styles.cardContent}>
                <ToggleField label="持续后台运行" layout="inline"
                  hint="开启后用常驻前台服务提高后台稳定性。关闭时仍会尽力在后台运行，系统可能暂停或回收应用。"
                  value={snapshot.background.enabled} disabled={changingBackground}
                  onValueChange={(enabled) => void changeBackground(enabled)}
                  rowStyle={styles.permissionRow} contentStyle={styles.permissionText}
                  labelStyle={styles.permissionLabel} hintStyle={styles.permissionHint} />
                <DiagnosticRow label="常驻前台服务" value={snapshot.background.running ? '运行中' : snapshot.background.enabled ? '尚未运行，可关闭后重新开启' : '已关闭'} styles={styles} />
                <PermissionRow label="电池优化" value={snapshot.batteryGranted} onPress={() => void (snapshot.batteryGranted ? openBatteryOptimizationSettings() : requestIgnoreBatteryOptimizations())} styles={styles} description="允许后台运行可减少系统延迟，但不能阻止强制停止或厂商清理。" last />
              </View>
            </ThemedSurface>

            <TouchableOpacity style={styles.entryCard} onPress={() => setShowDiagnostics(true)} accessibilityRole="button">
              <View style={styles.permissionText}>
                <Text style={styles.entryTitle}>日程运行诊断</Text>
                <Text style={styles.entryHint}>查看闹钟、后台执行与结束记录，可复制用于排查延迟。</Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color={theme.colors.text.tertiary} />
            </TouchableOpacity>

            <Text style={styles.sectionTitle}>通话系统访问</Text>
            <ThemedSurface variant="card" style={styles.card}>
              <View style={styles.cardContent}>
                <PermissionRow label="来电铃声与振动" value={snapshot.incomingCallChannelEnabled} onPress={() => void openIncomingCallNotificationSettings()} styles={styles} description="在系统来电通道中设置声音与振动。" />
                <PermissionRow label="后台来电横幅" value={snapshot.incomingCallBannerEnabled} onPress={() => void openIncomingCallNotificationSettings(true)} styles={styles} description="开启悬浮通知，以便全屏来电页未能自动打开时仍能看到提醒。" last />
              </View>
            </ThemedSurface>

            <TouchableOpacity style={styles.entryCard} onPress={() => void openBackgroundPopupSettings()} accessibilityRole="button">
              <View style={styles.permissionText}>
                <Text style={styles.entryTitle}>后台弹出界面</Text>
                <Text style={styles.entryHint}>允许 RavenCat 在手机已解锁时从后台打开来电页。部分手机需要在应用权限中开启后台弹出界面。</Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color={theme.colors.text.tertiary} />
            </TouchableOpacity>
          </>
        ) : null}
        <View style={styles.bottomGap} />
      </ScrollView>
      {snapshot && showProviderPicker ? (
        <ModalSheet visible onClose={() => setShowProviderPicker(false)} title="选择无障碍来源">
          <View style={styles.pickerList}>
            <ProviderChoice provider="builtin" state={snapshot.assistant} onSelect={switchProvider} styles={styles} />
            <ProviderChoice provider="assistant" state={snapshot.assistant} onSelect={switchProvider} styles={styles} />
          </View>
        </ModalSheet>
      ) : null}
      {showDiagnostics ? <CompanionDiagnosticsSheet onClose={() => setShowDiagnostics(false)} /> : null}
    </SafeAreaView>
  );
}

function PermissionRow({
  label,
  value,
  onPress,
  description,
  grantedLabel = '已开启',
  last,
  styles,
}: {
  label: string;
  value: boolean;
  onPress: () => void;
  description?: string;
  grantedLabel?: string;
  last?: boolean;
  styles: ReturnType<typeof createStyles>;
}) {
  return (
    <TouchableOpacity style={[styles.permissionRow, last ? styles.lastRow : null]} onPress={onPress} accessibilityRole="button">
      <View style={styles.permissionText}>
        <Text style={styles.permissionLabel}>{label}</Text>
        {description ? <Text style={styles.permissionHint}>{description}</Text> : null}
      </View>
      <Text style={[styles.permissionStatus, value ? styles.statusGranted : null]}>
        {value ? grantedLabel : '去开启'}
      </Text>
    </TouchableOpacity>
  );
}

function DiagnosticRow({
  label,
  value,
  last,
  styles,
}: {
  label: string;
  value: string;
  last?: boolean;
  styles: ReturnType<typeof createStyles>;
}) {
  return (
    <View style={[styles.settingRow, last ? styles.lastRow : null]}>
      <Text style={styles.settingHint}>{label}</Text>
      <Text style={styles.settingValue}>{value}</Text>
    </View>
  );
}

function assistantCompatibilityIssue(assistant: AccessibilityAssistantState['assistant']): string | null {
  if (!assistant.signatureMatch) return '签名不匹配，请安装配套版本。';
  if (assistant.contractVersion !== null && !assistant.contractCompatible) return '版本不匹配，请安装配套版本。';
  return null;
}

function assistantSelectionIssue(assistant: AccessibilityAssistantState['assistant']): string | null {
  if (!assistant.installed) return '请先下载助手。';
  return assistantCompatibilityIssue(assistant)
    ?? (!assistant.accessibilityEnabled ? '请先为助手授权。' : null)
    ?? (!assistant.contractCompatible ? '暂未连接，无法确认助手版本。' : null);
}

function formatCurrentProvider(state: AccessibilityAssistantState): string {
  const active = state.provider === 'builtin'
    ? state.builtin.enabled && state.builtin.connected
    : assistantSelectionIssue(state.assistant) === null && state.assistant.accessibilityConnected;
  const source = state.provider === 'builtin' ? PROVIDER_LABELS.builtin : '无障碍助手';
  return `${active ? '当前生效' : '当前来源'}：${source}`;
}

function ProviderChoice({
  provider,
  state,
  onSelect,
  styles,
}: {
  provider: AccessibilityProvider;
  state: AccessibilityAssistantState;
  onSelect: (provider: AccessibilityProvider) => Promise<void>;
  styles: ReturnType<typeof createStyles>;
}) {
  const theme = useTheme();
  const selected = state.provider === provider;
  const issue = provider === 'assistant' ? assistantSelectionIssue(state.assistant) : null;
  const disabled = !selected && issue !== null;
  const description = provider === 'builtin'
    ? (state.builtin.enabled ? '已授权' : '尚未授权，可在权限页开启。')
    : (issue ?? (state.assistant.accessibilityConnected ? undefined : '已授权，等待系统连接。'));
  return (
    <TouchableOpacity
      style={[styles.permissionRow, provider === 'assistant' && styles.lastRow, disabled && styles.disabledItem]}
      onPress={() => void onSelect(provider)}
      disabled={disabled}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
    >
      <View style={styles.permissionText}>
        <Text style={styles.permissionLabel}>{PROVIDER_LABELS[provider]}</Text>
        {description ? <Text style={styles.permissionHint}>{description}</Text> : null}
      </View>
      {selected ? <Check size={18} color={theme.colors.brand.primary} /> : null}
    </TouchableOpacity>
  );
}

function AssistantLifecycleRow({
  state,
  install,
  onInstall,
  onOpenSettings,
  onUninstall,
  styles,
}: {
  state: AccessibilityAssistantState;
  install: AssistantInstallState;
  onInstall: () => void;
  onOpenSettings: () => void;
  onUninstall: () => void;
  styles: ReturnType<typeof createStyles>;
}) {
  const theme = useTheme();
  const assistant = state.assistant;
  const installed = assistant.installed;
  const issue = installed ? assistantCompatibilityIssue(assistant) : null;
  const canAuthorize = installed && !issue && !assistant.accessibilityEnabled;
  const label = installed ? '无障碍助手' : '下载无障碍助手（可选）';
  const description = installed
    ? (issue ?? (canAuthorize
      ? '在系统设置中开启「RavenCat 无障碍助手」。'
      : state.provider === 'assistant' ? '卸载后可从上方切回直接授权。' : undefined))
    : (!state.companion.downloadAvailable ? '配套助手尚未发布。' : undefined);
  const action = installed
    ? (canAuthorize ? '去授权' : '卸载')
    : install.phase === 'downloading'
      ? `下载中 ${formatDownloadProgress(install.receivedBytes, install.totalBytes)}`
      : install.phase === 'installing'
        ? '等待系统操作'
        : install.phase === 'ready' ? '继续安装' : null;
  const disabled = !installed && (!state.companion.downloadAvailable
    || install.phase === 'downloading' || install.phase === 'installing');
  return (
    <TouchableOpacity
      style={[styles.permissionRow, styles.lastRow]}
      onPress={installed ? (canAuthorize ? onOpenSettings : onUninstall) : onInstall}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
    >
      <View style={styles.permissionText}>
        <Text style={styles.permissionLabel}>{label}</Text>
        {description ? <Text style={styles.permissionHint}>{description}</Text> : null}
      </View>
      {action
        ? <Text style={styles.permissionStatus}>{action}</Text>
        : <Download size={20} color={theme.colors.feedback.error} />}
    </TouchableOpacity>
  );
}

function formatDownloadProgress(receivedBytes: number, totalBytes: number): string {
  const receivedMb = receivedBytes / (1024 * 1024);
  if (totalBytes <= 0) return `${receivedMb.toFixed(1)} MB`;
  const percent = Math.min(100, Math.round((receivedBytes / totalBytes) * 100));
  return `${percent}%`;
}

function toMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
