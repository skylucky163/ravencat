import { databaseCoordinator } from '@platform/persistence';
import { getChatMessageRuntimeDependencies } from '../../messages/application/ChatMessageRuntime';
import { emitChatMessagesUpdated, emitChatRegenerationChanged, emitChatTurnExecutionChanged } from '../../messages/events/ChatEvents';
import { directChatBlockTip, type DirectChatBlock } from '../domain/DirectChatBlock';
import { getChatConversationRuntimeDependencies } from './ChatConversationRuntime';

const directChatBlockListeners = new Set<(assistantId: string) => void>();

export function subscribeDirectChatBlockChanged(listener: (assistantId: string) => void): () => void {
  directChatBlockListeners.add(listener);
  return () => {
    directChatBlockListeners.delete(listener);
  };
}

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
  const { messages, turns, turnCancellation, turnPresentation, requestBlockReaction } = getChatMessageRuntimeDependencies();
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
        const invalidated = await turns.invalidateForBlockChangeInTransaction(transaction, session.id, blocked);
        const text = directChatBlockTip(actor, blocked);
        const event = await messages.commitMessageInTransaction(transaction, {
          message: {
            sessionId: session.id, text, senderType: 'system', isMe: false, isRead: true,
            createdAt: timestamp, time: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
            metadataJson: JSON.stringify({ type: 'directChatBlockChanged', blockActor: actor, blocked }),
          },
          previewText: text,
        });
        return { changed: true as const, block, sessionId: session.id, messageId: event.id, invalidated };
      },
    );
    if (!result.changed) return result;
    changed = true;
    const { sessionId } = result;
    emitChatMessagesUpdated(sessionId);
    emitChatTurnExecutionChanged(sessionId);
    for (const listener of directChatBlockListeners) {
      try {
        listener(assistantId);
      } catch (error) {
        console.warn('[DirectChatBlocking] 拉黑变更监听执行失败', error);
      }
    }
    // 工具也能修改关系，只通知宿主取消失效句柄，不等待当前模型结束。
    if (result.invalidated) {
      void turnCancellation.onCommitted(sessionId)
        .catch(error => console.warn('[DirectChatBlocking] 取消失效执行失败', error));
    }
    if (actor === 'user') {
      // 关系已经提交，宿主不可用不影响设置结果。
      void requestBlockReaction(assistantId, result.messageId).then(accepted => {
        if (!accepted) console.warn('[DirectChatBlocking] 应用宿主未接受关系回应');
      }).catch(error => console.warn('[DirectChatBlocking] 请求关系回应失败', error));
    }
    if (blocked) {
      emitChatRegenerationChanged(sessionId);
      await turnPresentation.interrupt(sessionId)
        .catch(error => console.warn('[DirectChatBlocking] 拉黑后关闭展示失败', error));
    }
    return { changed, block: result.block };
  } finally {
    await release?.(changed);
  }
}
