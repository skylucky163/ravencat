/** 适配 RavenCat 原生模块中的 Companion 调度与运行状态能力。 */

import type { CompanionNativePort } from '../application/CompanionNativePort';
import {
  addCompanionExecutionCancelListener,
  cancelAIScheduleTrigger,
  clearRavenCatNativeDataForFactoryReset,
  consumeCompanionExecutionCancellation,
  getNativeHealth,
  getAIScheduleDiagnostics,
  listAIScheduleTriggerProjections,
  recordCompanionRunnerCompletion,
  setCompanionSchedulingEnabled,
  scheduleAIScheduleTrigger,
  scheduleLongingReview,
} from '../../../../modules/ravencat-floating-layer';

export const companionNativeAdapter: CompanionNativePort = {
  addCompanionExecutionCancelListener,
  cancelAIScheduleTrigger,
  clearCompanionNativeDataForFactoryReset: clearRavenCatNativeDataForFactoryReset,
  consumeExecutionCancellation: consumeCompanionExecutionCancellation,
  getNativeHealth,
  getAIScheduleDiagnostics,
  listAIScheduleTriggerProjections,
  recordRunnerCompletion: recordCompanionRunnerCompletion,
  setCompanionSchedulingEnabled,
  scheduleAIScheduleTrigger,
  scheduleLongingReview,
};
