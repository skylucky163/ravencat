import type { AgentToolExecutionContext, AgentToolExecutionResult, ToolDefinition } from '@shared/aiTools';
import { throwIfAbortSignalAborted } from '@shared/runtime/abortSignal';
import { getChatGroupRuntimeDependencies } from '../../group/application/ChatGroupRuntime';
import { getChatMessageRuntimeDependencies } from '../../messages/application/ChatMessageRuntime';
import { prepareChatAttachments } from '../../messages/application/PrepareChatAttachments';
import { createChatReplyTarget, getReplyQuoteAttachments, parseMessageMetadata } from '../../messages/domain/chatMessageMetadata';
import { QUOTED_REPLY_INTENT, REPLY_TO_MESSAGE_TOOL_NAME, type ReplyToMessageIntent } from './ReplyToMessageIntent';

export const ReplyToMessageTool = {
  name: REPLY_TO_MESSAGE_TOOL_NAME,
  definition: {
    name: REPLY_TO_MESSAGE_TOOL_NAME,
    description: '在当前单聊或群聊发出一条带引用卡片的回复。需要针对某条用户消息单独回应时，使用该消息的 message_id 或聊天搜索返回的 messageId。工具的 text 就是完整回复正文，成功后无需再输出相同文字。',
    parameters: {
      type: 'object',
      properties: {
        message_id: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: '当前会话用户消息的 ID' },
        text: { type: 'string', minLength: 1, description: '回复正文' },
      },
      required: ['message_id', 'text'],
      additionalProperties: false,
    },
  } satisfies ToolDefinition,
  async execute(
    input: { message_id: number; text: string },
    context: AgentToolExecutionContext,
  ): Promise<AgentToolExecutionResult<ReplyToMessageIntent>> {
    const { sessionId } = context.task;
    const text = input.text.trim();
    if (!text) {
      return { status: 'error', code: 'QUOTE_REPLY_TEXT_EMPTY', retryable: false, modelContent: '引用回复正文不能为空。' };
    }
    throwIfAbortSignalAborted(context.abortSignal);
    const message = sessionId === null ? null
      : await getChatMessageRuntimeDependencies().messages.getQuotableUserMessage(sessionId, input.message_id);
    if (!message) {
      return { status: 'error', code: 'QUOTE_TARGET_UNAVAILABLE', retryable: false, modelContent: '未能引用：该消息不是当前会话中可引用的用户消息，可能已经删除。' };
    }

    const { groups, currentUserDirectory } = getChatGroupRuntimeDependencies();
    const actorName = parseMessageMetadata(message)?.groupChat?.actorName;
    const [authorName, members] = await Promise.all([
      actorName ?? currentUserDirectory.getCurrent().then(user => user.name),
      context.task.type === 'group_chat_reply' ? groups.getMembers(message.sessionId) : [],
    ]);
    const publicMembers = members.flatMap(member => member.enabled && member.name
      ? [{ aiAssistantId: member.aiAssistantId, name: member.name }] : []);
    const target = createChatReplyTarget(message, publicMembers, authorName);
    throwIfAbortSignalAborted(context.abortSignal);
    const preparedAttachments = await prepareChatAttachments(getReplyQuoteAttachments(target.quote));
    if (context.abortSignal.aborted) {
      await preparedAttachments?.finish(false);
      throwIfAbortSignalAborted(context.abortSignal);
    }
    return {
      status: 'success',
      data: { discriminator: QUOTED_REPLY_INTENT, target, text, preparedAttachments },
      metadata: { fulfillsUserVisibleOutput: true, completionIntent: 'finish' },
      modelContent: '引用回复已准备，由 Chat 随本轮回复提交。无需重复输出正文。',
    };
  },
};
