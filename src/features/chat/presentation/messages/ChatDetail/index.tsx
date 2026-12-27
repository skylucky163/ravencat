/** 单聊消息详情页，协调时间线、输入区与消息操作。 */
import { getAssistantDisplayName } from '@features/assistants';
import { showAppDialog } from '@shared/ui';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, ActivityIndicator, Animated, Text, TouchableOpacity, ToastAndroid } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import ChatHeader from '../components/ChatHeader';
import { useChatMessageSelection } from '../components/useChatMessageSelection';
import { useChatMessageShare } from '../components/useChatMessageShare';
import { useChatFavoriteAction } from '../components/useChatFavoriteAction';
import { useChatStickerAction } from '../components/useChatStickerAction';
import { useChatSaveImagesAction } from '../components/useChatSaveImagesAction';
import { getChatMessageActions } from '../../../messages/domain/ChatMessageActions';
import ChatContentShareSheet from '../components/ChatContentShareSheet';
import { ChatSelectionHeader, ChatSelectionFooter } from '../components/ChatSelectionBars';
import ChatMessageList from '../components/ChatMessageList';
import ChatInputArea, { type MoonKimiQuickAction } from '../components/ChatInputArea';
import ChatMessageActionMenu from '../components/ChatMessageActionMenu';
import ChatMessageEditor from '../components/ChatMessageEditor';
import ChatMessageTextSelectionSheet from '../components/ChatMessageTextSelectionSheet';
import ChatRegenerationConfirm, { shouldConfirmChatRegeneration } from '../components/ChatRegenerationConfirm';
import ChatReplyVersionSheet from '../components/ChatReplyVersionSheet';
import { getChatSelectionKey } from '../../../messages/domain/ChatMessageSelection';
import { canEditChatMessage } from '../../../messages/domain/ChatMessageEditing';
import { copyChatMessageText } from '../components/copyChatMessageText';
import { readChatCodeBlock } from '../../../messages/domain/ChatCodeBlock';
import ChatBackground from '../components/ChatBackground';
import { useChatDetail } from './useChatDetail';
import { useChatTurnExecutionStatus } from './useChatTurnExecutionStatus';
import { useChatRegeneration } from './useChatRegeneration';
import { cancelChatReply } from '../../../reply/application/CancelChatReply';
import { useAttachmentDraft } from './useAttachmentDraft';
import { translateMessageText } from '@features/integrations';
import { confirmChatMessageDeletion, confirmChatReplyTurnDeletion } from '../components/confirmChatMessageDeletion';
import { voiceMessagePlaybackCoordinator } from '../../../messages/application/VoiceMessagePlaybackCoordinator';
import {
  getMessageVoice,
  type ChatReplyTarget,
} from '../../../messages/domain/chatMessageMetadata';
import type { ChatMessage } from '../../../messages/domain/ChatMessage';
import type { StickerMessageSnapshot } from '../../../messages/domain/ChatSticker';
import { requestUserReply } from '../../../reply/application/RequestUserReply';
import type { ChatCallSession } from '../../../conversation/application/ChatCallGateway';
import { shouldShowTogetherListeningChatEntry } from '../../../conversation/application/ChatTogetherListeningGateway';
import type { ChatSession } from '../../../conversation/domain/SessionRepository';
import { createChatReplyTarget, type ChatDetailAIAssistantLike } from '../components/chatTypes';
import type { MessageTranslationBlock } from '../components/chatMessageRenderUtils';
import type { UserProfile } from '@features/profile';
import { createChatDetailStyles } from '../components/chatStyles';
import { useTheme } from '@shared/theme';
import { useChatComposerSurface } from '../components/useChatComposerSurface';
import { getChatFixedContextStartTarget, setFixedChatContextStart } from '../../../summary/application/ChatSummary';
import { subscribeChatSummaryChanged } from '../../../summary/application/ChatSummaryRuntime';
import { setChatEventBus } from '../../../messages/events/ChatEvents';
import { useChatReplyTurnActions } from '../components/useChatReplyTurnActions';
import { projectChatContextMessage } from '../../../summary/domain/ChatContext';
import { useChatTextDraft } from '../../shell/ChatTextDraftProvider';
import type { ChatFixedStartTarget } from '../../../summary/domain/ChatSummaryRepository';

type ChatDetailCurrentUser = Pick<UserProfile, 'name' | 'avatar'>;

