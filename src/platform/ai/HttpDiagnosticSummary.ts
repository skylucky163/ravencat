/** HTTP 诊断的无正文结构化摘要：只从出站与原始响应文本做纯计算，解析失败退为未采集，不触碰模型调用结果。 */
import { getErrorDisplayInfo, redactAIErrorMessage } from './errorMapping';
import { OpenAIMessageDecoder, readThoughtSignatures, usesLeadingThinkTags } from './OpenAIMessageDecoder';
import type { OpenAIAssistantPayload } from './types';

export type DiagnosticField<T> =
  | { state: 'value'; value: T }
  | { state: 'absent' }
  | { state: 'not_collected' };

export type HttpDiagnosticScope = 'chat' | 'non_chat';

export type HttpDiagnosticErrorCategory =
  | 'none'
  | 'http'
  | 'provider_in_200'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'invalid_json'
  | 'missing_message'
  | 'stream_protocol'
  | 'non_chat'
  | 'other';

export interface AIHttpRoleCounts {
  system: number;
  user: number;
  assistant: number;
  tool: number;
  other: number;
}

export interface AIHttpDiagnosticCorrelation {
  runId: string;
  stepIndex: number;
}

export type AIProtocolRejectionReason =
  | 'private_silence_missing_reason'
  | 'private_silence_truncated'
  | 'private_silence_with_tools'
  | 'private_silence_partial_marker'
  | 'group_silence_format_invalid'
  | 'group_silence_with_tools'
  | 'group_silence_partial_marker'
  | 'tool_call_in_forced_final_step'
  | 'tool_call_with_no_exposed_tools'
  | 'tool_package_not_open_unresolvable'
  | 'empty_final_turn';

export interface AIHttpDiagnosticSummary {
  summaryVersion: 1;
  scope: HttpDiagnosticScope;
  durationMs: number;
  errorCategory: HttpDiagnosticErrorCategory;
  providerErrorCode: string | null;
  request: {
    stream: DiagnosticField<boolean>;
    /** reasoning_effort 出站字段。 */
    reasoningEffort: DiagnosticField<string>;
    /** reasoning.effort 嵌套出站字段。 */
    reasoningObjectEffort: DiagnosticField<string>;
    reasoningObjectEnabled: DiagnosticField<boolean>;
    reasoningObjectExclude: DiagnosticField<boolean>;
    /** thinking.type 出站字段。 */
    thinkingType: DiagnosticField<string>;
    /** enable_thinking 出站字段。 */
    enableThinking: DiagnosticField<boolean>;
    temperature: DiagnosticField<number>;
    topP: DiagnosticField<number>;
    maxTokens: DiagnosticField<number>;
    maxCompletionTokens: DiagnosticField<number>;
    messageCount: DiagnosticField<number>;
    roleCounts: DiagnosticField<AIHttpRoleCounts>;
    imageCount: DiagnosticField<number>;
    toolsCount: DiagnosticField<number>;
    toolChoiceType: DiagnosticField<'auto' | 'none' | 'function'>;
    assistantReasoningContentCount: DiagnosticField<number>;
    assistantReasoningDetailsCount: DiagnosticField<number>;
    assistantSignatureOrEncryptedCount: DiagnosticField<number>;
  };
  response: {
    sseDataEventCount: number;
    sseDoneReceived: boolean;
    streamErrorFrameSeen: boolean;
    partialResponse: boolean;
    finishReason: DiagnosticField<string>;
    providerMessageId: string | null;
    contentChars: DiagnosticField<number>;
    reasoningChars: DiagnosticField<number>;
    hasReasoningContentField: boolean;
    hasReasoningField: boolean;
    hasReasoningDetails: boolean;
    /** 存在真实签名/密文证据才为 value(true)；无响应或未解析成功时为 not_collected。 */
    hasSignatureOrEncryptedDetail: DiagnosticField<boolean>;
    toolCallCount: DiagnosticField<number>;
    toolCallsMissingForFinishReason: boolean;
    usageReported: boolean;
    promptTokens: DiagnosticField<number>;
    completionTokens: DiagnosticField<number>;
    totalTokens: DiagnosticField<number>;
    cachedTokens: DiagnosticField<number>;
  };
  /** Agent 轮次关联由捕获写入，协议拒绝原因码在 Agent 判拒后旁路回填。 */
  correlation?: AIHttpDiagnosticCorrelation;
  protocolRejection?: { reason: string };
}

export interface BuildHttpDiagnosticSummaryInput {
  scope: HttpDiagnosticScope;
  transport: 'complete' | 'stream';
  requestBody: string;
  responseBody: string;
  status: number | null;
  startedAt: string;
  completedAt: string;
  error?: unknown;
  signal?: AbortSignal;
  apiKey?: string;
  correlation?: AIHttpDiagnosticCorrelation;
  /** 客户端已计算的 think 标签解析开关；仅用于旁路对齐逻辑长度。 */
  parseThinkTags?: boolean;
}

const ERROR_CATEGORIES: readonly HttpDiagnosticErrorCategory[] = [
  'none', 'http', 'provider_in_200', 'network', 'timeout', 'cancelled',
  'invalid_json', 'missing_message', 'stream_protocol', 'non_chat', 'other',
];

type PlainObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is PlainObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0;
}

function parseJsonObject(text: string): PlainObject | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isNumber = isFiniteNumber;

