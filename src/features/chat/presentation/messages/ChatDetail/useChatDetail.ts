/** 协调单聊详情页的消息历史、实时同步、发送流程与通话阻断状态。 */

import { useMemo, useState, useSyncExternalStore } from 'react';
import {
  buildAIRequestConfig,
  type ChatDetailAIAssistantLike,
} from '../components/chatTypes';
import { useMessageHistoryState } from '../components/useMessageHistoryState';
import { useChatTimelineSync } from '../components/useChatTimelineSync';
import { useChatSendFlow } from './useChatSendFlow';
import {
  getActiveChatCall,
  subscribeActiveChatCall,
  isChatSendBlockedByCall,
  type ChatCallSession,
} from '../../../conversation/application/ChatCallGateway';
import { getChatInteractionProfile, useTheme } from '@shared/theme';

export function useChatDetail(
  sessionId?: string | null,
  aiAssistant?: ChatDetailAIAssistantLike | null,
  onCallCreated?: (call: ChatCallSession) => void,
) {
  const theme = useTheme();
  const interactionProfile = getChatInteractionProfile(theme);
  const [isTyping, setIsTyping] = useState(false);
  const activeCall = useSyncExternalStore(subscribeActiveChatCall, getActiveChatCall);

  const aiRequestConfig = useMemo(() => {
    const baseConfig = buildAIRequestConfig(aiAssistant);
    if (!baseConfig) return null;

    return {
      ...baseConfig,
      allowMultipleBubbles: interactionProfile.enableAssistantMessageSegmentation
        ? baseConfig.allowMultipleBubbles : false,
      enableStreamingReply: baseConfig.enableStreamingReply ?? interactionProfile.preferStreamingReply,
    };
  }, [
    aiAssistant,
    interactionProfile.enableAssistantMessageSegmentation,
    interactionProfile.preferStreamingReply,
  ]);
  const aiRequestConfigId = aiRequestConfig?.id;

  const isChatSendBlockedByActiveCall = isChatSendBlockedByCall(activeCall, sessionId, aiRequestConfigId);

  const {
    messages,
    setMessages,
    isLoading,
    isLoadingMore,
    hasMore,
    error,
    setError,
    loadMore,
    refresh,
    resetHistory,
    lastMessageIdRef,
  } = useMessageHistoryState(sessionId);

  useChatTimelineSync({
    sessionId,
    messages,
    isTyping,
    setIsTyping,
    setMessages,
    lastMessageIdRef,
    resetHistory,
  });

  const {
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
    retrySend,
    inviteTogetherListening,
    acceptTogetherListening,
    declineTogetherListening,
    leaveTogetherListening,
  } = useChatSendFlow({
    sessionId,
    aiAssistant,
    aiRequestConfig,
    messages,
    setMessages,
    setError,
    setIsTyping,
    lastMessageIdRef,
    onCallCreated,
  });

  return {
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
  };
}
