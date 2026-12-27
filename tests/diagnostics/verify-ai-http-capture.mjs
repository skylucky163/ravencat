/** 在真实 Client 与捕获边界验证两层数据：原文完整留存 + 无正文详细安全摘要与三态统计。 */
import assert from 'node:assert/strict';
import { loadTypeScriptModule as load } from '../helpers/load-typescript-module.mjs';

const apiKey = 'sk-http-capture-private-key';
const records = [], requests = [], logs = [];
let captureEnabled = true, beginFailure = false, writeFailure = false;
const errorMapping = load('src/platform/ai/errorMapping.ts');
const summaryModule = load('src/platform/ai/HttpDiagnosticSummary.ts', {
  './errorMapping': errorMapping,
  './OpenAIMessageDecoder': load('src/platform/ai/OpenAIMessageDecoder.ts'),
});
const storeMock = { aiHttpDiagnostics: {
  async beginCapture() {
    if (beginFailure) throw new Error(`读取失败 ${apiKey}`);
    return captureEnabled ? 17 : null;
  },
  async record(exchange, key, generation) {
    assert.equal(key, apiKey);
    assert.equal(generation, 17);
    assert.equal(Object.hasOwn(exchange, 'headers'), false, '诊断契约不传递 Authorization header');
    assert.equal(Object.hasOwn(exchange, 'signal'), false, '内部 AbortSignal 不进入记录契约');
    if (writeFailure) throw new Error(`存储失败 ${apiKey}`);
    records.push(exchange);
  },
} };
const capture = load('src/platform/ai/HttpExchangeCapture.ts', {
  './HttpExchangeDiagnostics': storeMock, './HttpDiagnosticSummary': summaryModule,
});
const baseClientMocks = {
  './OpenAIMessageDecoder': load('src/platform/ai/OpenAIMessageDecoder.ts'),
  './reasoning': load('src/platform/ai/reasoning.ts'),
  './VisionRequestImages': load('src/platform/ai/VisionRequestImages.ts', {
    '@shared/runtime/abortSignal': load('src/shared/runtime/abortSignal.ts'),
    '@shared/runtime/RuntimeSlot': load('src/shared/runtime/RuntimeSlot.ts'),
  }),
  './HttpExchangeCapture': capture,
  './baseUrl': load('src/platform/ai/baseUrl.ts'),
  './errorMapping': errorMapping,
};
const { BaseAIClient } = load('src/platform/ai/BaseAIClient.ts', baseClientMocks);
let modelId = 0;
const client = (options = {}) => new BaseAIClient({
  baseURL: 'https://capture.example/v1', apiKey, model: `capture-${++modelId}`, maxTokens: 64,
  ...options,
});
const messages = [{ role: 'user', content: ' 原始请求\r\n下一行\u0000 ' }];
const privateTopic = '仅供收件 AI 知道的测试主题';
const mailMessages = [...messages, { role: 'system', content: `【未读邮件】\n{"id":81,"subject":"${privateTopic}"}` }];
const longingMessages = [...messages, { role: 'system', content: `以下是最近的牵挂\n${privateTopic}` }];
const completion = (content = '  原始回答\r\n下一行\u0000  ', finish = 'stop') => JSON.stringify({
  id: 'raw-reply', choices: [{ message: { content }, finish_reason: finish }],
});
const sse = ': provider comment\r\n\r\n'
  + `data: ${JSON.stringify({ choices: [{ delta: { content: ' 原始回答\r\n下一行\u0000 ' }, finish_reason: 'stop' }] })}\r\n\r\n`
  + 'data: [DONE]\r\n\r\n';
let responses = [];
const original = { fetch: globalThis.fetch, xhr: globalThis.XMLHttpRequest, log: console.log, warn: console.warn, error: console.error };
const rememberRequest = (url, body) => {
  assert.equal(typeof body, 'string');
  requests.push({ url, body });
};
const lastExchange = (raw, status = 200) => {
  const exchange = records.at(-1), request = requests.at(-1);
  assert.equal(exchange.requestBody, request.body, '记录的请求必须与实际送出的字符串逐字相同');
  assert.equal(exchange.url, request.url);
  assert.equal(exchange.responseBody, raw, '记录响应必须保持原始空白、换行和协议文本');
  assert.equal(exchange.status, status);
  assert.equal(exchange.method, 'POST');
  assert.equal(exchange.summary?.summaryVersion, 1);
  assert.equal(exchange.summary?.scope, 'chat');
  return exchange;
};

const directSummary = (patch = {}) => summaryModule.buildHttpDiagnosticSummary({
  scope: 'chat', transport: 'complete',
  requestBody: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: '合成' }], stream: false }),
  responseBody: completion('回答'), status: 200,
  startedAt: '2026-12-24T01:00:00.000Z', completedAt: '2026-12-24T01:00:01.250Z',
  ...patch,
});