function fieldOf<T>(obj: PlainObject, key: string, guard: (value: unknown) => value is T): DiagnosticField<T> {
  if (!hasOwn(obj, key) || obj[key] === undefined || obj[key] === null) return { state: 'absent' };
  const value = obj[key];
  return guard(value) ? { state: 'value', value } : { state: 'not_collected' };
}

function nestedFieldOf<T>(
  obj: PlainObject,
  parentKey: string,
  childKey: string,
  guard: (value: unknown) => value is T,
): DiagnosticField<T> {
  if (!hasOwn(obj, parentKey) || obj[parentKey] === undefined || obj[parentKey] === null) {
    return { state: 'absent' };
  }
  if (!isPlainObject(obj[parentKey])) return { state: 'not_collected' };
  return fieldOf(obj[parentKey], childKey, guard);
}

function deriveMessages<T>(
  body: PlainObject,
  derive: (list: PlainObject[]) => T,
): DiagnosticField<T> {
  if (!hasOwn(body, 'messages') || body.messages === null || body.messages === undefined) return { state: 'absent' };
  if (!Array.isArray(body.messages)) return { state: 'not_collected' };
  const items: PlainObject[] = [];
  for (const item of body.messages) if (isPlainObject(item)) items.push(item);
  return { state: 'value', value: derive(items) };
}

function countImages(items: PlainObject[]): number {
  let count = 0;
  for (const item of items) {
    if (!Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (isPlainObject(part) && part.type === 'image_url') count++;
    }
  }
  return count;
}

/** 复用解码器的签名读取规则；密文只认非空 data/signature 字符串，排除空对象与无关 extra_content。 */
function hasSignatureOrEncryptedEvidence(obj: PlainObject): boolean {
  if (Object.keys(readThoughtSignatures(obj)).length > 0) return true;
  if (isPlainObject(obj.content) && Object.keys(readThoughtSignatures(obj.content)).length > 0) return true;
  if (Array.isArray(obj.content) && obj.content.some(block =>
    isPlainObject(block) && Object.keys(readThoughtSignatures(block)).length > 0)) {
    return true;
  }
  if (Array.isArray(obj.tool_calls) && obj.tool_calls.some(call =>
    isPlainObject(call) && Object.keys(readThoughtSignatures(call)).length > 0)) {
    return true;
  }
  return Array.isArray(obj.reasoning_details) && obj.reasoning_details.some(detail =>
    isPlainObject(detail) && (Object.keys(readThoughtSignatures(detail)).length > 0
      || (typeof detail.signature === 'string' && detail.signature.length > 0)
      || (detail.type === 'reasoning.encrypted'
        && typeof detail.data === 'string' && detail.data.length > 0)));
}

function summarizeArrayLength(body: PlainObject, key: string): DiagnosticField<number> {
  if (!hasOwn(body, key) || body[key] === null || body[key] === undefined) return { state: 'absent' };
  return Array.isArray(body[key]) ? { state: 'value', value: body[key].length } : { state: 'not_collected' };
}

function notCollectedRequest(): AIHttpDiagnosticSummary['request'] {
  const missing: DiagnosticField<never> = { state: 'not_collected' };
  return {
    stream: missing, reasoningEffort: missing, reasoningObjectEffort: missing,
    reasoningObjectEnabled: missing, reasoningObjectExclude: missing, thinkingType: missing,
    enableThinking: missing, temperature: missing, topP: missing, maxTokens: missing,
    maxCompletionTokens: missing, messageCount: missing, roleCounts: missing, imageCount: missing,
    toolsCount: missing, toolChoiceType: missing, assistantReasoningContentCount: missing,
    assistantReasoningDetailsCount: missing, assistantSignatureOrEncryptedCount: missing,
  };
}

function summarizeRequest(requestBody: string): AIHttpDiagnosticSummary['request'] {
  const body = parseJsonObject(requestBody);
  if (!body) return notCollectedRequest();
  const assistantCount = (predicate: (message: PlainObject) => boolean): DiagnosticField<number> =>
    deriveMessages(body, list => list.filter(m => m.role === 'assistant' && predicate(m)).length);
  let toolChoiceType: DiagnosticField<'auto' | 'none' | 'function'> = { state: 'absent' };
  if (hasOwn(body, 'tool_choice') && body.tool_choice !== null && body.tool_choice !== undefined) {
    const choice = body.tool_choice;
    if (choice === 'auto' || choice === 'none') toolChoiceType = { state: 'value', value: choice };
    else if (isPlainObject(choice) && choice.type === 'function') toolChoiceType = { state: 'value', value: 'function' };
    else toolChoiceType = { state: 'not_collected' };
  }
  return {
    stream: fieldOf(body, 'stream', isBoolean),
    reasoningEffort: fieldOf(body, 'reasoning_effort', isString),
    reasoningObjectEffort: nestedFieldOf(body, 'reasoning', 'effort', isString),
    reasoningObjectEnabled: nestedFieldOf(body, 'reasoning', 'enabled', isBoolean),
    reasoningObjectExclude: nestedFieldOf(body, 'reasoning', 'exclude', isBoolean),
    thinkingType: nestedFieldOf(body, 'thinking', 'type', isString),
    enableThinking: fieldOf(body, 'enable_thinking', isBoolean),
    temperature: fieldOf(body, 'temperature', isNumber),
    topP: fieldOf(body, 'top_p', isNumber),
    maxTokens: fieldOf(body, 'max_tokens', isNumber),
    maxCompletionTokens: fieldOf(body, 'max_completion_tokens', isNumber),
    messageCount: deriveMessages(body, list => list.length),
    roleCounts: deriveMessages(body, list => ({
      system: list.filter(m => m.role === 'system').length,
      user: list.filter(m => m.role === 'user').length,
      assistant: list.filter(m => m.role === 'assistant').length,
      tool: list.filter(m => m.role === 'tool').length,
      other: list.filter(m => m.role !== 'system' && m.role !== 'user' && m.role !== 'assistant' && m.role !== 'tool').length,
    })),
    imageCount: deriveMessages(body, countImages),
    toolsCount: summarizeArrayLength(body, 'tools'),
    toolChoiceType,
    assistantReasoningContentCount: assistantCount(m => hasOwn(m, 'reasoning_content')),
    assistantReasoningDetailsCount: assistantCount(m => hasOwn(m, 'reasoning_details')),
    assistantSignatureOrEncryptedCount: assistantCount(hasSignatureOrEncryptedEvidence),
  };
}

