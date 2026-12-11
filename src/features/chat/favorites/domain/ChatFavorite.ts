import type { StoredChatAttachment } from '../../messages/domain/ChatAttachment';
import type { ChatVoiceMessageMetadata } from '../../messages/domain/chatMessageMetadata';

export type ChatFavoriteCategory = 'text' | 'audio' | 'image' | 'file';
export interface ChatFavoriteSnapshot {
  sourceAssistantId: string | null;
  sourceGroupId: string | null;
  authorAgentId: string | null;
  sourceName: string;
  authorName: string;
  authorKind: 'user' | 'assistant';
  messageCreatedAt: string;
  text: string;
  /** 仅文字收藏保存同一逻辑消息的思维链；旧收藏没有此快照字段。 */
  reasoningText?: string;
  replyToText: string | null;
  attachments: StoredChatAttachment[];
  voice: ChatVoiceMessageMetadata['voice'] | null;
}
export interface ChatFavorite {
  id: string;
  sourceMessageId: number;
  category: ChatFavoriteCategory;
  savedAt: string;
  snapshot: ChatFavoriteSnapshot;
  group?: { id: string; count: number; position: number; summary: boolean };
}
export interface ChatFavoriteGroup {
  id: string;
  sessionId: string;
  runId: string;
  savedAt: string;
  items: Pick<ChatFavorite, 'sourceMessageId' | 'category' | 'snapshot'>[];
}
/** 列表批量判断展示状态所需的最小身份；正文快照不参与。 */
export interface ChatFavoriteRef {
  id: string;
  sourceMessageId: number;
}
export interface ChatFavoriteCursor { savedAt: string; id: string; position?: number }
export interface ChatFavoritePage { items: ChatFavorite[]; nextCursor: ChatFavoriteCursor | null }
export interface ChatFavoriteListItem extends ChatFavorite { sourceName: string; authorName: string }
export interface ChatFavoriteSearch {
  text: string;
  sourceAssistantIds: string[];
  sourceGroupIds: string[];
  authorAgentIds: string[];
  includeUserAuthor: boolean;
}

export function getChatFavoriteCategory(snapshot: ChatFavoriteSnapshot): ChatFavoriteCategory {
  return snapshot.voice ? 'audio' : snapshot.attachments.some(item => item.type === 'file') ? 'file' : snapshot.attachments.length ? 'image' : 'text';
}
