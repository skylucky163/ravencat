import { databaseCoordinator, type DatabaseReadExecutor, type DatabaseTransactionExecutor } from '@platform/persistence';
import type { ChatFavoriteRepository } from '../domain/ChatFavoriteRepository';
import type { ChatFavorite, ChatFavoriteCategory, ChatFavoriteCursor, ChatFavoriteGroup, ChatFavoritePage, ChatFavoriteRef, ChatFavoriteSearch, ChatFavoriteSnapshot } from '../domain/ChatFavorite';
import { getChatFavoriteCategory } from '../domain/ChatFavorite';
import { isChatVoiceMessageMetadata } from '../../messages/domain/chatMessageMetadata';
import { isChatAttachmentSource, type StoredChatAttachment } from '../../messages/domain/ChatAttachment';

interface FavoriteRow { id: string; source_message_id: number; category: ChatFavoriteCategory; saved_at: string; snapshot_json: string;
  group_id?: string | null; group_count?: number; group_position?: number; group_summary?: number }
const PAGE_SIZE = 40;
const groupRows = `SELECT g.id || ':' || item.key AS id,
  json_extract(item.value, '$.sourceMessageId') AS source_message_id,
  json_extract(item.value, '$.category') AS category, g.saved_at,
  json_extract(item.value, '$.snapshot') AS snapshot_json,
  g.id AS group_id, json_array_length(g.items_json) AS group_count, CAST(item.key AS INTEGER) AS group_position
  FROM chat_favorite_groups g, json_each(g.items_json) item`;
const originalRun = `COALESCE((SELECT id FROM chat_reply_version_sets WHERE session_id = ? AND current_run_id = ?), ?)`;
function isAttachment(value: unknown): value is StoredChatAttachment {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === 'string' && typeof item.fileName === 'string'
    && (item.unavailable === true || (typeof item.mediaAssetId === 'string' && item.mediaAssetId.length > 0))
    && (item.type === 'image' || item.type === 'file')
    && isChatAttachmentSource(item.source)
    && ['thumbnailMediaAssetId', 'mimeType', 'parsedText', 'previewText'].every(key => item[key] == null || typeof item[key] === 'string')
    && ['width', 'height', 'fileSize'].every(key => item[key] == null || (typeof item[key] === 'number' && Number.isFinite(item[key])));
}
/** SQLite 是输入边界；有效 JSON 约束不保证快照形状，校验后内部页面只消费类型契约。 */
function parseSnapshot(json: string): ChatFavoriteSnapshot {
  const value: unknown = JSON.parse(json);
  if (!value || typeof value !== 'object') throw new Error('收藏记录损坏');
  const snapshot = value as Record<string, unknown>;
  if (!['sourceName', 'authorName', 'messageCreatedAt', 'text'].every(key => typeof snapshot[key] === 'string')
    || !['sourceAssistantId', 'sourceGroupId', 'authorAgentId'].every(key => snapshot[key] === null || typeof snapshot[key] === 'string')
    || (snapshot.authorKind !== 'user' && snapshot.authorKind !== 'assistant')
    || (snapshot.replyToText !== null && typeof snapshot.replyToText !== 'string')
    || (snapshot.reasoningText !== undefined && typeof snapshot.reasoningText !== 'string')
    || !Array.isArray(snapshot.attachments) || !snapshot.attachments.every(isAttachment)
    || (snapshot.voice !== null && !isChatVoiceMessageMetadata({ kind: 'voice', voice: snapshot.voice }))) {
    throw new Error('收藏记录损坏');
  }
  return snapshot as unknown as ChatFavoriteSnapshot;
}
function map(row: FavoriteRow): ChatFavorite {
  const snapshot = parseSnapshot(row.snapshot_json);
  if (getChatFavoriteCategory(snapshot) !== row.category) throw new Error('收藏分类与内容不一致');
  return { id: row.id, sourceMessageId: row.source_message_id, category: row.category,
    savedAt: row.saved_at, snapshot, ...(row.group_id ? { group: {
      id: row.group_id, count: row.group_count!, position: row.group_position!, summary: row.group_summary === 1,
    } } : {}) };
}