interface ResponseAccumulator {
  usage: PlainObject | null;
  sawUsage: boolean;
  parsedPayloadCount: number;
  sseDataEventCount: number;
  sseDoneReceived: boolean;
  streamErrorFrameSeen: boolean;
  sawMalformedDataFrame: boolean;
  nonJsonHttpBody: boolean;
  missingMessage: boolean;
  providerMessageId: string | null;
  finishReasonValue: string | null;
  sawChoice: boolean;
  sawContentField: boolean;
  hasStringContent: boolean;
  hasReasoningContentField: boolean;
  hasReasoningField: boolean;
  sawReasoningContentString: boolean;
  sawReasoningPlainString: boolean;
  hasReasoningDetails: boolean;
  hasSignatureOrEncryptedDetail: boolean;
  sawToolCallsContainer: boolean;
  toolCallsWrongType: boolean;
  nonStreamToolCallCount: number | null;
  streamToolSlots: Map<number, string | null>;
  decoder: OpenAIMessageDecoder;
  decodeFailed: boolean;
  /** 模型解析已因 [DONE]、坏帧、流内错误帧或快照冲突停止；之后只保留传输与原始证据。 */
  modelStreamStopped: boolean;
  providerErrorCode: string | null;
  hasProviderError: boolean;
}

function createAccumulator(parseThinkTags: boolean): ResponseAccumulator {
  return {
    usage: null, sawUsage: false, parsedPayloadCount: 0, sseDataEventCount: 0, sseDoneReceived: false,
    streamErrorFrameSeen: false, sawMalformedDataFrame: false, nonJsonHttpBody: false, missingMessage: false,
    providerMessageId: null, finishReasonValue: null, sawChoice: false,
    sawContentField: false, hasStringContent: false,
    hasReasoningContentField: false, hasReasoningField: false,
    sawReasoningContentString: false, sawReasoningPlainString: false, hasReasoningDetails: false,
    hasSignatureOrEncryptedDetail: false,
    sawToolCallsContainer: false, toolCallsWrongType: false, nonStreamToolCallCount: null,
    streamToolSlots: new Map(), decoder: new OpenAIMessageDecoder(parseThinkTags), decodeFailed: false,
    modelStreamStopped: false,
    providerErrorCode: null, hasProviderError: false,
  };
}

/** 工具槽位与 BaseAIClient 流式聚合一致：整数 index 优先，其次按已见 id 定位，再退数组位置。 */
function accumulateToolCallSlots(list: unknown, slots: Map<number, string | null>): void {
  if (!Array.isArray(list)) return;
  for (let i = 0; i < list.length; i++) {
    const entry = isPlainObject(list[i]) ? list[i] : null;
    const id = entry && typeof entry.id === 'string' && entry.id ? entry.id
      : entry && typeof entry.tool_call_id === 'string' && entry.tool_call_id ? entry.tool_call_id : null;
    const matchedIndex = id !== null
      ? Array.from(slots.entries()).find(([, slotId]) => slotId === id)?.[0] : undefined;
    const index = entry && Number.isInteger(entry.index) ? Number(entry.index) : matchedIndex ?? i;
    slots.set(index, id ?? slots.get(index) ?? null);
  }
}

/** 与 BaseAIClient.readProviderError 判定同源：只在疑似错误结构上取短 code/type，绝不抄 message。 */
function hasProviderError(data: PlainObject): boolean {
  if ('error' in data && data.error != null) return true;
  return 'message' in data && typeof data.message === 'string' && !Array.isArray(data.choices);
}

function safeErrorCodeValue(value: unknown): string | null {
  if (isFiniteNumber(value)) return String(value);
  if (typeof value === 'string' && /^[\w.:-]{1,64}$/.test(value)) return value;
  return null;
}

function readProviderErrorCode(data: PlainObject, status: number | null): string | null {
  const errorObj = isPlainObject(data.error) ? data.error : null;
  const candidates = errorObj
    ? [errorObj.code, errorObj.type]
    : hasProviderError(data) || (status !== null && status >= 400)
      ? [data.code, data.type, data.error]
      : [];
  for (const candidate of candidates) {
    const code = safeErrorCodeValue(candidate);
    if (code !== null) return code;
  }
  return null;
}

