/**
 * @fileoverview 模型发现能力
 *
 * 负责查询 OpenAI 兼容接口的模型列表。
 *
 * @module platform/ai/modelDiscovery
 */

import { redactAIErrorMessage } from './errorMapping';
import { normalizeAIBaseURL } from './baseUrl';
import type { ModelInfo } from './types';

const THINKING_PARAMETERS = new Set(['thinking', 'enable_thinking', 'reasoning_effort', 'reasoning']);

function readThinkingParameters(value: unknown): string[] | undefined {
  // 缺失或格式非法时没有能力证据。有效空数组表示列表未声明思考参数。
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) return undefined;
  return [...new Set(value.filter(item => THINKING_PARAMETERS.has(item)))];
}

/**
 * 获取模型列表
 * 调用 OpenAI 兼容的 /models 接口获取可用模型
 *
 * @param baseURL - API 基础 URL
 * @param apiKey - API Key
 * @returns 模型列表
 */
export async function fetchModelList(baseURL: string, apiKey: string, { signal, useConfiguredBaseURL = false }: {
  signal?: AbortSignal;
  useConfiguredBaseURL?: boolean;
} = {}): Promise<ModelInfo[]> {
  try {
    // 自定义生图直接使用配置中的路径，与发送生图请求的基址一致。
    const url = useConfiguredBaseURL ? baseURL.trim().replace(/\/+$/, '') : normalizeAIBaseURL(baseURL);

    const response = await fetch(`${url}/models`, {
      method: 'GET',
      signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new Error(`HTTP ${response.status}: ${errorBody || response.statusText}`);
    }

    const data = await response.json() as { data?: { id?: string; supported_parameters?: unknown }[] };

    return (data.data || [])
      .filter((model): model is { id: string; supported_parameters?: unknown } => typeof model?.id === 'string' && model.id.length > 0)
      .map((model): ModelInfo => {
        const supportedParameters = readThinkingParameters(model.supported_parameters);
        return { id: model.id, name: model.id, ...(supportedParameters && { supportedParameters }) };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  } catch (error) {
    // 展示分类属于调用方；这里仅保留并脱敏外部失败，避免多次映射丢失原因与状态。
    throw new Error(redactAIErrorMessage(error instanceof Error ? error.message : String(error), apiKey));
  }
}
