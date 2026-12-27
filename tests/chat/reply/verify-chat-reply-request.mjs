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

const projections = [];
let committed = false;
runtime.userReplyRequest.onPendingInputInTransaction = async (_tx, id, inputAt) => async () => {
  assert.ok(committed);
  projections.push([id, inputAt]);
};
runtime.turns.requestUserReply = async (id, observe) => {
  await observe({}, id, '2026-12-01T12:00:00Z', '2026-12-01T12:01:00Z');
  if (!accepted) throw new Error('召唤事务回滚');
  committed = true;
  return true;
};
await assert.rejects(requestUserReply('chat'), /召唤事务回滚/);
assert.deepEqual(projections, []);
accepted = true;
await requestUserReply('chat');
assert.deepEqual(projections, [['chat', '2026-12-01T12:00:00Z']], '带回复的召唤提交后才同步投影');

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
const member = { id: 'ai', agentId: 'actor', name: 'AI', enableTools: true, streamingReply: false, allowMultipleBubbles: false,
  thinkingMode: 'off', disableThinking: false };
const details = { group: { id: 'group', streamingReply: true, allowMultipleBubbles: true }, members: [{ aiAssistantId: 'ai', agentId: 'actor', muted: false }] };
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
    getById: async () => ({ ...details, group: { ...details.group, streamingReply: false, allowMultipleBubbles: false } }), isSpeechTaskCommitEligible: async () => true,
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
await executeGroupSpeechTasks({ planId: 'plan', details, supportsMultipleBubbles: false, currentUserMessages: [], inputUpperBoundMessageId: 0,
  memberProfiles: new Map([['ai', member]]) });
assert.equal(modelCalls.at(-1)[2].thinkingMode, 'off');
assert.equal(modelCalls.at(-1)[2].disableThinking, undefined, '群成员发言不再向出站传旧布尔 disableThinking');
assert.equal(modelCalls.at(-1)[1], intent.USER_SUMMON_INTENT, '没有新消息的群成员同样知道用户想要陪伴');
assert.equal(modelCalls.at(-1)[6].forceAppendUserText, true);
const { resolveAIReplyPolicy } = loadTypeScriptModule('src/features/chat/reply/application/ReplyPolicy.ts');
const groupPolicy = () => resolveAIReplyPolicy(modelCalls.at(-1)[2], modelCalls.at(-1)[6]);
assert.equal(groupPolicy().modelTransport, 'stream', '群偏好优先于个人设置，不跟随每位成员重读的最新群资料');
assert.equal(groupPolicy().bubbleDeliveryMode, 'single-bubble', '主题限制在首次投影前生效');
assert.equal(taskStatus, 'completed');

const invokeBlockedMember = () => {
  taskClaimed = false;
  return executeGroupSpeechTasks({ planId: 'plan', details, supportsMultipleBubbles: true, currentUserMessages: [{ id: 17, text: '群消息' }],
    inputUpperBoundMessageId: 17, memberProfiles: new Map([['ai', member]]) });
};
privateBlock = { assistantAt: '2026-12-01T00:00:00.000Z', userAt: null };
const beforeBlockedInvocation = modelCalls.length;
await invokeBlockedMember();
assert.equal(taskStatus, 'completed');
assert.equal(modelCalls.length, beforeBlockedInvocation + 1);
assert.equal(groupPolicy().bubbleDeliveryMode, 'multi-bubble', '换回支持分段的主题后恢复群设置');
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

