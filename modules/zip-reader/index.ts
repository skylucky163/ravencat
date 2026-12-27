import { requireOptionalNativeModule, type NativeModule } from 'expo-modules-core';

declare class CachedZipReader extends NativeModule {
  listFiles(archiveUri: string, limit: number): Promise<string[]>;
  readText(archiveUri: string, name: string, limit: number): Promise<string | null>;
  extract(archiveUri: string, name: string, targetUri: string, limit: number): Promise<number | null>;
}

export interface ArchiveTransferFileEntry {
  path: string;
  sourceUri: string;
}

export interface ArchiveTransferWritePayload {
  targetUri: string;
  manifestPath: string;
  manifestText: string;
  files: ArchiveTransferFileEntry[];
}

declare class ArchiveTransferNativeModule extends NativeModule {
  writeZipArchive(payload: ArchiveTransferWritePayload): Promise<void>;
  saveCachedFile(sourceUri: string, displayName: string, mimeType: string): Promise<'saved' | 'cancelled'>;
  shareCachedFile(sourceUri: string, displayName: string, mimeType: string): Promise<void>;
}

export function getCachedZipReader() {
  return requireOptionalNativeModule<CachedZipReader>('RavenCatZipReader');
}

export function getArchiveTransferModule() {
  return requireOptionalNativeModule<ArchiveTransferNativeModule>('RavenCatZipReader');
}
