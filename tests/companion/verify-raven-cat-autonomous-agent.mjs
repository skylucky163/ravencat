import assert from 'node:assert/strict';
import { loadTypeScriptModule as loadModule, readRepoFile as read } from '../helpers/load-typescript-module.mjs';

// ---------------------------------------------------------------------------
// 公共 Host autonomous bootstrap：assistant / session / transcript / tool
// exposure / runPreparation / gateway / 行动记录 / runVisibleAgent。
// ---------------------------------------------------------------------------
const bootstrapPath = 'src/features/companion/application/RunHostAutonomousAgent.ts';
let runtimeDependencies;
let gatewayParams;
class TestModelGateway {
  constructor(params) {
    gatewayParams = params;
  }
}
let themePreferStreaming = false;
const reasoningModule = loadModule('src/platform/ai/reasoning.ts', { './types': {} });
const chatReplyPolicy = loadModule('src/features/chat/reply/application/ReplyPolicy.ts');
const chatReplyRuntimePure = loadModule('src/features/chat/reply/application/ChatReplyRuntime.ts', {
  '@platform/ai': reasoningModule,
  '@shared/prompt': { DEFAULT_PRIVATE_CONTEXT_PRIMARY_LIMIT: 20 },
  './ChatReplyRuntimeDependencies': { getChatReplyRuntimeDependencies: () => runtimeDependencies },
  './ChatReplyErrors': { saveErrorMessage() {} },
  './ChatReplyMetadata': { deriveRuntimeCapabilities: () => [] },
  './ReplyPolicy': chatReplyPolicy,
});
const chatModelPolicyExports = {
  buildAssistantReplyModelConfig: chatReplyRuntimePure.buildAssistantReplyModelConfig,
  resolveChatHistoryReplayTarget: chatReplyRuntimePure.resolveChatHistoryReplayTarget,
  buildReplyAIClientConfig: chatReplyRuntimePure.buildReplyAIClientConfig,
  resolveRoleModelTransport: chatReplyPolicy.resolveRoleModelTransport,
};
const themeStorageMock = { loadStoredThemeId: async () => 'test-theme' };
const themeRegistryMock = { getThemeById: id => ({ id }) };
const themeVariantsMock = {
  getChatInteractionProfile: () => ({
    enableAssistantMessageSegmentation: false,
    preferStreamingReply: themePreferStreaming,
  }),
};
const bootstrapModule = loadModule(bootstrapPath, {
  '@features/chat': chatModelPolicyExports,
  '@shared/theme/themeStorage': themeStorageMock,
  '@shared/theme/themeRegistry': themeRegistryMock,
  '@shared/theme/themeVariants': themeVariantsMock,
  '@shared/aiTools': {
    applyHostModelRunToolExposure: (allowed, preparation) => [
      ...allowed.filter((name) => !preparation.managedToolNames.includes(name)),
      ...preparation.dynamicAllowedToolNames,
    ],
  },
  '@platform/ai': { createAIClient: (config) => ({ config }) },
  '@platform/agentRuntime': { BaseAIClientAgentModelGateway: TestModelGateway },
  './CompanionRuntimeDependencies': {
    getCompanionRuntimeDependencies: () => runtimeDependencies,
  },
});
const { runHostAutonomousAgent } = bootstrapModule;
const { ToolContext } = loadModule('src/shared/aiTools/ToolContext.ts', {});

const assistant = {
  id: 'host-ai', agentId: 'host-agent', name: 'Raven', model: 'test-model',
  apiKey: 'key', apiBaseUrl: 'https://example.test', systemPrompt: 'persona',
  temperature: 0.7, topP: 1, maxTokens: 2000, enableTools: true,
  thinkingMode: 'on', disableThinking: false, reasoningEffort: 'auto', streamingReply: false,
  allowMultipleBubbles: true, isHostAI: true, isBlocked: false,
  privateContextPrimaryLimit: 12, privateContextSecondaryLimit: 4,
  groupContextPrimaryLimit: 30, groupContextSecondaryLimit: 8,
};
let activeSession = { id: 'real-session', aiAssistantId: 'host-ai', name: '真实会话' };
let transcriptVersion = 1;
let capturedRunRequest;
let capturedPromptParams;
let preparationReads = 0;
let privateChatBlockNotice = '';
let chatInput;
const createdToolContexts = [];

