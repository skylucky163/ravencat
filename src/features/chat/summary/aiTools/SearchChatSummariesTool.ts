/** 摘要查询属于 Chat；工具运行提供可信 AI 身份，不能由模型指定其他会话。 */
import type { AgentToolExecutionContext, AgentToolExecutionResult } from '@shared/aiTools';
import { throwIfAbortSignalAborted } from '@shared/runtime/abortSignal';
import { ChatSummaryInputError, searchChatSummaries } from '../application/ChatSummary';
import type { ChatSummarySearchInput, ChatSummarySearchPage } from '../domain/ChatSummaryRepository';

export const SearchChatSummariesTool = {
  name: 'search_chat_summaries',
  definition: {
    name: 'search_chat_summaries',
    description: '翻看你们聊过些什么的摘要，既有一段段的一级摘要，也有整理后的二级摘要。默认看当前对话，也可以换成别的会话；可以按讨论时间和关键词挑，关键词任一命中即可。还没翻完就把 nextOffset 传回 offset。',
    parameters: { type: 'object', properties: {
      conversationId: { type: 'string', description: '来源会话 ID；省略表示当前对话，只能是自己的单聊和仍参加的群' },
      from: { type: 'string', description: '讨论范围的开始时间，ISO 8601，建议带时区；手动记录按保存时间算' },
      to: { type: 'string', description: '讨论范围的结束时间，ISO 8601，建议带时区；手动记录按保存时间算' },
      keywords: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', minLength: 1 }, description: '摘要里会出现的词，任一命中即可' },
      offset: { type: 'integer', minimum: 0, description: '翻页偏移；首次省略，之后传回 nextOffset' },
    }, required: [], additionalProperties: false },
  },
  async execute(input: ChatSummarySearchInput, context: AgentToolExecutionContext): Promise<AgentToolExecutionResult<ChatSummarySearchPage>> {
    throwIfAbortSignalAborted(context.abortSignal);
    try {
      const data = await searchChatSummaries(context.task.assistantId, { ...input,
        conversationId: input.conversationId ?? context.task.sessionId ?? undefined });
      return { status: 'success', data, modelContent: JSON.stringify(data) };
    } catch (error) {
      if (error instanceof ChatSummaryInputError) return { status: 'error', code: 'CHAT_SUMMARY_INPUT_ERROR', retryable: false, modelContent: error.message };
      throw error;
    }
  },
};
