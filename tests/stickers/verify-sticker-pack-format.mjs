/** 表情包清单格式：解析、序列化、链接粘贴与转换说明的行为验证。 */
import assert from 'node:assert/strict';
import { loadTypeScriptModule as load } from '../helpers/load-typescript-module.mjs';

const stickerDomain = load('src/features/stickers/domain/Sticker.ts');
const format = load('src/features/stickers/domain/StickerPackFormat.ts', {
  './Sticker': stickerDomain,
});
const {
  parseStickerPack,
  parseStickerLinks,
  serializeStickerPack,
  STICKER_PACK_JSON_EXAMPLE,
  STICKER_PACK_FORMAT_HELP,
  STICKER_PACK_CONVERSION_PROMPT,
} = format;
const MAX = stickerDomain.STICKER_LIBRARY_MAX_COUNT;

function expectFormatError(action, patterns, absent = []) {
  assert.throws(action, (error) => {
    assert.ok(error instanceof Error, '格式错误必须是 Error');
    assert.match(error.message, /^表情包格式错误：/, '错误信息应可直接展示');
    for (const pattern of patterns) {
      if (typeof pattern === 'string') assert.ok(error.message.includes(pattern), `错误信息缺少：${pattern}`);
      else assert.match(error.message, pattern);
    }
    for (const text of absent) {
      assert.ok(!error.message.includes(text), `错误信息不应回显：${text}`);
    }
    return true;
  });
}

function manifest(entry, extra = {}) {
  return JSON.stringify({
    format: 'ravencat-stickers',
    version: 1,
    name: '猫猫合集',
    stickers: [entry],
    ...extra,
  });
}

// 1. 标准示例与导出接口
assert.equal(typeof parseStickerPack, 'function');
assert.equal(typeof parseStickerLinks, 'function');
assert.equal(typeof serializeStickerPack, 'function');
const exampleDoc = JSON.parse(STICKER_PACK_JSON_EXAMPLE);
assert.equal(exampleDoc.format, 'ravencat-stickers');
assert.equal(exampleDoc.version, 1);
assert.equal(exampleDoc.name, '猫猫合集');
const examplePack = parseStickerPack(STICKER_PACK_JSON_EXAMPLE, 'json');
assert.equal(examplePack.name, '猫猫合集');
assert.deepEqual(examplePack.stickers, [
  {
    url: 'https://example.com/cat.gif',
    name: '委屈猫猫',
    description: '撒娇求安慰',
    tags: ['撒娇', '委屈'],
    emotion: '委屈',
  },
]);
assert.equal(parseStickerPack(`\uFEFF${STICKER_PACK_JSON_EXAMPLE}`, 'json').name, '猫猫合集', '允许 UTF-8 BOM');

// 2. 名称与含义独立，保留含义内部空格、签名参数、原始行号和重复项。
const signed = 'https://img.example.com/cat.gif?x=1&signature=rawSig%2B123';
const pasted = parseStickerLinks(`\n  委屈猫猫   撒娇 求安慰   ${signed}  \r\n\n猫咪\t${signed}\n`);
assert.deepEqual(pasted, [
  { url: signed, name: '委屈猫猫', description: '撒娇 求安慰', lineNumber: 2 },
  { url: signed, name: '猫咪', lineNumber: 4 },
]);

// 3. 缺列、重复链接和不安全协议在下载前显示行号，不回显签名。
for (const invalid of [signed, '猫咪 开心', '猫咪 开心 错误链接']) {
  expectFormatError(() => parseStickerLinks(`\n猫 安慰 ${signed}\n${invalid}`), ['第 3 行'], ['rawSig']);
}
expectFormatError(() => parseStickerLinks(`${signed} https://example.com/other.gif`), ['第 1 行', '分行'], ['rawSig']);
expectFormatError(() => parseStickerLinks('猫猫 打招呼 http://example.com/bad.gif?signature=secretSig'),
  ['第 1 行', 'HTTPS'], ['secretSig', 'bad.gif']);
