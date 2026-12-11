import type { PromptPackRuntimeContext } from '@shared/prompt';
import { READ_IN_APP_MAIL_TOOL, SEARCH_IN_APP_MAIL_TOOL } from '@shared/aiTools/mailToolNames';
import { getChatMessageRuntimeDependencies } from '../../messages/application/ChatMessageRuntime';
import { SetDirectChatBlockTool } from '../../conversation/application/SetDirectChatBlockTool';
import type { AssistantTurnCommitPort } from './AssistantTurnCommit';
import type { AIReplyConfig } from './ChatReplyTypes';
import { processAIReply } from './ProcessAIReply';

/** 邮件复用聊天的请求准备与模型执行，正文由调用方作为一封回信提交。 */
export async function runMailChatTurn(input: {
  sessionId: string;
  aiConfig: AIReplyConfig;
  currentInput: string;
  mail: NonNullable<PromptPackRuntimeContext['mail']>;
  runId: string;
  signal: AbortSignal;
  executionDeadlineAt: number;
}): Promise<{ body: string; deliverImmediately: boolean }> {
  let body = '';
  let deliverImmediately = false;
  const requireTimelineCommit = async () => { throw new Error('邮件回复只接收完整回合'); };
  const persistence: AssistantTurnCommitPort = {
    persistsIntermediates: false,
    timelineSink: {},
    observeRunEvent(event) {
      // 状态变更已经实时生效，说明这次变更的回信也必须立即交付。
      if (event.type === 'tool_call_completed' && event.toolName === SetDirectChatBlockTool.name
        && event.outcome.status === 'success') deliverImmediately = true;
    },
    persistCompletedAssistantReply: requireTimelineCommit,
    persistAssistantPrelude: requireTimelineCommit,
    async commitAgentTimeline({ items }) {
      body = items.filter(({ message }) => message.senderType === 'assistant')
        .map(({ message }) => message.text).join('\n\n');
      // 没有 Chat 消息可供时间线替换，调用方拥有唯一的邮件提交。
      return { outcome: 'empty_items', messages: [] };
    },
  };
  await processAIReply(input.sessionId, input.currentInput, input.aiConfig, 0,
    getChatMessageRuntimeDependencies().messages,
    {},
    {
      triggerSource: 'mail',
      triggerReason: 'user_mail',
      forceAppendUserText: true,
      supportsMultipleBubbles: false,
      abortSignal: input.signal,
      executionDeadlineAt: input.executionDeadlineAt,
      replyRunId: input.runId,
      correlationId: input.runId,
      toolAllowlist: [SEARCH_IN_APP_MAIL_TOOL, READ_IN_APP_MAIL_TOOL,
        ...(input.mail.assistantBlockedUser ? [SetDirectChatBlockTool.name] : [])],
      mail: input.mail,
    },
    persistence);
  return { body, deliverImmediately };
}
