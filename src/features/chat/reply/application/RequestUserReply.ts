/** 召唤只持久化回复授权并交给既有 Android 宿主，不创建占位消息。 */
import { getChatMessageRuntimeDependencies, type AfterInputCommit } from '../../messages/application/ChatMessageRuntime';
import { emitChatTurnExecutionChanged } from '../../messages/events/ChatEvents';

export async function requestUserReply(sessionId: string): Promise<boolean> {
  const runtime = getChatMessageRuntimeDependencies();
  const observe = runtime.userReplyRequest.onPendingInputInTransaction;
  let afterCommit: AfterInputCommit;
  const requested = await runtime.turns.requestUserReply(sessionId, observe && (async (...args) => {
    afterCommit = await observe(...args);
  }));
  if (!requested) return false;
  emitChatTurnExecutionChanged(sessionId);
  await afterCommit?.();
  if (!await runtime.userReplyRequest.onRequested(sessionId)) throw new Error('召唤请求暂未被执行宿主接收，请稍后重试。');
  return true;
}
