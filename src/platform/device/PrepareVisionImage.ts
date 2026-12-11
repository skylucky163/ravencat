import { File } from 'expo-file-system';
import { nativeVisionImage } from '../../../modules/vision-image';
import { ImageFileReadError, inspectLocalImage, readLocalImageAsBase64, type LocalImageInspection } from './InspectLocalImage';

/** 单次读取结果：元数据对应实际待发送图片；isAnimated 描述原始文件，供模型上下文说明单帧语义。 */
export interface VisionImageReadResult {
  base64: string;
  mimeType: string;
  width: number;
  height: number;
  byteSize: number;
  isAnimated: boolean;
}

/** 静态 JPEG／PNG 直传文件字节或已校验的副本；动图与 WebP 在设备预算内生成 PNG 单帧。 */
export async function readVisionImageAsBase64(uri: string, inspection?: LocalImageInspection): Promise<VisionImageReadResult> {
  const image = inspection ?? await inspectLocalImage(uri, { completeJpeg: true });
  const { completedJpeg, ...metadata } = image;
  if (completedJpeg !== undefined) {
    return { ...metadata, ...completedJpeg };
  }
  if (!image.isAnimated && image.mimeType !== 'image/webp' && image.mimeType !== 'image/gif') {
    return { ...metadata, base64: await readLocalImageAsBase64(uri) };
  }
  try {
    const frame = await nativeVisionImage.readFirstFrame(new File(uri).uri);
    return { ...frame, mimeType: 'image/png', isAnimated: image.isAnimated };
  } catch (error) {
    throw new ImageFileReadError('无法读取图片的静态帧，请重新发送或下载', { cause: error });
  }
}
