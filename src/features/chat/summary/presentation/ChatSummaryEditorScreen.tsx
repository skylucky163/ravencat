/** 摘要编辑拥有独立路由草稿；手动新增与 AI 重新总结都只在保存后写库。 */
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ThemedSurface, useTheme, useThemedStyles } from '@shared/theme';
import { AppTextInput, KeyboardAvoidingContainer, NavigationHeader, useBusyBackHandler, showAppDialog } from '@shared/ui';
import { createChatSummary, deleteChatSummary, editChatSummary, getChatSummaryContext, getChatSummaryRewriteAvailability, rewriteChatSummary, saveRewrittenChatSummary } from '../application/ChatSummary';
import type { ChatSummaryRewriteAvailability, ChatSummarySegment, ChatSummaryTask } from '../domain/ChatSummaryRepository';
import ChatSummaryDiagnostics from './ChatSummaryDiagnostics';
import ChatSecondarySummaryScreen from './ChatSecondarySummaryScreen';
import ChatSummaryRewriteConfirm, { shouldConfirmLegacyChatSummaryRewrite } from './ChatSummaryRewriteConfirm';
import { createChatSummaryStyles } from './chatSummaryStyles';

function formatSourceRange(start: string | null, end: string | null): string {
  if (start && end) return `${new Date(start).toLocaleString()} 至 ${new Date(end).toLocaleString()}`;
  const value = start ?? end;
  return value ? new Date(value).toLocaleString() : '';
}

