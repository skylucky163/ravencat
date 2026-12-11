/** 固定起点：AI 回复锚定源回合，重写与版本切换跟随当前版本，轮空后惰性解除；用户消息仍按行固定。 */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { loadTypeScriptModule as load } from '../../helpers/load-typescript-module.mjs';
import { bootstrapSqlite, createSqliteExecutor } from '../../helpers/sqlite-bootstrap-fixture.mjs';
import { createChatMessageMutationFixture } from '../../helpers/chat-message-mutation-fixture.mjs';
import { chatSharingDependencies } from '../../helpers/chat-sharing-fixture.mjs';

const chat = 'src/features/chat/';
const db = new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys = ON');
await bootstrapSqlite(createSqliteExecutor(db));
const { messages, metadata, persistence } = createChatMessageMutationFixture(db);
Object.assign(persistence, load('src/platform/persistence/runtime/DatabaseErrors.ts'));
const dependencies = { '@platform/persistence': persistence };
const { sessionRepository: sessions } = load(chat + 'conversation/infrastructure/SQLiteSessionRepository.ts', dependencies);

const date = '2026-10-12T00:00:00.000Z';
db.prepare("INSERT INTO ai_assistants(id,agent_id,name,model,created_at,updated_at) VALUES ('a','agent-a','测试','model',?,?)").run(date, date);
const session = await sessions.resolveCanonicalConversation('a');
const sessionId = session.id;

const summaryPath = chat + 'summary/';
const context = load(summaryPath + 'domain/ChatContext.ts', {
  '../../messages/domain/chatMessageMetadata': metadata,
  '../../messages/domain/ChatAttachment': load(chat + 'messages/domain/ChatAttachment.ts'),
  '../../messages/domain/ChatCodeBlock': load(chat + 'messages/domain/ChatCodeBlock.ts'),
  '../../messages/domain/ChatSticker': load(chat + 'messages/domain/ChatSticker.ts'),
  '../../messages/domain/SharedChatRecord': chatSharingDependencies['./SharedChatRecord'],
  '../../messages/domain/SharedMoment': chatSharingDependencies['./SharedMoment'],
});
const { SQLiteChatSummaryRepository } = load(summaryPath + 'infrastructure/SQLiteChatSummaryRepository.ts', {
  ...dependencies, '@shared/prompt': { estimateTextTokens: (text) => text.length },
  '../../messages/domain/DeepSeekImport': load(chat + 'messages/domain/DeepSeekImport.ts'),
  '../../group/application/GroupMentionModelText': {},
  '../../messages/infrastructure/ChatTimelineSql': load(chat + 'messages/infrastructure/ChatTimelineSql.ts'),
  '../domain/ChatContext': context,
  '../domain/ChatSummaryRepository': load(summaryPath + 'domain/ChatSummaryRepository.ts'),
  '../domain/ChatSummaryTimeline': load(summaryPath + 'domain/ChatSummaryTimeline.ts'),
});
const summary = new SQLiteChatSummaryRepository(async () => []);

const commit = (text, turn) => messages.commitMessages({ messages: [{
  sessionId, time: '00:00', createdAt: date, isMe: turn === undefined, senderType: turn === undefined ? 'user' : 'assistant',
  text, ...(turn === undefined ? {} : { turnRunId: turn.runId, turnItemIndex: turn.index }),
}], previewText: text }).then((saved) => saved[0]);

const [question] = [await commit('第一轮提问')];
const tool = (await messages.commitMessages({ messages: [{
  sessionId, senderType: 'system', isMe: false, time: '00:00', createdAt: date, text: '工具已完成',
  turnRunId: 'run-1', turnItemIndex: 1,
  metadataJson: JSON.stringify({ type: 'toolStatus', source: 'chatToolFlow', status: 'completed',
    toolNames: ['search'], displayNames: ['搜索'], displayText: '工具已完成' }),
}], previewText: null }))[0];
const firstItem = await commit('旧版第一段', { runId: 'run-1', index: 2 });
const secondItem = await commit('旧版第二段', { runId: 'run-1', index: 3 });

// 固定轮内任意一条都锚定整个源回合，而不是具体消息行。
await summary.setFixedStart(sessionId, secondItem.id);
let settings = await summary.readSettings(sessionId);
assert.equal(settings.fixedTurnId, 'run-1');
assert.equal(settings.fixedMessageId, null);
assert.equal(settings.generationEnabled, false, '固定会暂停一级摘要');
let snapshot = await summary.readContext(sessionId, []);
assert.equal(snapshot.fixedStart.messageId, firstItem.id, '上下文起点是这一轮的第一条');
assert.equal(snapshot.raw[0].messageId, firstItem.id);
assert.ok(!snapshot.raw.some(item => item.messageId === tool.id), '首条回复之前的工具过程不进入固定范围');
assert.deepEqual(await summary.readFixedStartTarget(sessionId), { kind: 'turn', runId: 'run-1' });

