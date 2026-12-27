/** 模型配置、模型查询与独立主理关系命令的页面装配。 */
import { type AppDialogButton, type AppDialogTone } from '@shared/ui';
import { useCallback, useLayoutEffect } from 'react';
import type { AIProfile } from '../../../domain/AIProfile';
import useModelSelection from './useModelSelection';
import useConnectionTest from './useConnectionTest';
import useModelSettingsForm from './useModelSettingsForm';
import useThinkingPolicy from './useThinkingPolicy';
import useHostAISetting from './useHostAISetting';
import type { ErrorDisplayInfo } from '../../../application/modelTypes';

export default function useModelSettings({ aiAssistant, onUpdated, onShowAlert }: {
  aiAssistant: AIProfile;
  onUpdated?: (ai: Partial<AIProfile>) => void;
  onShowAlert?: (title: string, message: string, buttons?: AppDialogButton[], tone?: AppDialogTone) => void;
}) {
  const form = useModelSettingsForm({ aiAssistant, onUpdated });
  const host = useHostAISetting({ aiAssistant, onUpdated, onShowAlert });
  const showDiscoveryError = useCallback((error: ErrorDisplayInfo | null) => {
    onShowAlert?.(error?.title ?? '未获取到模型', error?.message ?? '可以手动填写模型 ID，再测试连接。', undefined, error ? 'error' : 'warning');
  }, [onShowAlert]);
  const selection = useModelSelection({
    apiBaseUrl: form.apiBaseUrl, apiKey: form.apiKey, selectedModel: form.selectedModel,
    setSelectedModel: form.setSelectedModel, resetKey: aiAssistant.id, onNoModels: showDiscoveryError,
  });
  const policy = useThinkingPolicy({ aiAssistant, form, selection, onShowAlert });
  const { thinkingPolicy } = policy;
  const { getConnectionParams: getDraftParams } = form;
  const getConnectionParams = useCallback(() => ({
    ...getDraftParams(), thinkingPolicy,
  }), [getDraftParams, thinkingPolicy]);
  const test = useConnectionTest({
    apiBaseUrl: form.apiBaseUrl, apiKey: form.apiKey, selectedModel: form.selectedModel,
    getConnectionParams, onShowAlert,
  });
  const { resetTestState } = test;
  const { validateAll } = form;
  const { handleTestConnection: testConnection } = test;
  // 同一份模型声明从仓储重读时引用会变。未声明和明确的空列表也需要区分。
  const supportedParameters = thinkingPolicy?.supportedParameters?.join(',');
  useLayoutEffect(() => { resetTestState(); }, [aiAssistant.id, form.apiBaseUrl, form.apiKey, form.selectedModel,
    thinkingPolicy?.format, supportedParameters,
    form.thinkingMode, form.reasoningEffort, form.tempInput, form.topPInput, form.maxTokens, form.maxTokensField, resetTestState]);
  const handleTestConnection = useCallback(async () => {
    // 先校验本地输入；连接测试不替代持久化，也不使用最后一次合法数字掩盖无效草稿。
    if (validateAll()) await testConnection();
  }, [validateAll, testConnection]);
  return { ...form, ...host, ...selection, ...policy, ...test, getConnectionParams, handleTestConnection,
    handleFetchModels: () => {
      if (!form.apiBaseUrl.trim() || !form.apiKey.trim()) {
        onShowAlert?.('请补全连接信息', '填写 API 地址和 API Key 后即可获取模型列表。');
        return;
      }
      return selection.handleFetchModels();
    },
    fillServiceConnection: (service: { id: string; baseUrl: string; apiKey: string }) => { form.fillServiceConnection(service); selection.resetModelSelection(); resetTestState(); } };
}
