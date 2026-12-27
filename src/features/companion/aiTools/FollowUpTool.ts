/** 日程与思念唤醒共用的未回复跟进结束工具。 */

import type { AgentToolExecutionContext, AgentToolExecutionResult } from '@shared/aiTools';
import { throwIfAbortSignalAborted } from '@shared/runtime/abortSignal';
import { stopFollowUpForRunCommand } from '../application/FollowUpApplication';

type StopFollowUpToolData = {
  stopped: boolean;
  alreadyStopped: boolean;
};

export const StopFollowUpTool = {
  name: 'stop_follow_up',
  definition: {
    name: 'stop_follow_up',
    description: '结束当前的未回复跟进等待，或声明本轮主动联系结束后不再安排未回复跟进。只影响本次跟进，不改变用户的续轮开关或间隔，也不取消其他已安排的未来日程或重复日程。判断对方暂时不方便或本轮后不需要再追问时可直接调用。',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  async execute(
    _args: Record<string, never>,
    context: AgentToolExecutionContext,
  ): Promise<AgentToolExecutionResult<StopFollowUpToolData>> {
    throwIfAbortSignalAborted(context.abortSignal);
    const conversationId = context.task.sessionId?.trim();
    if (!conversationId) {
      return {
        status: 'error',
        code: 'INVALID_SESSION',
        retryable: false,
        modelContent: '当前回合缺少单聊会话身份，无法操作未回复跟进。',
      };
    }
    const outcome = await stopFollowUpForRunCommand({
      ownerAIId: context.task.assistantId,
      conversationId,
      runId: context.runId,
    });
    if (outcome.status === 'not_owner') {
      return {
        status: 'error',
        code: 'NOT_OWNER',
        retryable: false,
        modelContent: '当前 AI 身份不可用，无法操作未回复跟进。',
      };
    }
    if (outcome.status === 'follow_up_disabled') {
      return {
        status: 'error',
        code: 'FOLLOW_UP_DISABLED',
        retryable: false,
        modelContent: '未回复跟进当前已关闭，本轮结束后不会安排续轮。',
      };
    }
    if (outcome.status === 'run_inactive') {
      return {
        status: 'error',
        code: 'RUN_INACTIVE',
        retryable: false,
        modelContent: '本轮主动联系已失去执行资格，当前未回复跟进保持原状。',
      };
    }
    if (outcome.status === 'already_stopped') {
      return {
        status: 'success',
        data: { stopped: false, alreadyStopped: true },
        modelContent: '本轮结束后不会再安排续轮。',
      };
    }
    return {
      status: 'success',
      data: { stopped: true, alreadyStopped: false },
      modelContent: outcome.followUpEnded
        ? '已结束本次未回复跟进，本轮结束后不再继续追问；用户的续轮设置和其他未来日程未改变。'
        : '已取消本轮结束后的未回复跟进；用户的续轮设置和其他未来日程未改变。',
    };
  },
} as const;