function readUsage(acc: ResponseAccumulator, usage: unknown): void {
  if (isPlainObject(usage)) { acc.sawUsage = true; acc.usage = usage; }
}

function applyNonStream(acc: ResponseAccumulator, responseBody: string, status: number | null): void {
  const data = parseJsonObject(responseBody);
  if (!data) {
    acc.nonJsonHttpBody = responseBody.trim().length > 0;
    return;
  }
  acc.parsedPayloadCount = 1;
  if (hasProviderError(data)) { acc.hasProviderError = true; }
  acc.providerErrorCode = readProviderErrorCode(data, status);
  if (typeof data.id === 'string' && data.id) acc.providerMessageId = data.id;
  readUsage(acc, data.usage);

  const choice = Array.isArray(data.choices) && isPlainObject(data.choices[0]) ? data.choices[0] : null;
  if (choice) {
    acc.sawChoice = true;
    if (typeof choice.finish_reason === 'string') acc.finishReasonValue = choice.finish_reason;
  }
  const message = choice && isPlainObject(choice.message) ? choice.message : null;
  if (!message) {
    if (choice) acc.missingMessage = true;
    return;
  }
  observeTransportPayload(acc, message);
  observeConsumedPayload(acc, message, true);
  decodePayload(acc, message, false);
  finishDecoder(acc);
}

/** 纯传输观察覆盖完整原文（含模型停止后的尾部）：原始字段是否出现与真实签名证据仍按传输事实统计。 */
function observeTransportPayload(acc: ResponseAccumulator, message: PlainObject): void {
  if (hasOwn(message, 'reasoning_content')) acc.hasReasoningContentField = true;
  if (hasOwn(message, 'reasoning')) acc.hasReasoningField = true;
  if (hasOwn(message, 'reasoning_details')) acc.hasReasoningDetails = true;
  if (hasSignatureOrEncryptedEvidence(message)) acc.hasSignatureOrEncryptedDetail = true;
}

/** 已消费结果观察只在模型解析未停止时调用，决定三态的字段/容器存在与字符串存在不被尾部污染。 */
function observeConsumedPayload(
  acc: ResponseAccumulator,
  message: PlainObject,
  nonStream: boolean,
): void {
  if (hasOwn(message, 'content') && message.content !== null && message.content !== undefined) {
    acc.sawContentField = true;
    if (isString(message.content)) acc.hasStringContent = true;
  }
  if (isString(message.reasoning_content)) acc.sawReasoningContentString = true;
  if (isString(message.reasoning)) acc.sawReasoningPlainString = true;
  if (hasOwn(message, 'tool_calls') && message.tool_calls !== null && message.tool_calls !== undefined) {
    if (Array.isArray(message.tool_calls)) {
      acc.sawToolCallsContainer = true;
      if (nonStream) acc.nonStreamToolCallCount = message.tool_calls.length;
      else accumulateToolCallSlots(message.tool_calls, acc.streamToolSlots);
    } else {
      acc.toolCallsWrongType = true;
    }
  }
}

/** 合并后文本长度复用真实 OpenAIMessageDecoder：增量 append、完整 message 走 snapshot 前缀差分。 */
function decodePayload(acc: ResponseAccumulator, payload: PlainObject, snapshot: boolean): void {
  if (acc.decodeFailed) return;
  try {
    if (snapshot) acc.decoder.snapshot(payload as OpenAIAssistantPayload);
    else acc.decoder.append(payload as OpenAIAssistantPayload);
  } catch {
    acc.decodeFailed = true;
    acc.modelStreamStopped = true;
  }
}

function finishDecoder(acc: ResponseAccumulator): void {
  if (acc.decodeFailed) return;
  try {
    acc.decoder.finish();
  } catch {
    acc.decodeFailed = true;
    acc.modelStreamStopped = true;
  }
}

function applyStream(acc: ResponseAccumulator, responseBody: string, status: number | null): void {
  for (const block of responseBody.split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue;
    const dataLines = block.split(/\r?\n/).filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart());
    const payloadText = dataLines.length ? dataLines.join('\n') : block.trim();
    if (payloadText.trim() === '[DONE]') {
      acc.sseDoneReceived = true;
      if (!acc.modelStreamStopped) finishDecoder(acc);
      acc.modelStreamStopped = true;
      continue;
    }
    if (!payloadText) continue;
    try {
      const parsed: unknown = JSON.parse(payloadText);
      if (!isPlainObject(parsed)) continue;
      if (dataLines.length) acc.sseDataEventCount++;
      acc.parsedPayloadCount++;
      const errorFrame = hasProviderError(parsed);
      if (errorFrame && dataLines.length) acc.streamErrorFrameSeen = true;
      const choice = Array.isArray(parsed.choices) && isPlainObject(parsed.choices[0]) ? parsed.choices[0] : null;
      const delta = choice && isPlainObject(choice.delta) ? choice.delta : null;
      const message = choice && isPlainObject(choice.message) ? choice.message : null;
      // 纯传输观察覆盖完整原文；以下逻辑结果更新统一受模型停止边界约束。
      if (delta) observeTransportPayload(acc, delta);
      if (message) observeTransportPayload(acc, message);
      if (acc.modelStreamStopped) continue;
      const code = readProviderErrorCode(parsed, status);
      if (code !== null) acc.providerErrorCode = code;
      if (errorFrame) {
        // BaseAIClient.handlePayload 先判 provider 错误抛错，同帧 choices/usage/id 不进入模型结果。
        acc.hasProviderError = true;
        acc.modelStreamStopped = true;
        continue;
      }
      if (delta) observeConsumedPayload(acc, delta, false);
      if (message) observeConsumedPayload(acc, message, false);
      if (typeof parsed.id === 'string' && parsed.id) acc.providerMessageId = parsed.id;
      readUsage(acc, parsed.usage);
      if (choice) {
        acc.sawChoice = true;
        if (typeof choice.finish_reason === 'string') acc.finishReasonValue = choice.finish_reason;
      }
      if (delta) decodePayload(acc, delta, false);
      if (message) decodePayload(acc, message, true);
    } catch {
      // 模型已因 DONE/错误停止后，尾部坏帧只属于原文，不改变模型错误分类。
      if (dataLines.length && !acc.modelStreamStopped) {
        acc.sawMalformedDataFrame = true;
        acc.modelStreamStopped = true;
      }
    }
  }
  if (!acc.modelStreamStopped) finishDecoder(acc);
  if (acc.parsedPayloadCount === 0) acc.nonJsonHttpBody = responseBody.trim().length > 0;
}

