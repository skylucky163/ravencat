/** 读取完整时刻和评论区，向模型提供后续互动与纠错所需的稳定 ID。 */
import type { MomentToolContext } from './MomentToolContext';
import { MomentDomainError } from '../domain/MomentErrors';
import { readMomentForTool } from './MomentReading';

interface GetMomentDetailArgs { momentId: string }

export const definition = {
  name: 'getMomentDetail',
  description: '完整读一条时刻：正文、图片内容、评论区、谁点了赞。收到 Social Inbox 的未读提醒时可以主动读，不用等对方开口；先读完再决定要不要互动。回复或删评论用返回的 commentId，点赞时把 readReceipt 原样传回。',
  parameters: {
    type: 'object' as const,
    properties: { momentId: { type: 'string' as const, minLength: 1, description: '时刻 ID，从 searchMoments 或 Social Inbox 获取' } },
    required: ['momentId'],
    additionalProperties: false,
  },
};

export async function execute(args: GetMomentDetailArgs, context: MomentToolContext) {
  if (!args.momentId) return { success: false, error: '缺少时刻动态ID' };
  const agentId = context.getAgentId()?.trim();
  if (!agentId) return { success: false, error: 'AI 身份缺少不可变 agentId，无法读取时刻' };
  try {
    return await readMomentForTool(context, agentId, args.momentId);
  } catch (error) {
    if (error instanceof MomentDomainError && error.code === 'moment_contact_blocked') {
      return { success: false, error: error.message };
    }
    if (error instanceof MomentDomainError && error.code === 'moment_not_visible') {
      return { success: false, error: '该时刻不存在或对你不可见。不要重复尝试同一 ID；用 searchMoments 按作者、正文 keyword 或评论 commentKeyword 查找当前可见内容，再用返回的 momentId 读取详情。' };
    }
    console.error('[GetMomentDetailTool] Failed:', error);
    return { success: false, error: '获取时刻详情失败' };
  }
}

export const GetMomentDetailTool = { name: definition.name, definition, execute };
