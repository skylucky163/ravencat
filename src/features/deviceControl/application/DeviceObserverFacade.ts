/** 通过应用层端口向界面暴露设备观察状态。 */

import { getDeviceControlRuntimeDependencies } from './DeviceControlRuntimeDependencies';
import type {
  AccessibilityProvider,
  AssistantDownloadProgress,
  DeviceObserverScreenshot,
  DeviceObserverOcrSnapshot,
  DeviceObserverScreenshotRequest,
  DeviceObserverSemanticReadRequest,
  DeviceObserverSemanticSnapshot,
} from './DeviceObserverPort';

function getDeviceObserver() {
  return getDeviceControlRuntimeDependencies().native.deviceObserver;
}

export function getDeviceObserverConnectionState() {
  return getDeviceObserver().getConnectionState();
}

export function getCurrentWindowState() {
  return getDeviceObserver().getCurrentWindowState();
}

/** 向 Screen Capture 暴露截图设备能力；策略由调用方 Feature 负责。 */
export function captureDeviceObserverScreenshot(
  input: DeviceObserverScreenshotRequest,
): Promise<DeviceObserverScreenshot> {
  return getDeviceObserver().captureScreenshot(input);
}

/** 向 Screen Observation 暴露无业务策略的原生语义提取能力。 */
export function readDeviceObserverSemanticSnapshot(
  input: DeviceObserverSemanticReadRequest,
): Promise<DeviceObserverSemanticSnapshot> {
  return getDeviceObserver().readSemanticSnapshot(input);
}

/** 向 Screen Observation 暴露无业务策略的本地 OCR 能力；输入只能是已冻结的托管截图。 */
export function recognizeDeviceObserverScreenshotText(
  uri: string,
): Promise<DeviceObserverOcrSnapshot> {
  return getDeviceObserver().recognizeScreenshotText(uri);
}

/** 释放 Device Observer 写入的 App 私有临时截图。 */
export function deleteDeviceObserverScreenshot(uri: string): Promise<void> {
  return getDeviceObserver().deleteScreenshot(uri);
}

export function getInstalledLaunchableApps() {
  return getDeviceObserver().getInstalledLaunchableApps();
}

export function clearInstalledAppIconCache() {
  return getDeviceObserver().clearInstalledAppIconCache();
}

export function openDeviceObserverSettings() {
  return getDeviceObserver().openAccessibilitySettings();
}

/** 无障碍双路事实：内置服务与独立助手的安装、签名、授权与连接状态。 */
export function getAccessibilityAssistantState() {
  return getDeviceObserver().getAccessibilityAssistantState();
}

/** 用户显式切换无障碍能力来源；切换会结束旧来源的在途请求并清空窗口事实。 */
export function setAccessibilityProvider(provider: AccessibilityProvider) {
  return getDeviceObserver().setAccessibilityProvider(provider);
}

/** 从 Gitee 发行附件下载并校验配套助手 APK；进度经事件推送。 */
export function downloadAssistantApk() {
  return getDeviceObserver().downloadAssistantApk();
}

/** 打开系统安装确认页；安装事实由回到应用后重新读取状态确认。 */
export function installDownloadedAssistantApk() {
  return getDeviceObserver().installDownloadedAssistantApk();
}

export function openAssistantUninstall() {
  return getDeviceObserver().openAssistantUninstall();
}

/** 放弃安装或安装完成后清理下载缓存。 */
export function discardAssistantDownload() {
  return getDeviceObserver().discardAssistantDownload();
}

export function addAccessibilityStateChangeListener(listener: () => void) {
  return getDeviceObserver().addAccessibilityStateChangeListener(listener);
}

export function addAssistantDownloadProgressListener(
  listener: (progress: AssistantDownloadProgress) => void,
) {
  return getDeviceObserver().addAssistantDownloadProgressListener(listener);
}
