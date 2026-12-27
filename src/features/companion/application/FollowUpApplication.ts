/** 统一管理日程与思念共用的未回复跟进状态查询、停止与思念同步。 */

import type { StopFollowUpOutcome } from '../domain/AIScheduleRepository';
import { getCompanionRuntimeDependencies } from './CompanionRuntimeDependencies';
import {
  cancelAIScheduleWithProjection,
  type CancelAIScheduleWithProjectionOutcome,
} from './AIScheduleProjectionOwner';
import { refreshLongingAfterSchedule } from './LongingEngine';

export function isFollowUpAvailable(ownerAIId?: string): Promise<boolean> {
  return getCompanionRuntimeDependencies().repositories.aiSchedules.isFollowUpAvailable(ownerAIId);
}

/** 只提交本轮停止意图；执行宿主收口后统一重排思念复核。 */
export async function stopFollowUpForRunCommand(input: {
  ownerAIId: string;
  conversationId: string;
  runId: string;
}): Promise<StopFollowUpOutcome> {
  const dependencies = getCompanionRuntimeDependencies();
  return dependencies.repositories.aiSchedules.stopFollowUpForRun({
    ...input,
    canCommit: tx => dependencies.chat.isRunCurrentInTransaction(tx, input.runId),
  });
}

/** 取消未来日程或待执行续轮；若取消的是未回复续轮，同步唤醒思念引擎重排。 */
export async function cancelAIScheduleAndSyncFollowUp(input: {
  scheduleId: string;
  ownerAIId: string;
}): Promise<CancelAIScheduleWithProjectionOutcome> {
  const outcome = await cancelAIScheduleWithProjection(input);
  if (outcome.status === 'cancelled' && outcome.schedule.triggerKind === 'unanswered') {
    await refreshLongingAfterSchedule(outcome.schedule.ownerAIId);
  }
  return outcome;
}
