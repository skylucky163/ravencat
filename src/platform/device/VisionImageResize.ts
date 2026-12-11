import { throwIfAbortSignalAborted } from '@shared/runtime/abortSignal';
import { nativeVisionImage } from '../../../modules/vision-image';
import { ImageFileReadError } from './InspectLocalImage';

export interface VisionImageResizeCommand {
  dataUrl: string;
  maxEdge: number;
  maxPixels: number;
}

export interface ResizedVisionImage {
  dataUrl: string;
  width: number;
  height: number;
  byteSize: number;
}

const DATA_URL_PREFIX = /^data:image\/(jpeg|png);base64,/;

/**
 * 请求用图缩小的设备执行口：大图在原生解码阶段按采样率控制内存，EXIF 方向烘进像素。
 * 输入输出都是 data URL，不产生需要清理的临时副本；取消在原生调用前后生效，迟到的结果直接丢弃。
 */
export async function resizeVisionImageDataUrl(command: VisionImageResizeCommand, signal?: AbortSignal): Promise<ResizedVisionImage> {
  throwIfAbortSignalAborted(signal);
  const format = DATA_URL_PREFIX.exec(command.dataUrl)?.[1];
  if (format !== 'jpeg' && format !== 'png') {
    throw new ImageFileReadError('待缩放图片不是可处理的本地 JPEG／PNG 数据');
  }
  try {
    const result = await nativeVisionImage.resizeForVision(
      command.dataUrl.slice(`data:image/${format};base64,`.length), format, command.maxEdge, command.maxPixels);
    throwIfAbortSignalAborted(signal);
    return { dataUrl: `data:image/${format};base64,${result.base64}`,
      width: result.width, height: result.height, byteSize: result.byteSize };
  } catch (error) {
    throwIfAbortSignalAborted(signal);
    if (error instanceof ImageFileReadError) throw error;
    throw new ImageFileReadError('图片缩放失败，请重新发送这张图片', { cause: error });
  }
}
