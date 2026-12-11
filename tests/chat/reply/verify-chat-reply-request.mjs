/** 显式召唤沿原宿主执行；空输入表达陪伴意图，不伪造用户消息。 */
import assert from 'node:assert/strict';
import { loadTypeScriptModule } from '../../helpers/load-typescript-module.mjs';

const intent = loadTypeScriptModule('src/features/chat/reply/domain/UserSummonIntent.ts');
const notices = [], requests = [], modelCalls = [];
let requested = false, accepted = true;
const runtime = {
  turns: { requestUserReply: async () => { if (requested) return false; requested = true; return true; } },
  userReplyRequest: { onRequested: async id => { requests.push(id); return accepted; } },
  messages: {},
};
const { requestUserReply } = loadTypeScriptModule('src/features/chat/reply/application/RequestUserReply.ts', {
  '../../messages/application/ChatMessageRuntime': { getChatMessageRuntimeDependencies: () => runtime },
  '../../messages/events/ChatEvents': { emitChatTurnExecutionChanged: id => notices.push(id) },
});
assert.equal(await requestUserReply('chat'), true);
assert.equal(await requestUserReply('chat'), false);
assert.deepEqual(requests, ['chat']);
assert.deepEqual(notices, ['chat']);
requested = false; accepted = false;
await assert.rejects(requestUserReply('chat'), /执行宿主/);
assert.equal(requested, true, '宿主未接收也不能抹掉已经持久化的用户意图');

let userMessages = [];
const declinePrompt = loadTypeScriptModule('src/features/chat/reply/application/ReplyTaskPromptBlocks.ts', {
  './AutonomousReplyContract': loadTypeScriptModule('src/features/chat/reply/application/AutonomousReplyContract.ts'),
});
const { executeUserReplyTurn } = loadTypeScriptModule('src/features/chat/reply/application/ExecuteUserReplyTurn.ts', {
  '../../messages/application/ChatMessageRuntime': { getChatMessageRuntimeDependencies: () => runtime },
  './BuildChatTurnAIInput': { buildChatTurnAIInput: async () => ({ userMessages, displayText: '合并输入',
    turnInputMessages: userMessages.map(message => ({ role: 'user', content: message.text })) }) },
  './ProcessAIReply': { processAIReply: async (...args) => modelCalls.push(args) },
  './SingleTransactionTurnCommit': { createSingleTransactionTurnCommit: () => ({ turnCommitOutcome: () => 'committed' }) },
  './ChatTurnPresentationRuntime': { ChatTurnPresentation: class { sink = {}; async start() {} async finish() {} } },
  '../domain/UserSummonIntent': intent,
  './ReplyTaskPromptBlocks': declinePrompt,
});
const params = { run: { runId: 'summon', sessionId: 'chat', kind: 'summon', replyCursorAtClaim: 0, inputHighWatermark: 0 },
  aiConfig: { id: 'ai', agentId: 'actor' } };
assert.equal(await executeUserReplyTurn(params), 'committed');
assert.equal(modelCalls.at(-1)[1], intent.USER_SUMMON_INTENT);
assert.equal(modelCalls.at(-1)[6].forceAppendUserText, true);
assert.equal(modelCalls.at(-1)[6].triggerReason, 'user_summon');
assert.equal(modelCalls.at(-1)[6].relatedEntityType, 'conversation');
assert.deepEqual(modelCalls.at(-1)[6].batchedUserMessageIds, []);
assert.equal(modelCalls.at(-1)[6].canDeclineUserReply, true, '纯陪伴召唤也可以选择沉默');

