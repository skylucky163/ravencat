/** 群聊详情页，协调群消息时间线、输入、召唤成员与群聊操作。 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import ChatHeader from '../messages/components/ChatHeader';
import { useChatMessageSelection } from '../messages/components/useChatMessageSelection';
import { useChatMessageShare } from '../messages/components/useChatMessageShare';
import { useChatFavoriteAction } from '../messages/components/useChatFavoriteAction';
import { useChatStickerAction } from '../messages/components/useChatStickerAction';
import { useChatSaveImagesAction } from '../messages/components/useChatSaveImagesAction';
import { getChatMessageActions } from '../../messages/domain/ChatMessageActions';
import ChatContentShareSheet from '../messages/components/ChatContentShareSheet';
import { ChatSelectionHeader, ChatSelectionFooter } from '../messages/components/ChatSelectionBars';
import ChatMessageList from '../messages/components/ChatMessageList';
import ChatInputArea from '../messages/components/ChatInputArea';
import ChatBackground from '../messages/components/ChatBackground';
import { createChatDetailStyles } from '../messages/components/chatStyles';
import { useTheme } from '@shared/theme';
import { AIAvatar, showAppDialog } from '@shared/ui';
import {
  getActiveGroupSpeechPlan,
  getGroupChat,
  getGroupParticipantDirectory,
  invokeGroupChat,
  sendGroupUserMessage,
  terminateGroupSpeechPlan,
} from '../../group/application';
import GroupSpeechQueueOverlay from './GroupSpeechQueueOverlay';
import { subscribeGroupChanged } from '../../group/application/GroupMembership';
import { getHostAIAssistant } from '@features/assistants';
import { acceptChatTogetherListeningInvitation, declineChatTogetherListeningInvitation, leaveChatTogetherListening,
  type ChatTogetherListeningResult } from '../../conversation/application/ChatTogetherListeningGateway';
import { setChatEventBus } from '../../messages/events/ChatEvents';
import { useMessageHistoryState } from '../messages/components/useMessageHistoryState';
import { useChatTimelineSync } from '../messages/components/useChatTimelineSync';
import type { GroupChat, GroupChatDetails, GroupSpeechPlan } from '../../group/domain/GroupChat';
import type {
  GroupAssistantParticipant,
  GroupParticipantDirectory,
} from '../../group/domain/GroupParticipantDirectory';
import type { ChatMessage } from '../../messages/domain/ChatMessage';
import type { StickerMessageSnapshot } from '../../messages/domain/ChatSticker';
import type { ChatReplyTarget } from '../../messages/domain/chatMessageMetadata';
import { createChatReplyTarget, type ChatDetailAIAssistantLike } from '../messages/components/chatTypes';
import type { UserProfile } from '@features/profile';
import ChatMessageActionMenu from '../messages/components/ChatMessageActionMenu';
import ChatMessageEditor from '../messages/components/ChatMessageEditor';
import ChatMessageTextSelectionSheet from '../messages/components/ChatMessageTextSelectionSheet';
import { getChatSelectionKey } from '../../messages/domain/ChatMessageSelection';
import { canEditChatMessage } from '../../messages/domain/ChatMessageEditing';
import { copyChatMessageText } from '../messages/components/copyChatMessageText';
import { readChatCodeBlock } from '../../messages/domain/ChatCodeBlock';
import { useAttachmentDraft } from '../messages/ChatDetail/useAttachmentDraft';
import { translateMessageText } from '@features/integrations';
import { confirmChatMessageDeletion, confirmChatReplyTurnDeletion } from '../messages/components/confirmChatMessageDeletion';
import { voiceMessagePlaybackCoordinator } from '../../messages/application/VoiceMessagePlaybackCoordinator';
import type { MessageTranslationBlock } from '../messages/components/chatMessageRenderUtils';
import { useChatReplyTurnActions } from '../messages/components/useChatReplyTurnActions';
import { useChatComposerSurface } from '../messages/components/useChatComposerSurface';
import { useChatTextDraft } from '../shell/ChatTextDraftProvider';

type GroupChatCurrentUser = Pick<UserProfile, 'name' | 'avatar'>;
type SelectedMention = Pick<GroupAssistantParticipant, 'assistantId' | 'displayName'>;

interface GroupChatDetailProps {
  group: GroupChat;
  /** React Navigation 会保留失焦页面；只有当前 route 可见时为 true。 */
  isActive: boolean;
  currentUser: GroupChatCurrentUser;
  aiAssistants: ChatDetailAIAssistantLike[];
  onOpenFilePreview: (params: { fileUri: string; fileName: string; mimeType?: string | null }) => void;
  onOpenMenu: () => void;
  onOpenAssistantProfile: (aiId: string) => void;
  onGoBack?: () => void;
}

