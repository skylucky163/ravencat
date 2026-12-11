import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { loadTypeScriptModule as load } from '../helpers/load-typescript-module.mjs';

// 请求层的尺寸裁决只信任文件边界随图传来的元数据；测试用假缩放执行核对预算与报文。
const vision = load('src/platform/ai/VisionRequestImages.ts', {
  '@shared/runtime/abortSignal': load('src/shared/runtime/abortSignal.ts'),
  '@shared/runtime/RuntimeSlot': load('src/shared/runtime/RuntimeSlot.ts'),
});
const {
  configureVisionRequestImageResizer,
  visionRequestImageLimits,
  countRequestImages,
  stripVisionImageSourceMetadata,
} = vision;
const { BaseAIClient } = load('src/platform/ai/BaseAIClient.ts', {
  './VisionRequestImages': vision,
  './OpenAIMessageDecoder': load('src/platform/ai/OpenAIMessageDecoder.ts'),
  './reasoning': load('src/platform/ai/reasoning.ts'),
  './HttpExchangeCapture': { beginAIHttpCapture: async () => null },
  './baseUrl': load('src/platform/ai/baseUrl.ts'),
  './errorMapping': load('src/platform/ai/errorMapping.ts'),
});

const sourceSizes = new Map();
const dataUrl = (mime, width, height) => {
  const url = `data:${mime};base64,${Buffer.from(`${width}x${height}`).toString('base64')}`;
  sourceSizes.set(url, { width, height });
  return url;
};
const meta = (url, mime) => ({ mimeType: mime, ...sourceSizes.get(url), byteSize: 1024 });
const imageParts = (...entries) => ({ role: 'user', content: entries.map(([url, metadata]) => ({
  type: 'image_url', image_url: { url }, ...(metadata ? { sourceMetadata: metadata } : {}),
})) });

let resizeCommands = [];
let onResize;
configureVisionRequestImageResizer(async (command, signal) => {
  resizeCommands.push(command);
  onResize?.();
  if (signal?.aborted) throw signal.reason ?? new Error('Operation aborted');
  const source = sourceSizes.get(command.dataUrl);
  assert.ok(source, '只缩放文件边界确认过的内联图');
  // 模拟设备缩放：先按单边上限等比缩小，再按像素总量收敛，保留画面比例。
  let { width, height } = source;
  const edgeScale = command.maxEdge / Math.max(width, height);
  if (edgeScale < 1) { width = Math.round(width * edgeScale); height = Math.round(height * edgeScale); }
  const pixelScale = Math.sqrt(command.maxPixels / (width * height));
  if (pixelScale < 1) { width = Math.round(width * pixelScale); height = Math.round(height * pixelScale); }
  const resized = `data:image/jpeg;base64,RESIZED_${width}x${height}`;
  sourceSizes.set(resized, { width, height });
  return { dataUrl: resized, width, height, byteSize: 128 };
});

const oversizedJpeg = dataUrl('image/jpeg', 8256, 5504);
const oversizedPng = dataUrl('image/png', 8256, 5504);
const longScreenshot = dataUrl('image/png', 1080, 6000);
const small = dataUrl('image/png', 450, 450);
const remote = 'https://images.example/screenshot.png';

assert.deepEqual(visionRequestImageLimits('api.deepseek.com', 14), { maxEdge: 8192, maxPixels: 1300 ** 2 });
assert.deepEqual(visionRequestImageLimits('api.deepseek.com', 15), { maxEdge: 4096, maxPixels: 1300 ** 2 });
assert.equal(visionRequestImageLimits('relay.example', 20), null);

const answer = { id: 'reply', choices: [{ message: { content: '看到了' }, finish_reason: 'stop' }] };
const sse = `data: ${JSON.stringify({ ...answer, choices: [{ delta: answer.choices[0].message, finish_reason: 'stop' }] })}\r\n\r\ndata: [DONE]\r\n\r\n`;
const savedFetch = globalThis.fetch;
const savedXHR = globalThis.XMLHttpRequest;
const requests = [];
const client = new BaseAIClient({ baseURL: 'https://api.deepseek.com', apiKey: 'test', model: 'deepseek-chat' });
const options = { allowImageContentFallback: false };
const flatten = (body) => body.messages.flatMap((message) => [...JSON.stringify(message).matchAll(/sourceMetadata/g)]);

