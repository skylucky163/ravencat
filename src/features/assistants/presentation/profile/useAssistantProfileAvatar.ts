/** AI 资料页头像继续由媒体草稿拥有，页面返回等待选择与提交结束。 */
import { useCallback, useRef, useState } from 'react';
import { showAppDialog } from '@shared/ui';
import { PERSISTENT_IMAGE_CATEGORY, usePersistentAvatarDraft } from '@platform/device/DeviceMediaService';
import type { AIProfile } from '../../domain/AIProfile';
import {
  getAIAssistantById,
  updateAIAssistantAvatarFromDraft,
  updateAIAssistantSettings,
} from '../../AIAssistantManagement';

export default function useAssistantProfileAvatar({ assistant }: { assistant: AIProfile }) {
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const avatarDirty = useRef(false);
  const avatarOperation = useRef<Promise<void> | null>(null);
  const {
    avatarUri: avatarUrl, isPickingAvatar, isCommittingAvatar,
    pickAvatar, resetAvatar, discardAvatarDraft, commitAvatar,
  } = usePersistentAvatarDraft({
    category: PERSISTENT_IMAGE_CATEGORY.aiAvatar,
    entityId: assistant.id,
    committedUri: assistant.avatar,
  });

  const saveAvatar = useCallback(async () => {
    await commitAvatar(async (uri, draft) => {
      if (draft) return updateAIAssistantAvatarFromDraft(assistant.id, draft);
      const updated = await updateAIAssistantSettings(assistant.id, { avatar: uri, avatarMediaAssetId: null });
      if (!updated) throw new Error('AI 助手不存在');
      const saved = await getAIAssistantById(assistant.id);
      if (!saved) throw new Error('保存后的 AI 助手不存在');
      return saved;
    }, (saved) => saved.avatar);
    avatarDirty.current = false;
    setAvatarError(null);
  }, [assistant.id, commitAvatar]);

  const runAvatarOperation = useCallback((operation: () => Promise<void>) => {
    if (avatarOperation.current) return avatarOperation.current;
    setBusy(true);
    const pending = operation().catch((error: unknown) => {
      console.error('[AI 资料页] 头像操作失败', error);
      setAvatarError('头像修改未能完成，已选择的图片会保留，请重试。');
    }).finally(() => { avatarOperation.current = null; setBusy(false); });
    avatarOperation.current = pending;
    return pending;
  }, []);

  const handlePickAvatar = useCallback(() => runAvatarOperation(async () => {
    const result = await pickAvatar();
    if (result.status === 'permission-denied') {
      showAppDialog({ title: '需要权限', message: '请允许访问相册以选择头像', tone: 'warning' });
      return;
    }
    if (result.status !== 'selected') return;
    avatarDirty.current = true;
    await saveAvatar();
  }), [pickAvatar, runAvatarOperation, saveAvatar]);

  const handleResetAvatar = useCallback(() => {
    showAppDialog({ title: '恢复默认头像', message: '确定要移除当前自定义头像吗？', buttons: [
      { text: '取消', style: 'cancel' },
      { text: '恢复默认', onPress: () => void runAvatarOperation(async () => {
        if (!await resetAvatar()) return;
        avatarDirty.current = true;
        await saveAvatar();
      }) },
    ] });
  }, [resetAvatar, runAvatarOperation, saveAvatar]);

  const handleAvatarPress = useCallback(() => {
    if (isPickingAvatar || isCommittingAvatar || busy) return;
    showAppDialog({ title: 'AI 头像', message: '你可以为这个 AI 更换头像，或恢复默认头像。', buttons: [
      { text: '取消', style: 'cancel' },
      { text: '恢复默认', onPress: handleResetAvatar },
      { text: '从相册选择', onPress: () => void handlePickAvatar() },
    ] });
  }, [busy, handlePickAvatar, handleResetAvatar, isPickingAvatar, isCommittingAvatar]);

  const flush = useCallback(async () => {
    if (avatarOperation.current) await avatarOperation.current;
    return avatarOperation.current === null && !avatarDirty.current;
  }, []);
  const restore = useCallback(async () => {
    if (avatarOperation.current) await avatarOperation.current;
    await runAvatarOperation(async () => {
      await discardAvatarDraft();
      avatarDirty.current = false;
      setAvatarError(null);
    });
  }, [discardAvatarDraft, runAvatarOperation]);
  const retry = useCallback(() => {
    if (avatarDirty.current) void runAvatarOperation(saveAvatar);
    else void handlePickAvatar();
  }, [handlePickAvatar, runAvatarOperation, saveAvatar]);

  return {
    avatarUrl, busy: busy || isPickingAvatar || isCommittingAvatar, error: avatarError,
    dirty: avatarDirty.current || busy || isPickingAvatar || isCommittingAvatar || avatarError !== null,
    handleAvatarPress, flush, restore, retry,
  };
}