// 角色 thinkingMode 经私聊/页面配置映射到真实出站请求：default 不发开关且保留回放，off 关闭开关并关闭回放。
const reasoningModule = loadTypeScriptModule('src/platform/ai/reasoning.ts');
const chatReplyRuntime = loadTypeScriptModule('src/features/chat/reply/application/ChatReplyRuntime.ts', {
  '@platform/ai': reasoningModule,
  '@shared/prompt': { DEFAULT_PRIVATE_CONTEXT_PRIMARY_LIMIT: 20 },
  './ChatReplyRuntimeDependencies': { getChatReplyRuntimeDependencies: () => ({}) },
  './ChatReplyErrors': { saveErrorMessage() {} },
  './ChatReplyMetadata': { deriveRuntimeCapabilities: () => [] },
  './ReplyPolicy': { canUseToolsInRuntimeContext: () => false },
});
const { buildAIRequestConfig } = loadTypeScriptModule('src/features/chat/presentation/messages/components/chatTypes.ts', {
  '../../../messages/domain/chatMessageMetadata': { parseMessageMetadata: () => null },
  '@features/assistants': { getAssistantDisplayName: () => 'AI' },
});
const baseURLModule = loadTypeScriptModule('src/platform/ai/baseUrl.ts');
const { BaseAIClient } = loadTypeScriptModule('src/platform/ai/BaseAIClient.ts', {
  './OpenAIMessageDecoder': loadTypeScriptModule('src/platform/ai/OpenAIMessageDecoder.ts'),
  './reasoning': reasoningModule,
  './VisionRequestImages': loadTypeScriptModule('src/platform/ai/VisionRequestImages.ts', {
    '@shared/runtime/abortSignal': loadTypeScriptModule('src/shared/runtime/abortSignal.ts'),
    '@shared/runtime/RuntimeSlot': loadTypeScriptModule('src/shared/runtime/RuntimeSlot.ts'),
  }),
  './HttpExchangeCapture': { beginAIHttpCapture: async () => null },
  './baseUrl': baseURLModule,
  './errorMapping': loadTypeScriptModule('src/platform/ai/errorMapping.ts'),
});
const { createAIClient } = loadTypeScriptModule('src/platform/ai/OpenAIClient.ts', { './BaseAIClient': { BaseAIClient } });
const wireBodies = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (_url, init) => {
  wireBodies.push(JSON.parse(init.body));
  return Response.json({ choices: [{ message: { content: '好' }, finish_reason: 'stop' }] });
};
try {
  const interactionProfile = { enableAssistantMessageSegmentation: false, preferStreamingReply: false };
  for (const thinkingMode of ['default', 'on', 'off']) {
    const profile = { ...member, model: 'qwen3-32b', apiBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiKey: 'fixture-key', thinkingMode, disableThinking: thinkingMode !== 'off', streamingReply: false };
    const replyConfig = chatReplyRuntime.buildAssistantReplyModelConfig(profile, interactionProfile);
    assert.equal(replyConfig.thinkingMode, thinkingMode);
    assert.equal(replyConfig.disableThinking, undefined);
    const pageConfig = buildAIRequestConfig(profile);
    assert.equal(pageConfig.thinkingMode, thinkingMode);
    assert.equal(pageConfig.disableThinking, undefined);
    for (const config of [replyConfig, pageConfig]) {
      const replayTarget = chatReplyRuntime.resolveChatHistoryReplayTarget(config, { triggerSource: 'chat' });
      if (thinkingMode === 'off') assert.equal(replayTarget, undefined, 'off 关闭历史回放');
      else assert.ok(replayTarget, `${thinkingMode} 保留历史回放`);
      const client = createAIClient(chatReplyRuntime.buildReplyAIClientConfig(config, { systemPrompt: '系统' }));
      const before = wireBodies.length;
      assert.equal((await client.chat([{ role: 'user', content: '你好' }])).success, true);
      assert.equal(wireBodies.length, before + 1);
      if (thinkingMode === 'default') assert.equal(Object.hasOwn(wireBodies.at(-1), 'enable_thinking'), false);
      if (thinkingMode === 'on') assert.deepEqual(wireBodies.at(-1).enable_thinking, true);
      if (thinkingMode === 'off') assert.deepEqual(wireBodies.at(-1).enable_thinking, false);
    }
  }
  // 同名别名的协议由该角色当前连接提供，切换后不能沿用前一个客户端的格式。
  const alias = { ...member, model: 'alias', apiBaseUrl: 'https://relay.example/v1', apiKey: 'fixture-key',
    thinkingMode: 'on', reasoningEffort: 'high', thinkingPolicy: { format: 'enable_thinking' } };
  for (const config of [chatReplyRuntime.buildAssistantReplyModelConfig(alias, interactionProfile), buildAIRequestConfig(alias)]) {
    const client = createAIClient(chatReplyRuntime.buildReplyAIClientConfig(config, { systemPrompt: '系统' }));
    assert.equal((await client.chat([{ role: 'user', content: '你好' }])).success, true);
    const body = wireBodies.at(-1);
    assert.equal(body.model, 'alias');
    assert.equal(body.enable_thinking, true);
    assert.equal(body.reasoning_effort, 'high');
    assert.equal(Object.hasOwn(body, 'reasoning'), false);
  }
  const next = chatReplyRuntime.buildAssistantReplyModelConfig({
    ...alias, apiBaseUrl: 'https://other.example/v1', thinkingPolicy: { format: 'none' },
  }, interactionProfile);
  const nextClient = createAIClient(chatReplyRuntime.buildReplyAIClientConfig(next, { systemPrompt: '系统' }));
  assert.equal((await nextClient.chat([{ role: 'user', content: '你好' }])).success, true);
  assert.equal(wireBodies.at(-1).model, 'alias');
  for (const key of ['enable_thinking', 'thinking', 'reasoning_effort', 'reasoning']) {
    assert.equal(Object.hasOwn(wireBodies.at(-1), key), false, `新连接禁用思考参数后不发送 ${key}`);
  }
} finally {
  globalThis.fetch = originalFetch;
}
console.log('显式召唤、陪伴意图、累积输入和唯一宿主交接验证通过。');
