import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SquarePen } from 'lucide-react-native';
import { getAssistantDisplayName, listAIAssistantSummaries, type AIAssistantSummary } from '@features/assistants';
import { getCurrentUserProfile, type UserProfile } from '@features/profile';
import { ThemedSurface, useTheme, useThemedStyles } from '@shared/theme';
import { AIAvatar, EmptyState, NavigationHeader, UserAvatar } from '@shared/ui';
import { listMailPreviews } from '../application/Mail';
import type { MailPreview } from '../domain/Mail';
import { MailRefreshButton } from './MailRefreshButton';
import { createMailStyles } from './MailScreen.styles';
import { useMailQuery } from './useMailQuery';

const mailDateTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function MailAvatarRail({ children }: { children: React.ReactNode }) {
  const theme = useTheme();
  const styles = useThemedStyles(createMailStyles);
  const scrollX = useSharedValue(0);
  const viewportWidth = useSharedValue(0);
  const contentWidth = useSharedValue(0);
  const pull = useSharedValue(0);
  const trackScroll = useAnimatedScrollHandler(event => { scrollX.value = event.contentOffset.x; });

  const gesture = useMemo(() => {
    const stretch = Gesture.Pan().maxPointers(1).activeOffsetX([-8, 8]).failOffsetY([-12, 12])
      .onStart(() => cancelAnimation(pull))
      .onChange(({ changeX }) => {
        const end = Math.max(0, contentWidth.value - viewportWidth.value);
        const next = pull.value + changeX;
        const atEdge = next > 0 ? scrollX.value <= 1 : scrollX.value >= end - 1;
        pull.value = atEdge ? Math.max(-144, Math.min(144, next)) : 0;
      })
      .onFinalize(() => {
        // 系统接管或取消手势时也要归位，避免边缘停在上一次拖动的位置。
        if (pull.value !== 0) {
          pull.value = withSpring(0, { damping: 26, stiffness: 280, overshootClamping: true });
        }
      });
    return Gesture.Simultaneous(Gesture.Native(), stretch);
  }, [contentWidth, pull, scrollX, viewportWidth]);
  const stretchStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: 32 * pull.value / (56 + Math.abs(pull.value)) }],
  }));

  return <View style={styles.avatarRail}>
    <GestureDetector gesture={gesture}>
      <Animated.ScrollView horizontal overScrollMode="never" showsHorizontalScrollIndicator={false}
        fadingEdgeLength={theme.spacing.lg} onScroll={trackScroll} scrollEventThrottle={16}
        onLayout={event => { viewportWidth.value = event.nativeEvent.layout.width; }}
        onContentSizeChange={width => { contentWidth.value = width; }}>
        <Animated.View style={[styles.avatarRailContent, stretchStyle]}>{children}</Animated.View>
      </Animated.ScrollView>
    </GestureDetector>
  </View>;
}

