/** 管理聊天图片和文件附件的选择、持久化、解析与草稿状态。 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ownChatAttachmentDraftFile, retainChatAttachmentDraftFiles } from '../../../messages/application/ChatAttachmentDraftFiles';
import { prepareChatImageDraft } from '../../../messages/application/PrepareChatAttachments';

import {
  attachmentParser,
  assertChatAttachmentFileSupported,
} from '../../../messages/application/AttachmentParser';
import type {
  AttachmentDraftItem,
  ChatAttachment,
  ChatAttachmentSource,
} from '@features/chat/messages/domain';
import { createAttachmentDraftId, measureUtf8ByteLength } from '@features/chat/messages/domain';
import {
  PERSISTENT_MEDIA_CATEGORY,
  captureChatPhotoFromDevice,
  deletePersistentMediaIfExists,
  persistDeviceMedia,
  pickChatDocumentFromDevice,
  pickChatImagesFromDevice,
  writeChatTextDraft,
} from '@platform/device/DeviceMediaService';

function buildReadyAttachment(draft: AttachmentDraftItem): ChatAttachment | null {
  if (draft.status !== 'ready' || !draft.localUri) {
    return null;
  }

  return {
    id: draft.id,
    type: draft.type,
    source: draft.source,
    localUri: draft.localUri,
    fileName: draft.fileName,
    mimeType: draft.mimeType,
    fileSize: draft.fileSize,
    width: draft.width,
    height: draft.height,
    thumbnailUri: draft.thumbnailUri,
    parseStatus: draft.parseStatus,
    parsedText: draft.parsedText,
    parseError: draft.parseError,
    parserName: draft.parserName,
    previewText: draft.previewText,
  };
}

type AttachmentDraftSource = {
  source: ChatAttachmentSource;
  fileName: string;
  mimeType?: string | null;
  fileSize?: number | null;
  width?: number | null;
  height?: number | null;
} & ({ type: 'image'; originalUri: string; text?: never } | { type: 'file'; originalUri?: string; text?: string });

function buildInitialDraft(params: AttachmentDraftSource, id: string): AttachmentDraftItem {
  return {
    id,
    type: params.type,
    source: params.source,
    originalUri: params.originalUri,
    localUri: null,
    fileName: params.fileName,
    mimeType: params.mimeType ?? null,
    fileSize: params.fileSize ?? (params.text !== undefined ? measureUtf8ByteLength(params.text) : null),
    width: params.width ?? null,
    height: params.height ?? null,
    thumbnailUri: null,
    status: 'preparing',
    parseStatus: params.type === 'file' ? 'pending' : 'skipped',
    parsedText: null,
    parseError: null,
    parserName: null,
    previewText: null,
    errorMessage: null,
  };
}

const MAX_CHAT_IMAGE_SELECTION = 9;

export function useAttachmentDraft(sessionId: string | undefined) {
  const draftRef = useRef<AttachmentDraftItem[]>([]);
  const [draftAttachments, setDraftAttachments] = useState(draftRef.current);
  const previousSessionId = useRef(sessionId);
  const operationIdRef = useRef(0);
  const pickerRequestIdRef = useRef(0);
  const draftLeases = useRef(new Map<string, () => void>());

  const releaseDraft = useCallback((draft: AttachmentDraftItem | null) => {
    if (!draft?.localUri) return;
    draftLeases.current.get(draft.localUri)?.();
    draftLeases.current.delete(draft.localUri);
  }, []);

  const releaseSessionDraft = useCallback(() => {
    pickerRequestIdRef.current += 1;
    operationIdRef.current += 1;
    draftRef.current.forEach(releaseDraft);
    draftRef.current = [];
  }, [releaseDraft]);

  useLayoutEffect(() => {
    if (previousSessionId.current === sessionId) return;
    previousSessionId.current = sessionId;
    releaseSessionDraft();
    setDraftAttachments(draftRef.current);
  }, [sessionId, releaseSessionDraft]);

  // 路由失焦冻结会暂停布局 effect；草稿只在换会话或卸载时释放。
  useEffect(() => releaseSessionDraft, [releaseSessionDraft]);

  const removeAttachment = useCallback((id: string) => {
    releaseDraft(draftRef.current.find((draft) => draft.id === id) ?? null);
    draftRef.current = draftRef.current.filter((draft) => draft.id !== id);
    setDraftAttachments(draftRef.current);
  }, [releaseDraft]);

  const setDraftIfLatest = useCallback((operationId: number, updater: AttachmentDraftItem) => {
    // 单张移除不取消同批其他图片；晚到的文件仍由原草稿负责释放。
    if (operationIdRef.current !== operationId || !draftRef.current.some((draft) => draft.id === updater.id)) {
      releaseDraft(updater);
      return;
    }
    draftRef.current = draftRef.current.map((draft) => draft.id === updater.id ? updater : draft);
    setDraftAttachments(draftRef.current);
  }, [releaseDraft]);

  const prepareAttachments = useCallback(async (items: AttachmentDraftSource[], append = false) => {
    for (const params of items) {
      if (params.type === 'file') {
        assertChatAttachmentFileSupported({
          fileName: params.fileName,
        });
      }
    }
    if (!append) {
      operationIdRef.current += 1;
      draftRef.current.forEach(releaseDraft);
    }
    const operationId = operationIdRef.current;
    const drafts = items.map((source) => ({
      source,
      initialDraft: buildInitialDraft(source, createAttachmentDraftId(source.type === 'image' ? 'img' : 'file')),
    }));
    const initialDrafts = drafts.map(({ initialDraft }) => initialDraft);
    draftRef.current = append ? [...draftRef.current, ...initialDrafts] : initialDrafts;
    setDraftAttachments(draftRef.current);

    // 按选择顺序逐张计算哈希，避免多张原图同时进入内存。移除后不再启动尚未开始的复制。
    let failure: unknown;
    for (const { source, initialDraft } of drafts) {
      if (operationIdRef.current !== operationId) break;
      if (!draftRef.current.some((draft) => draft.id === initialDraft.id)) continue;
      let persistedUri: string | null = null;

      try {
        setDraftIfLatest(operationId, {
          ...initialDraft,
          status: 'persisting',
        });

        if (source.type === 'image') {
          const prepared = await prepareChatImageDraft(source, source.originalUri);
          const { localUri } = prepared;
          draftLeases.current.set(localUri, ownChatAttachmentDraftFile(localUri, prepared));
          setDraftIfLatest(operationId, {
            ...initialDraft,
            localUri,
            thumbnailUri: localUri,
            status: 'ready',
          });
          continue;
        }

        let localUri: string;
        if (source.originalUri === undefined) {
          localUri = await writeChatTextDraft(initialDraft.id, source.text ?? '');
        } else {
          try {
            localUri = await persistDeviceMedia({
              sourceUri: source.originalUri,
              category: PERSISTENT_MEDIA_CATEGORY.chatFile,
              entityId: initialDraft.id,
              originalFileName: source.fileName,
              mimeType: source.mimeType,
            });
          } finally {
            // 原生超长粘贴先落盘到缓存临时文件；复制进持久目录后立即清理临时副本。
            if (source.source === 'clipboard') await deletePersistentMediaIfExists(source.originalUri);
          }
        }
        persistedUri = localUri;
        draftLeases.current.set(localUri, ownChatAttachmentDraftFile(localUri, () => deletePersistentMediaIfExists(localUri)));
        if (operationIdRef.current !== operationId || !draftRef.current.some((draft) => draft.id === initialDraft.id)) {
          releaseDraft({ ...initialDraft, localUri });
          continue;
        }

        setDraftIfLatest(operationId, {
          ...initialDraft,
          localUri,
          status: 'parsing',
          parseStatus: 'parsing',
        });

        const parseResult = await attachmentParser.parseFile({
          localUri,
          fileName: source.fileName,
          mimeType: source.mimeType,
        });

        if (parseResult.parseStatus !== 'success') {
          throw new Error(
            parseResult.parseError
              ? `文件解析失败，无法发送：${parseResult.parseError}`
              : '文件无法解析，无法发送'
          );
        }

        setDraftIfLatest(operationId, {
          ...initialDraft,
          localUri,
          status: 'ready',
          parseStatus: parseResult.parseStatus,
          parsedText: parseResult.parsedText,
          parseError: parseResult.parseError,
          parserName: parseResult.parserName,
          previewText: parseResult.previewText,
        });
      } catch (error) {
        releaseDraft({ ...initialDraft, localUri: persistedUri });
        if (operationIdRef.current !== operationId || !draftRef.current.some((draft) => draft.id === initialDraft.id)) {
          continue;
        }
        failure ??= error;
        const message = error instanceof Error ? error.message : '附件处理失败';

        if (source.type === 'file') {
          removeAttachment(initialDraft.id);
          continue;
        }

        setDraftIfLatest(operationId, {
          ...initialDraft,
          status: 'failed',
          parseStatus: 'skipped',
          errorMessage: message,
          parseError: null,
        });
      }
    }
    if (failure) throw failure;
  }, [releaseDraft, removeAttachment, setDraftIfLatest]);

  const pickAndPrepare = useCallback(async (pick: () => Promise<AttachmentDraftSource[] | null>) => {
    // 打开新选择器只接管等待中的选择；取消时原草稿和已经开始的复制仍可完成。
    const requestId = ++pickerRequestIdRef.current;
    try {
      const items = await pick();
      if (requestId !== pickerRequestIdRef.current || !items) return false;
      await prepareAttachments(items);
      return requestId === pickerRequestIdRef.current;
    } catch (error) {
      if (requestId === pickerRequestIdRef.current) throw error;
      return false;
    }
  }, [prepareAttachments]);

  const selectImageAttachment = useCallback(() => pickAndPrepare(async () => {
    const images = await pickChatImagesFromDevice(MAX_CHAT_IMAGE_SELECTION);
    return images?.map((image) => ({
      type: 'image',
      source: image.source,
      originalUri: image.uri,
      fileName: image.fileName,
      mimeType: image.mimeType,
      fileSize: image.fileSize,
      width: image.width,
      height: image.height,
    })) ?? null;
  }), [pickAndPrepare]);

  const capturePhotoAttachment = useCallback(() => pickAndPrepare(async () => {
    const photo = await captureChatPhotoFromDevice();
    return photo && [{
      type: 'image',
      source: photo.source,
      originalUri: photo.uri,
      fileName: photo.fileName,
      mimeType: photo.mimeType,
      fileSize: photo.fileSize,
      width: photo.width,
      height: photo.height,
    }];
  }), [pickAndPrepare]);

  const selectDocumentAttachment = useCallback(() => pickAndPrepare(async () => {
    const document = await pickChatDocumentFromDevice();
    return document && [{
      type: document.type,
      source: document.source,
      originalUri: document.uri,
      fileName: document.fileName,
      mimeType: document.mimeType,
      fileSize: document.fileSize,
    }];
  }), [pickAndPrepare]);

  const attachPastedText = useCallback((text: string) => prepareAttachments([{
    type: 'file',
    source: 'clipboard',
    fileName: '粘贴文本.txt',
    mimeType: 'text/plain',
    text,
  }], true), [prepareAttachments]);

  const attachPastedTextFile = useCallback((fileUri: string, byteSize: number) => prepareAttachments([{
    type: 'file',
    source: 'clipboard',
    originalUri: fileUri,
    fileName: '粘贴文本.txt',
    mimeType: 'text/plain',
    fileSize: byteSize,
  }], true), [prepareAttachments]);

  const readyAttachments = useMemo(() => {
    return draftAttachments.map(buildReadyAttachment).filter((attachment): attachment is ChatAttachment => attachment !== null);
  }, [draftAttachments]);

  /** 调用方在气泡接管或群聊提交成功时消费草稿；发送期间独立持有源文件。 */
  const withAttachmentSubmission = useCallback(async <T,>(
    submit: (attachments: ChatAttachment[], consumeDraft: () => void) => Promise<T>,
  ): Promise<T> => {
    const draft = draftRef.current;
    const attachments = draft.map(buildReadyAttachment).filter((attachment): attachment is ChatAttachment => attachment !== null);
    const releaseSubmission = retainChatAttachmentDraftFiles(attachments);
    const consumeDraft = () => {
      // 只消费本次提交捕获的草稿，发送期间新粘贴或新选择的附件继续保留。
      const consumedIds = new Set(attachments.map(({ id }) => id));
      const remaining = draftRef.current.filter((item) => !consumedIds.has(item.id));
      if (remaining.length === draftRef.current.length) return;
      draftRef.current.filter((item) => consumedIds.has(item.id)).forEach(releaseDraft);
      draftRef.current = remaining;
      setDraftAttachments(remaining);
    };
    try {
      return await submit(attachments, consumeDraft);
    } finally {
      releaseSubmission();
    }
  }, [releaseDraft]);

  return {
    draftAttachments,
    readyAttachments,
    withAttachmentSubmission,
    isPreparingAttachment: draftAttachments.some((draft) =>
      draft.status === 'preparing' || draft.status === 'persisting' || draft.status === 'parsing'),
    selectImageAttachment,
    capturePhotoAttachment,
    selectDocumentAttachment,
    attachPastedText,
    attachPastedTextFile,
    removeAttachment,
  };
}

export default useAttachmentDraft;
