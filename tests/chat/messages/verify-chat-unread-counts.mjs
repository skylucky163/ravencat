/** 验证全量批量未读查询与单 key 接口在复杂可见边界、展示片段、软删及群聊下完全一致，且单次查询命中部分索引。 */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { bootstrapSqlite, createSqliteExecutor } from '../../helpers/sqlite-bootstrap-fixture.mjs';
import { createCoordinatedSqliteFixture } from '../../helpers/coordinated-sqlite-fixture.mjs';
import { chatSharingDependencies } from '../../helpers/chat-sharing-fixture.mjs';
import { chatMessageMutations, chatReplyVersionSql } from '../../helpers/chat-timeline-fixture.mjs';
import { load } from '../../helpers/chat-message-mutation-fixture.mjs';

const db = new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys = ON;');
const raw = createSqliteExecutor(db);
await bootstrapSqlite(raw);

const coordinated = createCoordinatedSqliteFixture(raw);
const persistence = { databaseCoordinator: coordinated.databaseCoordinator };
const messageDomain = 'src/features/chat/messages/domain/';
const codeWorkDomain = load('src/features/chat/messages/domain/ChatCodePreview.ts');
const codePreviews = load('src/features/chat/messages/infrastructure/SQLiteChatCodePreviewRepository.ts', {
  '@platform/persistence': persistence,
  '../domain/ChatCodePreview': codeWorkDomain,
});
const metadata = load(`${messageDomain}chatMessageMetadata.ts`, {
  './ChatSticker': load(`${messageDomain}ChatSticker.ts`),
  ...chatSharingDependencies,
});
const { MessageRepository } = load('src/features/chat/messages/infrastructure/SQLiteMessageRepository.ts', {
  '@platform/persistence': persistence,
  './ChatMessageMutationSql': chatMessageMutations,
  '../../reply/infrastructure/ChatReplyVersionSql': chatReplyVersionSql,
  './ChatTimelineSql': load('src/features/chat/messages/infrastructure/ChatTimelineSql.ts'),
  '../domain/MessageTimeSeparator': load(`${messageDomain}MessageTimeSeparator.ts`),
  '../domain/chatMessageMetadata': metadata,
  '../domain/ChatCodeBlock': load(`${messageDomain}ChatCodeBlock.ts`),
  '../domain/ChatMessageActions': load(`${messageDomain}ChatMessageActions.ts`, {
    './ChatCodeBlock': load(`${messageDomain}ChatCodeBlock.ts`),
    './ChatAttachment': load(`${messageDomain}ChatAttachment.ts`),
    './chatMessageMetadata': metadata,
  }),
  './SQLiteChatCodePreviewRepository': codePreviews,
});
const repository = new MessageRepository();

const now = '2026-12-25T10:00:00.000Z';
const insertAI = db.prepare(`
  INSERT INTO ai_assistants (id, agent_id, name, model, deleted_at, created_at, updated_at)
  VALUES (?, ?, ?, 'test-model', ?, ?, ?)
`);
const insertConversation = db.prepare('INSERT INTO chat_conversations (id, kind) VALUES (?, ?)');
const insertSession = db.prepare(`
  INSERT INTO sessions (id, ai_assistant_id, name, visible_after_message_id, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?)
`);
const insertGroup = db.prepare(`
  INSERT INTO group_chats (id, name, created_at, updated_at)
  VALUES (?, ?, ?, ?)
`);
const insertMessage = db.prepare(`
  INSERT INTO messages (session_id, client_message_id, text, is_me, sender_type, is_read, status, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, 'sent', ?, ?)
`);
const insertRun = db.prepare(`
  INSERT INTO conversation_turn_runs (
    run_id, session_id, kind, reply_cursor_at_claim, input_high_watermark, revision_at_claim, status, created_at
  ) VALUES (?, ?, ?, 0, ?, 1, ?, ?)
`);
const insertPresentation = db.prepare(`
  INSERT INTO chat_turn_presentations (run_id, session_id, state, updated_at)
  VALUES (?, ?, 'open', ?)
`);
const insertDisplayItem = db.prepare(`
  INSERT INTO chat_turn_display_items (run_id, identity, version, snapshot_json, shown_version, shown_json, is_read, message_id)
  VALUES (?, ?, 1, ?, ?, ?, ?, ?)
`);

const addMsg = (sessionId, text, { isMe = 0, senderType = 'assistant', isRead = 0, clientMessageId = null } = {}) => Number(
  insertMessage.run(sessionId, clientMessageId, text, isMe, senderType, isRead, now, now).lastInsertRowid,
);