expectFormatError(() => parseStickerLinks(' \n\n '), ['链接']);
expectFormatError(
  () => parseStickerLinks(Array.from({ length: MAX + 1 }, (_, i) => `猫 开心 https://example.com/${i}.gif`).join('\n')),
  [`第 ${MAX + 1} 行`, String(MAX)],
);

// 4. 格式根节点与版本、名称、条目数量
const minimal = parseStickerPack(manifest({ url: 'https://example.com/a.gif', id: 'secret-id', groupId: 'g', embedding: [1] }), 'json');
assert.equal(minimal.name, '猫猫合集');
assert.deepEqual(minimal.stickers, [{ url: 'https://example.com/a.gif' }]);
for (const key of ['name', 'description', 'tags', 'emotion']) {
  assert.equal(Object.hasOwn(minimal.stickers[0], key), false, `缺失字段保持缺失：${key}`);
}
assert.equal(Object.hasOwn(parseStickerPack(manifest({ url: 'https://example.com/a.gif' }, { groupId: 'secret' }), 'json'), 'groupId'), false);
expectFormatError(() => parseStickerPack('not json', 'json'), ['JSON']);
expectFormatError(() => parseStickerPack('[]', 'json'), ['根节点']);
expectFormatError(() => parseStickerPack('null', 'json'), ['根节点']);
expectFormatError(() => parseStickerPack(manifest({ url: 'https://example.com/a.gif' }, { format: 'other' }), 'json'), ['format']);
expectFormatError(() => parseStickerPack(manifest({ url: 'https://example.com/a.gif' }, { version: 2 }), 'json'), ['版本', '2']);
expectFormatError(() => parseStickerPack(manifest({ url: 'https://example.com/a.gif' }, { version: '1' }), 'json'), ['版本']);
expectFormatError(() => parseStickerPack(manifest({ url: 'https://example.com/a.gif' }, { name: '' }), 'json'), ['name']);
expectFormatError(() => parseStickerPack(manifest({ url: 'https://example.com/a.gif' }, { name: 3 }), 'json'), ['name']);
expectFormatError(() => parseStickerPack(manifest({ url: 'https://example.com/a.gif' }, { stickers: {} }), 'json'), ['stickers']);
expectFormatError(() => parseStickerPack(manifest({ url: 'https://example.com/a.gif' }, { stickers: [] }), 'json'), ['stickers']);
expectFormatError(
  () => parseStickerPack(manifest({ url: 'https://example.com/a.gif' }, { stickers: Array.from({ length: MAX + 1 }, () => ({ url: 'https://example.com/a.gif' })) }), 'json'),
  [String(MAX)],
);

// 5. JSON 与 ZIP 来源互斥、字段类型、条目序号
expectFormatError(() => parseStickerPack(manifest({ file: 'images/001.gif' }), 'json'), ['第 1 条', 'url', 'file']);
expectFormatError(() => parseStickerPack(manifest({ url: 'https://example.com/a.gif', file: 'images/001.gif' }), 'json'), ['第 1 条']);
expectFormatError(() => parseStickerPack(manifest({ name: '没有链接' }), 'json'), ['第 1 条', 'url']);
expectFormatError(() => parseStickerPack(manifest({ url: 'http://example.com/a.gif' }), 'json'), ['第 1 条', 'HTTPS']);
expectFormatError(() => parseStickerPack(manifest({ url: 'not-a-url' }), 'json'), ['第 1 条']);
expectFormatError(() => parseStickerPack(manifest({ url: 123 }), 'json'), ['第 1 条', 'url']);
expectFormatError(() => parseStickerPack(manifest({ url: 'https://example.com/a b.gif' }), 'json'), ['第 1 条']);
expectFormatError(() => parseStickerPack(manifest('string-entry'), 'json'), ['第 1 条', '对象']);
expectFormatError(() => parseStickerPack(manifest({ url: 'https://example.com/a.gif', description: 1 }), 'json'), ['第 1 条', 'description']);
expectFormatError(() => parseStickerPack(manifest({ url: 'https://example.com/a.gif', emotion: null }), 'json'), ['第 1 条', 'emotion']);
expectFormatError(() => parseStickerPack(manifest({ url: 'https://example.com/a.gif', tags: 'tag' }), 'json'), ['第 1 条', 'tags']);
expectFormatError(() => parseStickerPack(manifest({ url: 'https://example.com/a.gif', tags: ['ok', 1] }), 'json'), ['第 1 条', 'tags']);
expectFormatError(() => parseStickerPack(manifest({ url: 'https://example.com/a.gif', name: '' }), 'json'), ['第 1 条', 'name']);
const secondInvalid = JSON.stringify({
  format: 'ravencat-stickers',
  version: 1,
  name: '猫猫合集',
  stickers: [{ url: 'https://example.com/ok.gif' }, { url: 'https://example.com/bad.gif', tags: [false] }],
});
expectFormatError(() => parseStickerPack(secondInvalid, 'json'), ['第 2 条', 'tags']);

