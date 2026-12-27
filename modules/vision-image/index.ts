import { NativeModule, requireNativeModule } from 'expo-modules-core';

/** 实际编码产物的字节与尺寸。 */
interface EncodedVisionImage {
  base64: string;
  width: number;
  height: number;
  byteSize: number;
}

declare class VisionImageNative extends NativeModule {
  validateImageFile(uri: string): Promise<void>;
  /** 输出的 PNG 缓存由调用方在使用完成后回收。 */
  resizeStaticPng(uri: string, maxEdge: number, maxBytes: number): Promise<{
    uri: string; width: number; height: number; byteSize: number;
  }>;
  readFirstFrame(uri: string): Promise<EncodedVisionImage>;
  resizeForVision(base64: string, format: 'jpeg' | 'png', maxEdge: number, maxPixels: number): Promise<EncodedVisionImage>;
}

export const nativeVisionImage = requireNativeModule<VisionImageNative>('VisionImage');
