/** 定义聊天附件及其草稿、解析状态和 AI 处理元数据的领域契约。 */
export type ChatAttachmentType = 'image' | 'file';

/** 长粘贴转 TXT 的触发阈值上限（字符数），与文件字节上限相互独立。 */
export const CHAT_LONG_PASTE_THRESHOLD_MAX = 50_000;
export const CHAT_FILE_PAGE_SIZE = 4_000;

/** 零分配计算字符串的 UTF-8 字节数；不依赖运行环境是否提供 TextEncoder。 */
export function measureUtf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** 线性扫描判断字符串的 Unicode 码点数是否超过上限，避免大文本 Array.from 全量分配。 */
export function exceedsUnicodeCodePoints(text: string, maxCodePoints: number): boolean {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
    }
    count += 1;
    if (count > maxCodePoints) return true;
  }
  return false;
}

/** 按 Unicode 码点偏移分页切片，避免为 15 MB 文本构造百万级临时字符数组。 */
export function sliceUnicodeCodePoints(
  text: string,
  offset: number,
  limit: number,
): { text: string; nextOffset: number | null } {
  const safeOffset = Math.max(0, offset);
  const endCodePoint = safeOffset + limit;
  let cpIndex = 0;
  let startUnit = text.length;
  let endUnit = text.length;
  let hasMore = false;
  for (let i = 0; i < text.length; ) {
    if (cpIndex === safeOffset) startUnit = i;
    if (cpIndex === endCodePoint) {
      endUnit = i;
      hasMore = true;
      break;
    }
    const code = text.charCodeAt(i);
    const step = code >= 0xd800 && code <= 0xdbff && i + 1 < text.length
      && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff
      ? 2
      : 1;
    i += step;
    cpIndex += 1;
  }
  return {
    text: startUnit < endUnit ? text.slice(startUnit, endUnit) : '',
    nextOffset: hasMore ? endCodePoint : null,
  };
}

export function formatChatFileReference(messageId: number, attachment: Pick<ChatAttachment, 'id' | 'fileName'>): string {
  return `文件：${attachment.fileName}；messageId=${messageId}；attachmentId=${attachment.id}`;
}

/** 新上传文档与收藏文件分类共用 TXT/MD 的业务类型定义；历史预览独立保留旧类型。 */
export function isChatTextDocumentFileName(fileName: string): boolean {
  return /\.(txt|md)$/i.test(fileName);
}

const CHAT_ATTACHMENT_SOURCES = [
  'gallery', 'camera', 'document', 'clipboard', 'media_library', 'screen_capture',
] as const;

export type ChatAttachmentSource = typeof CHAT_ATTACHMENT_SOURCES[number];

export function isChatAttachmentSource(value: unknown): value is ChatAttachmentSource {
  return CHAT_ATTACHMENT_SOURCES.some(source => source === value);
}

export type AttachmentDraftStatus =
  | 'preparing'
  | 'persisting'
  | 'parsing'
  | 'ready'
  | 'failed';

export type AttachmentParseStatus =
  | 'pending'
  | 'parsing'
  | 'success'
  | 'failed'
  | 'skipped';

interface ChatAttachmentFields {
  id: string;
  type: ChatAttachmentType;
  source: ChatAttachmentSource;
  fileName: string;
  mimeType?: string | null;
  fileSize?: number | null;
  width?: number | null;
  height?: number | null;
  parseStatus?: AttachmentParseStatus;
  parsedText?: string | null;
  parseError?: string | null;
  parserName?: string | null;
  previewText?: string | null;
}

/**
 * M3a 迁移前仍由 Chat 自己持有的 legacy URI 引用。
 *
 * 这个分支只服务于 M4a 切换前的历史读路径和旧写入路径；一旦附件变成
 * MediaAsset 引用，就不能再把 localUri/thumbnailUri 留在同一个对象里。
 */
export interface LegacyChatAttachment extends ChatAttachmentFields {
  localUri: string;
  thumbnailUri?: string | null;
  mediaAssetId?: never;
  thumbnailMediaAssetId?: never;
  unavailable?: never;
}

/** 已迁移的 Chat 附件引用；媒体字节由 MediaAsset backing/resolver 所有。 */
export interface MediaAssetChatAttachment extends ChatAttachmentFields {
  mediaAssetId: string;
  thumbnailMediaAssetId?: string | null;
  localUri?: never;
  thumbnailUri?: never;
  unavailable?: never;
}

/** 外部历史记录保留附件身份和文件名，即使源端已无法提供字节。 */
export interface UnavailableChatAttachment extends ChatAttachmentFields {
  unavailable: true;
  localUri?: never;
  thumbnailUri?: never;
  mediaAssetId?: never;
  thumbnailMediaAssetId?: never;
}

export type StoredChatAttachment = MediaAssetChatAttachment | UnavailableChatAttachment;
export type ChatAttachment = LegacyChatAttachment | StoredChatAttachment;

/** 引用、转发等快照只保留文件引用与预览，避免把大段正文复制进新的 metadata_json。 */
export function withoutAttachmentParsedText(attachment: ChatAttachment): ChatAttachment {
  const copy = { ...attachment };
  delete copy.parsedText;
  return copy;
}

export interface ChatMessageAttachmentAIPolicy {
  sentToModel: boolean;
  usedVision?: boolean;
  degradedReason?:
    | 'vision_unsupported'
    | 'parse_pending'
    | 'parse_failed'
    | 'unsupported_file'
    | 'empty_image_without_vision';
  degradedPrompt?: string | null;
}

export type ChatMessageHelperKind =
  | 'helper_join'
  | 'helper_leave'
  | 'helper_reply'
  | 'primary_reply'
  | 'helper_request';

export interface ChatMessageHelperMetadata {
  kind: ChatMessageHelperKind;
  actorAIId?: string | null;
  actorAgentId?: string | null;
  primaryAIId?: string | null;
  helperAIId?: string | null;
  helperEpisodeId?: string | null;
  helperTurnCount?: number | null;
  anchorImageMessageId?: number | null;
}

export interface ChatMessageAttachmentMetadata {
  kind: 'text' | 'image' | 'file' | 'mixed';
  attachments?: ChatAttachment[];
  aiPolicy?: ChatMessageAttachmentAIPolicy;
  helper?: ChatMessageHelperMetadata | null;
}

export interface AttachmentDraftItem {
  id: string;
  type: ChatAttachmentType;
  source: ChatAttachmentSource;
  originalUri?: string;
  localUri?: string | null;
  fileName: string;
  mimeType?: string | null;
  fileSize?: number | null;
  width?: number | null;
  height?: number | null;
  thumbnailUri?: string | null;
  status: AttachmentDraftStatus;
  parsedText?: string | null;
  parseStatus?: AttachmentParseStatus;
  parseError?: string | null;
  parserName?: string | null;
  previewText?: string | null;
  errorMessage?: string | null;
}

export function createAttachmentDraftId(prefix = 'att'): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}