// 6. ZIP 清单只接受 images/ 下单层文件，拒绝路径非法与联网 url
const zipManifest = JSON.stringify({
  format: 'ravencat-stickers',
  version: 1,
  name: '离线猫猫',
  stickers: [{ file: 'images/001.gif', name: '猫猫', description: '委屈', id: 'x' }],
});
const zipPack = parseStickerPack(zipManifest, 'zip');
assert.deepEqual(zipPack, { name: '离线猫猫', stickers: [{ file: 'images/001.gif', name: '猫猫', description: '委屈' }] });
assert.equal(Object.hasOwn(zipPack.stickers[0], 'url'), false);
expectFormatError(() => parseStickerPack(manifest({ url: 'https://example.com/a.gif' }), 'zip'), ['第 1 条', 'file', 'url']);
expectFormatError(() => parseStickerPack(manifest({ file: 'images/001.gif', url: 'https://example.com/a.gif' }), 'zip'), ['第 1 条']);
expectFormatError(() => parseStickerPack(manifest({ name: '无文件' }), 'zip'), ['第 1 条', 'file']);
const badFiles = [
  '../secret.gif',
  'images/../secret.gif',
  '/images/001.gif',
  'images\\001.gif',
  'images/nested/001.gif',
  'other/001.gif',
  'images/',
  'images/.',
  'images/..',
  'images/a..b.gif',
  'images/001.gif\u0000',
  'C:/images/001.gif',
];
for (const file of badFiles) {
  expectFormatError(() => parseStickerPack(manifest({ file }), 'zip'), ['第 1 条']);
}
expectFormatError(() => parseStickerPack(manifest({ file: 42 }), 'zip'), ['第 1 条', 'file']);

// 7. 序列化：显式公开字段、不泄漏私有信息、语义往返
const exported = serializeStickerPack({
  name: ' 猫猫合集 ',
  groupId: 'secret-group',
  ownerAssistantId: 'secret-owner',
  stickers: [
    {
      url: 'https://example.com/a.gif?sig=abc',
      name: ' 猫猫 ',
      description: ' 开心 ',
      tags: ['开心', '开心', ' 猫 '],
      emotion: '开心',
      id: 'secret-sticker-id',
      mediaAssetId: 'secret-media-id',
      groupId: 'secret-entry-group',
      embedding: [0.123456, 0.654321],
      semanticRevision: 7,
    },
    { url: 'https://example.com/b.gif', description: '委屈', nested: { secret: 'hidden' } },
    { url: 'https://example.com/c.gif' },
  ],
});
for (const secret of ['secret-group', 'secret-owner', 'secret-sticker-id', 'secret-media-id', 'secret-entry-group', '0.123456', 'semanticRevision', 'nested', 'hidden']) {
  assert.ok(!exported.includes(secret), `序列化不应泄漏：${secret}`);
}
const exportedDoc = JSON.parse(exported);
assert.deepEqual(Object.keys(exportedDoc).sort(), ['format', 'name', 'stickers', 'version']);
assert.equal(exportedDoc.format, 'ravencat-stickers');
assert.equal(exportedDoc.version, 1);
assert.equal(exportedDoc.name, '猫猫合集');
assert.deepEqual(exportedDoc.stickers[0], {
  url: 'https://example.com/a.gif?sig=abc',
  name: '猫猫',
  description: '开心',
  tags: ['开心', '猫'],
  emotion: '开心',
});
assert.deepEqual(Object.keys(exportedDoc.stickers[0]), ['url', 'name', 'description', 'tags', 'emotion']);
assert.equal(Object.hasOwn(exportedDoc.stickers[2], 'description'), false, '不根据链接虚构描述');
const reimported = parseStickerPack(exported, 'json');
assert.deepEqual(reimported, {
  name: '猫猫合集',
  stickers: [
    {
      url: 'https://example.com/a.gif?sig=abc',
      name: '猫猫',
      description: '开心',
      tags: ['开心', '猫'],
      emotion: '开心',
    },
    { url: 'https://example.com/b.gif', description: '委屈' },
    { url: 'https://example.com/c.gif' },
  ],
});

