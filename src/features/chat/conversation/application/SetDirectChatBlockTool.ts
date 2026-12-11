import type { AgentToolExecutionContext, AgentToolExecutionResult, ToolDefinition } from '@shared/aiTools';
import { throwIfAbortSignalAborted } from '@shared/runtime/abortSignal';
import { setDirectChatBlock } from './DirectChatBlocking';

export const SetDirectChatBlockTool = {
  name: 'set_private_chat_block',
  definition: {
    name: 'set_private_chat_block',
    description: '设置你与用户的拉黑关系。你只能拉黑用户或解除自己设下的拉黑。',
    parameters: { type: 'object', properties: { blocked: { type: 'boolean', description: '为 true 时拉黑用户，为 false 时解除你自己设下的拉黑' } }, required: ['blocked'], additionalProperties: false },
  } satisfies ToolDefinition,
  async execute(input: { blocked: boolean }, context: AgentToolExecutionContext): Promise<AgentToolExecutionResult<unknown>> {
    throwIfAbortSignalAborted(context.abortSignal);
    const { assistantId } = context.task;
    const { changed, block } = await setDirectChatBlock(assistantId, 'assistant', input.blocked);
    const action = input.blocked
      ? (changed ? '已拉黑用户。' : '用户已在你的黑名单中。')
      : (changed ? '你已解除自己设下的拉黑。' : '你原本就没有拉黑用户。');
    return {
      status: 'success',
      data: block,
      modelContent: !input.blocked && block.userAt !== null ? `${action}用户仍然拉黑了你。` : action,
    };
  },
};
