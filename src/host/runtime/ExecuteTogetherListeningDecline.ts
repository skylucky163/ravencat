import { getAIAssistantById, subscribeHostAppointmentChanged } from '@features/assistants';
import { aiHostRepository } from '@features/assistants/composition';
import { getCanonicalChatConversation, getGroupChat } from '@features/chat';
import { executeOptionalApplicationChatTurn, isChatReplyRunCancellationError } from '@features/chat/composition';
import { getTogetherListeningActivityById, runPostUserDeclineFollowUp, type TogetherListeningActivity } from '@features/togetherListening';
import { postApplicationExecution } from '@platform/device';
import { ensureHostDatabaseReady } from '../composition/ensureHostDatabaseReady';
import type { ApplicationExecutionContext } from './ApplicationExecutionHost';
import { getConversationTurnCoordinator, toHostChatReplyConfig } from './ConversationTurnCoordinator';

export async function dispatchTogetherListeningDecline(activity: TogetherListeningActivity): Promise<void> {
  // 群聊的历史范围和提交资格由群发言 owner 持有，沿用当前群跟进流程。
  if (await getGroupChat(activity.chatSessionId)) {
    await runPostUserDeclineFollowUp(activity);
    return;
  }
  if (!await postApplicationExecution('together_decline', { activityId: activity.id }, 540_000)) {
    throw new Error('应用执行宿主拒绝一起听跟进');
  }
}

export async function executeTogetherListeningDecline(
  data: Record<string, unknown>,
  execution: ApplicationExecutionContext,
): Promise<void> {
  if (typeof data.activityId !== 'string' || !data.activityId) throw new Error('一起听拒绝事件参数非法');
  await ensureHostDatabaseReady();
  const activity = await getTogetherListeningActivityById(data.activityId);
  if (activity?.initiator !== 'ai' || activity.phase !== 'declined_by_user') return;

  const controller = new AbortController();
  const stop = () => controller.abort(execution.signal.reason);
  const unsubscribe = subscribeHostAppointmentChanged(() => controller.abort('host_appointment_changed'));
  execution.signal.addEventListener('abort', stop, { once: true });
  if (execution.signal.aborted) stop();
  try {
    const [assistant, conversation] = await Promise.all([
      getAIAssistantById(activity.hostAiId),
      getCanonicalChatConversation(activity.hostAiId),
    ]);
    if (!assistant?.isHostAI || assistant.isBlocked || conversation?.id !== activity.chatSessionId || controller.signal.aborted) return;
    const aiConfig = await toHostChatReplyConfig(assistant);
    if (controller.signal.aborted) return;

    await getConversationTurnCoordinator().runAutonomousFromHost(
      conversation.id, `together_decline:${activity.id}`, undefined,
      ({ run, signal }) => executeOptionalApplicationChatTurn({
        run,
        aiConfig,
        eventText: '用户刚刚拒绝了你发出的一起听邀请，邀请已结束。',
        source: 'together_listening',
        reason: 'together_listening_invitation_declined',
        entityType: 'togetherListeningActivity',
        entityId: activity.id,
        signal,
        executionDeadlineAt: execution.executionDeadlineAt,
        canCommit: async transaction => await aiHostRepository.readCurrentHostAIId(transaction) === activity.hostAiId,
      }),
      controller.signal,
    );
  } catch (error) {
    if (!controller.signal.aborted && !isChatReplyRunCancellationError(error)) throw error;
  } finally {
    unsubscribe();
    execution.signal.removeEventListener('abort', stop);
  }
}
