import { getAIAssistantById } from '@features/assistants';
import { getCanonicalChatConversation } from '@features/chat';
import { directBlockReactionRunId, executeOptionalApplicationChatTurn, isChatReplyRunCancellationError } from '@features/chat/composition';
import { ensureHostDatabaseReady } from '../composition/ensureHostDatabaseReady';
import type { ApplicationExecutionContext } from './ApplicationExecutionHost';
import { getConversationTurnCoordinator, toHostChatReplyConfig } from './ConversationTurnCoordinator';

// 合并窗口属于宿主预算。计时只决定何时尝试领取，最新事件由 Chat 在领取事务中裁决。
function waitForBlockChanges(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, 2_000);
    signal.addEventListener('abort', finish, { once: true });
  });
}

export async function executeDirectBlockReaction(
  data: Record<string, unknown>,
  execution: ApplicationExecutionContext,
): Promise<void> {
  const { assistantId, messageId } = data;
  if (typeof assistantId !== 'string' || !assistantId || typeof messageId !== 'number'
    || !Number.isSafeInteger(messageId) || messageId < 1) throw new Error('私聊关系事件参数非法');
  if (execution.signal.aborted) return;
  await Promise.all([ensureHostDatabaseReady(), waitForBlockChanges(execution.signal)]);
  if (execution.signal.aborted) return;
  const conversation = await getCanonicalChatConversation(assistantId);
  if (!conversation) return;
  try {
    await getConversationTurnCoordinator().runAutonomousFromHost(
      conversation.id, directBlockReactionRunId(messageId), undefined,
      async ({ run, signal }) => {
        const assistant = await getAIAssistantById(assistantId);
        if (!assistant || assistant.isBlocked || signal.aborted) return;
        await executeOptionalApplicationChatTurn({
          run, aiConfig: await toHostChatReplyConfig(assistant), signal,
          executionDeadlineAt: execution.executionDeadlineAt,
          source: 'direct_block', entityId: String(messageId),
        });
      },
      execution.signal, 'wait',
    );
  } catch (error) {
    if (!execution.signal.aborted && !isChatReplyRunCancellationError(error)) throw error;
  }
}