const exportedZip = serializeStickerPack({
  name: '离线包',
  stickers: [
    { file: 'images/001.gif', name: '猫猫' },
    { file: 'images/002.png', description: '委屈', tags: [] },
  ],
});
const exportedZipDoc = JSON.parse(exportedZip);
assert.equal(Object.hasOwn(exportedZipDoc.stickers[0], 'description'), false, '不根据文件名虚构描述');
assert.deepEqual(parseStickerPack(exportedZip, 'zip'), {
  name: '离线包',
  stickers: [
    { file: 'images/001.gif', name: '猫猫' },
    { file: 'images/002.png', description: '委屈', tags: [] },
  ],
});
expectFormatError(() => parseStickerPack(exportedZip, 'json'), ['第 1 条', 'file']);
expectFormatError(() => parseStickerPack(exported, 'zip'), ['第 1 条', 'url']);

// 8. 序列化输入校验
expectFormatError(
  () => serializeStickerPack({ name: '包', stickers: [{ url: 'https://example.com/a.gif', file: 'images/001.gif' }] }),
  ['第 1 条'],
);
expectFormatError(() => serializeStickerPack({ name: '包', stickers: [{ name: '只有名字' }] }), ['第 1 条']);
expectFormatError(() => serializeStickerPack({ name: '包', stickers: [{ url: 'http://example.com/a.gif' }] }), ['第 1 条', 'HTTPS']);
expectFormatError(() => serializeStickerPack({ name: '包', stickers: [{ file: 'images/../a.gif' }] }), ['第 1 条']);
expectFormatError(() => serializeStickerPack({ name: ' ', stickers: [{ url: 'https://example.com/a.gif' }] }), ['name']);
expectFormatError(() => serializeStickerPack({ name: '包', stickers: [] }), ['stickers']);
expectFormatError(
  () => serializeStickerPack({ name: '包', stickers: Array.from({ length: MAX + 1 }, () => ({ url: 'https://example.com/a.gif' })) }),
  [String(MAX)],
);

// 9. 帮助与转换提示词覆盖字段、限制、占位替换和不编造语义
for (const token of ['ravencat-stickers', 'version', 'name', 'stickers', 'url', 'description', 'tags', 'emotion', 'HTTPS', '占位', '替换', String(MAX), '编造']) {
  assert.ok(STICKER_PACK_FORMAT_HELP.includes(token), `帮助缺少：${token}`);
}
assert.ok(STICKER_PACK_FORMAT_HELP.includes('https://example.com/cat.gif'));
for (const token of ['ravencat-stickers', 'version', 'url', 'HTTPS', 'description', 'tags', 'emotion', '占位', '替换', '编造', '只输出一个合法的 JSON 对象', '不要输出 Markdown', 'file', String(MAX)]) {
  assert.ok(STICKER_PACK_CONVERSION_PROMPT.includes(token), `转换提示词缺少：${token}`);
}

console.log('verify-sticker-pack-format: 通过');