function tokenFields(acc: ResponseAccumulator): Pick<
  AIHttpDiagnosticSummary['response'],
  'promptTokens' | 'completionTokens' | 'totalTokens' | 'cachedTokens'
> {
  const usage = acc.usage;
  if (!usage) {
    const missing: DiagnosticField<number> = { state: acc.parsedPayloadCount > 0 ? 'absent' : 'not_collected' };
    return { promptTokens: missing, completionTokens: missing, totalTokens: missing, cachedTokens: missing };
  }
  const cachedRaw = (isPlainObject(usage.prompt_tokens_details)
    ? usage.prompt_tokens_details.cached_tokens : undefined) ?? usage.prompt_cache_hit_tokens;
  return {
    promptTokens: fieldOf(usage, 'prompt_tokens', isNonNegativeInteger),
    completionTokens: fieldOf(usage, 'completion_tokens', isNonNegativeInteger),
    totalTokens: fieldOf(usage, 'total_tokens', isNonNegativeInteger),
    cachedTokens: cachedRaw === undefined || cachedRaw === null
      ? { state: 'absent' }
      : isNonNegativeInteger(cachedRaw) ? { state: 'value', value: cachedRaw } : { state: 'not_collected' },
  };
}

/** 宿主总执行预算或单次模型请求超时触发的 abort 属于请求超时，不能与用户取消混为一类。 */
function isExecutionTimeoutAbortSignal(signal?: AbortSignal): boolean {
  return signal?.aborted === true
    && (signal.reason === 'execution_deadline'
      || signal.reason === 'execution_host_timeout'
      || signal.reason === 'AGENT_MODEL_TURN_TIMEOUT');
}

function classifyErrorCategory(
  input: BuildHttpDiagnosticSummaryInput,
  acc: ResponseAccumulator,
  jsonParseFailed: boolean,
): HttpDiagnosticErrorCategory {
  const error = input.error;
  const hasError = error !== undefined && error !== null;
  const message = hasError ? (error instanceof Error ? error.message : String(error)) : '';
  const status = input.status;
  const httpFailed = status !== null && (status < 200 || status >= 300);

  if (isExecutionTimeoutAbortSignal(input.signal)) return 'timeout';
  if (input.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) return 'cancelled';
  if (!httpFailed && input.scope === 'chat' && acc.hasProviderError) return 'provider_in_200';
  if (status === 408 || status === 504
    || (hasError && getErrorDisplayInfo(message, { httpStatus: status }).type === 'timeout')) return 'timeout';
  if (httpFailed) return 'http';
  if (input.scope === 'non_chat') {
    if (!hasError) return 'none';
    if (getErrorDisplayInfo(message, { httpStatus: status }).type === 'network' || error instanceof TypeError) return 'network';
    return 'non_chat';
  }
  if (!hasError && !acc.sawMalformedDataFrame) return 'none';
  if (hasError && (error instanceof SyntaxError || jsonParseFailed)) {
    return input.transport === 'complete' ? 'invalid_json' : 'stream_protocol';
  }
  if (acc.nonJsonHttpBody && !hasError && input.transport === 'complete') return 'invalid_json';
  if (acc.missingMessage || (hasError && message.startsWith('Invalid API response: no assistant message'))) {
    return 'missing_message';
  }
  if (hasError && (getErrorDisplayInfo(message, { httpStatus: status }).type === 'network' || error instanceof TypeError
    || /network|fetch failed|unable to resolve host|socket|connection (?:reset|refused)|interrupt/i.test(message))) {
    return 'network';
  }
  if (input.transport === 'stream' && (hasError || acc.sawMalformedDataFrame)) return 'stream_protocol';
  return hasError ? 'other' : 'none';
}

