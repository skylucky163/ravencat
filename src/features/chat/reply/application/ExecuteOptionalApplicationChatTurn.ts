import { getDirectChatBlockForSession } from '../../conversation/application/DirectChatBlocking';
import { isDirectChatBlocked } from '../../conversation/domain/DirectChatBlock';
import { getChatMessageRuntimeDependencies } from '../../messages/application/ChatMessageRuntime';
import { emitChatMessagesUpdated } from '../../messages/events/ChatEvents';
import type { ConversationTurnRun } from '../domain/ConversationTurn';
import type { ConversationTurnExecutionLimit } from '../domain/ConversationTurnRepository';
import { ChatReplyRunCancelledError } from './ChatReplyAbort';
import type { AIReplyConfig } from './ChatReplyTypes';
import { processAIReply } from './ProcessAIReply';
import { buildChatReplyDeclinePromptBlock } from './ReplyTaskPromptBlocks';
import { createSingleTransactionTurnCommit } from './SingleTransactionTurnCommit';

/** 在宿主持有的空闲会话回合中处理应用事件，沿用单聊上下文、工具和消息提交。 */
export async function executeOptionalApplicationChatTurn(input: {
  run: ConversationTurnRun;
  aiConfig: AIReplyConfig;
  eventText: string;
  source: string;
  reason: string;
  entityType: string;
  entityId: string;
  signal: AbortSignal;
  executionDeadlineAt: number;
  canCommit: NonNullable<ConversationTurnExecutionLimit['canCommit']>;
}): Promise<void> {
  const { run, aiConfig } = input;
  if (isDirectChatBlocked(await getDirectChatBlockForSession(run.sessionId))) return;
  const persistence = createSingleTransactionTurnCommit(run, aiConfig.id, undefined, input.canCommit);
  // 即时应用事件的输出由同一次提交裁决，授权校验前不展示未提交正文。
  persistence.timelineSink = {};
  await processAIReply(run.sessionId, input.eventText, aiConfig, 0,
    getChatMessageRuntimeDependencies().messages, { notifyUI: emitChatMessagesUpdated }, {
      inputSource: 'application',
      allowSilentReply: true,
      forceAppendUserText: true,
      memoryParticipation: 'read_only',
      triggerSource: 'chat',
      triggerReason: input.reason,
      relatedEntityType: input.entityType,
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
