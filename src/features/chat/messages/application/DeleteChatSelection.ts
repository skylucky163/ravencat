/** 整批选择在一个事务内展开、删除并修复预览；媒体与宿主副作用留在 commit 后。 */
import { databaseCoordinator } from '@platform/persistence';
import { releaseMediaAssetCandidates } from '@features/media';
import { getChatMessageRuntimeDependencies } from './ChatMessageRuntime';
import { getChatGroupRuntimeDependencies } from '../../group/application/ChatGroupRuntime';
import { canSelectChatMessage, getChatSelectionKey, MAX_CHAT_SELECTION_UNITS } from '../domain/ChatMessageSelection';
import { buildSessionPreviewTextFromMessage } from '../domain/chatMessageMetadata';
import { emitChatMessagesDeleted, emitChatTurnExecutionChanged } from '../events/ChatEvents';
import { clearAgentTransientTimelineRun } from './AgentTransientTimeline';
import { reloadTurnDisplayHistory } from '../../reply/application/ChatTurnPresentationRuntime';

export async function deleteChatSelection(sessionId: string, anchorMessageIds: readonly number[]): Promise<readonly number[]> {
  if (anchorMessageIds.length === 0 || anchorMessageIds.length > MAX_CHAT_SELECTION_UNITS) {
    throw new Error(`请选择 1 至 ${MAX_CHAT_SELECTION_UNITS} 条消息`);
  }
  return deleteChatMessages(sessionId, anchorMessageIds, null);
}

export function deleteChatReplyTurn(sessionId: string, runId: string): Promise<readonly number[]> {
  return deleteChatMessages(sessionId, [], runId);
}

async function deleteChatMessages(sessionId: string, anchorMessageIds: readonly number[], runId: string | null) {
  const dependencies = getChatMessageRuntimeDependencies();
  const database = databaseCoordinator.openTaskExecutor({ name: 'chat.deleteSelection', feature: 'chat', priority: 'interactive' });
  const result = await database.withExclusiveTransactionAsync(async (transaction) => {
    const keys = new Set<string>(runId ? [`run:${runId}`] : []);
    const ids = new Set<number>();
    for (const anchorId of anchorMessageIds) {
      const anchor = await dependencies.messages.getMessageByIdInTransaction(transaction, anchorId);
      if (!anchor) continue;
      if (anchor.sessionId !== sessionId || !canSelectChatMessage(anchor)) throw new Error('所选消息已变化，请重新选择');
      const key = getChatSelectionKey(anchor);
      keys.add(key);
    }
    if (runId) {
      if (await getChatGroupRuntimeDependencies().groups.isSpeechTaskRunCurrentInTransaction(transaction, runId)) {
        throw new Error('请先结束本轮回复，再删除整轮记录');
      }
      await dependencies.messages.deleteTurnPresentationInTransaction(transaction, sessionId, runId);
    }
    for (const key of keys) {
      const messages = await dependencies.messages.getMessagesInSelectionUnitInTransaction(transaction, sessionId, key);
      for (const message of messages) ids.add(message.id);
    }
    const deleted = await dependencies.messages.deleteMessagesWithMediaCandidatesInTransaction(transaction, [...ids]);
    if (deleted.deletedMessageIds.length === 0) return deleted;
    const latest = await dependencies.messages.getLatestPreviewMessageInTransaction(transaction, sessionId);
    const preview = latest ? buildSessionPreviewTextFromMessage(latest) : '';
    const time = latest?.createdAt ?? null;
    await dependencies.messages.updateSessionPreviewInTransaction(transaction, sessionId, preview, time);
    await getChatGroupRuntimeDependencies().groups.updatePreviewInTransaction(transaction, sessionId, latest?.id ?? null, preview, time);
    return deleted;
  });
  if (runId) {
    // 先失效可能读到了旧片段的历史查询，再移除当前窗口内的投影。
    void reloadTurnDisplayHistory(sessionId).catch(error => console.error('[Chat] 整轮删除后刷新展示历史失败', error));
    clearAgentTransientTimelineRun(runId, sessionId);
  }
  if (result.deletedMessageIds.length > 0) {
    await dependencies.regeneration?.onInvalidated(sessionId);
    emitChatTurnExecutionChanged(sessionId);
    emitChatMessagesDeleted(sessionId, result.deletedMessageIds);
    await releaseMediaAssetCandidates(result.mediaAssetCandidates);
  }
  return result.deletedMessageIds;
}