export function MailInboxScreen({ onBack, onCompose, onOpenThread }: {
  onBack(): void;
  onCompose(): void;
  onOpenThread(threadId: string, messageId: number): void;
}) {
  const theme = useTheme();
  const styles = useThemedStyles(createMailStyles);
  const { data: messages, error, reload } = useMailQuery(listMailPreviews);
  const [profile, setProfile] = useState<UserProfile | null>();
  const [assistants, setAssistants] = useState<AIAssistantSummary[] | null>(null);
  const [selectedSenderId, setSelectedSenderId] = useState<string | null>(null);

  useFocusEffect(useCallback(() => {
    let active = true;
    void getCurrentUserProfile().then(value => { if (active) setProfile(value); }, () => { if (active) setProfile(null); });
    void listAIAssistantSummaries().then(value => { if (active) setAssistants(value); }, () => { if (active) setAssistants([]); });
    return () => { active = false; };
  }, []));

  const senders = useMemo(() => {
    if (assistants === null) return [];
    const byId = new Map(assistants.map(assistant => [assistant.id, {
      id: assistant.id, name: getAssistantDisplayName(assistant), avatar: assistant.avatar,
      latestIncomingId: 0, unreadCount: 0,
    }]));
    for (const mail of messages ?? []) {
      if (mail.direction !== 'from_assistant') continue;
      // 回收或删除 AI 后，邮件仍通过信封中的身份归入原发件人。
      const sender = byId.get(mail.assistantId) ?? {
        id: mail.assistantId, name: mail.assistantName, avatar: null, latestIncomingId: 0, unreadCount: 0,
      };
      sender.latestIncomingId = Math.max(sender.latestIncomingId, mail.id);
      if (mail.readAt === null) sender.unreadCount++;
      byId.set(mail.assistantId, sender);
    }
    return Array.from(byId.values()).sort((left, right) =>
      Number(right.unreadCount > 0) - Number(left.unreadCount > 0) || right.latestIncomingId - left.latestIncomingId);
  }, [assistants, messages]);
  const selectedId = senders.some(sender => sender.id === selectedSenderId) ? selectedSenderId : null;
  const visibleMail = useMemo(() => messages?.filter(mail => selectedId === null
    ? mail.direction === 'to_assistant'
    : mail.direction === 'from_assistant' && mail.assistantId === selectedId), [messages, selectedId]);

  const renderPreview = ({ item }: { item: MailPreview }) => {
    const unread = item.direction === 'from_assistant' && item.readAt === null;
    const address = `${item.direction === 'to_assistant' ? '致' : '来自'} ${item.assistantName}`;
    const date = mailDateTime.format(new Date(item.createdAt));
    return <Pressable accessibilityRole="button"
      accessibilityLabel={`${unread ? '未读，' : ''}${address}，${item.subject}，${date}`}
      onPress={() => onOpenThread(item.threadId, item.id)}
      style={({ pressed }) => [styles.previewRow, pressed && styles.previewPressed]}>
      <View style={styles.row}>
        <Text style={styles.previewAddress} numberOfLines={1}>{address}</Text>
        <Text style={styles.secondary}>{date}</Text>
      </View>
      <View style={styles.previewSubjectRow}>
        {unread && <View style={styles.unread} />}
        <Text style={[styles.previewSubject, unread && styles.unreadSubject]} numberOfLines={1}>{item.subject}</Text>
      </View>
      <Text style={styles.previewBody} numberOfLines={1}>{item.bodyPreview.replace(/\s+/g, ' ')}</Text>
    </Pressable>;
  };

  return <SafeAreaView style={styles.inboxScreen} edges={['top', 'left', 'right', 'bottom']}>
    <NavigationHeader title="邮箱" onGoBack={onBack} sideWidth={88} rightButton={<View style={styles.headerActions}>
      <MailRefreshButton accessibilityLabel="刷新邮箱" onPress={reload} />
      <Pressable accessibilityRole="button" accessibilityLabel="写邮件" onPress={onCompose} style={styles.headerAction}>
        <SquarePen size={21} color={theme.colors.brand.primary} />
      </Pressable>
    </View>} />
    <MailAvatarRail>
      <Pressable accessibilityRole="tab" accessibilityLabel="我寄出的邮件" accessibilityState={{ selected: selectedId === null }}
        onPress={() => setSelectedSenderId(null)} style={[styles.avatarRing, selectedId === null && styles.selectedAvatarRing]}>
        {profile === undefined ? <View style={styles.avatarPlaceholder} />
          : <UserAvatar name={profile?.name} avatarUrl={profile?.avatar} shape="circle" />}
      </Pressable>
      {senders.map(sender => <Pressable key={sender.id} accessibilityRole="tab"
        accessibilityLabel={`${sender.name}的来信${sender.unreadCount > 0 ? `，${sender.unreadCount} 封未读` : ''}`}
        accessibilityState={{ selected: selectedId === sender.id }} onPress={() => setSelectedSenderId(sender.id)}
        style={[styles.avatarRing, selectedId === sender.id && styles.selectedAvatarRing]}>
        <AIAvatar name={sender.name} avatarUrl={sender.avatar} shape="circle" />
        {sender.unreadCount > 0 && <View style={styles.avatarUnread} accessible={false} pointerEvents="none" />}
      </Pressable>)}
    </MailAvatarRail>
    {error && <Text accessibilityRole="alert" style={[styles.empty, styles.error]}>{error}</Text>}
    {visibleMail === undefined ? (!error && <ActivityIndicator color={theme.colors.brand.primary} style={styles.empty} />)
      : <ThemedSurface nativeGlass={false} style={styles.inboxList}>
        <FlatList key={selectedId === null ? 'sent' : `received:${selectedId}`} data={visibleMail}
          keyExtractor={item => String(item.id)} renderItem={renderPreview}
          ItemSeparatorComponent={() => <View style={styles.previewDivider} />}
          ListEmptyComponent={<EmptyState title={selectedId === null ? '还没有寄出的邮件' : '还没有这位 AI 的来信'} />} />
      </ThemedSurface>}
  </SafeAreaView>;
}