async function retainSnapshotMedia(transaction: DatabaseTransactionExecutor, snapshots: readonly ChatFavoriteSnapshot[]) {
  const ids = [...new Set(snapshots.flatMap(snapshot => [
    snapshot.voice?.mediaAssetId,
    ...snapshot.attachments.flatMap(attachment => [attachment.mediaAssetId, attachment.thumbnailMediaAssetId]),
  ]).filter((id): id is string => Boolean(id)))];
  if (!ids.length) return;
  const assets = await transaction.getFirstAsync<{ count: number }>(
    'SELECT COUNT(*) AS count FROM media_assets WHERE id IN (SELECT value FROM json_each(?))', [JSON.stringify(ids)]);
  if (assets!.count !== ids.length) throw new Error('消息附件已不可用，无法收藏');
}
export class SQLiteChatFavoriteRepository implements ChatFavoriteRepository {
  private readonly database = databaseCoordinator.openTaskExecutor({ name: 'chat.favorites', feature: 'chat', priority: 'interactive' });
  async getBySourceInTransaction(transaction: DatabaseTransactionExecutor, messageId: number): Promise<ChatFavorite | null> {
    const row = await transaction.getFirstAsync<FavoriteRow>('SELECT * FROM chat_favorites WHERE source_message_id = ?', [messageId]);
    return row ? map(row) : null;
  }
  async listRefsBySources(messageIds: readonly number[]): Promise<ChatFavoriteRef[]> {
    const ids = [...new Set(messageIds)];
    if (ids.length === 0) return [];
    return this.database.getAllAsync<ChatFavoriteRef>(
      'SELECT id, source_message_id AS sourceMessageId FROM chat_favorites WHERE source_message_id IN (SELECT value FROM json_each(?))',
      [JSON.stringify(ids)],
    );
  }
  async createInTransaction(transaction: DatabaseTransactionExecutor, favorite: ChatFavorite): Promise<void> {
    // 收藏的媒体引用与快照同事务成立；已释放的资产不能被重新引用。
    await retainSnapshotMedia(transaction, [favorite.snapshot]);
    await transaction.runAsync('INSERT INTO chat_favorites (id, source_message_id, category, saved_at, snapshot_json) VALUES (?, ?, ?, ?, ?)',
      [favorite.id, favorite.sourceMessageId, favorite.category, favorite.savedAt, JSON.stringify(favorite.snapshot)]);
  }
  async getGroupId(db: DatabaseReadExecutor, sessionId: string, runId: string): Promise<string | null> {
    const row = await db.getFirstAsync<{ id: string }>(`SELECT id FROM chat_favorite_groups WHERE session_id = ? AND reply_run_id = ${originalRun}`,
      [sessionId, sessionId, runId, runId]);
    return row?.id ?? null;
  }
  async createGroupInTransaction(transaction: DatabaseTransactionExecutor, group: ChatFavoriteGroup): Promise<void> {
    await retainSnapshotMedia(transaction, group.items.map(item => item.snapshot));
    await transaction.runAsync(`INSERT INTO chat_favorite_groups (id, session_id, reply_run_id, saved_at, items_json)
      VALUES (?, ?, ${originalRun}, ?, ?)`, [group.id, group.sessionId, group.sessionId, group.runId, group.runId, group.savedAt, JSON.stringify(group.items)]);
  }
  async readGroup(groupId: string): Promise<ChatFavorite[]> {
    const rows = await this.database.getAllAsync<FavoriteRow>(`${groupRows} WHERE g.id = ? ORDER BY CAST(item.key AS INTEGER)`, [groupId]);
    return rows.map(map);
  }
  async list(category: ChatFavoriteCategory | null, cursor: ChatFavoriteCursor | null, search: ChatFavoriteSearch | null): Promise<ChatFavoritePage> {
    const clauses: string[] = [`NOT EXISTS (SELECT 1 FROM ai_assistants a
      WHERE a.id = json_extract(snapshot_json, '$.sourceAssistantId') AND a.deleted_at IS NOT NULL)`];
    const params: (string | number)[] = [];
    if (category) { clauses.push('category = ?'); params.push(category); }
    if (search) {
      // 仅搜索业务文字，不扫描媒体 ID、文件路径或图片元数据；instr 将 % 和 _ 作为普通字符。
      clauses.push(`(
        instr(lower(json_extract(snapshot_json, '$.sourceName')), ?) > 0
        OR instr(lower(json_extract(snapshot_json, '$.authorName')), ?) > 0
        OR json_extract(snapshot_json, '$.sourceAssistantId') IN (SELECT value FROM json_each(?))
        OR json_extract(snapshot_json, '$.sourceGroupId') IN (SELECT value FROM json_each(?))
        OR json_extract(snapshot_json, '$.authorAgentId') IN (SELECT value FROM json_each(?))
        OR (? = 1 AND json_extract(snapshot_json, '$.authorKind') = 'user')
        OR (category <> 'image' AND (
          instr(lower(json_extract(snapshot_json, '$.text')), ?) > 0
          OR instr(lower(json_extract(snapshot_json, '$.replyToText')), ?) > 0
          OR instr(lower(json_extract(snapshot_json, '$.reasoningText')), ?) > 0
          OR EXISTS (SELECT 1 FROM json_each(snapshot_json, '$.attachments') AS attachment
            WHERE json_extract(attachment.value, '$.type') = 'file' AND (
              instr(lower(json_extract(attachment.value, '$.fileName')), ?) > 0
              OR instr(lower(json_extract(attachment.value, '$.parsedText')), ?) > 0
            ))
        ))
      )`);
      params.push(search.text, search.text, JSON.stringify(search.sourceAssistantIds), JSON.stringify(search.sourceGroupIds),
        JSON.stringify(search.authorAgentIds), Number(search.includeUserAuthor), search.text, search.text, search.text, search.text, search.text);
    }
    if (cursor) {
      clauses.push('(saved_at, COALESCE(group_id, id), -COALESCE(group_position, 0)) < (?, ?, ?)');
      params.push(cursor.savedAt, cursor.id, -(cursor.position ?? 0));
    }
    const grouped = !search && !category;
    const rows = await this.database.getAllAsync<FavoriteRow>(`WITH group_items AS (${groupRows}${grouped ? ' WHERE item.key = 0' : ''}),
      favorites AS (SELECT id, source_message_id, category, saved_at, snapshot_json, NULL AS group_id,
          NULL AS group_count, NULL AS group_position, 0 AS group_summary FROM chat_favorites
        UNION ALL SELECT *, ${grouped ? 1 : 0} FROM group_items)
      SELECT * FROM favorites WHERE ${clauses.join(' AND ')}
      ORDER BY saved_at DESC, COALESCE(group_id, id) DESC, COALESCE(group_position, 0) ASC LIMIT ?`, [...params, PAGE_SIZE + 1]);
    const items = rows.slice(0, PAGE_SIZE).map(map);
    const last = items[items.length - 1];
    return { items, nextCursor: rows.length > PAGE_SIZE ? { savedAt: last.savedAt, id: last.group?.id ?? last.id,
      ...(last.group ? { position: last.group.position } : {}) } : null };
  }
  async removeInTransaction(transaction: DatabaseTransactionExecutor, id: string): Promise<string[]> {
    const assets = await transaction.getAllAsync<{ asset_id: string }>(`SELECT DISTINCT CAST(tree.value AS TEXT) AS asset_id
      FROM chat_favorites, json_tree(chat_favorites.snapshot_json) AS tree
      WHERE chat_favorites.id = ? AND tree.type = 'text' AND tree.key IN ('mediaAssetId', 'thumbnailMediaAssetId')`, [id]);
    await transaction.runAsync('DELETE FROM chat_favorites WHERE id = ?', [id]);
    return assets.map(asset => asset.asset_id);
  }
  async removeGroupInTransaction(transaction: DatabaseTransactionExecutor, groupId: string): Promise<string[]> {
    const assets = await transaction.getAllAsync<{ asset_id: string }>(`SELECT DISTINCT CAST(tree.value AS TEXT) AS asset_id
      FROM chat_favorite_groups g, json_tree(g.items_json) AS tree
      WHERE g.id = ? AND tree.type = 'text' AND tree.key IN ('mediaAssetId', 'thumbnailMediaAssetId')`, [groupId]);
    await transaction.runAsync('DELETE FROM chat_favorite_groups WHERE id = ?', [groupId]);
    return assets.map(asset => asset.asset_id);
  }
}
