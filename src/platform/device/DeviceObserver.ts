/** 为业务 Feature 提供与具体 Expo 模块名解耦的设备观察能力。 */

import {
  addAccessibilityStateChangeListener,
  addAssistantDownloadProgressListener,
  captureDeviceObserverScreenshot,
  clearDeviceObserverDataForFactoryReset as clearDeviceObserverNativeDataForFactoryReset,
  clearInstalledAppIconCache,
  deleteDeviceObserverScreenshot,
  discardAssistantDownload,
  downloadAssistantApk,
  getAccessibilityAssistantState,
  getDeviceObserverConnectionState,
  getDeviceObserverCurrentWindowState,
  getInstalledLaunchableApps,
  installDownloadedAssistantApk,
  InstalledAppsQueryError,
  openAssistantUninstall,
  openDeviceObserverAccessibilitySettings,
  readDeviceObserverSemanticSnapshot,
  recognizeDeviceObserverScreenshotText,
  setAccessibilityProvider,
  type AccessibilityAssistantState,
  type AccessibilityProvider,
  type AssistantDownloadProgress,
  type DeviceObserverConnectionState,
  type DeviceObserverWindowState,
  type DeviceOcrSnapshot,
  type DeviceScreenshot,
  type DeviceScreenshotRequest,
  type DeviceScreenshotWindowIdentity,
  type DeviceSemanticReadRequest,
  type DeviceSemanticSnapshot,
  type InstalledLaunchableApp,
} from '../../../modules/device-observer';

export interface DeviceObserver {
  getConnectionState(): Promise<DeviceObserverConnectionState>;
  getCurrentWindowState(): Promise<DeviceObserverWindowState>;
  getInstalledLaunchableApps(): Promise<InstalledLaunchableApp[]>;
  clearInstalledAppIconCache(): Promise<void>;
  captureScreenshot(input: DeviceScreenshotRequest): Promise<DeviceScreenshot>;
  readSemanticSnapshot(input: DeviceSemanticReadRequest): Promise<DeviceSemanticSnapshot>;
  recognizeScreenshotText(uri: string): Promise<DeviceOcrSnapshot>;
  deleteScreenshot(uri: string): Promise<void>;
  openAccessibilitySettings(): Promise<void>;
}

class NativeDeviceObserver implements DeviceObserver {
  getConnectionState(): Promise<DeviceObserverConnectionState> {
    return getDeviceObserverConnectionState();
  }

  getCurrentWindowState(): Promise<DeviceObserverWindowState> {
    return getDeviceObserverCurrentWindowState();
  }

  getInstalledLaunchableApps(): Promise<InstalledLaunchableApp[]> {
    return getInstalledLaunchableApps();
  }

  clearInstalledAppIconCache(): Promise<void> {
    return clearInstalledAppIconCache();
  }

  captureScreenshot(input: DeviceScreenshotRequest): Promise<DeviceScreenshot> {
    return captureDeviceObserverScreenshot(input);
  }

  readSemanticSnapshot(input: DeviceSemanticReadRequest): Promise<DeviceSemanticSnapshot> {
    return readDeviceObserverSemanticSnapshot(input);
  }

  recognizeScreenshotText(uri: string): Promise<DeviceOcrSnapshot> {
    return recognizeDeviceObserverScreenshotText(uri);
  }

  deleteScreenshot(uri: string): Promise<void> {
    return deleteDeviceObserverScreenshot(uri);
  }

  openAccessibilitySettings(): Promise<void> {
    return openDeviceObserverAccessibilitySettings();
  }
}

export const deviceObserver: DeviceObserver = new NativeDeviceObserver();

/** 恢复出厂：清空设备观察诊断与最近窗口信息，不关闭无障碍权限。 */
export function clearDeviceObserverDataForFactoryReset(): Promise<void> {
  return clearDeviceObserverNativeDataForFactoryReset();
}

export type {
  AccessibilityAssistantState,
  AccessibilityProvider,
  AssistantDownloadProgress,
  DeviceObserverConnectionState,
  DeviceObserverWindowState,
  DeviceOcrSnapshot,
  DeviceScreenshot,
  DeviceScreenshotRequest,
  DeviceScreenshotWindowIdentity,
  DeviceSemanticReadRequest,
  DeviceSemanticSnapshot,
  InstalledLaunchableApp,
};

export { InstalledAppsQueryError, addAccessibilityStateChangeListener };

/** 无障碍双路事实：内置服务与独立助手的安装、签名、授权与连接状态。 */
export function getDeviceAccessibilityAssistantState(): Promise<AccessibilityAssistantState> {
  return getAccessibilityAssistantState();
}

/** 用户显式切换无障碍能力来源；切换会结束旧来源的在途请求并清空窗口事实。 */
export function setDeviceAccessibilityProvider(
  provider: AccessibilityProvider,
): Promise<AccessibilityAssistantState> {
  return setAccessibilityProvider(provider);
}

/** 从 Gitee 发行附件下载并校验配套助手 APK；进度经事件推送。 */
export function downloadDeviceAssistantApk(): Promise<void> {
  return downloadAssistantApk();
}

export function installDownloadedDeviceAssistantApk(): Promise<void> {
  return installDownloadedAssistantApk();
}

export function openDeviceAssistantUninstall(): Promise<void> {
  return openAssistantUninstall();
}

export function discardDeviceAssistantDownload(): Promise<void> {
  return discardAssistantDownload();
}

export function addDeviceAssistantDownloadProgressListener(
  listener: (progress: AssistantDownloadProgress) => void,
): { remove: () => void } {
  return addAssistantDownloadProgressListener(listener);
}
