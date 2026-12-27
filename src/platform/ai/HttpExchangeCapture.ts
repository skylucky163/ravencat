/** 在 HTTP 边界旁路采集原文与安全摘要；诊断存储失败不得改变模型调用结果。 */
import { aiHttpDiagnostics } from './HttpExchangeDiagnostics';
import { buildHttpDiagnosticSummary } from './HttpDiagnosticSummary';
import type { AIHttpDiagnosticCorrelation, HttpDiagnosticScope } from './HttpDiagnosticSummary';
import type { AIProtocolIssue } from './types';

export interface AIHttpCapture {
  setResponse(status: number, rawText: string): void;
  appendResponse(rawChunk: string): void;
  finish(error?: unknown, protocolIssues?: readonly AIProtocolIssue[]): Promise<void>;
}

export async function beginAIHttpCapture(request: {
  url: string;
  requestBody: string;
  model: string;
  transport: 'complete' | 'stream';
  scope: HttpDiagnosticScope;
  signal?: AbortSignal;
  correlation?: AIHttpDiagnosticCorrelation;
  /** 客户端构造时已解析的标签解析开关，摘要复用以对齐逻辑结果，不改模型解析。 */
  parseThinkTags?: boolean;
}, apiKey: string): Promise<AIHttpCapture | null> {
  let generation: number | null;
  try { generation = await aiHttpDiagnostics.beginCapture(); }
  catch { return null; }
  if (generation === null) return null;

  const startedAt = new Date().toISOString();
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let status: number | null = null;
  let responseBody = '';
  return {
    setResponse(code, rawText) { status = code; responseBody = rawText; },
    appendResponse(chunk) { responseBody += chunk; },
    async finish(error, protocolIssues) {
      try {
        const completedAt = new Date().toISOString();
        const summary = buildHttpDiagnosticSummary({
          scope: request.scope, transport: request.transport,
          requestBody: request.requestBody, responseBody, status, startedAt, completedAt,
          ...(error !== undefined ? { error } : {}), ...(request.signal ? { signal: request.signal } : {}), apiKey,
          ...(request.correlation ? { correlation: request.correlation } : {}),
          ...(request.parseThinkTags !== undefined ? { parseThinkTags: request.parseThinkTags } : {}),
        });
        await aiHttpDiagnostics.record({
          id, startedAt, completedAt, url: request.url, method: 'POST', model: request.model,
          transport: request.transport, status, requestBody: request.requestBody, responseBody,
          error: error === undefined ? null : error instanceof Error ? error.message : String(error),
          summary,
          ...(protocolIssues?.length ? { protocolIssues: [...protocolIssues] } : {}),
        }, apiKey, generation);
      } catch { /* 存储层在诊断页暴露错误；不把旁路故障升级为聊天失败。 */ }
    },
  };
}
