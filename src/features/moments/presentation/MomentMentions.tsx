import React, { useEffect, useState } from 'react';
import { MentionCandidateList } from '@shared/ui';
import { listMentionCandidates } from '../presentationFacade';
import type { MomentAudienceCandidate, MomentAudienceDraft } from './MomentAudienceDraft';

interface Token { start: number; end: number; agentId: string }

/** 只有选择过的片段能唤起 AI。局部改字就撤销该片段，手打同名文本不会获得身份。 */
export function useMomentMentions(text: string, setText: (next: string) => void) {
  const [tokens, setTokens] = useState<Token[]>([]);
  const [cursor, setCursor] = useState(0);
  useEffect(() => {
    if (!text && tokens.length) setTokens([]);
  }, [text, tokens.length]);
  const change = (next: string, selected?: MomentAudienceCandidate) => {
    let start = 0;
    while (start < text.length && text[start] === next[start]) start++;
    let end = text.length;
    const delta = next.length - text.length;
    while (end > start && end + delta > start && text[end - 1] === next[end + delta - 1]) end--;
    const kept = tokens.filter(t => t.end <= start || t.start >= end).map(t =>
      t.start >= end ? { ...t, start: t.start + delta, end: t.end + delta } : t);
    if (selected) {
      const at = text.lastIndexOf('@', cursor - 1);
      kept.push({ start: at, end: at + selected.displayName.length + 1, agentId: selected.agentId });
    }
    setTokens(kept);
    setText(next);
    setCursor(end + delta);
  };
  const match = text.slice(0, cursor).match(/@([^@\s]*)$/u);
  const query = match && !tokens.some(t => t.start < cursor && cursor <= t.end) ? match[1] : null;
  return {
    ids: tokens.map(t => t.agentId),
    change, setCursor, query,
    select: (candidate: MomentAudienceCandidate) => {
      const at = text.lastIndexOf('@', cursor - 1);
      change(text.slice(0, at) + '@' + candidate.displayName + ' ' + text.slice(cursor), candidate);
    },
  };
}

export function MomentMentions({ mentions, momentId, audience, disabled }: {
  mentions: ReturnType<typeof useMomentMentions>;
  momentId?: string;
  audience?: MomentAudienceDraft;
  disabled?: boolean;
}) {
  const [candidates, setCandidates] = useState<MomentAudienceCandidate[] | null>(null);
  const { query, ids, select } = mentions;
  const open = query !== null;
  useEffect(() => {
    if (!open) return;
    let active = true;
    setCandidates(null);
    void listMentionCandidates(momentId).then(items => { if (active) setCandidates(items); })
      .catch(error => {
        if (active) setCandidates([]);
        console.error('[Moments] 点名列表加载失败', error);
      });
    return () => { active = false; };
  }, [open, momentId]);
  if (!open || !candidates) return null;
  const eligible = candidates.filter(item =>
    !ids.includes(item.agentId)
    && (!audience || audience.mode === 'all' || audience.viewerAgentIds.includes(item.agentId) === (audience.mode === 'selected')));
  return (
    <MentionCandidateList
      candidates={eligible}
      query={query}
      keyExtractor={item => item.agentId}
      onSelect={select}
      disabled={disabled}
      emptyText="没有可点名的 AI"
    />
  );
}
