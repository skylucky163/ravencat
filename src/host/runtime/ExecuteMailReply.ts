import { getAIAssistantById } from '@features/assistants';
import { resolveCanonicalConversation } from '@features/chat';
import { runMailChatTurn } from '@features/chat/composition';
import { executeMailReply } from '@features/mail/composition';
import { ensureHostDatabaseReady } from '../composition/ensureHostDatabaseReady';
import type { ApplicationExecutionContext } from './ApplicationExecutionHost';
import { toHostChatReplyConfig } from './ConversationTurnCoordinator';

export async function executeMailReplyFromHost(
  data: Record<string, unknown>, execution: ApplicationExecutionContext,
): Promise<void> {
  const { messageId, attempt } = data;
  if (typeof messageId !== 'number' || !Number.isSafeInteger(messageId) || messageId < 1
    || typeof attempt !== 'number' || !Number.isSafeInteger(attempt) || attempt < 1) {
    throw new Error('邮件执行请求参数非法');
  }
  await ensureHostDatabaseReady();
  await executeMailReply({ messageId, attempt }, async ({ message, prior }) => {
    if (execution.signal.aborted) throw new Error('邮件回信已超时，可重试');
    const assistant = await getAIAssistantById(message.assistantId);
    if (!assistant) throw new Error('收件 AI 已不可用');
    const conversation = await resolveCanonicalConversation({ aiId: assistant.id });
    return runMailChatTurn({
      sessionId: conversation.id,
      aiConfig: await toHostChatReplyConfig(assistant),
      currentInput: `邮件主题：${message.subject}\n\n${message.body}`,
      mail: {
        userBlockedAssistant: conversation.block.userAt !== null,
        assistantBlockedUser: conversation.block.assistantAt !== null,
        history: prior.map(letter => ({
          role: letter.direction === 'to_assistant' ? 'user' : 'assistant',
          systemNotice: '下一条来自当前邮件主题的往来记录。',
          content: letter.body,
          createdAt: letter.createdAt,
        })),
      },
      runId: `mail:${messageId}:${attempt}`,
      signal: execution.signal,
      executionDeadlineAt: execution.executionDeadlineAt,
    });
  });
}
