/** 表情包导出编排：原图解析、清单序列化、ZIP 写入与保存/分享的缓存所有权。 */

import { Directory, File, Paths } from 'expo-file-system';
import { createRandomUUID } from '@platform/device';
import { saveCachedFile, shareCachedFile, writeZipArchive } from '@platform/device/ArchiveTransfer';
import {
  serializeStickerPack,
  STICKER_PACK_JSON_EXAMPLE,
  type StickerPackEntry,
  type StickerPackMetadata,
} from '../domain/StickerPackFormat';
import type { Sticker } from '../domain/Sticker';
import { resolveStickerMedia } from './StickerQueries';
import { STICKER_PACK_MANIFEST_BYTES, STICKER_PACK_MANIFEST_NAME } from './StickerPackImport';

const ARCHIVE_EXTENSIONS: Record<string, string> = {
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/apng': 'apng',
};

const ARCHIVE_MIME_TYPE = 'application/zip';
const EXAMPLE_MIME_TYPE = 'application/json';
const EXAMPLE_DISPLAY_NAME = 'ravencat-stickers-example.json';
const MAX_DISPLAY_NAME_BYTES = 200;

export interface StickerExportMissing {
  stickerId: string;
  name: string;
  reason: string;
}

export interface StickerExportPlan {
  name: string;
  manifestText: string;
  files: { path: string; sourceUri: string }[];
  /** 无法取得原图的条目；导出必须显式报告，不能静默漏项。 */
  missing: StickerExportMissing[];
}

export interface StickerExportArchive {
  uri: string;
  displayName: string;
  /** 回收本次生成的缓存目录；调用方在保存结束或分享失败后必须调用。 */
  dispose(): void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

function requirePackName(name: string): string {
  const normalized = name.trim();
  if (!normalized) throw new Error('请填写表情包名称');
  if (/[\\/]/.test(normalized) || /[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new Error('表情包名称不能包含路径分隔符或控制字符');
  }
  if (utf8ByteLength(`${normalized}.zip`) > MAX_DISPLAY_NAME_BYTES) {
    throw new Error(`表情包名称过长，最多 ${MAX_DISPLAY_NAME_BYTES} 字节`);
  }
  return normalized;
}

function archiveExtension(sticker: Sticker): string {
  const extension = ARCHIVE_EXTENSIONS[sticker.mimeType.trim().toLowerCase()];
  if (extension) return extension;
  const fromFileName = sticker.sourceFileName?.split('.').pop()?.trim().toLowerCase();
  return fromFileName && /^[a-z0-9]{1,8}$/.test(fromFileName) ? fromFileName : 'img';
}

/** 已标注的名称可独立往返。未标注项的派生名称不能在导入时变成人工标注。 */
function buildPackEntry(sticker: Sticker, file: string): StickerPackEntry {
  const metadata: StickerPackMetadata = {};
  if (sticker.annotationStatus === 'ready') {
    metadata.name = sticker.name;
  }
  if (sticker.description !== null) metadata.description = sticker.description;
  if (sticker.tags.length > 0) metadata.tags = [...sticker.tags];
  if (sticker.emotion !== null) metadata.emotion = sticker.emotion;
  return { file, ...metadata };
}

/** 按导出顺序生成 images/ 下的单层文件名，保证唯一且可被清单重新接受。 */
function archivePath(index: number, total: number, extension: string): string {
  const width = Math.max(3, String(total).length);
  return `images/${String(index + 1).padStart(width, '0')}.${extension}`;
}

/** 逐项解析原图；解析失败的条目进入 missing，绝不静默丢弃。 */
export async function buildStickerExportPlan(
  stickers: readonly Sticker[],
  packName: string,
): Promise<StickerExportPlan> {
  const name = requirePackName(packName);
  if (stickers.length === 0) throw new Error('没有可导出的表情');
  const entries: StickerPackEntry[] = [];
  const files: { path: string; sourceUri: string }[] = [];
  const missing: StickerExportMissing[] = [];
  for (const [index, sticker] of stickers.entries()) {
    try {
      const media = await resolveStickerMedia(sticker.id);
      // 选择页面打开后识别仍可能完成，导出使用解析原图时重新读取的语义。
      const path = archivePath(index, stickers.length, archiveExtension(media.sticker));
      entries.push(buildPackEntry(media.sticker, path));
      files.push({ path, sourceUri: media.localUri });
    } catch (error) {
      missing.push({ stickerId: sticker.id, name: sticker.name, reason: messageOf(error) });
    }
  }
  if (missing.length > 0) {
    return { name, manifestText: '', files: [], missing };
  }
  const manifestText = serializeStickerPack({ name, stickers: entries });
  if (utf8ByteLength(manifestText) > STICKER_PACK_MANIFEST_BYTES) {
    throw new Error('表情包清单超过读取上限，导出后无法重新导入，请减少导出数量');
  }
  return { name, manifestText, files, missing };
}

function createArchiveWorkspace(): { directory: Directory; file: File } {
  const directory = new Directory(Paths.cache, `sticker-export-${createRandomUUID()}`);
  directory.create();
  return { directory, file: new File(directory, 'pack.zip') };
}

function disposeDirectory(directory: Directory): void {
  try {
    directory.delete();
  } catch (error) {
    console.warn('[StickerExport] 缓存目录清理失败：', error);
  }
}

/** 写入缓存 ZIP；成功后文件归调用方，由保存或分享路径决定何时回收。 */
export async function writeStickerExportArchive(plan: StickerExportPlan): Promise<StickerExportArchive> {
  if (plan.missing.length > 0) {
    throw new Error(`有 ${plan.missing.length} 个表情无法取得原图，导出已取消`);
  }
  const { directory, file } = createArchiveWorkspace();
  try {
    await writeZipArchive(file.uri, { path: STICKER_PACK_MANIFEST_NAME, text: plan.manifestText }, plan.files);
  } catch (error) {
    disposeDirectory(directory);
    throw error;
  }
  return {
    uri: file.uri,
    displayName: `${plan.name}.zip`,
    dispose: () => disposeDirectory(directory),
  };
}

/** 系统另存为；保存成功、取消与失败都回收本次缓存。 */
export async function saveStickerExportArchive(archive: StickerExportArchive): Promise<'saved' | 'cancelled'> {
  try {
    return await saveCachedFile(archive.uri, archive.displayName, ARCHIVE_MIME_TYPE);
  } finally {
    archive.dispose();
  }
}

/**
 * 唤起系统分享。成功后平台接管源文件与暂存副本，这里只回收已空的缓存目录；
 * 失败时源文件仍归调用方，必须立即清理。
 */
export async function shareStickerExportArchive(archive: StickerExportArchive): Promise<void> {
  try {
    await shareCachedFile(archive.uri, archive.displayName, ARCHIVE_MIME_TYPE);
  } finally {
    archive.dispose();
  }
}

/** 保存标准 JSON 示例，替换占位网址后即可作为导入模板。 */
export async function saveStickerPackExample(): Promise<'saved' | 'cancelled'> {
  const directory = new Directory(Paths.cache, `sticker-example-${createRandomUUID()}`);
  directory.create();
  const file = new File(directory, EXAMPLE_DISPLAY_NAME);
  try {
    file.create();
    file.write(STICKER_PACK_JSON_EXAMPLE);
    return await saveCachedFile(file.uri, EXAMPLE_DISPLAY_NAME, EXAMPLE_MIME_TYPE);
  } finally {
    disposeDirectory(directory);
  }
}
