import { databaseCoordinator } from '@platform/persistence';
import { getChatMessageRuntimeDependencies } from '../../messages/application/ChatMessageRuntime';
import { emitChatMessagesUpdated, emitChatRegenerationChanged, emitChatTurnExecutionChanged } from '../../messages/events/ChatEvents';
import { directChatBlockTip, type DirectChatBlock } from '../domain/DirectChatBlock';
import { getChatConversationRuntimeDependencies } from './ChatConversationRuntime';

export async function getDirectChatBlock(assistantId: string): Promise<DirectChatBlock> {
  const session = await getChatConversationRuntimeDependencies().sessions.getCanonicalConversation(assistantId);
  return session?.block ?? { userAt: null, assistantAt: null };
}

export async function getDirectChatBlockForSession(sessionId: string): Promise<DirectChatBlock> {
  const session = await getChatConversationRuntimeDependencies().sessions.getSession(sessionId);
  if (!session) throw new Error('私聊会话不存在');
  return session.block;
}

export async function setDirectChatBlock(
  assistantId: string,
  actor: 'user' | 'assistant',
  blocked: boolean,
): Promise<{ changed: boolean; block: DirectChatBlock }> {
  const { sessions } = getChatConversationRuntimeDependencies();
  const { messages, turns, turnCancellation, turnPresentation } = getChatMessageRuntimeDependencies();
  const existing = await sessions.getCanonicalConversation(assistantId);
  if (!existing && !blocked) return { changed: false, block: { userAt: null, assistantAt: null } };
  const release = blocked && existing ? await turnPresentation.freeze(existing.id) : null;
  let changed = false;
  try {
    const result = await databaseCoordinator.transaction(
      { name: 'chat.set-direct-block', feature: 'chat', priority: 'interactive' },
      async transaction => {
        const now = new Date();
        const timestamp = now.toISOString();
        const session = await sessions.resolveCanonicalConversationInTransaction(transaction, assistantId, now);
        if (!await sessions.setBlockInTransaction(transaction, session.id, actor, blocked, timestamp)) {
          return { changed: false as const, block: session.block };
        }
        // 回执携带事务裁决及同一时刻的双向状态，避免提交后重读误认另一笔变更。
        const block = { ...session.block, [actor === 'user' ? 'userAt' : 'assistantAt']: blocked ? timestamp : null };
        if (blocked) await turns.suspendDirectReplyForBlockInTransaction(transaction, session.id);
        const text = directChatBlockTip(actor, blocked);
        await messages.commitMessageInTransaction(transaction, {
          message: {
            sessionId: session.id, text, senderType: 'system', isMe: false, isRead: true,
            createdAt: timestamp, time: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
            metadataJson: JSON.stringify({ type: 'directChatBlockChanged', blockActor: actor, blocked }),
          },
          previewText: text,
        });
        return { changed: true as const, block, sessionId: session.id };
      },
    );
    if (!result.changed) return result;
    changed = true;
    const { sessionId } = result;
    emitChatMessagesUpdated(sessionId);
    emitChatTurnExecutionChanged(sessionId);
    if (blocked) {
      emitChatRegenerationChanged(sessionId);
      // 工具可以在本轮设下拉黑，不能等自己结束后才返回工具回执。
      void turnCancellation.onCommitted(sessionId)
        .catch(error => console.warn('[DirectChatBlocking] 拉黑后取消执行失败', error));
      await turnPresentation.interrupt(sessionId)
        .catch(error => console.warn('[DirectChatBlocking] 拉黑后关闭展示失败', error));
    }
    return { changed, block: result.block };
  } finally {
    await release?.(changed);
  }
}
