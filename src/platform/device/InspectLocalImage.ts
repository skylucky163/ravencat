import { File, Paths } from 'expo-file-system';
import { nativeVisionImage } from '../../../modules/vision-image';
import { detectImageAnimation } from './ImageAnimation';

export class ImageFileReadError extends Error {
  constructor(message: string, options?: ErrorOptions) { super(message, options); this.name = 'ImageFileReadError'; }
}

/** 已检查的静态图片等比缩小，输出保留透明通道。使用方持有并释放返回的缓存。 */
export async function resizeStaticPng(uri: string, maxEdge: number, maxBytes: number) {
  return nativeVisionImage.resizeStaticPng(uri, maxEdge, maxBytes);
}

/** 文件边界确认的图片事实：真实容器格式、原始像素尺寸、字节数与动画标记。 */
export interface LocalImageInspection {
  mimeType: string;
  byteSize: number;
  width: number;
  height: number;
  isAnimated: boolean;
  /** 视觉入口补齐 JPEG 结束标记并重新验证后，才会得到这份出站字节。 */
  completedJpeg?: { base64: string; byteSize: number };
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] * 256 + bytes[offset + 1];
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function readPngDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.length < 33 || bytes[12] !== 73 || bytes[13] !== 72 || bytes[14] !== 68 || bytes[15] !== 82) {
    throw new ImageFileReadError('PNG 图片文件头损坏，请重新选择图片');
  }
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: header.getUint32(16), height: header.getUint32(20) };
}

/** JPEG 尺寸在 SOF 段，APP / EXIF 段可能很长。按段跳过元数据，只读到 SOF 为止。 */
function readJpegDimensions(bytes: Uint8Array): { width: number; height: number } {
  let offset = 2;
  while (offset + 9 <= bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    if (marker === 0xff) { offset += 1; continue; }
    if (marker === 0xda || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) break;
    const length = readUint16BE(bytes, offset + 2);
    if (length < 2) break;
    // SOF0-SOF15，排除 DHT / JPG / DAC。
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 7 || offset + 9 > bytes.length) break;
      return { height: readUint16BE(bytes, offset + 5), width: readUint16BE(bytes, offset + 7) };
    }
    offset += 2 + length;
  }
  throw new ImageFileReadError('JPEG 图片文件头损坏，请重新选择图片');
}

function hasJpegEndMarker(bytes: Uint8Array): boolean {
  // 相册软件可能在 EOI 之后附加数据。常见情况下只需从末尾回看几个字节。
  for (let i = bytes.lastIndexOf(0xd9); i > 0; i = bytes.lastIndexOf(0xd9, i - 1)) {
    if (bytes[i - 1] === 0xff) return true;
  }
  return false;
}

/** 只修补本次视觉读取的缓存副本，仍由现有原生解码器拒绝不完整的扫描数据。 */
async function readJpegWithEndMarker(bytes: Uint8Array): Promise<{ base64: string; byteSize: number }> {
  const { createRandomUUID } = await import('./randomUUID');
  const completed = new Uint8Array(bytes.length + 2);
  completed.set(bytes);
  completed.set([0xff, 0xd9], bytes.length);
  const copy = new File(Paths.cache, `vision-jpeg-${createRandomUUID()}.jpg`);
  copy.create();
  try {
    copy.write(completed);
    await nativeVisionImage.validateImageFile(copy.uri);
    return { base64: await copy.base64(), byteSize: completed.length };
  } finally {
    try { copy.delete(); }
    catch (error) { console.warn('[VisionImage] 清理 JPEG 校验副本失败', error); }
  }
}

function readGifDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.length < 10) throw new ImageFileReadError('GIF 图片文件头损坏，请重新选择图片');
  return { width: readUint16LE(bytes, 6), height: readUint16LE(bytes, 8) };
}

