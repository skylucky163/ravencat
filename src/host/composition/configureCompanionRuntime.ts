/** 组装 Companion 的仓储、聊天投递与 Android 原生运行时能力。 */

import { subscribeMailChanged } from '@features/mail';
import { momentRepository, subscribeUserMomentPublished } from '@features/moments';
import { longingSignals } from './longingSignals';
import { aiAssistantRepository, subscribeAssistantLifecycleChanged, subscribeAIAssistantUpdated } from '@features/assistants';
import { protocolRepository } from '@features/protocol/composition';
import { userProfileRepository } from '@features/profile';
import { ledgerRepository } from '@features/wallet';
import {
  addCompanionExecutionCancelListener,
  cancelCompanionWakeExecution,
} from '@features/companion';
import {
  configureCompanionRuntimeDependencies,
  companionSettingsRepository,
  companionStateRepository,
  aiScheduleRepository,
  proactiveLifeReadRepository,
  longingRepository,
  requestLongingReview,
  companionNativeAdapter,
} from '@features/companion/composition';
import {
  findCommittedAssistantMessageIdByRelatedSource,
  getCanonicalChatConversation,
  resolveCanonicalConversation,
  resolveCanonicalChatSourceMessages,
  runChatVisibleAgent,
  listChatAgentActivityEvidence,
  listChatTurnStates,
  isChatReplyRunCurrentInTransaction,
  subscribeDirectChatBlockChanged,
} from '@features/chat';
import {
  deletePersistedChatAttachment,
  messageRepository,
  persistChatImageAttachment,
  sendUserMessageInternal,
} from '@features/chat/composition';
import {
  getNotificationDiagnostics,
  requestNotificationPermission,
  createRandomUUID,
} from '@platform/device';
import {
  assembleResolvedChatPromptPack,
} from '@host/prompt';
import { ToolContext } from '@shared/aiTools';
import {
  buildToolsDescription,
  getRuntimeAllowedToolNamesForAI,
  resolveAllowedToolNames,
  resolveMcpExposure,
} from './agent';
import { ensureHostDatabaseReady } from './ensureHostDatabaseReady';
import { prepareHostModelRun } from '../runtime/HostModelRunPreparation';
import { getConversationTurnCoordinator } from '../runtime/ConversationTurnCoordinator';

let configured = false;

export function configureCompanionRuntime(): void {
  if (configured) {
    return;
  }
  configured = true;

  configureCompanionRuntimeDependencies({
    longing: longingSignals,
    chat: {
      isRunCurrentInTransaction: isChatReplyRunCurrentInTransaction,
      runInConversation: (sessionId, runId, priority, execute, signal) =>
        getConversationTurnCoordinator().runAutonomousFromHost(sessionId, runId, priority, execute, signal),
      listTurnStates: listChatTurnStates,
      listActivityActions: ids => messageRepository.listActivityActions(ids),
      listAgentActivityEvidence: listChatAgentActivityEvidence,
      getCanonicalConversation: getCanonicalChatConversation,
      resolveCanonicalConversation,
      resolveCanonicalSourceMessages: resolveCanonicalChatSourceMessages,
      runVisibleAgent: runChatVisibleAgent,
      findCommittedAssistantMessageIdByRelatedSource,
      sendUserMessageFromExecutionHost: async ({
        message,
        aiConfig,
        correlationId,
        replyCallbacks,
        execution,
      }) => sendUserMessageInternal(message, aiConfig, {
        // 应用宿主内的悬浮发送用例等待 terminal，不再转交第二个执行请求。
        executionMode: 'inline_current_host',
        signal: execution.signal,
        executionDeadlineAt: execution.executionDeadlineAt,
        deliveryTiming: 'immediate',
        correlationId,
        replyCallbacks: {
          onFinalReply: (payload) => replyCallbacks.onFinalReply?.({
            sessionId: payload.sessionId,
            text: payload.text,
            previewText: payload.previewText,
            joinedText: payload.joinedText,
            segments: payload.segments.map((segment) => ({
              messageId: segment.messageId,
              segmentIndex: segment.segmentIndex,
              text: segment.text,
            })),
          }),
          onReplyCommitted: () => replyCallbacks.onReplyCommitted?.(),
          onReplyFailed: (payload) => replyCallbacks.onReplyFailed?.({
            sessionId: payload.sessionId,
            messageId: payload.messageId,
            previewText: payload.previewText,
            error: payload.error,
          }),
        },
      }),
    },
    runPreparation: {
      prepare: prepareHostModelRun,
    },
    tools: {
      createContext: (params) => new ToolContext({
        ...params,
        repositories: {
          message: messageRepository,
          protocol: protocolRepository,
          moment: momentRepository,
          profile: userProfileRepository,
          ledger: ledgerRepository,
        },
      }),
      buildDescription: buildToolsDescription,
      getRuntimeAllowedNames: getRuntimeAllowedToolNamesForAI,
      resolveAllowedNames: resolveAllowedToolNames,
      resolveMcpExposure,
    },
    repositories: {
      assistants: aiAssistantRepository,
      companionSettings: companionSettingsRepository,
      companionState: companionStateRepository,
      aiSchedules: aiScheduleRepository,
      proactiveLife: proactiveLifeReadRepository,
      longing: longingRepository,
    },
    chatDelivery: {
      persistImageAttachment: persistChatImageAttachment,
      deletePersistedAttachment: deletePersistedChatAttachment,
    },
    notifications: {
      requestPermission: requestNotificationPermission,
      getDiagnostics: async () => {
        const diagnostics = await getNotificationDiagnostics('raven-cat');
        return {
          ...diagnostics,
          channelImportance: diagnostics.messageChannelImportance,
        };
      },
    },
    prompt: {
      assembleChatPromptPack: assembleResolvedChatPromptPack,
    },
    native: {
      companion: companionNativeAdapter,
    },
    generateAIScheduleId: () => `ai-schedule-${createRandomUUID()}`,
    generateAutonomousRunId: () => `raven-cat-run-${createRandomUUID()}`,
    initializeDatabase: ensureHostDatabaseReady,
  });

  subscribeUserMomentPublished(requestLongingReview);
  subscribeMailChanged(requestLongingReview);
  subscribeAssistantLifecycleChanged(requestLongingReview);
  subscribeAIAssistantUpdated(requestLongingReview);
  subscribeDirectChatBlockChanged(requestLongingReview);

  // execution host 超时收口时请求取消当前 autonomous run：
  // 没有这条链路，宿主释放后 Headless JS 仍可能继续无 owner 裸跑。
  addCompanionExecutionCancelListener(({ deliveryEventId }) => {
    const cancelled = cancelCompanionWakeExecution(deliveryEventId);
    if (cancelled) {
      console.info('[RavenCatCompanionRuntime] execution cancel delivered to runner', {
        deliveryEventId,
      });
    }
  });
}
