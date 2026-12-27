// AddAIScreen 连接测试逻辑

import { showAppDialog } from '@shared/ui';
import { useState, useCallback, useLayoutEffect, useRef } from 'react';

import { runConnectionTestByConfig } from '../../application/AIModelService';
import { getServiceThinkingPolicy } from '../../ModelServices';

interface UseAddAIConnectionTestOptions {
  apiBaseUrl: string;
  apiKey: string;
  selectedModel: string;
  supportedParameters?: readonly string[];
}

interface UseAddAIConnectionTestResult {
  isTesting: boolean;
  testResult: 'success' | 'error' | null;
  resetConnectionTest: () => void;
  handleTestConnection: () => Promise<void>;
}

export default function useAddAIConnectionTest({
  apiBaseUrl,
  apiKey,
  selectedModel,
  supportedParameters,
}: UseAddAIConnectionTestOptions): UseAddAIConnectionTestResult {
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<'success' | 'error' | null>(null);
  const revision = useRef(0);
  useLayoutEffect(() => () => { revision.current++; }, []);

  const resetConnectionTest = useCallback(() => {
    revision.current++;
    setTestResult(null);
  }, []);
  useLayoutEffect(resetConnectionTest, [resetConnectionTest, supportedParameters]);

  const handleTestConnection = useCallback(async () => {
    if (!apiBaseUrl || !apiKey || !selectedModel) {
      showAppDialog({ title: '请补全连接信息', message: '填写 API 地址、API Key 和模型 ID 后即可测试连接。' });
      return;
    }

    setIsTesting(true);
    resetConnectionTest();
    const request = revision.current;

    try {
      const saved = await getServiceThinkingPolicy(apiBaseUrl, apiKey, selectedModel);
      if (request !== revision.current) return;
      const result = await runConnectionTestByConfig({
        apiBaseUrl,
        apiKey,
        selectedModel,
        requestOptions: { skipParams: true, thinkingMode: 'on',
          thinkingPolicy: supportedParameters ? { ...saved, supportedParameters } : saved },
      });

      if (request !== revision.current) return;
      if (result.success) {
        setTestResult('success');
        showAppDialog({ title: '连接成功', message: `模型「${selectedModel}」连接正常，可以保存。`, tone: 'success' });
      } else {
        setTestResult('error');
        const errorInfo = result.errorInfo;
        showAppDialog({ title: errorInfo.title, message: errorInfo.message, tone: 'error' });
        console.log('[AddAI] Test connection failed:', errorInfo.message);
      }
    } catch {
      if (request !== revision.current) return;
      setTestResult('error');
      // 模型请求的错误已由服务分类，不能把本地连接查询异常展示给用户。
      showAppDialog({ title: '连接测试失败', message: '无法读取当前模型配置，请确认连接后再试。', tone: 'error' });
    } finally {
      setIsTesting(false);
    }
  }, [apiBaseUrl, apiKey, selectedModel, supportedParameters, resetConnectionTest]);

  return {
    isTesting,
    testResult,
    resetConnectionTest,
    handleTestConnection,
  };
}
