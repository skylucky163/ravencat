/**
 * @fileoverview AI 错误解析与展示映射
 *
 * 将 AI 接口层的错误识别逻辑集中到单一文件，避免
 * infrastructure 与 presentation 中出现重复的参数错误判断。
 *
 * @module platform/ai/errorMapping
 */

import type { ParamErrorInfo, QuotaErrorInfo, ServiceBusyErrorInfo, ErrorDisplayInfo } from './types';

const HTTP_STATUS_PATTERNS = [
  /（\s*HTTP\s+([45]\d{2})\s*）/i,
  /\(\s*HTTP\s+([45]\d{2})\s*\)/i,
  /(?:^|[\s:：([（,;])HTTP\s+([45]\d{2})(?=$|[\s:：)\]）,;])/i,
  /\b(?:http[_\s-]?status|status[_\s-]?code)\s*[:=]\s*([45]\d{2})(?=$|[\s,;}])/i,
];

function extractHttpStatusCode(message: string): number | null {
  for (const pattern of HTTP_STATUS_PATTERNS) {
    const match = message.match(pattern);
    if (match) {
      const code = Number(match[1]);
      if (Number.isInteger(code) && code >= 400 && code <= 599) return code;
    }
  }
  return null;
}

function appendHttpStatusSuffix(message: string, httpStatus?: number | null): string {
  const trimmed = message.trim();
  if (!trimmed || httpStatus == null || !Number.isInteger(httpStatus) || httpStatus < 400 || httpStatus > 599) {
    return trimmed;
  }
  if (new RegExp(`HTTP\\s+${httpStatus}\\b`, 'i').test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}（HTTP ${httpStatus}）`;
}

/** 外部接口可能回显凭据；仅由持有密钥的传输边界在错误离开前调用。 */
export function redactAIErrorMessage(message: string, apiKey: string): string {
  if (!apiKey) return message;
  return [apiKey, JSON.stringify(apiKey).slice(1, -1), encodeURIComponent(apiKey)]
    .reduce((text, secret) => text.split(secret).join('[REDACTED]'), message);
}

/** 请求 ID 和 messages[403] 之类的参数路径不是状态码，不能按数字子串判错。 */
function hasErrorCode(message: string, code: number): boolean {
  return new RegExp(`(?:^\\s*|\\bhttp\\s+|\\b(?:status|code)\\s*[:=]\\s*)${code}(?=\\s|$|[:,;)])`, 'i').test(message);
}

const THINKING_FIELD_NAME = String.raw`(?:reasoning_effort|reasoning(?:\.(?:effort|exclude))?)`;
const THINKING_FIELD = String.raw`[\\'"\x60]*\b${THINKING_FIELD_NAME}(?!\w|\.\w)[\\'"\x60]*`;
// 服务商有时会把请求体附在报错里。只识别明确指向该字段的拒绝或结构化字段归属。
const THINKING_PARAMETER_ERROR = new RegExp([
  String.raw`"(?:param|parameter)"\s*:\s*"${THINKING_FIELD_NAME}"`,
  String.raw`\b(?:unsupported|invalid|unknown|unrecognized|unexpected)(?:\s+(?:(?:request\s+)?argument(?:\s+supplied)?|parameter|field))?\s*[:：]?\s*${THINKING_FIELD}`,
  String.raw`\b(?:does not|doesn't) support(?:\s+the)?(?:\s+(?:parameter|field))?\s*[:：]?\s*${THINKING_FIELD}`,
  String.raw`不支持\s*(?:参数|字段)?\s*[:：]?\s*${THINKING_FIELD}`,
  String.raw`\b(?:unsupported|invalid)\s+value\s+[^;\r\n]{1,60}\s+for\s+(?:(?:parameter|field)\s+)?${THINKING_FIELD}`,
  String.raw`${THINKING_FIELD}\s*(?:(?:parameter|field|参数|字段)\s*)?(?:is\s+)?(?:not supported|not allowed|not permitted|invalid|must be|only (?:supports|accepts)|不支持|不允许|无效|必须|仅支持)`,
].join('|'), 'i');

/**
 * 检测模型请求的参数错误，保留字段归属供设置页引导调整。
 * @param message - 错误消息
 * @returns 参数错误信息
 */
function detectParamError(message: string): ParamErrorInfo {
  const rawMessage = typeof message === 'string' ? message : String(message || '');
  const lowerMsg = rawMessage.toLowerCase();

  if (THINKING_PARAMETER_ERROR.test(rawMessage)) {
    return { isParamError: true, paramName: 'reasoningEffort', allowedValue: null,
      message: '服务商拒绝了当前思考参数。请在模型设置中改为「自动」，或关闭「启用思维链」后重试。' };
  }

  if (
    lowerMsg.includes('invalid temperature') ||
    lowerMsg.includes('temperature is not supported') ||
    lowerMsg.includes('temperature must be') ||
    (lowerMsg.includes('only') && lowerMsg.includes('is allowed') && lowerMsg.includes('temperature')) ||
    (lowerMsg.includes('temperature') && lowerMsg.includes('only') && lowerMsg.includes('allowed'))
  ) {
    const allowedMatch = rawMessage.match(/only ([\d.]+) is allowed/i) ||
      rawMessage.match(/must be ([\d.]+)/i);
    return {
      isParamError: true,
      paramName: 'temperature',
      allowedValue: allowedMatch ? allowedMatch[1] : null,
      message: allowedMatch
        ? `该模型只支持 Temperature = ${allowedMatch[1]}`
        : '该模型不支持当前 Temperature 设置',
    };
  }

  if (
    lowerMsg.includes('invalid top_p') ||
    lowerMsg.includes('top_p is not supported') ||
    lowerMsg.includes('top_p must be') ||
    lowerMsg.includes('topp is not supported') ||
    lowerMsg.includes('top p is not supported') ||
    (lowerMsg.includes('only') && lowerMsg.includes('is allowed') && lowerMsg.includes('top'))
  ) {
    const allowedMatch = rawMessage.match(/only ([\d.]+) is allowed/i) ||
      rawMessage.match(/must be ([\d.]+)/i);
    return {
      isParamError: true,
      paramName: 'topP',
      allowedValue: allowedMatch ? allowedMatch[1] : null,
      message: allowedMatch
        ? `该模型只支持 Top P = ${allowedMatch[1]}`
        : '该模型不支持当前 Top P 设置',
    };
  }

  const rejectedField = lowerMsg.match(/"param"\s*:\s*"(max_(?:completion_)?tokens)"/)?.[1]
    ?? lowerMsg.match(/(?:unsupported|unknown|unrecognized|invalid|不支持)\s*(?:(?:request\s+)?(?:parameter|field|argument)(?:\s+supplied)?|参数|字段)?\s*[:：]?\s*['"`]*(max_(?:completion_)?tokens)\b/)?.[1]
    ?? lowerMsg.match(/\b(max_(?:completion_)?tokens)\b['"`]*\s+(?:is\s+)?(?:unsupported|not supported|invalid|must be|not allowed|exceeds|不支持|无效|必须)/)?.[1]
    ?? lowerMsg.match(/\bmax_(?:completion_)?tokens\b\s+(?:and|or)\s+\bmax_(?:completion_)?tokens\b\s+(?:are|is)\s+(?:both\s+)?(?:unsupported|not supported|invalid)/)?.[0]
      ?.match(/\bmax_(?:completion_)?tokens\b/g)?.join(' 和 ');
  if (rejectedField) {
    return {
      isParamError: true,
      paramName: 'maxTokens',
      allowedValue: null,
      message: `服务商拒绝了 ${rejectedField}。请在模型设置的「Max Tokens」里核对上限和输出上限字段。留空可使用服务商默认上限。`,
    };
  }

  if (
    lowerMsg.includes('is not supported') ||
    /\b(?:unsupported|unknown|unrecognized|invalid)[_ ](?:parameter|argument)\b/.test(lowerMsg)
  ) {
    return {
      isParamError: true,
      paramName: 'parameter',
      allowedValue: null,
      message: '当前参数设置不被该模型支持',
    };
  }

  return {
    isParamError: false,
    paramName: null,
    allowedValue: null,
    message: '',
  };
}

/**
 * 检测错误是否为余额/配额不足
 * @param message - 错误消息
 * @returns 配额错误信息
 */
function detectQuotaError(message: string): QuotaErrorInfo {
  const rawMessage = typeof message === 'string' ? message : String(message || '');
  const lowerMsg = rawMessage.toLowerCase();

  if (
    hasErrorCode(rawMessage, 402)
    || lowerMsg.includes('insufficient balance')
    || lowerMsg.includes('insufficient_balance')
    || lowerMsg.includes('balance is insufficient')
    || lowerMsg.includes('insufficient_quota')
    || lowerMsg.includes('exceeded your current quota')
    || lowerMsg.includes('quota exceeded')
    || lowerMsg.includes('quota_exceeded')
    || lowerMsg.includes('out of credits')
    || lowerMsg.includes('billing')
    || lowerMsg.includes('credit balance')
    || lowerMsg.includes('payment required')
    || rawMessage.includes('余额不足')
    || rawMessage.includes('额度不足')
    || rawMessage.includes('余额用尽')
    || rawMessage.includes('配额不足')
    || rawMessage.includes('配额已用尽')
    || rawMessage.includes('欠费')
  ) {
    return {
      isQuotaError: true,
      message: '账户余额或 API 配额不足，请充值、检查套餐权限，或更换可用的 API Key。',
    };
  }

  return {
    isQuotaError: false,
    message: '',
  };
}

/**
 * 检测错误是否为服务繁忙/限流
 * @param message - 错误消息
 * @returns 服务繁忙错误信息
 */
function detectServiceBusyError(message: string): ServiceBusyErrorInfo {
  const rawMessage = typeof message === 'string' ? message : String(message || '');
  const lowerMsg = rawMessage.toLowerCase();

  if (
    hasErrorCode(rawMessage, 429)
    || lowerMsg.includes('overloaded')
    || lowerMsg.includes('engine is currently overloaded')
    || lowerMsg.includes('server is busy')
    || lowerMsg.includes('service unavailable')
    || lowerMsg.includes('too many requests')
    || lowerMsg.includes('rate limit')
    || lowerMsg.includes('try again later')
  ) {
    return {
      isServiceBusyError: true,
      message: '模型服务当前繁忙或触发了限流，请稍后再试。',
    };
  }

  return {
    isServiceBusyError: false,
    message: '',
  };
}

/**
 * 获取面向用户的错误显示信息。
 * 统一只输出简洁中文分类提示与可识别的 HTTP 状态码，不把原始 JSON、HTML 或 JS 堆栈暴露到界面；
 * 原始报文保留在请求诊断（HttpExchangeCapture）与日志中。
 * @param error - 错误对象或消息
 * @returns 错误显示信息
 */
export function getErrorDisplayInfo(error: Error | string, options: { httpStatus?: number | null } = {}): ErrorDisplayInfo {
  const rawMessage = error instanceof Error ? error.message : String(error || '');
  const inferredStatus = options.httpStatus
    ?? (error instanceof Error && 'status' in error && typeof (error as { status?: unknown }).status === 'number'
      ? (error as { status: number }).status
      : null)
    ?? extractHttpStatusCode(rawMessage);
  const display = mapErrorDisplayInfo(rawMessage, inferredStatus);
  if (display.type === 'request' && (inferredStatus === 503 || hasErrorCode(rawMessage, 503))) {
    return { ...display, message: appendHttpStatusSuffix('模型服务暂时不可用，请稍后再试。', inferredStatus ?? 503) };
  }
  return { ...display, message: appendHttpStatusSuffix(display.message, inferredStatus) };
}

function mapErrorDisplayInfo(message: string, httpStatus?: number | null): ErrorDisplayInfo {
  // 传输层提供的状态码优先于 Provider 正文里的描述。
  if (httpStatus === 408 || httpStatus === 504) {
    return { title: '请求超时', message: '服务器响应超时，请稍后重试', type: 'timeout' };
  }
  const normalizedMessage = message.toLowerCase();
  const paramErrorInfo = detectParamError(message);
  const quotaErrorInfo = detectQuotaError(message);
  const serviceBusyErrorInfo = detectServiceBusyError(message);

  // 明确的认证与权限错误优先，图片错误中的 request_id 不参与分类。
  if (
    hasErrorCode(message, 401) || hasErrorCode(message, 2049)
    || normalizedMessage.includes('unauthorized')
    || normalizedMessage.includes('authentication fails')
    || normalizedMessage.includes('authentication failed')
    || normalizedMessage.includes('api key') && normalizedMessage.includes('invalid')
  ) return { title: '认证失败', message: 'API Key 无效或已过期，请检查您的 API Key', type: 'auth' };

  if (hasErrorCode(message, 403) || normalizedMessage.includes('forbidden')) {
    return { title: '权限不足', message: '没有权限访问该 API，请检查您的账户权限', type: 'permission' };
  }

  if (hasErrorCode(message, 404) || normalizedMessage.includes('not found')) {
    return { title: '服务未找到', message: 'API 地址错误或该服务暂不可用', type: 'not_found' };
  }

  if (quotaErrorInfo.isQuotaError) return { title: '余额或配额不足', message: quotaErrorInfo.message, type: 'quota' };
  if (serviceBusyErrorInfo.isServiceBusyError) return { title: '服务繁忙', message: serviceBusyErrorInfo.message, type: 'service_busy' };

  // 超时可能没有错误正文，也可能带图片字段或 RN 的 Network 文案；先于通用请求与网络分类。
  if (hasErrorCode(message, 408) || hasErrorCode(message, 504)
    || /timeout|timed\s+out|超时/i.test(message)) {
    return { title: '请求超时', message: '服务器响应超时，请稍后重试', type: 'timeout' };
  }

  // 只表达接口拒图，不从笼统错误猜测尺寸、比例或文件损坏。原始文案留在请求错误与日志。
  if (/unsupported image|invalid image|image_url|image dimensions|image size|image[^\n]*(?:not supported|failed to decode)|图片[^\n]*(?:不支持|解码失败)/i.test(message)) {
    return { title: '图片处理失败', message: '接口未能处理这张图片，请换一张或稍后再试。', type: 'request' };
  }

  if (/"param"\s*:\s*"stream(?:_options)?(?:\.[a-z_]+)?"|(?:unsupported|unknown|invalid)\s+(?:parameter|field)\s*:?\s*['"`]?stream(?:_options)?\b|\bstream(?:_options)?['"`]?\s+is not supported/.test(normalizedMessage)) {
    return { title: '流式请求被拒绝', message: '服务商拒绝了流式参数。可在「对话设置」中关闭「流式输出」后重试。', type: 'param' };
  }

  if (paramErrorInfo.isParamError) {
    if (paramErrorInfo.paramName === 'reasoningEffort' || paramErrorInfo.paramName === 'maxTokens') {
      return { ...paramErrorInfo, title: paramErrorInfo.paramName === 'maxTokens' ? '输出上限设置错误' : '思考参数设置错误', type: 'param' };
    }
    const paramDisplayName = paramErrorInfo.paramName === 'topP'
      ? 'Top P'
      : paramErrorInfo.paramName === 'temperature'
        ? 'Temperature'
        : '参数';
    const allowedText = paramErrorInfo.allowedValue
      ? `该模型只允许设置为 ${paramErrorInfo.allowedValue}`
      : '该模型不支持此参数设置';

    return {
      title: '模型参数错误',
      message: `当前 ${paramDisplayName} 设置不被该模型支持。${allowedText}，请在 AI 设置中调整。`,
      type: 'param',
      isParamError: true,
      paramName: paramErrorInfo.paramName,
      allowedValue: paramErrorInfo.allowedValue,
    };
  }

  if (message.includes('Network') || message.includes('fetch')) {
    return {
      title: '网络错误',
      message: '无法连接到服务器，请检查网络或 API 地址',
      type: 'network',
    };
  }

  return {
    title: '请求失败',
    message: '模型服务暂时无法完成回复，请稍后再试。',
    type: 'request',
  };
}
