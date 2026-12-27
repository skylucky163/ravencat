/** 按角色管理通话背景读取、裁剪更换与恢复默认。 */
import { useCallback, useEffect, useState } from 'react';
import * as ImagePicker from 'expo-image-picker';
import { showAppDialog } from '@shared/ui';
import { pickCroppedImage } from '@platform/device/DeviceMediaService';
import {
  clearCallBackground,
  loadCallBackgroundUri,
  setCustomCallBackground,
  subscribeCallBackgroundChanged,
} from '../application/CallBackgroundSettings';

export default function useCallBackgroundSettings(assistantId: string) {
  const [callBackgroundUri, setCallBackgroundUri] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    let active = true;
    let revision = 0;
    setCallBackgroundUri(null);
    const refresh = () => {
      const current = ++revision;
      void loadCallBackgroundUri(assistantId)
        .then((storedUri) => {
          if (active && current === revision) setCallBackgroundUri(storedUri);
        })
        .catch((error) => console.warn('[useCallBackgroundSettings] Failed to load call background:', error));
    };
    const unsubscribe = subscribeCallBackgroundChanged((changedAssistantId) => {
      if (changedAssistantId === assistantId) refresh();
    });
    refresh();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [assistantId]);

  const handlePickCallBackground = useCallback(async () => {
    try {
      setIsLoading(true);

      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        showAppDialog({ title: '需要权限', message: '请允许访问相册以选择通话背景', tone: 'warning' });
        return;
      }

      const asset = await pickCroppedImage({ aspect: 'screen' });
      if (!asset) return;

      await setCustomCallBackground({
        assistantId,
        sourceUri: asset.uri,
        sourceWidth: asset.width ?? null,
      });
      showAppDialog({ title: '成功', message: '通话背景已更新', tone: 'success' });
    } catch (error) {
      console.error('Failed to pick call background:', error);
      showAppDialog({ title: '错误', message: '更换通话背景失败，请稍后重试', tone: 'error' });
    } finally {
      setIsLoading(false);
    }
  }, [assistantId]);

  const handleClearCallBackground = useCallback(() => {
    showAppDialog({
      title: '恢复默认通话背景',
      message: '确定要移除这个 AI 的自定义通话背景吗？',
      buttons: [
        { text: '取消', style: 'cancel' },
        {
          text: '恢复默认',
          onPress: async () => {
            try {
              await clearCallBackground(assistantId);
              showAppDialog({ title: '成功', message: '已恢复默认通话背景', tone: 'success' });
            } catch (error) {
              console.error('Failed to clear call background:', error);
              showAppDialog({ title: '错误', message: '恢复默认通话背景失败，请稍后重试', tone: 'error' });
            }
          },
        },
      ],
    });
  }, [assistantId]);

  return {
    callBackgroundUri,
    isLoading,
    handlePickCallBackground,
    handleClearCallBackground,
  };
}
