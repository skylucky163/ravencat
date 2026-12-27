/** 评分只看可见事件的身份。真正取得执行权以后才打开影响本轮的正文。 */
import { aiAssistantRepository } from '@features/assistants';
import { getDirectChatBlock, isDirectChatBlocked } from '@features/chat';
import type { CompanionRuntimeDependencies } from '@features/companion/composition';
import { listAssistantUnreadMail, readAssistantMail } from '@features/mail';
import { momentRepository, readMomentDetail, MomentDomainError } from '@features/moments';
import { readLinkedMemory } from '@features/memory';
import { protocolRepository } from '@features/protocol/composition';
import { resolveAssistantPromptConfiguration } from '@features/prompting';
import { resolveAllowedToolNames } from './agent';

async function access(aiId: string) {
  const ai = await aiAssistantRepository.getById(aiId);
  if (!ai?.enableTools) return null;
  const [config, allowed] = await Promise.all([
    resolveAssistantPromptConfiguration({ assistantId: aiId, scenarioId: 'chat.private_reply', toolsEnabled: true }),
    resolveAllowedToolNames(aiId),
  ]);
  return { agentId: ai.agentId, moments: config.socialEnabled && allowed.includes('getMomentDetail'),
    mail: config.mailSocialEnabled && allowed.includes('read_in_app_mail'), allowed };
}

export const longingSignals: CompanionRuntimeDependencies['longing'] = {
  async linkedContent(aiId, type, id) {
    const permissions = await access(aiId);
    if (type === 'memory') return permissions?.allowed.includes('recall_memory') ? readLinkedMemory(aiId, id) : null;
    if (!permissions?.allowed.includes('getProtocols')) return null;
    return (await protocolRepository.getByAI(aiId)).find(protocol => protocol.id === id)?.content ?? null;
  },
  async social(aiId) {
    const [permissions, directBlock] = await Promise.all([
      access(aiId),
      getDirectChatBlock(aiId),
    ]);
    const block = isDirectChatBlocked(directBlock)
      ? { user: directBlock.userAt !== null, assistant: directBlock.assistantAt !== null }
      : undefined;
    if (!permissions) return { posts: 0, letters: 0, ...(block ? { block } : {}) };
    const [deliveries, mail] = await Promise.all([
      permissions.moments ? momentRepository.listUnreadSocialDeliveries(permissions.agentId) : [],
      permissions.mail ? listAssistantUnreadMail(aiId, 1) : null,
    ]);
    const latest = deliveries.filter(item => item.actorType === 'user' && item.eventType === 'moment_published')
      .sort((a, b) => b.deliverySeq - a.deliverySeq)[0];
    return {
      posts: new Set(deliveries.map(item => item.sourceMomentId)).size,
      letters: mail?.total ?? 0,
      ...(block ? { block } : {}),
      moment: latest && { seq: latest.deliverySeq, id: latest.sourceMomentId },
      mailId: mail?.messages[0]?.id,
    };
  },
  async detail(aiId, score) {
    const permissions = await access(aiId);
    const lines: string[] = [];
    if (score.moment) {
      if (!permissions?.moments) return null;
      try {
        const detail = await readMomentDetail(momentRepository, permissions.agentId, score.moment.id);
        lines.push(detail.message);
      } catch (error) {
        if (error instanceof MomentDomainError && error.code === 'moment_not_visible') return null;
        throw error;
      }
    }
    if (score.mailId) {
      if (!permissions?.mail) return null;
      const mail = await readAssistantMail(aiId, score.mailId);
      if (!mail) return null;
      lines.push(JSON.stringify({ subject: mail.subject, body: mail.body, from: mail.senderAgentId }));
    }
    for (const item of score.items) {
      if (!item.link) continue;
      const source = await longingSignals.linkedContent(aiId, item.link.type, item.link.id);
      if (source) lines.push(item.text + '的来由 · ' + source);
    }
    const options = [permissions?.allowed.includes('aiCreateMoment') && '发条新时刻',
      permissions?.allowed.includes('send_in_app_mail') && '写一封新信'].filter(Boolean);
    if (options.length) lines.unshift('想分享近况的话，也可以' + options.join('或') + '。');
    return lines.join('\n');
  },
};