runtimeDependencies = {
  runPreparation: {
    prepare: async (input) => {
      preparationReads += 1;
      return {
        additionalPromptBlocks: [{ togetherListeningSnapshot: 'Song A' }],
        managedToolNames: [
          'invite_listening_together',
          'respond_to_listening_invitation',
          'leave_listening_together',
        ],
        dynamicAllowedToolNames: input.persistentAllowedToolNames.length > 0 ? ['invite_listening_together'] : [],
      };
    },
  },
  repositories: {
    assistants: { getById: async () => assistant },
  },
  chat: {
    // 每个 AI 只有一个 canonical conversation：缺失时 resolve 会创建，
    // 语义等价于旧的 ensure（不再存在 active/alternate session 选择）。
    resolveCanonicalConversation: async () => activeSession ?? {
      id: 'ensured-session', aiAssistantId: 'host-ai', name: '自动创建会话',
    },
    listRecentTranscript: async () => [
      { role: 'user', text: `latest-user-${transcriptVersion}`, createdAt: '2026-08-30T07:00:00Z' },
      { role: 'assistant', text: `latest-assistant-${transcriptVersion}`, createdAt: '2026-08-30T07:01:00Z' },
      { role: 'system', text: 'timeline-only-system', createdAt: '2026-08-30T07:02:00Z' },
    ],
    runVisibleAgent: async (request) => {
      const prepared = await request.prepare(new AbortController().signal, privateChatBlockNotice, chatInput);
      capturedRunRequest = { ...request, ...prepared };
      return {
        runId: request.runId,
        taskId: capturedRunRequest.request.task.id,
        status: 'completed', terminalCode: 'COMPLETED', finalText: 'internal only',
        history: [], steps: [], stepCount: 1, toolCallCount: 0,
      };
    },
  },
  tools: {
    resolveMcpExposure: async (assistantId) => {
      assert.equal(assistantId, 'host-ai', '主动任务必须按实际 owner AI 解析 MCP 暴露面');
      return {
        allowedToolNames: ['mcp.service.lookup'],
        services: [{ name: 'service', description: 'test service' }],
      };
    },
    resolveAllowedNames: async () => ['normal_host_tool', 'create_ai_schedule'],
    getRuntimeAllowedNames: (config) => [...config.allowedToolNames],
    buildDescription: (names) => names.length > 0 ? `tools:${names.join(',')}` : '',
    createContext: (params) => {
      createdToolContexts.push(params);
      return new ToolContext({ ...params, repositories: {} });
    },
  },
  prompt: {
    assembleChatPromptPack: async (params) => {
      capturedPromptParams = params;
      return { systemPrompt: 'same-chat-system', modelMessages: params.applicationTurnInput ?? [{ role: 'user', content: params.currentInput }] };
    },
  },
};

const triggeredAt = '2026-08-30T08:00:05.000Z';
const scheduleBlock = {
  definitionId: 'context.raven_cat_ai_schedule',
  content: '日程到期，看看最近的对话。',
};

