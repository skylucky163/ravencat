/** 一级摘要 AI 重新总结：真实 SQLite 范围恢复、通话来源、保存语义与并发隔离。 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { loadTypeScriptModule as load } from '../../helpers/load-typescript-module.mjs';
import { chatSharingDependencies } from '../../helpers/chat-sharing-fixture.mjs';
import { databaseErrors } from '../../helpers/coordinated-sqlite-fixture.mjs';
import { bootstrapSqlite, createSqliteExecutor, DATABASE_SCHEMA_VERSION } from '../../helpers/sqlite-bootstrap-fixture.mjs';

const database = new DatabaseSync(':memory:');
database.exec('PRAGMA foreign_keys = ON');
await bootstrapSqlite(createSqliteExecutor(database));
assert.ok(database.prepare("PRAGMA table_info('chat_summary_segments')").all().some((column) => column.name === 'source_call_ids_json'));
let chain = Promise.resolve();
const raw = {
  async execAsync(sql) { database.exec(sql); },
  async runAsync(sql, params = []) { const result = database.prepare(sql).run(...params); return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) }; },
  async getFirstAsync(sql, params = []) { return database.prepare(sql).get(...params) ?? null; },
  async getAllAsync(sql, params = []) { return database.prepare(sql).all(...params); },
};
function scheduled(operation) {
  const result = chain.then(operation);
  chain = result.catch(() => {});
  return result;
}
const executor = {
  execAsync: (...args) => scheduled(() => raw.execAsync(...args)),
  runAsync: (...args) => scheduled(() => raw.runAsync(...args)),
  getFirstAsync: (...args) => scheduled(() => raw.getFirstAsync(...args)),
  getAllAsync: (...args) => scheduled(() => raw.getAllAsync(...args)),
  withExclusiveTransactionAsync: (operation) => scheduled(async () => {
    database.exec('BEGIN');
    try { const result = await operation(raw); database.exec('COMMIT'); return result; }
    catch (error) { database.exec('ROLLBACK'); throw error; }
  }),
};
const coordinator = {
  openTaskExecutor: () => executor,
  transaction: (_meta, operation) => executor.withExclusiveTransactionAsync(operation),
};
const persistence = { databaseCoordinator: coordinator, ...databaseErrors };
const messageDomain = 'src/features/chat/messages/domain/';
const summaryDomain = 'src/features/chat/summary/domain/';
const summaryApplicationPath = 'src/features/chat/summary/application/';
const chatSticker = load(messageDomain + 'ChatSticker.ts');
const chatMetadata = load(messageDomain + 'chatMessageMetadata.ts', {
  './SharedChatRecord': chatSharingDependencies['./SharedChatRecord'],
  './SharedMoment': chatSharingDependencies['./SharedMoment'],
  './ChatSticker': chatSticker,
});
const chatContext = load(summaryDomain + 'ChatContext.ts', {
  '../../messages/domain/ChatAttachment': load(messageDomain + 'ChatAttachment.ts'),
  '../../messages/domain/ChatCodeBlock': load(messageDomain + 'ChatCodeBlock.ts'),
  '../../messages/domain/ChatSticker': chatSticker,
  '../../messages/domain/chatMessageMetadata': chatMetadata,
  '../../messages/domain/SharedChatRecord': chatSharingDependencies['./SharedChatRecord'],
  '../../messages/domain/SharedMoment': chatSharingDependencies['./SharedMoment'],
});
const summaryRepositoryDomain = load(summaryDomain + 'ChatSummaryRepository.ts');
const summaryTimelineDomain = load(summaryDomain + 'ChatSummaryTimeline.ts');
const runtimeSlot = load('src/shared/runtime/RuntimeSlot.ts');
const abortSignal = load('src/shared/runtime/abortSignal.ts');
const summaryRuntime = load(summaryApplicationPath + 'ChatSummaryRuntime.ts', { '@shared/runtime/RuntimeSlot': runtimeSlot });
const conversationRuntime = load('src/features/chat/conversation/application/ChatConversationRuntime.ts', { '@shared/runtime/RuntimeSlot': runtimeSlot });
const summaryApplication = load(summaryApplicationPath + 'ChatSummary.ts', {
  '../../messages/domain/SharedMoment': chatSharingDependencies['./SharedMoment'],
  '../../messages/domain/SharedChatRecord': chatSharingDependencies['./SharedChatRecord'],
  'expo-crypto': { randomUUID },
  '@shared/runtime/abortSignal': abortSignal,
  './ChatSummaryRuntime': summaryRuntime,
  '../domain/ChatSummaryRepository': summaryRepositoryDomain,
  '../../conversation/application/ChatConversationRuntime': conversationRuntime,
});
const { SQLiteChatSummaryRepository } = load('src/features/chat/summary/infrastructure/SQLiteChatSummaryRepository.ts', {
  '@platform/persistence': persistence,
  '@shared/prompt': load('src/shared/prompt/estimateTextTokens.ts'),
  '../../messages/domain/DeepSeekImport': load(messageDomain + 'DeepSeekImport.ts'),
  '../../group/application/GroupMentionModelText': chatMetadata,
  '../../messages/infrastructure/ChatTimelineSql': load('src/features/chat/messages/infrastructure/ChatTimelineSql.ts'),
  '../domain/ChatContext': chatContext,
  '../domain/ChatSummaryRepository': summaryRepositoryDomain,
  '../domain/ChatSummaryTimeline': summaryTimelineDomain,
});
const callHistoryRepository = load('src/features/calls/infrastructure/SQLiteCallHistoryRepository.ts', {
  '@platform/persistence': persistence,
  '../domain/CallHistory': load('src/features/calls/domain/CallHistory.ts'),
});
const { callRepository: calls } = load('src/features/calls/infrastructure/SQLiteCallRepository.ts', {
  '@platform/persistence': persistence,
  './SQLiteCallHistoryRepository': callHistoryRepository,
});
const { SearchChatSummariesTool } = load('src/features/chat/summary/aiTools/SearchChatSummariesTool.ts', {
  '@shared/runtime/abortSignal': abortSignal,
  '../application/ChatSummary': summaryApplication,
});
const { EditPrimarySummaryTool } = load('src/features/chat/summary/aiTools/ChatSummaryTools.ts', {
  '@shared/runtime/abortSignal': abortSignal,
  '../application/ChatSummary': summaryApplication,
  '../domain/ChatSummaryRepository': summaryRepositoryDomain,
});

const summary = new SQLiteChatSummaryRepository((tx, conversationId, boundary) => calls.readSummarySources(tx, {
  chatSessionId: conversationId, excludedCallIds: boundary.processedCallIds, after: boundary.historyStartsAfter,
  includedCallIds: boundary.includedCallIds,
}));
let captured = [];
let generatedContent = null;
let generatedError = null;
summaryRuntime.configureChatSummaryRuntime({
  repository: summary,
  getBatchSettings: async () => ({ batchSize: 10, recentWindowLimit: 0 }),
  generateAddition: async (input, signal, report, settings) => {
    captured.push({ input, settings });
    if (generatedError) throw generatedError;
    return generatedContent;
  },
  generateSecondary: async () => null,
});

const baseTime = Date.parse('2026-10-04T04:00:00.000Z');
const at = (offsetMs) => new Date(baseTime + offsetMs).toISOString();
const now = at(0);
const later = at(10_000_000);
const timeZone = 'Asia/Shanghai';
const claimParams = (id, batch = 10, tz = timeZone) => [id, batch, 'claim-' + randomUUID(), now, '2099-01-01T00:00:00.000Z', tz, 0];

function ensureAssistant(id, name = id) {
  database.prepare(`INSERT OR IGNORE INTO ai_assistants (id, agent_id, name, model, created_at, updated_at)
    VALUES (?, ?, ?, 'chat', ?, ?)`).run(id, id + '-agent', name, now, now);
}
function createDirectConversation(id) {
  ensureAssistant(id + '-ai', id + ' AI');
  database.prepare("INSERT INTO chat_conversations (id, kind) VALUES (?, 'direct')").run(id);
  database.prepare(`INSERT INTO sessions (id, ai_assistant_id, name, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)`).run(id, id + '-ai', id, now, now);
  database.prepare(`INSERT INTO conversation_turn_state (session_id, reply_cursor, revision, updated_at)
    VALUES (?, 999999, 0, ?)`).run(id, now);
}
function createGroupConversation(id) {
  ensureAssistant(id + '-member', '成员甲');
  database.prepare("INSERT INTO chat_conversations (id, kind) VALUES (?, 'group')").run(id);
  database.prepare('INSERT INTO group_chats (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, id, now, now);
  database.prepare(`INSERT INTO group_chat_members (id, group_id, ai_assistant_id, agent_id, enabled, created_at, updated_at, muted)
    VALUES (?, ?, ?, ?, 1, ?, ?, 0)`).run('member-' + id, id, id + '-member', id + '-member-agent', now, now);
  database.prepare(`INSERT INTO group_speech_plans (id, group_id, status, last_included_message_id, created_at, updated_at)
    VALUES (?, ?, 'completed', 999999, ?, ?)`).run('plan-' + id, id, now, now);
}
function addMessage(conversationId, id, text, { sender = 'user', createdAt = now, metadata = null, logicalMessageId = null,
  turnRunId = null, turnItemIndex = null } = {}) {
  database.prepare(`INSERT INTO messages (id, session_id, text, is_me, sender_type, created_at, time, status, metadata_json,
    logical_message_id, turn_run_id, turn_item_index) VALUES (?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?, ?, ?)`).run(
    id, conversationId, text, sender === 'user' ? 1 : 0, sender, createdAt, createdAt,
    metadata ? JSON.stringify(metadata) : null, logicalMessageId, turnRunId, turnItemIndex);
}
async function appendBatch(conversationId, batch, content, tz = timeZone) {
  const claim = await summary.claim(...claimParams(conversationId, batch, tz));
  assert.ok(claim, '应能领取摘要批次：' + conversationId);
  const segmentId = 'seg-' + randomUUID();
  assert.equal(await summary.appendClaim(claim, [{ id: segmentId, content, messages: claim.messages }], later), true);
  return (await summary.readContext(conversationId, [])).segments.find((segment) => segment.id === segmentId);
}
async function expectChat(conversationId, expectedContent, text) {
  generatedContent = expectedContent; generatedError = null; captured = [];
  return summaryApplication.rewriteChatSummary(conversationId, text.segment.id,
    { content: text.segment.content, updatedAt: text.segment.updatedAt }, new AbortController().signal);
}

// 新建库与历史 195 升级：新增可空列，保留旧正文与进度，不回填通话来源。
{
  const upgrade = new DatabaseSync(':memory:');
  upgrade.exec('PRAGMA foreign_keys = ON');
  const upgradeExecutor = createSqliteExecutor(upgrade);
  await bootstrapSqlite(upgradeExecutor);
  upgrade.exec('ALTER TABLE chat_summary_segments DROP COLUMN source_call_ids_json;');
  const t = now;
  upgrade.prepare(`INSERT INTO ai_assistants (id, agent_id, name, model, created_at, updated_at)
    VALUES ('upgrade-ai', 'upgrade-agent', '升级', 'chat', ?, ?)`).run(t, t);
  upgrade.exec("INSERT INTO chat_conversations (id, kind) VALUES ('upgrade-chat', 'direct')");
  upgrade.prepare(`INSERT INTO sessions (id, ai_assistant_id, name, created_at, updated_at)
    VALUES ('upgrade-chat', 'upgrade-ai', '升级', ?, ?)`).run(t, t);
  upgrade.prepare(`INSERT INTO chat_summary_segments (id, conversation_id, sequence, content, from_cursor, to_cursor,
    message_count, batch_size, time_zone, created_at, updated_at)
    VALUES ('legacy-segment', 'upgrade-chat', 1, '旧摘要正文', '[1,1,0,1]', '[1,1,0,2]', 1, 10, 'Asia/Shanghai', ?, ?)`).run(t, t);
  upgrade.prepare("INSERT INTO chat_summary_state (conversation_id, processed_cursor, revision) VALUES ('upgrade-chat', '[1,1,0,2]', 7)").run();
  upgrade.prepare("INSERT INTO chat_summary_processed_calls (conversation_id, call_id) VALUES ('upgrade-chat', 'old-call')").run();
  upgrade.exec('PRAGMA user_version = 195;');
  await bootstrapSqlite(upgradeExecutor);
  assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version, DATABASE_SCHEMA_VERSION);
  assert.ok(upgrade.prepare("PRAGMA table_info('chat_summary_segments')").all().some((column) => column.name === 'source_call_ids_json'));
  const legacy = upgrade.prepare("SELECT * FROM chat_summary_segments WHERE id = 'legacy-segment'").get();
  assert.equal(legacy.content, '旧摘要正文');
  assert.equal(legacy.source_call_ids_json, null, '旧摘要不猜测或回填通话来源');
  assert.equal(legacy.batch_size, 10);
  assert.equal(upgrade.prepare("SELECT processed_cursor FROM chat_summary_state WHERE conversation_id = 'upgrade-chat'").get().processed_cursor, '[1,1,0,2]');
  assert.deepEqual(upgrade.prepare("SELECT call_id FROM chat_summary_processed_calls WHERE conversation_id = 'upgrade-chat'").all().map((row) => ({ ...row })), [{ call_id: 'old-call' }]);
  assert.deepEqual(upgrade.prepare('PRAGMA foreign_key_check').all(), []);
  upgrade.close();
}

// 1～3、7、13、14：A/B/C 范围、删除/修改、分段/事件/过滤、上下文隔离和保存保留。
const order = { conversationId: 'order' };
createDirectConversation(order.conversationId);
for (let id = 1; id <= 30; id++) addMessage(order.conversationId, id, '消息 ' + id, {
  sender: id % 2 ? 'user' : 'assistant', createdAt: at(id * 1000),
});
addMessage(order.conversationId, 150, '应用错误记录', {
  sender: 'system', createdAt: at(15_500), metadata: { kind: 'error', actorName: '助手' },
});
addMessage(order.conversationId, 160, '导入历史消息', {
  sender: 'user', createdAt: at(15_600), metadata: { importSource: 'deepseek_share' },
});
const segA = await appendBatch(order.conversationId, 10, '摘要 A：1～10');
await summary.updateSettings(order.conversationId, { secondaryTokenThreshold: 1 });
const secondaryClaim = await summary.claimSecondary(order.conversationId, 'sec-claim-order', now, '2099-01-01T00:00:00.000Z', timeZone);
assert.ok(secondaryClaim);
assert.equal(await summary.appendSecondary(secondaryClaim, 'secondary-order', '二级归纳正文', later), true);
const segB = await appendBatch(order.conversationId, 10, '摘要 B：11～20');
const segC = await appendBatch(order.conversationId, 10, '摘要 C：21～30');
assert.equal(database.prepare('SELECT compaction_id FROM chat_summary_segments WHERE id = ?').get(segA.id).compaction_id, 'secondary-order');
assert.equal(database.prepare('SELECT source_call_ids_json FROM chat_summary_segments WHERE id = ?').get(segA.id).source_call_ids_json, '[]', '新版自动摘要明确记录无通话');
assert.equal(Object.hasOwn(segA, 'sourceCallIds'), false, '内部通话来源字段不进入公共摘要 DTO');
assert.equal(segA.batchSize, 10);

database.prepare('DELETE FROM messages WHERE id = 11').run();
database.prepare("UPDATE messages SET text = '修改后的第 17 条' WHERE id = 17").run();
const stateBefore = database.prepare('SELECT * FROM chat_summary_state WHERE conversation_id = ?').get(order.conversationId);
const tasksBefore = database.prepare('SELECT * FROM chat_summary_tasks WHERE conversation_id = ? ORDER BY id').all(order.conversationId);
const processedCallsBefore = database.prepare('SELECT * FROM chat_summary_processed_calls WHERE conversation_id = ? ORDER BY call_id').all(order.conversationId);
const segmentRowsBefore = database.prepare('SELECT * FROM chat_summary_segments WHERE conversation_id = ? ORDER BY sequence').all(order.conversationId);

captured = []; generatedContent = 'AI 重新总结 B'; generatedError = null;
const orderResult = await summaryApplication.rewriteChatSummary(order.conversationId, segB.id,
  { content: segB.content, updatedAt: segB.updatedAt }, new AbortController().signal);
assert.equal(captured.length, 1);
const capturedInput = captured[0].input;
const chatIds = capturedInput.messages.filter((item) => item.source === 'chat').map((item) => item.messageId);
assert.deepEqual(chatIds, [12, 13, 14, 15, 150, 16, 17, 18, 19, 20], '只读取 B 原范围内现存原文及可见应用事件');
assert.equal(capturedInput.messages.find((item) => item.messageId === 17).content, '修改后的第 17 条');
assert.ok(!capturedInput.messages.some((item) => item.messageId === 11 || item.messageId === 21 || item.messageId === 160));
assert.deepEqual(capturedInput.messages.map((item) => item.callId), capturedInput.messages.map(() => undefined));
assert.deepEqual(capturedInput.previous.map((segment) => segment.id), [segA.id], '只包含 B 之前现存的一级摘要，已归纳也保留');
assert.equal(capturedInput.previous[0].content, '摘要 A：1～10');
assert.ok(!capturedInput.previous.some((segment) => segment.id === segB.id || segment.id === segC.id || segment.id === 'secondary-order'));
assert.equal(capturedInput.messages.some((item) => item.content === segB.content || item.content === segC.content || item.content === '二级归纳正文'), false);
const builtInput = JSON.parse(summaryApplication.buildChatSummaryModelInput(capturedInput, 'order-ai-agent'));
assert.deepEqual(builtInput.previousSummariesReadOnly.map((item) => item.content), ['摘要 A：1～10']);
assert.ok(!builtInput.previousSummariesReadOnly.some((item) => item.content.includes('二级')));
assert.ok(builtInput.newMessagesOnly.some((item) => item.content === '修改后的第 17 条'));
assert.equal(builtInput.newMessagesOnly.some((item) => item.content.includes('消息 21')), false);
assert.equal(captured[0].settings.maxOutputTokens, null);
assert.deepEqual(orderResult.content, 'AI 重新总结 B');
assert.equal(database.prepare('SELECT content FROM chat_summary_segments WHERE id = ?').get(segB.id).content, segB.content, '模型结果只返回草稿，不直接写库');
await summaryApplication.saveRewrittenChatSummary(order.conversationId, segB.id, orderResult.baseToken, '用户保存后的 B 内容');
const segBAfter = database.prepare('SELECT * FROM chat_summary_segments WHERE id = ?').get(segB.id);
const originalB = segmentRowsBefore.find((row) => row.id === segB.id);
assert.equal(segBAfter.content, '用户保存后的 B 内容');
assert.notEqual(segBAfter.updated_at, originalB.updated_at);
for (const column of ['id', 'conversation_id', 'sequence', 'level', 'compaction_id', 'context_sequence', 'from_cursor', 'to_cursor',
  'message_count', 'batch_size', 'source_start_at', 'source_end_at', 'time_zone', 'created_at', 'source_call_ids_json']) {
  assert.equal(segBAfter[column], originalB[column], '保存重写保留原有字段：' + column);
}
assert.equal(segBAfter.source_call_ids_json, '[]');
const stateAfter = database.prepare('SELECT * FROM chat_summary_state WHERE conversation_id = ?').get(order.conversationId);
assert.equal(stateAfter.processed_cursor, stateBefore.processed_cursor, '保存重写不推进或回退摘要游标');
assert.equal(stateAfter.revision, stateBefore.revision + 1, '走正常编辑 revision 副作用');
assert.deepEqual(database.prepare('SELECT * FROM chat_summary_tasks WHERE conversation_id = ? ORDER BY id').all(order.conversationId), tasksBefore);
assert.deepEqual(database.prepare('SELECT * FROM chat_summary_processed_calls WHERE conversation_id = ? ORDER BY call_id').all(order.conversationId), processedCallsBefore);
const otherSegmentsAfter = database.prepare("SELECT * FROM chat_summary_segments WHERE conversation_id = ? AND id <> ? ORDER BY sequence").all(order.conversationId, segB.id);
const otherSegmentsBefore = segmentRowsBefore.filter((row) => row.id !== segB.id);
assert.deepEqual(otherSegmentsAfter, otherSegmentsBefore, '其他一级、二级摘要正文和归纳标记保持不变');
assert.equal((await summary.readContext(order.conversationId, [])).segments.find((segment) => segment.id === 'secondary-order').content, '二级归纳正文');
assert.equal((await summary.readContext(order.conversationId, [])).segments.find((segment) => segment.id === segA.id).compactionId, 'secondary-order');

// 14：已归纳一级摘要仍可重写，保存不改已有二级正文、归纳标记与关联。
{
  const currentA = (await summary.readContext(order.conversationId, [])).segments.find((segment) => segment.id === segA.id);
  const secondaryBefore = database.prepare("SELECT * FROM chat_summary_segments WHERE id = 'secondary-order'").get();
  generatedContent = 'AI 重新总结已归纳的 A'; generatedError = null; captured = [];
  const compactedRewrite = await summaryApplication.rewriteChatSummary(order.conversationId, segA.id,
    { content: currentA.content, updatedAt: currentA.updatedAt }, new AbortController().signal);
  assert.deepEqual(captured[0].input.messages.map((item) => item.messageId), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  await summaryApplication.saveRewrittenChatSummary(order.conversationId, segA.id, compactedRewrite.baseToken, '已归纳一级重新总结保存');
  const savedA = database.prepare('SELECT * FROM chat_summary_segments WHERE id = ?').get(segA.id);
  assert.equal(savedA.content, '已归纳一级重新总结保存');
  assert.equal(savedA.compaction_id, 'secondary-order', '重写已归纳一级不改归纳标记');
  assert.equal(savedA.source_call_ids_json, '[]');
  assert.deepEqual(database.prepare("SELECT * FROM chat_summary_segments WHERE id = 'secondary-order'").get(), secondaryBefore, '已有二级正文和来源关联保持原样');
}

// 2～3：删除前后相邻摘要和边界消息后仍按原范围恢复，不纳入相邻范围。
await summary.delete(order.conversationId, segA.id);
await summary.delete(order.conversationId, segC.id);
database.prepare('DELETE FROM messages WHERE id = 20').run();
const afterNeighborDelete = await summary.readPrimaryRewriteSource(order.conversationId, segB.id,
  { content: '用户保存后的 B 内容', updatedAt: segBAfter.updated_at });
assert.deepEqual(afterNeighborDelete.messages.filter((item) => item.source === 'chat').map((item) => item.messageId), [12, 13, 14, 15, 150, 16, 17, 18, 19]);
assert.deepEqual(afterNeighborDelete.previous, [], '已删除的 A 不再作为背景出现，也不影响 B 来源定位');

// 4、5：分段气泡、回合锚点、所有来源删除后禁止重写。
const bubbles = { conversationId: 'bubbles' };
createDirectConversation(bubbles.conversationId);
addMessage(bubbles.conversationId, 1001, '开头', { sender: 'user', createdAt: at(1000) });
addMessage(bubbles.conversationId, 1002, '分段第一段', { sender: 'assistant', createdAt: at(2000), logicalMessageId: 'logical-bubble' });
addMessage(bubbles.conversationId, 1003, '分段第二段', { sender: 'assistant', createdAt: at(3000), logicalMessageId: 'logical-bubble' });
addMessage(bubbles.conversationId, 1004, '结尾', { sender: 'user', createdAt: at(4000) });
const bubbleSegment = await appendBatch(bubbles.conversationId, 3, '气泡摘要');
assert.equal(bubbleSegment.batchSize, 3);
database.prepare('DELETE FROM messages WHERE id = 1002').run();
let bubbleSource = await summary.readPrimaryRewriteSource(bubbles.conversationId, bubbleSegment.id,
  { content: bubbleSegment.content, updatedAt: bubbleSegment.updatedAt });
assert.deepEqual(bubbleSource.messages.map((item) => item.messageId), [1001, 1003, 1004], '只删除部分气泡后保留剩余气泡正文');
assert.equal(bubbleSource.messages.find((item) => item.messageId === 1003).content, '分段第二段');
database.prepare('DELETE FROM messages WHERE id = 1003').run();
bubbleSource = await summary.readPrimaryRewriteSource(bubbles.conversationId, bubbleSegment.id,
  { content: bubbleSegment.content, updatedAt: bubbleSegment.updatedAt });
assert.deepEqual(bubbleSource.messages.map((item) => item.messageId), [1001, 1004], '删除整条逻辑消息后不补入范围外消息');
database.prepare('DELETE FROM messages WHERE id = 1001').run();
database.prepare('DELETE FROM messages WHERE id = 1004').run();
const bubbleAvailability = await summaryApplication.getChatSummaryRewriteAvailability(bubbles.conversationId, bubbleSegment.id);
assert.equal(bubbleAvailability.available, false);
assert.match(bubbleAvailability.reason, /原始对话已不存在/);
await assert.rejects(expectChat(bubbles.conversationId, '不应调用', { segment: bubbleSegment }), /原始对话已不存在/);
assert.equal(captured.length, 0, '来源不存在时禁止重写，不发起模型请求');

const turn = { conversationId: 'turn-anchor' };
createDirectConversation(turn.conversationId);
addMessage(turn.conversationId, 1101, '轮次首项（锚点）', { sender: 'assistant', createdAt: at(1000), turnRunId: 'run-anchor', turnItemIndex: 1 });
addMessage(turn.conversationId, 1102, '轮次第二项', { sender: 'assistant', createdAt: at(5000), turnRunId: 'run-anchor', turnItemIndex: 2 });
addMessage(turn.conversationId, 1103, '下一轮', { sender: 'user', createdAt: at(9000) });
const turnSegment = await appendBatch(turn.conversationId, 2, '回合摘要');
database.prepare('DELETE FROM messages WHERE id = 1101').run();
addMessage(turn.conversationId, 1104, '范围外新消息', { sender: 'user', createdAt: at(9000) });
const turnSource = await summary.readPrimaryRewriteSource(turn.conversationId, turnSegment.id,
  { content: turnSegment.content, updatedAt: turnSegment.updatedAt });
assert.deepEqual(turnSource.messages.map((item) => item.messageId), [1102], '删除回合锚点行后仍按原 canonical 范围读取，且不纳入范围外消息');

// 6：手动新增与自动生成后手动修改的摘要语义不同。
const manual = { conversationId: 'manual-rewrite' };
createDirectConversation(manual.conversationId);
addMessage(manual.conversationId, 1201, '原始消息', { sender: 'user', createdAt: at(1000) });
await summary.create(manual.conversationId, 'manual-seg', '手动新增摘要', now, timeZone);
const manualContext = await summary.readContext(manual.conversationId, []);
const manualSeg = manualContext.segments.find((segment) => segment.id === 'manual-seg');
assert.equal(manualSeg.batchSize, null);
assert.equal(database.prepare('SELECT source_call_ids_json FROM chat_summary_segments WHERE id = ?').get('manual-seg').source_call_ids_json, null);
const manualAvailability = await summaryApplication.getChatSummaryRewriteAvailability(manual.conversationId, 'manual-seg');
assert.equal(manualAvailability.available, false);
assert.match(manualAvailability.reason, /手动新增/);
await assert.rejects(summary.readPrimaryRewriteSource(manual.conversationId, 'manual-seg',
  { content: manualSeg.content, updatedAt: manualSeg.updatedAt }), /手动新增/);
{
  const auto = { conversationId: 'auto-edited' };
  createDirectConversation(auto.conversationId);
  addMessage(auto.conversationId, 1211, '自动原文', { sender: 'user', createdAt: at(1000) });
  const autoSegment = await appendBatch(auto.conversationId, 1, '自动生成原文摘要');
  await summary.editPrimaryForAssistant(auto.conversationId + '-ai', auto.conversationId, autoSegment.id,
    { mode: 'replace_all', oldText: autoSegment.content, newText: '自动生成后被手动修改' }, later);
  const edited = (await summary.readContext(auto.conversationId, [])).segments.find((segment) => segment.id === autoSegment.id);
  const availability = await summaryApplication.getChatSummaryRewriteAvailability(auto.conversationId, autoSegment.id);
  assert.equal(availability.available, true, '自动摘要被手动修改后仍可重新总结');
  assert.equal(availability.legacyCallSource, false);
  const source = await summary.readPrimaryRewriteSource(auto.conversationId, autoSegment.id,
    { content: edited.content, updatedAt: edited.updatedAt });
  assert.deepEqual(source.messages.map((item) => item.messageId), [1211]);
  assert.equal(database.prepare('SELECT source_call_ids_json FROM chat_summary_segments WHERE id = ?').get(autoSegment.id).source_call_ids_json, '[]');
}

// 8～9：通话来源记录、纯通话、混合、旧版未知来源、已删除与已清除通话。
const callsMixed = { conversationId: 'calls-mixed' };
createDirectConversation(callsMixed.conversationId);
addMessage(callsMixed.conversationId, 1301, '通话前聊天', { sender: 'user', createdAt: at(1000) });
await calls.createSession({ id: 'call-mixed', chatSessionId: callsMixed.conversationId, aiAssistantId: callsMixed.conversationId + '-ai',
  agentId: callsMixed.conversationId + '-ai-agent', direction: 'outgoing', requestedMode: 'video', source: 'user', state: 'ended',
  startedAt: at(2000), acceptedAt: at(2500), endedAt: at(8000) });
for (const [index, kind] of ['userSpeechText', 'aiSpeechText'].entries()) await calls.appendEvent({
  id: 'mixed-event-' + index, callId: 'call-mixed', chatSessionId: callsMixed.conversationId, kind,
  actorType: index ? 'ai' : 'user', text: '通话内容 ' + index, includeInAIContext: true, createdAt: at(3000 + index * 1000),
});
const mixedSegment = await appendBatch(callsMixed.conversationId, 2, '聊天与通话混合摘要');
assert.deepEqual(JSON.parse(database.prepare('SELECT source_call_ids_json FROM chat_summary_segments WHERE id = ?').get(mixedSegment.id).source_call_ids_json), ['call-mixed']);
assert.deepEqual(database.prepare('SELECT call_id FROM chat_summary_processed_calls WHERE conversation_id = ?').all(callsMixed.conversationId).map((row) => ({ ...row })), [{ call_id: 'call-mixed' }]);
const mixedSource = await summary.readPrimaryRewriteSource(callsMixed.conversationId, mixedSegment.id,
  { content: mixedSegment.content, updatedAt: mixedSegment.updatedAt });
assert.ok(mixedSource.messages.some((item) => item.source === 'call' && item.callId === 'call-mixed' && item.content.includes('通话内容')));
assert.ok(mixedSource.messages.some((item) => item.source === 'chat' && item.messageId === 1301), '已处理通话不会在重写来源中排除');
assert.deepEqual(mixedSource.calls.map((call) => call.info.callId), ['call-mixed']);
// 通话被清除（历史边界越过通话结束）后只保留聊天原文。
database.prepare('UPDATE sessions SET visible_after_at = ? WHERE id = ?').run(at(9000), callsMixed.conversationId);
const clearedCallSource = await summary.readPrimaryRewriteSource(callsMixed.conversationId, mixedSegment.id,
  { content: mixedSegment.content, updatedAt: mixedSegment.updatedAt });
assert.deepEqual(clearedCallSource.messages.map((item) => item.source), ['chat']);
assert.deepEqual(clearedCallSource.calls, []);
// 通话被删除后同样只保留剩余来源；全部来源消失则禁止重写。
await calls.deleteSession('call-mixed');
database.prepare('UPDATE sessions SET visible_after_at = NULL WHERE id = ?').run(callsMixed.conversationId);
const deletedCallSource = await summary.readPrimaryRewriteSource(callsMixed.conversationId, mixedSegment.id,
  { content: mixedSegment.content, updatedAt: mixedSegment.updatedAt });
assert.deepEqual(deletedCallSource.messages.map((item) => item.messageId), [1301]);
assert.deepEqual(deletedCallSource.calls, []);
database.prepare('DELETE FROM messages WHERE id = 1301').run();
assert.equal((await summaryApplication.getChatSummaryRewriteAvailability(callsMixed.conversationId, mixedSegment.id)).available, false);
// 通话删除后，摘要查询与编辑工具输出不再暴露内部通话来源字段。
const toolContext = { task: { assistantId: callsMixed.conversationId + '-ai' }, abortSignal: new AbortController().signal };
const searchedMixed = await SearchChatSummariesTool.execute({ conversationId: callsMixed.conversationId, keywords: ['混合摘要'] }, toolContext);
assert.equal(searchedMixed.status, 'success');
assert.ok(searchedMixed.data.entries.length > 0);
assert.equal(searchedMixed.modelContent.includes('call-mixed'), false, '摘要搜索不暴露已删除通话 ID');
assert.equal(searchedMixed.modelContent.includes('sourceCallIds'), false);
const editedMixed = await EditPrimarySummaryTool.execute({ conversationId: callsMixed.conversationId, segmentId: mixedSegment.id,
  mode: 'replace_all', oldText: mixedSegment.content, newText: '混合摘要工具编辑' }, toolContext);
assert.equal(editedMixed.status, 'success');
assert.equal(editedMixed.modelContent.includes('call-mixed'), false, '一级编辑工具不暴露内部通话来源');
assert.equal(editedMixed.modelContent.includes('sourceCallIds'), false);

const callsPure = { conversationId: 'calls-pure' };
createDirectConversation(callsPure.conversationId);
addMessage(callsPure.conversationId, 1401, '第一段聊天', { sender: 'user', createdAt: at(1000) });
const pureChatSegment = await appendBatch(callsPure.conversationId, 1, '第一段聊天摘要');
assert.equal(database.prepare('SELECT source_call_ids_json FROM chat_summary_segments WHERE id = ?').get(pureChatSegment.id).source_call_ids_json, '[]');
await calls.createSession({ id: 'call-pure', chatSessionId: callsPure.conversationId, aiAssistantId: callsPure.conversationId + '-ai',
  agentId: callsPure.conversationId + '-ai-agent', direction: 'outgoing', requestedMode: 'voice', source: 'user', state: 'ended',
  startedAt: at(20000), acceptedAt: at(21000), endedAt: at(25000) });
for (const [index, kind] of ['userSpeechText', 'aiSpeechText'].entries()) await calls.appendEvent({
  id: 'pure-event-' + index, callId: 'call-pure', chatSessionId: callsPure.conversationId, kind,
  actorType: index ? 'ai' : 'user', text: '纯通话内容 ' + index, includeInAIContext: true, createdAt: at(22000 + index * 1000),
});
const pureCallSegment = await appendBatch(callsPure.conversationId, 1, '纯通话摘要');
const pureRow = database.prepare('SELECT * FROM chat_summary_segments WHERE id = ?').get(pureCallSegment.id);
assert.equal(pureRow.batch_size, 1);
assert.equal(pureRow.from_cursor, pureRow.to_cursor, '纯通话摘要没有新增普通消息游标，但仍是自动摘要');
assert.deepEqual(JSON.parse(pureRow.source_call_ids_json), ['call-pure']);
const pureSource = await summary.readPrimaryRewriteSource(callsPure.conversationId, pureCallSegment.id,
  { content: pureCallSegment.content, updatedAt: pureCallSegment.updatedAt });
assert.ok(pureSource.messages.every((item) => item.source === 'call' && item.callId === 'call-pure'));
assert.ok(pureSource.messages.some((item) => item.content.includes('纯通话内容 1')));
const pureRewrite = await expectChat(callsPure.conversationId, '纯通话重新总结', { segment: pureCallSegment });
await summaryApplication.saveRewrittenChatSummary(callsPure.conversationId, pureCallSegment.id, pureRewrite.baseToken, '纯通话重新总结保存');
const pureRowAfter = database.prepare('SELECT * FROM chat_summary_segments WHERE id = ?').get(pureCallSegment.id);
assert.equal(pureRowAfter.content, '纯通话重新总结保存');
assert.equal(pureRowAfter.from_cursor, pureRow.from_cursor);
assert.equal(pureRowAfter.to_cursor, pureRow.to_cursor);
assert.equal(pureRowAfter.source_call_ids_json, '["call-pure"]');
// 旧版纯通话记录没有聊天游标范围且来源未知：禁止重写。
database.prepare("UPDATE chat_summary_segments SET source_call_ids_json = NULL, content = '旧版纯通话摘要', updated_at = ? WHERE id = ?").run(at(30_000), pureCallSegment.id);
const legacyPure = (await summary.readContext(callsPure.conversationId, [])).segments.find((segment) => segment.id === pureCallSegment.id);
const legacyPureAvailability = await summaryApplication.getChatSummaryRewriteAvailability(callsPure.conversationId, legacyPure.id);
assert.equal(legacyPureAvailability.available, false);
assert.equal(legacyPureAvailability.legacyCallSource, true);
assert.match(legacyPureAvailability.reason, /旧版本/);
await assert.rejects(summary.readPrimaryRewriteSource(callsPure.conversationId, legacyPure.id,
  { content: legacyPure.content, updatedAt: legacyPure.updatedAt }), /旧版本/);

const callsLegacy = { conversationId: 'calls-legacy' };
createDirectConversation(callsLegacy.conversationId);
addMessage(callsLegacy.conversationId, 1501, '旧版聊天原文', { sender: 'user', createdAt: at(1000) });
await calls.createSession({ id: 'call-legacy', chatSessionId: callsLegacy.conversationId, aiAssistantId: callsLegacy.conversationId + '-ai',
  agentId: callsLegacy.conversationId + '-ai-agent', direction: 'outgoing', requestedMode: 'voice', source: 'user', state: 'ended',
  startedAt: at(2000), acceptedAt: at(2000), endedAt: at(5000) });
await calls.appendEvent({ id: 'legacy-event', callId: 'call-legacy', chatSessionId: callsLegacy.conversationId,
  kind: 'userSpeechText', actorType: 'user', text: '旧版通话内容', includeInAIContext: true, createdAt: at(3000) });
const legacySegment = await appendBatch(callsLegacy.conversationId, 2, '旧版混合摘要');
database.prepare("UPDATE chat_summary_segments SET source_call_ids_json = NULL WHERE id = ?").run(legacySegment.id);
const legacyRow = (await summary.readContext(callsLegacy.conversationId, [])).segments.find((segment) => segment.id === legacySegment.id);
const legacyAvailability = await summaryApplication.getChatSummaryRewriteAvailability(callsLegacy.conversationId, legacySegment.id);
assert.equal(legacyAvailability.available, true);
assert.equal(legacyAvailability.legacyCallSource, true, '旧版自动摘要缺少通话来源时提示确认');
const legacySource = await summary.readPrimaryRewriteSource(callsLegacy.conversationId, legacySegment.id,
  { content: legacyRow.content, updatedAt: legacyRow.updatedAt });
assert.deepEqual(legacySource.messages.map((item) => item.source), ['chat'], '旧版不推测通话来源，只使用可确定的聊天原文');
assert.deepEqual(legacySource.calls, []);
const legacyRewrite = await expectChat(callsLegacy.conversationId, '旧版重写仅聊天', { segment: legacyRow });
await summaryApplication.saveRewrittenChatSummary(callsLegacy.conversationId, legacySegment.id, legacyRewrite.baseToken, '旧版重写仅聊天保存');
const legacyAfter = database.prepare('SELECT * FROM chat_summary_segments WHERE id = ?').get(legacySegment.id);
assert.equal(legacyAfter.source_call_ids_json, null, '旧版重写后仍保留 NULL 通话来源');
assert.deepEqual(database.prepare('SELECT call_id FROM chat_summary_processed_calls WHERE conversation_id = ?').all(callsLegacy.conversationId).map((row) => ({ ...row })), [{ call_id: 'call-legacy' }]);

// 15：目标摘要或范围内原文并发变化时拒绝保存，范围外新增与无关状态变化不失效。
const concurrency = { conversationId: 'concurrency' };
createDirectConversation(concurrency.conversationId);
for (let id = 1601; id <= 1610; id++) addMessage(concurrency.conversationId, id, '并发消息 ' + id, { sender: id % 2 ? 'user' : 'assistant', createdAt: at(id * 1000) });
const concSegment = await appendBatch(concurrency.conversationId, 10, '并发摘要原文');
const concToken = (await summary.readPrimaryRewriteSource(concurrency.conversationId, concSegment.id,
  { content: concSegment.content, updatedAt: concSegment.updatedAt })).baseToken;
await summary.editPrimaryForAssistant(concurrency.conversationId + '-ai', concurrency.conversationId, concSegment.id,
  { mode: 'replace_all', oldText: concSegment.content, newText: '其他入口修改后的摘要' }, later);
await assert.rejects(summary.saveRewrittenPrimarySummary(concurrency.conversationId, concSegment.id, concToken, '陈旧结果', later),
  /已发生变化/);
assert.equal(database.prepare('SELECT content FROM chat_summary_segments WHERE id = ?').get(concSegment.id).content, '其他入口修改后的摘要');
// 编辑页面打开后目标被其他入口修改：发起重写必须拒绝陈旧页面，而不是读取最新状态作为新资格。
captured = []; generatedContent = '不应生成';
await assert.rejects(summaryApplication.rewriteChatSummary(concurrency.conversationId, concSegment.id,
  { content: concSegment.content, updatedAt: concSegment.updatedAt }, new AbortController().signal), /已被修改/);
assert.equal(captured.length, 0, '陈旧页面不能把最新目标状态当作新的保存资格');
// 目标删除后拒绝保存。
const currentConc = (await summary.readContext(concurrency.conversationId, [])).segments.find((segment) => segment.id === concSegment.id);
const deletedToken = (await summary.readPrimaryRewriteSource(concurrency.conversationId, concSegment.id,
  { content: currentConc.content, updatedAt: currentConc.updatedAt })).baseToken;
await summary.deletePrimaryForAssistant(concurrency.conversationId + '-ai', concurrency.conversationId, concSegment.id, currentConc.content);
await assert.rejects(summary.saveRewrittenPrimarySummary(concurrency.conversationId, concSegment.id, deletedToken, '已删除目标', later), /已不存在/);

const concurrentSource = { conversationId: 'concurrency-source' };
createDirectConversation(concurrentSource.conversationId);
for (let id = 1701; id <= 1710; id++) addMessage(concurrentSource.conversationId, id, '来源消息 ' + id, { sender: id % 2 ? 'user' : 'assistant', createdAt: at(id * 1000) });
const sourceSegment = await appendBatch(concurrentSource.conversationId, 10, '来源并发摘要');
const freshToken = async () => (await summary.readPrimaryRewriteSource(concurrentSource.conversationId, sourceSegment.id,
  { content: sourceSegment.content, updatedAt: sourceSegment.updatedAt })).baseToken;
const changedTextToken = await freshToken();
database.prepare("UPDATE messages SET text = '范围内来源被改写' WHERE id = 1705").run();
await assert.rejects(summary.saveRewrittenPrimarySummary(concurrentSource.conversationId, sourceSegment.id, changedTextToken, '不应保存', later), /已发生变化/);
const deletedSourceToken = await freshToken();
database.prepare('DELETE FROM messages WHERE id = 1706').run();
await assert.rejects(summary.saveRewrittenPrimarySummary(concurrentSource.conversationId, sourceSegment.id, deletedSourceToken, '不应保存', later), /已发生变化/);
const stableToken = await freshToken();
// 范围外新增消息、已读/展示状态、无关 updated_at 与会话元数据不改变有效来源指纹。
addMessage(concurrentSource.conversationId, 1799, '范围外新增消息', { sender: 'user', createdAt: at(2_000_000) });
database.prepare("UPDATE messages SET is_read = 1, voice_played_at = ?, show_time_separator_before = 1, updated_at = ? WHERE id = 1707").run(later, later);
database.prepare("UPDATE sessions SET last_message = '无关预览', updated_at = ? WHERE id = ?").run(later, concurrentSource.conversationId);
database.prepare('UPDATE conversation_turn_state SET revision = revision + 1 WHERE session_id = ?').run(concurrentSource.conversationId);
await summaryApplication.saveRewrittenChatSummary(concurrentSource.conversationId, sourceSegment.id, stableToken, '无关变化后仍可保存');
assert.equal(database.prepare('SELECT content FROM chat_summary_segments WHERE id = ?').get(sourceSegment.id).content, '无关变化后仍可保存');

// 10：群聊公开身份、可见性与过滤规则；单聊导入原文不进入重写来源。
const group = { conversationId: 'group-rewrite' };
createGroupConversation(group.conversationId);
addMessage(group.conversationId, 1801, '群里的公开发言', {
  sender: 'assistant', createdAt: at(1000),
  metadata: { actorAIId: group.conversationId + '-member', actorAgentId: group.conversationId + '-member-agent', actorName: '成员甲' },
});
addMessage(group.conversationId, 1802, '群里的用户发言', { sender: 'user', createdAt: at(2000) });
addMessage(group.conversationId, 1803, '工具过程不应进入摘要', {
  sender: 'system', createdAt: at(2500), metadata: { type: 'toolStatus', status: 'completed', displayText: '工具结果' },
});
await summary.updateSettings(group.conversationId, { groupTriggerCount: 2 });
const groupSegment = await appendBatch(group.conversationId, 2, '群聊摘要');
const groupSource = await summary.readPrimaryRewriteSource(group.conversationId, groupSegment.id,
  { content: groupSegment.content, updatedAt: groupSegment.updatedAt });
assert.deepEqual(groupSource.messages.map((item) => item.messageId), [1801, 1802]);
assert.equal(groupSource.messages[0].actor.name, '成员甲');
assert.equal(groupSource.messages[0].actor.assistantId, group.conversationId + '-member');
assert.equal(groupSource.messages[0].actor.agentId, group.conversationId + '-member-agent');
assert.equal(groupSource.messages.some((item) => item.messageId === 1803), false, '群聊工具过程按公开原文规则排除');
const groupRewrite = await expectChat(group.conversationId, '群聊重新总结', { segment: groupSegment });
await summaryApplication.saveRewrittenChatSummary(group.conversationId, groupSegment.id, groupRewrite.baseToken, '群聊重新总结保存');
assert.equal(database.prepare('SELECT content FROM chat_summary_segments WHERE id = ?').get(groupSegment.id).content, '群聊重新总结保存');

// 自动摘要关闭时手动重新总结仍可用。
const disabled = { conversationId: 'disabled-generation' };
createDirectConversation(disabled.conversationId);
addMessage(disabled.conversationId, 1901, '关闭生成后的原文', { sender: 'user', createdAt: at(1000) });
const disabledSegment = await appendBatch(disabled.conversationId, 1, '关闭前摘要');
await summary.updateSettings(disabled.conversationId, { generationEnabled: false });
assert.equal((await summaryApplication.getChatSummaryRewriteAvailability(disabled.conversationId, disabledSegment.id)).available, true);
const disabledRewrite = await expectChat(disabled.conversationId, '关闭自动生成仍可重写', { segment: disabledSegment });
await summaryApplication.saveRewrittenChatSummary(disabled.conversationId, disabledSegment.id, disabledRewrite.baseToken, '关闭自动生成仍可重写保存');
assert.equal(database.prepare('SELECT content FROM chat_summary_segments WHERE id = ?').get(disabledSegment.id).content, '关闭自动生成仍可重写保存');

// 重写沿用目标摘要保存的讨论时区，不随设备当前时区改变相对日期。
{
  const tzConversation = 'rewrite-timezone';
  createDirectConversation(tzConversation);
  const timestamp = '2026-10-04T23:30:00.000Z';
  const localAt = (zone) => new Date(timestamp).toLocaleString('sv-SE', { timeZone: zone });
  const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const summaryZone = ['America/New_York', 'Asia/Tokyo', 'Pacific/Auckland'].find((zone) => localAt(zone) !== localAt(deviceZone));
  assert.ok(summaryZone, '测试需要与设备不同的摘要时区');
  addMessage(tzConversation, 2001, '跨时区消息', { sender: 'user', createdAt: timestamp });
  const tzSegment = await appendBatch(tzConversation, 1, '时区摘要', summaryZone);
  assert.equal(tzSegment.timeZone, summaryZone);
  generatedContent = '跨时区重新总结'; generatedError = null; captured = [];
  await summaryApplication.rewriteChatSummary(tzConversation, tzSegment.id,
    { content: tzSegment.content, updatedAt: tzSegment.updatedAt }, new AbortController().signal);
  assert.equal(captured[0].input.timeZone, summaryZone, '模型输入使用原摘要保存的讨论时区');
  const built = JSON.parse(summaryApplication.buildChatSummaryModelInput(captured[0].input, tzConversation + '-ai-agent'));
  assert.equal(built.timeZone, summaryZone);
  assert.equal(built.newMessagesOnly[0].localDateTime, localAt(summaryZone));
  assert.notEqual(built.newMessagesOnly[0].localDateTime, localAt(deviceZone), '不按设备当前时区改写讨论时间');
}

console.log('一级摘要 AI 重新总结行为验证通过：范围恢复、通话来源、旧版限制、保存保留、并发隔离、群聊与关闭生成边界。');
