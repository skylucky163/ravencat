import React, { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Heart } from 'lucide-react-native';
import { AIAvatar, Button, EmptyState, NavigationHeader, showAppDialog } from '@shared/ui';
import { useTheme } from '@shared/theme';
import { loadUserInbox, consumeUserInbox } from '../presentationFacade';
import { formatTime } from './momentItem/formatters';

const labels = {
  moment_published: '发布了新动态', like_on_your_moment: '赞了你的朋友圈',
  comment_on_your_moment: '评论了你的朋友圈', reply_to_your_comment: '回复了你的评论',
};

export default function MomentInboxScreen({ onBack, onOpen }: {
  onBack(): void;
  onOpen(momentId: string, commentId: string | null): void;
}) {
  const { colors } = useTheme();
  const [items, setItems] = useState<Awaited<ReturnType<typeof loadUserInbox>>>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (failed) return;
    let active = true;
    void loadUserInbox().then(rows => { if (active) setItems(rows); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [failed]);

  // 列表提交到界面后再确认这批记录。详情返回时仍看原快照，不再次拉取或消费。
  useEffect(() => {
    if (!items?.length) return;
    void consumeUserInbox(items.map(item => item.seq)).catch(() => {
      showAppDialog({ title: '未能标为已读', message: '这些消息会保留在未读列表中。', tone: 'error' });
    });
  }, [items]);

  return <SafeAreaView style={{ flex: 1, backgroundColor: colors.background.screen }}>
    <NavigationHeader title="时刻消息" onGoBack={onBack} />
    {failed ? <View><EmptyState title="消息加载失败" /><Button title="重试" onPress={() => setFailed(false)} /></View>
      : !items ? <ActivityIndicator style={{ marginTop: 36 }} />
      : <FlatList data={items} keyExtractor={item => String(item.seq)} ListEmptyComponent={<EmptyState title="暂无新消息" />}
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button" onPress={() => onOpen(item.momentId, item.commentId)}
            style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.surface.muted : colors.surface.default, borderColor: colors.border.light }]}>
            <AIAvatar name={item.actor.displayName} avatarUrl={item.actor.avatar} size="small" />
            <View style={styles.body}>
              <View style={styles.line}>
                <Text numberOfLines={1} style={[styles.name, { color: colors.brand.primary }]}>{item.actor.displayName}</Text>
                <Text style={{ fontSize: 12, color: colors.text.tertiary }}>{formatTime(item.createdAt)}</Text>
              </View>
              <View style={styles.line}>
                {item.eventType === 'like_on_your_moment' && <Heart color={colors.feedback.error} fill={colors.feedback.error} size={14} />}
                <Text style={{ color: colors.text.secondary }}>{labels[item.eventType]}</Text>
              </View>
              {item.content && <Text style={[styles.content, { color: colors.text.primary }]}>{item.content}</Text>}
              <Text numberOfLines={1} style={[styles.quote, { color: colors.text.secondary, borderColor: colors.border.strong }]}>
                {item.quote.trim() || '[图片]'}
              </Text>
            </View>
          </Pressable>
        )} />}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 12, padding: 18, borderBottomWidth: StyleSheet.hairlineWidth },
  body: { flex: 1, gap: 6 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { flex: 1, fontSize: 16, fontWeight: '600' },
  content: { fontSize: 16, lineHeight: 23 },
  quote: { marginTop: 3, borderLeftWidth: 2, paddingLeft: 9, fontSize: 13, lineHeight: 18 },
});
