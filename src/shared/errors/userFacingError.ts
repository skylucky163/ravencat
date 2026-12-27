/**
 * 面向用户的错误文案清洗边界。
 * 统一拦截漏网的 HTML、JSON 报文、JS 运行期异常/堆栈、Android/SQLite 原生错误与乱码，
 * 保留正常中文业务提示与可识别的 HTTP 状态码，原始细节仅留在日志与请求诊断中。
 */

const DEFAULT_FALLBACK = '操作未能完成，请稍后重试。';

const HTTP_STATUS_PATTERNS = [
  /（\s*HTTP\s+([45]\d{2})\s*）/i,
  /\(\s*HTTP\s+([45]\d{2})\s*\)/i,
  /(?:^|[\s:：([（,;])HTTP\s+([45]\d{2})(?=$|[\s:：)\]）,;])/i,
  /\b(?:http[_\s-]?status|status[_\s-]?code)\s*[:=]\s*([45]\d{2})(?=$|[\s,;}])/i,
];

const HTML_PATTERN = /<!doctype\s+html|<\/?(?:html|head|body|title|meta|script|style|div|span|section|main|header|footer|h[1-6]|p|pre|center|iframe)\b/i;
const JSON_OBJECT_PATTERN = /\{\s*"[^"\r\n]{1,64}"\s*:/;
const JSON_ARRAY_OBJECT_PATTERN = /\[\s*\{\s*"[^"\r\n]{1,64}"\s*:/;
const JS_RUNTIME_ERROR_PATTERN = /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|AggregateError)\b|Cannot read propert(?:y|ies) of|is not a function|is not iterable|undefined is not an object|null is not an object|Unexpected token|Unexpected end of JSON|JSON Parse error|Maximum call stack|Converting circular structure to JSON/i;
const STACK_TRACE_PATTERN = /(?:^|\n)\s*at\s+(?:[A-Za-z0-9_.$<>[\]]+\s*\([^)\r\n]+:\d+(?::\d+)?\)|https?:\/\/\S+:\d+|\S+\.(?:js|jsx|ts|tsx|mjs|cjs|bundle):\d+)/;
const NATIVE_EXCEPTION_PATTERN = /\b(?:java|javax|android|androidx|kotlin|okhttp3|com\.facebook|expo\.modules)\.[A-Za-z0-9_.$]+|\b(?:NullPointerException|IllegalStateException|IllegalArgumentException|IOException|SecurityException|RuntimeException|OutOfMemoryError|ClassCastException|IndexOutOfBoundsException|SQLiteException)\b/;
const SQLITE_ERROR_PATTERN = /\bSQLITE_[A-Z_]+\b|UNIQUE constraint failed|FOREIGN KEY constraint failed|NOT NULL constraint failed|CHECK constraint failed|no such table|no such column|has no column|database is locked|database table is locked|database is busy/i;
const NETWORK_RAW_PATTERN = /\b(?:Network request failed|Failed to fetch|Load failed|ERR_NETWORK|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|AbortError)\b/i;
const CONTROL_OR_GARBLED_PATTERN = /[\uFFFD\x00-\x08\x0B\x0C\x0E-\x1F]/;
const RAW_HTTP_PREFIX_PATTERN = /^\s*HTTP\s+[45]\d{2}\s*[:：]/i;
const RAW_RESPONSE_BODY_MARKER = /(?:\r?\n|\s)响应正文\s*[:：]/;
const ENGLISH_ERROR_PREFIX_PATTERN = /^\s*(?:Error|[A-Za-z_][A-Za-z0-9_.]*Error|Request failed|Invalid API response|Unexpected response)\s*[:：]/i;
const CJK_PATTERN = /[\u4E00-\u9FFF]/;

/** 仅从明确的 HTTP 状态位置提取 4xx/5xx，避免把请求 ID 或路径数字误判为状态码。 */
export function extractHttpStatusCode(message: string): number | null {
  for (const pattern of HTTP_STATUS_PATTERNS) {
    const match = message.match(pattern);
    if (match) {
      const code = Number(match[1]);
      if (Number.isInteger(code) && code >= 400 && code <= 599) return code;
    }
  }
  return null;
}

