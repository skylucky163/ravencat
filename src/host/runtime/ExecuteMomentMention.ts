import { listAIAssistants } from '@features/assistants';
import { resolveCanonicalConversation } from '@features/chat';
import { generateReplyBody } from '@features/chat/composition';
import { momentRepository, respondToMention } from '@features/moments/composition';
import { ensureHostDatabaseReady } from '../composition/ensureHostDatabaseReady';
import { toHostChatReplyConfig } from './ConversationTurnCoordinator';
import type { ApplicationExecutionContext } from './ApplicationExecutionHost';

export async function executeMomentMentionFromHost(data: Record<string, unknown>, execution: ApplicationExecutionContext) {
  const { deliveryId, attempt } = data;
  if (typeof deliveryId !== 'string' || !deliveryId || typeof attempt !== 'number' || !Number.isSafeInteger(attempt) || attempt < 0) {
    throw new Error('时刻点名请求参数非法');
  }
  await ensureHostDatabaseReady();
  await respondToMention(momentRepository, deliveryId, attempt, execution.signal, async (agentId, currentInput) => {
    const assistant = (await listAIAssistants()).find(item => item.agentId === agentId);
    if (!assistant || assistant.isBlocked || !assistant.model) throw new Error('被点名的 AI 当前不可用');
    const conversation = await resolveCanonicalConversation({ aiId: assistant.id });
    const body = await generateReplyBody({
      sessionId: conversation.id, aiConfig: await toHostChatReplyConfig(assistant), currentInput,
      runId: `moment:${deliveryId}:${attempt}`, signal: execution.signal, executionDeadlineAt: execution.executionDeadlineAt,
    }, { triggerSource: 'moment_mention', triggerReason: 'user_mention', toolAllowlist: [] });
    return { body, nameSnapshot: assistant.name };
  });
}
