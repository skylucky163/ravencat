import { useEffect, useRef, useState } from 'react';
import { ToastAndroid } from 'react-native';
import { showAppDialog } from '@shared/ui';
import { createChatFavoriteGroup, getChatFavoriteGroupId, removeChatFavoriteGroup } from '../../../favorites/application/ChatFavorites';
import { readChatReplyTurn } from '../../../messages/application/ReadChatReplyTurn';
import type { ChatMessage } from '../../../messages/domain/ChatMessage';
import { getChatMessageActions } from '../../../messages/domain/ChatMessageActions';
import { canSelectChatMessage } from '../../../messages/domain/ChatMessageSelection';
import { readChatCodeBlock } from '../../../messages/domain/ChatCodeBlock';
import { getMessageDisplayKind } from '../../../messages/domain/chatMessageMetadata';
import { copyChatMessageText } from './copyChatMessageText';

interface LoadedTurn { sessionId: string; runId: string; messages: ChatMessage[]; groupId: string | null }

export function useChatReplyTurnActions(sessionId: string | undefined, runId: string | null, sourceName: string, assistantId?: string) {
  const [loaded, setLoaded] = useState<LoadedTurn | null>(null);
  const [revision, setRevision] = useState(0);
  const saving = useRef(false);
  useEffect(() => {
    setLoaded(null);
    if (!sessionId || !runId) return;
    let active = true;
    void Promise.all([readChatReplyTurn(sessionId, runId), getChatFavoriteGroupId(sessionId, runId)]).then(([messages, groupId]) => {
      if (active) setLoaded({ sessionId, runId, messages, groupId });
    }).catch(error => {
      if (active) showAppDialog({ title: '无法读取整轮回复', message: error instanceof Error ? error.message : String(error), tone: 'error' });
    });
    return () => { active = false; };
  }, [sessionId, runId, revision]);

  const turn = loaded?.sessionId === sessionId && loaded?.runId === runId ? loaded : null;
  const messages = turn?.messages ?? [];
  const speech = messages.filter(message => canSelectChatMessage(message) && message.senderType === 'assistant');
  const text = speech.filter(message => getMessageDisplayKind(message) === 'text' && message.text.trim());
  const copyText = text.map(message => readChatCodeBlock(message.text)?.source ?? message.text).join('\n\n');
  const toggleFavorite = async () => {
    if (!turn || saving.current) return;
    saving.current = true;
    try {
      if (turn.groupId) await removeChatFavoriteGroup(turn.groupId);
      else await createChatFavoriteGroup({ sessionId: turn.sessionId, runId: turn.runId, sourceName, assistantId });
      ToastAndroid.show(turn.groupId ? '已取消整轮收藏' : '已收藏整轮回复', ToastAndroid.SHORT);
    } catch (error) {
      showAppDialog({ title: '无法更新整轮收藏', message: error instanceof Error ? error.message : String(error), tone: 'error' });
    } finally {
      saving.current = false;
      setRevision(value => value + 1);
    }
  };
  return {
    speech,
    translationTargets: text.filter(message => getChatMessageActions(message).translate),
    copy: copyText ? () => copyChatMessageText(copyText) : undefined,
    isFavorited: Boolean(turn?.groupId),
    toggleFavorite: turn && (turn.groupId || speech.some(message => getChatMessageActions(message).favorite)) ? toggleFavorite : undefined,
  };
}
