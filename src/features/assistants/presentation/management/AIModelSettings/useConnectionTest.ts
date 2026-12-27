// 连接测试与错误分类；工具权限由独立开关拥有。

import { type AppDialogButton, type AppDialogTone } from '@shared/ui';
import { useState, useCallback, useLayoutEffect, useRef } from 'react';
import { getAIConnectionErrorInfo, runConnectionTestByConfig } from '../../../application/AIModelService';
import type { ConnectionParams } from './modelSettingsHelpers';

interface UseConnectionTestProps {
  apiBaseUrl: string;
  apiKey: string;
  selectedModel: string;
  getConnectionParams: () => ConnectionParams;
  onShowAlert?: (title: string, message: string, buttons?: AppDialogButton[], tone?: AppDialogTone) => void;
}

interface UseConnectionTestReturn {
  isTesting: boolean;
  testResult: 'success' | 'error' | 'param_error' | null;
  resetTestState: () => void;
  handleTestConnection: () => Promise<void>;
}

export default function useConnectionTest({
  apiBaseUrl,
  apiKey,
  selectedModel,
  getConnectionParams,
  onShowAlert,
}: UseConnectionTestProps): UseConnectionTestReturn {
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<'success' | 'error' | 'param_error' | null>(null);
  const revision = useRef(0);
  useLayoutEffect(() => () => { revision.current++; }, []);

  const resetTestState = useCallback(() => {
    revision.current++;
    setTestResult(null);
  }, []);

  const handleTestConnection = useCallback(async () => {
    const model = selectedModel.trim();
    if (!apiBaseUrl.trim() || !apiKey.trim() || !model) {
      onShowAlert?.('请补全连接信息', '填写 API 地址、API Key 和模型 ID 后即可测试连接。');
      return;
    }

    setIsTesting(true);
    resetTestState();
    const request = revision.current;

    try {
      const connectionParams = getConnectionParams();
      const result = await runConnectionTestByConfig({
        apiBaseUrl,
        apiKey,
        selectedModel: model,
        requestOptions: connectionParams,
      });

      if (request !== revision.current) return;
      if (result.success) {
        onShowAlert?.(
          '连接成功',
          `模型「${model}」连接正常。`,
          [{ text: '知道了', style: 'default' }], 'success'
        );

        setTestResult('success');
        return;
      }

      const { errorInfo } = result;
      if (errorInfo?.isParamError) {
        setTestResult('param_error');

        if (onShowAlert) {
          const paramDisplayName = errorInfo.paramName === 'temperature'
            ? 'Temperature'
            : errorInfo.paramName === 'topP'
              ? 'Top P'
              : errorInfo.paramName === 'maxTokens' ? 'Max Tokens' : '模型参数';
          const suggestion = errorInfo.allowedValue
            ? `请将 ${paramDisplayName} 设置为 ${errorInfo.allowedValue} 后再测试。`
            : `请调整 ${paramDisplayName} 后再测试。`;

          onShowAlert(
            errorInfo.title,
            errorInfo.paramName === 'reasoningEffort' || errorInfo.paramName === 'maxTokens'
              ? errorInfo.message : `${errorInfo.message}\n\n${suggestion}`,
            [{ text: '知道了', style: 'default' }], 'error'
          );
        }
      } else {
        setTestResult('error');

        onShowAlert?.(
          errorInfo?.title || '连接失败',
          errorInfo?.message || result.rawError || '无法连接到模型，请检查 API Key 和 URL。',
          [{ text: '知道了', style: 'default' }], 'error'
        );
      }

      console.log('[ModelSettings] Test connection failed:', result.rawError);
    } catch (error) {
      if (request !== revision.current) return;
      const errorInfo = getAIConnectionErrorInfo(error as Error);

      setTestResult('error');

      onShowAlert?.(
        errorInfo.title || '连接错误',
        errorInfo.message || '测试连接时发生错误。',
        [{ text: '知道了', style: 'default' }], 'error'
      );

      console.log('[ModelSettings] Test connection error:', errorInfo.message);
    } finally {
      setIsTesting(false);
    }
  }, [
    apiBaseUrl,
    apiKey,
    selectedModel,
    getConnectionParams,
    onShowAlert,
    resetTestState,
  ]);

  return {
    isTesting,
    testResult,
    resetTestState,
    handleTestConnection,
  };
}
