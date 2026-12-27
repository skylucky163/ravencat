import { getChatMessageRuntimeDependencies } from '../../messages/application/ChatMessageRuntime';
import type { AssistantTurnCommitPort } from './AssistantTurnCommit';
import type { AIReplyConfig, AIReplyRuntimeContext } from './ChatReplyTypes';
import { processAIReply } from './ProcessAIReply';

/** 邮件与时刻复用完整模型回合，只有发起业务能提交正文，聊天时间线不产生消息。 */
export async function generateReplyBody(input: {
  sessionId: string;
  aiConfig: AIReplyConfig;
  currentInput: string;
  runId: string;
  signal: AbortSignal;
  executionDeadlineAt: number;
}, context: Pick<AIReplyRuntimeContext, 'triggerSource' | 'triggerReason' | 'toolAllowlist' | 'mail'>): Promise<string> {
  let body = '';
  const requireTimelineCommit = async () => { throw new Error('正文生成只接收完整回合'); };
  const persistence: AssistantTurnCommitPort = {
    persistsIntermediates: false,
    timelineSink: {},
    persistCompletedAssistantReply: requireTimelineCommit,
    persistAssistantPrelude: requireTimelineCommit,
    async commitAgentTimeline({ items }) {
      body = items.filter(({ message }) => message.senderType === 'assistant')
        .map(({ message }) => message.text).join('\n\n');
      // 没有 Chat 消息可供时间线替换，调用方拥有唯一的业务提交。
      return { outcome: 'empty_items', messages: [] };
    },
  };
  await processAIReply(input.sessionId, input.currentInput, input.aiConfig, 0,
    getChatMessageRuntimeDependencies().messages,
    {},
    {
      ...context,
      forceAppendUserText: true,
      supportsMultipleBubbles: false,
      abortSignal: input.signal,
      executionDeadlineAt: input.executionDeadlineAt,
      replyRunId: input.runId,
      correlationId: input.runId,
    },
    persistence);
  return body;
}