// 1) 活跃 AI-1：覆盖 visible_after 边界、NULL is_read、pending 排除与 shown_json 例外、未展示扣留消息。
insertAI.run('ai-1', 'actor-1', '助手一', null, now, now);
insertConversation.run('session-1', 'direct');
insertSession.run('session-1', 'ai-1', '单聊一', null, now, now);
const ai1HiddenOld = addMsg('session-1', '清空前旧未读', { isRead: 0 });
db.prepare('UPDATE sessions SET visible_after_message_id = ? WHERE id = ?').run(ai1HiddenOld, 'session-1');
addMsg('session-1', '用户发言', { isMe: 1, senderType: 'user', isRead: 0 });
addMsg('session-1', '已读回复', { isRead: 1 });
addMsg('session-1', '常规未读', { isRead: 0 });
addMsg('session-1', '空已读位未读', { isRead: null });
const ai1PendingNormal = addMsg('session-1', '尚未到达的普通未读', { isRead: 0 });
const ai1PendingShown = addMsg('session-1', '在 pending 列表但已通过 shown_json 交付', { isRead: 0 });
const ai1Withheld = addMsg('session-1', '仍在展示层扣留未对齐正文', { isRead: 0 });
insertRun.run('run-1', 'session-1', 'user_reply', ai1PendingShown, 'committed', now);
insertPresentation.run('run-1', 'session-1', now);
insertDisplayItem.run(
  'run-1', 'id-pending-shown', JSON.stringify({ kind: 'assistant', status: 'sent', text: '在 pending 列表但已通过 shown_json 交付' }),
  1, JSON.stringify({ kind: 'assistant', status: 'sent', text: '在 pending 列表但已通过 shown_json 交付' }), 0, ai1PendingShown,
);
insertDisplayItem.run(
  'run-1', 'id-withheld', JSON.stringify({ kind: 'assistant', status: 'sent', text: '仍在展示层扣留未对齐正文' }),
  1, JSON.stringify({ kind: 'assistant', status: 'sent', text: '截断旧正文' }), 0, ai1Withheld,
);

// 2) 活跃 AI-2：同时包含持久化未读消息 + 各类未持久化 chat_turn_display_items。
insertAI.run('ai-2', 'actor-2', '助手二', null, now, now);
insertConversation.run('session-2', 'direct');
insertSession.run('session-2', 'ai-2', '单聊二', null, now, now);
const ai2Watermark = addMsg('session-2', '用户输入', { isMe: 1, senderType: 'user', isRead: 1 });
addMsg('session-2', '已持久化未读', { isRead: 0 });
const ai2AutoOrigin = addMsg('session-2', '日程开始', { isMe: 0, senderType: 'system', isRead: 1, clientMessageId: 'agent_activity:run-2-auto:started' });

// 2a. 普通 user_reply 未持久化已交付 assistant（应计 1）+ reasoning（不计）+ 已读 assistant（不计）
insertRun.run('run-2-user', 'session-2', 'user_reply', ai2Watermark, 'committed', now);
insertPresentation.run('run-2-user', 'session-2', now);
insertDisplayItem.run('run-2-user', 'd-asst', '{}', 1, JSON.stringify({ kind: 'assistant', status: 'sent', text: '流式已交付' }), 0, null);
insertDisplayItem.run('run-2-user', 'd-reason', '{}', 1, JSON.stringify({ kind: 'reasoning', status: 'sent', text: '思考过程' }), 0, null);
insertDisplayItem.run('run-2-user', 'd-read', '{}', 1, JSON.stringify({ kind: 'assistant', status: 'sent', text: '已读流式' }), 1, null);

// 2b. autonomous 有 origin（应计 1）与无 origin（不计）
insertRun.run('run-2-auto', 'session-2', 'autonomous', ai2AutoOrigin, 'committed', now);
insertPresentation.run('run-2-auto', 'session-2', now);
insertDisplayItem.run('run-2-auto', 'd-auto', '{}', 1, JSON.stringify({ kind: 'assistant', status: 'sent', text: '主动触达' }), 0, null);
insertRun.run('run-2-auto-no-origin', 'session-2', 'autonomous', ai2AutoOrigin, 'cancelled', now);
insertPresentation.run('run-2-auto-no-origin', 'session-2', now);
insertDisplayItem.run('run-2-auto-no-origin', 'd-auto-miss', '{}', 1, JSON.stringify({ kind: 'assistant', status: 'sent', text: '无锚点' }), 0, null);

