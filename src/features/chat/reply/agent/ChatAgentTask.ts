/** 为 Chat 回复创建显式预算的 Agent task，transport 只决定模型传输方式。 */
import type { AgentTask, ModelTransportMode } from '@shared/aiTools';

export const CHAT_AGENT_TASK_BUDGET_PRESET = {
  maxSteps: 30,
  maxToolCalls: 30,
  maxToolCallsPerStep: 8,
} as const;

export interface CreateChatAgentTaskParams {
  runId: string;
  goal: string;
  assistantId: string;
  sessionId: string;
  allowedToolNames: string[];
  modelTransport: ModelTransportMode;
  createdAt: string;
  type?: 'chat_reply' | 'group_chat_reply' | 'direct_block_reaction' | 'mail_reply';
}

export function createChatAgentTask(params: CreateChatAgentTaskParams): AgentTask {
  return {
    id: `chat_task_${params.runId}`,
    type: params.type ?? 'chat_reply',
    // 邮件有自己的执行资格，与其复用的私聊会话 ID 无关。
    source: params.type === 'mail_reply' ? 'mail' : 'chat',
    goal: params.goal,
    assistantId: params.assistantId,
    sessionId: params.sessionId,
    allowedToolNames: [...params.allowedToolNames],
    modelTransport: params.modelTransport,
    ...CHAT_AGENT_TASK_BUDGET_PRESET,
    createdAt: params.createdAt,
  };
}
