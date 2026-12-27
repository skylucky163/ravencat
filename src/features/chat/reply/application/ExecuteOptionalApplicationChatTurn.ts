import { MAIL_TOOL_NAMES } from '@shared/aiTools/mailToolNames';
import { SetDirectChatBlockTool } from '../../conversation/application/SetDirectChatBlockTool';
import { getDirectChatBlockForSession } from '../../conversation/application/DirectChatBlocking';
import { describeDirectChatBlockForAssistant, isDirectChatBlocked, type DirectChatBlock } from '../../conversation/domain/DirectChatBlock';
import { getChatMessageRuntimeDependencies } from '../../messages/application/ChatMessageRuntime';
import { emitChatMessagesUpdated } from '../../messages/events/ChatEvents';
import type { ConversationTurnRun } from '../domain/ConversationTurn';
import type { ConversationTurnExecutionLimit } from '../domain/ConversationTurnRepository';
import { ChatReplyRunCancelledError } from './ChatReplyAbort';
import type { AIReplyConfig } from './ChatReplyTypes';
import { processAIReply } from './ProcessAIReply';
import { buildChatReplyDeclinePromptBlock } from './ReplyTaskPromptBlocks';
import { createSingleTransactionTurnCommit } from './SingleTransactionTurnCommit';

function blockReactionContext(block: DirectChatBlock) {
  const userBlocked = block.userAt !== null;
  const assistantBlocked = block.assistantAt !== null;
  const event = {
    eventText: userBlocked ? '用户刚刚拉黑了你。' : '用户刚刚解除了对你的拉黑。',
    reason: userBlocked ? 'user_blocked' : 'user_unblocked',
    entityType: 'directChatBlockChanged',
  };
  if (!userBlocked && !assistantBlocked) {
    return { ...event, privateChatBlockNotice: '当前双方私聊已恢复，你可以结合之前的对话回应，也可以保持沉默。' };
  }
  return {
    ...event,
    privateChatBlockNotice: [
      describeDirectChatBlockForAssistant(block),
      '本次不能发送私聊消息，最终正文请按保持沉默的格式输出。',
      ...(userBlocked ? ['只有用户能解除这次拉黑。你可以保持沉默，也可以在邮箱工具可用时给用户即时寄一封站内邮件请求解除，不可定时。'] : []),
      ...(assistantBlocked ? ['你可以解除自己设下的拉黑。'] : []),
    ].join(''),
    toolAllowlist: [
      ...(userBlocked ? MAIL_TOOL_NAMES : []),
      ...(assistantBlocked ? [SetDirectChatBlockTool.name] : []),
    ],
  };
}

/** 在宿主持有的空闲会话回合中处理应用事件，沿用单聊上下文、工具和消息提交。 */
export async function executeOptionalApplicationChatTurn(input: {
  run: ConversationTurnRun;
  aiConfig: AIReplyConfig;
  entityId: string;
  signal: AbortSignal;
  executionDeadlineAt: number;
} & ({
  source: 'together_listening';
  eventText: string;
  reason: string;
  entityType: string;
  canCommit: NonNullable<ConversationTurnExecutionLimit['canCommit']>;
} | { source: 'direct_block' })): Promise<void> {
  const { run, aiConfig } = input;
  const block = await getDirectChatBlockForSession(run.sessionId);
  const blocked = isDirectChatBlocked(block);
  if (blocked && input.source !== 'direct_block') return;
  const { eventText, reason, entityType, ...context } = input.source === 'direct_block'
    ? blockReactionContext(block)
    : { eventText: input.eventText, reason: input.reason, entityType: input.entityType };
  const persistence = createSingleTransactionTurnCommit(run, undefined,
    input.source === 'together_listening' ? input.canCommit : undefined);
  if (blocked) {
    // 工具授权只允许邮件和解除自身拉黑。即使模型输出了前言或普通正文也不能穿透私聊屏蔽。
    const commit = persistence.commitAgentTimeline!;
    persistence.commitAgentTimeline = params => commit({
      ...params, items: params.items.filter(item => item.message.senderType !== 'assistant'),
    });
  }
  // 即时应用事件的输出由同一次提交裁决，授权校验前不展示未提交正文。
  persistence.timelineSink = {};
  await processAIReply(run.sessionId, eventText, aiConfig, 0,
    getChatMessageRuntimeDependencies().messages, { notifyUI: emitChatMessagesUpdated }, {
      inputSource: 'application',
      allowSilentReply: true,
      forceAppendUserText: true,
      memoryParticipation: 'read_only',
      triggerSource: 'chat',
      triggerReason: reason,
      relatedEntityType: entityType,
      ...context,
      relatedEntityId: input.entityId,
      deliveryKind: 'passive',
      deliveryTriggerSource: input.source,
      deliveryTiming: 'immediate',
      replyRunId: run.runId,
      correlationId: run.runId,
      abortSignal: input.signal,
      executionDeadlineAt: input.executionDeadlineAt,
      promptBlocks: [buildChatReplyDeclinePromptBlock()],
    }, persistence);
  if (persistence.turnCommitOutcome?.() === 'fence_failed') throw new ChatReplyRunCancelledError('superseded');
}
