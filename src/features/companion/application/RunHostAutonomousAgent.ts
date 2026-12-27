/** 自主唤醒复用普通单聊，Chat 保存过程并提交最终正文或静默结果。 */

import type { DatabaseTransactionExecutor } from '@platform/persistence';
import { createAIClient } from '@platform/ai';
import {
  BaseAIClientAgentModelGateway,
  type AgentRunResult,
} from '@platform/agentRuntime';
import {
  applyHostModelRunToolExposure,
  type AgentTask,
  type AgentTaskSource,
  type AIToolsConfig,
  type ModelTransportMode,
} from '@shared/aiTools';
import type {
  PromptPackBlock,
  PromptScenarioId,
} from '@shared/prompt';
import {
  buildAssistantReplyModelConfig,
  resolveChatHistoryReplayTarget,
  buildReplyAIClientConfig,
  resolveRoleModelTransport,
} from '@features/chat';
import { loadStoredThemeId } from '@shared/theme/themeStorage';
import { getThemeById } from '@shared/theme/themeRegistry';
import { getChatInteractionProfile } from '@shared/theme/themeVariants';
import { getCompanionRuntimeDependencies } from './CompanionRuntimeDependencies';

const AUTONOMOUS_TASK_BUDGET = {
  maxSteps: 10,
  maxToolCalls: 30,
  maxToolCallsPerStep: 8,
} as const;

export interface RunHostAutonomousAgentInput {
  runId: string;
  sessionId: string;
  ownerAIId: string;
  triggeredAt: string;
  correlationId: string;
  scenarioId: PromptScenarioId;
  triggerSource: string;
  triggerReason: string;
  relatedEntityType: string;
  relatedEntityId: string;
  taskGoal: string;
  taskSource: AgentTaskSource;
  additionalPromptBlocks: PromptPackBlock[];
  executionDeadlineAt?: number;
  canCommit?: (transaction: DatabaseTransactionExecutor) => Promise<boolean>;
  signal?: AbortSignal;
}
/**
 * 公共 Host autonomous bootstrap：assistant lookup、canonical session、latest
 * 单聊摘要与原文、MCP/tool exposure、runPreparation、AI config、model gateway、task
 * budget 与 runChatVisibleAgent。AI 日程只提供触发事实，不复制正常单聊执行链。
 */
