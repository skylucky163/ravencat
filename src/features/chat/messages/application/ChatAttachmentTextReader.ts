/** 文件正文统一从持久化文件读取；仅当文件不可读时回退旧消息 metadata 中残留的 parsedText。 */
import { persistentMediaStore } from '@platform/device';
import type { ChatAttachment } from '../domain/ChatAttachment';
import { resolveChatAttachmentPrimaryUri } from './ResolveChatAttachmentMedia';

export async function readChatAttachmentText(attachment: ChatAttachment): Promise<string | null> {
  if (attachment.type !== 'file') return null;
  if (attachment.unavailable !== true) {
    try {
      const uri = await resolveChatAttachmentPrimaryUri(attachment);
      return await persistentMediaStore.readAsText(uri);
    } catch {
      // 历史消息文件可能已被清理；回退历史 parsedText 快照。
    }
  }
  return typeof attachment.parsedText === 'string' ? attachment.parsedText : null;
}
