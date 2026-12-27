/** 对话页面偏好按字段自动保存。 */

import { useCallback, useMemo, useState } from 'react';
import { useAutoSaveDraft, useAutoSaveNavigation } from '@shared/ui/useAutoSaveDraft';
import { getChatSettingsDraft, parseChatSettingsDraft } from './chatSettingsDraft';

import type { AIProfile } from '@features/assistants';
import {
  updateAIAssistantSettings,
} from '@features/assistants';

interface UseChatSettingsParams {
  aiAssistant: AIProfile;
  onBack?: (updatedAI?: Partial<AIProfile>) => void;
  onUpdated?: (updatedAI: Partial<AIProfile>) => void;
}

export default function useChatSettings({
  aiAssistant,
  onBack,
  onUpdated,
}: UseChatSettingsParams) {
  const [blocked, setBlocked] = useState(false);
  const initialInfo = useMemo(() => getChatSettingsDraft(aiAssistant), [aiAssistant]);
  const infoEditor = useAutoSaveDraft({
    initial: initialInfo,
    parse: parseChatSettingsDraft,
    save: async (patch) => {
      const updated = await updateAIAssistantSettings(aiAssistant.id, patch);
      if (!updated) throw new Error('AI 助手不存在');
      onUpdated?.(patch);
    },
  });
  const { flush, restore: restoreInfoDraft } = infoEditor;
  const { back, leave } = useAutoSaveNavigation(flush, () => onBack?.(), () => setBlocked(true));
  const restoreInfo = useCallback(async () => {
    await restoreInfoDraft();
    setBlocked(false);
  }, [restoreInfoDraft]);

  return {
    settingsErrors: infoEditor.errors,
    allowMultipleBubbles: infoEditor.draft.allowMultipleBubbles,
    setAllowMultipleBubbles: (allowMultipleBubbles: boolean) => infoEditor.change({ allowMultipleBubbles }, true),
    streamingReply: infoEditor.draft.streamingReply,
    setStreamingReply: (streamingReply: boolean | null) => infoEditor.change({ streamingReply }, true),
    showTokenUsage: infoEditor.draft.showTokenUsage,
    setShowTokenUsage: (showTokenUsage: boolean) => infoEditor.change({ showTokenUsage }, true),
    showActionSteps: infoEditor.draft.showActionSteps,
    setShowActionSteps: (showActionSteps: boolean) => infoEditor.change({ showActionSteps }, true),
    manualReply: infoEditor.draft.manualReply,
    setManualReply: (manualReply: boolean) => infoEditor.change({ manualReply }, true),
    infoSaveError: infoEditor.saveError,
    blocked, commit: infoEditor.commit, flush, back, leave, restoreInfo,
  };
}
