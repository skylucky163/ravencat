/** 在 HTTP 边界旁路采集原文；诊断存储失败不得改变模型调用结果。 */
import { aiHttpDiagnostics } from './HttpExchangeDiagnostics';
import type { AIProtocolIssue } from './types';

export interface AIHttpCapture {
  setResponse(status: number, rawText: string): void;
  appendResponse(rawChunk: string): void;
  finish(error?: unknown, protocolIssues?: readonly AIProtocolIssue[]): Promise<void>;
}

const PRIVATE_DIAGNOSTIC_BODY = '本轮含私有上下文，已省略原文。';

export async function beginAIHttpCapture(request: {
  url: string;
  requestBody: string;
  model: string;
  transport: 'complete' | 'stream';
}, apiKey: string, omitBodies = false): Promise<AIHttpCapture | null> {
  let generation: number | null;
  try { generation = await aiHttpDiagnostics.beginCapture(); }
  catch { return null; }
  if (generation === null) return null;

  const startedAt = new Date().toISOString();
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let status: number | null = null;
  // 供应商可能在响应或错误里复述模型输入，私有回合只保留 HTTP 状态等元数据。
  const requestBody = omitBodies ? PRIVATE_DIAGNOSTIC_BODY : request.requestBody;
  let responseBody = omitBodies ? PRIVATE_DIAGNOSTIC_BODY : '';
  return {
    setResponse(code, rawText) { status = code; if (!omitBodies) responseBody = rawText; },
    appendResponse(chunk) { if (!omitBodies) responseBody += chunk; },
    async finish(error, protocolIssues) {
      try {
        await aiHttpDiagnostics.record({
          ...request, id, startedAt, completedAt: new Date().toISOString(), method: 'POST',
          status, requestBody, responseBody,
          error: error === undefined ? null : omitBodies ? '请求失败' : error instanceof Error ? error.message : String(error),
          ...(protocolIssues?.length ? { protocolIssues: [...protocolIssues] } : {}),
        }, apiKey, generation);
      } catch { /* 存储层在诊断页暴露错误；不把旁路故障升级为聊天失败。 */ }
    },
  };
}