// 重写提交：旧行删除、新 run 新行；版本集 id 仍是源回合，固定跟随当前版本。
const insertRun = db.prepare("INSERT INTO conversation_turn_runs(run_id,session_id,kind,reply_cursor_at_claim,input_high_watermark,revision_at_claim,status,created_at) VALUES (?,?,'user_reply',0,0,0,'committed',?)");
insertRun.run('run-1', sessionId, date);
insertRun.run('run-2', sessionId, date);
db.prepare("INSERT INTO chat_reply_version_sets(id,session_id,current_run_id,selected_version_id,locked) VALUES ('run-1',?,'run-2','run-2',0)").run(sessionId);
db.prepare("DELETE FROM messages WHERE turn_run_id = 'run-1'").run();
const rewritten = await commit('新版第一段', { runId: 'run-2', index: 1 });
snapshot = await summary.readContext(sessionId, []);
assert.equal(snapshot.fixedStart.messageId, rewritten.id, '重写后固定起点跟随新版本正文');
assert.equal(snapshot.fixedStart.content, '新版第一段');
assert.equal(snapshot.settings.fixedTurnId, 'run-1', '锚点身份仍是源回合');
assert.deepEqual(await summary.readFixedStartTarget(sessionId), { kind: 'turn', runId: 'run-2' });

// 切换回旧版本：current_run_id 指回源回合，固定同样跟随。
db.prepare("DELETE FROM messages WHERE turn_run_id = 'run-2'").run();
const restored = await commit('旧版第一段', { runId: 'run-1', index: 1 });
await commit('旧版第二段', { runId: 'run-1', index: 2 });
db.prepare("UPDATE chat_reply_version_sets SET current_run_id = 'run-1', selected_version_id = 'run-1' WHERE id = 'run-1'").run();
snapshot = await summary.readContext(sessionId, []);
assert.equal(snapshot.fixedStart.messageId, restored.id, '切回旧版本后固定起点跟随');
assert.deepEqual(await summary.readFixedStartTarget(sessionId), { kind: 'turn', runId: 'run-1' });

// 当前版本是静默时保留回合身份，设置页和模型读取各自的文本。
db.prepare("DELETE FROM messages WHERE turn_run_id = 'run-1'").run();
const silent = (await messages.commitMessages({ messages: [{
  sessionId, senderType: 'system', isMe: false, time: '00:00', createdAt: date, text: '测试选择不回复消息',
  turnRunId: 'run-1', turnItemIndex: 1,
  metadataJson: JSON.stringify({ type: 'agentActivity', source: 'chatAgentRun', phase: 'replyDeclined', privateDeclineReason: '内部理由' }),
}], previewText: null }))[0];
snapshot = await summary.readContext(sessionId, [], { includePrivateDeclineReason: true });
assert.equal(snapshot.fixedStart.messageId, silent.id);
assert.equal(snapshot.fixedStart.content, '测试选择不回复消息');
assert.match(snapshot.raw[0].content, /chat_reply_declined/u);
assert.match(snapshot.raw[0].content, /内部理由/u);
assert.deepEqual(await summary.readFixedStartTarget(sessionId), { kind: 'turn', runId: 'run-1' });

// 固定那一轮的消息删空：读取同事务惰性解除固定，不抛错、不恢复摘要开关。
db.prepare("DELETE FROM messages WHERE turn_run_id = 'run-1'").run();
snapshot = await summary.readContext(sessionId, []);
assert.equal(snapshot.fixedStart, null);
assert.equal(snapshot.settings.fixedTurnId, null);
assert.equal(snapshot.settings.generationEnabled, false, '惰性解除只清引用，不替你重开摘要');
assert.equal(db.prepare('SELECT fixed_turn_id FROM chat_summary_settings WHERE conversation_id = ?').get(sessionId).fixed_turn_id, null);
assert.equal(await summary.readFixedStartTarget(sessionId), null);
await summary.updateSettings(sessionId, { generationEnabled: true });
settings = await summary.readSettings(sessionId);
assert.equal(settings.generationEnabled, true, '固定解除后才能重新开启一级摘要');

// 用户消息不会被重写，维持消息行固定；删除仍由外键清引用。
await summary.setFixedStart(sessionId, question.id);
settings = await summary.readSettings(sessionId);
assert.equal(settings.fixedMessageId, question.id);
assert.equal(settings.fixedTurnId, null);
assert.deepEqual(await summary.readFixedStartTarget(sessionId), { kind: 'user', messageId: question.id });
await assert.rejects(summary.updateSettings(sessionId, { generationEnabled: true }), /取消固定/);
db.prepare('DELETE FROM messages WHERE id = ?').run(question.id);
settings = await summary.readSettings(sessionId);
assert.equal(settings.fixedMessageId, null, '外键继续负责用户消息的固定清理');
assert.equal(await summary.readFixedStartTarget(sessionId), null);

db.close();
console.log('固定起点轮级锚定验证通过：重写跟随、版本切换跟随、轮空惰性解除、用户消息行级不变。');
