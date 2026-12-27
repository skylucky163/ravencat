/** 表情包导入编排：四种来源解析为同一批次条目，确认后逐项执行并只保留本批新增 ID。 */

import { Directory, File, Paths } from 'expo-file-system';
import { createRandomUUID, getCachedZipReader, inspectLocalImage, resizeStaticPng } from '@platform/device';
import { downloadWebImage } from '@platform/web';
import { throwIfAbortSignalAborted } from '@shared/runtime/abortSignal';
import { stickerFileStem, STICKER_LIBRARY_MAX_COUNT, STICKER_MAX_DIMENSION_PX, STICKER_MAX_FILE_SIZE_BYTES } from '../domain/Sticker';
import {
  parseStickerLinks,
  parseStickerPack,
  type StickerPackEntry,
} from '../domain/StickerPackFormat';
import { importSticker } from './StickerCommands';

/** 清单读取预算；导出写入的清单必须落在同一预算内，保证本应用产生的文件可重新导入。 */
export const STICKER_PACK_MANIFEST_BYTES = 2 * 1024 * 1024;

/** 压缩包逐张提取，与本地图片共用读取预算。收藏库限制作用于缩放后的成品。 */
const MAX_SOURCE_BYTES = 50 * 1024 * 1024;

/** ZIP 根目录清单的固定条目名。 */
export const STICKER_PACK_MANIFEST_NAME = 'stickers.json';

export interface StickerImportLocalAsset {
  uri: string;
  fileName?: string | null;
}

/** 条目来源：本地已选文件、远程直链或离线 ZIP 内的定向条目。 */
export type StickerImportSource =
  | { kind: 'local'; uri: string; fileName: string | null }
  | { kind: 'url'; url: string }
  | { kind: 'zip'; archiveUri: string; file: string };

export interface StickerImportEntry {
  /** 预览与失败报告使用的展示标签；不含完整签名链接。 */
  label: string;
  source: StickerImportSource;
  /** 仅当清单显式给出名称时才存在；自动派生的文件名不能冒充手填名称。 */
  name?: string;
  derivedName?: string;
  description?: string;
  tags?: readonly string[];
  emotion?: string;
}

export interface StickerImportProgress {
  total: number;
  processed: number;
  added: number;
  duplicated: number;
  failed: number;
  currentLabel: string | null;
}

export type StickerImportOutcome =
  | { status: 'added' | 'duplicated' | 'unprocessed'; label: string }
  | { status: 'failed'; label: string; reason: string };

export interface StickerImportResult {
  total: number;
  added: number;
  duplicated: number;
  failed: number;
  cancelled: boolean;
  /** 本批真实新增且唯一的 ID；重复项不参与批量分组。 */
  addedStickerIds: string[];
  annotation: { ready: number; pending: number; manualRequired: number };
  /** 按原顺序记录，取消时保留未处理项。 */
  items: StickerImportOutcome[];
}

export interface RunStickerImportOptions {
  signal?: AbortSignal;
  groupId?: string | null;
  /** 仅在原批次内继续失败和未处理项，保留先前已提交的结果。 */
  previous?: StickerImportResult;
  /** 仅在用户确认后，才把相册文件名作为完整标注。 */
  confirmFileNames?: boolean;
  onProgress?: (progress: StickerImportProgress) => void;
}

function toEntryMetadata(entry: StickerPackEntry) {
  return {
    ...(entry.name === undefined ? {} : { name: entry.name }),
    ...(entry.description === undefined ? {} : { description: entry.description }),
    ...(entry.tags === undefined ? {} : { tags: entry.tags }),
    ...(entry.emotion === undefined ? {} : { emotion: entry.emotion }),
  };
}

/** 本地多选：只登记已选文件，不读取图片内容，也不联网。 */
export function createLocalImageImportEntries(
  assets: readonly StickerImportLocalAsset[],
): StickerImportEntry[] {
  return assets.map((asset) => ({
    label: asset.fileName?.trim() || '本地图片',
    source: { kind: 'local' as const, uri: asset.uri, fileName: asset.fileName ?? null },
  }));
}

/** 粘贴的图床直链：逐行解析，保留带签名参数的原始链接。 */
export function createLinkImportEntries(text: string): StickerImportEntry[] {
  return parseStickerLinks(text).map(({ lineNumber, name, description, url }) => ({
    label: `第 ${lineNumber} 行 · ${name}（${new URL(url).hostname}）`,
    source: { kind: 'url', url },
    name,
    description,
  }));
}