const firstResult = await runHostAutonomousAgent({
  sessionId: 'real-session',
  runId: 'run-autonomous',
  ownerAIId: 'host-ai',
  triggeredAt,
  correlationId: 'schedule-claimed',
  scenarioId: 'raven_cat.ai_schedule_trigger',
  triggerSource: 'raven_cat_ai_schedule',
  triggerReason: 'ai_schedule',
  relatedEntityType: 'raven_cat_ai_schedule',
  relatedEntityId: 'schedule-claimed',
  taskGoal: '日程到期，根据最新上下文决定是否行动。',
  taskSource: 'raven_cat_ai_schedule',
  additionalPromptBlocks: [scheduleBlock],
});
assert.equal(firstResult.finalText, 'internal only');
assert.equal(capturedRunRequest.aiConfig.allowMultipleBubbles, false, '日程发言也遵循主题的单气泡限制');
assert.equal(capturedRunRequest.runId, 'run-autonomous');
assert.equal(capturedRunRequest.request.task.source, 'raven_cat_ai_schedule');
assert.equal(capturedRunRequest.request.task.assistantId, 'host-ai');
assert.equal(capturedRunRequest.request.task.sessionId, 'real-session');
assert.deepEqual(capturedRunRequest.request.task.allowedToolNames, [
  'normal_host_tool', 'create_ai_schedule', 'mcp.service.lookup', 'invite_listening_together',
]);
assert.equal(capturedRunRequest.finalAssistantPolicy, 'autonomous_reply');
assert.deepEqual(
  {
    triggerSource: capturedRunRequest.runtimeContext.triggerSource,
    triggerReason: capturedRunRequest.runtimeContext.triggerReason,
    relatedEntityType: capturedRunRequest.runtimeContext.relatedEntityType,
    relatedEntityId: capturedRunRequest.runtimeContext.relatedEntityId,
    replyRunId: capturedRunRequest.runtimeContext.replyRunId,
  },
  {
    triggerSource: 'raven_cat_ai_schedule',
    triggerReason: 'ai_schedule',
    relatedEntityType: 'raven_cat_ai_schedule',
    relatedEntityId: 'schedule-claimed',
    replyRunId: 'run-autonomous',
  },
);
assert.equal(preparationReads, 1, '一次 autonomous run 只能准备一份 Together Listening snapshot');
assert.deepEqual(gatewayParams.initialMessages, [{ role: 'user', content: capturedPromptParams.currentInput }]);
assert.equal(capturedPromptParams.sessionId, 'real-session');
assert.equal(capturedPromptParams.currentInput, '');
assert.equal(capturedPromptParams.runtimeContext.inputSource, 'application');
assert.equal(capturedPromptParams.recentWindowLimit, assistant.privateContextPrimaryLimit);
assert.equal(capturedPromptParams.aiConfig.groupContextSecondaryLimit, assistant.groupContextSecondaryLimit);
assert.deepEqual(capturedPromptParams.additionalBlocks, [scheduleBlock, { togetherListeningSnapshot: 'Song A' }]);
assert.equal(capturedRunRequest.request.task.modelTransport, 'complete', '角色显式关闭流式时自主唤醒必须走 complete');
assert.deepEqual(capturedPromptParams.replayTarget, {
  assistantId: 'host-ai', endpoint: 'https://example.test/', model: 'test-model',
}, '自主唤醒必须携带与普通单聊一致的回放目标');
assert.equal(gatewayParams.client.config.baseURL, assistant.apiBaseUrl);
assert.equal(gatewayParams.client.config.temperature, 0.7);
assert.equal(gatewayParams.client.config.topP, 1);
assert.equal(gatewayParams.client.config.maxTokens, 2000);
assert.equal(gatewayParams.client.config.thinkingMode, 'on');
assert.equal(gatewayParams.client.config.disableThinking, undefined, 'thinkingMode 存在时不再向客户端传旧布尔');
assert.equal(gatewayParams.client.config.reasoningEffort, 'auto');
const unblockedPrompt = capturedPromptParams;
const unblockedTools = capturedRunRequest.request.task.allowedToolNames;
assert.match(capturedPromptParams.toolContext.buildExplanationText(), /日程/);

