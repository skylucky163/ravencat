/** 组装 Chat 回复运行时的工具上下文、Prompt 包和工具配置，并按触发场景选择 Prompt。 */
import { resolveThinkingDisabled } from '@platform/ai';
import type { AIProfile } from '@features/assistants';
import type { ChatInteractionProfile } from '@shared/theme';
import type { IMessageRepository } from '../../messages/domain/MessageRepository';
import type { AIToolsConfig, ToolContext } from '@shared/aiTools';
import { getChatReplyRuntimeDependencies } from './ChatReplyRuntimeDependencies';
import { saveErrorMessage } from './ChatReplyErrors';
import { deriveRuntimeCapabilities } from './ChatReplyMetadata';
import type {
  AIReplyConfig,
  AIReplyRuntimeContext,
  ProcessAIReplyCallbacks,
} from './ChatReplyTypes';
import { DEFAULT_PRIVATE_CONTEXT_PRIMARY_LIMIT, type PromptReplayTarget } from '@shared/prompt';
import { canUseToolsInRuntimeContext } from './ReplyPolicy';

export type AssistantReplyModelProfile = Pick<AIProfile,
  | 'id' | 'agentId' | 'name' | 'avatar' | 'model' | 'apiKey' | 'apiBaseUrl' | 'systemPrompt'
  | 'gender' | 'age' | 'signature' | 'temperature' | 'topP' | 'thinkingMode' | 'disableThinking' | 'thinkingPolicy' | 'reasoningEffort'
  | 'maxTokens' | 'maxTokensField' | 'privateContextPrimaryLimit' | 'privateContextSecondaryLimit'
  | 'groupContextPrimaryLimit' | 'groupContextSecondaryLimit' | 'enableTools' | 'allowMultipleBubbles'
  | 'streamingReply' | 'isHostAI' | 'isBlocked'
>;

/**
 * 普通私聊与自主唤醒共用的角色模型配置映射。
 * 角色 streamingReply 显式 true/false 优先，null 继承主题全局流式默认；气泡分段同理。
 */
export function buildAssistantReplyModelConfig(
  assistant: AssistantReplyModelProfile,
  interactionProfile: ChatInteractionProfile,
): AIReplyConfig {
  return {
    id: assistant.id,
    agentId: assistant.agentId,
    name: assistant.name,
    avatar: assistant.avatar,
    model: assistant.model,
    apiKey: assistant.apiKey || '',
    apiBaseUrl: assistant.apiBaseUrl || '',
    systemPrompt: assistant.systemPrompt || undefined,
    gender: assistant.gender,
    age: assistant.age,
    signature: assistant.signature,
    temperature: assistant.temperature,
    topP: assistant.topP,
    thinkingMode: assistant.thinkingMode,
    thinkingPolicy: assistant.thinkingPolicy,
    reasoningEffort: assistant.reasoningEffort,
    maxTokens: assistant.maxTokens,
    maxTokensField: assistant.maxTokensField,
    privateContextPrimaryLimit: assistant.privateContextPrimaryLimit,
    privateContextSecondaryLimit: assistant.privateContextSecondaryLimit,
    groupContextPrimaryLimit: assistant.groupContextPrimaryLimit,
    groupContextSecondaryLimit: assistant.groupContextSecondaryLimit,
    enableTools: assistant.enableTools,
    allowMultipleBubbles: interactionProfile.enableAssistantMessageSegmentation
      ? assistant.allowMultipleBubbles : false,
    enableStreamingReply: assistant.streamingReply ?? interactionProfile.preferStreamingReply,
    isHostAI: assistant.isHostAI,
    isBlocked: assistant.isBlocked,
  };
}

/**
 * 单聊历史原始推理回放目标。仅排除 ledger、邮件、时刻点名与关闭思考的场景；
 * 角色、端点与模型严格隔离由 ChatContext / attachChatModelReplays 继续裁决。
 */
export function resolveChatHistoryReplayTarget(
  aiConfig: AIReplyConfig,
  runtimeContext: Pick<AIReplyRuntimeContext, 'triggerSource' | 'mail'>,
): PromptReplayTarget | undefined {
  const triggerSource = runtimeContext.triggerSource;
  const endpoint = triggerSource !== 'ledger' && !runtimeContext.mail && triggerSource !== 'moment_mention'
    && aiConfig.apiBaseUrl && !resolveThinkingDisabled(aiConfig.apiBaseUrl, aiConfig.model, aiConfig.thinkingMode ?? aiConfig.disableThinking)
    ? new URL(aiConfig.apiBaseUrl) : null;
  return endpoint
    ? { assistantId: aiConfig.id, endpoint: endpoint.origin + endpoint.pathname, model: aiConfig.model }
    : undefined;
}