/** 标准独立 JSON：只接受 url 条目。 */
export function createJsonImportEntries(text: string): StickerImportEntry[] {
  const pack = parseStickerPack(text, 'json');
  return pack.stickers.map((entry, index) => {
    if (!('url' in entry)) throw new Error('清单条目缺少 url');
    const derivedName = entry.name ? undefined : `${pack.name.slice(0, 110)} #${index + 1}`;
    return {
      label: `第 ${index + 1} 条 · ${entry.name ?? derivedName}（${new URL(entry.url).hostname}）`,
      source: { kind: 'url', url: entry.url },
      derivedName,
      ...toEntryMetadata(entry),
    };
  });
}

/** 离线 ZIP：清单只接受 file 条目，提取路径由应用生成。 */
export function createZipImportEntries(archiveUri: string, manifestText: string): StickerImportEntry[] {
  return parseStickerPack(manifestText, 'zip').stickers.map((entry) => {
    if (!('file' in entry)) throw new Error('ZIP 清单条目缺少 file');
    return {
      label: entry.name ? `${entry.name}（${entry.file}）` : entry.file,
      source: { kind: 'zip' as const, archiveUri, file: entry.file },
      ...toEntryMetadata(entry),
    };
  });
}

/** 有清单就严格按清单导入，损坏或超限的清单不能退化成普通图片包。 */
export async function readZipImportEntries(archiveUri: string): Promise<StickerImportEntry[]> {
  const reader = getCachedZipReader();
  if (!reader) throw new Error('当前安装版本无法读取 ZIP，请更新 RavenCat 后重试。');
  const text = await reader.readText(archiveUri, STICKER_PACK_MANIFEST_NAME, STICKER_PACK_MANIFEST_BYTES);
  if (text !== null) return createZipImportEntries(archiveUri, text);
  const files = await reader.listFiles(archiveUri, 1000);
  if (files.includes(STICKER_PACK_MANIFEST_NAME)) throw new Error('stickers.json 清单无法读取或超过 2 MiB');
  const images = files.filter(file => /\.(?:jpe?g|a?png|gif|webp)$/i.test(file)
    && !file.split('/').some(part => part.startsWith('.') || part === '__MACOSX'));
  if (images.length === 0) throw new Error('压缩包中没有找到 JPG、PNG、GIF 或 WebP 图片');
  if (images.length > STICKER_LIBRARY_MAX_COUNT) throw new Error(`每次最多导入 ${STICKER_LIBRARY_MAX_COUNT} 张图片`);
  return images.map(file => ({ label: file, source: { kind: 'zip', archiveUri, file } }));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function discardOwnedFile(uri: string | null): void {
  if (!uri) return;
  try {
    new File(uri).delete();
  } catch (error) {
    console.warn('[StickerImport] 暂存文件清理失败：', error);
  }
}

function discardWorkspace(directory: Directory): void {
  try {
    directory.delete();
  } catch (error) {
    console.warn('[StickerImport] 暂存目录清理失败：', error);
  }
}

async function materializeEntry(
  entry: StickerImportEntry,
  workspace: Directory,
  index: number,
  signal: AbortSignal,
): Promise<{ uri: string; ownedUri: string | null }> {
  const source = entry.source;
  if (source.kind === 'local') return { uri: source.uri, ownedUri: null };

  if (source.kind === 'url') {
    const download = await downloadWebImage(source.url, null, signal);
    if (download.ok === false) throw new Error(download.error.message || '图片下载失败');
    return { uri: download.data.uri, ownedUri: download.data.uri };
  }

  const reader = getCachedZipReader();
  if (!reader) throw new Error('当前安装版本无法读取 ZIP，请更新 RavenCat 后重试。');
  const target = new File(workspace, `entry-${index}`);
  const size = await reader.extract(source.archiveUri, source.file, target.uri, MAX_SOURCE_BYTES);
  if (size === null) throw new Error('压缩包内图片缺失、已损坏或超过 50 MiB');
  return { uri: target.uri, ownedUri: target.uri };
}

/** 用户确认的文件名可作为标注，派生展示名永远不在这里补齐。 */
export function resolveImportName(entry: StickerImportEntry, confirmFileNames: boolean) {
  if (!confirmFileNames || entry.source.kind !== 'local') return entry.name;
  return stickerFileStem(entry.source.fileName);
}

/**
 * 逐项执行导入：下载/提取与图片检查都在事务外完成，写入仍走现有 importSticker。
 * 已提交的条目在取消后保留；只有 stickerReused 为 false 的条目计入本批新增。
 */
export async function runStickerImport(
  entries: readonly StickerImportEntry[],
  options: RunStickerImportOptions = {},
): Promise<StickerImportResult> {
  if (entries.length === 0) throw new Error('没有可导入的表情');
  const signal = options.signal ?? new AbortController().signal;
  const previous = options.previous;
  const result: StickerImportResult = {
    total: entries.length,
    added: previous?.added ?? 0,
    duplicated: previous?.duplicated ?? 0,
    failed: 0,
    cancelled: false,
    addedStickerIds: previous ? [...previous.addedStickerIds] : [],
    annotation: previous ? { ...previous.annotation } : { ready: 0, pending: 0, manualRequired: 0 },
    items: entries.map(({ label }, index) => {
      const prior = previous?.items[index];
      return prior && prior.status !== 'failed' ? prior : { status: 'unprocessed', label };
    }),
  };
  const report = (currentLabel: string | null) => {
    options.onProgress?.({
      total: result.total,
      processed: result.added + result.duplicated + result.failed,
      added: result.added,
      duplicated: result.duplicated,
      failed: result.failed,
      currentLabel,
    });
  };

  const workspace = new Directory(Paths.cache, `sticker-import-${createRandomUUID()}`);
  workspace.create();
  try {
    for (let index = 0; index < entries.length; index += 1) {
      if (result.items[index].status !== 'unprocessed') continue;
      const entry = entries[index];
      if (signal.aborted) {
        result.cancelled = true;
        break;
      }
      report(entry.label);
      let ownedUri: string | null = null;
      let resizedUri: string | null = null;
      try {
        const materialized = await materializeEntry(entry, workspace, index, signal);
        ownedUri = materialized.ownedUri;
        throwIfAbortSignalAborted(signal);
        let image = await inspectLocalImage(materialized.uri, { maxByteSize: MAX_SOURCE_BYTES });
        throwIfAbortSignalAborted(signal);
        if (image.byteSize > STICKER_MAX_FILE_SIZE_BYTES || Math.max(image.width, image.height) > STICKER_MAX_DIMENSION_PX) {
          if (image.isAnimated) throw new Error(`动图需保留全部帧，请先压缩到 5 MiB 以内且最长边不超过 ${STICKER_MAX_DIMENSION_PX} 像素`);
          const resized = await resizeStaticPng(materialized.uri, STICKER_MAX_DIMENSION_PX, STICKER_MAX_FILE_SIZE_BYTES);
          resizedUri = resized.uri;
          image = { ...resized, mimeType: 'image/png', isAnimated: false };
          throwIfAbortSignalAborted(signal);
        }
        const imported = await importSticker({
          sourceUri: resizedUri ?? materialized.uri,
          fileName: entry.source.kind === 'local' ? entry.source.fileName
            : entry.source.kind === 'zip' ? entry.source.file.split('/').pop() : null,
          mimeType: image.mimeType,
          fileSize: image.byteSize,
          width: image.width,
          height: image.height,
          isAnimated: image.isAnimated,
          groupId: options.groupId ?? null,
          name: resolveImportName(entry, options.confirmFileNames === true),
          derivedName: entry.derivedName,
          description: entry.description,
          tags: entry.tags,
          emotion: entry.emotion,
        });
        result.items[index] = { label: entry.label, status: imported.stickerReused ? 'duplicated' : 'added' };
        if (imported.stickerReused) {
          result.duplicated += 1;
        } else {
          result.added += 1;
          result.addedStickerIds.push(imported.sticker.id);
          if (imported.sticker.annotationStatus === 'ready') result.annotation.ready += 1;
          else if (imported.sticker.annotationStatus === 'manual_required') result.annotation.manualRequired += 1;
          else result.annotation.pending += 1;
        }
      } catch (error) {
        if (signal.aborted) {
          result.cancelled = true;
          break;
        }
        result.failed += 1;
        result.items[index] = { status: 'failed', label: entry.label, reason: messageOf(error).replace(/https?:\/\/\S+/gi, '图片链接') };
      } finally {
        discardOwnedFile(resizedUri);
        discardOwnedFile(ownedUri);
      }
      report(null);
    }
  } finally {
    discardWorkspace(workspace);
  }
  if (result.cancelled) report(null);
  return result;
}

/** 聊天快捷导入立即消费相册选择器副本，沿用批次导入的图片处理与分组契约。 */
export async function importPickedStickers(assets: readonly StickerImportLocalAsset[], groupId: string | null) {
  try {
    return await runStickerImport(createLocalImageImportEntries(assets), { groupId });
  } finally {
    for (const asset of assets) discardOwnedFile(asset.uri);
  }
}