activeSession = null;
transcriptVersion = 2;
privateChatBlockNotice = '你已拉黑用户。本轮的私聊正文不会投递。';
await runHostAutonomousAgent({
  sessionId: 'ensured-session',
  runId: 'run-without-session', ownerAIId: 'host-ai', triggeredAt,
  correlationId: 'schedule-claimed', scenarioId: 'raven_cat.ai_schedule_trigger',
  triggerSource: 'raven_cat_ai_schedule', triggerReason: 'ai_schedule',
  relatedEntityType: 'raven_cat_ai_schedule', relatedEntityId: 'schedule-claimed',
  taskGoal: 'goal', taskSource: 'raven_cat_ai_schedule', additionalPromptBlocks: [scheduleBlock],
});
assert.equal(capturedRunRequest.request.task.sessionId, 'ensured-session');
assert.equal(capturedPromptParams.runtimeContext.privateChatBlockNotice, privateChatBlockNotice);
assert.deepEqual(capturedPromptParams.aiConfig, unblockedPrompt.aiConfig);
assert.deepEqual(capturedPromptParams.additionalBlocks, unblockedPrompt.additionalBlocks);
assert.deepEqual(capturedRunRequest.request.task.allowedToolNames, unblockedTools);
privateChatBlockNotice = '';
assert.equal(createdToolContexts.at(-1).sessionId, 'ensured-session');
assert.deepEqual(gatewayParams.initialMessages, [{ role: 'user', content: capturedPromptParams.currentInput }]);

activeSession = { id: 'real-session', aiAssistantId: 'host-ai', name: '真实会话' };
// 撤销主理后，原日程仍归同一位 AI，提示中的触发原因也要跟随实际身份。
assistant.isHostAI = false;
chatInput = { userMessages: [{ id: 42 }], turnInputMessages: [{ role: 'user', content: '就这样', sourceMessageId: 42 }] };
await runHostAutonomousAgent({
  sessionId: 'real-session',
  runId: 'run-latest-context', ownerAIId: 'host-ai', triggeredAt,
  correlationId: 'schedule-claimed', scenarioId: 'raven_cat.ai_schedule_trigger',
  triggerSource: 'raven_cat_ai_schedule', triggerReason: 'ai_schedule',
  relatedEntityType: 'raven_cat_ai_schedule', relatedEntityId: 'schedule-claimed',
  taskGoal: 'goal', taskSource: 'raven_cat_ai_schedule', additionalPromptBlocks: [scheduleBlock],
});
assert.deepEqual(gatewayParams.initialMessages, chatInput.turnInputMessages);
assert.deepEqual(capturedPromptParams.runtimeContext.batchedUserMessageIds, [42]);
chatInput = undefined;
assert.equal(capturedPromptParams.sessionId, 'real-session');
const explanation = capturedPromptParams.toolContext.buildExplanationText();
assert.match(explanation, /日程/);
assert.doesNotMatch(explanation, /主理/);
assistant.isHostAI = true;

