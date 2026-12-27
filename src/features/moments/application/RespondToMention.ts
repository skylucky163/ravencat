import { throwIfAbortSignalAborted } from '@shared/runtime/abortSignal';
import type { IMomentRepository } from '../domain/MomentRepository';
import { readMomentDetail } from './ReadMomentDetail';
import { commentMomentAsAgent, replyMomentCommentAsAgent } from './MomentAccess';

/** 由收件记录决定身份和回复位置。模型只写正文，不能改目标或转成私聊。 */
export async function respondToMention(
  repository: IMomentRepository, deliveryId: string, attempt: number, signal: AbortSignal,
  generate: (agentId: string, input: string) => Promise<{ nameSnapshot: string; body: string }>,
) {
  const mention = await repository.claimMention(deliveryId, attempt);
  if (!mention) return;
  try {
    throwIfAbortSignalAborted(signal);
    const { agentId, momentId, commentId } = mention;
    const { data } = await readMomentDetail(repository, agentId, momentId);
    const target = commentId ? data.comments.find(c => c.id === commentId) : data.moment;
    if (!target) throw new Error('点名内容不可见');
    const input = JSON.stringify({
      作者: data.moment.authorNameSnapshot, 正文: data.moment.content,
      图片: data.media.map(item => item.analysisText ?? '暂无图片描述'),
      评论: data.comments.map(c => ({ 作者: c.displayName, 回复: c.parentDisplayName, 内容: c.content })),
      本次回应位置: commentId ? '回复用户的这条评论' : '评论用户的这条时刻',
      用户点名内容: target.content,
    });
    const { nameSnapshot, body } = await generate(agentId, input);
    const content = body.trim();
    if (!content || Array.from(content).length > 500) throw new Error('点名回复为空或超过 500 字');
    const actor = { agentId, nameSnapshot };
    if (commentId) await replyMomentCommentAsAgent(repository, actor, commentId, [content], signal, mention);
    else await commentMomentAsAgent(repository, actor, momentId, [content], signal, mention);
  } catch (error) {
    await repository.failMention(deliveryId, attempt);
    throw error;
  }
}