try {
  globalThis.fetch = async (_, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    return new Response(body.stream ? sse : JSON.stringify(answer));
  };
  class MockXHR {
    open() {} setRequestHeader() {} abort() {}
    send(body) {
      requests.push(JSON.parse(body));
      queueMicrotask(() => {
        this.status = 200; this.responseText = sse;
        this.onprogress?.(); this.onload();
      });
    }
  }
  const messages = [
    imageParts([small, meta(small, 'image/png')]),
    imageParts([oversizedJpeg, meta(oversizedJpeg, 'image/jpeg')], [oversizedJpeg, meta(oversizedJpeg, 'image/jpeg')],
      [oversizedPng, meta(oversizedPng, 'image/png')], [remote]),
  ];
  for (const transport of ['complete', 'fetch', 'xhr']) {
    globalThis.XMLHttpRequest = transport === 'xhr' ? MockXHR : undefined;
    requests.length = 0;
    resizeCommands = [];
    const response = transport === 'complete' ? await client.chat(messages, options)
      : await client.chatStreamWithTools(messages, [], options);
    assert.equal(response.success, true, `${transport} 请求成功`);
    assert.equal(requests.length, 1);
    const outgoing = requests[0].messages;
    // 小图与未超限图保持原图；同一张超限图只缩放一次。出站报文已剥离内部元数据。
    assert.deepEqual(outgoing[0].content.map((part) => part.image_url.url),
      messages[0].content.map((part) => part.image_url.url));
    const [firstJpeg, secondJpeg, pngCopy, external] = outgoing[1].content.map((part) => part.image_url.url);
    assert.notEqual(firstJpeg, oversizedJpeg);
    assert.equal(firstJpeg, secondJpeg);
    assert.notEqual(pngCopy, oversizedPng);
    assert.equal(external, remote);
    assert.deepEqual(messages[1].content.map((part) => part.image_url.url),
      [oversizedJpeg, oversizedJpeg, oversizedPng, remote], '原消息不被改写');
    assert.equal(resizeCommands.length, 2);
    assert.deepEqual(resizeCommands.map((command) => command.maxEdge), [8192, 8192]);
    for (const resized of [firstJpeg, pngCopy]) {
      const { width, height } = sourceSizes.get(resized);
      assert.ok(Math.max(width, height) <= 8192 && width * height <= 1300 ** 2, '缩到接口预算内');
      assert.ok(Math.abs(width / height - 8256 / 5504) < 0.01, '保留画面比例');
    }
    // 内部元数据不得进入出站报文。
    assert.equal(flatten(requests[0]).length, 0, '出站报文不携带 sourceMetadata');
  }

  // 14 张：前序工具轮 13 张附图与本轮长图共用 8192 阈值，6000 长边不缩。
  const earlier = imageParts(...Array.from({ length: 13 }, () => [small, meta(small, 'image/png')]));
  const latest = imageParts([longScreenshot, meta(longScreenshot, 'image/png')]);
  resizeCommands = [];
  await client.chat([earlier, latest], options);
  assert.equal(resizeCommands.length, 0);
  assert.equal(requests.at(-1).messages[1].content[0].image_url.url, longScreenshot);

  // 15 张（外链也计数）：阈值降为 4096，本轮超限图才生成请求副本。
  resizeCommands = [];
  await client.chat([earlier, imageParts([remote]), latest], options);
  assert.equal(resizeCommands.length, 1);
  assert.equal(resizeCommands[0].maxEdge, 4096);
  const { width, height } = sourceSizes.get(requests.at(-1).messages[2].content[0].image_url.url);
  assert.ok(height <= 4096 && width * height <= 1300 ** 2);

  // 没有文件边界元数据的内联图不在请求层猜测尺寸。
  resizeCommands = [];
  await client.chat([imageParts([oversizedJpeg])], options);
  assert.equal(resizeCommands.length, 0);
  assert.equal(requests.at(-1).messages[0].content[0].image_url.url, oversizedJpeg);

  // 中转与未知接口不套用供应商限制，但内部元数据仍然剥离。
  const relay = new BaseAIClient({ ...client.config, baseURL: 'https://relay.example' });
  resizeCommands = [];
  await relay.chat([imageParts([oversizedJpeg, meta(oversizedJpeg, 'image/jpeg')])], options);
  assert.equal(resizeCommands.length, 0);
  const relayPart = requests.at(-1).messages[0].content[0];
  assert.equal(relayPart.image_url.url, oversizedJpeg);
  assert.equal('sourceMetadata' in relayPart, false);

  // 缩放途中取消：请求不发出，错误按取消语义上抛。
  const controller = new AbortController();
  onResize = () => controller.abort();
  const before = requests.length;
  await assert.rejects(
    client.chat([imageParts([oversizedJpeg, meta(oversizedJpeg, 'image/jpeg')])], { ...options, signal: controller.signal }),
    (error) => /abort/i.test(String(error?.name)) || /abort/i.test(String(error?.message)),
  );
  assert.equal(requests.length, before);
  onResize = undefined;

  assert.equal(countRequestImages(messages), 5);
  const plain = imageParts([small]);
  const stripped = stripVisionImageSourceMetadata([...messages, plain]);
  assert.equal(stripped.flatMap((m) => flatten({ messages: [m] })).length, 0);
  assert.equal(stripped[2], plain, '无元数据的消息保持原引用');
} finally {
  globalThis.fetch = savedFetch;
  globalThis.XMLHttpRequest = savedXHR;
}
console.log('视觉请求图片通过：元数据裁决、15 图两档、三种传输、出站剥离、中转不套用与取消语义。');