try {
  console.log = console.warn = console.error = (...args) => logs.push(args);
  globalThis.XMLHttpRequest = undefined;
  globalThis.fetch = async (url, options) => {
    rememberRequest(url, options.body);
    assert.equal(options.headers.Authorization, `Bearer ${apiKey}`);
    const next = responses.shift();
    assert.ok(next, '测试未提供网络响应');
    if (next.error) throw next.error;
    if (next.chunks) {
      let index = 0;
      return new Response(new ReadableStream({ pull(controller) {
        if (index < next.chunks.length) controller.enqueue(next.chunks[index++]);
        else if (next.readError) controller.error(next.readError);
        else if (next.holdOpen) return new Promise(() => {});
        else controller.close();
      } }), { status: next.status ?? 200 });
    }
    return new Response(next.raw, { status: next.status ?? 200 });
  };

  for (const method of ['chat', 'chatWithTools']) {
    const raw = ` \n${completion()}\t`;
    responses.push({ raw });
    const result = await client()[method](messages, []);
    assert.equal(result.success, true);
    assert.equal(result.text, '原始回答\n下一行');
    const exchange = lastExchange(raw);
    assert.equal(exchange.transport, 'complete');
    assert.equal(exchange.error, null);
    assert.equal(exchange.summary.errorCategory, 'none');
  }

  // 普通、邮件、未读邮件、思念上下文一视同仁：原文完整保存，第一层摘要不含任何正文。
  for (const [label, inputMessages] of [
    ['普通', messages], ['邮件', [...messages, { role: 'user', content: privateTopic }]],
    ['未读邮件', mailMessages], ['思念', longingMessages],
  ]) {
    const raw = completion(`回答复述${label}${privateTopic}`);
    responses.push({ raw });
    const result = await client({ reasoningEffort: 'high' }).chat(inputMessages);
    assert.equal(result.success, true);
    const exchange = lastExchange(raw);
    assert.equal(exchange.requestBody, requests.at(-1).body, `${label}原文完整保留`);
    assert.ok(exchange.responseBody.includes(privateTopic), `${label}响应完整保留`);
    assert.equal(exchange.summary.errorCategory, 'none');
    assert.equal(exchange.summary.request.reasoningEffort.state, 'value');
    assert.ok(!JSON.stringify(exchange.summary).includes(privateTopic), '摘要绝不包含正文或邮件/思念内容');
  }

  // HTTP 200 的数值缺失不能用业务 ChatResponse 的 || 0 代替：无 usage 时业务 token 为 0，但摘要为 absent。
  {
    responses.push({ raw: completion('无用量') });
    const result = await client().chat(messages);
    assert.equal(result.success, true);
    assert.equal(result.promptTokens, 0);
    const res = lastExchange(records.at(-1).responseBody).summary.response;
    assert.equal(res.usageReported, false);
    assert.deepEqual(res.promptTokens, { state: 'absent' });
    assert.deepEqual(res.cachedTokens, { state: 'absent' });
  }

  // 纯函数摘要：请求侧思考参数组、嵌套参数、0、角色/图片/工具计数、工具选择与历史回放计数。
  {
    const requestBody = JSON.stringify({
      model: 'm', stream: false, reasoning_effort: 'high',
      reasoning: { effort: 'low', enabled: true, exclude: false },
      thinking: { type: 'enabled' }, enable_thinking: false,
      temperature: 0, max_tokens: 0,
      messages: [
        { role: 'system', content: '系统提示' },
        { role: 'user', content: [{ type: 'text', text: '看图' }, { type: 'image_url', image_url: { url: 'https://img.example/1.png' } }] },
        { role: 'assistant', content: 'a1', reasoning_content: '' },
        { role: 'assistant', content: 'a2', reasoning_details: [{ type: 'reasoning.encrypted', data: 'SYNTH_CIPHER_SECRET' }] },
        { role: 'tool', tool_call_id: 't1', content: '工具结果' },
      ],
      tools: [{ type: 'function', function: { name: 'SYNTH_TOOL_FN_NAME', description: 'd', parameters: { type: 'object' } } }],
      tool_choice: { type: 'function', function: { name: 'SYNTH_TOOL_FN_NAME' } },
    });
    const s = directSummary({ requestBody });
    assert.equal(s.durationMs, 1250);
    assert.deepEqual(s.request.stream, { state: 'value', value: false });
    assert.deepEqual(s.request.reasoningEffort, { state: 'value', value: 'high' });
    assert.deepEqual(s.request.reasoningObjectEffort, { state: 'value', value: 'low' });
    assert.deepEqual(s.request.reasoningObjectEnabled, { state: 'value', value: true });
    assert.deepEqual(s.request.reasoningObjectExclude, { state: 'value', value: false });
    assert.deepEqual(s.request.thinkingType, { state: 'value', value: 'enabled' });
    assert.deepEqual(s.request.enableThinking, { state: 'value', value: false });
    assert.deepEqual(s.request.temperature, { state: 'value', value: 0 });
    assert.deepEqual(s.request.topP, { state: 'absent' });
    assert.deepEqual(s.request.maxTokens, { state: 'value', value: 0 });
    assert.deepEqual(s.request.maxCompletionTokens, { state: 'absent' });
    assert.deepEqual(s.request.messageCount, { state: 'value', value: 5 });
    assert.deepEqual(s.request.roleCounts, { state: 'value', value: { system: 1, user: 1, assistant: 2, tool: 1, other: 0 } });
    assert.deepEqual(s.request.imageCount, { state: 'value', value: 1 });
    assert.deepEqual(s.request.toolsCount, { state: 'value', value: 1 });
    assert.deepEqual(s.request.toolChoiceType, { state: 'value', value: 'function' });
    assert.deepEqual(s.request.assistantReasoningContentCount, { state: 'value', value: 1 });
    assert.deepEqual(s.request.assistantReasoningDetailsCount, { state: 'value', value: 1 });
    assert.deepEqual(s.request.assistantSignatureOrEncryptedCount, { state: 'value', value: 1 });
    assert.ok(!JSON.stringify(s).includes('SYNTH_CIPHER_SECRET') && !JSON.stringify(s).includes('SYNTH_TOOL_FN_NAME'));

    const richResponse = JSON.stringify({
      id: 'msg-rich', usage: { prompt_tokens: 120, completion_tokens: 0, total_tokens: 120, prompt_tokens_details: { cached_tokens: 0 } },
      choices: [{ finish_reason: 'tool_calls', message: { content: '', reasoning_content: '', reasoning_details: [{ type: 'encrypted' }], thought_signature: 'SIG_SECRET', tool_calls: [{ id: '1', type: 'function', function: { name: 'SYNTH_TOOL_FN_NAME', arguments: '{}' } }] } }],
    });
    const rs = directSummary({ responseBody: richResponse });
    assert.deepEqual(rs.response.contentChars, { state: 'value', value: 0 });
    assert.deepEqual(rs.response.reasoningChars, { state: 'value', value: 0 });
    assert.equal(rs.response.hasReasoningContentField, true);
    assert.equal(rs.response.hasReasoningDetails, true);
    assert.deepEqual(rs.response.hasSignatureOrEncryptedDetail, { state: 'value', value: true });
    assert.deepEqual(rs.response.toolCallCount, { state: 'value', value: 1 });
    assert.equal(rs.response.toolCallsMissingForFinishReason, false);
    assert.deepEqual(rs.response.cachedTokens, { state: 'value', value: 0 });
    assert.deepEqual(rs.response.completionTokens, { state: 'value', value: 0 });
    assert.ok(!JSON.stringify(rs).includes('SIG_SECRET') && !JSON.stringify(rs).includes('SYNTH_TOOL_FN_NAME'));

    const noUsage = directSummary({ responseBody: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: null } }] }) });
    assert.deepEqual(noUsage.response.contentChars, { state: 'absent' });
    assert.deepEqual(noUsage.response.reasoningChars, { state: 'absent' });
    assert.deepEqual(noUsage.response.toolCallCount, { state: 'absent' });
    assert.equal(noUsage.response.usageReported, false);
    assert.deepEqual(noUsage.response.promptTokens, { state: 'absent' });

    const fallbackCache = directSummary({ responseBody: JSON.stringify({
      usage: { prompt_cache_hit_tokens: 0 },
      choices: [{ message: { content: 'x' } }],
    }) });
    assert.deepEqual(fallbackCache.response.cachedTokens, { state: 'value', value: 0 });
    const priorityCache = directSummary({ responseBody: JSON.stringify({
      usage: { prompt_tokens_details: { cached_tokens: 3 }, prompt_cache_hit_tokens: 9 },
      choices: [{ message: { content: 'x' } }],
    }) });
    assert.deepEqual(priorityCache.response.cachedTokens, { state: 'value', value: 3 });

    const invalidTokens = directSummary({ responseBody: JSON.stringify({
      usage: { prompt_tokens: -1, completion_tokens: 1.5, total_tokens: 10, prompt_tokens_details: { cached_tokens: -2 } },
      choices: [{ message: { content: 'x' } }],
    }) });
    assert.deepEqual(invalidTokens.response.promptTokens, { state: 'not_collected' });
    assert.deepEqual(invalidTokens.response.completionTokens, { state: 'not_collected' });
    assert.deepEqual(invalidTokens.response.totalTokens, { state: 'value', value: 10 });
    assert.deepEqual(invalidTokens.response.cachedTokens, { state: 'not_collected' });
    assert.equal(summaryModule.isAIHttpDiagnosticSummary(invalidTokens), true);
    const invalidFallbackCache = directSummary({ responseBody: JSON.stringify({
      usage: { prompt_cache_hit_tokens: -7 }, choices: [{ message: { content: 'x' } }],
    }) });
    assert.deepEqual(invalidFallbackCache.response.cachedTokens, { state: 'not_collected' });
    assert.equal(summaryModule.isAIHttpDiagnosticSummary(invalidFallbackCache), true);

    const nonJson = directSummary({ responseBody: '<html>SYNTH_HTML_BODY</html>', status: 502, error: new Error('HTTP 502') });
    assert.equal(nonJson.errorCategory, 'http');
    assert.deepEqual(nonJson.response.contentChars, { state: 'not_collected' });
    assert.deepEqual(nonJson.response.toolCallCount, { state: 'not_collected' });
    assert.deepEqual(nonJson.response.finishReason, { state: 'not_collected' });
    assert.ok(!JSON.stringify(nonJson).includes('SYNTH_HTML_BODY'));

    const malformedFallback = summaryModule.buildHttpDiagnosticSummary({
      scope: 'chat', transport: 'complete', requestBody: '{}', responseBody: {},
    });
    assert.equal(summaryModule.isAIHttpDiagnosticSummary(malformedFallback), true);
  }

  // 非流式 finish_reason=tool_calls 但工具为空：业务在捕获后失败，捕获摘要仍能标出缺失标志。
  {
    responses.push({ raw: JSON.stringify({ id: 'empty-tools', choices: [{ finish_reason: 'tool_calls', message: { content: '前言', tool_calls: [] } }] }) });
    const result = await client().chatWithTools(messages, []);
    assert.equal(result.success, false);
    const exchange = lastExchange(records.at(-1).responseBody);
    assert.equal(exchange.status, 200);
    assert.deepEqual(exchange.summary.response.finishReason, { state: 'value', value: 'tool_calls' });
    assert.deepEqual(exchange.summary.response.toolCallCount, { state: 'value', value: 0 });
    assert.equal(exchange.summary.response.toolCallsMissingForFinishReason, true);

    responses.push({ raw: JSON.stringify({ id: 'no-tools-key', choices: [{ finish_reason: 'tool_calls', message: { content: '前言' } }] }) });
    await client().chatWithTools(messages, []);
    const missingKey = lastExchange(records.at(-1).responseBody);
    assert.deepEqual(missingKey.summary.response.toolCallCount, { state: 'absent' });
    assert.equal(missingKey.summary.response.toolCallsMissingForFinishReason, true);
  }

  // 非流式 HTTP 错误体只有顶层 code（无 error/message 字段）时也透传 status 提取安全错误码。
  for (const [status, body] of [[429, '{"code":"rate_limit_exceeded"}'], [500, '{"code":"rate_limit_exceeded"}']]) {
    responses.push({ raw: body, status });
    assert.equal((await client().chat(messages)).success, false);
    const exchange = lastExchange(body, status);
    assert.equal(exchange.summary.providerErrorCode, 'rate_limit_exceeded');
    assert.equal(exchange.summary.errorCategory, 'http');
  }

  // 流式工具调用按 index 跨 delta 与 message 快照去重（纯摘要层验证快照分支）。
  {
    const snapshotSse = [
      { id: 'sse-msg-9', choices: [{ delta: { tool_calls: [{ index: 1, id: 't-b', function: { arguments: 'part' } }] } }] },
      { id: 'sse-msg-9', choices: [{ message: { tool_calls: [{ index: 0, id: 't-a' }, { index: 1, id: 't-b' }] } }] },
    ].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n';
    const pure = directSummary({ transport: 'stream', responseBody: snapshotSse });
    assert.deepEqual(pure.response.toolCallCount, { state: 'value', value: 2 });

    const encode = value => new TextEncoder().encode(value);
    const toolSse = [
      { id: 'sse-msg-9', choices: [{ delta: { tool_calls: [{ index: 1, id: 't-b', type: 'function', function: { name: 'b', arguments: '{"x":' } }] } }] },
      { id: 'sse-msg-9', choices: [{ delta: { tool_calls: [{ index: 0, id: 't-a', type: 'function', function: { name: 'a', arguments: '{"a":' } }] } }] },
      { id: 'sse-msg-9', choices: [{ delta: { tool_calls: [{ index: 1, function: { arguments: '1}' } }] } }] },
      { id: 'sse-msg-9', choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '2}' } }] } }] },
      { id: 'sse-msg-9', choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 5, completion_tokens: 0, total_tokens: 5, prompt_tokens_details: { cached_tokens: 0 } } },
    ].map(frame => `data: ${JSON.stringify(frame)}\r\n\r\n`).join('') + 'data: [DONE]\r\n\r\n';
    responses.push({ chunks: [encode(toolSse)] });
    const result = await client().chatStreamWithTools(messages, []);
    assert.equal(result.success, true);
    const exchange = lastExchange(toolSse);
    assert.equal(exchange.summary.response.toolCallCount.state, 'value');
    assert.equal(exchange.summary.response.toolCallCount.value, 2, 'index 0 与 1 去重后为 2，不受重复 index 分片影响');
    assert.equal(exchange.summary.response.toolCallsMissingForFinishReason, false);
    assert.deepEqual(exchange.summary.response.finishReason, { state: 'value', value: 'tool_calls' });
    assert.equal(exchange.summary.response.providerMessageId, 'sse-msg-9');
    assert.equal(exchange.summary.response.sseDataEventCount, 5);
    assert.equal(exchange.summary.response.sseDoneReceived, true);
    assert.equal(exchange.summary.response.partialResponse, false);
    assert.deepEqual(exchange.summary.response.cachedTokens, { state: 'value', value: 0 });
  }

  // 无有限数字 index 的流式工具调用：按非空 id/tool_call_id 或帧内数组下标 i 归并，不跨帧递增虚增。
  {
    const byIdSse = [0, 1, 2].map(step => `data: ${JSON.stringify({
      choices: [{ delta: { tool_calls: [{ id: 'call-no-index-a', type: 'function', function: { arguments: `f${step}` } }] } }],
    })}\n\n`).join('') + 'data: [DONE]\n\n';
    assert.deepEqual(directSummary({ transport: 'stream', responseBody: byIdSse }).response.toolCallCount,
      { state: 'value', value: 1 });

    const byToolCallIdSse = [0, 1].map(step => `data: ${JSON.stringify({
      choices: [{ delta: { tool_calls: [{ tool_call_id: 'tc-no-index-b', function: { arguments: `g${step}` } }] } }],
    })}\n\n`).join('');
    assert.deepEqual(directSummary({ transport: 'stream', responseBody: byToolCallIdSse }).response.toolCallCount,
      { state: 'value', value: 1 });

    // 每帧数组下标 0 与 1 各一个调用、连续 4 帧无 id 无 index：始终归并为 2 个而非 8 个。
    const byPositionSse = [0, 1, 2, 3].map(() => `data: ${JSON.stringify({
      choices: [{ delta: { tool_calls: [{ function: { arguments: 'a' } }, { function: { arguments: 'b' } }] } }],
    })}\n\n`).join('');
    assert.deepEqual(directSummary({ transport: 'stream', responseBody: byPositionSse }).response.toolCallCount,
      { state: 'value', value: 2 });

    // 真实 Client 流式链路同样不因缺 index 多分片把同一 id 的工具数虚增。
    const realNoIndexSse = [
      { choices: [{ delta: { tool_calls: [{ id: 'call-real-noid', type: 'function', function: { name: 'fn_x', arguments: '{"k":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ id: 'call-real-noid', function: { arguments: '1}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ].map(frame => `data: ${JSON.stringify(frame)}\r\n\r\n`).join('') + 'data: [DONE]\r\n\r\n';
    responses.push({ chunks: [new TextEncoder().encode(realNoIndexSse)] });
    const realResult = await client().chatStreamWithTools(messages, []);
    assert.equal(realResult.success, true);
    assert.deepEqual(lastExchange(realNoIndexSse).summary.response.toolCallCount, { state: 'value', value: 1 });
  }

  // 06E：合并后逻辑结果与网络原文统计分离，快照去重、空 delta 并存 message、工具身份按既有聚合规则归并。
  {
    const encodeStream = frames => new TextEncoder().encode(
      frames.map(frame => `data: ${JSON.stringify(frame)}\r\n\r\n`).join('') + 'data: [DONE]\r\n\r\n');

    const snapshotRepeatFrames = [
      { id: 'sse-snap-1', choices: [{ delta: { content: 'abc', reasoning_content: 'xyz' } }] },
      { id: 'sse-snap-1', choices: [{ message: { content: 'abc', reasoning_content: 'xyz' }, finish_reason: 'stop' }] },
    ];
    responses.push({ chunks: [encodeStream(snapshotRepeatFrames)] });
    const repeatedResult = await client().chatStream(messages, {});
    assert.equal(repeatedResult.success, true);
    assert.equal(repeatedResult.text, 'abc');
    const repeatedExchange = records.at(-1);
    assert.deepEqual(repeatedExchange.summary.response.contentChars, { state: 'value', value: 3 });
    assert.deepEqual(repeatedExchange.summary.response.reasoningChars, { state: 'value', value: 3 });
    assert.equal(repeatedExchange.summary.response.sseDataEventCount, 2, '帧数仍按实际 SSE 传输统计');
    assert.equal(repeatedExchange.summary.response.sseDoneReceived, true);
    assert.equal(repeatedExchange.summary.response.hasReasoningContentField, true);

    // Android XHR SSE 经真实 BaseAIClient 捕获同样得到合并后长度。
    globalThis.XMLHttpRequest = class {
      status = 200;
      responseText = '';
      open() {} setRequestHeader() {}
      send(body) {
        rememberRequest('https://capture.example/v1/chat/completions', body);
        this.responseText = new TextDecoder().decode(encodeStream(snapshotRepeatFrames));
        this.onprogress();
        this.onload();
      }
      abort() {}
    };
    try {
      assert.equal((await client().chatStream(messages)).success, true);
      assert.deepEqual(records.at(-1).summary.response.contentChars, { state: 'value', value: 3 });
      assert.deepEqual(records.at(-1).summary.response.reasoningChars, { state: 'value', value: 3 });
    } finally {
      globalThis.XMLHttpRequest = undefined;
    }

    // 纯增量相同片段连续出现且没有快照：仍保留两份，不按文本相等去重。
    const pureDeltaBytes = encodeStream([
      { choices: [{ delta: { content: 'abc', reasoning_content: 'xyz' } }] },
      { choices: [{ delta: { content: 'abc', reasoning_content: 'xyz' }, finish_reason: 'stop' }] },
    ]);
    responses.push({ chunks: [pureDeltaBytes] });
    assert.equal((await client().chatStream(messages)).success, true);
    assert.deepEqual(lastExchange(new TextDecoder().decode(pureDeltaBytes)).summary.response.contentChars,
      { state: 'value', value: 6 });
    assert.deepEqual(records.at(-1).summary.response.reasoningChars, { state: 'value', value: 6 });

    // 同一 choice 内 delta={} 且 message 有完整结果：逻辑结果不能漏报，也不能误标缺工具。
    const row2Bytes = encodeStream([
      { choices: [{ delta: {}, message: {
        content: '正文甲乙', reasoning_content: '推理思考内容', thought_signature: 'SYNTH_ROW2_SIG',
        tool_calls: [{ id: 'tc-row2', type: 'function', function: { name: 'fn_row2', arguments: '{"q":"x"}' } }],
      }, finish_reason: 'tool_calls' }] },
    ]);
    responses.push({ chunks: [row2Bytes] });
    const row2Result = await client().chatStreamWithTools(messages, []);
    assert.equal(row2Result.success, true);
    assert.equal(row2Result.toolCalls.length, 1);
    const row2Summary = lastExchange(new TextDecoder().decode(row2Bytes)).summary.response;
    assert.deepEqual(row2Summary.contentChars, { state: 'value', value: 4 });
    assert.deepEqual(row2Summary.reasoningChars, { state: 'value', value: 6 });
    assert.deepEqual(row2Summary.toolCallCount, { state: 'value', value: 1 });
    assert.deepEqual(row2Summary.hasSignatureOrEncryptedDetail, { state: 'value', value: true });
    assert.equal(row2Summary.toolCallsMissingForFinishReason, false);
    assert.deepEqual(row2Summary.finishReason, { state: 'value', value: 'tool_calls' });

    // 工具增量带 index=0 和 id，完整快照同 id 无 index：只计 1 次；并行不同调用保持 2 次。
    const singleToolBytes = encodeStream([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-same-id', type: 'function', function: { name: 'fn_a', arguments: '{"x":' } }] } }] },
      { choices: [{ message: { tool_calls: [{ id: 'call-same-id', type: 'function', function: { name: 'fn_a', arguments: '{"x":1}' } }] }, finish_reason: 'tool_calls' }] },
    ]);
    responses.push({ chunks: [singleToolBytes] });
    const singleToolResult = await client().chatStreamWithTools(messages, []);
    assert.equal(singleToolResult.success, true);
    assert.equal(singleToolResult.toolCalls.length, 1);
    assert.deepEqual(lastExchange(new TextDecoder().decode(singleToolBytes)).summary.response.toolCallCount,
      { state: 'value', value: 1 });

    const parallelToolBytes = encodeStream([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-par-0', type: 'function', function: { name: 'fn_a', arguments: '{"a":1}' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 1, id: 'call-par-1', type: 'function', function: { name: 'fn_b', arguments: '{"b":2}' } }] } }] },
      { choices: [{ message: { tool_calls: [
        { id: 'call-par-1', type: 'function', function: { name: 'fn_b', arguments: '{"b":2}' } },
        { id: 'call-par-0', type: 'function', function: { name: 'fn_a', arguments: '{"a":1}' } },
      ] }, finish_reason: 'tool_calls' }] },
    ]);
    responses.push({ chunks: [parallelToolBytes] });
    const parallelToolResult = await client().chatStreamWithTools(messages, []);
    assert.equal(parallelToolResult.success, true);
    assert.equal(parallelToolResult.toolCalls.length, 2);
    assert.deepEqual(lastExchange(new TextDecoder().decode(parallelToolBytes)).summary.response.toolCallCount,
      { state: 'value', value: 2 });

    // 真实签名/密文证据规则：覆盖嵌套 Google、工具级、密文 detail；空值、空对象与无关 extra_content 不算签名。
    const signatureCase = message => directSummary({ responseBody: JSON.stringify({
      choices: [{ finish_reason: 'stop', message }],
    }) }).response.hasSignatureOrEncryptedDetail;
    assert.deepEqual(signatureCase({ content: 'a', thought_signature: '' }), { state: 'value', value: false });
    assert.deepEqual(signatureCase({ content: 'a', thought_signature: {} }), { state: 'value', value: false });
    assert.deepEqual(signatureCase({ content: 'a', extra_content: {} }), { state: 'value', value: false });
    assert.deepEqual(signatureCase({ content: 'a', extra_content: { unrelated: 'x' } }), { state: 'value', value: false });
    assert.deepEqual(signatureCase({ content: 'a', reasoning_details: [{ type: 'reasoning.encrypted', data: '' }] }),
      { state: 'value', value: false });
    assert.deepEqual(signatureCase({ content: 'a', extra_content: { google: { thoughtSignature: 'sig-g' } } }),
      { state: 'value', value: true });
    assert.deepEqual(signatureCase({ content: 'a', tool_calls: [{ id: 't1', extra_content: { google: { thought_signature: 'sig-tg' } } }] }),
      { state: 'value', value: true });
    assert.deepEqual(signatureCase({ content: 'a', reasoning_details: [{ type: 'reasoning.encrypted', data: 'cipher-bytes' }] }),
      { state: 'value', value: true });

    // 缺少响应或解析失败时签名字段为 not_collected，不能伪造“否”；旧 boolean 记录仍校验通过并归一化。
    for (const patch of [
      { responseBody: '' },
      { responseBody: '<html>bad gateway</html>', status: 502, error: new Error('HTTP 502') },
      { transport: 'stream', responseBody: 'data: {broken json\n\n' },
    ]) {
      assert.deepEqual(directSummary(patch).response.hasSignatureOrEncryptedDetail, { state: 'not_collected' });
    }
    const legacySignatureSummary = directSummary();
    legacySignatureSummary.response.hasSignatureOrEncryptedDetail = true;
    assert.equal(summaryModule.isAIHttpDiagnosticSummary(legacySignatureSummary), true);
    assert.deepEqual(summaryModule.sanitizeHttpDiagnosticSummary(legacySignatureSummary, value => value)
      .response.hasSignatureOrEncryptedDetail, { state: 'value', value: true });

    // 快照冲突导致业务失败时，摘要不得退成全零兜底而抹掉传输帧数与真实错误分类。
    const conflictBody = encodeStream([
      { choices: [{ delta: { content: 'abc' } }] },
      { choices: [{ message: { content: 'zzz' }, finish_reason: 'stop' }] },
    ]);
    const conflictRaw = new TextDecoder().decode(conflictBody);
    responses.push({ chunks: [conflictBody] });
    const conflictResult = await client().chatStream(messages);
    assert.equal(conflictResult.success, false);
    const conflictSummary = lastExchange(conflictRaw).summary;
    assert.equal(conflictSummary.sseDataEventCount ?? conflictSummary.response.sseDataEventCount, 2);
    assert.equal(conflictSummary.errorCategory, 'stream_protocol');
  }

  // 06E 复审 1：模型解析在 [DONE] 或坏帧终止；尾部仍进原文与传输统计，但不计入模型已消费逻辑结果。
  {
    const encodeUtf8 = value => new TextEncoder().encode(value);
    const tailPrefixRaw = 'data: {"choices":[{"delta":{"content":"abc"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
    responses.push({ chunks: [encodeUtf8(tailPrefixRaw)] });
    assert.equal((await client().chatStream(messages, {})).success, true);
    const prefixLogical = { ...lastExchange(tailPrefixRaw).summary.response };
    const tailAfterDoneRaw = tailPrefixRaw
      + 'data: {"choices":[{"delta":{"content":"xyz","reasoning_content":"more","tool_calls":[{"index":0,"id":"t","function":{"name":"x","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\n';
    responses.push({ chunks: [encodeUtf8(tailAfterDoneRaw)] });
    const tailResult = await client().chatStream(messages, {});
    assert.equal(tailResult.success, true);
    assert.equal(tailResult.text, 'abc');
    assert.equal(tailResult.finishReason, 'stop');
    const tailExchange = lastExchange(tailAfterDoneRaw);
    assert.equal(tailExchange.summary.errorCategory, 'none');
    for (const key of ['contentChars', 'reasoningChars', 'toolCallCount', 'finishReason', 'toolCallsMissingForFinishReason']) {
      assert.deepEqual(tailExchange.summary.response[key], prefixLogical[key], `DONE 后尾部不改变逻辑结果：${key}`);
    }
    assert.deepEqual(tailExchange.summary.response.reasoningChars, { state: 'absent' });
    assert.deepEqual(tailExchange.summary.response.toolCallCount, { state: 'absent' });
    assert.equal(tailExchange.summary.response.sseDataEventCount, 2, 'DONE 后尾帧仍计入 SSE 数据帧传输计数');
    assert.equal(tailExchange.summary.response.sseDoneReceived, true);
    assert.equal(tailExchange.summary.response.hasReasoningContentField, true, '原始字段出现按完整传输原文统计');

    // 尾帧坏 tool_calls 类型不影响 DONE 前已聚合的合法工具数；停止前收到空串/空数组仍保留合法 0。
    const toolBeforeBadTypeTail = directSummary({ transport: 'stream', responseBody: tailPrefixRaw.replace('finish_reason', 'noop')
      .replace('"content":"abc"', '"tool_calls":[{"index":0,"id":"t0","function":{"name":"x","arguments":"{}"}}]')
      + 'data: {"choices":[{"delta":{"tool_calls":"bad"}}]}\n\n' });
    assert.deepEqual(toolBeforeBadTypeTail.response.toolCallCount, { state: 'value', value: 1 });

    // DONE 后的坏 JSON 尾帧不改变模型已成功的 errorCategory；DONE 前坏帧仍判 stream_protocol。
    const badTailAfterDoneRaw = tailPrefixRaw + 'data: {bad JSON}\n\n';
    responses.push({ chunks: [encodeUtf8(badTailAfterDoneRaw)] });
    assert.equal((await client().chatStream(messages, {})).success, true);
    const badTailSummary = lastExchange(badTailAfterDoneRaw).summary;
    assert.equal(badTailSummary.errorCategory, 'none');
    assert.equal(badTailSummary.response.sseDoneReceived, true);
    assert.deepEqual(badTailSummary.response.contentChars, { state: 'value', value: 3 });

    // 同一事件同时带 error、choices 与 usage：客户端先抛 provider 错误，不消费正文、finish_reason 与 usage。
    const mixedErrorEventRaw = 'data: {"error":{"code":"synth_mixed_err","message":"synthetic"},"choices":[{"delta":{"content":"FAIL"},"finish_reason":"stop"}],"usage":{"total_tokens":45}}\n\n';
    responses.push({ chunks: [encodeUtf8(mixedErrorEventRaw)] });
    assert.equal((await client().chatStream(messages, {})).success, false);
    const mixedErrorExchange = lastExchange(mixedErrorEventRaw);
    assert.equal(mixedErrorExchange.summary.errorCategory, 'provider_in_200');
    assert.equal(mixedErrorExchange.summary.providerErrorCode, 'synth_mixed_err');
    assert.deepEqual(mixedErrorExchange.summary.response.contentChars, { state: 'absent' });
    assert.deepEqual(mixedErrorExchange.summary.response.finishReason, { state: 'absent' });
    assert.deepEqual(mixedErrorExchange.summary.response.totalTokens, { state: 'absent' });
    assert.equal(mixedErrorExchange.summary.response.sseDataEventCount, 1);
    assert.equal(mixedErrorExchange.summary.response.streamErrorFrameSeen, true);

    const badThenTail = 'data: {"choices":[{"delta":{"content":"abc"}}]}\n\n'
      + 'data: {bad JSON}\n\n'
      + 'data: {"choices":[{"delta":{"content":"LATE"},"finish_reason":"stop"}]}\n\n'
      + 'data: [DONE]\n\n';
    responses.push({ chunks: [encodeUtf8(badThenTail)] });
    const badThenResult = await client().chatStream(messages, {});
    assert.equal(badThenResult.success, false, '坏帧后客户端解析终止并失败');
    const badThenExchange = lastExchange(badThenTail);
    assert.equal(badThenExchange.summary.errorCategory, 'stream_protocol');
    assert.deepEqual(badThenExchange.summary.response.contentChars, { state: 'value', value: 3 });
    assert.deepEqual(badThenExchange.summary.response.finishReason, { state: 'absent' });
    assert.equal(badThenExchange.summary.response.sseDataEventCount, 2, '坏帧不是成功解析的数据帧，后续帧仍计入传输');
    assert.equal(badThenExchange.summary.response.sseDoneReceived, true);

    // 复审 2a：合法角色帧后坏 JSON 再 DONE，无正向签名证据时不可判断；已有正向证据则保留。
    const roleThenBad = 'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n'
      + 'data: {bad JSON}\n\ndata: [DONE]\n\n';
    responses.push({ chunks: [encodeUtf8(roleThenBad)] });
    assert.equal((await client().chatStream(messages, {})).success, false);
    const roleBadSummary = lastExchange(roleThenBad).summary;
    assert.equal(roleBadSummary.errorCategory, 'stream_protocol');
    assert.deepEqual(roleBadSummary.response.hasSignatureOrEncryptedDetail, { state: 'not_collected' });

    const signedThenBad = 'data: {"choices":[{"delta":{"role":"assistant","thought_signature":"sig-before-bad"}}]}\n\n'
      + 'data: {bad JSON}\n\n';
    assert.deepEqual(directSummary({ transport: 'stream', responseBody: signedThenBad }).response.hasSignatureOrEncryptedDetail,
      { state: 'value', value: true });
    assert.deepEqual(directSummary({ transport: 'stream', responseBody: 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n' })
      .response.hasSignatureOrEncryptedDetail, { state: 'value', value: false });

    // 复审 2b/2c：非密文块 data 不算密文；reasoning_content null 为缺失、空串为 0，别名可读推理不被覆盖。
    const signatureOfDetails = details => directSummary({ responseBody: JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: 'a', reasoning_details: details } }],
    }) }).response.hasSignatureOrEncryptedDetail;
    assert.deepEqual(signatureOfDetails([{ type: 'reasoning.text', data: 'other' }]), { state: 'value', value: false });
    assert.deepEqual(signatureOfDetails([{ type: 'reasoning.text', data: 'other', signature: 'sig-text' }]), { state: 'value', value: true });

    const nullReasoning = directSummary({ responseBody: JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: '正文', reasoning_content: null } }],
    }) }).response;
    assert.deepEqual(nullReasoning.reasoningChars, { state: 'absent' });
    assert.equal(nullReasoning.hasReasoningContentField, true);
    const emptyReasoning = directSummary({ responseBody: JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: '正文', reasoning_content: '' } }],
    }) }).response;
    assert.deepEqual(emptyReasoning.reasoningChars, { state: 'value', value: 0 });
    const aliasReasoning = directSummary({ responseBody: JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: '正文', reasoning_content: null, reasoning: '别名推理' } }],
    }) }).response;
    assert.deepEqual(aliasReasoning.reasoningChars, { state: 'value', value: 4 });

    // 复审 3：显式 thinkTagMode=leading 与客户端一致，别名模型不被模型名默认规则覆盖；覆盖三种传输。
    const tagRaw = '<think>123</think>abc';
    responses.push({ raw: JSON.stringify({ id: 'tag-complete', choices: [{ finish_reason: 'stop', message: { content: tagRaw } }] }) });
    const tagComplete = await client({ model: 'capture-alias', thinkTagMode: 'leading' }).chat(messages);
    assert.equal(tagComplete.text, 'abc');
    assert.equal(tagComplete.reasoningText, '123');
    assert.deepEqual(lastExchange(records.at(-1).responseBody).summary.response.contentChars, { state: 'value', value: 3 });
    assert.deepEqual(records.at(-1).summary.response.reasoningChars, { state: 'value', value: 3 });

    const tagSse = `data: ${JSON.stringify({ id: 'tag-fetch', choices: [{ delta: { content: tagRaw }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;
    responses.push({ chunks: [encodeUtf8(tagSse)] });
    const tagFetch = await client({ model: 'capture-alias', thinkTagMode: 'leading' }).chatStream(messages);
    assert.equal(tagFetch.text, 'abc');
    assert.equal(tagFetch.reasoningText, '123');
    assert.deepEqual(lastExchange(tagSse).summary.response.contentChars, { state: 'value', value: 3 });
    assert.deepEqual(records.at(-1).summary.response.reasoningChars, { state: 'value', value: 3 });

    globalThis.XMLHttpRequest = class {
      status = 200;
      responseText = '';
      open() {} setRequestHeader() {}
      send(body) {
        rememberRequest('https://capture.example/v1/chat/completions', body);
        this.responseText = tagSse;
        this.onprogress();
        this.onload();
      }
      abort() {}
    };
    try {
      const tagXhr = await client({ model: 'capture-alias', thinkTagMode: 'leading' }).chatStream(messages);
      assert.equal(tagXhr.text, 'abc');
      assert.equal(tagXhr.reasoningText, '123');
      assert.equal(lastExchange(tagSse).summary.response.contentChars.state, 'value');
      assert.deepEqual(lastExchange(tagSse).summary.response.contentChars, { state: 'value', value: 3 });
      assert.deepEqual(records.at(-1).summary.response.reasoningChars, { state: 'value', value: 3 });
    } finally {
      globalThis.XMLHttpRequest = undefined;
    }
  }

  for (const [raw, status, expectedCategory] of [
    [' \n{invalid json\t', 200, 'invalid_json'], ['<html>proxy failure</html>\r\n', 502, 'http'],
    [' {"error":{"message":"provider refused"}} \n', 401, 'http'],
  ]) {
    responses.push({ raw, status });
    assert.equal((await client().chat(messages)).success, false);
    const exchange = lastExchange(raw, status);
    assert.equal(exchange.summary.errorCategory, expectedCategory);
  }
  responses.push({ raw: JSON.stringify({ choices: [{}] }), status: 200 });
  assert.equal((await client().chat(messages)).success, false);
  assert.equal(lastExchange(records.at(-1).responseBody).summary.errorCategory, 'missing_message');

  // 工具续轮返回空 502 时，前一轮工具调用的 HTTP 原文仍是独立记录。
  const searchCall = { id: 'search-1', type: 'function', function: { name: 'web_search', arguments: '{}' } };
  const searchResult = [
    ...messages,
    { role: 'assistant', content: '我查一下。', tool_calls: [searchCall] },
    { role: 'tool', tool_call_id: searchCall.id, content: '{"results":[]}' },
  ];
  for (const stream of [false, true]) {
    const raw = stream
      ? `data: ${JSON.stringify({ choices: [{ delta: { content: '我查一下。', tool_calls: [{ index: 0, ...searchCall }] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`
      : JSON.stringify({ choices: [{ message: { content: '我查一下。', tool_calls: [searchCall] }, finish_reason: 'tool_calls' }] });
    const model = client();
    const method = stream ? 'chatStreamWithTools' : 'chatWithTools';
    const before = records.length;
    responses.push({ raw }, { raw: '', status: 502 });
    assert.equal((await model[method](messages, [])).toolCalls[0].id, searchCall.id);
    const rejected = await model[method](searchResult, []);
    assert.equal(rejected.success, false);
    assert.equal(rejected.httpStatus, 502);
    assert.equal(rejected.error, 'HTTP 502: 服务商未提供错误详情');
    const [first, last] = records.slice(before);
    assert.equal(records.length, before + 2);
    assert.notEqual(first.id, last.id);
    assert.equal(first.responseBody, raw);
    assert.equal(first.status, 200);
    assert.equal(first.error, null);
    assert.match(last.error, /^HTTP 502/u);
    assert.equal(last.summary.errorCategory, 'http');
  }

  // 输出上限字段由配置决定，服务商拒绝时只留下这一次交换。
  {
    const before = records.length;
    const raw = JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens', use max_completion_tokens instead" } });
    responses.push({ raw, status: 400 });
    assert.equal((await client().chat(messages)).success, false);
    assert.equal(records.length, before + 1);
    const rejected = lastExchange(raw, 400);
    assert.equal(JSON.parse(rejected.requestBody).max_tokens, 64);
  }

  for (const field of ['image_url', 'response_format']) {
    const before = requests.length;
    const raw = JSON.stringify({ error: { message: field + ' is not supported' } });
    responses.push({ raw, status: 400 });
    const input = field === 'image_url' ? [{ role: 'user', content: [
      { type: 'text', text: '看图' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,ORIGINAL' } },
    ] }] : messages;
    const result = await client().chat(input, field === 'response_format' ? { responseFormat: 'json_object' } : {});
    assert.equal(result.success, false);
    assert.ok(result.error.includes(field));
    assert.equal(requests.length, before + 1);
    assert.ok(lastExchange(records.at(-1).responseBody, 400).requestBody.includes(field));
  }

  // 思考截断不静默扩额重发：只留下一次真实交换与完整原文。
  {
    const before = records.length;
    const requestCount = requests.length;
    const first = JSON.stringify({ choices: [{ message: { content: '', reasoning_content: '尚未完成' }, finish_reason: 'length' }] });
    responses.push({ raw: first });
    const result = await client().chat(messages);
    assert.equal(result.success, true);
    assert.equal(result.finishReason, 'length');
    const attempts = records.slice(before);
    assert.equal(attempts.length, 1, '思考截断不得自动重发');
    assert.equal(requests.length, requestCount + 1);
    assert.equal(attempts[0].responseBody, first);
  }

  for (const method of ['chatStream', 'chatStreamWithTools']) {
    const bytes = new TextEncoder().encode(sse);
    const split = bytes.indexOf(0xe5) + 1;
    responses.push({ chunks: [bytes.slice(0, split), bytes.slice(split)] });
    const result = await client()[method](messages, []);
    assert.equal(result.success, true);
    assert.equal(result.text, ' 原始回答\n下一行 ');
    lastExchange(sse);
  }

  // 模型协议结束不代表 HTTP 正文结束：DONE 后尾部读错误业务成功，摘要保留 DONE 与尾部错误分类。
  const finalComment = ': final transport comment\n\n';
  const encode = value => new TextEncoder().encode(value);
  for (const readError of [undefined, new Error('tail reader interrupted')]) {
    const events = [];
    responses.push({ chunks: [encode(sse), encode(finalComment)], readError });
    const result = await client().chatStream(messages, { onDelta: delta => events.push(delta) });
    assert.equal(result.success, true, 'DONE 后的旁路读取失败不能改变成功回复');
    assert.equal(events.filter(event => event.type === 'done').length, 1);
    const exchange = lastExchange(sse + finalComment);
    assert.equal(exchange.error, readError?.message ?? null);
    assert.equal(exchange.summary.response.sseDoneReceived, true);
    assert.equal(exchange.summary.response.partialResponse, false);
    assert.equal(exchange.summary.errorCategory, readError ? 'network' : 'none');
  }

  const malformedEvent = 'data: {invalid JSON}\n\n';
  responses.push({ chunks: [encode(malformedEvent), encode(finalComment)] });
  const malformed = await client().chatStream(messages);
  assert.equal(malformed.success, false);
  const malformedExchange = lastExchange(malformedEvent + finalComment);
  assert.equal(malformedExchange.summary.errorCategory, 'stream_protocol');
  assert.equal(malformedExchange.summary.sawMalformedDataFrame, undefined, '内部解析标志不写入摘要');

  captureEnabled = false;
  responses.push({ chunks: [encode(sse)], holdOpen: true });
  let deadline;
  try {
    const result = await Promise.race([
      client().chatStream(messages),
      new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('关闭诊断后仍等待 DONE 后的 HTTP 尾部')), 1000); }),
    ]);
    assert.equal(result.success, true);
  } finally {
    clearTimeout(deadline);
    captureEnabled = true;
  }

  // Android XHR 各结局：原文按既有边界保留，错误分类精确到 timeout/network/cancelled/http。
  for (const outcome of ['success', 'http-error', 'network-error', 'timeout', 'abort']) {
    const controller = new AbortController();
    const raw = outcome === 'success' ? sse : outcome === 'http-error' ? 'proxy rejected\r\n' : `data: ${JSON.stringify({ choices: [{ delta: { content: '半段正文' } }] })}\r\n\r\n`;
    const status = outcome === 'http-error' ? 503 : 200;
    const nativeFailure = outcome === 'timeout' ? 'Read timed out' : 'Unable to resolve host "capture.example"';
    globalThis.XMLHttpRequest = class {
      status = status;
      responseText = '';
      open(_method, url) { this.url = url; }
      setRequestHeader() {}
      send(body) {
        rememberRequest(this.url, body);
        this.responseText = raw;
        this.onprogress();
        if (outcome === 'network-error') { this.responseText = nativeFailure; this.onerror(); }
        else if (outcome === 'timeout') { this.responseText = nativeFailure; this.ontimeout(); }
        else if (outcome === 'abort') controller.abort();
        else this.onload();
      }
      abort() { this.responseText = ''; }
    };
    const promise = client().chatStreamWithTools(messages, [], { signal: controller.signal });
    if (outcome === 'abort') await assert.rejects(promise, /abort/i);
    else {
      const result = await promise;
      assert.equal(result.success, outcome === 'success', outcome);
    }
    const exchange = lastExchange(raw, status);
    const expectedCategory = { success: 'none', 'http-error': 'http', 'network-error': 'network', timeout: 'timeout', abort: 'cancelled' }[outcome];
    assert.equal(exchange.summary.errorCategory, expectedCategory, outcome);
    if (outcome !== 'success') assert.equal(exchange.summary.response.partialResponse, outcome !== 'http-error');
  }
  // 未收到任何模型数据帧即网络失败：不是“部分模型响应”，保持 partialResponse=false。
  {
    const before = records.length;
    globalThis.XMLHttpRequest = class {
      status = 0; responseText = '';
      open() {} setRequestHeader() {}
      send(body) { rememberRequest('https://capture.example/v1/chat/completions', body); this.onerror(); }
      abort() {}
    };
    const result = await client().chatStream(messages);
    assert.equal(result.success, false);
    const exchange = records.at(-1);
    assert.equal(exchange.summary.errorCategory, 'network');
    assert.equal(exchange.summary.response.partialResponse, false);
    assert.equal(exchange.status, null);
    assert.equal(records.length, before + 1);
  }
  globalThis.XMLHttpRequest = undefined;

  // Fetch 主动取消（非 DONE）：状态保留 null/200，分类为 cancelled，已收到的部分正文仍保留。
  {
    const controller = new AbortController();
    const previousFetch = globalThis.fetch;
    globalThis.fetch = (url, options) => {
      rememberRequest(url, options.body);
      controller.abort();
      return Promise.reject(new DOMException('This operation was aborted', 'AbortError'));
    };
    try {
      await assert.rejects(client().chatStream(messages, { signal: controller.signal }), /abort/i);
    } finally {
      globalThis.fetch = previousFetch;
    }
    const exchange = records.at(-1);
    assert.equal(exchange.summary.errorCategory, 'cancelled');
    assert.equal(exchange.summary.response.partialResponse, false, '尚未收到模型帧即取消');
    assert.equal(exchange.status, null);
  }

  // 宿主总执行预算或单次模型请求超时触发的 abort：
  // 非流式（fetch）与流式（XHR）都必须分类为 timeout，不能与用户取消混成 cancelled。
  for (const reason of ['execution_deadline', 'execution_host_timeout', 'AGENT_MODEL_TURN_TIMEOUT']) {
    const controller = new AbortController();
    const previousFetch = globalThis.fetch;
    globalThis.fetch = (url, options) => {
      rememberRequest(url, options.body);
      controller.abort(reason);
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    };
    try {
      await assert.rejects(client().chat(messages, { signal: controller.signal }), /abort/i);
    } finally {
      globalThis.fetch = previousFetch;
    }
    const exchange = records.at(-1);
    assert.equal(exchange.summary.errorCategory, 'timeout', `非流式 ${reason} 应分类为 timeout`);
    assert.equal(exchange.status, null);
  }
  {
    const controller = new AbortController();
    globalThis.XMLHttpRequest = class {
      status = 0; responseText = '';
      open() {} setRequestHeader() {}
      send(body) {
        rememberRequest('https://capture.example/v1/chat/completions', body);
        controller.abort('execution_deadline');
      }
      abort() { this.responseText = ''; }
    };
    try {
      await assert.rejects(client().chatStreamWithTools(messages, [], { signal: controller.signal }), /abort/i);
    } finally {
      globalThis.XMLHttpRequest = undefined;
    }
    const exchange = records.at(-1);
    assert.equal(exchange.summary.errorCategory, 'timeout', '流式 execution_deadline 应分类为 timeout');
    assert.equal(exchange.status, null);
  }

  // HTTP 200 供应商错误：安全短错误码进入摘要，message 原文只留在第二层。
  const privateProviderError = 'SYNTH_PROVIDER_ECHO_MESSAGE 不可进摘要';
  const refusal = JSON.stringify({ error: { code: '1302', message: `请求并发超限 ${apiKey}` } });
  for (const method of ['chat', 'chatWithTools', 'chatStream', 'chatStreamWithTools']) {
    const before = requests.length;
    responses.push({ raw: refusal, status: 429 });
    const result = await client()[method](messages, []);
    assert.equal(result.success, false);
    assert.equal(result.httpStatus, 429);
    assert.equal(requests.length, before + 1);
    const exchange = lastExchange(refusal, 429);
    assert.equal(exchange.summary.errorCategory, 'http');
    assert.equal(exchange.summary.providerErrorCode, '1302');
    assert.ok(!JSON.stringify(exchange.summary).includes(apiKey) && !JSON.stringify(exchange.summary).includes('请求并发超限'));
  }
  for (const [body, expectedCode] of [
    [{ error: { code: 'provider_rejected', type: 'invalid_request_error', message: privateProviderError } }, 'provider_rejected'],
    [{ code: 'gateway_rejected', message: privateProviderError }, 'gateway_rejected'],
    [{ error: { code: '这是一段很长且带空格的供应商错误说明 不应作为短码', message: privateProviderError } }, null],
  ]) {
    const raw = JSON.stringify(body);
    for (const method of ['chat', 'chatStream']) {
      responses.push({ raw });
      const result = await client()[method](messages);
      assert.equal(result.success, false);
      const exchange = lastExchange(raw);
      assert.equal(exchange.summary.errorCategory, 'provider_in_200');
      assert.equal(exchange.summary.providerErrorCode, expectedCode);
      assert.ok(exchange.error?.includes(expectedCode ?? '拒绝') || exchange.error?.includes('接口错误'));
      assert.ok(!JSON.stringify(exchange.summary).includes(privateProviderError), '摘要绝不抄录供应商 message');
      assert.ok(exchange.error.includes(privateProviderError), '第二层保留脱敏后的原始错误');
    }
  }

  const streamError = 'data: ' + JSON.stringify({ error: { code: 'service_limit', message: 'SYNTH_STREAM_LIMIT_MSG' } }) + '\n\n';
  for (const method of ['chatStream', 'chatStreamWithTools']) {
    responses.push({ chunks: [encode(`data: ${JSON.stringify({ id: 'p1', choices: [{ delta: { content: '部分' } }] })}\n\n`), encode(streamError)] });
    const result = await client()[method](messages, []);
    assert.equal(result.success, false);
    const exchange = lastExchange(`data: ${JSON.stringify({ id: 'p1', choices: [{ delta: { content: '部分' } }] })}\n\n` + streamError);
    assert.equal(exchange.summary.errorCategory, 'provider_in_200');
    assert.equal(exchange.summary.providerErrorCode, 'service_limit');
    assert.equal(exchange.summary.response.streamErrorFrameSeen, true);
    assert.equal(exchange.summary.response.sseDoneReceived, false);
    assert.equal(exchange.summary.response.partialResponse, true);
    assert.deepEqual(exchange.summary.response.contentChars, { state: 'value', value: 2 });
    assert.ok(!JSON.stringify(exchange.summary).includes('SYNTH_STREAM_LIMIT_MSG'));
  }

  // XHR 在接收过程中遇到流内错误帧：立即失败收尾，保留此前已收到正文与错误分类。
  {
    const reasoning = `data: ${JSON.stringify({ id: 'xhr-err', choices: [{ delta: { reasoning_content: '已收到思考' } }] })}\n\n`;
    const partialRaw = reasoning + streamError;
    let abortedXhr = false;
    globalThis.XMLHttpRequest = class {
      status = 200;
      responseText = '';
      open(_method, url) { this.url = url; }
      setRequestHeader() {}
      send(body) {
        rememberRequest(this.url, body);
        this.responseText = reasoning;
        this.onprogress();
        setImmediate(() => { this.responseText += streamError; this.onprogress(); });
      }
      abort() { abortedXhr = true; this.responseText = ''; }
    };
    const before = records.length;
    const result = await client().chatStream(messages);
    assert.equal(result.success, false);
    assert.equal(abortedXhr, true);
    assert.equal(records.length, before + 1);
    const exchange = lastExchange(partialRaw, 200);
    assert.equal(exchange.summary.errorCategory, 'provider_in_200');
    assert.equal(exchange.summary.response.streamErrorFrameSeen, true);
    assert.equal(exchange.summary.response.partialResponse, true);
    assert.equal(exchange.summary.hasReasoningContentField, undefined);
    assert.equal(exchange.summary.response.hasReasoningContentField, true);
  }
  globalThis.XMLHttpRequest = undefined;

  // non_chat 捕获：明确 scope，不输出 chat 专用字段伪缺失，结果短分类与错误分类如实呈现。
  {
    const before = records.length;
    const nonChat = await capture.beginAIHttpCapture({
      url: 'https://images.example/v1/images/generations?token=secret-q',
      requestBody: JSON.stringify({ model: 'img-model', prompt: '[提示词已省略]', n: 1 }),
      model: 'img-model', transport: 'complete', scope: 'non_chat',
    }, apiKey);
    nonChat.setResponse(200, '[图片内容已省略：base64]');
    await nonChat.finish();
    const okRecord = records.at(-1);
    assert.equal(okRecord.summary.scope, 'non_chat');
    assert.equal(okRecord.summary.errorCategory, 'none');
    assert.deepEqual(okRecord.summary.request.temperature, { state: 'not_collected' });
    assert.deepEqual(okRecord.summary.response.contentChars, { state: 'not_collected' });
    assert.equal(okRecord.summary.response.usageReported, false);

    const failChat = await capture.beginAIHttpCapture({
      url: 'https://images.example/v1/images/generations', requestBody: '{"model":"img-model"}',
      model: 'img-model', transport: 'complete', scope: 'non_chat',
    }, apiKey);
    failChat.setResponse(200, 'invalid_response');
    await failChat.finish('invalid_response');
    assert.equal(records.at(-1).summary.errorCategory, 'non_chat');
    assert.equal(records.length, before + 2);
  }

  // 摘要模块内部异常时，捕获边界旁路兜底，不影响模型调用成功。
  {
    const failedRecords = [];
    const brokenSummaryCapture = load('src/platform/ai/HttpExchangeCapture.ts', {
      './HttpExchangeDiagnostics': { aiHttpDiagnostics: {
        beginCapture: async () => 17,
        record: async record => { failedRecords.push(record); },
      } },
      './HttpDiagnosticSummary': { buildHttpDiagnosticSummary() { throw new Error('SYNTH_SUMMARY_INTERNAL_BUG'); } },
    });
    const { BaseAIClient: ClientWithBrokenSummary } = load('src/platform/ai/BaseAIClient.ts', {
      ...baseClientMocks, './HttpExchangeCapture': brokenSummaryCapture,
    });
    responses.push({ raw: completion('摘要坏了聊天照常') });
    const result = await new ClientWithBrokenSummary({ baseURL: 'https://capture.example/v1', apiKey, model: 'm', maxTokens: 64 })
      .chat(messages);
    assert.equal(result.success, true);
    assert.equal(result.text, '摘要坏了聊天照常');
    assert.equal(failedRecords.length, 0, '摘要抛错被捕获旁路吞掉，不伪造记录也不影响回复');
  }

  // 06D：diagnosticContext 显式透传在真实存储与四种传输/零工具路径落盘为 summary.correlation。
  {
    const files = new Map();
    const memFs = {
      documentDirectory: 'file:///corr-docs/', cacheDirectory: 'file:///corr-cache/',
      async getInfoAsync(uri) { return { exists: files.has(uri) }; },
      async readAsStringAsync(uri) { return files.get(uri); },
      async makeDirectoryAsync() {},
      async writeAsStringAsync(uri, content) { files.set(uri, content); },
      async moveAsync({ from, to }) { files.set(to, files.get(from)); files.delete(from); },
      async deleteAsync(uri) {
        for (const name of [...files.keys()]) {
          if (name === uri || (uri.endsWith('/') && name.startsWith(uri))) files.delete(name);
        }
      },
    };
    const { aiHttpDiagnostics: realStore } = load('src/platform/ai/HttpExchangeDiagnostics.ts', {
      'expo-file-system/legacy': memFs, './HttpDiagnosticSummary': summaryModule,
    });
    const realCapture = load('src/platform/ai/HttpExchangeCapture.ts', {
      './HttpExchangeDiagnostics': { aiHttpDiagnostics: realStore }, './HttpDiagnosticSummary': summaryModule,
    });
    const { BaseAIClient: RealCaptureClient } = load('src/platform/ai/BaseAIClient.ts', {
      ...baseClientMocks, './HttpExchangeCapture': realCapture,
    });
    const httpClient = new RealCaptureClient({ baseURL: 'https://capture.example/v1', apiKey, model: 'corr-model' });
    await realStore.setEnabled(true);
    const toolDef = { type: 'function', function: { name: 'corr_tool', description: 'd', parameters: { type: 'object' } } };
    const latestSummary = async () => (await realStore.getSnapshot()).records[0].summary;

    responses.push({ raw: completion('complete 关联') });
    await httpClient.chat(messages, { diagnosticContext: { runId: 'corr-complete', stepIndex: 1 } });
    assert.deepEqual((await latestSummary()).correlation, { runId: 'corr-complete', stepIndex: 1 });

    responses.push({ raw: completion('', 'tool_calls').replace('"content":""', `"content":"","tool_calls":[{"id":"t1","type":"function","function":{"name":"corr_tool","arguments":"{}"}}]`) });
    await httpClient.chatWithTools(messages, [toolDef], { diagnosticContext: { runId: `run-${apiKey}-tools`, stepIndex: 2 } });
    assert.deepEqual((await latestSummary()).correlation, { runId: 'run-[REDACTED]-tools', stepIndex: 2 });

    const encodeChunk = value => new TextEncoder().encode(value);
    responses.push({ chunks: [encodeChunk(sse)] });
    await httpClient.chatStream(messages, { diagnosticContext: { runId: 'corr-fetch-sse', stepIndex: 3 } });
    assert.deepEqual((await latestSummary()).correlation, { runId: 'corr-fetch-sse', stepIndex: 3 });

    responses.push({ chunks: [encodeChunk(sse)] });
    await httpClient.chatStreamWithTools(messages, [toolDef], { diagnosticContext: { runId: 'corr-fetch-tools-sse', stepIndex: 4 } });
    assert.deepEqual((await latestSummary()).correlation, { runId: 'corr-fetch-tools-sse', stepIndex: 4 });

    globalThis.XMLHttpRequest = class {
      status = 200;
      responseText = '';
      open(_method, url) { this.url = url; }
      setRequestHeader() {}
      send(body) {
        rememberRequest(this.url, body);
        this.responseText = sse;
        this.onprogress();
        this.onload();
      }
      abort() {}
    };
    try {
      await httpClient.chatStream(messages, { diagnosticContext: { runId: 'corr-xhr-sse', stepIndex: 5 } });
      assert.deepEqual((await latestSummary()).correlation, { runId: 'corr-xhr-sse', stepIndex: 5 });
      await httpClient.chatStreamWithTools(messages, [toolDef], { diagnosticContext: { runId: 'corr-xhr-tools-sse', stepIndex: 6 } });
      assert.deepEqual((await latestSummary()).correlation, { runId: 'corr-xhr-tools-sse', stepIndex: 6 });
    } finally {
      globalThis.XMLHttpRequest = undefined;
    }

    // 经 BaseAIClientAgentModelGateway 的零工具 chat / chatStream 分支透传 correlation，含 runId/stepIndex 回退。
    const collectorModule = load('src/platform/ai/agent/ModelTurnCollector.ts');
    const completeModule = load('src/platform/ai/agent/CompleteModelTurnAdapter.ts', { './ModelTurnCollector': collectorModule });
    const streamingModule = load('src/platform/ai/agent/StreamingModelTurnAdapter.ts', {
      './ModelTurnCollector': collectorModule, './CompleteModelTurnAdapter': completeModule,
    });
    const { AgentModelGateway } = load('src/platform/ai/agent/AgentModelGateway.ts', {
      './CompleteModelTurnAdapter': completeModule, './StreamingModelTurnAdapter': streamingModule,
    });
    const { BaseAIClientAgentModelGateway } = load('src/platform/agentRuntime/BaseAIClientAgentModelGateway.ts', {
      '@platform/ai': { AgentModelGateway }, '@shared/diagnostics/TurnTimelineLog': { logTurnTimeline() {} },
    });
    const agentClient = new RealCaptureClient({ baseURL: 'https://capture.example/v1', apiKey, model: 'corr-agent' });
    const zeroGateway = new BaseAIClientAgentModelGateway({
      client: agentClient, initialMessages: messages, diagnosticContext: { runId: 'gateway-fallback-run' },
    });
    const budget = { remainingToolCalls: 0, maxToolCallsPerStep: 0, forceFinalResponse: false };
    responses.push({ raw: completion('零工具 complete') });
    await zeroGateway.runTurn({ task: {}, history: [], tools: [], toolBudget: budget, transport: 'complete',
      signal: new AbortController().signal, runId: 'zero-tools-run', stepIndex: 7 });
    assert.deepEqual((await latestSummary()).correlation, { runId: 'zero-tools-run', stepIndex: 7 });

    responses.push({ raw: completion('零工具 stream') });
    await zeroGateway.runTurn({ task: {}, history: [], tools: [], toolBudget: budget, transport: 'stream',
      signal: new AbortController().signal, runId: 'zero-tools-run', stepIndex: 8 });
    assert.deepEqual((await latestSummary()).correlation, { runId: 'zero-tools-run', stepIndex: 8 });

    responses.push({ chunks: [encodeChunk(sse)] });
    await zeroGateway.runTurn({ task: {}, history: [], tools: [], toolBudget: budget, transport: 'stream',
      signal: new AbortController().signal });
    assert.deepEqual((await latestSummary()).correlation, { runId: 'gateway-fallback-run', stepIndex: 3 },
      'request 未传 runId/stepIndex 时回退 diagnosticContext.runId 与内部步序');

    // 非 Agent 直连无 diagnosticContext（含 zero-tools 直连）与非法 correlation 均不写 correlation。
    const beforeDirect = (await realStore.getSnapshot()).records.length;
    responses.push({ raw: completion('直连无关联') });
    await httpClient.chat(messages);
    responses.push({ chunks: [encodeChunk(sse)] });
    await httpClient.chatStreamWithTools(messages, [], {});
    responses.push({ raw: completion('非法 stepIndex') });
    await httpClient.chat(messages, { diagnosticContext: { runId: 'bad-step', stepIndex: 0 } });
    const afterDirect = await realStore.getSnapshot();
    assert.equal(afterDirect.records.length, Math.min(10, beforeDirect + 3));
    for (const record of afterDirect.records.slice(0, 3)) {
      assert.equal(Object.hasOwn(record.summary, 'correlation'), false);
    }
    assert.ok([...files.values()].every(text => !text.includes(apiKey)), '落盘关联键已脱敏 apiKey');

    // 端到端：HTTP 200 响应先带 correlation 落盘，AgentRunLoop 判空回合 MODEL_PROTOCOL_ERROR 后回填到同一条记录。
    const runStateModule = load('src/platform/agentRuntime/AgentRunState.ts');
    const guardsModule = load('src/platform/agentRuntime/AgentRuntimeGuards.ts', { './AgentRunState': runStateModule });
    const { AgentRunLoop } = load('src/platform/agentRuntime/AgentRunLoop.ts', {
      '@platform/ai': { aiHttpDiagnostics: realStore },
      './AgentRuntimeGuards': guardsModule,
      './AgentRunState': runStateModule,
      './AgentToolExecutor': {},
      './AgentToolRegistry': {},
    });
    const runId = 'e2e-http200-empty-turn';
    const task = { id: 'task-e2e', type: 'test', source: 'test', goal: 'e2e', assistantId: 'ai', sessionId: null,
      allowedToolNames: [], modelTransport: 'complete', maxSteps: 3, maxToolCalls: 5, maxToolCallsPerStep: 2,
      createdAt: new Date().toISOString() };
    const budgetGuard = new guardsModule.AgentBudgetGuard();
    const clock = { now: () => Date.now() };
    const loop = new AgentRunLoop({
      modelGateway: new BaseAIClientAgentModelGateway({
        client: agentClient, initialMessages: messages, diagnosticContext: { runId },
      }),
      registry: { listAllowed: () => [], get: () => undefined },
      budgetGuard,
      operationGuard: new guardsModule.AgentOperationGuard(budgetGuard, clock),
      toolExecutor: {},
      clock,
    });
    responses.push({ raw: completion('', 'stop') });
    await assert.rejects(loop.execute({
      runId, task, history: [], steps: [], status: 'running', stepCount: 0, toolCallCount: 0, finalText: '',
    }, { signal: new AbortController().signal }), error => {
      assert.equal(error.code, 'MODEL_PROTOCOL_ERROR');
      return true;
    });
    // getSnapshot 经同一串行队列排在 void attachProtocolRejection 之后，返回时回填已提交。
    const linked = (await realStore.getSnapshot()).records[0];
    assert.equal(linked.status, 200);
    assert.equal(linked.error, null);
    assert.deepEqual(linked.summary.correlation, { runId, stepIndex: 1 });
    assert.deepEqual(linked.summary.protocolRejection, { reason: 'empty_final_turn' });
    const { aiHttpDiagnostics: reopenedStore } = load('src/platform/ai/HttpExchangeDiagnostics.ts', {
      'expo-file-system/legacy': memFs, './HttpDiagnosticSummary': summaryModule,
    });
    const reopenedLinked = (await reopenedStore.getSnapshot()).records[0];
    assert.deepEqual(reopenedLinked.summary.correlation, { runId, stepIndex: 1 });
    assert.deepEqual(reopenedLinked.summary.protocolRejection, { reason: 'empty_final_turn' });
    assert.equal(reopenedLinked.summary.response.contentChars.state, 'value');
  }

  for (const mode of ['disabled', 'begin-failure', 'write-failure']) {
    const before = records.length;
    captureEnabled = mode !== 'disabled'; beginFailure = mode === 'begin-failure'; writeFailure = mode === 'write-failure';
    responses.push({ raw: completion('聊天继续') });
    assert.equal((await client().chat(messages)).success, true, '诊断开关或存储故障不能改变聊天结果');
    assert.equal(records.length, before);
  }
  assert.equal(requests.length > 0, true);
  assert.equal(JSON.stringify(logs).includes(apiKey), false, '诊断故障不能把 API Key 输出到日志');
} finally {
  globalThis.fetch = original.fetch; globalThis.XMLHttpRequest = original.xhr;
  console.log = original.log; console.warn = original.warn; console.error = original.error;
}
console.log('AI HTTP 捕获：统一两层留存、详细摘要三态、思考/工具/用量统计、安全错误码与分类、错误/取消/SSE 尾部及 non_chat 通过。');