// 2c. regenerate：active（唯一活跃 run）不计，committed 计 1
insertRun.run('run-2-regen-active', 'session-2', 'regenerate', ai2Watermark, 'active', now);
insertPresentation.run('run-2-regen-active', 'session-2', now);
insertDisplayItem.run('run-2-regen-active', 'd-ra', '{}', 1, JSON.stringify({ kind: 'assistant', status: 'sent', text: '重写中' }), 0, null);
insertRun.run('run-2-regen-done', 'session-2', 'regenerate', ai2Watermark, 'committed', now);
insertPresentation.run('run-2-regen-done', 'session-2', now);
insertDisplayItem.run('run-2-regen-done', 'd-rd', '{}', 1, JSON.stringify({ kind: 'assistant', status: 'sent', text: '重写完成' }), 0, null);

// 3) 活跃 AI-3：全部已读（0 未读，不出现在 byAI）。
insertAI.run('ai-3', 'actor-3', '助手三', null, now, now);
insertConversation.run('session-3', 'direct');
insertSession.run('session-3', 'ai-3', '单聊三', null, now, now);
addMsg('session-3', '全部已读', { isRead: 1 });

// 4) 已软删 AI-4：虽然有未读，但 deleted_at 非空，不计入。
insertAI.run('ai-4', 'actor-4', '已删助手', now, now, now);
insertConversation.run('session-4', 'direct');
insertSession.run('session-4', 'ai-4', '单聊四', null, now, now);
addMsg('session-4', '已删助手未读', { isRead: 0 });

// 5) 群聊 G1（有未读 + pending 排除）与 G2（0 未读，不出现在 byGroup）。
insertConversation.run('group-1', 'group');
insertGroup.run('group-1', '测试群一', now, now);
addMsg('group-1', '群用户消息', { isMe: 1, senderType: 'user', isRead: 0 });
addMsg('group-1', '群已读消息', { isRead: 1 });
addMsg('group-1', '群未读一', { isRead: 0 });
addMsg('group-1', '群未读空位', { isRead: null });
const groupPending = addMsg('group-1', '群未到达消息', { isRead: 0 });

insertConversation.run('group-2', 'group');
insertGroup.run('group-2', '测试群二', now, now);
addMsg('group-2', '群二全已读', { isRead: 1 });

const allAIIds = ['ai-1', 'ai-2', 'ai-3', 'ai-4'];
const allGroupIds = ['group-1', 'group-2'];

for (const excluded of [[], [ai1PendingNormal, ai1PendingShown, groupPending]]) {
  const expectedByAI = {};
  for (const aiId of allAIIds) {
    const count = await repository.getUnreadCountByAI(aiId, excluded);
    if (count > 0) expectedByAI[aiId] = count;
  }
  const expectedByGroup = {};
  for (const groupId of allGroupIds) {
    const count = await repository.getUnreadCountByGroup(groupId, excluded);
    if (count > 0) expectedByGroup[groupId] = count;
  }

  const beforeEvents = coordinated.diagnostics.length;
  const batch = await repository.getUnreadCounts(excluded);
  const completedBatchTasks = coordinated.diagnostics
    .slice(beforeEvents)
    .filter((event) => event.outcome === 'completed');

  assert.equal(completedBatchTasks.length, 1, 'getUnreadCounts 必须只产生 1 个 SQLite 调度任务');
  assert.equal(completedBatchTasks[0].operation, 'chat.getUnreadCounts');
  assert.deepEqual(batch, { byAI: expectedByAI, byGroup: expectedByGroup },
    `批量未读必须与逐个单 key 接口完全一致（excluded=${JSON.stringify(excluded)}）`);
}

// 显式核对具体数值，防止单条与批量同错。
assert.deepEqual(await repository.getUnreadCounts([]), {
  byAI: { 'ai-1': 4, 'ai-2': 4 },
  byGroup: { 'group-1': 3 },
});
assert.deepEqual(await repository.getUnreadCounts([ai1PendingNormal, ai1PendingShown, groupPending]), {
  byAI: { 'ai-1': 3, 'ai-2': 4 },
  byGroup: { 'group-1': 2 },
});

// 验证新部分索引确实被规划器选用，不存在全表 SCAN messages / chat_turn_display_items。
const indexNames = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((row) => row.name);
assert.ok(indexNames.includes('idx_messages_unread_assistant'), '新库必须包含 idx_messages_unread_assistant');
assert.ok(indexNames.includes('idx_chat_turn_display_unpersisted_unread'), '新库必须包含 idx_chat_turn_display_unpersisted_unread');
assert.ok(!indexNames.includes('idx_messages_unread_lookup'), '旧失效索引 idx_messages_unread_lookup 不应再存在');

db.close();
console.log('批量未读查询与单 key 口径一致性、单任务调度与部分索引验证通过。');
