/** 表情包导入导出编排：真实格式层与真实编排代码，平台与存储边界使用替身。 */
import assert from 'node:assert/strict';
import { loadTypeScriptModule as load } from '../helpers/load-typescript-module.mjs';

// ── 平台边界替身 ────────────────────────────────────────────────────────────
const deletedFiles = [];
const deletedDirectories = [];
const writtenTexts = new Map();
let uuidSequence = 0;

function joinUri(...parts) {
  return parts.map(part => (typeof part === 'string' ? part : part.uri)).join('/');
}

class FakeFile {
  constructor(...parts) { this.uri = joinUri(...parts); }
  create() { return this; }
  write(text) { writtenTexts.set(this.uri, text); }
  delete() { deletedFiles.push(this.uri); }
  async text() { return writtenTexts.get(this.uri) ?? ''; }
}

class FakeDirectory {
  constructor(...parts) { this.uri = joinUri(...parts); }
  create() {}
  delete() { deletedDirectories.push(this.uri); }
}

const fileSystem = { File: FakeFile, Directory: FakeDirectory, Paths: { cache: 'file:///cache' } };

function utf8ByteLength(text) {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

const inspections = new Map();
const inspectedUris = [];
const downloads = new Map();
const downloadCalls = [];
const zipTexts = new Map();
const extractedEntries = [];

const zipReader = {
  listFiles: async uri => [...zipTexts.keys()].filter(key => key.startsWith(uri + '::')).map(key => key.split('::')[1]),
  readText: async (archiveUri, name, limit) => {
    const text = zipTexts.get(`${archiveUri}::${name}`);
    if (text === undefined || utf8ByteLength(text) > limit) return null;
    return text;
  },
  extract: async (archiveUri, name, targetUri, limit) => {
    if (!zipTexts.has(`${archiveUri}::${name}`)) return null;
    extractedEntries.push({ archiveUri, name, targetUri, limit });
    return 1024;
  },
};

const resized = [];
const device = {
  resizeStaticPng: async (uri, edge, bytes) => {
    resized.push({ uri, edge, bytes });
    return { uri: uri + '-small.png', width: 921, height: 2048, byteSize: 3072 };
  },
  createRandomUUID: () => `uuid-${++uuidSequence}`,
  getCachedZipReader: () => zipReader,
  inspectLocalImage: async (uri) => {
    inspectedUris.push(uri);
    const inspection = inspections.get(uri);
    if (!inspection) throw new Error(`缺少检查结果：${uri}`);
    return inspection;
  },
};

const web = {
  downloadWebImage: async (url, fileName, signal) => {
    downloadCalls.push({ url, fileName, aborted: signal?.aborted === true });
    const outcome = downloads.get(url);
    if (!outcome) throw new Error(`缺少下载结果：${url}`);
    return outcome;
  },
};

const importCalls = [];
const importOutcomes = new Map();
const commands = {
  importSticker: async (input) => {
    importCalls.push(input);
    const outcome = importOutcomes.get(input.sourceUri);
    if (!outcome) throw new Error(`缺少导入结果：${input.sourceUri}`);
    if (outcome instanceof Error) throw outcome;
    return outcome;
  },
};

const resolvedMedia = new Map();
const queries = {
  resolveStickerMedia: async (stickerId) => {
    const media = resolvedMedia.get(stickerId);
    if (!media) throw new Error('表情素材暂时不可用');
    return media;
  },
};

const transferCalls = [];
let saveOutcome = 'saved';
let shareFailure = null;
let writeFailure = null;
const transfer = {
  writeZipArchive: async (targetUri, manifest, files) => {
    transferCalls.push({ kind: 'write', targetUri, manifest, files });
    if (writeFailure) throw writeFailure;
  },
  saveCachedFile: async (sourceUri, displayName, mimeType) => {
    transferCalls.push({ kind: 'save', sourceUri, displayName, mimeType });
    if (saveOutcome instanceof Error) throw saveOutcome;
    return saveOutcome;
  },
  shareCachedFile: async (sourceUri, displayName, mimeType) => {
    transferCalls.push({ kind: 'share', sourceUri, displayName, mimeType });
    if (shareFailure) throw shareFailure;
  },
};

// ── 真实模块 ────────────────────────────────────────────────────────────────
const stickerDomain = load('src/features/stickers/domain/Sticker.ts');
const packFormat = load('src/features/stickers/domain/StickerPackFormat.ts', { './Sticker': stickerDomain });
const packImport = load('src/features/stickers/application/StickerPackImport.ts', {
  'expo-file-system': fileSystem,
  '@platform/device': device,
  '@platform/web': web,
  '@shared/runtime/abortSignal': load('src/shared/runtime/abortSignal.ts'),
  '../domain/Sticker': stickerDomain,
  '../domain/StickerPackFormat': packFormat,
  './StickerCommands': commands,
});
const packExport = load('src/features/stickers/application/StickerPackExport.ts', {
  'expo-file-system': fileSystem,
  '@platform/device': device,
  '@platform/device/ArchiveTransfer': transfer,
  '../domain/Sticker': stickerDomain,
  '../domain/StickerPackFormat': packFormat,
  './StickerQueries': queries,
  './StickerPackImport': packImport,
});

function sticker(overrides = {}) {
  return {
    id: 'sticker-1', mediaAssetId: 'asset-1', ownerAssistantId: null, groupId: null,
    name: 'IMG_0001', description: null, tags: [], emotion: null,
    sourceFileName: 'IMG_0001.jpg', mimeType: 'image/jpeg', width: 100, height: 100,
    isAnimated: false, isFavorite: false, useCount: 3, lastUsedAt: null,
    annotationStatus: 'pending', annotationError: null, semanticRevision: 1,
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function imported(id, { reused = false, status = 'pending' } = {}) {
  return { sticker: { id, annotationStatus: status, groupId: null }, mediaAssetReused: reused, stickerReused: reused };
}

function inspection(overrides = {}) {
  return { mimeType: 'image/png', byteSize: 2048, width: 120, height: 90, isAnimated: false, ...overrides };
}

// ── 解析：确认前不联网，错误指出具体位置 ────────────────────────────────────
{
  const links = packImport.createLinkImportEntries([
    '猫咪 撒娇 https://cdn.example.com/a.gif?sign=abc123',
    '',
    '委屈猫猫 求安慰 https://cdn.example.com/b.gif?sign=def456',
  ].join('\n'));
  assert.equal(links.length, 2);
  assert.equal(links[0].name, '猫咪');
  assert.equal(links[0].label, '第 1 行 · 猫咪（cdn.example.com）', '预览标签不回显签名链接');
  assert.match(links[1].label, /第 3 行/);
  assert.equal(links[1].description, '求安慰');
  assert.equal(links[1].source.url, 'https://cdn.example.com/b.gif?sign=def456', '保留带签名的原始链接');
  assert.equal(downloadCalls.length, 0, '解析阶段不联网');

  assert.throws(() => packImport.createLinkImportEntries('这不是链接'), /第 1 行/);
  assert.throws(() => packImport.createLinkImportEntries('猫 开心 http://cdn.example.com/a.gif'), /只支持 HTTPS/);

  const json = packImport.createJsonImportEntries(packFormat.STICKER_PACK_JSON_EXAMPLE);
  assert.equal(json.length, 1);
  assert.equal(json[0].name, '委屈猫猫');
  assert.deepEqual(json[0].tags, ['撒娇', '委屈']);
  assert.throws(() => packImport.createJsonImportEntries(JSON.stringify({
    format: 'ravencat-stickers', version: 1, name: '包', stickers: [{ file: 'images/001.gif' }],
  })), /第 1 条：独立 JSON 只接受 url/);
  assert.throws(() => packImport.createZipImportEntries('file:///cache/a.zip', JSON.stringify({
    format: 'ravencat-stickers', version: 1, name: '包', stickers: [{ file: 'images/..' }],
  })), /目录穿越/);
}

// ── ZIP 清单读取与定向条目 ──────────────────────────────────────────────────
const archiveUri = 'file:///cache/picked.zip';
const archiveManifest = JSON.stringify({
  format: 'ravencat-stickers', version: 1, name: '离线包',
  stickers: [{ file: 'images/001.gif', description: '打招呼' }, { file: 'images/002.png' }],
});
zipTexts.set(`${archiveUri}::stickers.json`, archiveManifest);
zipTexts.set(`${archiveUri}::images/001.gif`, 'gif-bytes');
zipTexts.set(`${archiveUri}::images/002.png`, 'png-bytes');
{
  const entries = await packImport.readZipImportEntries(archiveUri);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0].source, { kind: 'zip', archiveUri, file: 'images/001.gif' });
  assert.equal(entries[0].label, 'images/001.gif');
  assert.equal(entries[0].description, '打招呼');
  assert.equal(entries[1].name, undefined, '没有显式名称时不传手填 name');
  assert.equal(downloadCalls.length, 0, 'ZIP 清单不触发联网');
  await assert.rejects(() => packImport.readZipImportEntries('file:///cache/empty.zip'), /没有找到/);
  const plain = 'file:///cache/photos.zip';
  for (const path of ['猫/抱抱.PNG', '亲亲.gif', '__MACOSX/._抱抱.PNG', 'readme.txt']) zipTexts.set(plain + '::' + path, '');
  assert.deepEqual((await packImport.readZipImportEntries(plain)).map(item => item.label), ['猫/抱抱.PNG', '亲亲.gif']);
  zipTexts.set(plain + '::stickers.json', '损坏清单');
  await assert.rejects(() => packImport.readZipImportEntries(plain), /清单不是合法/);
  zipTexts.set(plain + '::stickers.json', 'x'.repeat(packImport.STICKER_PACK_MANIFEST_BYTES + 1));
  await assert.rejects(() => packImport.readZipImportEntries(plain), /超过 2 MiB/);
}

// ── 执行：真实计数、重复区分、暂存回收、逐项失败 ────────────────────────────
{
  importCalls.length = 0;
  deletedFiles.length = 0;
  deletedDirectories.length = 0;
  extractedEntries.length = 0;
  downloadCalls.length = 0;
  inspectedUris.length = 0;
  uuidSequence = 0;

  downloads.set('https://cdn.example.com/ok.gif', { ok: true, data: { uri: 'file:///cache/dl-ok.gif' } });
  downloads.set('https://cdn.example.com/named.gif', { ok: true, data: { uri: 'file:///cache/dl-named.gif' } });
  downloads.set('https://cdn.example.com/bad.gif', { ok: false, error: { code: 'WEB_DOWNLOAD_FAILED', message: '图片下载失败' } });
  inspections.set('file:///cache/local.png', inspection());
  inspections.set('file:///cache/dl-ok.gif', inspection({ mimeType: 'image/gif', isAnimated: true }));
  inspections.set('file:///cache/dl-named.gif', inspection());
  inspections.set('file:///cache/sticker-import-uuid-1/entry-3', inspection({ mimeType: 'image/gif', isAnimated: true }));
  inspections.set('file:///cache/sticker-import-uuid-1/entry-4', inspection());

  importOutcomes.set('file:///cache/local.png', imported('new-local'));
  importOutcomes.set('file:///cache/dl-ok.gif', imported('new-remote', { status: 'ready' }));
  importOutcomes.set('file:///cache/dl-named.gif', imported('new-named', { status: 'ready' }));
  importOutcomes.set('file:///cache/sticker-import-uuid-1/entry-3', imported('new-zip', { status: 'ready' }));
  importOutcomes.set('file:///cache/sticker-import-uuid-1/entry-4', imported('existing', { reused: true, status: 'ready' }));

  const entries = [
    ...packImport.createLocalImageImportEntries([{ uri: 'file:///cache/local.png', fileName: 'IMG_0001.png' }]),
    ...packImport.createLinkImportEntries('小猫 含义猫 https://cdn.example.com/ok.gif'),
    ...packImport.createJsonImportEntries(JSON.stringify({
      format: 'ravencat-stickers', version: 1, name: '包',
      stickers: [{ url: 'https://cdn.example.com/named.gif', name: '只有名称' }],
    })),
    ...packImport.createZipImportEntries(archiveUri, archiveManifest),
    ...packImport.createLinkImportEntries('下载失败猫 打招呼 https://cdn.example.com/bad.gif'),
  ];

  const progress = [];
  const summary = await packImport.runStickerImport(entries, { onProgress: value => progress.push(value) });
  assert.equal(summary.total, 6);
  assert.equal(summary.added, 4);
  assert.equal(summary.duplicated, 1, 'stickerReused 计入重复而不是新增');
  assert.equal(summary.failed, 1);
  assert.equal(summary.cancelled, false);
  assert.deepEqual(summary.addedStickerIds, ['new-local', 'new-remote', 'new-named', 'new-zip'],
    '只保留本批真实新增 ID');
  assert.deepEqual(summary.annotation, { ready: 3, pending: 1, manualRequired: 0 });
  assert.deepEqual(summary.items.map(item => item.status), ['added', 'added', 'added', 'added', 'duplicated', 'failed']);
  assert.match(summary.items[5].label, /cdn\.example\.com/);
  assert.match(summary.items[5].reason, /图片下载失败/);
  assert.equal(progress.at(-1).processed, 6, '进度按真实处理结果统计');

  for (const call of importCalls) assert.equal(call.groupId, null, '新增初始未分组');
  assert.equal(importCalls[0].name, undefined, '自动派生的文件名不传手填 name');
  assert.equal(importCalls[0].description, undefined, '未勾选时文件名不作为含义');
  assert.equal(importCalls[0].fileName, 'IMG_0001.png');
  assert.equal(importCalls[1].name, '小猫');
  assert.equal(importCalls[1].description, '含义猫');
  assert.equal(importCalls[1].fileName, null, '远程条目不伪造来源文件名');
  assert.equal(importCalls[1].isAnimated, true, '动画标记来自真实图片检查');
  assert.equal(importCalls[2].name, '只有名称');
  assert.equal(importCalls[2].description, undefined, '只有名称时不虚构含义');
  assert.equal(importCalls[3].fileSize, 2048);

  assert.ok(inspectedUris.includes('file:///cache/sticker-import-uuid-1/entry-3'), 'ZIP 条目先做真实图片检查');
  assert.ok(deletedFiles.includes('file:///cache/dl-ok.gif'), '下载暂存由本批回收');
  assert.ok(deletedFiles.includes('file:///cache/dl-named.gif'));
  assert.ok(deletedFiles.includes('file:///cache/sticker-import-uuid-1/entry-3'), 'ZIP 提取暂存由本批回收');
  assert.ok(!deletedFiles.includes('file:///cache/local.png'), '系统选择器提供的文件不由本批删除');
  assert.equal(deletedDirectories.length, 1, '自有暂存目录整体回收');
  assert.equal(extractedEntries[0].limit, 50 * 1024 * 1024);
  downloadCalls.length = 0;
  downloads.set('https://cdn.example.com/bad.gif', { ok: true, data: { uri: 'file:///cache/recovered.gif' } });
  inspections.set('file:///cache/recovered.gif', inspection());
  importOutcomes.set('file:///cache/recovered.gif', imported('recovered', { status: 'ready' }));
  const retry = await packImport.runStickerImport(entries, { previous: summary });
  assert.deepEqual(downloadCalls.map(call => call.url), ['https://cdn.example.com/bad.gif']);
  assert.deepEqual(retry.addedStickerIds, [...summary.addedStickerIds, 'recovered']);
  assert.deepEqual([retry.added, retry.duplicated, retry.failed, retry.annotation.ready], [5, 1, 0, 4]);
}

// 超长截图、字节超限的静态图和动图共用导入边界。快捷导入保留当前分组。
{
  const assets = ['screen.jpg', 'large.png', 'animated.webp'].map(fileName => ({ uri: 'file:///cache/' + fileName, fileName }));
  const [screen, large, animated] = assets;
  inspections.set(screen.uri, inspection({ width: 1080, height: 2400, mimeType: 'image/jpeg' }));
  inspections.set(large.uri, inspection({ byteSize: 6 * 1024 * 1024 }));
  inspections.set(animated.uri, inspection({ isAnimated: true, width: 3000, mimeType: 'image/webp' }));
  importOutcomes.set(screen.uri + '-small.png', imported('screen'));
  importOutcomes.set(large.uri + '-small.png', new Error('保存失败'));
  importCalls.length = 0;
  const summary = await packImport.importPickedStickers(assets, 'my-group');
  assert.deepEqual(resized.map(call => call.uri), [screen.uri, large.uri]);
  assert.equal(summary.added, 1);
  assert.equal(summary.failed, 2);
  assert.match(summary.items[2].reason, /动图/);
  const image = importCalls[0];
  assert.deepEqual([image.width, image.height, image.fileSize, image.mimeType, image.groupId, image.fileName],
    [921, 2048, 3072, 'image/png', 'my-group', 'screen.jpg']);
  for (const { uri } of resized) assert.ok(deletedFiles.includes(uri + '-small.png'));
  for (const { uri } of assets) assert.ok(deletedFiles.includes(uri));
}

// ── 「直接用文件名标注」只在用户主动勾选时生效 ──────────────────────────────
{
  importCalls.length = 0;
  uuidSequence = 0;
  inspections.set('file:///cache/named.png', inspection());
  importOutcomes.set('file:///cache/named.png', imported('named'));
  const entries = packImport.createLocalImageImportEntries([{ uri: 'file:///cache/named.png', fileName: '委屈猫猫.png' }]);
  await packImport.runStickerImport(entries, { confirmFileNames: true });
  assert.equal(importCalls[0].name, '委屈猫猫');
  assert.equal(importCalls[0].description, undefined, '名称无需重复填入含义');
}

// ── 取消：已提交保留，未完成停止 ────────────────────────────────────────────
{
  importCalls.length = 0;
  uuidSequence = 0;
  for (const name of ['one', 'two', 'three']) {
    inspections.set(`file:///cache/${name}.png`, inspection());
    importOutcomes.set(`file:///cache/${name}.png`, imported(`kept-${name}`));
  }
  const controller = new AbortController();
  const entries = packImport.createLocalImageImportEntries([
    { uri: 'file:///cache/one.png', fileName: 'one.png' },
    { uri: 'file:///cache/two.png', fileName: 'two.png' },
    { uri: 'file:///cache/three.png', fileName: 'three.png' },
  ]);
  const progress = [];
  const summary = await packImport.runStickerImport(entries, {
    signal: controller.signal,
    onProgress: (value) => { progress.push(value); if (value.processed === 2) controller.abort(); },
  });
  assert.equal(summary.cancelled, true);
  assert.deepEqual(summary.addedStickerIds, ['kept-one', 'kept-two'], '已提交项保留');
  assert.equal(importCalls.length, 2, '取消后不再处理剩余项');
  assert.equal(summary.failed, 0, '取消不计为失败');
  assert.equal(progress.at(-1).processed, 2, '取消时不应把剩余项目算作完成');

  const duringDecode = new AbortController();
  const inspect = device.inspectLocalImage;
  device.inspectLocalImage = async () => { duringDecode.abort(); return inspection(); };
  const stopped = await packImport.runStickerImport(entries, { signal: duringDecode.signal });
  device.inspectLocalImage = inspect;
  assert.equal(stopped.cancelled, true);
  assert.equal(stopped.added, 0);
  assert.equal(importCalls.length, 2, '解码期间取消不能再开始写入');
  const resumed = await packImport.runStickerImport(entries, { previous: summary });
  assert.equal(importCalls.length, 3, '继续导入时不再重复提交已保存的项目');
  assert.deepEqual(resumed.addedStickerIds, ['kept-one', 'kept-two', 'kept-three']);
}

// ── 导出：语义字段、缺图报告、清单预算与往返 ────────────────────────────────
const exportStickers = [
  sticker({ id: 'pending-cat', name: 'IMG_0001', sourceFileName: 'IMG_0001.jpg', annotationStatus: 'pending' }),
  sticker({
    id: 'ready-cat', name: '委屈猫猫', sourceFileName: 'cat.gif', mimeType: 'image/gif', isAnimated: true,
    description: '撒娇求安慰', tags: ['撒娇', '委屈'], emotion: '委屈', annotationStatus: 'ready',
    groupId: 'group-1', isFavorite: true, useCount: 9, semanticRevision: 4,
  }),
  sticker({
    id: 'manual-cat', name: 'manual', sourceFileName: 'manual.webp', mimeType: 'image/webp',
    annotationStatus: 'manual_required',
  }),
];
for (const [index, localUri] of ['file:///files/pending.jpg', 'file:///files/ready.gif', 'file:///files/manual.webp'].entries()) {
  const item = exportStickers[index];
  resolvedMedia.set(item.id, { sticker: item, localUri });
}
{
  const selected = [...exportStickers];
  selected[1] = sticker({ id: 'ready-cat', annotationStatus: 'processing' });
  const plan = await packExport.buildStickerExportPlan(selected, '猫猫合集');
  assert.deepEqual(plan.missing, []);
  assert.deepEqual(plan.files, [
    { path: 'images/001.jpg', sourceUri: 'file:///files/pending.jpg' },
    { path: 'images/002.gif', sourceUri: 'file:///files/ready.gif' },
    { path: 'images/003.webp', sourceUri: 'file:///files/manual.webp' },
  ]);
  const parsed = JSON.parse(plan.manifestText);
  assert.equal(parsed.format, 'ravencat-stickers');
  assert.equal(parsed.version, 1);
  assert.equal(parsed.name, '猫猫合集');
  assert.deepEqual(parsed.stickers[0], { file: 'images/001.jpg' },
    '无语义静态图不写 name，往返后仍可按开关自动识别');
  assert.deepEqual(parsed.stickers[1], {
    file: 'images/002.gif', name: '委屈猫猫', description: '撒娇求安慰', tags: ['撒娇', '委屈'], emotion: '委屈',
  });
  assert.deepEqual(parsed.stickers[2], { file: 'images/003.webp' },
    '待手填项不把文件名当成显式名称');
  for (const leak of ['group-1', 'asset-1', 'semanticRevision', 'useCount', 'isFavorite', 'ownerAssistantId']) {
    assert.ok(!plan.manifestText.includes(leak), `清单不得泄漏 ${leak}`);
  }

  // 本应用产生的清单可以重新导入。
  const roundTrip = packImport.createZipImportEntries('file:///cache/exported.zip', plan.manifestText);
  assert.equal(roundTrip.length, 3);
  assert.equal(roundTrip[0].name, undefined);
  assert.equal(roundTrip[0].description, undefined);
  assert.equal(roundTrip[1].description, '撒娇求安慰');
  assert.equal(roundTrip[2].name, undefined);
}

// ── 缺图不静默漏项 ──────────────────────────────────────────────────────────
{
  const plan = await packExport.buildStickerExportPlan([
    sticker({ id: 'pending-cat' }),
    sticker({ id: 'missing-cat', name: '丢失猫' }),
  ], '缺图包');
  assert.equal(plan.missing.length, 1);
  assert.equal(plan.missing[0].name, '丢失猫');
  assert.equal(plan.files.length, 0);
  await assert.rejects(() => packExport.writeStickerExportArchive(plan), /无法取得原图/);
  await assert.rejects(() => packExport.buildStickerExportPlan([], '空包'), /没有可导出的表情/);
  await assert.rejects(() => packExport.buildStickerExportPlan([sticker({ id: 'pending-cat' })], '  '), /请填写表情包名称/);
  await assert.rejects(() => packExport.buildStickerExportPlan([sticker({ id: 'pending-cat' })], 'a/b'), /路径分隔符/);
}

// ── 清单字节预算与导入一致 ──────────────────────────────────────────────────
{
  const huge = Array.from({ length: 500 }, (_, index) => sticker({
    id: `big-${index}`, name: `大${index}`, description: '含义'.repeat(2600), annotationStatus: 'ready',
  }));
  for (const item of huge) resolvedMedia.set(item.id, { sticker: item, localUri: `file:///files/${item.id}.jpg` });
  await assert.rejects(() => packExport.buildStickerExportPlan(huge, '超大包'), /超过读取上限/);
}

// ── ZIP 写入与保存/分享的缓存所有权 ─────────────────────────────────────────
{
  transferCalls.length = 0;
  deletedDirectories.length = 0;
  saveOutcome = 'saved';
  shareFailure = null;
  writeFailure = null;
  const plan = await packExport.buildStickerExportPlan([sticker({ id: 'pending-cat' })], '猫猫合集');
  const archive = await packExport.writeStickerExportArchive(plan);
  assert.equal(archive.displayName, '猫猫合集.zip');
  const write = transferCalls.at(-1);
  assert.equal(write.kind, 'write');
  assert.equal(write.manifest.path, 'stickers.json');
  assert.equal(write.manifest.text, plan.manifestText);
  assert.ok(write.targetUri.startsWith('file:///cache/sticker-export-'), '导出目标位于应用缓存目录');
  assert.equal(deletedDirectories.length, 0, '写入成功后文件归调用方');

  assert.equal(await packExport.saveStickerExportArchive(archive), 'saved');
  assert.deepEqual(transferCalls.at(-1), {
    kind: 'save', sourceUri: write.targetUri, displayName: '猫猫合集.zip', mimeType: 'application/zip',
  });
  assert.equal(deletedDirectories.length, 1, '保存成功后回收本次缓存');
}
{
  transferCalls.length = 0;
  deletedDirectories.length = 0;
  saveOutcome = 'cancelled';
  const plan = await packExport.buildStickerExportPlan([sticker({ id: 'pending-cat' })], '猫猫合集');
  const archive = await packExport.writeStickerExportArchive(plan);
  assert.equal(await packExport.saveStickerExportArchive(archive), 'cancelled');
  assert.equal(deletedDirectories.length, 1, '取消保存后同样回收源文件');
  saveOutcome = 'saved';
}
{
  transferCalls.length = 0;
  deletedDirectories.length = 0;
  const plan = await packExport.buildStickerExportPlan([sticker({ id: 'pending-cat' })], '猫猫合集');
  const archive = await packExport.writeStickerExportArchive(plan);
  await packExport.shareStickerExportArchive(archive);
  assert.equal(transferCalls.at(-1).kind, 'share');
  assert.equal(transferCalls.at(-1).mimeType, 'application/zip');
  assert.equal(deletedDirectories.length, 1, '分享唤起成功后只回收已空的缓存目录');
}
{
  transferCalls.length = 0;
  deletedDirectories.length = 0;
  shareFailure = new Error('无法打开系统分享');
  const plan = await packExport.buildStickerExportPlan([sticker({ id: 'pending-cat' })], '猫猫合集');
  const archive = await packExport.writeStickerExportArchive(plan);
  await assert.rejects(() => packExport.shareStickerExportArchive(archive), /无法打开系统分享/);
  assert.equal(deletedDirectories.length, 1, '分享失败时立即清理源文件');
  shareFailure = null;
}
{
  transferCalls.length = 0;
  deletedDirectories.length = 0;
  writeFailure = new Error('写入失败');
  const plan = await packExport.buildStickerExportPlan([sticker({ id: 'pending-cat' })], '猫猫合集');
  await assert.rejects(() => packExport.writeStickerExportArchive(plan), /写入失败/);
  assert.equal(deletedDirectories.length, 1, '写入失败清理半成品目录');
  writeFailure = null;
}

// ── 保存示例 JSON ───────────────────────────────────────────────────────────
{
  transferCalls.length = 0;
  deletedDirectories.length = 0;
  assert.equal(await packExport.saveStickerPackExample(), 'saved');
  const save = transferCalls.at(-1);
  assert.equal(save.displayName, 'ravencat-stickers-example.json');
  assert.equal(save.mimeType, 'application/json');
  assert.equal(writtenTexts.get(save.sourceUri), packFormat.STICKER_PACK_JSON_EXAMPLE);
  assert.equal(deletedDirectories.length, 1);
}

console.log('表情包导入导出验证通过：四种来源解析、真实计数与重复区分、取消与逐项失败、暂存回收、'
  + '导出语义与缺图报告、清单往返、保存/分享所有权。');
