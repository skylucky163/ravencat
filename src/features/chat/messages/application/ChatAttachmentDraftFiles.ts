/** 输入草稿与失败乐观气泡共同持有发送源；最后一个真实消费者退出时才释放文件。 */
import type { PreparedMediaAssetSource } from '@features/media';
import type { ChatAttachment } from '../domain/ChatAttachment';

interface DraftFile {
  uri: string;
  holders: number;
  source?: PreparedMediaAssetSource;
  dispose: () => Promise<unknown>;
}
const draftFiles = new Map<string, DraftFile>();

function release(files: readonly DraftFile[]): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const file of files) {
      file.holders -= 1;
      if (file.holders > 0) continue;
      draftFiles.delete(file.uri);
      void file.dispose().catch((error) => {
        console.warn('[ChatAttachmentDraftFiles] 发送源释放失败：', error);
      });
    }
  };
}

/** 只登记本次 picker 准备的源文件；历史 committed legacy 文件不属于草稿回收范围。 */
export function ownChatAttachmentDraftFile(uri: string, owner: PreparedMediaAssetSource | (() => Promise<unknown>)): () => void {
  const file: DraftFile = typeof owner === 'function'
    ? { uri, holders: 1, dispose: owner }
    : { uri, holders: 1, source: owner, dispose: () => owner.release() };
  draftFiles.set(uri, file);
  return release([file]);
}

/** 重发从消息快照还原附件，只凭仍被持有的本地地址找回准备结果，不把文件句柄写入消息。 */
export function getChatImageDraftSource(uri: string) {
  return draftFiles.get(uri)?.source;
}

export function retainChatAttachmentDraftFiles(attachments: readonly ChatAttachment[]): () => void {
  const files: DraftFile[] = [];
  for (const attachment of attachments) {
    if (!attachment.localUri) continue;
    const file = draftFiles.get(attachment.localUri);
    if (!file) continue;
    file.holders += 1;
    files.push(file);
  }
  return release(files);
}
