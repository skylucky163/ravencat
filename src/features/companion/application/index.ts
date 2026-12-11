/** 主动伴随界面使用的应用能力。 */

export { getProactiveLifeScheduleDetail } from './ProactiveLifeReadQueries';
export { cancelAIScheduleWithProjection, removeAIScheduleCalendarEvents } from './AIScheduleProjectionOwner';
export { getCompanionNotificationDiagnostics, requestCompanionNotificationPermission } from './CompanionNotificationFacade';
export { getProactiveAgentRunState } from './ProactiveAgentRunState';
export { CompanionError, normalizeCompanionErrorCode, resolveCompanionErrorMessage } from './CompanionError';
export {
  activateCompanionProductState,
  disableCompanionProductState,
  loadCompanionProductState,
  loadCompanionUserScreenCaptureBlacklist,
  updateCompanionProductSettings,
  updateCompanionUserScreenCaptureBlacklist,
} from './CompanionSettingsFacade';