export async function runHostAutonomousAgent(
  input: RunHostAutonomousAgentInput,
): Promise<AgentRunResult> {
  const dependencies = getCompanionRuntimeDependencies();
  const assistant = await dependencies.repositories.assistants.getById(input.ownerAIId);
  if (!assistant) {
    throw new Error(`autonomous owner ${input.ownerAIId} 不存在`);
  }

  const interactionProfile = getChatInteractionProfile(getThemeById(await loadStoredThemeId()));
  const aiConfig = buildAssistantReplyModelConfig(assistant, interactionProfile);
  const replayTarget = resolveChatHistoryReplayTarget(aiConfig, { triggerSource: input.triggerSource });
  return dependencies.chat.runVisibleAgent({
    sessionId: input.sessionId,
    runId: input.runId,
    aiConfig,
    canCommit: input.canCommit,
    runtimeContext: {
      executionDeadlineAt: input.executionDeadlineAt,
      correlationId: input.correlationId,
      triggerSource: input.triggerSource,
      triggerReason: input.triggerReason,
      relatedEntityType: input.relatedEntityType,
      relatedEntityId: input.relatedEntityId,
      capabilities: ['raven_cat.autonomous'],
      memoryParticipation: 'read_only',
      replyRunId: input.runId,
    },
    finalAssistantPolicy: 'autonomous_reply',
    signal: input.signal,
    prepare: async (signal, privateChatBlockNotice, chatInput) => {
      const mcpExposure = assistant.enableTools
        ? await dependencies.tools.resolveMcpExposure(assistant.id)
        : { allowedToolNames: [], services: [] };
      const candidateBuiltInNames = assistant.enableTools
        ? await dependencies.tools.resolveAllowedNames(assistant.id)
        : [];
      const toolConfig: AIToolsConfig = {
        apiBaseUrl: assistant.apiBaseUrl,
        isHostAI: assistant.isHostAI,
        enableTools: assistant.enableTools,
        triggerSource: input.triggerSource,
        capabilities: ['raven_cat.autonomous'],
        memoryParticipation: 'read_only',
        allowedToolNames: candidateBuiltInNames,
      };
      const builtInNames = dependencies.tools.getRuntimeAllowedNames(toolConfig);
      const staticallyAllowedToolNames = [...new Set([
        ...builtInNames,
        ...mcpExposure.allowedToolNames,
      ])];
      const runPreparation = await dependencies.runPreparation.prepare({
        scenario: input.scenarioId,
        currentAiId: assistant.id,
        isHostAI: assistant.isHostAI,
        persistentAllowedToolNames: candidateBuiltInNames,
      });
      const allowedToolNames = applyHostModelRunToolExposure(
        staticallyAllowedToolNames,
        runPreparation,
      );
      const sharedState = { replyRunId: input.runId };
      const createToolContext = (abortSignal?: AbortSignal) => dependencies.tools.createContext({
        aiConfig,
        sessionId: input.sessionId,
        triggerSource: input.triggerSource,
        triggerReason: input.triggerReason,
        relatedEntityType: input.relatedEntityType,
        relatedEntityId: input.relatedEntityId,
        capabilities: ['raven_cat.autonomous'],
        sharedState,
        abortSignal,
      });
      const promptPack = await dependencies.prompt.assembleChatPromptPack({
        aiConfig,
        ...(replayTarget ? { replayTarget } : {}),
        toolContext: createToolContext(),
        sessionId: input.sessionId,
        currentInput: '',
        recentWindowLimit: aiConfig.privateContextPrimaryLimit,
        applicationTurnInput: chatInput?.turnInputMessages,
        runtimeContext: {
          inputSource: 'application',
          privateChatBlockNotice,
          batchedUserMessageIds: chatInput?.userMessages.map(message => message.id),
          forceAppendUserText: true,
          triggerSource: input.triggerSource,
          triggerReason: input.triggerReason,
          relatedEntityType: input.relatedEntityType,
          relatedEntityId: input.relatedEntityId,
          capabilities: ['raven_cat.autonomous'],
          memoryParticipation: 'read_only',
          replyRunId: input.runId,
        },
        toolsDescription: dependencies.tools.buildDescription(allowedToolNames),
        allowedToolNames,
        mcpServices: mcpExposure.services,
        additionalBlocks: [
          ...input.additionalPromptBlocks,
          ...runPreparation.additionalPromptBlocks,
        ],
      });
      const client = createAIClient(buildReplyAIClientConfig(aiConfig, {
        systemPrompt: promptPack.systemPrompt,
      }));
      const modelGateway = new BaseAIClientAgentModelGateway({
        client,
        initialMessages: promptPack.modelMessages,
        toolInstructionsSlot: promptPack.toolInstructionsSlot,
        diagnosticContext: {
          sessionId: input.sessionId,
          runId: input.runId,
          correlationId: input.correlationId,
        },
      });
      const task = createAutonomousTask({
        runId: input.runId,
        assistantId: assistant.id,
        sessionId: input.sessionId,
        allowedToolNames,
        createdAt: input.triggeredAt,
        goal: input.taskGoal,
        source: input.taskSource,
        modelTransport: resolveRoleModelTransport(aiConfig),
      });
      return {
        request: { task, initialHistory: [], signal },
        modelGateway,
        createLegacyContext: (executionContext) => createToolContext(executionContext.abortSignal),
      };
    },
  });
}

function createAutonomousTask(input: {
  runId: string;
  assistantId: string;
  sessionId: string | null;
  allowedToolNames: string[];
  createdAt: string;
  goal: string;
  source: AgentTaskSource;
  modelTransport: ModelTransportMode;
}): AgentTask {
  return {
    id: `raven_cat_autonomous_${input.runId}`,
    type: 'raven_cat_autonomous',
    source: input.source,
    goal: input.goal,
    assistantId: input.assistantId,
    sessionId: input.sessionId,
    allowedToolNames: [...input.allowedToolNames],
    modelTransport: input.modelTransport,
    ...AUTONOMOUS_TASK_BUDGET,
    createdAt: input.createdAt,
  };
}