function readWebpChunkDimensions(bytes: Uint8Array, chunkOffset: number, chunkSize: number): { width: number; height: number } {
  const data = chunkOffset + 8;
  const invalidHeader = () => new ImageFileReadError('WebP 图片文件头损坏，请重新选择图片');
  if (data + chunkSize > bytes.length) throw invalidHeader();
  if (bytes[chunkOffset + 3] === 88) {
    // VP8X：画布尺寸是 24 位小端的「尺寸减一」。
    if (chunkSize < 10) throw invalidHeader();
    const width = (bytes[data + 4] | (bytes[data + 5] << 8) | (bytes[data + 6] << 16)) + 1;
    const height = (bytes[data + 7] | (bytes[data + 8] << 8) | (bytes[data + 9] << 16)) + 1;
    return { width, height };
  }
  if (bytes[chunkOffset + 3] === 76) {
    // VP8L：1 字节签名后，宽高跟缩一各 14 位打包在 4 字节里。
    if (chunkSize < 5 || bytes[data] !== 0x2f) throw invalidHeader();
    const packed = readUint32LE(bytes, data + 1);
    return { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 };
  }
  // VP8：帧头 3 字节、起始码 3 字节，然后各 14 位的宽高。
  if (chunkSize < 10 || bytes[data + 3] !== 0x9d || bytes[data + 4] !== 0x01 || bytes[data + 5] !== 0x2a) {
    throw invalidHeader();
  }
  return { width: readUint16LE(bytes, data + 6) & 0x3fff, height: readUint16LE(bytes, data + 8) & 0x3fff };
}

/** 首个 VP8X / VP8 / VP8L 块给出真实像素尺寸；跳过其他扩展块。 */
function readWebpDimensions(bytes: Uint8Array): { width: number; height: number } {
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const chunkSize = readUint32LE(bytes, offset + 4);
    const tag = bytes[offset + 1];
    if (bytes[offset] === 86 && tag === 80 && (bytes[offset + 2] === 56)) {
      const kind = bytes[offset + 3];
      if (kind === 88 || kind === 76 || kind === 0x20) return readWebpChunkDimensions(bytes, offset, chunkSize);
    }
    const nextOffset = offset + 8 + chunkSize + (chunkSize % 2);
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }
  throw new ImageFileReadError('WebP 图片文件头损坏，请重新选择图片');
}

/** 读取期间文件也可能被外部移除；在文件边界转换为可处理的图片错误。 */
export async function readLocalImageAsBase64(uri: string): Promise<string> {
  try {
    return await new File(uri).base64();
  } catch (error) {
    throw new ImageFileReadError('图片无法读取，可能已被删除，请重新发送或下载', { cause: error });
  }
}

/**
 * 文件是外部边界：按真实容器读取格式与原始像素尺寸，不相信扩展名或模型给出的 MIME。
 * 用有尺寸预算的采样解码确认文件内容可读，返回尺寸始终来自容器。
 * 供应商的尺寸限制由请求组装处处理。
 */
export async function inspectLocalImage(uri: string, { maxByteSize = 50 * 1024 * 1024, completeJpeg = false }: {
  maxByteSize?: number;
  completeJpeg?: boolean;
} = {}): Promise<LocalImageInspection> {
  try {
    const file = new File(uri);
    if (!file.exists) throw new ImageFileReadError('找不到图片文件，请重新发送或下载');
    if (file.size > maxByteSize) throw new ImageFileReadError(`图片超过 ${maxByteSize / (1024 * 1024)} MiB，请缩小文件后重新选择`);
    const bytes = await file.bytes();
    let mimeType: string;
    let dimensions: { width: number; height: number };
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) {
      mimeType = 'image/jpeg';
      dimensions = readJpegDimensions(bytes);
    } else if (bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) {
      mimeType = 'image/png';
      dimensions = readPngDimensions(bytes);
    } else if (bytes[0] === 71 && bytes[1] === 73 && bytes[2] === 70) {
      mimeType = 'image/gif';
      dimensions = readGifDimensions(bytes);
    } else if (bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70
      && bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80) {
      mimeType = 'image/webp';
      dimensions = readWebpDimensions(bytes);
    } else {
      throw new ImageFileReadError('图片格式不支持；请使用 JPEG、PNG、WebP 或 GIF');
    }
    const inspection = { mimeType, byteSize: bytes.length, ...dimensions, isAnimated: detectImageAnimation(bytes) };
    if (completeJpeg && mimeType === 'image/jpeg' && !hasJpegEndMarker(bytes)) {
      return { ...inspection, completedJpeg: await readJpegWithEndMarker(bytes) };
    }
    await nativeVisionImage.validateImageFile(file.uri);
    return inspection;
  } catch (error) {
    if (error instanceof ImageFileReadError) throw error;
    throw new ImageFileReadError('图片无法读取或已损坏，请重新发送或下载', { cause: error });
  }
}