function buildCorrelation(input: BuildHttpDiagnosticSummaryInput): AIHttpDiagnosticCorrelation | undefined {
  const correlation = input.correlation;
  if (!correlation || typeof correlation.runId !== 'string' || correlation.runId.length === 0
    || !Number.isInteger(correlation.stepIndex) || correlation.stepIndex <= 0) return undefined;
  return {
    runId: input.apiKey ? redactAIErrorMessage(correlation.runId, input.apiKey) : correlation.runId,
    stepIndex: correlation.stepIndex,
  };
}

function buildInternal(input: BuildHttpDiagnosticSummaryInput): AIHttpDiagnosticSummary {
  const request = input.scope === 'chat' ? summarizeRequest(input.requestBody) : notCollectedRequest();
  const parsedRequest = input.scope === 'chat' ? parseJsonObject(input.requestBody) : null;
  const model = parsedRequest && typeof parsedRequest.model === 'string' ? parsedRequest.model : '';
  const acc = createAccumulator(input.parseThinkTags
    ?? usesLeadingThinkTags({ baseURL: '', apiKey: '', model }));
  if (input.scope === 'chat') {
    if (input.transport === 'complete') applyNonStream(acc, input.responseBody, input.status);
    else applyStream(acc, input.responseBody, input.status);
  }
  const startedMs = Date.parse(input.startedAt);
  const completedMs = Date.parse(input.completedAt);
  const durationMs = Number.isFinite(startedMs) && Number.isFinite(completedMs)
    ? Math.max(0, completedMs - startedMs) : 0;

  const finishReason: DiagnosticField<string> = acc.finishReasonValue !== null
    ? { state: 'value', value: acc.finishReasonValue }
    : acc.parsedPayloadCount > 0 ? { state: 'absent' } : { state: 'not_collected' };
  const mergedText = acc.decodeFailed ? null : acc.decoder.result();
  const contentChars: DiagnosticField<number> = !mergedText ? { state: 'not_collected' }
    : acc.hasStringContent || mergedText.contentText.length > 0
      ? { state: 'value', value: mergedText.contentText.length }
      : acc.sawContentField ? { state: 'not_collected' }
        : acc.parsedPayloadCount > 0 ? { state: 'absent' } : { state: 'not_collected' };
  const reasoningChars: DiagnosticField<number> = !mergedText ? { state: 'not_collected' }
    : acc.sawReasoningContentString || acc.sawReasoningPlainString || mergedText.reasoningText.length > 0
      ? { state: 'value', value: mergedText.reasoningText.length }
      : acc.parsedPayloadCount > 0 ? { state: 'absent' } : { state: 'not_collected' };
  const toolCallCount: DiagnosticField<number> = acc.nonStreamToolCallCount !== null
    ? { state: 'value', value: acc.nonStreamToolCallCount }
    : acc.toolCallsWrongType ? { state: 'not_collected' }
      : acc.sawToolCallsContainer ? { state: 'value', value: acc.streamToolSlots.size }
        : acc.parsedPayloadCount > 0 ? { state: 'absent' } : { state: 'not_collected' };
  const signatureField: DiagnosticField<boolean> = acc.hasSignatureOrEncryptedDetail
    ? { state: 'value', value: true }
    : acc.parsedPayloadCount > 0 && !acc.sawMalformedDataFrame && !acc.decodeFailed
      ? { state: 'value', value: false } : { state: 'not_collected' };
  const toolCallsMissingForFinishReason = finishReason.state === 'value'
    && finishReason.value === 'tool_calls'
    && (toolCallCount.state === 'absent' || (toolCallCount.state === 'value' && toolCallCount.value === 0));
  const jsonParseFailed = input.transport === 'complete' && acc.parsedPayloadCount === 0
    && acc.nonJsonHttpBody;

  const correlation = buildCorrelation(input);
  return {
    summaryVersion: 1,
    scope: input.scope,
    durationMs,
    errorCategory: classifyErrorCategory(input, acc, jsonParseFailed),
    providerErrorCode: acc.providerErrorCode,
    ...(correlation ? { correlation } : {}),
    request,
    response: {
      sseDataEventCount: input.scope === 'chat' ? acc.sseDataEventCount : 0,
      sseDoneReceived: input.scope === 'chat' && acc.sseDoneReceived,
      streamErrorFrameSeen: input.scope === 'chat' && acc.streamErrorFrameSeen,
      partialResponse: input.scope === 'chat' && input.transport === 'stream'
        && input.error !== undefined && input.error !== null && !acc.sseDoneReceived
        && acc.sseDataEventCount > 0,
      finishReason: input.scope === 'chat' ? finishReason : { state: 'not_collected' },
      providerMessageId: acc.providerMessageId && input.apiKey
        ? redactAIErrorMessage(acc.providerMessageId, input.apiKey) : acc.providerMessageId,
      contentChars: input.scope === 'chat' ? contentChars : { state: 'not_collected' },
      reasoningChars: input.scope === 'chat' ? reasoningChars : { state: 'not_collected' },
      hasReasoningContentField: input.scope === 'chat' && acc.hasReasoningContentField,
      hasReasoningField: input.scope === 'chat' && acc.hasReasoningField,
      hasReasoningDetails: input.scope === 'chat' && acc.hasReasoningDetails,
      hasSignatureOrEncryptedDetail: input.scope === 'chat' ? signatureField : { state: 'not_collected' },
      toolCallCount: input.scope === 'chat' ? toolCallCount : { state: 'not_collected' },
      toolCallsMissingForFinishReason: input.scope === 'chat' && toolCallsMissingForFinishReason,
      usageReported: input.scope === 'chat' && acc.sawUsage,
      ...(input.scope === 'chat' ? tokenFields(acc) : {
        promptTokens: { state: 'not_collected' as const }, completionTokens: { state: 'not_collected' as const },
        totalTokens: { state: 'not_collected' as const }, cachedTokens: { state: 'not_collected' as const },
      }),
    },
  };
}