// 角色流式三态与主题默认的正交矩阵；同时验证关闭思考与固定思考模型的回放目标裁决。
for (const [streamingReply, preferStreaming, expectedTransport] of [
  [false, false, 'complete'], [false, true, 'complete'],
  [true, false, 'stream'], [true, true, 'stream'],
  [null, false, 'complete'], [null, true, 'stream'],
]) {
  assistant.streamingReply = streamingReply;
  themePreferStreaming = preferStreaming;
  await runHostAutonomousAgent({
    sessionId: 'real-session', runId: 'run-transport-matrix', ownerAIId: 'host-ai', triggeredAt,
    correlationId: 'schedule-matrix', scenarioId: 'chat.private_reply',
    triggerSource: 'raven_cat_longing', triggerReason: 'longing',
    relatedEntityType: 'raven_cat_longing', relatedEntityId: 'run-transport-matrix',
    taskGoal: 'goal', taskSource: 'raven_cat_longing', additionalPromptBlocks: [],
  });
  assert.equal(capturedRunRequest.request.task.modelTransport, expectedTransport,
    `streamingReply=${streamingReply} 主题默认=${preferStreaming} 的自主传输`);
}
assistant.streamingReply = false;
// 思念与 AI 日程自主唤醒均继承角色 thinkingMode：出站与回放裁决一致，且 thinkingMode 优先于旧布尔。
assistant.thinkingPolicy = { supportedParameters: ['reasoning'] };
for (const [triggerSource, taskSource, triggerReason] of [
  ['raven_cat_longing', 'raven_cat_longing', 'longing'],
  ['raven_cat_ai_schedule', 'raven_cat_ai_schedule', 'ai_schedule'],
]) {
  for (const thinkingMode of ['default', 'on', 'off']) {
    assistant.thinkingMode = thinkingMode;
    assistant.disableThinking = thinkingMode === 'default' ? true : thinkingMode !== 'off';
    await runHostAutonomousAgent({
      sessionId: 'real-session', runId: `run-thinking-${thinkingMode}-${triggerSource}`, ownerAIId: 'host-ai', triggeredAt,
      correlationId: 'schedule-thinking', scenarioId: 'chat.private_reply',
      triggerSource, triggerReason,
      relatedEntityType: taskSource, relatedEntityId: 'schedule-thinking',
      taskGoal: 'goal', taskSource, additionalPromptBlocks: [],
    });
    assert.equal(capturedRunRequest.aiConfig.thinkingMode, thinkingMode);
    assert.equal(capturedRunRequest.aiConfig.disableThinking, undefined);
    assert.equal(gatewayParams.client.config.thinkingMode, thinkingMode);
    assert.deepEqual(gatewayParams.client.config.thinkingPolicy, assistant.thinkingPolicy);
    assert.equal(gatewayParams.client.config.disableThinking, undefined);
    if (thinkingMode === 'off') {
      assert.equal(capturedPromptParams.replayTarget, undefined, '可关闭模型关闭思考时不构造回放目标');
    } else {
      assert.deepEqual(capturedPromptParams.replayTarget, {
        assistantId: 'host-ai', endpoint: 'https://example.test/', model: 'test-model',
      }, `${thinkingMode} 保留历史回放目标`);
    }
  }
}
assistant.thinkingMode = 'off';
delete assistant.thinkingPolicy;
assistant.disableThinking = true;
assistant.apiBaseUrl = 'https://api.moonshot.cn/v1';
assistant.model = 'kimi-k3';
await runHostAutonomousAgent({
  sessionId: 'real-session', runId: 'run-kimi-fixed', ownerAIId: 'host-ai', triggeredAt,
  correlationId: 'schedule-kimi-fixed', scenarioId: 'raven_cat.ai_schedule_trigger',
  triggerSource: 'raven_cat_ai_schedule', triggerReason: 'ai_schedule',
  relatedEntityType: 'raven_cat_ai_schedule', relatedEntityId: 'schedule-kimi-fixed',
  taskGoal: 'goal', taskSource: 'raven_cat_ai_schedule', additionalPromptBlocks: [],
});
assert.deepEqual(capturedPromptParams.replayTarget, {
  assistantId: 'host-ai', endpoint: 'https://api.moonshot.cn/v1', model: 'kimi-k3',
}, '固定思考模型保存关闭偏好时仍构造回放目标');
assert.equal(gatewayParams.client.config.thinkingMode, 'off');
assistant.apiBaseUrl = 'https://example.test';
assistant.model = 'test-model';
assistant.thinkingMode = 'on';
assistant.disableThinking = false;
assistant.streamingReply = null;
themePreferStreaming = false;

