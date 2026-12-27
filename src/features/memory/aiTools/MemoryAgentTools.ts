/** 记忆工具接受正文与可选摘要，空间与幂等键来自运行宿主。 */
import type { AgentToolExecutionContext, AgentToolExecutionResult } from '@shared/aiTools';
import { throwIfAbortSignalAborted } from '@shared/runtime/abortSignal';
import { MemoryInputError, MemoryNotFoundError, type MemoryRecallInput } from '../domain/Memory';
import { rememberMemory, editMemory, forgetMemory } from '../application/MemoryCommands';
import { recallMemoryForRun } from '../application/RecallMemory';
import { getMemoryRuntimeDependencies } from '../application/MemoryRuntimeDependencies';

// 字数上限、content 整体替换等已由参数 schema 表达，工具 description 不再复述。
// 跨 AI 读写由 pool 隔离（每个 AI 一个 pool，SQL 按 pool_id + id 定位），
// 所以也不写「不能改/删其他 AI 的记忆」——那是代码保证的事，写了只是占位。
async function result<T>(context: AgentToolExecutionContext, operation: () => Promise<T>): Promise<AgentToolExecutionResult<T>> {
  throwIfAbortSignalAborted(context.abortSignal);
  try {
    const data = await operation();
    return { status: 'success', data, modelContent: JSON.stringify(data) };
  } catch (error) {
    if (error instanceof MemoryInputError || error instanceof MemoryNotFoundError) {
      return { status: 'error', code: 'MEMORY_INPUT_ERROR', retryable: false, modelContent: error.message };
    }
    throw error;
  }
}
export const RememberMemoryTool = {
  name: 'remember_memory',
  definition: {
    name: 'remember_memory', description: '把一件希望以后还记得的事记下来。',
    parameters: { type: 'object', properties: { content: { type: 'string', description: '完整记忆正文' }, summary: { type: 'string', description: '可选的检索摘要，最多 50 个 Unicode 字符', maxLength: 50 } }, required: ['content'], additionalProperties: false },
  },
  execute: (input: { content: string; summary?: string }, context: AgentToolExecutionContext) => result(context, () =>
    rememberMemory(context.task.assistantId, input.content, JSON.stringify([context.runId, context.toolCallId]), input.summary ?? null)),
};
export const ConvertExitedGroupHistoryTool = {
  name: 'convert_exited_group_history_to_memory',
  definition: {
    name: 'convert_exited_group_history_to_memory',
    description: '把已经退出的群聊里的聊天记录和摘要整理成一条长期记忆，之后可以用 update_memory 继续补充。',
    parameters: { type: 'object', properties: { group_id: { type: 'string', minLength: 1, maxLength: 120,
      description: '自己已退出群聊的 group_id / conversationId' } }, required: ['group_id'], additionalProperties: false },
  },
  execute: (input: { group_id: string }, context: AgentToolExecutionContext) => result(context, () =>
    getMemoryRuntimeDependencies().convertExitedGroupHistory(input.group_id, context)),
};
export const RecallMemoryTool = {
  name: 'recall_memory',
  definition: {
    name: 'recall_memory', description: '回想关于对方、自己以及你们共同经历的事情，找回那些一时没想起来的细节。',
    parameters: { type: 'object', properties: {
      query: { type: 'string', description: '想找什么，用一句自然的话描述' },
      keywords: { type: 'array', items: { type: 'string' }, description: '摘要或正文里会出现的词，任一命中即可，不分大小写和全半角；与 query 至少给一个，关键词优先、语义补充' },
      offset: { type: 'integer', minimum: 0, description: '翻页偏移；首次或刷新用 0，之后沿用同样的 query / keywords 并传回 nextOffset' },
    }, required: [], additionalProperties: false },
  },
  execute: (input: MemoryRecallInput, context: AgentToolExecutionContext) => result(context, () =>
    recallMemoryForRun(context.task.assistantId, context.runId, input, context.abortSignal)),
};
export const UpdateMemoryTool = {
  name: 'update_memory',
  definition: {
    name: 'update_memory', description: '修改一条已有的记忆。先用 recall_memory 找到它；content 会整段替换原来的正文，仍然有用的信息要一并写进去。',
    parameters: { type: 'object', properties: {
      memoryId: { type: 'string', description: '已保存或检索结果中的记忆条目 id' },
      content: { type: 'string', description: '更新后的完整记忆正文' },
      summary: { type: 'string', description: '可选的检索摘要，最多 50 字；省略保留原摘要，空字符串清除摘要', maxLength: 50 },
    }, required: ['memoryId', 'content'], additionalProperties: false },
  },
  execute: (input: { memoryId: string; content: string; summary?: string }, context: AgentToolExecutionContext) => result(context, () =>
    editMemory(context.task.assistantId, input.memoryId, input.content, input.summary)),
};
export const ForgetMemoryTool = {
  name: 'forget_memory',
  definition: {
    name: 'forget_memory', description: '忘掉一条已经不需要的记忆。先用 recall_memory 确认是这一条。',
    parameters: { type: 'object', properties: { memoryId: { type: 'string' } }, required: ['memoryId'], additionalProperties: false },
  },
  execute: (input: { memoryId: string }, context: AgentToolExecutionContext) => result(context, async () =>
    ({ deleted: await forgetMemory(context.task.assistantId, input.memoryId) })),
};