userMessages = [{ id: 11, text: '第一句' }, { id: 15, text: '第二句' }];
assert.equal(await executeUserReplyTurn({ ...params, run: { ...params.run, inputHighWatermark: 15 } }), 'committed');
assert.deepEqual(modelCalls.at(-1)[6].batchedUserMessageIds, [11, 15], '一次召唤将全部累积消息交给原回复流程');
assert.equal(modelCalls.at(-1)[6].forceAppendUserText, undefined);
assert.equal(modelCalls.at(-1)[6].canDeclineUserReply, true, '有真实待回消息的召唤可选择沉默');
assert.equal(modelCalls.length, 2);
const member = { id: 'ai', agentId: 'actor', name: 'AI', enableTools: true };
const details = { group: { id: 'group' }, members: [{ aiAssistantId: 'ai', agentId: 'actor', muted: false }] };
let taskClaimed = false, taskStatus;
let privateBlock = { assistantAt: null, userAt: null };
const { executeGroupSpeechTasks } = loadTypeScriptModule('src/features/chat/group/application/GroupSpeechTaskExecution.ts', {
  '../../reply/application/AutonomousReplyContract': loadTypeScriptModule('src/features/chat/reply/application/AutonomousReplyContract.ts'),
  '../../conversation/application/DirectChatBlocking': { getDirectChatBlock: async () => privateBlock },
  '../../conversation/domain/DirectChatBlock': loadTypeScriptModule('src/features/chat/conversation/domain/DirectChatBlock.ts'),
  '../../reply/domain/UserSummonIntent': intent,
  '../../messages/domain/chatMessageMetadata': { getMessageAttachments: () => [] },
  '../../messages/application/ChatMessageRuntime': { getChatMessageRuntimeDependencies: () => runtime },
  './ChatGroupRuntime': { getChatGroupRuntimeDependencies: () => ({ groups: {
    claimNextQueuedSpeechTask: async () => taskClaimed ? null : (taskClaimed = true, { id: 'task', aiAssistantId: 'ai', source: 'admin' }),
    getById: async () => details, isSpeechTaskCommitEligible: async () => true,
    updateSpeechTaskStatus: async (_id, status) => { taskStatus = status; },
  } }) },
  '../../messages/events/ChatEvents': { emitChatMessagesUpdated() {} },
  '../../reply/application/ProcessAIReply': { processAIReply: async (...args) => { modelCalls.push(args); args[5].onFinalReply(); } },
  './GroupAssistantTurnCommit': { createGroupSegmentedReplyPersistence: () => ({ getReplyOutput: () => ({ visibleReplyCommitted: true }) }) },
  './GroupSpeechExecutionAbort': { registerGroupSpeechAbort: () => () => {} },
  './GroupParticipantDirectory': { getGroupParticipantDirectory: async () => ({
    assistants: [{ assistantId: 'ai', displayName: 'AI' }], currentUser: { displayName: '用户' },
  }) },
});
await executeGroupSpeechTasks({ planId: 'plan', details, currentUserMessages: [], inputUpperBoundMessageId: 0,
  memberProfiles: new Map([['ai', member]]) });
assert.equal(modelCalls.at(-1)[1], intent.USER_SUMMON_INTENT, '没有新消息的群成员同样知道用户想要陪伴');
assert.equal(modelCalls.at(-1)[6].forceAppendUserText, true);
assert.equal(taskStatus, 'completed');

const invokeBlockedMember = () => {
  taskClaimed = false;
  return executeGroupSpeechTasks({ planId: 'plan', details, currentUserMessages: [{ id: 17, text: '群消息' }],
    inputUpperBoundMessageId: 17, memberProfiles: new Map([['ai', member]]) });
};
privateBlock = { assistantAt: '2026-12-01T00:00:00.000Z', userAt: null };
const beforeBlockedInvocation = modelCalls.length;
await invokeBlockedMember();
assert.equal(taskStatus, 'completed');
assert.equal(modelCalls.length, beforeBlockedInvocation + 1);
assert.match(modelCalls.at(-1)[6].privateChatBlockNotice, /你已拉黑用户/);
assert.match(modelCalls.at(-1)[6].privateChatBlockNotice, /你可以直接解除自己设下的拉黑/);
assert.doesNotMatch(modelCalls.at(-1)[6].privateChatBlockNotice, /用户设下的拉黑只能由用户解除/);
privateBlock = { assistantAt: null, userAt: '2026-12-01T00:00:00.000Z' };
await invokeBlockedMember();
assert.equal(taskStatus, 'completed');
assert.equal(modelCalls.length, beforeBlockedInvocation + 2);
assert.match(modelCalls.at(-1)[6].privateChatBlockNotice, /用户已拉黑你/);
assert.match(modelCalls.at(-1)[6].privateChatBlockNotice, /用户设下的拉黑只能由用户解除/);
assert.doesNotMatch(modelCalls.at(-1)[6].privateChatBlockNotice, /你可以直接解除自己设下的拉黑/);
assert.equal(modelCalls.at(-1)[6].toolAllowlist, undefined);
assert.ok(modelCalls.at(-1)[6].groupChat.declineSpeechInstruction);
assert.deepEqual(modelCalls.at(-1)[6].batchedUserMessageIds, [17]);

const { buildGroupAdminInput } = loadTypeScriptModule('src/features/chat/group/application/GroupAdminReplyParser.ts', {
  '../../reply/domain/UserSummonIntent': intent,
  '../../messages/domain/chatMessageMetadata': {}, '../../messages/domain/SharedChatRecord': {},
  '../../messages/domain/SharedMoment': {}, './GroupMentionModelText': {},
});
assert.ok(buildGroupAdminInput({ groupName: '群', memberAliases: [], candidateAliases: [], userMessages: [], recentMessages: [] })
  .includes(intent.USER_SUMMON_INTENT), '没有新消息的管理员也接收同一用户意图');
console.log('显式召唤、陪伴意图、累积输入和唯一宿主交接验证通过。');
