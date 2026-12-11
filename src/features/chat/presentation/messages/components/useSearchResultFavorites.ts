/** 搜索结果按行直接收藏：收藏身份按消息批量读取，每行只读一次，写入期间拒绝重复提交。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ToastAndroid } from 'react-native';
import { showAppDialog } from '@shared/ui';
import { createChatFavorite, listChatFavoriteRefs, removeChatFavorite } from '../../../favorites/application/ChatFavorites';
import type { ChatMessageRecord, ChatSearchRecord } from '../../../messages/domain/ChatMessageSearch';

export function useSearchResultFavorites(
  records: readonly ChatSearchRecord[] | null,
  sourceName: string,
  assistantId?: string,
) {
  // null 表示已确认未收藏；缺少键时等待首次读取，避免把未知状态当成未收藏。
  const [favorites, setFavorites] = useState<ReadonlyMap<number, string | null>>(() => new Map());
  const pending = useRef(new Set<number>());
  const requested = useRef(new Set<number>());
  const mounted = useRef(false);
  const messageIds = useMemo(() => (records ?? []).flatMap(record =>
    'messageId' in record && record.canFavorite ? [record.messageId] : []), [records]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    // 下一页不撤销上一页的读取。同一消息的读取和首次写入按顺序发生。
    const fresh = messageIds.filter(messageId => !requested.current.has(messageId));
    if (fresh.length === 0) return;
    for (const messageId of fresh) requested.current.add(messageId);
    void listChatFavoriteRefs(fresh).then(refs => {
      if (!mounted.current) return;
      setFavorites(previous => {
        const next = new Map(previous);
        for (const id of fresh) next.set(id, null);
        for (const ref of refs) next.set(ref.sourceMessageId, ref.id);
        return next;
      });
    }).catch((error: unknown) => {
      for (const id of fresh) requested.current.delete(id);
      if (mounted.current) showAppDialog({ title: '收藏状态加载失败', message: error instanceof Error ? error.message : '无法读取收藏状态', tone: 'error' });
    });
  }, [messageIds]);

  const toggle = useCallback(async (record: ChatMessageRecord) => {
    const favoriteId = favorites.get(record.messageId);
    if (favoriteId === undefined || pending.current.has(record.messageId)) return;
    pending.current.add(record.messageId);
    try {
      if (favoriteId) {
        await removeChatFavorite(favoriteId);
        setFavorites(previous => new Map(previous).set(record.messageId, null));
        ToastAndroid.show('已取消收藏', ToastAndroid.SHORT);
      } else {
        const favorite = await createChatFavorite({ messageId: record.messageId, sourceName, assistantId });
        setFavorites(previous => new Map(previous).set(record.messageId, favorite.id));
        ToastAndroid.show('已收藏', ToastAndroid.SHORT);
      }
    } catch (error) {
      showAppDialog({
        title: favoriteId ? '取消收藏失败' : '收藏失败',
        message: error instanceof Error ? error.message : '无法更新收藏状态', tone: 'error',
      });
    } finally {
      pending.current.delete(record.messageId);
    }
  }, [favorites, sourceName, assistantId]);

  return { favorites, toggle };
}
