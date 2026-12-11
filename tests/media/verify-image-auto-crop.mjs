/** 验证无交互自动裁剪：居中裁剪矩形与比例、小图不放大、动态图单帧信息、失败清理与产物所有权。 */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { loadTypeScriptModule as load } from '../helpers/load-typescript-module.mjs';

// ---- 边界假实现：文件系统、尺寸读取、原生裁剪 ----
const files = new Map(); // uri -> Uint8Array
const dimensions = new Map(); // uri -> { width, height }
class FakeFile {
  constructor(uri) { this.uri = uri; }
  get exists() { return files.has(this.uri); }
  get size() { return files.get(this.uri)?.length ?? 0; }
  async bytes() {
    const bytes = files.get(this.uri);
    if (!bytes) throw new Error(`文件不存在：${this.uri}`);
    return bytes;
  }
  async base64() { return Buffer.from(await this.bytes()).toString('base64'); }
}
const fakeFileSystem = { File: FakeFile };

const JPEG = Uint8Array.from([255, 216, 255, 0, 0]);
const PNG = new Uint8Array(33);
PNG.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
const GIF = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0]);
const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0, 0, 0, 0, 0, 0, 0, 0]);
function seed(uri, bytes, width, height) {
  let encoded = Uint8Array.from(bytes);
  if (encoded[0] === 137) {
    const header = new DataView(encoded.buffer);
    header.setUint32(16, width); header.setUint32(20, height);
  } else if (encoded[0] === 255) {
    // JPEG：尺寸在 SOF 段，测试夹具按真实容器布局写入。
    const sof = Buffer.from([0xff, 0xc0, 0, 11, 8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
    sof.writeUInt16BE(height, 5);
    sof.writeUInt16BE(width, 7);
    encoded = Uint8Array.from(Buffer.concat([Buffer.from(encoded.slice(0, 2)), sof]));
  } else if (encoded[0] === 0x47) {
    // GIF：逻辑屏幕描述符给出画布宽高。
    const full = new Uint8Array(10);
    full.set(encoded);
    full[6] = width & 0xff; full[7] = (width >> 8) & 0xff;
    full[8] = height & 0xff; full[9] = (height >> 8) & 0xff;
    encoded = full;
  } else if (encoded[0] === 0x52) {
    // WebP：VP8X 块记录 24 位小端的「尺寸减一」画布。
    const vp8x = Buffer.from([0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    vp8x.writeUIntLE(width - 1, 12, 3);
    vp8x.writeUIntLE(height - 1, 15, 3);
    encoded = Uint8Array.from(Buffer.concat([Buffer.from(encoded.slice(0, 12)), vp8x]));
  }
  files.set(uri, encoded);
  dimensions.set(uri, { width, height });
}

// 原生裁剪假实现：记录 crop 矩形，按 crop 后的尺寸产出临时文件。
let manipulatorBehavior = {};
const crops = [];
const saves = [];
let tempCounter = 0;
let renderCalls = 0;
const fakeManipulator = {
  SaveFormat: { JPEG: 'jpeg', PNG: 'png', WEBP: 'webp' },
  ImageManipulator: {
    manipulate: (uri) => {
      const actions = [];
      const context = {
        release() {},
        crop(rect) { actions.push(rect); crops.push({ uri, rect }); return context; },
        renderAsync: async () => {
          renderCalls += 1;
          if (manipulatorBehavior.renderThrows?.(renderCalls)) throw new Error('原生渲染失败');
          const source = dimensions.get(uri);
          const rect = actions.at(-1) ?? { originX: 0, originY: 0, width: source.width, height: source.height };
          assert.ok(rect.originX + rect.width <= source.width && rect.originY + rect.height <= source.height,
            '裁剪矩形必须位于实际位图内');
          return {
            width: rect.width,
            height: rect.height,
            release() {},
            saveAsync: async ({ format }) => {
              if (manipulatorBehavior.saveThrows) throw new Error('原生保存失败');
              const output = `file:///cache/crop-${++tempCounter}.${format}`;
              files.set(output, Uint8Array.from([1, 2, 3]));
              dimensions.set(output, { width: rect.width, height: rect.height });
              saves.push({ uri, format, output });
              return { uri: output, width: rect.width, height: rect.height };
            },
          };
        },
      };
      return context;
    },
  },
};

// ---- 加载真实模块，边界替换为假实现 ----
const imageAnimation = load('src/platform/device/ImageAnimation.ts', { 'expo-file-system': fakeFileSystem });
const inspect = load('src/platform/device/InspectLocalImage.ts', {
  'expo-file-system': fakeFileSystem,
  '../../../modules/vision-image': { nativeVisionImage: { validateImageFile: async () => {} } },
  './ImageAnimation': imageAnimation,
});
const { cropImageToAspect } = load('src/platform/device/CropImageToAspect.ts', {
  './InspectLocalImage': inspect,
  'expo-image-manipulator': fakeManipulator,
});

// ---- 横图裁竖图：2000x1000 → 3:4，居中裁两侧 ----
seed('file:///wide.jpg', JPEG, 2000, 1000);
let result = await cropImageToAspect({ sourceUri: 'file:///wide.jpg', aspect: [3, 4] });
assert.deepEqual(crops.at(-1).rect, { originX: 625, originY: 0, width: 750, height: 1000 });
assert.deepEqual(saves.at(-1).format, 'jpeg', 'JPEG 源保持 JPEG 输出');
assert.deepEqual(result, {
  uri: saves.at(-1).output, width: 750, height: 1000,
  mimeType: 'image/jpeg', isAnimated: false, sourceWasAnimated: false,
});
assert.ok(files.has(result.uri), '成功产物保留，交由调用方清理');
assert.ok(files.has('file:///wide.jpg'), '原图不改动');

// ---- 竖图裁横图：1000x2000 → 4:3，居中裁上下 ----
seed('file:///tall.png', PNG, 1000, 2000);
result = await cropImageToAspect({ sourceUri: 'file:///tall.png', aspect: [4, 3] });
assert.deepEqual(crops.at(-1).rect, { originX: 0, originY: 625, width: 1000, height: 750 });
assert.equal(result.mimeType, 'image/png');

// 带 EXIF 四分之一转的 JPEG：文件头仍是横图，Android 解码后的位图是竖图。
seed('file:///rotated.jpg', JPEG, 1200, 600);
dimensions.set('file:///rotated.jpg', { width: 600, height: 1200 });
result = await cropImageToAspect({ sourceUri: 'file:///rotated.jpg', aspect: [1, 1] });
assert.deepEqual(crops.at(-1).rect, { originX: 0, originY: 300, width: 600, height: 600 });
assert.deepEqual([result.width, result.height], [600, 600]);

// ---- 同宽高比：800x450 → 16:9，不执行 crop 动作，仅重编码出临时文件 ----
seed('file:///same.webp', WEBP, 800, 450);
const cropCount = crops.length;
result = await cropImageToAspect({ sourceUri: 'file:///same.webp', aspect: [16, 9] });
assert.equal(crops.length, cropCount, '比例已匹配时不下发 crop 动作');
assert.deepEqual([result.width, result.height], [800, 450]);
assert.equal(result.mimeType, 'image/webp', '静态 WebP 保持 WebP 输出');
assert.notEqual(result.uri, 'file:///same.webp', '产物是独立临时文件，不覆盖原图');

// ---- 小图裁大比例：100x100 → 16:9，只缩小不放大 ----
seed('file:///small.jpg', JPEG, 100, 100);
result = await cropImageToAspect({ sourceUri: 'file:///small.jpg', aspect: [16, 9] });
assert.deepEqual(crops.at(-1).rect, { originX: 0, originY: 22, width: 100, height: 56 });
assert.ok(result.width <= 100 && result.height <= 100, '小图不被放大');

// ---- 动态图：输出一张 PNG 单帧并明确标注来源 ----
seed('file:///animated.gif', GIF, 400, 400);
const beforeCrop = saves.length;
result = await cropImageToAspect({ sourceUri: 'file:///animated.gif', aspect: [1, 2] });
assert.equal(saves.length, beforeCrop + 1, '只保存最终的单帧裁剪产物');
assert.equal(saves.at(-1).format, 'png');
assert.deepEqual(crops.at(-1).rect, { originX: 100, originY: 0, width: 200, height: 400 });
assert.equal(result.mimeType, 'image/png');
assert.equal(result.isAnimated, false);
assert.equal(result.sourceWasAnimated, true, '明确告知来源是动态图');
assert.ok(files.has(result.uri), '成功产物保留给调用方');
assert.ok(files.has('file:///animated.gif'), '动态原图不改动');

// ---- 失败清理：裁剪渲染失败时无落盘产物，错误包装为图片读取错误 ----
seed('file:///broken.gif', GIF, 300, 200);
// 首帧在内存中解码成功，接着裁剪失败。
const renderBase = renderCalls;
manipulatorBehavior = { renderThrows: (call) => call === renderBase + 2 };
const beforeFailure = saves.length;
await assert.rejects(
  cropImageToAspect({ sourceUri: 'file:///broken.gif', aspect: [1, 1] }),
  (error) => error.name === 'ImageFileReadError',
);
assert.equal(saves.length, beforeFailure, '失败后没有写出中间或最终产物');

// ---- 静态图保存失败：不产出新文件，错误包装传播 ----
seed('file:///savefail.jpg', JPEG, 640, 480);
manipulatorBehavior = { saveThrows: true, renderThrows: () => false };
const cacheBefore = [...files.keys()].filter((uri) => uri.includes('/cache/crop-')).length;
await assert.rejects(
  cropImageToAspect({ sourceUri: 'file:///savefail.jpg', aspect: [4, 3] }),
  (error) => error.name === 'ImageFileReadError' && /裁剪失败/.test(error.message),
);
assert.equal([...files.keys()].filter((uri) => uri.includes('/cache/crop-')).length, cacheBefore,
  '保存失败不遗留输出文件');
manipulatorBehavior = {};

// ---- 输入边界：复用 inspectLocalImage 契约，不复制检查逻辑 ----
await assert.rejects(
  cropImageToAspect({ sourceUri: 'file:///missing.jpg', aspect: [1, 1] }),
  /找不到图片文件/,
);
seed('file:///oversize.jpg', JPEG, 9000, 100);
// 单边 9000 不再是文件边界错误：供应商尺寸限制属于请求组装，裁剪按真实尺寸正常工作。
result = await cropImageToAspect({ sourceUri: 'file:///oversize.jpg', aspect: [1, 1] });
assert.deepEqual(crops.at(-1).rect, { originX: 4450, originY: 0, width: 100, height: 100 });
await assert.rejects(
  cropImageToAspect({ sourceUri: 'file:///wide.jpg', aspect: [0, 1] }),
  /比例必须为正数/,
);
await assert.rejects(
  cropImageToAspect({ sourceUri: 'file:///wide.jpg', aspect: [Number.NaN, 1] }),
  /比例必须为正数/,
);

console.log('自动裁剪：横竖互换、同比例、小图不放大、动态图单帧、失败清理与输入边界验证通过。');
