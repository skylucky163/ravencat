/** 新建与编辑共用型号查询，只有当前连接的请求可以更新选择器。 */

import { useState, useLayoutEffect, useCallback, useRef } from 'react';
import { fetchModelsWithConfig } from '../../../application/AIModelService';
import type { ErrorDisplayInfo, ModelInfo } from '../../../application/modelTypes';

interface UseModelSelectionProps {
  apiBaseUrl: string;
  apiKey: string;
  selectedModel: string;
  setSelectedModel: (model: string) => void;
  resetKey?: string;
  onNoModels?: (error: ErrorDisplayInfo | null) => void;
}

interface UseModelSelectionReturn {
  selectedModel: string;
  availableModels: ModelInfo[];
  isLoadingModels: boolean;
  showModelPicker: boolean;
  setShowModelPicker: (value: boolean) => void;
  handleFetchModels: () => Promise<void>;
  handleSelectModel: (modelId: string) => void;
  resetModelSelection: () => void;
}

export default function useModelSelection({
  apiBaseUrl,
  apiKey,
  selectedModel,
  setSelectedModel,
  resetKey,
  onNoModels,
}: UseModelSelectionProps): UseModelSelectionReturn {
  const [availableModels, setAvailableModels] = useState<ModelInfo[]>([]);
  const [isLoadingModels, setIsLoadingModels] = useState(false);
  const [showModelPicker, setShowModelPicker] = useState(false);
  const request = useRef({ revision: 0 });
  const resetModelSelection = useCallback(() => {
    request.current.revision++;
    setAvailableModels([]);
    setShowModelPicker(false);
    setIsLoadingModels(false);
  }, []);

  useLayoutEffect(() => {
    resetModelSelection();
    const requestState = request.current;
    // 离开页面时也撤销请求资格，避免晚到结果调用全局提示。
    return () => { requestState.revision++; };
  }, [resetKey, apiBaseUrl, apiKey, resetModelSelection]);

  const handleFetchModels = useCallback(async () => {
    if (!apiBaseUrl || !apiKey) {
      return;
    }

    setIsLoadingModels(true);
    const requestRevision = ++request.current.revision;

    try {
      const { models, errorInfo } = await fetchModelsWithConfig({
        apiBaseUrl,
        apiKey,
      });
      // 地址相同也可能有不同模型权限；切换 Key 后不接收旧请求的列表。
      if (requestRevision !== request.current.revision) return;

      if (errorInfo) {
        if (onNoModels) onNoModels(errorInfo);
        else console.log('[ModelSettings] Fetch models failed:', errorInfo.message);
        return;
      }

      setAvailableModels(models);

      if (models.length > 0) {
        setShowModelPicker(true);
      } else {
        onNoModels?.(null);
      }
    } finally {
      if (requestRevision === request.current.revision) setIsLoadingModels(false);
    }
  }, [apiBaseUrl, apiKey, onNoModels]);

  const handleSelectModel = useCallback((modelId: string) => {
    setSelectedModel(modelId);
    setShowModelPicker(false);
  }, [setSelectedModel]);

  return {
    selectedModel,
    availableModels,
    isLoadingModels,
    showModelPicker,
    setShowModelPicker,
    handleFetchModels,
    handleSelectModel,
    resetModelSelection,
  };
}
