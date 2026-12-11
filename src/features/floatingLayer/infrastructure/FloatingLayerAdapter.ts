/** 悬浮层原生模块适配器；实现应用层端口并隔离 Expo Local Module。 */

import type { FloatingLayerPort } from '../application/FloatingLayerPort';
import {
  addConversationDisplayedListener,
  addConversationRefreshListener,
  updateConversationPreview,
  completeScreenCaptureVisibility,
  clearTogetherListeningPresentation,
  getBatteryOptimizationState,
  isFloatingLayerRunning,
  isOverlayPermissionGranted,
  openOverlayPermissionSettings,
  openBatteryOptimizationSettings,
  recordFloatingMessageTaskCompletion,
  requestIgnoreBatteryOptimizations,
  setAppForeground,
  startFloatingLayer,
  stopFloatingLayer,
  updateReplyPreview,
  updateTargetPreview,
  updateTogetherListeningPresentation,
} from '../../../../modules/ravencat-floating-layer';

export const floatingLayerAdapter: FloatingLayerPort = {
  addConversationDisplayedListener,
  addConversationRefreshListener,
  updateConversationPreview,
  completeScreenCaptureVisibility,
  clearTogetherListeningPresentation,
  getBatteryOptimizationState,
  isFloatingLayerRunning,
  isOverlayPermissionGranted,
  openOverlayPermissionSettings,
  openBatteryOptimizationSettings,
  recordFloatingMessageTaskCompletion,
  requestIgnoreBatteryOptimizations,
  setAppForeground,
  startFloatingLayer,
  stopFloatingLayer,
  updateReplyPreview,
  updateTargetPreview,
  updateTogetherListeningPresentation,
};
