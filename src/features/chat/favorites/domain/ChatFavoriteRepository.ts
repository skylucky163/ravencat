import type { DatabaseReadExecutor, DatabaseTransactionExecutor } from '@platform/persistence';
import type { ChatFavorite, ChatFavoriteCategory, ChatFavoriteCursor, ChatFavoriteGroup, ChatFavoritePage, ChatFavoriteRef, ChatFavoriteSearch } from './ChatFavorite';

export interface ChatFavoriteRepository {
  getBySourceInTransaction(transaction: DatabaseTransactionExecutor, messageId: number): Promise<ChatFavorite | null>;
  /** 列表页一次性判断多行收藏状态，避免逐行查询。 */
  listRefsBySources(messageIds: readonly number[]): Promise<ChatFavoriteRef[]>;
  createInTransaction(transaction: DatabaseTransactionExecutor, favorite: ChatFavorite): Promise<void>;
  getGroupId(db: DatabaseReadExecutor, sessionId: string, runId: string): Promise<string | null>;
  createGroupInTransaction(transaction: DatabaseTransactionExecutor, group: ChatFavoriteGroup): Promise<void>;
  readGroup(groupId: string): Promise<ChatFavorite[]>;
  removeGroupInTransaction(transaction: DatabaseTransactionExecutor, groupId: string): Promise<string[]>;
  list(category: ChatFavoriteCategory | null, cursor: ChatFavoriteCursor | null, search: ChatFavoriteSearch | null): Promise<ChatFavoritePage>;
  removeInTransaction(transaction: DatabaseTransactionExecutor, id: string): Promise<string[]>;
}
