/** 创建统一的 OpenAI 兼容客户端。 */

import { BaseAIClient } from './BaseAIClient';
import type { AIClientConfig } from './types';

interface AIAssistantConfig {
  baseURL?: string;
  apiBaseUrl?: string;
  apiKey: string;
  model: string;
  temperature?: number | null;
  maxTokens?: number | null;
  maxTokensField?: AIClientConfig['maxTokensField'];
  topP?: number | null;
  systemPrompt?: string;
  thinkingMode?: import('./reasoning').ThinkingMode;
  thinkingPolicy?: AIClientConfig['thinkingPolicy'];
  disableThinking?: boolean;
  reasoningEffort?: import('./reasoning').ReasoningEffort;
  thinkTagMode?: AIClientConfig['thinkTagMode'];
}

/**
 * 创建 AI 客户端的工厂函数
 * 根据 AI 助手配置创建 OpenAI 兼容客户端
 *
 * @param aiAssistant - AI 助手配置
 * @returns AI 客户端实例
 */
export function createAIClient(aiAssistant: AIAssistantConfig): BaseAIClient {
  const baseURL = aiAssistant.baseURL || aiAssistant.apiBaseUrl;
  if (!baseURL?.trim()) throw new Error('请在模型设置中填写 API 地址');
  const config: AIClientConfig = {
    baseURL,
    apiKey: aiAssistant.apiKey,
    model: aiAssistant.model,
    // 未配置或明确留空都交给服务商决定，不能补成本地采样默认值。
    temperature: aiAssistant.temperature,
    maxTokens: aiAssistant.maxTokens,
    maxTokensField: aiAssistant.maxTokensField,
    topP: aiAssistant.topP,
    systemPrompt: aiAssistant.systemPrompt,
    thinkingMode: aiAssistant.thinkingMode,
    thinkingPolicy: aiAssistant.thinkingPolicy,
    disableThinking: aiAssistant.disableThinking,
    reasoningEffort: aiAssistant.reasoningEffort,
    thinkTagMode: aiAssistant.thinkTagMode,
  };

  return new BaseAIClient(config);
}
