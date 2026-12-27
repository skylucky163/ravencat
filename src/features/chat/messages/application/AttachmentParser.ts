/** 新上传文件必须完整校验编码与 15 MB 字节上限；正文留在持久化文件中按需读取，metadata 只存摘要。 */
import { MAX_CHAT_FILE_SIZE, persistentMediaStore } from '@platform/device';
import { isChatTextDocumentFileName, measureUtf8ByteLength } from '../domain/ChatAttachment';

const MAX_PREVIEW_LENGTH = 240;
const MAX_PREVIEW_SCAN_SLICE = 2_048;
// 导入的 HTML 走纯文字预览，保留源码，不在应用内执行。
const PREVIEWABLE_TEXT_FILE_EXTENSIONS = new Set(['txt', 'md', 'json', 'csv', 'html', 'htm']);
const SUPPORTED_TEXT_FILE_LABEL = 'TXT 和 MD';

export interface ParseAttachmentResult {
  parseStatus: 'success' | 'failed' | 'skipped';
  parsedText: string | null;
  previewText: string | null;
  parserName: string | null;
  parseError: string | null;
}

export interface AttachmentParserService {
  parseFile(input: {
    localUri: string;
    fileName: string;
    mimeType?: string | null;
  }): Promise<ParseAttachmentResult>;
}

export function isChatAttachmentFileSupported(input: {
  fileName: string;
}): boolean {
  return isChatTextDocumentFileName(input.fileName);
}

export function assertChatAttachmentFileSupported(input: {
  fileName: string;
}): void {
  if (!isChatAttachmentFileSupported(input)) {
    throw new Error(`此文件无法解析，无法发送。当前支持 ${SUPPORTED_TEXT_FILE_LABEL} 文件`);
  }
}

/** 已发送文件仍可查看，不因新上传策略收紧而丢失历史预览能力。 */
export function isChatAttachmentFilePreviewable(input: { fileName: string }): boolean {
  return PREVIEWABLE_TEXT_FILE_EXTENSIONS.has(getExtension(input.fileName));
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength)}…`;
}

function getExtension(fileName: string): string {
  const match = String(fileName || '').toLowerCase().match(/\.([a-z0-9]{1,8})$/);
  return match?.[1] || '';
}

/** 仅扫描正文前缀提取摘要，避免为 15 MB 文件做整串正则替换。 */
function extractPreviewText(rawText: string): string {
  let firstNonWhitespace = 0;
  while (firstNonWhitespace < rawText.length && /\s/.test(rawText[firstNonWhitespace])) {
    firstNonWhitespace += 1;
  }
  if (firstNonWhitespace >= rawText.length) return '';
  const slice = rawText.slice(firstNonWhitespace, firstNonWhitespace + MAX_PREVIEW_SCAN_SLICE);
  const collapsed = slice.replace(/\r\n/g, '\n').trim().replace(/\n+/g, ' ');
  const hasRemainder = firstNonWhitespace + MAX_PREVIEW_SCAN_SLICE < rawText.length;
  if (collapsed.length <= MAX_PREVIEW_LENGTH && hasRemainder) {
    return `${collapsed}…`;
  }
  return truncateText(collapsed, MAX_PREVIEW_LENGTH);
}

class AttachmentParser implements AttachmentParserService {
  async parseFile(input: {
    localUri: string;
    fileName: string;
    mimeType?: string | null;
  }): Promise<ParseAttachmentResult> {
    const extension = getExtension(input.fileName);
    const parserName = extension || input.mimeType || 'unknown';

    // 选择边界已确认 TXT/MD；这里只负责校验 15 MB 字节上限、无 NUL 字节并提取预览摘要。
    try {
      const info = typeof persistentMediaStore.getInfo === 'function'
        ? await persistentMediaStore.getInfo(input.localUri)
        : null;
      if (info?.size != null && info.size > MAX_CHAT_FILE_SIZE) {
        throw new Error('文件不能超过 15MB');
      }
      const rawText = await persistentMediaStore.readAsText(input.localUri);
      if (rawText.includes('\u0000')) throw new Error('文件包含无法读取的内容，请使用 UTF-8 编码的 TXT/MD 文件');
      if (info?.size == null && measureUtf8ByteLength(rawText) > MAX_CHAT_FILE_SIZE) {
        throw new Error('文件不能超过 15MB');
      }
      return {
        parseStatus: 'success',
        parsedText: null,
        previewText: extractPreviewText(rawText),
        parserName,
        parseError: null,
      };
    } catch (error) {
      return {
        parseStatus: 'failed',
        parsedText: null,
        previewText: null,
        parserName,
        parseError: error instanceof Error ? error.message : '文件解析失败',
      };
    }
  }
}

export const attachmentParser = new AttachmentParser();
