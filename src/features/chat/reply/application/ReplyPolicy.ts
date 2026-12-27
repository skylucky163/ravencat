/** 根据 AI 配置与运行时上下文决定回复分段、模型传输和工具调用策略。 */
import type {
  AIReplyConfig,
  AIReplyRuntimeContext,
} from './ChatReplyTypes';
import type { BubbleDeliveryMode } from '@shared/prompt';
import type { ModelTransportMode } from '@shared/aiTools';

export interface AIReplyPolicy {
  bubbleDeliveryMode: BubbleDeliveryMode;
  modelTransport: ModelTransportMode;
  enableTools: boolean;
}

export function resolveAIReplyPolicy(
  aiConfig: AIReplyConfig,
  runtimeContext: AIReplyRuntimeContext,
): AIReplyPolicy {
  const allowMultipleBubbles = aiConfig.allowMultipleBubbles !== false
    && runtimeContext.supportsMultipleBubbles !== false;
  const enableStreaming = shouldUseStreamingReply(aiConfig, runtimeContext);
  const enableTools = canUseToolsInRuntimeContext(aiConfig, runtimeContext);
  return {
    bubbleDeliveryMode: allowMultipleBubbles ? 'multi-bubble' : 'single-bubble',
    modelTransport: enableStreaming ? 'stream' : 'complete',
    enableTools,
  };
}

export function canUseToolsInRuntimeContext(
  aiConfig: AIReplyConfig,
  runtimeContext: AIReplyRuntimeContext,
): boolean {
  return Boolean(
    aiConfig.enableTools &&
    (runtimeContext.allowedToolNames?.length || 0) > 0
  );
}

/**
 * 角色模型传输偏好本身，不含场景执行限制。
 * 角色 streamingReply 三态已在配置装配中与主题默认合并为 enableStreamingReply。
 */
export function resolveRoleModelTransport(
  aiConfig: Pick<AIReplyConfig, 'enableStreamingReply'>,
): ModelTransportMode {
  return aiConfig.enableStreamingReply ? 'stream' : 'complete';
}

export function shouldUseStreamingReply(
  aiConfig: AIReplyConfig,
  runtimeContext: AIReplyRuntimeContext
): boolean {
  const triggerSource = runtimeContext.triggerSource || 'chat';
  const requestedStreaming = Boolean(
    aiConfig.enableStreamingReply ||
    runtimeContext.capabilities?.includes('chat.streaming')
  );

  return Boolean(
    requestedStreaming &&
    !runtimeContext.allowSilentReply &&
    runtimeContext.inputSource !== 'application' &&
    (triggerSource === 'chat' || triggerSource === 'mail' || triggerSource === 'group_chat')
  );
}
