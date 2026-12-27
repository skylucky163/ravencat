/** 真实 SQLite 上验证邮件持久化、唤醒交接和重试资格。 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mock } from 'node:test';
import { agentToolSchemaDependencies } from '../helpers/agent-tool-schema-dependencies.mjs';
import { loadTypeScriptModule } from '../helpers/load-typescript-module.mjs';
import { bootstrapSqlite, createSqliteExecutor } from '../helpers/sqlite-bootstrap-fixture.mjs';
import { createCoordinatedSqliteFixture } from '../helpers/coordinated-sqlite-fixture.mjs';

const db = new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys = ON');
const raw = createSqliteExecutor(db);
await bootstrapSqlite(raw);
db.exec('DROP TABLE mail_pending_deliveries; DROP TABLE mail_messages; PRAGMA user_version = 182');
await bootstrapSqlite(raw);
const mailDomain = loadTypeScriptModule('src/features/mail/domain/Mail.ts');
const { databaseCoordinator, diagnostics } = createCoordinatedSqliteFixture(raw);
const { sqliteMailRepository: repository } = loadTypeScriptModule('src/features/mail/infrastructure/SQLiteMailRepository.ts', {
  '@platform/persistence': { databaseCoordinator },
  '../domain/Mail': mailDomain,
});
const identity = { id: 'ai-a', agentId: 'agent-raven', name: '阿鸦' };
const otherIdentity = { id: 'ai-b', agentId: 'agent-sparrow', name: '阿雀' };
const blockedIdentity = { id: 'ai-blocked', agentId: 'agent-egret', name: '阿鹭', isBlocked: true };
const bystander = { id: 'ai-c', agentId: 'agent-owl', name: '阿枭' };
const assistants = new Map([identity, otherIdentity, blockedIdentity, bystander].map(assistant => [assistant.id, assistant]));
const requests = [];
let acceptWake = true;
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-11T08:00:00Z') });
const mail = loadTypeScriptModule('src/features/mail/application/Mail.ts', {
  'expo-crypto': { randomUUID },
  '@features/assistants': {
    getAIAssistantById: async id => assistants.get(id) ?? null,
    listAIAssistantSummaries: async () => [...assistants.values()],
  },
  '@platform/device': {
    postApplicationExecution: async (kind, attempt) => {
      assert.equal(kind, 'mail');
      assert.ok(await raw.getFirstAsync('SELECT id FROM mail_messages WHERE id = ?', [attempt.messageId]), '邮件落库后才唤醒 AI');
      requests.push(attempt);
      return acceptWake;
    },
  },
  '../domain/Mail': mailDomain,
});
let activeReaction = 'reaction';
mail.configureMailRepository(repository, async (tx, context) => {
  assert.ok(await tx.getFirstAsync('SELECT 1'));
  if (context.runId !== activeReaction) throw new Error('已换代');
});
async function pendingDeliveryTimes() {
  const rows = await raw.getAllAsync('SELECT deliver_at FROM mail_pending_deliveries ORDER BY deliver_at');
  return rows.map(row => row.deliver_at);
}
const unreadEvents = [];
const unsubscribe = mail.subscribeMailChanged(change => { if (change === 'unread') unreadEvents.push(change); });
assert.equal(await mail.countUnreadMail(), 0);

const [threadId] = await mail.sendMailToAssistants({ assistantIds: [identity.id], subject: '写给你', body: '想起之前聊过的故事' });
const firstAttempt = requests[0];
assert.deepEqual((await mail.listMailThread(threadId)).map(letter => [letter.direction, letter.transport, letter.replyState]), [
  ['to_assistant', 'in_app', 'queued'],
]);
const started = Promise.withResolvers();
const model = Promise.withResolvers();
const firstRun = mail.executeMailReply(firstAttempt, async ({ message, prior }) => {
  assert.equal(message.body, '想起之前聊过的故事');
  assert.deepEqual(prior, []);
  started.resolve();
  return model.promise;
});
await started.promise;
await mail.executeMailReply(firstAttempt, () => assert.fail('重复的宿主请求不重复执行'));
assert.equal((await mail.listMailThread(threadId))[0].replyState, 'running');
mock.timers.tick(2_000);
model.resolve('我也记得。');
const generatedAt = Date.now();
await firstRun;
assert.deepEqual(await pendingDeliveryTimes(), [], '没有工具调用的回信生成后直接入箱');
assert.equal((await mail.searchAssistantMail(identity.id, { keyword: '我也记得' })).length, 1);
await mail.retryMailReply(firstAttempt.messageId);
assert.equal(requests.length, 1, '已经生成的回信不能再申请重试');
const firstLetters = await mail.listMailThread(threadId);
assert.deepEqual(firstLetters.map(letter => [letter.body, letter.replyState]), [
  ['想起之前聊过的故事', 'replied'], ['我也记得。', null],
]);
assert.equal(firstLetters[0].replyToId, null);
assert.equal(firstLetters[1].replyToId, firstLetters[0].id);
assert.equal(firstLetters[1].readAt, null);
assert.equal(firstLetters[1].createdAt, new Date(generatedAt).toISOString(), '回信显示实际入箱时间');
assert.equal(await mail.countUnreadMail(), 1);
assert.equal(unreadEvents.length, 1);
assert.deepEqual((await mail.listMailPreviews()).map(letter => [letter.threadId, letter.direction, letter.bodyPreview]), [
  [threadId, 'from_assistant', '我也记得。'],
  [threadId, 'to_assistant', '想起之前聊过的故事'],
], '同一主题的来信和寄出邮件都保留在列表');
await mail.markMailRead(firstLetters[0].id);
assert.equal(await mail.countUnreadMail(), 1, '查看自己寄出的邮件不消费同一主题的来信');
await mail.markMailRead(firstLetters[1].id);
await mail.markMailRead(firstLetters[1].id);
assert.ok((await mail.listMailPreviews())[0].readAt);
assert.equal(await mail.countUnreadMail(), 0);
assert.equal(unreadEvents.length, 2, '重复打开同一封来信不重复更新未读');

await mail.sendMailToAssistants({ assistantId: identity.id, subject: '写给你', body: '第二封', threadId });
const secondAttempt = requests.at(-1);
await mail.executeMailReply(secondAttempt, async ({ prior }) => {
  assert.deepEqual(prior.map(letter => letter.body), ['想起之前聊过的故事', '我也记得。']);
  throw new Error('模型暂时不可用');
});
assert.equal((await mail.listMailThread(threadId)).at(-1).replyError, '模型暂时不可用');
await Promise.all([mail.retryMailReply(secondAttempt.messageId), mail.retryMailReply(secondAttempt.messageId)]);
assert.equal(requests.length, 3, '同一失败回信只允许一次重试获得执行权');
const retry = requests.at(-1);
assert.notEqual(retry.attempt, secondAttempt.attempt);
assert.equal(retry.messageId, secondAttempt.messageId);
assert.equal(await repository.completeReply(secondAttempt, '迟到的旧回信'), false);
await mail.executeMailReply(retry, async () => '唯一回信');
assert.deepEqual((await mail.listMailThread(threadId)).map(letter => letter.body), [
  '想起之前聊过的故事', '我也记得。', '第二封', '唯一回信',
]);

await mail.sendMailToAssistants({ assistantId: identity.id, subject: '写给你', body: '解封好吗？', threadId });
let mailToolEvent = {
  type: 'tool_call_completed', runId: 'mail-reply', stepIndex: 0, toolCallId: 'unblock',
  toolName: 'set_private_chat_block', outcome: { status: 'success', data: {}, modelContent: '已解除拉黑。' },
};
const { generateReplyBody } = loadTypeScriptModule('src/features/chat/reply/application/GenerateReplyBody.ts', {
  '../../messages/application/ChatMessageRuntime': { getChatMessageRuntimeDependencies: () => ({ messages: {} }) },
  './ProcessAIReply': {
    processAIReply: async (...args) => {
      const persistence = args.at(-1);
      persistence.observeRunEvent?.(mailToolEvent);
      await persistence.commitAgentTimeline({ items: [{ message: { senderType: 'assistant', text: '我们可以先写信。' } }] });
    },
  },
});
const { runMailChatTurn } = loadTypeScriptModule('src/features/chat/reply/application/RunMailChatTurn.ts', {
  '@shared/aiTools/mailToolNames': loadTypeScriptModule('src/shared/aiTools/mailToolNames.ts'),
  '../../conversation/application/SetDirectChatBlockTool': { SetDirectChatBlockTool: { name: 'set_private_chat_block' } },
  './GenerateReplyBody': { generateReplyBody },
});
let lastMailTurnInput;
const { executeMailReplyFromHost } = loadTypeScriptModule('src/host/runtime/ExecuteMailReply.ts', {
  '@features/assistants': { getAIAssistantById: async id => id === identity.id ? identity : null },
  '@features/chat': { resolveCanonicalConversation: async () => ({ id: 'chat-a', block: { userAt: 'user-blocked', assistantAt: 'ai-blocked' } }) },
  '@features/chat/composition': {
    runMailChatTurn: async input => {
      lastMailTurnInput = input;
      assert.equal(input.sessionId, 'chat-a', '模型使用同一个 AI 的私聊历史来源');
      assert.equal(input.currentInput, '邮件主题：写给你\n\n解封好吗？');
      assert.equal(input.mail.userBlockedAssistant, true);
      assert.equal(input.mail.assistantBlockedUser, true);
      assert.deepEqual(input.mail.history.map(letter => [letter.role, letter.content]), [
        ['user', '想起之前聊过的故事'], ['assistant', '我也记得。'],
        ['user', '第二封'], ['assistant', '唯一回信'],
      ]);
      return runMailChatTurn(input);
    },
  },
  '@features/mail/composition': { executeMailReply: mail.executeMailReply },
  '../composition/ensureHostDatabaseReady': { ensureHostDatabaseReady: async () => {} },
  './ConversationTurnCoordinator': { toHostChatReplyConfig: async input => input },
});
const execution = { signal: new AbortController().signal, executionDeadlineAt: Infinity };
const immediateGeneratedAt = Date.now();
await executeMailReplyFromHost(requests.at(-1), execution);
assert.deepEqual(await pendingDeliveryTimes(), [], '状态变更工具成功后，回信立即完成投递');
const threadWithTwoUnread = await mail.listMailThread(threadId);
assert.equal(threadWithTwoUnread.at(-1).body, '我们可以先写信。', '双方互拉依然能回信');
assert.equal(threadWithTwoUnread.at(-1).createdAt, new Date(immediateGeneratedAt).toISOString(), '解除拉黑的回信也使用实际入箱时间');
assert.deepEqual(threadWithTwoUnread.filter(letter => letter.direction === 'from_assistant').map(letter => letter.replyToId),
  threadWithTwoUnread.filter(letter => letter.direction === 'to_assistant').map(letter => letter.id),
  '主题查询保留每封 AI 回信所回复的原信');
assert.equal(await mail.countUnreadMail(), 2, '读取主题和预览没有已读副作用');
await mail.markMailRead(threadWithTwoUnread.at(-1).id);
assert.equal(await mail.countUnreadMail(), 1, '打开一封来信只清掉该封的未读');
assert.equal((await mail.listMailThread(threadId)).find(letter => letter.body === '唯一回信').readAt, null);

mailToolEvent = { ...mailToolEvent, toolName: 'search_in_app_mail' };
const readOnlyReply = await runMailChatTurn({ ...lastMailTurnInput, currentInput: '只读查询' });
assert.equal(readOnlyReply, '我们可以先写信。', '只读查询后同样返回回信正文');

acceptWake = false;
const [retained] = await mail.sendMailToAssistants({ assistantIds: [identity.id], subject: '唤醒失败', body: '已经发出的信' });
assert.equal((await mail.listMailThread(retained))[0].replyState, 'failed', '唤醒失败仍保留已发邮件');
await mail.sendMailFromAssistant({ assistantId: identity.id, recipient: 'user', subject: '主动来信', body: '你愿意聊聊吗？', operationId: 'operation-a' });
await mail.sendMailFromAssistant({ assistantId: identity.id, recipient: 'user', subject: '主动来信', body: '你愿意聊聊吗？', operationId: 'operation-a' });
assert.equal((await mail.listMailPreviews()).filter(letter => letter.subject === '主动来信').length, 1);
assert.equal(await mail.countUnreadMail(), 2, '主动来信也进入未读，同一投递不会重复计数');

acceptWake = true;
const batch = { subject: '一起看日出', body: '明天早上见。' };
const beforeBatch = requests.length;
await assert.rejects(mail.sendMailToAssistants({ ...batch, assistantIds: [identity.id, blockedIdentity.id] }), /无法接收邮件/);
assert.equal(requests.length, beforeBatch);
assert.equal((await mail.listMailPreviews()).some(letter => letter.subject === batch.subject), false);

db.exec(`CREATE TEMP TRIGGER reject_second_recipient BEFORE INSERT ON mail_messages
  WHEN NEW.assistant_id = 'ai-b' BEGIN SELECT RAISE(ABORT, '第二位收件人写入失败'); END`);
await assert.rejects(mail.sendMailToAssistants({ ...batch, assistantIds: [identity.id, otherIdentity.id] }), /第二位收件人写入失败/);
assert.equal(requests.length, beforeBatch);
assert.equal((await mail.listMailPreviews()).some(letter => letter.subject === batch.subject), false, '一封写入失败时整批撤销');
db.exec('DROP TRIGGER reject_second_recipient');

const threads = await mail.sendMailToAssistants({ ...batch, assistantIds: [identity.id, otherIdentity.id, identity.id] });
assert.equal(threads.length, 2);
assert.notEqual(threads[0], threads[1]);
for (const [index, assistant] of [identity, otherIdentity].entries()) {
  const [sent] = await mail.listMailThread(threads[index]);
  assert.deepEqual([sent.assistantId, sent.subject, sent.body, sent.replyState], [assistant.id, batch.subject, batch.body, 'queued']);
  const attempt = requests.slice(beforeBatch).find(request => request.messageId === sent.id);
  assert.ok(attempt);
  await mail.executeMailReply(attempt, async ({ prior }) => {
    assert.deepEqual(prior, [], '多收件人的同一封信具有独立上下文');
    return `${assistant.name}的回信`;
  });
  const [, reply] = await mail.listMailThread(threads[index]);
  assert.equal(reply.body, `${assistant.name}的回信`);
  assert.equal(reply.replyToId, sent.id, '每位收件人完成回信后独立入箱');
}
assert.equal(requests.length, beforeBatch + 2);

// 用已经存在往来与回信的数据库验证 186 → 187 升级。
db.exec(`DROP TABLE mail_pending_deliveries;
  DROP INDEX idx_mail_messages_assistant;
  DROP INDEX idx_mail_messages_recipient;
  ALTER TABLE mail_messages DROP COLUMN sender_agent_id;
  ALTER TABLE mail_messages DROP COLUMN recipient_assistant_id;
  ALTER TABLE mail_messages DROP COLUMN recipient_agent_id;
  ALTER TABLE mail_messages DROP COLUMN recipient_assistant_name;
  PRAGMA user_version = 186;`);
await bootstrapSqlite(raw);
assert.equal((await mail.listMailThread(threadId))[1].body, '我也记得。');
assert.equal(await mail.countUnreadMail(), 4, '升级保留用户的来信和未读状态');

const toolDependencies = {
  '@shared/aiTools/mailToolNames': loadTypeScriptModule('src/shared/aiTools/mailToolNames.ts'),
  '@shared/runtime/abortSignal': loadTypeScriptModule('src/shared/runtime/abortSignal.ts'),
  '../domain/Mail': mailDomain,
  './Mail': mail,
};
const { SearchInAppMailTool, ReadInAppMailTool } = loadTypeScriptModule('src/features/mail/application/MailReadTools.ts', toolDependencies);
const { SendInAppMailTool } = loadTypeScriptModule('src/features/mail/application/SendInAppMailTool.ts', toolDependencies);
const { matchesAgentToolInputSchema } = loadTypeScriptModule('src/shared/aiTools/AgentToolInputSchema.ts', agentToolSchemaDependencies);
const context = { task: { assistantId: identity.id }, runId: 'mail-tools', toolCallId: 'send', abortSignal: new AbortController().signal };
const [ownIncoming] = await mail.listMailThread(threads[0]);
const [otherIncoming, otherOutgoing] = await mail.listMailThread(threads[1]);
const search = (input) => SearchInAppMailTool.execute(input, context);
const read = (id) => ReadInAppMailTool.execute({ id }, context);

const unreadBeforeRead = await mail.countUnreadMail();
const searchResult = await search({ keyword: '明天早上' });
assert.equal(searchResult.metadata.modelContentForCurrentRunOnly, true);
const keywordMatches = searchResult.data;
assert.deepEqual(keywordMatches, { messages: [{
  id: ownIncoming.id, threadId: threads[0], subject: batch.subject, createdAt: ownIncoming.createdAt,
  sender: { type: 'user', name: '用户' }, recipient: { type: 'assistant', id: identity.id, name: identity.name },
}], nextBeforeId: null });
const readResult = await read(ownIncoming.id);
assert.equal(readResult.metadata.modelContentForCurrentRunOnly, true);
assert.deepEqual(readResult.data, { ...keywordMatches.messages[0], body: batch.body });
assert.deepEqual(await read(otherIncoming.id), await read(Number.MAX_SAFE_INTEGER), '其他 AI 的来信与不存在的邮件返回相同结果');
assert.deepEqual(await read(otherOutgoing.id), await read(Number.MAX_SAFE_INTEGER), '其他 AI 的发信也不能查看');
assert.equal(await mail.countUnreadMail(), unreadBeforeRead);

const sentInput = { recipient: 'user', subject: '行程 Plan 100%', body: '收拾好行李了。' };
assert.equal(matchesAgentToolInputSchema(sentInput, SendInAppMailTool.definition.parameters), true);
assert.equal(matchesAgentToolInputSchema({ ...sentInput, recipient: otherIdentity.agentId }, SendInAppMailTool.definition.parameters), true);
assert.equal(matchesAgentToolInputSchema({ subject: sentInput.subject, body: sentInput.body }, SendInAppMailTool.definition.parameters), false);
assert.equal(matchesAgentToolInputSchema({}, SearchInAppMailTool.definition.parameters), true);
assert.equal(matchesAgentToolInputSchema({ id: ownIncoming.id, assistantId: otherIdentity.id }, ReadInAppMailTool.definition.parameters), false);
assert.deepEqual((await SendInAppMailTool.execute(sentInput, context)).data, { recipient: 'user' });
await SendInAppMailTool.execute(sentInput, context);
const sentMatches = (await search({ keyword: 'plan 100%' })).data.messages;
assert.equal(sentMatches.length, 1, '主题匹配忽略 ASCII 大小写，重复调用只保存一封');
const [sent] = sentMatches;
assert.deepEqual(sent.sender, { type: 'assistant', ...identity });
assert.deepEqual(sent.recipient, { type: 'user', name: '用户' });
assert.equal((await read(sent.id)).data.body, sentInput.body);
assert.equal((await search({ keyword: '%' })).data.messages.length, 1, '关键词按字面匹配');

const inChina = new Date(Date.parse(sent.createdAt) + 8 * 3600_000).toISOString().replace('Z', '+08:00');
const timeMatches = (await search({ from: inChina, to: inChina })).data.messages;
assert.ok(timeMatches.some(letter => letter.id === sent.id), '时间范围按时区转换且包含边界');
assert.ok(timeMatches.every(letter => letter.createdAt === sent.createdAt));
assert.deepEqual((await search({ keyword: 'Plan', to: '2000-01-01T00:00:00Z' })).data.messages, []);
assert.equal((await search({ from: '2030-01-01T00:00:00Z', to: '2000-01-01T00:00:00Z' })).code, 'INVALID_MAIL_TIME_RANGE');

const pageSize = mailDomain.ASSISTANT_MAIL_PAGE_SIZE;
for (let index = 0; index <= pageSize; index++) {
  await mail.sendMailFromAssistant({ assistantId: identity.id, recipient: 'user', subject: '分页样本', body: `第 ${index + 1} 封`, operationId: `page-${index}` });
}
const expectedIds = (await mail.listMailPreviews()).filter(letter => letter.assistantId === identity.id).map(letter => letter.id);
const firstPage = (await search({})).data;
assert.equal(firstPage.messages.length, pageSize);
assert.equal(firstPage.nextBeforeId, firstPage.messages.at(-1).id);
await mail.sendMailFromAssistant({ assistantId: identity.id, recipient: 'user', subject: '分页样本', body: '翻页前新收的邮件', operationId: 'page-between' });
const secondPage = (await search({ beforeId: firstPage.nextBeforeId })).data;
assert.deepEqual([...firstPage.messages, ...secondPage.messages].map(letter => letter.id), expectedIds, '新邮件插入不改变后续页的位置');
assert.equal(secondPage.nextBeforeId, null);
const firstFiltered = (await search({ keyword: '分页样本' })).data;
const lastFiltered = (await search({ keyword: '分页样本', beforeId: firstFiltered.nextBeforeId })).data;
assert.equal(lastFiltered.messages.length, 2);
assert.equal(lastFiltered.nextBeforeId, null);

const privateInput = { recipient: otherIdentity.agentId, subject: 'AI 往来', body: '下次碰面时商量这件事。' };
const privateContext = { ...context, toolCallId: 'private-send' };
const unreadBeforePrivateSend = await mail.countUnreadMail();
const wakesBeforePrivateSend = requests.length;
for (const recipient of [otherIdentity.id, blockedIdentity.agentId]) {
  const result = await SendInAppMailTool.execute({ ...privateInput, recipient }, privateContext);
  assert.equal(result.code, 'MAIL_RECIPIENT_UNAVAILABLE');
}
const privateResult = await SendInAppMailTool.execute(privateInput, privateContext);
assert.deepEqual(privateResult.data, { recipient: otherIdentity.agentId });
await SendInAppMailTool.execute(privateInput, privateContext);
const privateSearch = (assistantId) => SearchInAppMailTool.execute({ keyword: privateInput.subject }, { ...context, task: { assistantId } });
const [privateMail] = (await privateSearch(identity.id)).data.messages;
assert.deepEqual(privateMail.sender, { type: 'assistant', ...identity });
assert.deepEqual(privateMail.recipient, { type: 'assistant', ...otherIdentity });
assert.deepEqual((await privateSearch(identity.id)).data.messages, [privateMail], '重试只投递一封');
assert.deepEqual((await privateSearch(otherIdentity.id)).data.messages, [privateMail], '收发双方共用同一邮件 ID');
assert.deepEqual((await privateSearch(bystander.id)).data.messages, []);
const privateRead = (assistantId) => ReadInAppMailTool.execute({ id: privateMail.id }, { ...context, task: { assistantId } });
const unreadForRecipient = { total: 1, messages: [{ id: privateMail.id, subject: privateInput.subject }] };
assert.deepEqual(await mail.listAssistantUnreadMail(otherIdentity.id, 12), unreadForRecipient);
assert.deepEqual(await mail.listAssistantUnreadMail(identity.id, 12), { total: 0, messages: [] });
assert.deepEqual(await mail.listAssistantUnreadMail(bystander.id, 12), { total: 0, messages: [] });
assert.equal((await privateRead(identity.id)).data.body, privateInput.body);
assert.equal((await privateRead(bystander.id)).code, 'MAIL_NOT_FOUND');
assert.equal((await mail.listMailPreviews()).some(letter => letter.id === privateMail.id), false);
assert.deepEqual(await mail.listMailThread(privateMail.threadId), []);
await assert.rejects(mail.sendMailToAssistants({ assistantId: identity.id, threadId: privateMail.threadId,
  subject: privateMail.subject, body: '尝试回复 AI 私信' }), /找不到要回复的邮件主题/);
await mail.markMailRead(privateMail.id);
assert.deepEqual(await mail.listAssistantUnreadMail(otherIdentity.id, 12), unreadForRecipient, '查询、发送者打开和用户打开都不消费收件人的未读');
assert.equal((await privateRead(otherIdentity.id)).data.body, privateInput.body);
assert.deepEqual(await mail.listAssistantUnreadMail(otherIdentity.id, 12), { total: 0, messages: [] });
const firstReadAt = (await raw.getFirstAsync('SELECT read_at FROM mail_messages WHERE id = ?', [privateMail.id])).read_at;
assert.ok(firstReadAt);
await privateRead(otherIdentity.id);
assert.equal((await raw.getFirstAsync('SELECT read_at FROM mail_messages WHERE id = ?', [privateMail.id])).read_at, firstReadAt);
assert.equal(await mail.countUnreadMail(), unreadBeforePrivateSend);
assert.equal(requests.length, wakesBeforePrivateSend);

const deliveryTimeInChina = '2026-12-12T09:23:00+08:00';
const deliveryTime = Date.parse(deliveryTimeInChina);
const deliveryTimeUtc = new Date(deliveryTime).toISOString();
const scheduledInput = { recipient: 'user', subject: '定时来信', body: '到点见。', sendAt: deliveryTimeInChina };
const scheduledContext = { ...context, toolCallId: 'scheduled-user' };
assert.equal(matchesAgentToolInputSchema(scheduledInput, SendInAppMailTool.definition.parameters), true);
assert.equal(matchesAgentToolInputSchema({ ...scheduledInput, sendAt: deliveryTimeInChina.slice(0, -6) }, SendInAppMailTool.definition.parameters), false);
assert.equal((await SendInAppMailTool.execute({ ...scheduledInput, sendAt: new Date().toISOString() }, scheduledContext)).code, 'INVALID_MAIL_SEND_TIME');
const scheduledResult = await SendInAppMailTool.execute(scheduledInput, scheduledContext);
assert.deepEqual(scheduledResult.data, {
  recipient: 'user', sendAt: deliveryTimeUtc,
});
assert.equal(scheduledResult.modelContent, `已设定邮件发送时间为 ${deliveryTimeUtc}。`);
const { sendAt: _sendAt, ...immediateInput } = scheduledInput;
assert.equal((await SendInAppMailTool.execute(immediateInput, scheduledContext)).data.sendAt, deliveryTimeUtc,
  '同一工具调用重试不能把已排队的邮件提前投递');
assert.deepEqual(await pendingDeliveryTimes(), [deliveryTime]);
const privateDeliveryTime = deliveryTime + 20 * 60_000 + 1;
const scheduledPrivate = { ...privateInput, subject: '稍后送达的 AI 私信', sendAt: new Date(privateDeliveryTime).toISOString() };
const scheduledPrivateContext = { ...context, toolCallId: 'scheduled-ai' };
await SendInAppMailTool.execute(scheduledPrivate, scheduledPrivateContext);
assert.deepEqual((await search({ keyword: scheduledInput.subject })).data.messages, []);
assert.deepEqual((await privateSearch(otherIdentity.id)).data.messages.map(letter => letter.subject), [privateInput.subject]);
assert.deepEqual(await mail.listAssistantUnreadMail(otherIdentity.id, 12), { total: 0, messages: [] });
const unreadBeforeDelivery = await mail.countUnreadMail();
assert.equal((await mail.listMailPreviews()).some(letter => letter.subject === scheduledInput.subject), false);
mock.timers.setTime(deliveryTime - 1);
const beforeEarlyCheck = diagnostics.length;
await mail.deliverDueMail();
assert.ok(diagnostics.slice(beforeEarlyCheck).every(event => event.kind === 'read'), '尚未到期的检查不占用数据库写者');
assert.deepEqual(await pendingDeliveryTimes(), [deliveryTime, privateDeliveryTime]);
mock.timers.setTime(deliveryTime + 14 * 60_000);
assert.equal(await mail.countUnreadMail(), unreadBeforeDelivery, '定时来信在前台检查前保持隐藏');
await Promise.all([mail.deliverDueMail(), mail.deliverDueMail()]);
assert.equal(await mail.countUnreadMail(), unreadBeforeDelivery + 1);
assert.deepEqual(await pendingDeliveryTimes(), [privateDeliveryTime]);
assert.equal((await SendInAppMailTool.execute(immediateInput, scheduledContext)).data.sendAt, undefined);
const scheduledPreviews = (await mail.listMailPreviews()).filter(letter => letter.subject === scheduledInput.subject);
assert.equal(scheduledPreviews.length, 1);
assert.equal(scheduledPreviews[0].createdAt, deliveryTimeUtc, '09:37 补收的定时邮件仍显示 09:23');
assert.equal((await mail.listMailThread(scheduledPreviews[0].threadId))[0].createdAt, deliveryTimeUtc);
mock.timers.setTime(privateDeliveryTime + 60_000);
await mail.deliverDueMail();
const [receivedPrivate] = (await mail.listAssistantUnreadMail(otherIdentity.id, 12)).messages;
assert.equal(receivedPrivate.subject, scheduledPrivate.subject);
const receivedPrivateDetail = (await ReadInAppMailTool.execute({ id: receivedPrivate.id }, { ...context, task: { assistantId: otherIdentity.id } })).data;
assert.equal(receivedPrivateDetail.body, scheduledPrivate.body);
assert.equal(receivedPrivateDetail.createdAt, scheduledPrivate.sendAt);
assert.equal(await mail.countUnreadMail(), unreadBeforeDelivery + 1);
assert.equal(requests.length, wakesBeforePrivateSend, '投递定时邮件不触发重新生成或自动回信');

assert.deepEqual(await pendingDeliveryTimes(), []);

assert.equal(await raw.getFirstAsync('SELECT id FROM messages LIMIT 1'), null, '邮件及回信不写入聊天时间线');
const reaction = { ...context, task: { ...context.task, type: 'direct_block_reaction' }, runId: activeReaction };
const beforeReaction = await mail.countUnreadMail();
assert.equal((await SendInAppMailTool.execute(scheduledInput, reaction)).status, 'error');
assert.equal((await SendInAppMailTool.execute(privateInput, reaction)).status, 'error');
await SendInAppMailTool.execute(sentInput, reaction);
await SendInAppMailTool.execute(sentInput, { ...reaction, toolCallId: 'second' });
assert.equal(await mail.countUnreadMail(), beforeReaction + 1, '同一关系事件的不同工具调用只投递一次');
activeReaction = 'newer';
await assert.rejects(SendInAppMailTool.execute(sentInput, { ...reaction, runId: 'old' }));
assert.equal(await mail.countUnreadMail(), beforeReaction + 1, '过期回应不能在邮件事务中产生来信');

const [rollbackThread] = await mail.sendMailToAssistants({ assistantIds: [identity.id], subject: '事务回滚', body: '等你回信' });
const beforeFailedInsert = unreadEvents.length;
db.exec(`CREATE TEMP TRIGGER reject_reply BEFORE INSERT ON mail_messages
  WHEN NEW.reply_to_id IS NOT NULL BEGIN SELECT RAISE(ABORT, '回信写入失败'); END`);
await assert.rejects(mail.executeMailReply(requests.at(-1), async () => '回信正文'), /回信写入失败/);
db.exec('DROP TRIGGER reject_reply');
assert.deepEqual((await mail.listMailThread(rollbackThread)).map(letter => letter.replyState), ['running'],
  '回信写入失败时，原信不能单独变成已回复');
assert.equal(unreadEvents.length, beforeFailedInsert, '事务回滚不发布未读变更');
unsubscribe();
mock.timers.reset();
db.close();
console.log('应用内邮件的投递、回信、未读与 AI 工具查询边界验证通过。');