// 悬浮消息配置补齐 thinkingMode 与 reasoningEffort，经同一 Chat 映射保持一致的出站与回放裁决。
const { buildCompanionAIRequestConfig } = loadModule('src/features/companion/application/CompanionConversationTarget.ts', {
  '@shared/theme/themeStorage': { loadChatSegmentationSupport: async () => true },
  './CompanionRuntimeDependencies': { getCompanionRuntimeDependencies: () => ({}) },
});
for (const thinkingMode of ['default', 'on', 'off']) {
  const thinkingPolicy = { format: 'enable_thinking' };
  const companionConfig = await buildCompanionAIRequestConfig({ ...assistant, thinkingMode, thinkingPolicy, reasoningEffort: 'high' });
  assert.equal(companionConfig.thinkingMode, thinkingMode);
  assert.equal(companionConfig.reasoningEffort, 'high');
  const clientConfig = chatReplyRuntimePure.buildReplyAIClientConfig(companionConfig, { systemPrompt: 'persona' });
  assert.equal(clientConfig.thinkingMode, thinkingMode);
  assert.deepEqual(clientConfig.thinkingPolicy, thinkingPolicy);
  assert.equal(clientConfig.disableThinking, undefined);
  assert.equal(clientConfig.reasoningEffort, 'high');
  const replayTarget = chatReplyRuntimePure.resolveChatHistoryReplayTarget(companionConfig, { triggerSource: 'user' });
  if (thinkingMode === 'off') assert.equal(replayTarget, undefined);
  else assert.deepEqual(replayTarget, { assistantId: 'host-ai', endpoint: 'https://example.test/', model: 'test-model' });
}

// ---------------------------------------------------------------------------
// 日程提供触发事实，自主回合复用单聊的执行流程。
// ---------------------------------------------------------------------------
const autonomousReplyContract = loadModule('src/features/chat/reply/application/AutonomousReplyContract.ts', {});
const promptBlocks = loadModule('src/features/companion/application/CompanionPromptBlocks.ts', {
  '@features/chat': autonomousReplyContract,
});
assistant.enableTools = false;
await runHostAutonomousAgent({
  sessionId: 'real-session',
  runId: 'run-without-tools', ownerAIId: 'host-ai', triggeredAt,
  correlationId: 'schedule-no-tools', scenarioId: 'raven_cat.ai_schedule_trigger',
  triggerSource: 'raven_cat_ai_schedule', triggerReason: 'ai_schedule',
  relatedEntityType: 'raven_cat_ai_schedule', relatedEntityId: 'schedule-no-tools',
  taskGoal: 'goal', taskSource: 'raven_cat_ai_schedule',
  additionalPromptBlocks: [{ content: promptBlocks.COMPANION_AI_SCHEDULE_TRIGGER_RULES }],
});
assert.deepEqual(capturedRunRequest.request.task.allowedToolNames, []);
assert.equal(capturedPromptParams.toolsDescription, '');
assert.deepEqual(capturedPromptParams.mcpServices, []);
assert.doesNotMatch(capturedPromptParams.currentInput, /update_ai_schedule|调用.*工具|Registry/);
assistant.enableTools = true;
let capturedScheduleInput;
const scheduleWrapper = loadModule('src/features/companion/application/RunAIScheduleAutonomousAgent.ts', {
  './CompanionRuntimeDependencies': { getCompanionRuntimeDependencies: () => ({ repositories: {
    aiSchedules: { listUnanswered: async () => [] },
    companionSettings: { ensureDefault: async () => ({ followUpEnabled: false, followUpIntervalMinutes: 10 }) },
  } }) },
  './CompanionPromptBlocks': promptBlocks,
  './RunHostAutonomousAgent': {
    runHostAutonomousAgent: async (input) => { capturedScheduleInput = input; return { terminalCode: 'COMPLETED' }; },
  },
});
await scheduleWrapper.runAIScheduleAutonomousAgent({
  sessionId: 'real-session',
  runId: 'run-s', claimedSchedule: {
    scheduleId: 'schedule-x', ownerAIId: 'host-ai', remindAt: '2026-09-13T09:00:00.000Z', triggerKind:'scheduled', recurrence:null,
    summary: '考试', details: '数据库考试', sourceExcerpt: '用户说上午有考试',
  }, triggeredAt,
});
assert.equal(capturedScheduleInput.scenarioId, 'raven_cat.ai_schedule_trigger');
assert.equal(capturedScheduleInput.triggerSource, 'raven_cat_ai_schedule');
assert.equal(capturedScheduleInput.triggerReason, 'ai_schedule');
assert.equal(capturedScheduleInput.relatedEntityType, 'raven_cat_ai_schedule');
assert.equal(capturedScheduleInput.relatedEntityId, 'schedule-x');
assert.equal(capturedScheduleInput.taskSource, 'raven_cat_ai_schedule');
const scheduleContext = capturedScheduleInput.additionalPromptBlocks.find(
  (block) => block.definitionId === 'context.raven_cat_ai_schedule',
);
for (const fact of ['schedule-x', '2026-09-13T09:00:00.000Z', '考试', '数据库考试', '用户说上午有考试', triggeredAt]) {
  assert.ok(scheduleContext.content.includes(fact), `AI Schedule 机器上下文缺少触发事实：${fact}`);
}