function getActiveMentionQuery(text: string): { start: number; query: string } | null {
  const cursorText = String(text || '');
  const mentionStart = cursorText.lastIndexOf('@');
  if (mentionStart < 0) {
    return null;
  }

  const query = cursorText.slice(mentionStart + 1);
  if (/\s/.test(query)) {
    return null;
  }

  return {
    start: mentionStart,
    query,
  };
}

function resolveSelectedMentions(
  text: string,
  selectedMentions: SelectedMention[],
): SelectedMention[] {
  const remainingOccurrences = new Map<string, number>();

  const countMentionTokens = (mentionText: string) => {
    let count = 0;
    let searchFrom = 0;
    while (searchFrom < text.length) {
      const index = text.indexOf(mentionText, searchFrom);
      if (index < 0) {
        break;
      }
      const nextCharacter = text[index + mentionText.length] || '';
      if (!nextCharacter || !/[\p{L}\p{N}_]/u.test(nextCharacter)) {
        count += 1;
      }
      searchFrom = index + mentionText.length;
    }
    return count;
  };

  return selectedMentions.filter((mention) => {
    const mentionText = `@${mention.displayName}`;
    const remaining = remainingOccurrences.get(mentionText)
      ?? countMentionTokens(mentionText);
    if (remaining === 0) {
      return false;
    }
    remainingOccurrences.set(mentionText, remaining - 1);
    return true;
  });
}

