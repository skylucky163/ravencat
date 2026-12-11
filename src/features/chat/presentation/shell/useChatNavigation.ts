/** 管理聊天 Shell 的文件预览参数及键盘收起。 */

import { useCallback, useState } from 'react';
import { Keyboard } from 'react-native';

import type { FilePreviewParams } from './chatScreenTypes';

export function useChatNavigation() {
  const [filePreviewParams, setFilePreviewParams] = useState<FilePreviewParams | null>(null);

  const openFilePreview = useCallback((params: FilePreviewParams) => {
    Keyboard.dismiss();
    setFilePreviewParams(params);
  }, []);

  const closeFilePreview = useCallback(() => {
    setFilePreviewParams(null);
  }, []);

  return {
    filePreviewParams,
    openFilePreview,
    closeFilePreview,
  };
}
