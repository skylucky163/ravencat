/** 保留 Chat 既有命名与错误类型，模型请求实现由通用 Agent Runtime Gateway 拥有。 */
import {
  AgentRuntimeTerminalError,
  BaseAIClientAgentModelGateway,
  BaseAIClientAgentModelRequestError,
  buildAgentModelMessages,
  type AgentModelTurnRequest,
  type AgentRunModelGateway,
  type BaseAIClientAgentModelGatewayParams,
  type BaseAIClientAgentModelTurn,
} from '@platform/agentRuntime';
import type { TurnTimelineContext } from '@shared/diagnostics/TurnTimelineLog';
import { AUTONOMOUS_SILENT_REPLY, isInvalidPrivateChatSilence } from '../application/AutonomousReplyContract';

export class ChatAgentModelRequestError extends BaseAIClientAgentModelRequestError {
  constructor(error: unknown) {
    super(error);
    this.name = 'ChatAgentModelRequestError';
  }
}

export type ChatAgentModelTurn = BaseAIClientAgentModelTurn;

export interface ChatAgentModelDiagnosticContext extends TurnTimelineContext {
  sessionId: string;
  runId: string;
}

export class ChatAgentModelGateway extends BaseAIClientAgentModelGateway {
  private readonly canDeclinePrivateReply: boolean;
  private readonly canDeclineGroupSpeech: boolean;

  constructor(params: Omit<BaseAIClientAgentModelGatewayParams, 'diagnosticContext'> & {
    diagnosticContext: ChatAgentModelDiagnosticContext;
    canDeclinePrivateReply?: boolean;
    canDeclineGroupSpeech?: boolean;
  }) {
    super(params);
    this.canDeclinePrivateReply = params.canDeclinePrivateReply === true;
    this.canDeclineGroupSpeech = params.canDeclineGroupSpeech === true;
  }

  override async runTurn(
    request: AgentModelTurnRequest,
    emitModelEvent?: Parameters<AgentRunModelGateway['runTurn']>[1],
  ) {
    const turn = await super.runTurn(request, emitModelEvent);
    if (this.canDeclinePrivateReply && isInvalidPrivateChatSilence(turn)) {
      throw new AgentRuntimeTerminalError('MODEL_PROTOCOL_ERROR');
    }
    if (this.canDeclineGroupSpeech && turn.finishReason !== 'cancelled') {
      const text = turn.assistantText.trim();
      const truncated = turn.finishReason === 'length' || turn.finishReason === 'content_filter';
      if (text.startsWith(AUTONOMOUS_SILENT_REPLY)
        && (text !== AUTONOMOUS_SILENT_REPLY || truncated || turn.toolCalls.length > 0
          || request.history.length > 0)) {
        throw new AgentRuntimeTerminalError('MODEL_PROTOCOL_ERROR');
      }
      // 单独的方括号也可能是正文，只有异常截断或已出现标记字母时才判定为残缺标记。
      if (text.length > 0 && text !== AUTONOMOUS_SILENT_REPLY
        && AUTONOMOUS_SILENT_REPLY.startsWith(text) && (truncated || text.length > 2)) {
        throw new AgentRuntimeTerminalError('MODEL_PROTOCOL_ERROR');
      }
    }
    return turn;
  }

  override requireModelRequestError(): ChatAgentModelRequestError {
    // createModelRequestError 是本 wrapper 建立的类型契约，这里只收窄静态返回类型。
    return super.requireModelRequestError() as ChatAgentModelRequestError;
  }

  protected override createModelRequestError(error: unknown): ChatAgentModelRequestError {
    return new ChatAgentModelRequestError(error);
  }
}

export const buildChatAgentMessages = buildAgentModelMessages;
