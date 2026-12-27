/** 主动伴随界面使用的应用能力。 */

export { getProactiveLifeScheduleDetail } from './ProactiveLifeReadQueries';
export { removeAIScheduleCalendarEvents } from './AIScheduleProjectionOwner';
export { cancelAIScheduleAndSyncFollowUp as cancelAIScheduleWithProjection } from './FollowUpApplication';
export { getCompanionNotificationDiagnostics, requestCompanionNotificationPermission } from './CompanionNotificationFacade';
export { getProactiveAgentRunState } from './ProactiveAgentRunState';
export { listFutureAISchedules } from './AIScheduleApplication';
export { CompanionError, normalizeCompanionErrorCode, resolveCompanionErrorMessage } from './CompanionError';
export {
  activateCompanionProductState,
  disableCompanionProductState,
  loadCompanionProductState,
  loadCompanionUserScreenCaptureBlacklist,
  updateCompanionProductSettings,
  updateCompanionUserScreenCaptureBlacklist,
} from './CompanionSettingsFacade';
