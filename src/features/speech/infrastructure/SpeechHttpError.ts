/** HTTP 边界一次读取错误正文；原始响应脱敏后仅记日志，面向用户只暴露干净中文与 HTTP 状态码。 */
import { getErrorDisplayInfo, redactAIErrorMessage } from '@platform/ai';

export async function readSpeechHttpError(response: Response, provider: string, apiKey: string): Promise<Error> {
  const responseBody = await response.text();
  const rawDetail = redactAIErrorMessage(
    `${provider} HTTP ${response.status}${response.statusText ? `: ${response.statusText}` : ''}${responseBody ? `\n${responseBody}` : ''}`,
    apiKey,
  );
  // 保留脱敏后的服务端响应在日志中便于排错，不直接向用户界面拼接原始 JSON 或 HTML 正文。
  console.warn('[SpeechHttpError]', rawDetail);
  const display = getErrorDisplayInfo(rawDetail, { httpStatus: response.status });
  return new Error(`${provider}请求失败：${display.message}`);
}
