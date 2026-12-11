import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AssistantMultiSelect } from '@features/assistants';
import { ThemedSurface, useTheme, useThemedStyles } from '@shared/theme';
import { Button, EmptyState, InputField, KeyboardAvoidingContainer, NavigationHeader, useBusyBackHandler } from '@shared/ui';
import { listMailRecipients, listMailThread, sendMailToAssistants } from '../application/Mail';
import { MAIL_BODY_LIMIT, MAIL_SUBJECT_LIMIT, type MailMessage } from '../domain/Mail';
import { createMailComposerStyles } from './MailComposerScreen.styles';

type Recipient = Awaited<ReturnType<typeof listMailRecipients>>[number];
type ComposeTarget = { kind: 'new'; recipients: Recipient[] } | { kind: 'reply'; original: MailMessage };
type ComposeContent = ComposeTarget | { kind: 'loading' } | { kind: 'missing' } | { kind: 'error' };

async function loadComposeContent(threadId: string | undefined): Promise<ComposeContent> {
  if (threadId === undefined) return { kind: 'new', recipients: await listMailRecipients() };
  const [original] = await listMailThread(threadId);
  return original ? { kind: 'reply', original } : { kind: 'missing' };
}

export function MailComposerScreen({ threadId, onBack, onSent }: {
  threadId?: string;
  onBack(): void;
  onSent(threadIds: readonly string[]): void;
}) {
  const theme = useTheme();
  const styles = useThemedStyles(createMailComposerStyles);
  const [content, setContent] = useState<ComposeContent>({ kind: 'loading' });
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [assistantIds, setAssistantIds] = useState<string[]>([]);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const sending = useRef(false);
  useBusyBackHandler(busy);

  useEffect(() => {
    let active = true;
    void loadComposeContent(threadId).then(result => {
      if (active) setContent(result);
    }, () => {
      if (active) setContent({ kind: 'error' });
    });
    return () => { active = false; };
  }, [threadId, loadAttempt]);

  const send = async (target: ComposeTarget) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setSendError(null);
    let sentThreads: string[];
    try {
      if (target.kind === 'reply') {
        const { assistantId, subject, threadId } = target.original;
        sentThreads = await sendMailToAssistants({ assistantId, subject, threadId, body });
      } else {
        sentThreads = await sendMailToAssistants({ assistantIds, subject, body });
      }
    } catch (cause) {
      setSendError(cause instanceof Error ? cause.message : '邮件发送失败，请重试');
      return;
    } finally {
      sending.current = false;
      setBusy(false);
    }
    Keyboard.dismiss();
    onSent(sentThreads);
  };

  let page: React.ReactNode;
  if (content.kind === 'loading') {
    page = <View style={styles.loading}><ActivityIndicator accessibilityLabel="正在读取邮件信息"
      color={theme.colors.brand.primary} /></View>;
  } else if (content.kind === 'error') {
    page = <EmptyState title={threadId === undefined ? '无法读取收件人' : '无法读取原邮件'}
      actionText="重试" onAction={() => {
        setContent({ kind: 'loading' });
        setLoadAttempt(attempt => attempt + 1);
      }} />;
  } else if (content.kind === 'missing') {
    page = <EmptyState title="找不到要回复的邮件" />;
  } else if (content.kind === 'new' && content.recipients.length === 0) {
    page = <EmptyState title="暂无可选的收件人" />;
  } else {
    page = <>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.form}>
        <ThemedSurface variant="card" nativeGlass={false} style={styles.addressCard}>
          <View style={styles.recipientSection}>
            {content.kind === 'reply' ? <View style={styles.replyRecipient}>
              <Text style={styles.label}>收件人</Text>
              <Text style={styles.recipientName}>{content.original.assistantName}</Text>
            </View> : <AssistantMultiSelect assistants={content.recipients} label="收件人" collapsible disabled={busy}
              selectedIds={assistantIds} onToggle={id => {
                setAssistantIds(ids => ids.includes(id) ? ids.filter(selectedId => selectedId !== id) : [...ids, id]);
              }} />}
          </View>
          {content.kind === 'reply' ? <View style={styles.replySubject}>
            <Text style={styles.label}>主题</Text>
            <Text style={styles.subject}>{content.original.subject}</Text>
          </View> : <InputField label="主题" placeholder="填写邮件主题" value={subject} onChangeText={setSubject}
            maxLength={MAIL_SUBJECT_LIMIT} editable={!busy} style={styles.field} />}
        </ThemedSurface>
        <ThemedSurface variant="card" nativeGlass={false} style={styles.letterCard}>
          <InputField label="正文" placeholder="在这里写信…" value={body} onChangeText={setBody} multiline autoGrow
            maxLength={MAIL_BODY_LIMIT} editable={!busy} style={styles.field} inputStyle={styles.bodyInput} />
        </ThemedSurface>
      </ScrollView>
      <ThemedSurface variant="navigation" style={styles.footer}>
        {sendError && <Text accessibilityRole="alert" style={styles.error}>{sendError}</Text>}
        <Button title={busy ? '正在发送…' : content.kind === 'reply' ? '发送回复' : '发送邮件'}
          disabled={busy || !body.trim() || (content.kind === 'new' && (!subject.trim() || assistantIds.length === 0))}
          onPress={() => void send(content)} />
      </ThemedSurface>
    </>;
  }

  return <SafeAreaView style={styles.screen} edges={['top', 'left', 'right', 'bottom']}>
    <NavigationHeader title={threadId === undefined ? '写邮件' : '回复邮件'} onGoBack={busy ? null : onBack} />
    <KeyboardAvoidingContainer style={styles.screen}>{page}</KeyboardAvoidingContainer>
  </SafeAreaView>;
}
