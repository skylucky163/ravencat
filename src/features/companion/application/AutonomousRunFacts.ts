/** 从 Agent 正式终态提取续轮沉默计数所需的事实；不信任模型自称的行动。 */
import type { AgentRunResult } from '@platform/agentRuntime';
import { readPrivateChatSilenceReason } from '@features/chat';

export interface AutonomousRunFacts {
  /** 至少一次工具调用真实成功；失败、取消或仅口头声称都不算。 */
  hadAction: boolean;
  /** 仅用于续轮计数。最近活动只展示模型明确提供的静默理由。 */
  countsAsSilence: boolean;
}

export function summarizeAutonomousRunFacts(result: AgentRunResult | undefined): AutonomousRunFacts {
  // 工具失败后模型仍能正常结束。失败不消耗沉默次数，混合结果中成功的行动仍然有效。
  const calls = result?.steps.flatMap(step => step.toolCalls) ?? [];
  return {
    hadAction: calls.some(call => call.outcome.status === 'success'),
    countsAsSilence: result?.terminalCode === 'COMPLETED' && calls.length === 0
      && (!result.finalText.trim() || readPrivateChatSilenceReason(result.finalText) !== null),
  };
}
