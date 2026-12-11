import { databaseCoordinator, type DatabaseReadExecutor } from '@platform/persistence';
import { getChatMessageRuntimeDependencies } from './ChatMessageRuntime';
import { sortChatTimelineMessages } from '../domain/ChatTimelineOrdering';

export async function readChatReplyTurnInSnapshot(db: DatabaseReadExecutor, sessionId: string, runId: string) {
  const messages = await getChatMessageRuntimeDependencies().messages.getMessagesInSelectionUnitInTransaction(db, sessionId, `run:${runId}`);
  return sortChatTimelineMessages(messages);
}

export function readChatReplyTurn(sessionId: string, runId: string) {
  return databaseCoordinator.read({ name: 'chat.reply-turn', feature: 'chat', priority: 'interactive' },
    db => readChatReplyTurnInSnapshot(db, sessionId, runId));
}