/** 纯旁路摘要入口：任何内部异常都退为未采集结构，绝不向模型调用链抛出。 */
export function buildHttpDiagnosticSummary(input: BuildHttpDiagnosticSummaryInput): AIHttpDiagnosticSummary {
  try {
    return buildInternal(input);
  } catch {
    const correlation = buildCorrelation(input);
    return {
      summaryVersion: 1, scope: input.scope, durationMs: 0,
      errorCategory: isExecutionTimeoutAbortSignal(input.signal) ? 'timeout'
        : input.signal?.aborted ? 'cancelled' : input.scope === 'non_chat' ? 'non_chat'
        : input.error !== undefined ? 'other' : 'none',
      providerErrorCode: null,
      ...(correlation ? { correlation } : {}),
      request: notCollectedRequest(),
      response: {
        sseDataEventCount: 0, sseDoneReceived: false, streamErrorFrameSeen: false, partialResponse: false,
        finishReason: { state: 'not_collected' }, providerMessageId: null, contentChars: { state: 'not_collected' },
        reasoningChars: { state: 'not_collected' }, hasReasoningContentField: false, hasReasoningField: false,
        hasReasoningDetails: false, hasSignatureOrEncryptedDetail: { state: 'not_collected' }, toolCallCount: { state: 'not_collected' },
        toolCallsMissingForFinishReason: false, usageReported: false, promptTokens: { state: 'not_collected' },
        completionTokens: { state: 'not_collected' }, totalTokens: { state: 'not_collected' },
        cachedTokens: { state: 'not_collected' },
      },
    };
  }
}

function isField<T>(value: unknown, guard: (value: unknown) => value is T): value is DiagnosticField<T> {
  if (!isPlainObject(value)) return false;
  if (value.state === 'absent' || value.state === 'not_collected') return true;
  return value.state === 'value' && guard(value.value);
}

function isNonNegativeIntField(value: unknown): value is DiagnosticField<number> {
  return isField(value, isNonNegativeInteger);
}

function isStringField(value: unknown): value is DiagnosticField<string> {
  return isField(value, isString);
}

function isNumberField(value: unknown): value is DiagnosticField<number> {
  return isField(value, isFiniteNumber);
}

function isRoleCounts(value: unknown): value is AIHttpRoleCounts {
  return isPlainObject(value) && ['system', 'user', 'assistant', 'tool', 'other']
    .every(key => isNonNegativeInteger(value[key]));
}

function isToolChoiceField(value: unknown): value is DiagnosticField<'auto' | 'none' | 'function'> {
  return isField(value, (item): item is 'auto' | 'none' | 'function' =>
    item === 'auto' || item === 'none' || item === 'function');
}

export function isAIHttpDiagnosticSummary(value: unknown): value is AIHttpDiagnosticSummary {
  if (!isPlainObject(value) || value.summaryVersion !== 1
    || (value.scope !== 'chat' && value.scope !== 'non_chat')
    || !isFiniteNumber(value.durationMs) || value.durationMs < 0
    || typeof value.errorCategory !== 'string'
    || !ERROR_CATEGORIES.includes(value.errorCategory as HttpDiagnosticErrorCategory)
    || !(value.providerErrorCode === null || typeof value.providerErrorCode === 'string')) return false;
  const req = value.request;
  if (!isPlainObject(req)
    || !isField(req.stream, isBoolean)
    || !isStringField(req.reasoningEffort) || !isStringField(req.reasoningObjectEffort)
    || !isField(req.reasoningObjectEnabled, isBoolean) || !isField(req.reasoningObjectExclude, isBoolean)
    || !isStringField(req.thinkingType) || !isField(req.enableThinking, isBoolean)
    || !isNumberField(req.temperature) || !isNumberField(req.topP)
    || !isNumberField(req.maxTokens) || !isNumberField(req.maxCompletionTokens)
    || !isNonNegativeIntField(req.messageCount) || !isField(req.roleCounts, isRoleCounts)
    || !isNonNegativeIntField(req.imageCount) || !isNonNegativeIntField(req.toolsCount)
    || !isToolChoiceField(req.toolChoiceType)
    || !isNonNegativeIntField(req.assistantReasoningContentCount)
    || !isNonNegativeIntField(req.assistantReasoningDetailsCount)
    || !isNonNegativeIntField(req.assistantSignatureOrEncryptedCount)) return false;
  const res = value.response;
  if (!isPlainObject(res)
    || !isNonNegativeInteger(res.sseDataEventCount) || typeof res.sseDoneReceived !== 'boolean'
    || typeof res.streamErrorFrameSeen !== 'boolean' || typeof res.partialResponse !== 'boolean'
    || !isStringField(res.finishReason)
    || !(res.providerMessageId === null || typeof res.providerMessageId === 'string')
    || !isNonNegativeIntField(res.contentChars) || !isNonNegativeIntField(res.reasoningChars)
    || typeof res.hasReasoningContentField !== 'boolean' || typeof res.hasReasoningField !== 'boolean'
    || typeof res.hasReasoningDetails !== 'boolean'
    || !(typeof res.hasSignatureOrEncryptedDetail === 'boolean'
      || isField(res.hasSignatureOrEncryptedDetail, isBoolean))
    || !isNonNegativeIntField(res.toolCallCount) || typeof res.toolCallsMissingForFinishReason !== 'boolean'
    || typeof res.usageReported !== 'boolean'
    || !isNonNegativeIntField(res.promptTokens) || !isNonNegativeIntField(res.completionTokens)
    || !isNonNegativeIntField(res.totalTokens) || !isNonNegativeIntField(res.cachedTokens)) return false;
  if (value.correlation !== undefined) {
    if (!isPlainObject(value.correlation) || typeof value.correlation.runId !== 'string'
      || !Number.isInteger(value.correlation.stepIndex) || (value.correlation.stepIndex as number) < 1) return false;
  }
  if (value.protocolRejection !== undefined
    && (!isPlainObject(value.protocolRejection) || typeof value.protocolRejection.reason !== 'string')) return false;
  return true;
}

