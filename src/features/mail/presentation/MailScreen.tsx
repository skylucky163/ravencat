import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DEFAULT_USER_PROFILE, getCurrentUserProfile } from '@features/profile';
import { ThemedSurface, useTheme, useThemedStyles } from '@shared/theme';
import { Button, NavigationHeader } from '@shared/ui';
import { listMailThread, markMailRead, retryMailReply } from '../application/Mail';
import type { MailMessage, MailThreadMessage } from '../domain/Mail';
import { MailRefreshButton } from './MailRefreshButton';
import { createMailStyles } from './MailScreen.styles';
import { useMailQuery } from './useMailQuery';

type MailRound = { original: MailThreadMessage; reply: MailThreadMessage | undefined };

function groupMailRounds(messages: readonly MailThreadMessage[]): MailRound[] {
  const originals: MailThreadMessage[] = [];
  const replies = new Map<number, MailThreadMessage>();
  // 多封邮件可能同时等待回信，按保存的回复关系配对，避免到达顺序影响分组。
  for (const message of messages) {
    if (message.replyToId === null) originals.push(message);
    else replies.set(message.replyToId, message);
  }
  return originals.reverse().map(original => ({ original, reply: replies.get(original.id) }));
}

export function MailScreen({ threadId, messageId, onBack, onCompose }: {
  threadId: string;
  messageId?: string;
  onBack(): void;
  onCompose(): void;
}) {
  const styles = useThemedStyles(createMailStyles);
  const theme = useTheme();
  const query = useCallback(() => listMailThread(threadId), [threadId]);
  const { data: messages, error, reload } = useMailQuery(query);
  const [userName, setUserName] = useState(DEFAULT_USER_PROFILE.name);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const openedMail = messageId === undefined ? undefined : messages?.find(mail => String(mail.id) === messageId);
  const unreadMessageId = openedMail?.direction === 'from_assistant' && openedMail.readAt === null ? openedMail.id : undefined;
  const rounds = useMemo(() => groupMailRounds(messages ?? []), [messages]);
  const openedRoundId = openedMail?.replyToId ?? openedMail?.id;
  const currentRound = rounds.find(round => round.original.id === openedRoundId) ?? rounds[0];
  const history = rounds.filter(round => round !== currentRound);

  useEffect(() => {
    let active = true;
    void getCurrentUserProfile().then(profile => {
      if (active) setUserName(profile.name);
    }, error => {
      if (active) console.error('[Mail] 无法读取发件人名称', error);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (unreadMessageId === undefined) return;
    void markMailRead(unreadMessageId).catch(() => setReadError('无法更新这封邮件的已读状态'));
  }, [unreadMessageId]);

  const renderLetter = (letter: MailMessage, waitingForDelivery = false) => <View style={styles.letter}>
    <View style={styles.row}>
      <Text style={styles.sender}>{letter.direction === 'from_assistant' ? letter.assistantName : userName}</Text>
      <Text style={styles.secondary}>{new Date(letter.createdAt).toLocaleString()}</Text>
    </View>
    <Text selectable style={styles.body}>{letter.body}</Text>
    {letter.replyState === 'queued' || letter.replyState === 'running' || waitingForDelivery
      ? <Text style={styles.secondary}>等待 AI 回信…</Text> : null}
    {letter.replyState === 'failed' ? <>
      <Text style={styles.error}>{letter.replyError}</Text>
      <Button title="重试回信" variant="secondary" onPress={() => {
        setRetryError(null);
        void retryMailReply(letter.id).catch(() => setRetryError('无法重试回信，请稍后再试'));
      }} />
    </> : null}
  </View>;

  const renderRound = ({ original, reply }: MailRound, current: boolean) => <ThemedSurface
    variant="card" nativeGlass={current} style={styles.round}>
    {current && reply ? <>
      {renderLetter(reply)}
      <View style={styles.replySource}>
        <Text style={styles.secondary}>回复于：</Text>
        {renderLetter(original)}
      </View>
    </> : <>
      {renderLetter(original, original.replyState === 'replied' && !reply)}
      {reply && <>
        <View style={styles.letterDivider} />
        {renderLetter(reply)}
      </>}
    </>}
  </ThemedSurface>;

  return <SafeAreaView style={styles.screen} edges={['top', 'left', 'right', 'bottom']}>
    <NavigationHeader title="邮件详情" onGoBack={onBack} sideWidth={44}
      rightButton={<MailRefreshButton accessibilityLabel="刷新邮件" onPress={reload} />} />
    {error || retryError || readError ? <Text accessibilityRole="alert" style={[styles.empty, styles.error]}>{error ?? retryError ?? readError}</Text> : null}
    {messages === null && !error ? <ActivityIndicator color={theme.colors.brand.primary} style={styles.empty} /> : null}
    {messages !== null ? <FlatList key={currentRound?.original.id} data={history} keyExtractor={round => String(round.original.id)}
      contentContainerStyle={styles.list} renderItem={({ item }) => renderRound(item, false)}
      ListHeaderComponent={currentRound && <View style={styles.threadHeading}>
        <Text accessibilityRole="header" selectable style={styles.threadSubject}>主题：{currentRound.original.subject}</Text>
        {renderRound(currentRound, true)}
        {history.length > 0 && <View style={styles.letterDivider} />}
      </View>}
      ListEmptyComponent={currentRound ? null : <Text style={styles.empty}>找不到这封邮件</Text>} /> : null}
    {currentRound && <View style={styles.footer}><Button title="回复邮件" onPress={onCompose} /></View>}
  </SafeAreaView>;
}