export default function ChatSummaryEditorScreen({ conversationId, segmentId, onBack, onEditSource }: {
  conversationId: string; segmentId?: string; onBack(): void; onEditSource(id: string): void;
}) {
  const theme = useTheme();
  const styles = useThemedStyles(createChatSummaryStyles);
  const editing = segmentId !== undefined;
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(editing);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rewriting, setRewriting] = useState(false);
  const [rewritePending, setRewritePending] = useState(false);
  const [level, setLevel] = useState<'primary' | 'secondary'>('primary');
  const [task, setTask] = useState<ChatSummaryTask | null>(null);
  const [segment, setSegment] = useState<ChatSummarySegment | null>(null);
  const [rewrite, setRewrite] = useState<ChatSummaryRewriteAvailability | null>(null);
  const [baseToken, setBaseToken] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmRewrite, setConfirmRewrite] = useState(false);
  const mounted = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const rewriteLock = useRef(false);
  const locked = busy || rewriting || rewritePending;
  useBusyBackHandler(locked);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abortRef.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (segmentId === undefined) return;
    let active = true;
    void (async () => {
      try {
        const snapshot = await getChatSummaryContext(conversationId);
        if (!active) return;
        const found = snapshot.segments.find((value) => value.id === segmentId);
        if (!found) { setError('这段摘要已不存在'); return; }
        setContent(found.content);
        setLevel(found.level);
        setSegment(found);
        setTask(snapshot.tasks.find((value) => value.segmentIds.includes(found.id)) ?? null);
        if (found.level === 'primary') {
          try {
            const availability = await getChatSummaryRewriteAvailability(conversationId, segmentId);
            if (active) setRewrite(availability);
          } catch (failure) {
            if (active) setRewrite({ available: false, reason: failure instanceof Error ? failure.message : '读取原始对话失败', legacyCallSource: false });
          }
        }
      } catch (failure) {
        if (active) setError(failure instanceof Error ? failure.message : '读取摘要失败');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [conversationId, segmentId]);
  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    try { await operation(); onBack(); }
    catch (failure) { showAppDialog({ title: '操作失败', message: failure instanceof Error ? failure.message : '请稍后再试', tone: 'error' }); }
    finally { setBusy(false); }
  };
  const startRewrite = async () => {
    if (!segmentId || !segment) {
      rewriteLock.current = false;
      if (mounted.current) setRewritePending(false);
      return;
    }
    setRewriting(true);
    setNotice(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const result = await rewriteChatSummary(conversationId, segmentId,
        { content: segment.content, updatedAt: segment.updatedAt }, controller.signal);
      if (!mounted.current || controller.signal.aborted) return;
      if (result.content === null) {
        showAppDialog({ title: '本批无新增', message: 'AI 没有从这段原文中发现需要新增或修正的记忆，草稿保持不变。' });
        return;
      }
      setContent(result.content);
      setBaseToken(result.baseToken);
      setNotice('AI 已重新总结，结果只填入草稿；点击保存后才会更新摘要。');
    } catch (failure) {
      if (!mounted.current || controller.signal.aborted) return;
      showAppDialog({ title: '重新总结失败', message: failure instanceof Error ? failure.message : '请稍后再试', tone: 'error' });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      rewriteLock.current = false;
      if (mounted.current) { setRewriting(false); setRewritePending(false); }
    }
  };
  const requestRewrite = () => {
    if (!rewrite?.available || locked || rewriteLock.current) return;
    // 同步资格覆盖偏好读取、确认弹窗与模型生成，不等待 React 状态更新。
    rewriteLock.current = true;
    setRewritePending(true);
    if (!rewrite.legacyCallSource) { void startRewrite(); return; }
    void shouldConfirmLegacyChatSummaryRewrite().then((confirm) => {
      if (!mounted.current) { rewriteLock.current = false; return; }
      if (confirm) setConfirmRewrite(true); else void startRewrite();
    }).catch(() => {
      if (!mounted.current) { rewriteLock.current = false; return; }
      setConfirmRewrite(true);
    });
  };
  if (level === 'secondary' && !loading && !error) return <ChatSecondarySummaryScreen conversationId={conversationId} onBack={onBack} onEditSource={onEditSource} />;
  const range = segment ? formatSourceRange(segment.sourceStartAt, segment.sourceEndAt) : '';
  return <>
    <SafeAreaView style={styles.screen}><KeyboardAvoidingContainer style={styles.screen}>
      <NavigationHeader title={editing ? '编辑摘要' : '新增摘要'} onGoBack={() => { if (!locked) onBack(); }} rightButton={<Pressable disabled={loading || !!error || locked || !content.trim()} onPress={() => { void run(async () => {
        if (!editing) { await createChatSummary(conversationId, content); return; }
        if (baseToken) await saveRewrittenChatSummary(conversationId, segmentId!, baseToken, content);
        else await editChatSummary(conversationId, segmentId!, content);
      }); }}><Text style={styles.action}>{rewriting ? '重写中' : busy ? '保存中' : '保存'}</Text></Pressable>} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        {loading ? <ActivityIndicator color={theme.colors.brand.primary} /> : error ? <Text style={styles.danger}>{error}</Text> : <>
          <ThemedSurface variant="card" nativeGlass={false} style={styles.card}>
            <AppTextInput multiline style={styles.editor} value={content} onChangeText={(value) => { setContent(value); if (notice) setNotice(null); }} editable={!locked} placeholder="写下希望长期保留的聊天摘要…" placeholderTextColor={theme.colors.text.secondary} />
            <Text style={styles.meta}>修改这条一级摘要不会自动更新二级正文，需要同步时请分别修改。</Text>
          </ThemedSurface>
          {editing && level === 'primary' && <ThemedSurface variant="card" nativeGlass={false} style={styles.card}>
            <Pressable accessibilityRole="button" accessibilityLabel="AI 重新总结" disabled={locked || !rewrite?.available} onPress={requestRewrite}>
              <Text style={rewrite?.available && !locked ? styles.action : styles.disabledAction}>{rewriting ? 'AI 重新总结中…' : 'AI 重新总结'}</Text>
            </Pressable>
            {range !== '' && <Text style={styles.meta}>原始对话时间范围：{range}</Text>}
            {rewriting && <Text style={styles.meta}>AI 正在根据原始对话重新总结，完成后只填入当前草稿，点击保存才生效。</Text>}
            {!rewriting && rewrite && !rewrite.available && <Text style={styles.meta}>{rewrite.reason}</Text>}
            {!rewriting && rewrite?.available && <Text style={styles.meta}>根据这段摘要对应的最新原始对话重新生成，结果先填入草稿，保存后生效。</Text>}
            {notice && !rewriting && <Text style={styles.meta}>{notice}</Text>}
          </ThemedSurface>}
          {editing && <Pressable disabled={locked} onPress={() => showAppDialog({ title: '删除这段摘要？', message: 'AI 不会自动补回这段已处理的摘要。', buttons: [{ text: '取消', style: 'cancel' }, { text: '删除', style: 'destructive', onPress: () => { void run(() => deleteChatSummary(conversationId, segmentId!)); } }] })}><Text style={styles.danger}>删除这段摘要</Text></Pressable>}
          {task && <ChatSummaryDiagnostics task={task} />}
          {!task && editing && <Text style={styles.meta}>这条摘要没有调用用量记录（手动记录或旧版本生成）。</Text>}
        </>}
      </ScrollView>
    </KeyboardAvoidingContainer></SafeAreaView>
    {confirmRewrite && <ChatSummaryRewriteConfirm visible
      onCancel={() => { setConfirmRewrite(false); rewriteLock.current = false; setRewritePending(false); }}
      onConfirm={() => { setConfirmRewrite(false); void startRewrite(); }} />}
  </>;
}
