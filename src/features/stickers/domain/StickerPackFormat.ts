/** 表情包清单格式：独立 JSON 与离线 ZIP 根目录 stickers.json 的纯数据解析、序列化与转换说明。 */

import { normalizeStickerTags, STICKER_LIBRARY_MAX_COUNT } from './Sticker';

export interface StickerPackMetadata {
  name?: string;
  description?: string;
  tags?: string[];
  emotion?: string;
}

export type StickerPackEntry = StickerPackMetadata & ({ url: string } | { file: string });

export interface StickerPack {
  name: string;
  stickers: StickerPackEntry[];
}

const STICKER_PACK_FORMAT = 'ravencat-stickers';
const STICKER_PACK_VERSION = 1;

function formatError(message: string): Error {
  return new Error(`表情包格式错误：${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readPackName(value: unknown): string {
  if (typeof value !== 'string') throw formatError('name 必须是字符串');
  const name = value.trim();
  if (!name) throw formatError('name 不能为空');
  return name;
}

function readStickerCount(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw formatError('stickers 必须是数组');
  if (value.length === 0) throw formatError('stickers 不能为空');
  if (value.length > STICKER_LIBRARY_MAX_COUNT) {
    throw formatError(`单个表情包最多包含 ${STICKER_LIBRARY_MAX_COUNT} 条（当前 ${value.length} 条）`);
  }
  return value;
}

function readOptionalText(value: unknown, label: string): string | null {
  if (typeof value !== 'string') throw formatError(`${label} 必须是字符串`);
  const normalized = value.trim();
  return normalized || null;
}

/** 只挑选四个允许的语义字段；未识别字段不进入业务层。 */
function readEntryMetadata(record: Record<string, unknown>, label: string): StickerPackMetadata {
  const metadata: StickerPackMetadata = {};
  if (Object.hasOwn(record, 'name')) {
    const value = record.name;
    if (typeof value !== 'string') throw formatError(`${label}：name 必须是字符串`);
    const name = value.trim();
    if (!name) throw formatError(`${label}：name 不能为空字符串`);
    metadata.name = name;
  }
  if (Object.hasOwn(record, 'description')) {
    const description = readOptionalText(record.description, `${label}：description`);
    if (description !== null) metadata.description = description;
  }
  if (Object.hasOwn(record, 'tags')) {
    const value = record.tags;
    if (!Array.isArray(value) || value.some((tag) => typeof tag !== 'string')) {
      throw formatError(`${label}：tags 必须是字符串数组`);
    }
    metadata.tags = normalizeStickerTags(value);
  }
  if (Object.hasOwn(record, 'emotion')) {
    const emotion = readOptionalText(record.emotion, `${label}：emotion`);
    if (emotion !== null) metadata.emotion = emotion;
  }
  return metadata;
}

/** 保留原始链接文本（含查询参数与签名），错误信息不回显链接内容。 */
function readHttpsUrl(value: unknown, label: string): string {
  if (typeof value !== 'string') throw formatError(`${label}：url 必须是 HTTPS 链接字符串`);
  const url = value.trim();
  if (!url) throw formatError(`${label}：url 不能为空`);
  if (/\s/.test(url)) throw formatError(`${label}：url 不能包含空白字符`);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw formatError(`${label}：url 不是合法的 HTTPS 链接`);
  }
  if (parsed.protocol !== 'https:') throw formatError(`${label}：url 只支持 HTTPS 链接`);
  if (!parsed.hostname) throw formatError(`${label}：url 缺少主机名`);
  return url;
}

/** ZIP 清单只认 images/ 下单层文件名，避免解压路径越界。 */
function readStickerFile(value: unknown, label: string): string {
  if (typeof value !== 'string') throw formatError(`${label}：file 必须是字符串`);
  const file = value.trim();
  if (!file) throw formatError(`${label}：file 不能为空`);
  if (/[\u0000-\u001f\u007f]/.test(file)) throw formatError(`${label}：file 包含非法字符`);
  if (file.startsWith('/')) throw formatError(`${label}：file 不能是绝对路径`);
  if (file.includes('\\')) throw formatError(`${label}：file 不能包含反斜杠`);
  const match = /^images\/([^/]+)$/.exec(file);
  if (!match) {
    throw formatError(`${label}：file 必须形如 images/001.gif，只允许 images/ 下的单层文件名`);
  }
  const baseName = match[1];
  if (baseName === '.' || baseName === '..' || baseName.includes('..')) {
    throw formatError(`${label}：file 不允许目录穿越`);
  }
  return file;
}

function parsePackEntry(value: unknown, index: number, source: 'json' | 'zip'): StickerPackEntry {
  const label = `第 ${index + 1} 条`;
  if (!isRecord(value)) throw formatError(`${label}必须是对象`);
  const metadata = readEntryMetadata(value, label);
  if (source === 'json') {
    if (Object.hasOwn(value, 'file')) throw formatError(`${label}：独立 JSON 只接受 url，不接受 file`);
    if (!Object.hasOwn(value, 'url')) throw formatError(`${label}：缺少 url`);
    return { url: readHttpsUrl(value.url, label), ...metadata };
  }
  if (Object.hasOwn(value, 'url')) throw formatError(`${label}：ZIP 清单只接受 file，不接受 url`);
  if (!Object.hasOwn(value, 'file')) throw formatError(`${label}：缺少 file`);
  return { file: readStickerFile(value.file, label), ...metadata };
}

export function parseStickerPack(text: string, source: 'json' | 'zip'): StickerPack {
  let root: unknown;
  try {
    root = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw formatError('清单不是合法的 JSON');
  }
  if (!isRecord(root)) throw formatError('清单根节点必须是 JSON 对象');
  if (root.format !== STICKER_PACK_FORMAT) throw formatError('format 必须为 "ravencat-stickers"');
  if (root.version !== STICKER_PACK_VERSION) {
    const detail = typeof root.version === 'number' ? `：${root.version}` : '';
    throw formatError(`不支持的清单版本${detail}，仅支持 version 1`);
  }
  const name = readPackName(root.name);
  const rawStickers = readStickerCount(root.stickers);
  const stickers = rawStickers.map((entry, index) => parsePackEntry(entry, index, source));
  return { name, stickers };
}

/** 直链第一列是名称，最后一列是链接，中间可填写含义，允许空格。原始行号随条目保留到结果页。 */
export function parseStickerLinks(text: string) {
  const entries: { name: string; description?: string; url: string; lineNumber: number }[] = [];
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line) continue;
    const label = `第 ${index + 1} 行`;
    const match = /^(\S+)\s+(.+)$/.exec(line);
    if (!match) throw formatError(`${label}请填写「表情包名 链接」，含义可写在中间`);
    const [, name, rest] = match;
    const rawUrl = rest.match(/\S+$/)![0];
    const description = rest.slice(0, -rawUrl.length).trim();
    if (/https?:\/\//i.test(name) || /https?:\/\//i.test(description)) {
      throw formatError(`${label}只能有一条图片链接，请分行粘贴`);
    }
    const url = readHttpsUrl(rawUrl, label);
    if (entries.length >= STICKER_LIBRARY_MAX_COUNT) {
      throw formatError(`${label}超出单个表情包 ${STICKER_LIBRARY_MAX_COUNT} 条上限`);
    }
    entries.push({ name, ...(description && { description }), url, lineNumber: index + 1 });
  }
  if (entries.length === 0) throw formatError('没有找到可导入的 HTTPS 表情链接');
  return entries;
}

function serializeEntry(value: unknown, index: number): StickerPackEntry {
  const label = `第 ${index + 1} 条`;
  if (!isRecord(value)) throw formatError(`${label}必须是对象`);
  const metadata = readEntryMetadata(value, label);
  const hasUrl = Object.hasOwn(value, 'url') && value.url !== undefined;
  const hasFile = Object.hasOwn(value, 'file') && value.file !== undefined;
  if (hasUrl && hasFile) throw formatError(`${label}：只能包含 url 或 file 之一`);
  if (!hasUrl && !hasFile) throw formatError(`${label}：缺少 url 或 file`);
  if (hasUrl) return { url: readHttpsUrl(value.url, label), ...metadata };
  return { file: readStickerFile(value.file, label), ...metadata };
}

/** 序列化显式挑选公开字段，避免分组、内部 ID、向量等私有属性外泄。 */
export function serializeStickerPack(pack: StickerPack): string {
  if (!isRecord(pack)) throw formatError('表情包数据必须是对象');
  const name = readPackName(pack.name);
  const rawStickers = readStickerCount((pack as { stickers?: unknown }).stickers);
  const stickers = rawStickers.map((entry, index) => serializeEntry(entry, index));
  return JSON.stringify(
    { format: STICKER_PACK_FORMAT, version: STICKER_PACK_VERSION, name, stickers },
    null,
    2,
  );
}

export const STICKER_PACK_JSON_EXAMPLE = `{
  "format": "ravencat-stickers",
  "version": 1,
  "name": "猫猫合集",
  "stickers": [
    {
      "url": "https://example.com/cat.gif",
      "name": "委屈猫猫",
      "description": "撒娇求安慰",
      "tags": ["撒娇", "委屈"],
      "emotion": "委屈"
    }
  ]
}`;

export const STICKER_PACK_FORMAT_HELP = `标准 JSON 格式：
- 必填字段：format 固定为 "ravencat-stickers"，version 固定为 1，name 为非空包名，stickers 为非空数组（单包最多 ${STICKER_LIBRARY_MAX_COUNT} 条）。
- 独立 JSON 每条只接受 url：必须是 HTTPS 图片直链；可直接指向图片，不保证会跟随跳转或绕过登录。
- 每条可选语义字段：name（名称）、description（含义或使用场景）、tags（字符串数组）、emotion（情绪）。缺失字段保持缺失；请保留原有含义，不要根据网址或文件名编造 description、tags 或 emotion。
- 示例中的 https://example.com/cat.gif 是占位网址，使用时请替换为真实可访问的 HTTPS 图片链接。未识别的额外字段不会导入或导出。`;

export const STICKER_PACK_CONVERSION_PROMPT = `请把我提供的表情包素材或描述整理为 RavenCat 表情包 JSON。
只输出一个合法的 JSON 对象，不要输出 Markdown 代码块、解释或任何多余文字。
要求：
1. format 固定为 "ravencat-stickers"，version 固定为 1。
2. name 为表情包名称，必须是有效内容。
3. stickers 为非空数组，最多 ${STICKER_LIBRARY_MAX_COUNT} 条。
4. 每条必须包含 url，值为 HTTPS 图片直链；示例中的 https://example.com/your-image.gif 是占位网址，请替换为我提供的真实链接。
5. 请分别保留每张表情的 name（名称）和 description（含义或使用场景），不要把含义当作名称。tags（字符串数组）和 emotion（情绪）可选，没有的信息直接省略。
6. 保留我提供的原始含义和描述，不要根据网址或文件名编造 description、tags 或 emotion。
7. 不要输出 file 等其他链接字段，也不要添加 ID、分组、向量等内部字段。
以下仅为格式示例，请用我提供的真实数据替换：
${STICKER_PACK_JSON_EXAMPLE}`;