export default function GroupChatDetail({
  group,
  isActive,
  currentUser,
  aiAssistants,
  onOpenFilePreview,
  onOpenMenu,
  onOpenAssistantProfile,
  onGoBack,
}: GroupChatDetailProps) {
  const theme = useTheme();
  const listeningAction = async (action: typeof acceptChatTogetherListeningInvitation, activityId: string): Promise<ChatTogetherListeningResult> => {
    const host = await getHostAIAssistant();
    if (!host) return { status: 'unavailable', message: '当前没有主理AI，一起听操作未执行。' };
    return action({ activityId, chatSessionId: group.id, aiConfig: { id: host.id, isHostAI: host.isHostAI } });
  };
  const styles = useMemo(() => createChatDetailStyles(theme), [theme]);
  const localStyles = useMemo(() => StyleSheet.create({
    summonBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: 6,
    },
    pillTag: {
      height: 28,
      paddingHorizontal: theme.spacing.sm,
      borderRadius: theme.radius.round,
      backgroundColor: theme.colors.background.app,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
    },
    pillText: {
      color: theme.colors.text.secondary,
      fontSize: 12,
      fontWeight: '600',
    },
    mentionPanel: {
      maxHeight: 218,
      flexGrow: 0,
      backgroundColor: theme.colors.background.app,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border.light,
    },
    mentionPanelContent: {
      paddingVertical: 6,
    },
    mentionItem: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 44,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: 6,
    },
    mentionAvatar: {
      marginRight: theme.spacing.sm,
    },
    mentionInfo: {
      flex: 1,
    },
    mentionName: {
      color: theme.colors.text.primary,
      fontSize: 14,
      fontWeight: '600',
    },
  }), [theme]);

  function LoadingState() {
    return (
      <View style={styles.centerContainer}>
        <ActivityIndicator size="large" color={theme.colors.brand.primary} />
        <Text style={styles.loadingText}>加载中...</Text>
      </View>
    );
  }

  const insets = useSafeAreaInsets();
  const sessionId = group.id;
  const chatBackgroundKey = `group:${sessionId}`;
  const lastMessageIdRef = useRef<number | null>(null);

  const [groupDetails, setGroupDetails] = useState<GroupChatDetails | null>(null);
  const [participantDirectory, setParticipantDirectory] = useState<GroupParticipantDirectory | null>(null);
  const [activePlan, setActivePlan] = useState<GroupSpeechPlan | null>(null);
  const [isTyping, setIsTyping] = useState(false);
  const [isInvoking, setIsInvoking] = useState(false);
  const [isTerminating, setIsTerminating] = useState(false);
  const [queueOverlayVisible, setQueueOverlayVisible] = useState(false);
  const { text: inputText, setText: setInputText, ready: draftReady, store: textDrafts } = useChatTextDraft(sessionId, isActive);
  const [selectedMentions, setSelectedMentions] = useState<SelectedMention[]>([]);
  const {
    activeSurface,
    setActiveSurface,
    dismiss: dismissInputSurface,
    keyboardOffset,
    surfaceHeight,
  } = useChatComposerSurface();
  const [actionMenuVisible, setActionMenuVisible] = useState(false);
  const [selectedMessage, setSelectedMessage] = useState<ChatMessage | null>(null);
  const [selectedTurnRunId, setSelectedTurnRunId] = useState<string | null>(null);
  const [textSelectionText, setTextSelectionText] = useState<string | null>(null);
  useEffect(() => { setTextSelectionText(null); }, [sessionId, isActive]);
  const [editingMessage, setEditingMessage] = useState<ChatMessage | null>(null);
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const [isTranslatingMessage, setIsTranslatingMessage] = useState(false);
  const [messageTranslations, setMessageTranslations] = useState<Record<number, MessageTranslationBlock>>({});
  const [replyTo, setReplyTo] = useState<ChatReplyTarget | null>(null);
  const {
    draftAttachments,
    readyAttachments,
    withAttachmentSubmission,
    isPreparingAttachment,
    selectImageAttachment,
    capturePhotoAttachment,
    selectDocumentAttachment,
    attachPastedText,
    removeAttachment,
  } = useAttachmentDraft(sessionId);
  const previousSessionIdRef = useRef(sessionId);
  const participantDirectoryRevision = useMemo(() => JSON.stringify({
    currentUser,
    assistants: aiAssistants.map((assistant) => ({
      id: assistant.id,
      name: assistant.name,
      nickname: assistant.nickname,
      avatar: assistant.avatar || null,
      isBlocked: assistant.isBlocked === true,
    })),
  }), [aiAssistants, currentUser]);

  const {
    messages,
    setMessages,
    isLoading,
    isLoadingMore,
    hasMore,
    loadMore,
    resetHistory,
  } = useMessageHistoryState(sessionId);

  const handleSelectionDeleted = useCallback((ids: readonly number[]) => {
    const deleted = new Set(ids);
    setReplyTo((previous) => previous && deleted.has(previous.id) ? null : previous);
  }, []);
  const selection = useChatMessageSelection({
    sessionId, isActive, messages,
    onDeleted: handleSelectionDeleted,
  });
  const share = useChatMessageShare({ sessionId, sourceName: group.name, isActive, onShared: selection.exit });
  const { open: openShare } = share;
  const favoriteMessage = useChatFavoriteAction(selectedMessage, group.name);
  const stickerAction = useChatStickerAction(selectedMessage);
  const turnActions = useChatReplyTurnActions(sessionId, selectedTurnRunId, group.name);
  const turnSelectionAnchor = turnActions.speech.find(message => selection.availableKeys.has(getChatSelectionKey(message)));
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

  useEffect(() => {
    lastMessageIdRef.current = messages.length
      ? Math.max(...messages.map((message) => message.id))
      : null;
  }, [messages]);

  useEffect(() => {
    if (previousSessionIdRef.current === sessionId) {
      return;
    }
    previousSessionIdRef.current = sessionId;
    setEditingMessage(null);
    setActionMenuVisible(false);
    setSelectedMessage(null);
    setMenuPosition(null);
    setSelectedMentions([]);
    dismissInputSurface();
  }, [dismissInputSurface, sessionId]);

  useChatTimelineSync({
    sessionId,
    messages,
    isTyping,
    setIsTyping,
    setMessages,
    lastMessageIdRef,
    resetHistory,
  });

  const refreshGroupDetails = useCallback(async () => {
    const [details, runningPlan] = await Promise.all([
      getGroupChat(sessionId),
      getActiveGroupSpeechPlan(sessionId),
    ]);
    const directory = details ? await getGroupParticipantDirectory(details) : null;
    setGroupDetails(details);
    setParticipantDirectory(directory);
    setActivePlan(runningPlan);
  }, [sessionId]);

  const refreshActivePlan = useCallback(async () => {
    setActivePlan(await getActiveGroupSpeechPlan(sessionId));
  }, [sessionId]);

  useEffect(() => subscribeGroupChanged(id => {
    if (id === sessionId) void refreshGroupDetails().catch(error => console.error('[群聊] 成员资料刷新失败', error));
  }), [sessionId, refreshGroupDetails]);

  useEffect(() => {
    void refreshGroupDetails().catch((error) => {
      console.error('[GroupChatDetail] Failed to load group detail:', error);
    });
  }, [participantDirectoryRevision, refreshGroupDetails]);

  // plan 生命周期不属于消息/typing 状态。application 在持久事实 commit 后只
  // 发布“已变化”，页面按 groupId 重读窄 query，覆盖显式召唤、
  // planning、换代和强制终止，不维护第二份 plan 状态机。
  useEffect(() => setChatEventBus({
    emit: async (eventName, payload) => {
      if (eventName !== 'groupSpeechPlanChanged' || payload.sessionId !== sessionId) {
        return;
      }
      await refreshActivePlan();
    },
  }), [refreshActivePlan, sessionId]);

  const aiAssistantLike = useMemo<ChatDetailAIAssistantLike>(() => ({
    id: group.id,
    agentId: `group_${group.id}`,
    name: groupDetails?.group.name ?? group.name,
    avatar: group.avatar,
    model: '群聊',
    apiKey: '',
    apiBaseUrl: '',
    systemPrompt: undefined,
    enableTools: false,
    manualReply: true,
    allowMultipleBubbles: true,
    isHostAI: false,
    isBlocked: false,
  }), [group, groupDetails]);

  const assistantById = useMemo(() => {
    return new Map(
      aiAssistants.map((assistant) => [assistant.id, assistant])
    );
  }, [aiAssistants]);

  const memberAssistants = useMemo<ChatDetailAIAssistantLike[]>(() => {
    const members = groupDetails?.members || [];

    return [
      aiAssistantLike,
      ...members.map((member) => {
        const profile = assistantById.get(member.aiAssistantId);

        return {
          id: member.aiAssistantId,
          agentId: member.agentId,
          name: member.name || profile?.name || 'AI',
          nickname: profile?.nickname ?? member.nickname,
          avatar: member.avatar ?? profile?.avatar ?? null,
          model: member.model || profile?.model || 'AI',
          apiKey: '',
          apiBaseUrl: '',
          manualReply: true,
        };
      }),
    ];
  }, [aiAssistantLike, assistantById, groupDetails]);

  const mentionCandidates = useMemo(
    () => participantDirectory?.assistants.map((participant) => ({
      ...participant, displayName: participant.nickname ?? participant.displayName,
    })) || [],
    [participantDirectory],
  );

  const activeMentionQuery = useMemo(() => getActiveMentionQuery(inputText), [inputText]);
  const filteredMentionCandidates = useMemo(() => {
    if (!activeMentionQuery) {
      return [];
    }

    const query = activeMentionQuery.query.trim().toLowerCase();
    return mentionCandidates.filter((candidate) => {
      if (!query) {
        return true;
      }

      return candidate.displayName.toLowerCase().includes(query);
    });
  }, [activeMentionQuery, mentionCandidates]);

  const shouldShowMentionPanel = Boolean(
    activeMentionQuery && filteredMentionCandidates.length > 0
  );

  const isSummonDisabled = isInvoking || Boolean(activePlan && activePlan.status !== 'pending');

  // 强制终止：先由持久层把 plan 与未到终态任务裁决为 terminated，commit 后
  // 才中止在途请求；终止不产生继承，队列浮层直接反映持久事实。
  const handleTerminate = useCallback(async () => {
    if (!activePlan || isTerminating) {
      return;
    }
    setIsTerminating(true);
    try {
      await terminateGroupSpeechPlan(sessionId);
    } catch (error) {
      showAppDialog({ title: '终止失败', message: error instanceof Error ? error.message : '强制终止失败', tone: 'error' });
    } finally {
      setIsTerminating(false);
      await refreshGroupDetails().catch((error) => {
        console.error('[GroupChatDetail] 终止后刷新失败:', error);
      });
    }
  }, [activePlan, isTerminating, refreshGroupDetails, sessionId]);

  const handleSend = useCallback(async () => {
    const text = inputText.trim();
    if (!text && readyAttachments.length === 0) {
      return false;
    }

    textDrafts.change(sessionId, '');
    const clearedDraft = textDrafts.read(sessionId);
    const currentReplyTo = replyTo;
    const committedMentions = resolveSelectedMentions(text, selectedMentions);
    setReplyTo(null);
    try {
      await withAttachmentSubmission(async (attachments, consumeDraft) => {
        await sendGroupUserMessage({
          groupId: sessionId,
          text,
          attachments,
          mentions: committedMentions.map((mention) => ({
            actorType: 'user' as const,
            target: {
              targetType: 'assistant' as const,
              assistantId: mention.assistantId,
              displayNameAtSend: mention.displayName,
            },
          })),
          replyToId: currentReplyTo?.id || null,
          replyToText: currentReplyTo?.text || null,
          replyQuote: currentReplyTo?.quote,
        });
        consumeDraft();
      });
      setSelectedMentions([]);
      return true;
    } catch (error) {
      showAppDialog({ title: '发送失败', message: error instanceof Error ? error.message : '发送失败', tone: 'error' });
      textDrafts.replaceIfUnchanged(sessionId, clearedDraft, inputText);
      setReplyTo(currentReplyTo);
      return false;
    }
  }, [inputText, readyAttachments, selectedMentions, sessionId, replyTo, withAttachmentSubmission, textDrafts]);

  const handleStickerPress = useCallback(async (sticker: StickerMessageSnapshot) => {
    try {
      await sendGroupUserMessage({
        groupId: sessionId,
        text: '',
        attachments: [],
        mentions: [],
        sticker,
      });
    } catch (error) {
      showAppDialog({ title: '表情包发送失败', message: error instanceof Error ? error.message : '发送表情包失败', tone: 'error' });
    }
  }, [sessionId]);

  const handleInvoke = useCallback(async () => {
    if (isSummonDisabled) {
      return;
    }

    if ((inputText.trim() || readyAttachments.length > 0) && !await handleSend()) return;

    setIsInvoking(true);
    setIsTyping(true);
    try {
      const result = await invokeGroupChat(sessionId);
      if (!result.success && result.error) {
        showAppDialog({ title: '召唤失败', message: result.error, tone: 'error' });
      }
    } catch (error) {
      showAppDialog({ title: '召唤失败', message: error instanceof Error ? error.message : '召唤失败', tone: 'error' });
    } finally {
      setIsInvoking(false);
      setIsTyping(false);
      await refreshGroupDetails().catch((error) => {
        console.error('[GroupChatDetail] 召唤后刷新失败:', error);
      });
    }
  }, [isSummonDisabled, refreshGroupDetails, sessionId, inputText, readyAttachments.length, handleSend]);

  const handleSelectMentionCandidate = useCallback((candidate: GroupAssistantParticipant) => {
    const activeMention = getActiveMentionQuery(inputText);
    if (!activeMention) {
      return;
    }

    const beforeMention = inputText.slice(0, activeMention.start);
    const afterMention = inputText.slice(activeMention.start + activeMention.query.length + 1);
    setInputText(`${beforeMention}@${candidate.displayName} ${afterMention}`.replace(/\s+$/, ' '));
    setSelectedMentions((current) => current.some(
      (mention) => mention.assistantId === candidate.assistantId,
    ) ? current : [...current, {
      assistantId: candidate.assistantId,
      displayName: candidate.displayName,
    }]);
  }, [inputText, setInputText]);

  const handleInsertAtMention = useCallback(() => {
    setInputText((prev) => {
      if (getActiveMentionQuery(prev)) {
        return prev;
      }
      const trimmed = prev.trimEnd();
      return trimmed ? `${trimmed} @`.trimStart() : '@';
    });
  }, [setInputText]);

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
    setTextSelectionText(readChatCodeBlock(selectedMessage!.text)?.source ?? selectedMessage!.text);
  }, [dismissInputSurface, selectedMessage]);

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
    setReplyTo((previous) => previous?.id === edited.id ? createChatReplyTarget(edited, aiAssistants, currentUser.name) : previous);
  }, [aiAssistants, currentUser.name, setMessages]);

  const handleQuoteMessage = useCallback(() => {
    if (!selectedMessage) return;
    setReplyTo(createChatReplyTarget(selectedMessage, aiAssistants, currentUser.name));
  }, [aiAssistants, currentUser.name, selectedMessage]);

  const handleTranslateMessages = useCallback(async (targets: readonly ChatMessage[]) => {
    if (isTranslatingMessage) return;
    setIsTranslatingMessage(true);
    try {
      for (const target of targets) {
        const result = await translateMessageText({ text: target.text });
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

  const handleCancelReply = useCallback(() => {
    setReplyTo(null);
  }, []);

  const renderFooter = (paddingBottom: number) => (
    <>
      <View style={localStyles.summonBar}>
        <TouchableOpacity
          style={localStyles.pillTag}
          onPress={handleInsertAtMention}
          activeOpacity={0.75}
        >
          <Ionicons name="at" size={14} color={theme.colors.text.secondary} />
        </TouchableOpacity>

        <TouchableOpacity
          style={localStyles.pillTag}
          onPress={() => setQueueOverlayVisible(true)}
          activeOpacity={0.75}
        >
          <Ionicons name="list" size={14} color={theme.colors.text.secondary} />
          <Text style={localStyles.pillText}>队列</Text>
        </TouchableOpacity>
      </View>

      {shouldShowMentionPanel ? (
        <ScrollView
          style={localStyles.mentionPanel}
          contentContainerStyle={localStyles.mentionPanelContent}
          keyboardShouldPersistTaps="handled"
        >
          {filteredMentionCandidates.map((candidate) => (
            <TouchableOpacity
              key={candidate.assistantId}
              style={localStyles.mentionItem}
              onPress={() => handleSelectMentionCandidate(candidate)}
              activeOpacity={0.75}
            >
              <AIAvatar
                name={candidate.displayName}
                avatarUrl={candidate.avatar}
                size="small"
                style={localStyles.mentionAvatar}
              />
              <View style={localStyles.mentionInfo}>
                <Text style={localStyles.mentionName} numberOfLines={1}>
                  {candidate.displayName}
                </Text>
              </View>
            </TouchableOpacity>
          ))}
        </ScrollView>
      ) : null}

      <ChatInputArea
        value={inputText}
        disabled={!draftReady}
        onChangeText={setInputText}
        onSend={handleSend}
        onInvoke={handleInvoke}
        onStopReply={activePlan && activePlan.status !== 'pending' || isTerminating ? handleTerminate : undefined}
        isStoppingReply={isTerminating}
        attachmentDrafts={draftAttachments}
        hasReadyAttachment={readyAttachments.length > 0}
        isPreparingAttachment={isPreparingAttachment}
        onRemoveAttachment={removeAttachment}
        onImagePress={selectImageAttachment}
        onCameraPress={capturePhotoAttachment}
        onFilePress={selectDocumentAttachment}
        onAttachPastedText={attachPastedText}
        onStickerPress={handleStickerPress}
        replyTo={replyTo}
        onCancelReply={handleCancelReply}
        paddingBottom={paddingBottom}
        activeSurface={activeSurface}
        onActiveSurfaceChange={setActiveSurface}
        surfaceHeight={surfaceHeight}
      />
    </>
  );

  return (
    <ChatBackground chatKey={chatBackgroundKey}>
      <SafeAreaView style={styles.container} edges={['left', 'right']}>
      <View style={styles.keyboardView}>
        {selection.selecting ? (
            <ChatSelectionHeader count={selection.count} paddingTop={Math.max(insets.top, 8)} disabled={selection.isDeleting} onCancel={selection.exit} />
          ) : (
            <ChatHeader
            aiName={groupDetails?.group.name ?? group.name}
            onGoBack={onGoBack}
            onOpenMenu={onOpenMenu}
            paddingTop={Math.max(insets.top, 8)}
          />
          )}

        {isLoading && messages.length === 0 ? (
          <LoadingState />
        ) : (
          <ChatMessageList
            sessionId={sessionId}
            messages={messages}
            aiAssistant={aiAssistantLike}
            aiAssistants={memberAssistants}
            onOpenAssistantProfile={onOpenAssistantProfile}
            hasMore={hasMore}
            isLoadingMore={isLoadingMore}
            onLoadMore={loadMore}
            userAvatar={currentUser.avatar}
            userName={currentUser.name}
            pauseAutoScroll={share.visible || textSelectionText !== null}
            showAssistantName
            onTogetherListeningAccept={(id) => listeningAction(acceptChatTogetherListeningInvitation, id)}
            onTogetherListeningDecline={(id) => listeningAction(declineChatTogetherListeningInvitation, id)}
            onTogetherListeningLeave={(id) => listeningAction(leaveChatTogetherListening, id)}
            onMessageLongPress={handleMessageLongPress}
            onTurnLongPress={handleTurnLongPress}
            onShareMessage={handleShareMessage}
            shareableMessageKeys={selection.availableKeys}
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
            onDismissInputSurface={dismissInputSurface}
          />
        )}

        <Animated.View style={{ marginBottom: keyboardOffset }}>
          {selection.selecting
            ? <ChatSelectionFooter count={selection.count} isDeleting={selection.isDeleting} paddingBottom={Math.max(insets.bottom, 8)} onDelete={selection.requestDelete} onShare={() => { void share.open(selection.anchorMessageIds); }} />
            : renderFooter(Math.max(insets.bottom, 8))}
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

      {selectedTurnRunId ? <ChatMessageActionMenu
        scope="turn"
        visible={actionMenuVisible}
        onClose={handleCloseActionMenu}
        position={menuPosition}
        onDelete={() => confirmChatReplyTurnDeletion(sessionId, selectedTurnRunId, handleSelectionDeleted)}
        onCopy={turnActions.copy}
        onSaveImages={saveImages}
        onTranslate={!isTranslatingMessage && turnActions.translationTargets.length ? () => handleTranslateMessages(turnActions.translationTargets) : undefined}
        onFavorite={turnActions.toggleFavorite}
        isFavorited={turnActions.isFavorited}
        onMultiSelect={turnSelectionAnchor ? () => {
          dismissInputSurface(); void voiceMessagePlaybackCoordinator.stop(); selection.enter(turnSelectionAnchor);
        } : undefined}
        onForward={turnActions.speech[0] ? () => handleShareMessage(turnActions.speech[0].id) : undefined}
      /> : <ChatMessageActionMenu
        visible={actionMenuVisible}
        onClose={handleCloseActionMenu}
        position={menuPosition}
        onSaveImages={saveImages}
        onCopy={selectedMessage?.text.trim() ? () => copyChatMessageText(selectedMessage.text) : undefined}
        onSelectText={selectedMessage?.text.trim() ? handleSelectMessageText : undefined}
        onRewrite={selectedMessage && canEditChatMessage(selectedMessage) ? handleRewriteMessage : undefined}
        onDelete={selectedMessage ? () => confirmChatMessageDeletion(selectedMessage.id, handleSelectionDeleted) : undefined}
        onMultiSelect={selectedMessage && selection.availableKeys.has(getChatSelectionKey(selectedMessage)) ? handleEnterSelection : undefined}
        onForward={selectedMessage && selection.availableKeys.has(getChatSelectionKey(selectedMessage))
          ? () => handleShareMessage(selectedMessage.id) : undefined}
        onQuote={messageActions?.quote ? handleQuoteMessage : undefined}
        onTranslate={selectedMessage && messageActions?.translate && !isTranslatingMessage ? () => handleTranslateMessages([selectedMessage]) : undefined}
        onFavorite={messageActions?.favorite ? favoriteMessage.toggle : undefined}
        isFavorited={favoriteMessage.isFavorited}
        stickerAction={stickerAction}
      />}
      <ChatContentShareSheet share={share} onPreviewFile={(params) => { share.close(); onOpenFilePreview(params); }} />

      <GroupSpeechQueueOverlay
        visible={queueOverlayVisible}
        groupId={sessionId}
        participantDirectory={participantDirectory}
        onClose={() => setQueueOverlayVisible(false)}
        onActivePlanChange={setActivePlan}
      />

      </SafeAreaView>
    </ChatBackground>
  );
}
