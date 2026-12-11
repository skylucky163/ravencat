import { throwIfAbortSignalAborted } from '@shared/runtime/abortSignal';
import { createRuntimeSlot } from '@shared/runtime/RuntimeSlot';
import type { ChatMessage, ImageContentPart } from './types';

/** 单次请求里整份图片的预算；只表达已确认过的接口规则。 */
export interface VisionRequestImageLimits {
  maxEdge: number;
  maxPixels: number;
}

const DEEPSEEK_MAX_EDGE = 8192;
const DEEPSEEK_MANY_IMAGE_MAX_EDGE = 4096;
const DEEPSEEK_MANY_IMAGE_COUNT = 15;
// DeepSeek 推理前会把大图缩到约 1300 × 1300 的像素总量。必须重编码时直接按此量级缩小。
const DEEPSEEK_TARGET_PIXELS = 1300 ** 2;

/**
 * 按实际接收接口返回图片限制；中转与未知接口不套用任何供应商规则。
 * imageCount 是整份请求的图片数：当前附图、历史附图与工具续轮附图都计入，外链也计入。
 * 规格见 https://api-docs.deepseek.com/guides/vision/#limits
 */
export function visionRequestImageLimits(hostname: string, imageCount: number): VisionRequestImageLimits | null {
  if (hostname !== 'api.deepseek.com') return null;
  return {
    maxEdge: imageCount >= DEEPSEEK_MANY_IMAGE_COUNT ? DEEPSEEK_MANY_IMAGE_MAX_EDGE : DEEPSEEK_MAX_EDGE,
    maxPixels: DEEPSEEK_TARGET_PIXELS,
  };
}

export function countRequestImages(messages: ChatMessage[]): number {
  return messages.reduce((count, message) => count + (Array.isArray(message.content)
    ? message.content.filter((part) => part.type === 'image_url').length
    : 0), 0);
}

export interface VisionImageResizeCommand {
  dataUrl: string;
  maxEdge: number;
  maxPixels: number;
}

export interface ResizedVisionRequestImage {
  dataUrl: string;
  width: number;
  height: number;
  byteSize: number;
}

/** 设备执行的缩放能力由 Host 装配；请求层只决定哪张图需要缩、缩到什么预算。 */
export type VisionRequestImageResizer = (command: VisionImageResizeCommand, signal?: AbortSignal) => Promise<ResizedVisionRequestImage>;

const resizerSlot = createRuntimeSlot<VisionRequestImageResizer>('视觉请求图片缩放');
export const configureVisionRequestImageResizer = (resizer: VisionRequestImageResizer): void => resizerSlot.configure(resizer);

function imagePartsOf(message: ChatMessage): ImageContentPart[] {
  return Array.isArray(message.content)
    ? message.content.filter((part): part is ImageContentPart => part.type === 'image_url')
    : [];
}

/**
 * 只对文件边界确认超限的内联图生成等比缩小的请求副本；原消息与未超限图保持原引用。
 * 尺寸裁决信任随图传递的元数据，不再解析 Base64 文件头；缩放执行走统一的设备能力。
 */
export async function prepareVisionRequestImages(
  messages: ChatMessage[],
  limits: VisionRequestImageLimits,
  signal?: AbortSignal,
): Promise<ChatMessage[]> {
  throwIfAbortSignalAborted(signal);
  const resize = resizerSlot.get();
  const resizedUrls = new Map<string, string>();
  for (const message of messages) {
    for (const part of imagePartsOf(message)) {
      const metadata = part.sourceMetadata;
      const url = part.image_url.url;
      // 外链由服务端读取；没有文件边界元数据的内联图不在请求层猜测尺寸。
      if (!metadata || !url.startsWith('data:image/') || resizedUrls.has(url)) continue;
      if (Math.max(metadata.width, metadata.height) <= limits.maxEdge) continue;
      throwIfAbortSignalAborted(signal);
      try {
        resizedUrls.set(url, (await resize({ dataUrl: url, maxEdge: limits.maxEdge, maxPixels: limits.maxPixels }, signal)).dataUrl);
      } catch (error) {
        throwIfAbortSignalAborted(signal);
        throw new Error('图片缩放失败，请重新发送这张图片', { cause: error });
      }
    }
  }
  throwIfAbortSignalAborted(signal);
  if (!resizedUrls.size) return messages;
  return messages.map((message) => !Array.isArray(message.content) ? message : {
    ...message,
    content: message.content.map((part) => {
      if (part.type !== 'image_url') return part;
      const resized = resizedUrls.get(part.image_url.url);
      return resized === undefined ? part : { ...part, image_url: { ...part.image_url, url: resized } };
    }),
  });
}

/** 文件边界元数据只服务请求组装；出站报文不得携带内部字段。 */
export function stripVisionImageSourceMetadata(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((chatMessage) => {
    if (!Array.isArray(chatMessage.content)) return chatMessage;
    let changed = false;
    const content = chatMessage.content.map((part) => {
      if (part.type !== 'image_url' || !part.sourceMetadata) return part;
      changed = true;
      const { sourceMetadata: _internal, ...wirePart } = part;
      return wirePart;
    });
    return changed ? { ...chatMessage, content } : chatMessage;
  });
}