function copyField<T>(field: DiagnosticField<T>, map: (value: T) => T): DiagnosticField<T> {
  return field.state === 'value' ? { state: 'value', value: map(field.value) } : { state: field.state };
}

function copyIdentity<T>(value: T): T {
  return value;
}

/** 存储边界白名单重建摘要并脱敏所有字符串位；只输出已知字段，杜绝额外运行时属性落盘。 */
export function sanitizeHttpDiagnosticSummary(
  summary: AIHttpDiagnosticSummary,
  redact: (value: string) => string,
): AIHttpDiagnosticSummary {
  const s = (value: string): string => redact(value);
  const req = summary.request;
  const res = summary.response;
  return {
    summaryVersion: 1,
    scope: summary.scope,
    durationMs: summary.durationMs,
    errorCategory: summary.errorCategory,
    providerErrorCode: summary.providerErrorCode === null ? null : redact(summary.providerErrorCode),
    request: {
      stream: copyField(req.stream, copyIdentity),
      reasoningEffort: copyField(req.reasoningEffort, s),
      reasoningObjectEffort: copyField(req.reasoningObjectEffort, s),
      reasoningObjectEnabled: copyField(req.reasoningObjectEnabled, copyIdentity),
      reasoningObjectExclude: copyField(req.reasoningObjectExclude, copyIdentity),
      thinkingType: copyField(req.thinkingType, s),
      enableThinking: copyField(req.enableThinking, copyIdentity),
      temperature: copyField(req.temperature, copyIdentity),
      topP: copyField(req.topP, copyIdentity),
      maxTokens: copyField(req.maxTokens, copyIdentity),
      maxCompletionTokens: copyField(req.maxCompletionTokens, copyIdentity),
      messageCount: copyField(req.messageCount, copyIdentity),
      roleCounts: copyField(req.roleCounts, value => ({ ...value })),
      imageCount: copyField(req.imageCount, copyIdentity),
      toolsCount: copyField(req.toolsCount, copyIdentity),
      toolChoiceType: copyField(req.toolChoiceType, copyIdentity),
      assistantReasoningContentCount: copyField(req.assistantReasoningContentCount, copyIdentity),
      assistantReasoningDetailsCount: copyField(req.assistantReasoningDetailsCount, copyIdentity),
      assistantSignatureOrEncryptedCount: copyField(req.assistantSignatureOrEncryptedCount, copyIdentity),
    },
    response: {
      sseDataEventCount: res.sseDataEventCount,
      sseDoneReceived: res.sseDoneReceived,
      streamErrorFrameSeen: res.streamErrorFrameSeen,
      partialResponse: res.partialResponse,
      finishReason: copyField(res.finishReason, s),
      providerMessageId: res.providerMessageId === null ? null : redact(res.providerMessageId),
      contentChars: copyField(res.contentChars, copyIdentity),
      reasoningChars: copyField(res.reasoningChars, copyIdentity),
      hasReasoningContentField: res.hasReasoningContentField,
      hasReasoningField: res.hasReasoningField,
      hasReasoningDetails: res.hasReasoningDetails,
      hasSignatureOrEncryptedDetail: isField(res.hasSignatureOrEncryptedDetail, isBoolean)
        ? copyField(res.hasSignatureOrEncryptedDetail, copyIdentity)
        : { state: 'value', value: Boolean(res.hasSignatureOrEncryptedDetail) },
      toolCallCount: copyField(res.toolCallCount, copyIdentity),
      toolCallsMissingForFinishReason: res.toolCallsMissingForFinishReason,
      usageReported: res.usageReported,
      promptTokens: copyField(res.promptTokens, copyIdentity),
      completionTokens: copyField(res.completionTokens, copyIdentity),
      totalTokens: copyField(res.totalTokens, copyIdentity),
      cachedTokens: copyField(res.cachedTokens, copyIdentity),
    },
    ...(summary.correlation !== undefined ? {
      correlation: { runId: redact(summary.correlation.runId), stepIndex: summary.correlation.stepIndex },
    } : {}),
    ...(summary.protocolRejection !== undefined
      ? { protocolRejection: { reason: redact(summary.protocolRejection.reason) } } : {}),
  };
}