/** createAIClient 入参统一由 AIReplyConfig 映射，新增角色请求参数只在此转换一次。 */
export function buildReplyAIClientConfig(
  aiConfig: AIReplyConfig,
  prompt: { systemPrompt: string },
) {
  return {
    baseURL: aiConfig.apiBaseUrl,
    apiKey: aiConfig.apiKey,
    model: aiConfig.model,
    temperature: aiConfig.temperature,
    topP: aiConfig.topP,
    thinkingMode: aiConfig.thinkingMode,
    disableThinking: aiConfig.thinkingMode === undefined ? aiConfig.disableThinking : undefined,
    thinkingPolicy: aiConfig.thinkingPolicy,
    reasoningEffort: aiConfig.reasoningEffort,
    maxTokens: aiConfig.maxTokens,
    maxTokensField: aiConfig.maxTokensField,
    systemPrompt: prompt.systemPrompt,
  };
}

export function createRuntimeToolContext(
  sessionId: string,
  aiConfig: AIReplyConfig,
  repo: IMessageRepository,
  callbacks: ProcessAIReplyCallbacks,
  runtimeContext: AIReplyRuntimeContext,
  abortSignal: AbortSignal | undefined = runtimeContext.abortSignal,
): ToolContext {
  return getChatReplyRuntimeDependencies().tools.createContext({
    aiConfig,
    sessionId,
    triggerSource: runtimeContext.triggerSource,
    triggerReason: runtimeContext.triggerReason,
    relatedEntityType: runtimeContext.relatedEntityType,
    relatedEntityId: runtimeContext.relatedEntityId,
    capabilities: runtimeContext.capabilities || deriveRuntimeCapabilities(aiConfig, runtimeContext),
    callbacks: {
      onError: (msg: string) =>
        saveErrorMessage(sessionId, msg, repo, callbacks.notifyUI, {
          agentId: aiConfig.agentId,
          displayName: aiConfig.name,
          runtimeContext,
        }),
      notifyUI: callbacks.notifyUI,
    },
    sharedState: runtimeContext,
    abortSignal,
  });
}

export async function assemblePromptPackForRuntimeContext(
  sessionId: string,
  userText: string,
  aiConfig: AIReplyConfig,
  repo: IMessageRepository,
  toolContext: ToolContext,
  runtimeContext: AIReplyRuntimeContext
) {
  const toolsDescription = canUseToolsInRuntimeContext(aiConfig, runtimeContext)
    ? getChatReplyRuntimeDependencies().tools.buildDescription(runtimeContext.allowedToolNames!)
    : undefined;
  const mcpServices = canUseToolsInRuntimeContext(aiConfig, runtimeContext)
    ? runtimeContext.mcpServices
    : undefined;
  const scenario = resolvePromptPackScenario(runtimeContext.triggerSource);
  const replayTarget = resolveChatHistoryReplayTarget(aiConfig, runtimeContext);

  const params = {
    sessionId,
    ...(replayTarget ? { replayTarget } : {}),
    currentInput: userText,
    aiConfig,
    toolContext,
    repository: repo,
    runtimeContext,
    // 主窗口由来源场景决定；自动摘要交接之前，历史owner仍保留未处理原文。
    recentWindowLimit: runtimeContext.recentWindowLimit
      || aiConfig.privateContextPrimaryLimit
      || DEFAULT_PRIVATE_CONTEXT_PRIMARY_LIMIT,
    toolsDescription,
    allowedToolNames: runtimeContext.allowedToolNames || [],
    mcpServices,
    additionalBlocks: runtimeContext.promptBlocks,
  };

  if (scenario === 'ledger') {
    return getChatReplyRuntimeDependencies().prompt.assembleLedger(params);
  }

  return getChatReplyRuntimeDependencies().prompt.assembleChat(params);
}

export function buildRuntimeAIToolsConfig(
  aiConfig: AIReplyConfig,
  runtimeContext: AIReplyRuntimeContext
): AIToolsConfig {
  return {
    apiBaseUrl: aiConfig.apiBaseUrl,
    isHostAI: aiConfig.isHostAI,
    enableTools: aiConfig.enableTools,
    triggerSource: runtimeContext.triggerSource,
    assistantBlockedUser: runtimeContext.mail?.assistantBlockedUser,
    capabilities: runtimeContext.capabilities,
    memoryParticipation: runtimeContext.memoryParticipation,
    allowedToolNames: runtimeContext.allowedToolNames || [],
    companionScheduleRevision: runtimeContext.companionScheduleRevision,
  };
}

function resolvePromptPackScenario(triggerSource?: string): 'chat' | 'ledger' {
  if (triggerSource === 'ledger') {
    return 'ledger';
  }

  return 'chat';
}