interface ChatDetailModuleProps {
  aiAssistant?: ChatDetailAIAssistantLike | null;
  session?: ChatSession | null;
  /** React Navigation 会保留失焦页面；只有当前 route 可见时为 true。 */
  isActive?: boolean;
  /** 主动生活「查看当时的聊天」一次性定位目标消息 id；null/undefined 表示正常进入。 */
  anchorMessageId?: number | null;
  currentUser: ChatDetailCurrentUser;
  aiAssistants: ChatDetailAIAssistantLike[];
  onOpenMenu?: () => void;
  onOpenAssistantProfile?: (aiId: string) => void;
  onOpenMemory?: (aiId: string) => void;
  onOpenFilePreview?: (params: { fileUri: string; fileName: string; mimeType?: string | null }) => void;
  onGoBack?: () => void;
  onCallCreated?: (call: ChatCallSession) => void;
}

export default function ChatDetailModule({
  aiAssistant,
  session,
  isActive = true,
  anchorMessageId = null,
  currentUser,
  aiAssistants,
  onOpenMenu,
  onOpenAssistantProfile,
  onOpenMemory,
  onOpenFilePreview,
  onGoBack,
  onCallCreated,
}: ChatDetailModuleProps) {
  const theme = useTheme();
  const styles = useMemo(() => createChatDetailStyles(theme), [theme]);
  const insets = useSafeAreaInsets();

  function LoadingView() {
    return (
      <View style={styles.centerContainer}>
        <ActivityIndicator size="large" color={theme.colors.brand.primary} />
        <Text style={styles.loadingText}>加载中...</Text>
      </View>
    );
  }

  function ErrorView({ message, onRetry }: { message: string; onRetry: () => void | Promise<void> }) {
    return (
      <View style={styles.centerContainer}>
        <Text style={styles.errorText}>{message || '加载失败'}</Text>
        <TouchableOpacity style={styles.retryButton} onPress={onRetry}>
          <Text style={styles.retryText}>点击重试</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const sessionId = session?.id;
  const chatBackgroundKey = sessionId ? `single:${sessionId}` : aiAssistant?.id ? `single:${aiAssistant.id}` : null;
  const headerPaddingTop = Math.max(insets.top, 8);
  const headerTitle = (aiAssistant ? getAssistantDisplayName(aiAssistant) : null) || 'AI助手';
  const { text: inputText, setText: setInputText, ready: draftReady, store: textDrafts } = useChatTextDraft(sessionId, isActive);
  const [replyTo, setReplyTo] = useState<ChatReplyTarget | null>(null);
  const [actionMenuVisible, setActionMenuVisible] = useState(false);
  const [selectedMessage, setSelectedMessage] = useState<ChatMessage | null>(null);
  const [selectedTurnRunId, setSelectedTurnRunId] = useState<string | null>(null);
  const [textSelectionText, setTextSelectionText] = useState<string | null>(null);
  const [regenerationPrompt, setRegenerationPrompt] = useState<Pick<ChatMessage, 'id' | 'turnRunId'> | null>(null);
  const [historyRunId, setHistoryRunId] = useState<string | null>(null);
  const activeConversation = useRef({ sessionId, isActive });
  activeConversation.current = { sessionId, isActive };
  useEffect(() => {
    setActionMenuVisible(false);
    setSelectedTurnRunId(null);
    setRegenerationPrompt(null);
    setHistoryRunId(null);
    setTextSelectionText(null);
  }, [sessionId, isActive]);
  const [fixedStartTarget, setFixedStartTarget] = useState<ChatFixedStartTarget | null | undefined>(undefined);
  useEffect(() => {
    setFixedStartTarget(undefined);
    if (!sessionId || !isActive) return;
    let active = true;
    let revision = 0;
    const load = async () => {
      const current = ++revision;
      try {
        const target = await getChatFixedContextStartTarget(sessionId);
        if (active && current === revision) setFixedStartTarget(target);
      } catch (error) { console.error('[ChatDetail] 读取固定起点失败', error); }
    };
    void load();
    const unsubscribe = subscribeChatSummaryChanged((id) => { if (id === sessionId) void load(); });
    const unsubscribeMessages = setChatEventBus({ emit(name, payload) {
      if (payload.sessionId === sessionId && ['messagesReloadRequested', 'messagesPatched', 'messagesDeleted', 'regenerationChanged'].includes(name)) void load();
    } });
    return () => { active = false; unsubscribe(); unsubscribeMessages(); };
  }, [sessionId, isActive]);
  const [editingMessage, setEditingMessage] = useState<ChatMessage | null>(null);
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const [isTranslatingMessage, setIsTranslatingMessage] = useState(false);
  const [messageTranslations, setMessageTranslations] = useState<Record<number, MessageTranslationBlock>>({});
  const [expandedVoiceTranscriptIds, setExpandedVoiceTranscriptIds] = useState<Set<number>>(
    () => new Set(),
  );

  const availableAssistants = useMemo<ChatDetailAIAssistantLike[]>(() => {
    const assistants = [...aiAssistants];

    if (
      aiAssistant
      && !assistants.some((item) => item.id === aiAssistant.id)
    ) {
      assistants.push(aiAssistant);
    }

    return assistants;
  }, [aiAssistant, aiAssistants]);

  const {
    activeSurface,
    setActiveSurface,
    dismiss: dismissInputSurface,
    keyboardOffset,
    surfaceHeight,
  } = useChatComposerSurface();
  const {
    draftAttachments,
    readyAttachments,
    withAttachmentSubmission,
    isPreparingAttachment,
    selectImageAttachment,
    capturePhotoAttachment,
    selectDocumentAttachment,
    attachPastedText,
    attachPastedTextFile,
    removeAttachment,
  } = useAttachmentDraft(sessionId);
  const previousSessionIdRef = useRef(sessionId);

  // 页面退出时停止当前语音播放；输入面板 hook 负责收起键盘。
  useEffect(() => {
    return () => {
      void voiceMessagePlaybackCoordinator.stop();
    };
  }, []);

  useEffect(() => {
    if (previousSessionIdRef.current === sessionId) {
      return;
    }

    previousSessionIdRef.current = sessionId;
    void voiceMessagePlaybackCoordinator.stop();
    setReplyTo(null);
    setActionMenuVisible(false);
    setSelectedMessage(null);
    setEditingMessage(null);
    setMenuPosition(null);
    setMessageTranslations({});
    setExpandedVoiceTranscriptIds(new Set());
    dismissInputSurface();
  }, [sessionId, dismissInputSurface]);

  const {
    messages,
    setMessages,
    isLoading,
    isLoadingMore,
    hasMore,
    error,
    isTyping,
    isChatSendBlockedByActiveCall,
    sendMessage,
    sendSticker,
    voiceRecordingState,
    voiceRecordingProgress,
    voiceRecordingError,
    voiceReviewDraft,
    prepareVoiceRecordingEntry,
    dismissVoiceRecordingError,
    startVoiceRecording,
    finishVoiceRecording,
    updateVoiceReviewTranscript,
    commitVoiceReviewDraft,
    discardVoiceReviewDraft,
    cancelVoiceRecording,
    startVideoCall,
    inviteTogetherListening,
    acceptTogetherListening,
    declineTogetherListening,
    leaveTogetherListening,
    loadMore,
    refresh,
    retrySend,
  } = useChatDetail(sessionId, aiAssistant, onCallCreated);
  const regeneration = useChatRegeneration(sessionId, refresh);
  const { statusText: executionStatus, canStop } = useChatTurnExecutionStatus(sessionId ?? null);
  const [stoppingSessionId, setStoppingSessionId] = useState<string | null>(null);
  const isStoppingReply = stoppingSessionId !== null && stoppingSessionId === sessionId;
  const handleStopReply = useCallback(async () => {
    if (!sessionId || stoppingSessionId === sessionId) return;
    setStoppingSessionId(sessionId);
    try {
      await cancelChatReply(sessionId);
    } catch (error) {
      showAppDialog({ title: '终止失败', message: error instanceof Error ? error.message : '终止回复失败', tone: 'error' });
    } finally {
      setStoppingSessionId(current => current === sessionId ? null : current);
    }
  }, [sessionId, stoppingSessionId]);

  const handleSelectionDeleted = useCallback((ids: readonly number[]) => {
    const deleted = new Set(ids);
    setReplyTo((previous) => previous && deleted.has(previous.id) ? null : previous);
  }, []);
  const selection = useChatMessageSelection({
    sessionId, isActive, messages,
    hiddenRunId: regeneration.sourceRunId,
    onDeleted: handleSelectionDeleted,
  });
  const share = useChatMessageShare({ sessionId, sourceName: headerTitle, assistantId: aiAssistant?.id, isActive, onShared: selection.exit });
  const { open: openShare } = share;
  // 仍在生成的投影可复制和选字；回合结束后正文已由消息 owner 封存，沿用全部消息操作。
  const selectedCanonicalMessage = selectedMessage && selectedMessage.id > 0 ? selectedMessage : null;
  const turnActions = useChatReplyTurnActions(sessionId, selectedTurnRunId, headerTitle, aiAssistant?.id);
  const turnSelectionAnchor = turnActions.speech.find(message => selection.availableKeys.has(getChatSelectionKey(message)));
  const turnFixedStart = turnActions.speech.find(message => projectChatContextMessage(message,
    [message.createdAt, message.id, 0, message.id])?.kind === 'dialogue');
  const turnMenuFixed = fixedStartTarget?.kind === 'turn' ? fixedStartTarget.runId === selectedTurnRunId
    : fixedStartTarget?.kind === 'user' && fixedStartTarget.messageId === turnFixedStart?.id;
  const messageMenuFixed = selectedCanonicalMessage !== null && fixedStartTarget != null && (fixedStartTarget.kind === 'turn'
    ? fixedStartTarget.runId === selectedCanonicalMessage.turnRunId
    : fixedStartTarget.messageId === selectedCanonicalMessage.id);
  const favoriteMessage = useChatFavoriteAction(selectedCanonicalMessage, headerTitle, aiAssistant?.id);
  const stickerAction = useChatStickerAction(selectedMessage);
  const saveImages = useChatSaveImagesAction(selectedMessage, isActive, selectedTurnRunId ? turnActions.speech : undefined);
  const messageActions = selectedMessage ? getChatMessageActions(selectedMessage) : null;
  const handleShareMessage = useCallback((messageId: number) => {
    dismissInputSurface();
    void voiceMessagePlaybackCoordinator.stop();
    void openShare([messageId]);
  }, [dismissInputSurface, openShare]);
  const handleEnterSelection = useCallback(() => {
    dismissInputSurface();
    void voiceMessagePlaybackCoordinator.stop();
    selection.enter(selectedMessage!);
  }, [dismissInputSurface, selection, selectedMessage]);

  const selectedReplyRunId = selectedTurnRunId ?? (selectedCanonicalMessage?.senderType === 'user'
    ? regeneration.replyRunByInputMessageId[selectedCanonicalMessage.id]
    : selectedCanonicalMessage?.senderType === 'assistant' && selectedCanonicalMessage.turnItemIndex != null
      ? selectedCanonicalMessage.turnRunId : null);
  const canRegenerate = selectedReplyRunId && selectedReplyRunId === regeneration.eligibleRunId
    && regeneration.eligibleMessageId !== null && !isTyping && !isChatSendBlockedByActiveCall;
  const handleRegenerateMessage = useCallback((message: Pick<ChatMessage, 'id' | 'turnRunId'>) => {
    dismissInputSurface();
    void voiceMessagePlaybackCoordinator.stop();
    void shouldConfirmChatRegeneration().then(confirm => {
      if (activeConversation.current.sessionId !== sessionId || !activeConversation.current.isActive) return;
      if (confirm) setRegenerationPrompt(message);
      else void regeneration.regenerate(message, messages);
    }).catch(error => showAppDialog({ title: '无法读取重写提示设置', message: error instanceof Error ? error.message : '请重试', tone: 'error' }));
  }, [dismissInputSurface, regeneration, sessionId, messages]);
  const regenerateSelectedReply = canRegenerate
    ? () => handleRegenerateMessage({ id: regeneration.eligibleMessageId!, turnRunId: selectedReplyRunId }) : undefined;
  const showSelectedReplyHistory = selectedReplyRunId && regeneration.versionedRunIds.includes(selectedReplyRunId)
    ? () => { dismissInputSurface(); setHistoryRunId(selectedReplyRunId); } : undefined;

  const handleTogetherListeningInvite = useCallback(async () => {
    const result = await inviteTogetherListening();
    if (result.status !== 'invitation_created' || result.reason) {
      showAppDialog({ title: '一起听', message: result.message });
    }
  }, [inviteTogetherListening]);

  const handleSend = useCallback(async (requestReply?: boolean) => {
    if (inputText.trim().length === 0 && readyAttachments.length === 0) return;
    const draft = textDrafts.read(sessionId!);

    await withAttachmentSubmission(
      (attachments, consumeDraft) => sendMessage(inputText.trim(), replyTo, attachments, {
        requestReply,
        onQueued: () => {
          consumeDraft();
          textDrafts.replaceIfUnchanged(sessionId!, draft, '');
          setReplyTo(null);
        },
      }),
    );
  }, [inputText, replyTo, readyAttachments, sendMessage, withAttachmentSubmission, sessionId, textDrafts]);

  const handleInvoke = useCallback(async () => {
    if (inputText.trim() || readyAttachments.length > 0) {
      await handleSend(true);
      return;
    }
    if (!await requestUserReply(sessionId!)) {
      showAppDialog({ title: '暂未召唤', message: '当前暂时无法召唤，请稍后再试。' });
    }
  }, [inputText, readyAttachments.length, handleSend, sessionId]);

  const handleStickerPress = useCallback(async (sticker: StickerMessageSnapshot) => {
    await sendSticker(sticker);
  }, [sendSticker]);

  const handleMoonKimiQuickAction = useCallback((action: MoonKimiQuickAction) => {
    if (action.id !== 'memory' || !aiAssistant || !onOpenMemory) return;
    onOpenMemory(aiAssistant.id);
  }, [aiAssistant, onOpenMemory]);

  // 语音校对通过后发送。这里只负责“提交成功后通知外层有新消息”，
  // 提交失败时 hook 内部会保留 reviewing draft，用户可以继续修改重试。
  const handleVoiceReviewSend = useCallback(async () => {
    const committed = await commitVoiceReviewDraft();
    if (committed) {
    }
    return committed;
  }, [commitVoiceReviewDraft]);

  const handleMessageLongPress = useCallback((msg: ChatMessage, position: { x: number; y: number }) => {
    if (msg.senderType === 'system' && msg.id > 0) {
      confirmChatMessageDeletion(msg.id, handleSelectionDeleted);
      return;
    }
    if (msg.senderType !== 'user' && msg.senderType !== 'assistant') return;

    setSelectedMessage(msg);
    setMenuPosition(position);
    setActionMenuVisible(true);
  }, [handleSelectionDeleted]);

  const handleTurnLongPress = useCallback((runId: string, position: { x: number; y: number }) => {
    setSelectedMessage(null);
    setSelectedTurnRunId(runId);
    setMenuPosition(position);
    setActionMenuVisible(true);
  }, []);

  const handleCloseActionMenu = useCallback(() => {
    setActionMenuVisible(false);
    setSelectedMessage(null);
    setSelectedTurnRunId(null);
    setMenuPosition(null);
  }, []);

  const handleSelectMessageText = useCallback(() => {
    dismissInputSurface();
    // 菜单关闭会清空 selectedMessage；选字窗口独立持有打开时的正文快照。
    setTextSelectionText(readChatCodeBlock(selectedMessage!.text)?.source ?? selectedMessage!.text);
  }, [dismissInputSurface, selectedMessage]);
  const handleFixedStart = useCallback((messageId: number | null) => {
    if (!sessionId) return;
    void setFixedChatContextStart(sessionId, messageId).then(() => {
      ToastAndroid.show(messageId === null ? '已取消固定，一级摘要仍保持关闭' : '已固定上下文起点，一级摘要已暂停', ToastAndroid.LONG);
    }).catch((error: unknown) => {
      showAppDialog({ title: '设置固定起点失败', message: error instanceof Error ? error.message : '请稍后再试', tone: 'error' });
    });
  }, [sessionId]);

  const handleRewriteMessage = useCallback(() => {
    dismissInputSurface();
    setEditingMessage(selectedMessage);
  }, [dismissInputSurface, selectedMessage]);

  const handleMessageEdited = useCallback((edited: ChatMessage) => {
    setMessages((previous) => previous.map((message) => message.id === edited.id ? edited : message));
    setMessageTranslations((previous) => {
      const next = { ...previous };
      delete next[edited.id];
      return next;
    });
    setReplyTo((previous) => previous?.id === edited.id ? createChatReplyTarget(edited, availableAssistants, currentUser.name, aiAssistant) : previous);
  }, [aiAssistant, availableAssistants, currentUser.name, setMessages]);

  const handleQuoteMessage = useCallback(() => {
    if (!selectedMessage) return;
    setReplyTo(createChatReplyTarget(selectedMessage, availableAssistants, currentUser.name, aiAssistant));
  }, [aiAssistant, availableAssistants, currentUser.name, selectedMessage]);

  const handleToggleVoiceTranscript = useCallback(() => {
    if (!selectedMessage || !getMessageVoice(selectedMessage)) return;
    setExpandedVoiceTranscriptIds((previous) => {
      const next = new Set(previous);
      if (next.has(selectedMessage.id)) {
        next.delete(selectedMessage.id);
      } else {
        next.add(selectedMessage.id);
      }
      return next;
    });
  }, [selectedMessage]);

  const handleTranslateMessages = useCallback(async (targets: readonly ChatMessage[]) => {
    if (isTranslatingMessage) return;
    setIsTranslatingMessage(true);
    try {
      for (const target of targets) {
        if (activeConversation.current.sessionId !== target.sessionId || !activeConversation.current.isActive) break;
        const result = await translateMessageText({ text: target.text });
        if (activeConversation.current.sessionId !== target.sessionId || !activeConversation.current.isActive) break;
        setMessageTranslations(prev => ({ ...prev, [target.id]: {
          text: result.translatedText, sourceLabel: result.sourceLabel, originalText: target.text,
        } }));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '翻译失败';
      showAppDialog({ title: '翻译失败', message: message, tone: 'error' });
    } finally {
      setIsTranslatingMessage(false);
    }
  }, [isTranslatingMessage]);

  const handleHideTranslation = useCallback((messageId: number) => {
    setMessageTranslations((prev) => {
      if (!prev[messageId]) {
        return prev;
      }

      const next = { ...prev };
      delete next[messageId];
      return next;
    });
  }, []);

  const handleRetryMessage = useCallback((messageId: number) => {
    showAppDialog({
      title: '重新发送消息',
      message: '该消息未发送成功，是否重新发送？',
      buttons: [
        { text: '取消', style: 'cancel' },
        { text: '确认', onPress: () => { void retrySend(messageId); } },
      ],
    });
  }, [retrySend]);

  const handleCancelReply = useCallback(() => {
    setReplyTo(null);
  }, []);

  if (isLoading && messages.length === 0) {
    return (
      <ChatBackground chatKey={chatBackgroundKey}>
        <SafeAreaView style={styles.container} edges={['left', 'right']}>
          <ChatHeader
            aiName={headerTitle}
            isTyping={false}
            onOpenMenu={onOpenMenu}
            paddingTop={headerPaddingTop}
            onGoBack={onGoBack}
          />
          <LoadingView />
        </SafeAreaView>
      </ChatBackground>
    );
  }

  if (error && messages.length === 0) {
    return (
      <ChatBackground chatKey={chatBackgroundKey}>
        <SafeAreaView style={styles.container} edges={['left', 'right']}>
          <ChatHeader
            aiName={headerTitle}
            isTyping={false}
            onOpenMenu={onOpenMenu}
            paddingTop={headerPaddingTop}
            onGoBack={onGoBack}
          />
          <ErrorView message={error} onRetry={refresh} />
        </SafeAreaView>
      </ChatBackground>
    );
  }

  return (
    <ChatBackground chatKey={chatBackgroundKey}>
      <SafeAreaView style={styles.container} edges={['left', 'right']}>
        <View style={styles.keyboardView}>
          {selection.selecting ? (
            <ChatSelectionHeader count={selection.count} paddingTop={Math.max(insets.top, 8)} disabled={selection.isDeleting} onCancel={selection.exit} />
          ) : (
            <ChatHeader
              aiName={headerTitle}
              statusText={executionStatus ?? (regeneration.sourceRunId !== null ? '等待重写执行宿主' : null)}
              onOpenMenu={onOpenMenu}
              paddingTop={headerPaddingTop}
              onGoBack={onGoBack}
            />
          )}

          <ChatMessageList
            sessionId={sessionId}
            messages={messages}
            regeneration={regeneration}
            pauseAutoScroll={share.visible || textSelectionText !== null}
            anchorMessageId={anchorMessageId}
            aiAssistant={aiAssistant}
            aiAssistants={availableAssistants}
            userAvatar={currentUser.avatar}
            userName={currentUser.name}
            onOpenAssistantProfile={onOpenAssistantProfile}
            onMessageLongPress={handleMessageLongPress}
            onTurnLongPress={handleTurnLongPress}
            onShareMessage={voiceRecordingState === 'idle' ? handleShareMessage : undefined}
            shareableMessageKeys={selection.availableKeys}
            onLoadMore={loadMore}
            hasMore={hasMore}
            isLoadingMore={isLoadingMore}
            onRetryMessage={handleRetryMessage}
            onTogetherListeningAccept={acceptTogetherListening}
            onTogetherListeningDecline={declineTogetherListening}
            onTogetherListeningLeave={leaveTogetherListening}
            translations={messageTranslations}
            onHideTranslation={handleHideTranslation}
            onPreviewFile={onOpenFilePreview}
            selectedMessageId={selectedMessage?.id}
            selection={selection.selecting ? {
              selectedKeys: selection.selectedKeys,
              availableKeys: selection.availableKeys,
              disabled: selection.isDeleting,
              onToggle: selection.toggle,
            } : undefined}
            expandedVoiceTranscriptIds={expandedVoiceTranscriptIds}
            onDismissInputSurface={dismissInputSurface}
          />

          <Animated.View style={{ marginBottom: keyboardOffset }}>
            {selection.selecting ? (
              <ChatSelectionFooter count={selection.count} isDeleting={selection.isDeleting} paddingBottom={Math.max(insets.bottom, 8)} onDelete={selection.requestDelete} onShare={() => { void share.open(selection.anchorMessageIds); }} />
            ) : (
              <ChatInputArea
                value={inputText}
                onChangeText={setInputText}
                onSend={handleSend}
                onInvoke={aiAssistant?.manualReply ? handleInvoke : undefined}
                onStopReply={canStop || isStoppingReply ? handleStopReply : undefined}
                isStoppingReply={isStoppingReply}
                voiceRecordingState={voiceRecordingState}
                voiceRecordingProgress={voiceRecordingProgress}
                voiceRecordingError={voiceRecordingError}
                onDismissVoiceRecordingError={dismissVoiceRecordingError}
                onVoiceModeEnter={prepareVoiceRecordingEntry}
                onVoiceRecordingStart={startVoiceRecording}
                onVoiceRecordingFinish={finishVoiceRecording}
                onVoiceRecordingCancel={cancelVoiceRecording}
                voiceReviewDraft={voiceReviewDraft}
                onVoiceReviewTranscriptChange={updateVoiceReviewTranscript}
                onVoiceReviewSend={handleVoiceReviewSend}
                onVoiceReviewCancel={discardVoiceReviewDraft}
                attachmentDrafts={draftAttachments}
                hasReadyAttachment={readyAttachments.length > 0}
                isPreparingAttachment={isPreparingAttachment}
                onRemoveAttachment={removeAttachment}
                onImagePress={selectImageAttachment}
                onCameraPress={capturePhotoAttachment}
                onFilePress={selectDocumentAttachment}
                onAttachPastedText={attachPastedText}
                onAttachPastedFile={attachPastedTextFile}
                onStickerPress={handleStickerPress}
                onMoonKimiQuickActionPress={aiAssistant && onOpenMemory ? handleMoonKimiQuickAction : undefined}
                onVideoCallPress={startVideoCall}
                onTogetherListeningPress={shouldShowTogetherListeningChatEntry(aiAssistant)
                  ? handleTogetherListeningInvite
                  : undefined}
                disabled={isChatSendBlockedByActiveCall || !draftReady}
                disabledPlaceholder={isChatSendBlockedByActiveCall ? '视频电话期间不可发送普通聊天消息' : ''}
                disabledPressMessage={
                  isChatSendBlockedByActiveCall ? '视频电话期间不可发送普通聊天消息' : undefined
                }
                replyTo={replyTo}
                onCancelReply={handleCancelReply}
                paddingBottom={Math.max(insets.bottom, 8)}
                activeSurface={activeSurface}
                onActiveSurfaceChange={setActiveSurface}
                surfaceHeight={surfaceHeight}
              />
            )}
          </Animated.View>

        </View>

      {editingMessage && (
        <ChatMessageEditor
          key={editingMessage.id}
          message={editingMessage}
          onClose={() => setEditingMessage(null)}
          onSaved={handleMessageEdited}
        />
      )}

      {textSelectionText !== null && isActive && (
        <ChatMessageTextSelectionSheet text={textSelectionText} onClose={() => setTextSelectionText(null)} />
      )}

      {regenerationPrompt ? <ChatRegenerationConfirm
        onClose={() => setRegenerationPrompt(null)}
        onConfirm={() => {
          const message = regenerationPrompt;
          setRegenerationPrompt(null);
          void regeneration.regenerate(message, messages);
        }}
      /> : null}
      {historyRunId && sessionId ? <ChatReplyVersionSheet
        key={`${sessionId}:${historyRunId}`} sessionId={sessionId} runId={historyRunId}
        blocked={isTyping || isChatSendBlockedByActiveCall}
        onClose={() => setHistoryRunId(null)}
        onPreviewFile={params => { setHistoryRunId(null); onOpenFilePreview?.(params); }}
      /> : null}
      {selectedTurnRunId && sessionId ? <ChatMessageActionMenu
        scope="turn"
        visible={actionMenuVisible}
        onClose={handleCloseActionMenu}
        position={menuPosition}
        onRegenerate={regenerateSelectedReply}
        onHistory={showSelectedReplyHistory}
        onDelete={() => confirmChatReplyTurnDeletion(sessionId, selectedTurnRunId, handleSelectionDeleted)}
        onCopy={turnActions.copy}
        onSaveImages={saveImages}
        onTranslate={!isTranslatingMessage && turnActions.translationTargets.length ? () => handleTranslateMessages(turnActions.translationTargets) : undefined}
        onFavorite={turnActions.toggleFavorite}
        isFavorited={turnActions.isFavorited}
        onFixedStart={turnMenuFixed ? () => handleFixedStart(null)
          : fixedStartTarget !== undefined && turnFixedStart ? () => handleFixedStart(turnFixedStart.id) : undefined}
        isFixedStart={turnMenuFixed}
        onMultiSelect={turnSelectionAnchor && voiceRecordingState === 'idle' ? () => {
          dismissInputSurface(); void voiceMessagePlaybackCoordinator.stop(); selection.enter(turnSelectionAnchor);
        } : undefined}
        onForward={turnActions.speech[0] && voiceRecordingState === 'idle' ? () => handleShareMessage(turnActions.speech[0].id) : undefined}
      /> : <ChatMessageActionMenu
        scope={selectedMessage?.senderType === 'user' ? 'user' : 'message'}
        visible={actionMenuVisible}
        onClose={handleCloseActionMenu}
        position={menuPosition}
        onSaveImages={saveImages}
        onCopy={selectedMessage?.text.trim() ? () => copyChatMessageText(selectedMessage.text) : undefined}
        onSelectText={selectedMessage?.text.trim() ? handleSelectMessageText : undefined}
        onRewrite={selectedMessage && canEditChatMessage(selectedMessage) ? handleRewriteMessage : undefined}
        onRegenerate={regenerateSelectedReply}
        onHistory={showSelectedReplyHistory}
        onDelete={selectedCanonicalMessage ? () => confirmChatMessageDeletion(selectedCanonicalMessage.id, handleSelectionDeleted) : undefined}
        onFixedStart={messageMenuFixed ? () => handleFixedStart(null)
          : fixedStartTarget !== undefined && selectedCanonicalMessage && projectChatContextMessage(selectedCanonicalMessage,
          [selectedCanonicalMessage.createdAt, selectedCanonicalMessage.id, 0, selectedCanonicalMessage.id])?.kind === 'dialogue'
          ? () => handleFixedStart(selectedCanonicalMessage.id) : undefined}
        isFixedStart={messageMenuFixed}
        onMultiSelect={selectedCanonicalMessage && selection.availableKeys.has(getChatSelectionKey(selectedCanonicalMessage)) && voiceRecordingState === 'idle' ? handleEnterSelection : undefined}
        onForward={selectedCanonicalMessage && selection.availableKeys.has(getChatSelectionKey(selectedCanonicalMessage)) && voiceRecordingState === 'idle'
          ? () => handleShareMessage(selectedCanonicalMessage.id) : undefined}
        onQuote={messageActions?.quote ? handleQuoteMessage : undefined}
        onTranslate={selectedMessage && messageActions?.translate && !isTranslatingMessage ? () => handleTranslateMessages([selectedMessage]) : undefined}
        onFavorite={messageActions?.favorite ? favoriteMessage.toggle : undefined}
        isFavorited={favoriteMessage.isFavorited}
        stickerAction={stickerAction}
        onToggleVoiceTranscript={getMessageVoice(selectedMessage)
          ? handleToggleVoiceTranscript
          : undefined}
        isVoiceTranscriptExpanded={Boolean(
          selectedMessage && expandedVoiceTranscriptIds.has(selectedMessage.id)
        )}
      />}
      <ChatContentShareSheet share={share} onPreviewFile={(params) => { share.close(); onOpenFilePreview?.(params); }} />
      </SafeAreaView>
    </ChatBackground>
  );
}
