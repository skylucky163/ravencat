/** 记忆工具包中的摘要维护能力；身份由运行宿主提供，写入由 Chat 拥有。 */
import type { AgentToolExecutionContext, AgentToolExecutionResult } from '@shared/aiTools';
import { throwIfAbortSignalAborted } from '@shared/runtime/abortSignal';
import { deletePrimarySummaryForAssistant, editPrimarySummaryForAssistant, editSecondarySummaryForAssistant, getSecondarySummaryForAssistant } from '../application/ChatSummary';
import { ChatSummaryEditError, type ChatSummaryTextEdit } from '../domain/ChatSummaryRepository';

async function execute<T>(
  conversationId: string | undefined,
  context: AgentToolExecutionContext,
  operation: (assistantId: string, conversationId: string) => Promise<T>,
): Promise<AgentToolExecutionResult<T>> {
  throwIfAbortSignalAborted(context.abortSignal);
  try {
    const target = conversationId ?? context.task.sessionId;
    if (!target) throw new ChatSummaryEditError('当前运行没有绑定会话，请提供来源 conversationId');
    const data = await operation(context.task.assistantId, target);
    return { status: 'success', data, modelContent: JSON.stringify(data) };
  } catch (error) {
    if (error instanceof ChatSummaryEditError) return { status: 'error', code: 'CHAT_SUMMARY_EDIT_ERROR', retryable: false, modelContent: error.message };
    throw error;
  }
}
const conversationIdProperty = { type: 'string', minLength: 1, description: '来源会话ID，省略使用当前会话；可访问自己的单聊与仍参加的群' };
const textEditProperties = {
  mode: { type: 'string', enum: ['replace_text', 'replace_all'] },
  oldText: { type: 'string', minLength: 1, description: '精确原文；局部模式提供唯一片段，整体模式提供完整正文，包含原有空格与换行' },
  newText: { type: 'string', description: '替换后的片段或完整正文；局部可用空字符串删除片段，但保存后的全文不能空白' },
};
const segmentIdProperty = { type: 'string', minLength: 1, description: 'search_chat_summaries 返回的 level 为 primary 的记录 id' };

export const EditPrimarySummaryTool = {
  name: 'edit_primary_summary',
  definition: {
    name: 'edit_primary_summary',
    description: '改写一段一级摘要。先用 search_chat_summaries 找到它并看清现在的正文：replace_text 只换掉其中一段唯一出现的原文，replace_all 整条重写。原文对不上或那一段出现多次时会拒绝，改之前再读一次。已经整理成二级摘要的也能改，二级摘要不会跟着变。',
    parameters: { type: 'object', properties: {
      conversationId: conversationIdProperty, segmentId: segmentIdProperty, ...textEditProperties,
    }, required: ['segmentId', 'mode', 'oldText', 'newText'], additionalProperties: false },
  },
  execute: (input: ChatSummaryTextEdit & { conversationId?: string; segmentId: string }, context: AgentToolExecutionContext) =>
    execute(input.conversationId, context, (assistantId, conversationId) => editPrimarySummaryForAssistant(assistantId, conversationId, input.segmentId, input)),
};
export const DeletePrimarySummaryTool = {
  name: 'delete_primary_summary',
  definition: {
    name: 'delete_primary_summary',
    description: '删掉一段一级摘要。先用 search_chat_summaries 找到它，并把它的完整正文一起传进来确认没找错；正文已经变了就删不掉。聊天原文和已经形成的二级摘要都不受影响。',
    parameters: { type: 'object', properties: {
      conversationId: conversationIdProperty, segmentId: segmentIdProperty,
      expectedContent: { type: 'string', minLength: 1, description: '刚查询到的该条一级摘要完整正文，用于确认删除目标仍是同一份内容' },
    }, required: ['segmentId', 'expectedContent'], additionalProperties: false },
  },
  execute: (input: { conversationId?: string; segmentId: string; expectedContent: string }, context: AgentToolExecutionContext) =>
    execute(input.conversationId, context, (assistantId, conversationId) => deletePrimarySummaryForAssistant(assistantId, conversationId, input.segmentId, input.expectedContent)),
};

export const GetSecondarySummaryTool = {
  name: 'get_secondary_summary',
  definition: {
    name: 'get_secondary_summary',
    description: '读一段对话整理后的二级摘要全文，按先后顺序连起来看，改之前先确认现在的内容。还没有二级摘要时 content 为空。',
    parameters: { type: 'object', properties: { conversationId: conversationIdProperty }, required: [], additionalProperties: false },
  },
  execute: (input: { conversationId?: string }, context: AgentToolExecutionContext) =>
    execute(input.conversationId, context, getSecondarySummaryForAssistant),
};
export const EditSecondarySummaryTool = {
  name: 'edit_secondary_summary',
  definition: {
    name: 'edit_secondary_summary',
    description: '改写已经整理好的二级摘要。先用 get_secondary_summary 读一遍：replace_text 只换掉其中一段唯一出现的原文，replace_all 整体重写。对不上或那一段重复出现时会拒绝，再读一次然后调整；仍然有用的信息别丢，一级摘要不会被改动。',
    parameters: { type: 'object', properties: {
      conversationId: conversationIdProperty,
      ...textEditProperties,
    }, required: ['mode', 'oldText', 'newText'], additionalProperties: false },
  },
  execute: (input: ChatSummaryTextEdit & { conversationId?: string }, context: AgentToolExecutionContext) =>
    execute(input.conversationId, context, (assistantId, conversationId) => editSecondarySummaryForAssistant(assistantId, conversationId, input)),
};
