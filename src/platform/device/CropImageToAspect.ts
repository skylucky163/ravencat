import { ImageFileReadError, inspectLocalImage } from './InspectLocalImage';

export interface CropImageToAspectParams {
  sourceUri: string;
  aspect: readonly [number, number];
}

export interface CroppedAspectImage {
  uri: string;
  width: number;
  height: number;
  mimeType: string;
  /** 输出恒为单帧静态图。 */
  isAnimated: false;
  sourceWasAnimated: boolean;
}

/** 源图内能放下的最大目标比例矩形：只缩小、不放大、不拉伸，默认居中。 */
function centerCropRect(width: number, height: number, aspectW: number, aspectH: number) {
  let cropWidth = width;
  let cropHeight = Math.floor((width * aspectH) / aspectW);
  if (cropHeight > height) {
    cropHeight = height;
    cropWidth = Math.floor((height * aspectW) / aspectH);
  }
  cropWidth = Math.max(1, Math.min(cropWidth, width));
  cropHeight = Math.max(1, Math.min(cropHeight, height));
  return {
    originX: Math.floor((width - cropWidth) / 2),
    originY: Math.floor((height - cropHeight) / 2),
    width: cropWidth,
    height: cropHeight,
  };
}

/**
 * 无交互自动裁剪：不弹相册或裁剪页，不改动原图。
 * 图片处理只渲染单帧，成功写出的临时文件归调用方清理。
 */
export async function cropImageToAspect({ sourceUri, aspect }: CropImageToAspectParams): Promise<CroppedAspectImage> {
  const [aspectW, aspectH] = aspect;
  if (!Number.isFinite(aspectW) || !Number.isFinite(aspectH) || aspectW <= 0 || aspectH <= 0) {
    throw new Error('裁剪目标比例必须为正数');
  }
  const source = await inspectLocalImage(sourceUri);
  try {
    const { ImageManipulator, SaveFormat } = await import('expo-image-manipulator');
    const manipulator = ImageManipulator.manipulate(sourceUri);
    try {
      const bitmap = await manipulator.renderAsync();
      let rendered = bitmap;
      try {
        // EXIF 旋转已应用到当前位图，裁剪矩形必须使用同一个坐标系。
        const crop = centerCropRect(bitmap.width, bitmap.height, aspectW, aspectH);
        if (crop.width < bitmap.width || crop.height < bitmap.height) {
          rendered = await manipulator.crop(crop).renderAsync();
        }
        let format = SaveFormat.PNG;
        if (!source.isAnimated && source.mimeType === 'image/jpeg') format = SaveFormat.JPEG;
        if (!source.isAnimated && source.mimeType === 'image/webp') format = SaveFormat.WEBP;
        const saved = await rendered.saveAsync({ format, compress: 1 });
        return { uri: saved.uri, width: saved.width, height: saved.height, mimeType: `image/${format}`,
          isAnimated: false, sourceWasAnimated: source.isAnimated };
      } finally {
        if (rendered !== bitmap) rendered.release();
        bitmap.release();
      }
    } finally {
      manipulator.release();
    }
  } catch (error) {
    throw new ImageFileReadError('图片裁剪失败，请重试', { cause: error });
  }
}