const configureSource = read('src/host/composition/configureCompanionRuntime.ts');
assert.match(configureSource, /runVisibleAgent:\s*runChatVisibleAgent/);
assert.match(configureSource, /assembleChatPromptPack:\s*assembleResolvedChatPromptPack/);
assert.doesNotMatch(configureSource, /new AgentRuntime/);

// 06D：私聊静默布尔判定与原实现逐分支严格等价，并拆出精确原因码。
{
  const { AUTONOMOUS_SILENT_REPLY: marker, isInvalidPrivateChatSilence, privateChatSilenceRejectionReason,
    readPrivateChatSilenceReason } = autonomousReplyContract;
  const legacyInvalid = (turn) => {
    if (turn.finishReason === 'cancelled') return false;
    const text = turn.assistantText.trim();
    const stoppedEarly = turn.finishReason === 'length' || turn.finishReason === 'content_filter';
    if (text.startsWith(marker)) {
      return !readPrivateChatSilenceReason(text) || stoppedEarly || turn.toolCalls.length > 0;
    }
    return text.length > 0 && marker.startsWith(text) && (stoppedEarly || text.length > 2);
  };
  const texts = [
    '', '普通回复', `[`, `[[`, `[[N`, `[[NO_MESS`, '  [[NO_MESS  ', marker, `${marker}\n理由`, `${marker}\n`,
    `${marker}正文不换行${'字'.repeat(43)}`, `${marker}\n第一行\n第二行`, `${'正文'.repeat(30)}\n${marker}`,
  ];
  const toolSets = [[], [{ id: 't1' }]];
  for (const finishReason of ['stop', 'length', 'content_filter', 'cancelled']) {
    for (const assistantText of texts) {
      for (const toolCalls of toolSets) {
        const turn = { assistantText, finishReason, toolCalls };
        const reason = privateChatSilenceRejectionReason(turn);
        assert.equal(isInvalidPrivateChatSilence(turn), legacyInvalid(turn), `布尔等价：${finishReason} ${assistantText}`);
        assert.equal(reason !== null, legacyInvalid(turn));
      }
    }
  }
  assert.equal(privateChatSilenceRejectionReason({
    assistantText: `${marker}正文不换行${'字'.repeat(43)}`, finishReason: 'length', toolCalls: [{ id: 't1' }],
  }), 'private_silence_with_tools', '标记前缀长正文 + 1 工具 + 截断同时满足时优先命中 private_silence_with_tools');
  assert.equal(privateChatSilenceRejectionReason({
    assistantText: `${marker}\n理由`, finishReason: 'length', toolCalls: [],
  }), 'private_silence_truncated');
  assert.equal(privateChatSilenceRejectionReason({
    assistantText: marker, finishReason: 'stop', toolCalls: [],
  }), 'private_silence_missing_reason');
}

console.log('已验证日程唤醒使用最新上下文、真实会话及共用执行流程。');