/** 在不重复拼接的前提下，为面向用户的提示附带简洁 HTTP 状态码。 */
export function appendHttpStatusSuffix(message: string, httpStatus?: number | null): string {
  const trimmed = message.trim();
  if (!trimmed || httpStatus == null || !Number.isInteger(httpStatus) || httpStatus < 400 || httpStatus > 599) {
    return trimmed;
  }
  if (new RegExp(`HTTP\\s+${httpStatus}\\b`, 'i').test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}（HTTP ${httpStatus}）`;
}

/** 判断文本是否包含面向普通用户应隐藏的原始代码、协议正文或乱码特征。 */
export function isTechnicalErrorText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (
    HTML_PATTERN.test(trimmed)
    || JSON_OBJECT_PATTERN.test(trimmed)
    || JSON_ARRAY_OBJECT_PATTERN.test(trimmed)
    || JS_RUNTIME_ERROR_PATTERN.test(trimmed)
    || STACK_TRACE_PATTERN.test(trimmed)
    || NATIVE_EXCEPTION_PATTERN.test(trimmed)
    || SQLITE_ERROR_PATTERN.test(trimmed)
    || NETWORK_RAW_PATTERN.test(trimmed)
    || CONTROL_OR_GARBLED_PATTERN.test(trimmed)
    || RAW_HTTP_PREFIX_PATTERN.test(trimmed)
    || RAW_RESPONSE_BODY_MARKER.test(trimmed)
    || ENGLISH_ERROR_PREFIX_PATTERN.test(trimmed)
  ) {
    return true;
  }
  // 不含中文且较长的纯英文错误通常来自第三方 SDK 或服务端原始异常正文。
  if (!CJK_PATTERN.test(trimmed) && trimmed.length > 120) {
    return true;
  }
  // 含超长无空白字符段（如混淆代码、Base64、序列化串）时视为技术乱码。
  if (/(?:^|\s)(?!https?:\/\/)[^\s\u4E00-\u9FFF]{100,}(?=$|\s)/.test(trimmed)) {
    return true;
  }
  return false;
}

function describeTechnicalFallback(rawText: string, httpStatus: number | null, fallback: string): string {
  const lower = rawText.toLowerCase();
  let base: string;

  if (httpStatus === 408 || httpStatus === 504 || /\b(?:timeout|timed\s+out|etimedout)\b/i.test(rawText)) {
    base = '服务器响应超时，请稍后重试。';
  } else if (NETWORK_RAW_PATTERN.test(rawText)) {
    base = '网络连接失败，请检查网络或服务地址后重试。';
  } else if (/sqlite_busy|sqlite_locked|database is locked|database table is locked|database is busy/i.test(rawText)) {
    base = '本地数据正忙，请稍后重试。';
  } else if (SQLITE_ERROR_PATTERN.test(rawText)) {
    base = '本地数据读取或保存失败，请稍后重试。';
  } else if (httpStatus === 401) {
    base = '认证失败，请检查 API Key 或凭据配置。';
  } else if (httpStatus === 402 || lower.includes('insufficient_quota') || lower.includes('insufficient balance') || lower.includes('exceeded your current quota')) {
    base = '账户余额或 API 配额不足，请检查账户余额或更换可用凭据。';
  } else if (httpStatus === 403) {
    base = '没有权限访问该服务，请检查账户权限。';
  } else if (httpStatus === 404) {
    base = '服务地址或目标资源未找到，请检查配置。';
  } else if (httpStatus === 429) {
    base = '服务当前繁忙或触发了限流，请稍后再试。';
  } else if (httpStatus != null && httpStatus >= 500) {
    base = '服务端暂时不可用，请稍后再试。';
  } else if (httpStatus != null && httpStatus >= 400) {
    base = '服务拒绝了本次请求，请检查配置后重试。';
  } else {
    base = fallback;
  }

  return appendHttpStatusSuffix(base, httpStatus);
}

/**
 * 将任意异常或报错文本清洗为适合向用户直接展示的简洁中文提示。
 * - 正常中文业务文案原样返回；
 * - 混有前缀与技术正文（如“读取失败：TypeError: ...”或“分类提示\nHTTP 429: {...}”）时保留干净前缀并隐藏技术细节；
 * - 纯技术错误或乱码替换为对应类别的友好中文，并附带可识别的 HTTP 状态码。
 */
export function sanitizeUserFacingErrorMessage(
  error: unknown,
  fallback: string = DEFAULT_FALLBACK,
): string {
  const raw = error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : '';
  const trimmed = raw.trim();
  if (!trimmed) return fallback;

  if (!isTechnicalErrorText(trimmed)) {
    return raw;
  }

  const httpStatus = extractHttpStatusCode(trimmed);

  // 处理多行混合文案：如“友好提示\nHTTP 429: {...}”或“语音合成失败\n响应正文：\n<html>...”
  const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length > 1) {
    const cleanHeadLines: string[] = [];
    for (const line of lines) {
      if (RAW_RESPONSE_BODY_MARKER.test(`\n${line}`) || isTechnicalErrorText(line)) break;
      if (CJK_PATTERN.test(line)) cleanHeadLines.push(line);
      else break;
    }
    if (cleanHeadLines.length > 0) {
      return appendHttpStatusSuffix(cleanHeadLines.join('\n'), httpStatus);
    }
  }

  // 处理单行中文业务前缀 + 技术细节：如“生图失败：HTTP 429: {...}”或“加载失败：TypeError: ...”
  const prefixMatch = trimmed.match(/^([^\r\n:：]{2,40}?)[:：]\s*([\s\S]+)$/);
  if (prefixMatch) {
    const prefix = prefixMatch[1].trim();
    const rest = prefixMatch[2].trim();
    if (CJK_PATTERN.test(prefix) && !isTechnicalErrorText(prefix) && isTechnicalErrorText(rest)) {
      const sanitizedRest = describeTechnicalFallback(rest, httpStatus, fallback);
      return `${prefix}：${sanitizedRest}`;
    }
  }

  return describeTechnicalFallback(trimmed, httpStatus, fallback);
}
