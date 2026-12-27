/** 验证外部协议分类、原文诊断与本次工具续轮，不依赖真实模型或用户密钥。 */
import assert from 'node:assert/strict';
import { loadTypeScriptModule as load } from '../helpers/load-typescript-module.mjs';

const records = [];
const capture = load('src/platform/ai/HttpExchangeCapture.ts', {
  './HttpExchangeDiagnostics': { aiHttpDiagnostics: {
    beginCapture: async () => 1,
    record: async record => { records.push(record); },
  } },
  './HttpDiagnosticSummary': load('src/platform/ai/HttpDiagnosticSummary.ts', {
    './errorMapping': load('src/platform/ai/errorMapping.ts'),
    './OpenAIMessageDecoder': load('src/platform/ai/OpenAIMessageDecoder.ts'),
  }),
});
const { BaseAIClient } = load('src/platform/ai/BaseAIClient.ts', {
  './OpenAIMessageDecoder': load('src/platform/ai/OpenAIMessageDecoder.ts'),
  './reasoning': load('src/platform/ai/reasoning.ts'),
  './VisionRequestImages': load('src/platform/ai/VisionRequestImages.ts', {
    '@shared/runtime/abortSignal': load('src/shared/runtime/abortSignal.ts'),
    '@shared/runtime/RuntimeSlot': load('src/shared/runtime/RuntimeSlot.ts') }),
  './baseUrl': load('src/platform/ai/baseUrl.ts'),
  './errorMapping': load('src/platform/ai/errorMapping.ts'),
  './HttpExchangeCapture': capture,
});
const collector = load('src/platform/ai/agent/ModelTurnCollector.ts');
const complete = load('src/platform/ai/agent/CompleteModelTurnAdapter.ts', { './ModelTurnCollector': collector });
const stream = load('src/platform/ai/agent/StreamingModelTurnAdapter.ts', {
  './ModelTurnCollector': collector, './CompleteModelTurnAdapter': complete,
});
const { AgentModelGateway } = load('src/platform/ai/agent/AgentModelGateway.ts', {
  './CompleteModelTurnAdapter': complete, './StreamingModelTurnAdapter': stream,
});
const { BaseAIClientAgentModelGateway, buildAgentModelMessages } = load('src/platform/agentRuntime/BaseAIClientAgentModelGateway.ts', {
  '@platform/ai': { AgentModelGateway }, '@shared/diagnostics/TurnTimelineLog': { logTurnTimeline() {} },
});
const original = { fetch: globalThis.fetch, xhr: globalThis.XMLHttpRequest };
const messages = [{ role: 'user', content: '协议夹具' }];
const tools = [{ type: 'function', function: { name: 'inspect', description: '夹具', parameters: { type: 'object', properties: {} } } }];
const tool = { id: 'fixture-tool', type: 'function', function: { name: 'inspect', arguments: '{}' } };
const text = content => ({ content });
const native = reasoning_content => ({ reasoning_content });
const thinking = value => ({ type: 'thinking', thinking: [{ type: 'text', text: value }] });
const detail = value => ({ reasoning_details: value });
const plain = value => ({ type: 'text', text: value });
const details = [
  { index: 0, type: 'reasoning.text', text: '思考', signature: 'sign-ab', id: 'r1', format: 'anthropic-claude-v1' },
  { index: 1, type: 'reasoning.encrypted', data: 'secret-ab', id: 'r2', unknown: { retained: true } },
  { index: 2, type: 'future.reasoning', data: 'opaque', signature: 'opaque-signature', extension: [1, 2] },
];
const samples = [
  { name: '原生思考原文', deltas: [native('  思考\r\n\u0000'), text('答复')], message: { reasoning_content: '  思考\r\n\u0000', content: '答复' }, answer: '答复', reasoning: '  思考\r\n\u0000' },
  {
    name: '独立分片里的思考首尾空白原样保留',
    deltas: [native('  '), native('\n'), native('思考'), native('\n'), text('答复')],
    message: { reasoning_content: '  \n思考\n', content: '答复' },
    answer: '答复', reasoning: '  \n思考\n',
  },
  {
    name: '原生空白占位不遮住结构化思考',
    deltas: [native(' \n'), { content: [thinking('思考'), plain('答复')] }],
    message: { reasoning_content: ' \n', content: [thinking('思考'), plain('答复')] },
    answer: '答复', reasoning: '思考',
  },
  { name: 'reasoning 别名', deltas: [{ reasoning: '推理' }, text('答复')], message: { reasoning: '推理', content: '答复' }, answer: '答复', reasoning: '推理' },
  { name: '空主字段不遮住 reasoning 别名', deltas: [{ reasoning_content: '', reasoning: '  推' }, { reasoning_content: '', reasoning: '理\n' }, text('答复')], message: { reasoning_content: '', reasoning: '  推理\n', content: '答复' }, answer: '答复', reasoning: '  推理\n' },
  { name: '有内容的主字段优先于 reasoning 别名', deltas: [{ reasoning_content: '原生', reasoning: '镜像', content: '答复' }], message: { reasoning_content: '原生', reasoning: '镜像', content: '答复' }, answer: '答复', reasoning: '原生' },
  { name: '无标记英语保留', deltas: [text('Checking native thought channel. '), text('Pure English internal thoughts...')], message: { content: 'Checking native thought channel. Pure English internal thoughts...' }, answer: 'Checking native thought channel. Pure English internal thoughts...', reasoning: '' },
  { name: '完整标签', deltas: [text('<think>思考</think>答复')], message: { content: '<think>思考</think>答复' }, answer: '答复', reasoning: '思考' },
  { name: '跨 delta 标签', deltas: ['<th', 'ink>思', '考</th', 'ink>答复'].map(text), message: { content: '<think>思考</think>答复' }, answer: '答复', reasoning: '思考' },
  { name: '未闭合标签', deltas: ['<think>', '思考</thi'].map(text), message: { content: '<think>思考</thi' }, answer: '', reasoning: '思考</thi' },
  { name: '只有半个开标签', deltas: ['<', 'thi'].map(text), message: { content: '<thi' }, answer: '<thi', reasoning: '' },
  { name: '空标签', deltas: ['<think>', '</think>答复'].map(text), message: { content: '<think></think>答复' }, answer: '答复', reasoning: '' },
  { name: '普通正文中的标签', deltas: ['先解释 ', '<think>例子</think>'].map(text), message: { content: '先解释 <think>例子</think>' }, answer: '先解释 <think>例子</think>', reasoning: '' },
  { name: '代码围栏', deltas: ['```xml\n<think>', '例子</think>\n```'].map(text), message: { content: '```xml\n<think>例子</think>\n```' }, answer: '```xml\n<think>例子</think>\n```', reasoning: '' },
  { name: '行内代码', deltas: ['`<think>', '例子</think>`'].map(text), message: { content: '`<think>例子</think>`' }, answer: '`<think>例子</think>`', reasoning: '' },
  { name: '缩进代码', deltas: ['    <think>', '例子</think>'].map(text), message: { content: '    <think>例子</think>' }, answer: '    <think>例子</think>', reasoning: '', completeAnswer: '<think>例子</think>' },
  { name: '未知模型不套标签', config: { model: 'gemini-4-c' }, deltas: [text('<think>例子</think>答复')], message: { content: '<think>例子</think>答复' }, answer: '<think>例子</think>答复', reasoning: '' },
  { name: '显式标签协议', config: { model: 'private-model', thinkTagMode: 'leading' }, deltas: [text('<think>思考</think>答复')], message: { content: '<think>思考</think>答复' }, answer: '答复', reasoning: '思考' },
  { name: '显式关闭提取', config: { thinkTagMode: 'off' }, deltas: [text('<think>例子</think>')], message: { content: '<think>例子</think>' }, answer: '<think>例子</think>', reasoning: '' },
  { name: '原生与镜像标签不重复', deltas: [{ reasoning_content: '真实思考', content: '<think>镜像思考</think>答复' }], message: { reasoning_content: '真实思考', content: '<think>镜像思考</think>答复' }, answer: '答复', reasoning: '真实思考' },
  { name: '迟到原生镜像不重复', deltas: [text('<think>思考'), native('思考'), text('</think>答复')], message: { reasoning_content: '思考', content: '<think>思考</think>答复' }, answer: '答复', reasoning: '思考' },
  { name: 'TAG_A 先到而 NATIVE_B 晚到', deltas: [text('<think>TAG_A'), native('NATIVE_B'), text('</think>答复')], message: { reasoning_content: 'NATIVE_B', content: '<think>TAG_A</think>答复' }, answer: '答复', reasoning: 'NATIVE_B', streamReasoning: 'TAG_A' },
  { name: 'DETAIL_A 先到而 NATIVE_B 晚到', deltas: [detail([{ index: 0, type: 'reasoning.text', text: 'DETAIL_A' }]), native('NATIVE_B'), text('答复')], message: { reasoning_content: 'NATIVE_B', reasoning_details: [{ index: 0, type: 'reasoning.text', text: 'DETAIL_A' }], content: '答复' }, answer: '答复', reasoning: 'NATIVE_B', streamReasoning: 'DETAIL_A' },
  { name: 'NATIVE_B 先到而 TAG_A 晚到', deltas: [native('NATIVE_B'), text('<think>TAG_A</think>答复')], message: { reasoning_content: 'NATIVE_B', content: '<think>TAG_A</think>答复' }, answer: '答复', reasoning: 'NATIVE_B' },
  { name: '三个冲突载体同帧', deltas: [{ reasoning_content: 'NATIVE_B', reasoning_details: [{ index: 0, type: 'reasoning.text', text: 'DETAIL_A' }], content: '<think>TAG_A</think>答复' }], message: { reasoning_content: 'NATIVE_B', reasoning_details: [{ index: 0, type: 'reasoning.text', text: 'DETAIL_A' }], content: '<think>TAG_A</think>答复' }, answer: '答复', reasoning: 'NATIVE_B' },
  { name: 'Mistral 思考与同帧正文', deltas: [{ content: [thinking('思'), { ...thinking('考'), signature: 'sig' }, plain('答')] }, text('复')], message: { content: [thinking('思'), { ...thinking('考'), signature: 'sig' }, plain('答复')] }, answer: '答复', reasoning: '思考' },
  { name: '显式 reasoning 内容块', deltas: [{ content: [{ type: 'reasoning', text: '思考', signature: 'sig' }, plain('答复')] }], message: { content: [{ type: 'reasoning', text: '思考', signature: 'sig' }, plain('答复')] }, answer: '答复', reasoning: '思考' },
  { name: 'thinking 字符串块', deltas: [{ content: [{ type: 'thinking', thinking: '思考', signature: 'sig' }, plain('答复')] }], message: { content: [{ type: 'thinking', thinking: '思考', signature: 'sig' }, plain('答复')] }, answer: '答复', reasoning: '思考' },
  { name: '原生与结构化不重复', deltas: [{ reasoning_content: '原生', content: [thinking('镜像'), plain('答复')] }], message: { reasoning_content: '原生', content: [thinking('镜像'), plain('答复')] }, answer: '答复', reasoning: '原生' },
  { name: 'details 可读与加密保留', deltas: [detail([{ ...details[0], text: '思', signature: 'sign-a' }, { ...details[1], data: 'secret-a' }, details[2]]), detail([{ index: 0, text: '考', signature: 'b' }, { index: 1, data: 'b' }]), text('答复')], message: { content: '答复', reasoning_details: details }, answer: '答复', reasoning: '思考', details },
  { name: 'summary 可读字段', deltas: [detail([{ index: 0, type: 'reasoning.summary', summary: '摘要' }]), text('答复')], message: { content: '答复', reasoning_details: [{ index: 0, type: 'reasoning.summary', summary: '摘要' }] }, answer: '答复', reasoning: '摘要' },
  { name: '原生与 details 不重复', deltas: [{ reasoning_content: '原生', reasoning_details: details }, text('答复')], message: { content: '答复', reasoning_content: '原生', reasoning_details: details }, answer: '答复', reasoning: '原生', details },
  { name: '无 index 的不同载荷不合并', deltas: [detail([{ type: 'reasoning.text', id: 'one', text: '思' }]), detail([{ type: 'reasoning.text', id: 'two', text: '考' }]), detail([{ id: 'one', signature: '签名' }]), text('答复')], message: { content: '答复', reasoning_details: [{ type: 'reasoning.text', id: 'one', text: '思', signature: '签名' }, { type: 'reasoning.text', id: 'two', text: '考' }] }, answer: '答复', reasoning: '思考' },
  { name: '空签名分片不擦除已收载荷', deltas: [detail([{ index: 0, type: 'reasoning.text', text: '思考', signature: '签名' }]), detail([{ index: 0, text: null, signature: null }]), text('答复')], message: { content: '答复', reasoning_details: [{ index: 0, type: 'reasoning.text', text: '思考', signature: '签名' }] }, answer: '答复', reasoning: '思考', details: [{ index: 0, type: 'reasoning.text', text: '思考', signature: '签名' }] },
  { name: 'reasoning-only', deltas: [native('思考')], message: { content: '', reasoning_content: '思考' }, answer: '', reasoning: '思考' },
  { name: '交替输出', deltas: [native('思'), text('答'), native('考'), text('复')], message: { content: '答复', reasoning_content: '思考' }, answer: '答复', reasoning: '思考' },
  { name: '普通对象兼容', deltas: [{ content: { parts: [{ text: '答复' }] } }], message: { content: { parts: [{ text: '答复' }] } }, answer: '答复', reasoning: '' },
];

let raw = '', status = 200, requests = [], xhrInstance;
let chunkSize = 11;
class FixtureXHR {
  responseText = '';
  status = status;
  stopped = false;
  constructor() { xhrInstance = this; }
  open() {}
  setRequestHeader() {}
  async send(body) {
    requests.push(JSON.parse(body));
    for (let i = 0; i < raw.length && !this.stopped; i += chunkSize) {
      this.responseText += raw.slice(i, i + chunkSize);
      this.onprogress();
      await Promise.resolve();
    }
    if (!this.stopped) this.onload();
  }
  abort() { this.stopped = true; this.responseText = ''; }
}
function serve(transport, value, code = 200) {
  raw = value; status = code;
  globalThis.XMLHttpRequest = transport === 'xhr' ? FixtureXHR : undefined;
}
function sse(deltas, ending = 'stop', done = true) {
  return deltas.map((delta, index) => `data: ${JSON.stringify({ id: 'fixture', choices: [{
    delta, finish_reason: index === deltas.length - 1 ? ending : null,
  }] })}\r\n\r\n`).join('') + (done ? 'data: [DONE]\r\n\r\n' : '');
}
const create = config => new BaseAIClient({
  baseURL: 'https://relay.invalid/v1', apiKey: 'fixture-only-not-a-key', model: 'qwen3-32b', ...config,
});
let assertions = 0;
try {
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    if (!JSON.parse(options.body).stream || status !== 200) return new Response(raw, { status });
    const bytes = new TextEncoder().encode(raw);
    return new Response(new ReadableStream({ start(controller) {
      for (let i = 0; i < bytes.length; i += chunkSize) controller.enqueue(bytes.slice(i, i + chunkSize));
      controller.close();
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const source = { content: '  前一轮\r\n\n第二段  ', reasoning_content: '  原生思考\n', reasoning_details: details };
  {
    const client = create({ baseURL: 'https://api.deepseek.com/v1' });
    const modelReplay = { message: { content: null, tool_calls: [tool], reasoning_content: source.reasoning_content },
      results: [{ role: 'tool', tool_call_id: tool.id, name: tool.function.name, content: '' }] };
    const initial = buildAgentModelMessages([
      { role: 'assistant', content: '工具状态', modelReplay },
      { role: 'assistant', content: '显示', modelReplay: { message: { content: '原文' } } }, ...messages,
    ], []);
    serve('complete', JSON.stringify({ choices: [{ message: { content: '完成' }, finish_reason: 'stop' }] }));
    assert.equal((await client.chatWithTools(initial, tools)).success, true);
    assert.deepEqual(requests.at(-1).messages, [{ role: 'assistant', ...modelReplay.message },
      ...modelReplay.results, { role: 'assistant', content: '原文', reasoning_content: '' }, ...messages]);
  }
  for (const [host, message, expected] of [
    ['api.moonshot.cn', source, { content: source.content, reasoning_content: source.reasoning_content }],
    ['api.deepseek.com', source, { content: source.content, reasoning_content: source.reasoning_content }],
    ['openrouter.ai', source, { content: source.content, reasoning_details: details }],
    ['api.mistral.ai', { ...source, content: [thinking('甲'), plain('乙'), thinking('丙')] },
      { content: [thinking('甲'), plain('乙'), thinking('丙')] }],
    ['generativelanguage.googleapis.com', { content: '答', thought_signature: 'opaque' }, { content: '答', thought_signature: 'opaque' }],
    ['relay.invalid', source, source],
    ['relay.invalid', { content: '答', reasoning_content: '' }, { content: '答', reasoning_content: '' }],
  ]) {
    const target = create({ baseURL: `https://${host}/v1` });
    const persisted = buildAgentModelMessages([{ role: 'assistant', content: '末段', modelReplay: { message } }, ...messages], []);
    serve('complete', JSON.stringify({ choices: [{ message: { content: '继续' }, finish_reason: 'stop' }] }));
    assert.equal((await target.chat(persisted)).success, true);
    assert.deepEqual(requests.at(-1).messages[0], { role: 'assistant', ...expected }, host);
    const inside = buildAgentModelMessages([], [{ role: 'assistant', content: '展示文本',
      reasoningText: '展示思考', reasoningReplay: message, toolCalls: [] }]);
    assert.equal((await target.chat(inside)).success, true);
    assert.deepEqual(requests.at(-1).messages[0], { role: 'assistant', ...expected, tool_calls: [] }, host);
  }
  for (const transport of ['complete', 'fetch', 'xhr']) {
    const client = create();
    for (const sample of samples) {
      const target = sample.config ? create(sample.config) : client;
      const expectedRaw = transport === 'complete'
        ? JSON.stringify({ choices: [{ message: sample.message, finish_reason: 'stop' }] }) : sse(sample.deltas);
      serve(transport, expectedRaw);
      const events = [];
      const result = transport === 'complete'
        ? await target.chat(messages)
        : await target.chatStream(messages, { onDelta: event => events.push(event) });
      assert.equal(result.success, true, sample.name);
      if (transport === 'complete') assert.deepEqual(result.rawAssistantMessage, sample.message);
      if (sample.message.reasoning_content !== undefined) {
        assert.equal(result.rawAssistantMessage.reasoning_content, sample.message.reasoning_content, sample.name);
      }
      assert.equal(result.text, transport === 'complete' ? sample.completeAnswer ?? sample.answer : sample.answer, sample.name);
      assert.equal(result.reasoningText, transport === 'complete' ? sample.reasoning : sample.streamReasoning ?? sample.reasoning, sample.name);
      if (sample.details) assert.deepEqual(result.reasoningReplay.reasoning_details, sample.details);
      if (transport !== 'complete') {
        assert.equal(events.filter(event => event.type === 'answer_delta').map(event => event.text).join(''), result.text);
        assert.equal(events.filter(event => event.type === 'reasoning_delta').map(event => event.text).join(''), result.reasoningText);
        assert.equal(events.filter(event => event.type === 'done').length, 1);
      }
      assert.equal(records.at(-1).responseBody, expectedRaw, '诊断必须保存解析前完整正文');
      assertions++;
    }

    const gemini = create({ model: 'gemini-3.8-flash' });
    const geminiGateway = new AgentModelGateway(gemini);
    const readTurn = async (message, deltas, snapshot, events = []) => {
      const finish_reason = message.tool_calls ? 'tool_calls' : 'stop';
      const final = JSON.stringify({ choices: [{ message: snapshot ?? message, finish_reason }] });
      serve(transport, transport === 'complete' ? JSON.stringify({ choices: [{ message, finish_reason }] })
        : snapshot ? sse(deltas, null, false) + `data: ${final}\n\ndata: [DONE]\n\n` : sse(deltas, finish_reason));
      return geminiGateway[transport === 'complete' ? 'complete' : 'stream']({ messages, tools }, event => events.push(event));
    };
    const replayTurn = async turn => {
      const results = turn.toolCalls.map(({ id, name }) => ({ role: 'tool', toolCallId: id, name, content: '已完成' }));
      const input = buildAgentModelMessages(messages, [...turn.historyItems, ...results]);
      serve('complete', JSON.stringify({ choices: [{ message: { content: '下一轮' }, finish_reason: 'stop' }] }));
      assert.equal((await gemini.chatWithTools(input, tools)).success, true);
      return requests.at(-1).messages.slice(1);
    };
    for (const signature of [
      { thought_signature: 'sig-direct==' }, { thoughtSignature: 'sig-camel==' },
      { extra_content: { google: { thought_signature: 'sig-google==' } } },
    ]) {
      const signed = { ...tool, ...signature };
      const parallel = { ...tool, id: 'second' };
      const fragments = [
        { tool_calls: [{ ...tool, index: 0, function: { name: 'inspect', arguments: '{' } }, { ...parallel, index: 1 }] },
        { tool_calls: [{ index: 0, function: { arguments: '}' } }] },
      ];
      for (const mode of ['delta', 'snapshot', 'both']) {
        if (transport === 'complete' && mode !== 'delta') continue;
        const events = [];
        const hasSignatureDelta = transport !== 'complete' && mode !== 'snapshot';
        const message = { content: hasSignatureDelta ? '' : null, tool_calls: [signed, parallel] };
        const deltas = hasSignatureDelta
          ? [...fragments, { content: '', tool_calls: [{ index: 0, ...signature }] }] : fragments;
        const turn = await readTurn(message, deltas, mode === 'delta' ? undefined : message, events);
        assert.deepEqual(turn.rawAssistantMessage, transport === 'complete' ? message : { role: 'assistant', ...message });
        assert.deepEqual(turn.toolCalls, [tool, parallel].map((call, index) => ({
          id: call.id, name: 'inspect', arguments: '{}', index,
        })), '工具只能收到业务参数，完整快照不能把已有参数重复追加');
        assert.doesNotMatch(JSON.stringify(events.filter(event => event.type.startsWith('tool_call'))), /sig-/);
        const [assistant, ...outcomes] = await replayTurn(turn);
        assert.deepEqual(assistant, { role: 'assistant', ...message }, '并行工具签名保持首项原位置，不复制到其他调用');
        assert.deepEqual(outcomes.map(item => item.tool_call_id), [tool.id, parallel.id]);
      }
    }
    for (const fields of [
      { thought_signature: 'sig-message==' },
      { thoughtSignature: 'sig-message-camel==' },
      { extra_content: { google: { thought_signature: 'sig-message-extra==' } } },
      { reasoning_details: [{ type: 'thinking', thoughtSignature: 'sig-relay==' }] },
    ]) {
      const message = { content: '答复', ...fields };
      const turn = await readTurn(message, [text('答复'), { content: '', ...fields }], message);
      assert.equal(turn.assistantText, '答复');
      assert.equal(turn.reasoningText, '');
      assert.deepEqual(turn.rawAssistantMessage, transport === 'complete' ? message : { role: 'assistant', ...message });
      const [sent] = await replayTurn(turn);
      assert.deepEqual(sent, { role: 'assistant', ...message, tool_calls: [] });
      assert.equal(JSON.stringify(sent).split('sig-').length, 2, '重复快照中的签名只回传一次');
      if (transport !== 'complete') {
        const tail = await readTurn(message, [text('答复'), { content: '', ...fields }]);
        assert.deepEqual(tail.rawAssistantMessage, turn.rawAssistantMessage, '末尾空文本中的签名不能丢弃');
        const partial = await readTurn(message, [text('答复'), { content: '', ...fields }], { content: '答复' });
        assert.deepEqual(partial.rawAssistantMessage, turn.rawAssistantMessage, '仅汇总正文的快照不能擦除签名');
        const signedEnd = await readTurn(message, [text('答复')], { content: '', ...fields });
        assert.deepEqual(signedEnd.rawAssistantMessage, turn.rawAssistantMessage, '单独收尾的签名快照不能撤销已交付正文');
      }
    }
    const signedParts = [plain('答复'), { ...plain(''), thoughtSignature: 'sig-part==' }];
    const partsTurn = await readTurn({ content: signedParts }, signedParts.map(part => ({ content: [part] })));
    assert.deepEqual((await replayTurn(partsTurn))[0].content, signedParts);
    if (transport !== 'complete') {
      const flattened = await readTurn({ content: signedParts }, signedParts.map(part => ({ content: [part] })), text('答复'));
      assert.deepEqual((await replayTurn(flattened))[0].content, signedParts);
      const signed = { ...tool, thought_signature: 'sig-final==' };
      const snapshot = { content: null, tool_calls: [signed] };
      const finalized = await readTurn(snapshot, [{ content: '', tool_calls: [{ ...tool, index: 0 }] }], snapshot);
      assert.deepEqual((await replayTurn(finalized))[0], { role: 'assistant', ...snapshot });
    }

    // 经真实 adapter / collector / 历史装配，再让同一个 Client 序列化下一轮。
    for (const opaqueOnly of [false, true]) {
      const replayContent = opaqueOnly ? '' : [thinking('思考'), plain('先查')];
      const replayDetails = opaqueOnly ? details.slice(1) : details;
      const toolMessage = { content: replayContent, reasoning_details: replayDetails, tool_calls: [tool] };
      const toolDeltas = [{ content: replayContent, reasoning_details: replayDetails },
        { tool_calls: [{ ...tool, index: 0, function: { name: 'inspect', arguments: '{' } }] },
        { tool_calls: [{ index: 0, function: { arguments: '}' } }] }];
      serve(transport, transport === 'complete' ? JSON.stringify({ choices: [{ message: toolMessage, finish_reason: 'tool_calls' }] }) : sse(toolDeltas, 'tool_calls'));
      const gateway = new AgentModelGateway(client);
      const stepBefore = requests.length;
      const turn = await gateway[transport === 'complete' ? 'complete' : 'stream']({ messages, tools });
      assert.equal(requests.length, stepBefore + 1, '工具首步只发送一次 HTTP');
      assert.equal(turn.assistantText, opaqueOnly ? '' : '先查');
      assert.deepEqual(turn.rawAssistantMessage.content, replayContent);
      assert.deepEqual(turn.rawAssistantMessage.reasoning_details, replayDetails);
      assert.deepEqual(turn.rawAssistantMessage.tool_calls, [tool]);
      assert.equal(turn.reasoningText, opaqueOnly ? '' : '思考');
      assert.deepEqual(turn.historyItems[0].reasoningReplay, turn.reasoningReplay);
      assert.deepEqual(turn.reasoningReplay.reasoning_details, replayDetails);
      const nextMessages = buildAgentModelMessages(messages, [...turn.historyItems,
        { role: 'tool', toolCallId: tool.id, name: 'inspect', content: '已完成' }]);
      serve('complete', JSON.stringify({ choices: [{ message: { content: '完成' }, finish_reason: 'stop' }] }));
      const followupBefore = requests.length;
      assert.equal((await client.chatWithTools(nextMessages, tools)).success, true);
      assert.equal(requests.length, followupBefore + 1, '工具结果续轮只发送一次 HTTP');
      const sent = requests.at(-1).messages[1];
      assert.deepEqual(sent.content, toolMessage.content);
      assert.deepEqual(sent.reasoning_details, replayDetails);
      assert.equal(Object.hasOwn(sent, 'reasoning_content'), false, '不能把展示文本再编码为第二个思考通道');
      assert.equal(Object.hasOwn(sent, 'reasoningReplay'), false, '内部载荷必须在 HTTP 边界展开');
    }
  }

  for (const transport of ['fetch', 'xhr']) {
    // 每一个字节／字符都可以成为分片边界，包含 UTF-8、CRLF 与标签。
    chunkSize = 1;
    serve(transport, sse(['<th', 'ink>中', '文</thi', 'nk>答复'].map(text), 'stop', false));
    const result = await create().chatStream(messages);
    assert.equal(result.text, '答复'); assert.equal(result.reasoningText, '中文');
    assert.equal(result.rawAssistantMessage.content, '<think>中文</think>答复');
    assert.equal(Object.hasOwn(result.rawAssistantMessage, 'reasoning_content'), false);
    chunkSize = 11;
    serve(transport, sse([native('思考'), text('答复')]) + sse([text('迟到正文')], 'stop', false));
    assert.equal((await create().chatStream(messages)).text, '答复', 'DONE 后同批尾帧不得继续交付');
    const snapshot = { choices: [{ message: { reasoning_content: '思考', content: '答复', reasoning_details: details }, finish_reason: 'stop' }] };
    serve(transport, sse([{ reasoning_content: '思考', reasoning_details: details }, text('答')], null, false)
      + `data: ${JSON.stringify(snapshot)}\n\ndata: [DONE]\n\n`);
    const snap = await create().chatStream(messages);
    assert.equal(snap.text, '答复'); assert.equal(snap.reasoningText, '思考');
    assert.deepEqual(snap.rawAssistantMessage, { role: 'assistant', ...snapshot.choices[0].message });
    assert.deepEqual(snap.reasoningReplay.reasoning_details, details, '完整快照不可再次拼接签名或密文');
    serve(transport, sse([{ reasoning_content: '思考', reasoning_details: details }, text('答')], null, false)
      + 'data: {"choices":[{"message":{"content":"答复"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    const partialSnapshot = await create().chatStream(messages);
    assert.equal(partialSnapshot.text, '答复'); assert.equal(partialSnapshot.reasoningText, '思考');
    assert.deepEqual(partialSnapshot.rawAssistantMessage, snap.rawAssistantMessage);
    assert.deepEqual(partialSnapshot.reasoningReplay.reasoning_details, details, '正文快照没有提供的思考字段必须保留');

    const whitespaceSnapshot = { choices: [{ message: native(' \n') }] };
    serve(transport, sse([native(' ')], null, false)
      + `data: ${JSON.stringify(whitespaceSnapshot)}\n\n`
      + sse([native('思考'), text('答复')]));
    const thoughtAfterSnapshot = await create().chatStream(messages);
    assert.equal(thoughtAfterSnapshot.rawAssistantMessage.reasoning_content, ' \n思考');
    assert.equal(thoughtAfterSnapshot.reasoningText, ' \n思考', '快照替换已有前缀，后续分片保留该前缀且不重复拼接');

    const controller = new AbortController(), received = [], cancelledClient = create();
    serve(transport, sse([text('<think>思考'), text('未结束'), text('</think>正文')], 'stop', false));
    await assert.rejects(cancelledClient.chatStream(messages, { signal: controller.signal, onDelta(event) {
      received.push(event); if (event.type === 'reasoning_delta') controller.abort();
    } }), /abort/i);
    const count = received.length;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(received.length, count, '取消后排队的 progress 不得再发布事件');
    assert.equal(received.some(event => event.type === 'answer_delta' || event.type === 'done'), false);
    assert.match(records.at(-1).responseBody, /data:/, '取消仍保留已收到的诊断原文');
    if (transport === 'xhr') assert.equal(xhrInstance.stopped, true);
    serve(transport, sse([text('全新正文')]));
    const fresh = await cancelledClient.chatStream(messages);
    assert.equal(fresh.text, '全新正文'); assert.equal(fresh.reasoningText, '');

    const relayClient = create({ disableThinking: false, reasoningEffort: 'high', model: 'relay-model' });
    serve(transport, sse([native('思考'), text('答复')]));
    const visible = await relayClient.chatStream(messages);
    assert.deepEqual(requests.at(-1).reasoning, { exclude: false });
    assert.equal(visible.reasoningText, '思考');
    assert.equal(visible.text, '答复');

    serve(transport, sse([text('答复')]));
    const silent = await relayClient.chatStream(messages);
    assert.equal(requests.at(-1).reasoning_effort, 'high');
    assert.equal(silent.success, true);
    assert.equal(silent.text, '答复');
    assert.equal(silent.reasoningText, '', '只返回正文的中转站照常成功');

    serve(transport, JSON.stringify({ error: { message: 'Unsupported parameter: reasoning.exclude' } }), 400);
    const before = requests.length, rejectedEvents = [];
    const rejected = await relayClient.chatStream(messages, { onDelta: event => rejectedEvents.push(event) });
    assert.equal(rejected.httpStatus, 400); assert.match(rejected.error, /reasoning\.exclude/);
    assert.equal(requests.length, before + 1, '兼容解析不能触发参数删除重试');
    assert.deepEqual(rejectedEvents, [], 'HTTP 拒绝不能伪装成流式完成');
  }
  serve('complete', JSON.stringify({ choices: [{ message: { content: '答复', reasoning_details: ['格式错误'] } }] }));
  const malformed = await create().chat(messages);
  assert.equal(malformed.success, true);
  assert.equal(malformed.text, '答复');
  assert.equal(records.at(-1).protocolIssues[0].code, 'invalid_detail');
  serve('complete', JSON.stringify({ choices: [{ message: { reasoning_details: [
    { index: 0, type: 'reasoning.encrypted', id: 'one', data: 'a' },
    { index: 0, type: 'reasoning.encrypted', id: 'two', data: 'b' },
  ] } }] }));
  const reusedIndex = await create().chat(messages);
  assert.equal(reusedIndex.success, false);
  assert.equal(records.at(-1).protocolIssues[0].code, 'detail_identity_conflict', '不能把不同签名身份的载荷静默拼成一条');

  const metadataCases = [
    { name: '错误根字段先于正文', deltas: [detail({}), text('VALID_ANSWER')], message: { content: 'VALID_ANSWER', reasoning_details: {} }, thought: '' },
    { name: '错误根字段与正文同帧', deltas: [{ content: 'VALID_ANSWER', reasoning_details: {} }], message: { content: 'VALID_ANSWER', reasoning_details: {} }, thought: '' },
    { name: '正文后迟到错误元数据', deltas: [text('VALID_ANSWER'), detail({})], message: { content: 'VALID_ANSWER', reasoning_details: {} }, thought: '' },
    { name: '合法与损坏元素混合', deltas: [detail([null, { index: 0, type: 'reasoning.text', text: 'GOOD' }, 42, 'bad']), text('VALID_ANSWER')], message: { content: 'VALID_ANSWER', reasoning_details: [null, { index: 0, type: 'reasoning.text', text: 'GOOD' }, 42, 'bad'] }, thought: 'GOOD' },
    { name: '原生思考不受损坏 details 影响', deltas: [native('NATIVE'), detail({}), text('VALID_ANSWER')], message: { content: 'VALID_ANSWER', reasoning_content: 'NATIVE', reasoning_details: {} }, thought: 'NATIVE' },
    { name: '已知类型可读字段损坏', deltas: [detail([{ index: 0, type: 'reasoning.text', text: 42 }, { index: 1, type: 'reasoning.summary', summary: 'GOOD' }]), text('VALID_ANSWER')], message: { content: 'VALID_ANSWER', reasoning_details: [{ index: 0, type: 'reasoning.text', text: 42 }, { index: 1, type: 'reasoning.summary', summary: 'GOOD' }] }, thought: 'GOOD' },
    { name: '冲突身份不合并', deltas: [detail([{ index: 0, type: 'reasoning.text', id: 'a', text: 'GOOD' }, { index: 0, type: 'reasoning.text', id: 'b', text: 'BAD' }, { index: 1, type: 'reasoning.text', text: 'OTHER' }]), text('VALID_ANSWER')], message: { content: 'VALID_ANSWER', reasoning_details: [{ index: 0, type: 'reasoning.text', id: 'a', text: 'GOOD' }, { index: 0, type: 'reasoning.text', id: 'b', text: 'BAD' }, { index: 1, type: 'reasoning.text', text: 'OTHER' }] }, thought: 'GOODOTHER' },
    { name: '冲突 type 不污染正常正文', deltas: [detail([{ index: 0, type: 'reasoning.text', text: 'GOOD' }, { index: 0, type: 'reasoning.encrypted', data: 'SECRET' }]), text('VALID_ANSWER')], message: { content: 'VALID_ANSWER', reasoning_details: [{ index: 0, type: 'reasoning.text', text: 'GOOD' }, { index: 0, type: 'reasoning.encrypted', data: 'SECRET' }] }, thought: 'GOOD' },
    { name: '跨帧身份冲突不拼接', deltas: [detail([{ index: 0, type: 'reasoning.text', id: 'a', text: 'GOOD' }]), detail([{ index: 0, type: 'reasoning.text', id: 'b', text: 'BAD' }]), text('VALID_ANSWER')], message: { content: 'VALID_ANSWER', reasoning_details: [{ index: 0, type: 'reasoning.text', id: 'a', text: 'GOOD' }, { index: 0, type: 'reasoning.text', id: 'b', text: 'BAD' }] }, thought: 'GOOD' },
    { name: '损坏已知签名不展示且不影响原生思考', deltas: [native('NATIVE'), detail([{ index: 0, type: 'reasoning.text', text: 'BAD', signature: { broken: true } }]), text('VALID_ANSWER')], message: { content: 'VALID_ANSWER', reasoning_content: 'NATIVE', reasoning_details: [{ index: 0, type: 'reasoning.text', text: 'BAD', signature: { broken: true } }] }, thought: 'NATIVE' },
    { name: '纯原生思考可完成', deltas: [native('NATIVE'), detail({})], message: { content: '', reasoning_content: 'NATIVE', reasoning_details: {} }, thought: 'NATIVE', answer: '' },
    { name: '纯合法 detail 思考可完成', deltas: [detail([{ index: 0, type: 'reasoning.text', text: 'GOOD' }, null])], message: { content: '', reasoning_details: [{ index: 0, type: 'reasoning.text', text: 'GOOD' }, null] }, thought: 'GOOD', answer: '' },
    { name: '仅无效元数据仍失败', deltas: [detail({})], message: { content: '', reasoning_details: {} }, thought: '', answer: '', failed: true },
  ];
  let metadataChecks = 0, toolChecks = 0;
  for (const transport of ['complete', 'fetch', 'xhr']) {
    const client = create();
    for (const sample of metadataCases) {
      const value = transport === 'complete' ? JSON.stringify({ choices: [{ message: sample.message, finish_reason: 'stop' }] }) : sse(sample.deltas);
      serve(transport, value);
      const events = [];
      const result = transport === 'complete' ? await client.chat(messages)
        : await client.chatStream(messages, { onDelta: event => events.push(event) });
      assert.equal(result.success, !sample.failed, `${transport}/${sample.name}`);
      const record = records.at(-1);
      assert.equal(record.responseBody, value);
      assert.ok(record.protocolIssues.length > 0, '容错仍需结构化诊断');
      assert.ok(record.protocolIssues.every(issue => issue.path.startsWith('reasoning_details') && issue.frame > 0));
      if (!sample.failed) {
        assert.equal(result.text, sample.answer ?? 'VALID_ANSWER', sample.name);
        assert.equal(result.reasoningText, sample.thought, sample.name);
        assert.equal(result.reasoningReplay?.reasoning_details, undefined, '不能把缺损集合冒充完整载荷回传');
        assert.equal(record.error, null);
        if (transport !== 'complete') {
          assert.equal(events.filter(event => event.type === 'answer_delta').map(event => event.text).join(''), result.text);
          assert.equal(events.filter(event => event.type === 'done').length, 1, '容错也必须正常结束且只结束一次');
        }
      } else {
        assert.ok(record.error);
        assert.equal(events.some(event => event.type === 'done'), false);
      }
      // 正常收口必须经过真实 adapter / collector，而不止是 Client 返回 success。
      serve(transport, value);
      const modelEvents = [];
      const collect = () => new AgentModelGateway(client)[transport === 'complete' ? 'complete' : 'stream'](
        { messages, tools: [] }, event => modelEvents.push(event));
      if (sample.failed) await assert.rejects(collect(), /元数据无效/);
      else {
        const turn = await collect();
        assert.equal(turn.assistantText, sample.answer ?? 'VALID_ANSWER');
        assert.equal(turn.reasoningText, sample.thought);
        assert.equal(turn.finishReason, 'stop');
        assert.equal(modelEvents.filter(event => event.type === 'turn_completed').length, 1);
      }
      metadataChecks++;
    }

    const opaque = [{ index: 9, type: 'future.reasoning', signature: { opaque: true }, payload: [1, { raw: 'preserved' }] },
      { index: 0, type: 'other.reasoning', data: { nested: [1, 2] } }];
    const toolCases = [
      { name: '未知网关损坏回放', config: {}, safe: false },
      { name: 'OpenRouter 不能用原生文本替代损坏特殊块', config: { baseURL: 'https://openrouter.ai/api/v1' }, native: 'NATIVE', safe: false },
      { name: '第三方 DeepSeek 别名不能推导官方契约', config: { model: 'deepseek-v4-flash' }, native: 'NATIVE', safe: false },
      { name: 'DeepSeek 官方保留原生契约', config: { baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-v4-flash' }, native: 'NATIVE', safe: true },
      { name: 'DeepSeek 缺少原生载荷不放行', config: { baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-v4-flash' }, safe: false },
      { name: 'DeepSeek 明确不思考时 details 非必需', config: { baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-v4-flash', disableThinking: true }, safe: true },
      { name: 'Mistral 使用原始 content 回放', config: { baseURL: 'https://api.mistral.ai/v1' }, structured: true, safe: true },
      { name: '未知对象可无损回放', config: {}, details: opaque, safe: true },
      { name: '冲突标签工具续轮', config: {}, native: 'NATIVE_B', tag: 'TAG_A', details: undefined, safe: true, streamThought: 'TAG_A' },
      { name: '冲突 details 工具续轮', config: {}, native: 'NATIVE_B', details: [{ index: 0, type: 'reasoning.text', text: 'DETAIL_A' }], safe: true, streamThought: 'DETAIL_A' },
      { name: '纯空白思考仍原样回放', config: {}, native: ' \n', details: undefined, safe: true, thought: '' },
      {
        name: '空白占位旁的摘要可展示，工具续轮仍回放两种原文', config: {}, native: ' \n',
        details: [{ index: 0, type: 'reasoning.summary', summary: '摘要' }], safe: true, thought: '摘要',
      },
      { name: '工具轮身份冲突仍阻止', config: {}, details: [{ index: 0, type: 'reasoning.encrypted', id: 'a', data: 'a' }, { index: 0, type: 'reasoning.encrypted', id: 'b', data: 'b' }], safe: false },
      { name: '工具轮 type 冲突仍阻止', config: {}, details: [{ index: 0, type: 'reasoning.text', text: 'A' }, { index: 0, type: 'reasoning.encrypted', data: 'SECRET' }], safe: false },
      { name: '工具轮跨帧身份冲突仍阻止', config: {}, details: [{ index: 0, type: 'reasoning.encrypted', id: 'a', data: 'a' }, { index: 0, type: 'reasoning.encrypted', id: 'b', data: 'b' }], splitDetails: true, safe: false },
    ];
    for (const sample of toolCases) {
      const target = create(sample.config);
      const valueDetails = Object.hasOwn(sample, 'details') ? sample.details : {};
      const content = sample.tag ? `<think>${sample.tag}</think>VALID_ANSWER` : sample.structured ? [thinking('STRUCTURED'), plain('VALID_ANSWER')] : 'VALID_ANSWER';
      const message = { content, reasoning_content: sample.native, reasoning_details: valueDetails, tool_calls: [tool] };
      const deltas = [];
      if (sample.tag) deltas.push(text(`<think>${sample.tag}`));
      else if (sample.streamThought) deltas.push(detail(valueDetails));
      if (sample.splitDetails) deltas.push(...valueDetails.map(value => detail([value])));
      deltas.push({ content: sample.tag ? '</think>VALID_ANSWER' : content, reasoning_content: sample.native,
        ...((!sample.streamThought || sample.tag) && !sample.splitDetails ? { reasoning_details: valueDetails } : {}), tool_calls: [{ ...tool, index: 0 }] });
      const value = transport === 'complete' ? JSON.stringify({ choices: [{ message, finish_reason: 'tool_calls' }] }) : sse(deltas, 'tool_calls');
      serve(transport, value);
      const gateway = new AgentModelGateway(target);
      let executions = 0;
      const executeAfterModel = async () => {
        const turn = await gateway[transport === 'complete' ? 'complete' : 'stream']({ messages, tools });
        turn.toolCalls.forEach(() => { executions++; });
        return turn;
      };
      if (!sample.safe) {
        await assert.rejects(executeAfterModel(), /无法安全回放/, sample.name);
        assert.equal(executions, 0, 'adapter 不得交出不安全回合给执行器');
        assert.ok(records.at(-1).protocolIssues.length);
      } else {
        const turn = await executeAfterModel();
        assert.equal(executions, 1);
        assert.equal(turn.assistantText, 'VALID_ANSWER');
        const expectedThought = sample.thought ?? sample.native;
        if (expectedThought !== undefined) {
          assert.equal(turn.reasoningText, transport === 'complete' ? expectedThought : sample.streamThought ?? expectedThought, sample.name);
        }
        const followup = buildAgentModelMessages(messages, [...turn.historyItems, { role: 'tool', toolCallId: tool.id, name: 'inspect', content: '观察' }]);
        serve('complete', JSON.stringify({ choices: [{ message: { content: '完成' }, finish_reason: 'stop' }] }));
        assert.equal((await target.chatWithTools(followup, tools)).success, true);
        const sent = requests.at(-1).messages[1];
        if (sample.native) assert.equal(sent.reasoning_content, sample.native, '回放原生原文，不用先到展示文本伪造载荷');
        if (sample.tag || sample.structured) assert.deepEqual(sent.content, content);
        if (Array.isArray(valueDetails)) assert.deepEqual(sent.reasoning_details, valueDetails);
        else assert.equal(sent.reasoning_details, undefined);
        assert.equal(Object.hasOwn(sent, 'protocolIssues'), false);
        assert.equal(Object.hasOwn(sent, 'reasoningReplay'), false);
      }
      const first = records.findLast(record => record.responseBody === value);
      assert.ok(first, '失败和成功均需保留原始响应');
      toolChecks++;
    }
  }

  for (const transport of ['fetch', 'xhr']) {
    const full = { content: '<think>TAG_A</think>VALID_ANSWER', reasoning_content: 'NATIVE_B' };
    serve(transport, sse([text('<think>TAG_A')], null, false) + `data: ${JSON.stringify({ choices: [{ message: full, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    const events = [];
    const result = await create().chatStream(messages, { onDelta: event => events.push(event) });
    assert.equal(result.reasoningText, 'TAG_A', '完整快照也不能改选晚到的原生思考');
    assert.equal(result.reasoningReplay.reasoning_content, 'NATIVE_B');
    assert.equal(events.filter(event => event.type === 'reasoning_delta').map(event => event.text).join(''), 'TAG_A');
    assert.equal(events.filter(event => event.type === 'done').length, 1);

    serve(transport, sse([detail([{ index: 0, type: 'reasoning.text', text: 'GOOD' }])], null, false)
      + 'data: {"choices":[{"message":{"content":"VALID_ANSWER","reasoning_details":{}},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    const optionalSnapshot = await create().chatStream(messages);
    assert.equal(optionalSnapshot.success, true);
    assert.equal(optionalSnapshot.text, 'VALID_ANSWER');
    assert.equal(optionalSnapshot.reasoningText, 'GOOD');
    assert.ok(records.at(-1).protocolIssues.length);

    serve(transport, sse([native('FIRST')], null, false)
      + 'data: {"choices":[{"message":{"content":"VALID_ANSWER","reasoning_content":"DIFFERENT","reasoning_details":{}},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    const irreconcilable = await create().chatStream(messages);
    assert.equal(irreconcilable.success, false);
    assert.match(irreconcilable.error, /快照/, '可选容错不能吞掉真正的快照冲突');

    const controller = new AbortController(), cancelledEvents = [];
    serve(transport, sse([detail({}), text('<think>PARTIAL'), text('</think>答复')]));
    await assert.rejects(create().chatStream(messages, { signal: controller.signal, onDelta: event => {
      cancelledEvents.push(event); if (event.type === 'reasoning_delta') controller.abort();
    } }), /abort/i);
    assert.equal(cancelledEvents.some(event => event.type === 'done'), false);
    assert.ok(records.at(-1).protocolIssues.length, '取消仍保留此前的可选字段诊断');

    serve(transport, 'data: {invalid-json}\n\n');
    assert.equal((await create().chatStream(messages)).success, false);
    serve(transport, sse([text('VALID_ANSWER'), detail({})], null, false) + 'data: {"error":{"message":"explicit failure"}}\n\n');
    const explicitFailure = await create().chatStream(messages);
    assert.equal(explicitFailure.success, false);
    assert.match(explicitFailure.error, /explicit failure/);
    serve(transport, sse([{ tool_calls: [{ ...tool, index: 0, function: { name: 'inspect', arguments: '{invalid' } }] }], 'tool_calls'));
    await assert.rejects(new AgentModelGateway(create()).stream({ messages, tools }), /JSON|Unexpected|property/i);
  }
  // 同一份配置在实际发出的三种请求中只发送一个字段，空上限不发送字段。
  for (const transport of ['complete', 'fetch', 'xhr']) {
    const stream = transport !== 'complete';
    for (const [config, field] of [
      [{ baseURL: 'https://api.openai.com/v1', maxTokens: 256 }, 'max_completion_tokens'],
      [{ baseURL: 'https://api.openai.com.relay.invalid/v1', maxTokens: 256 }, 'max_tokens'],
      [{ maxTokens: 256, maxTokensField: 'max_completion_tokens' }, 'max_completion_tokens'],
      [{ baseURL: 'https://api.openai.com/v1', maxTokens: 256, maxTokensField: 'max_tokens' }, 'max_tokens'],
      [{ maxTokens: null, maxTokensField: 'max_completion_tokens' }, null],
    ]) {
      serve(transport, stream ? sse([text('答复')]) : JSON.stringify({ choices: [{ message: { content: '答复' } }] }));
      const client = create(config);
      const before = requests.length;
      const result = stream ? await client.chatStreamWithTools(messages, tools) : await client.chatWithTools(messages, tools);
      assert.equal(result.success, true);
      assert.equal(requests.length, before + 1);
      const body = requests.at(-1);
      for (const key of ['max_tokens', 'max_completion_tokens']) {
        assert.equal(body[key], key === field ? 256 : undefined);
      }
    }
    for (const failure of [
      { code: 'unsupported_parameter', param: 'max_tokens', message: "Unsupported parameter 'max_tokens'. Use 'max_completion_tokens' instead." },
      { message: 'max_tokens and max_completion_tokens are both unsupported for this model' },
    ]) {
      serve(transport, JSON.stringify({ error: failure }), 400);
      const before = requests.length;
      const savedFetch = globalThis.fetch;
      // 若退回旧实现，探针只容许一次重发，避免把回归变成无限等待。
      globalThis.fetch = (...args) => {
        if (requests.length > before + 1) throw new Error('重复发送了参数错误请求');
        return savedFetch(...args);
      };
      try {
        const client = create({ maxTokens: 256 });
        const modelGateway = new BaseAIClientAgentModelGateway({ client, initialMessages: messages, diagnosticContext: {} });
        await assert.rejects(modelGateway.runTurn({
          task: {}, history: [], tools: [], transport: stream ? 'stream' : 'complete',
          signal: new AbortController().signal,
        }), /HTTP 400/u);
        assert.match(modelGateway.requireModelRequestError().message, /HTTP 400.*max_tokens/u);
      } finally {
        globalThis.fetch = savedFetch;
      }
      assert.equal(requests.length, before + 1, '参数被拒绝时各传输都只能发送一次');
      assert.equal(requests.at(-1).max_tokens, 256);
    }
    const rejected = JSON.stringify({ error: { param: 'max_tokens', message: 'Unsupported parameter: max_tokens' } });
    serve(transport, stream ? `data: ${rejected}\n\n` : rejected);
    const client = create({ maxTokens: 256 });
    const envelope = stream ? await client.chatStream(messages) : await client.chat(messages);
    assert.equal(envelope.success, false);
    assert.match(envelope.error, /Unsupported parameter: max_tokens/u);
  }

  // reasoning-only 截断不再扩额重发：默认调用只发一次 HTTP，并保留首次响应事实。
  for (const maxTokens of [512, 8192]) {
    const client = create({ maxTokens });
    const rawMessage = { role: 'assistant', content: '', reasoning_content: '额度内的未竟思考' };
    serve('complete', JSON.stringify({
      id: 'truncated-first', usage: { prompt_tokens: 11, completion_tokens: 512, total_tokens: 523 },
      choices: [{ message: rawMessage, finish_reason: 'length' }],
    }));
    for (const invoke of [() => client.chat(messages), () => client.chatWithTools(messages, tools)]) {
      const before = requests.length;
      const result = await invoke();
      assert.equal(result.success, true);
      assert.equal(requests.length, before + 1, `maxTokens=${maxTokens} 默认调用不得重发`);
      assert.equal(requests.at(-1).max_tokens, maxTokens);
      assert.equal(client.config.maxTokens, maxTokens, '客户端配置额度不得被改写');
      assert.equal(result.finishReason, 'length');
      assert.equal(result.text, '', '思考截断不制造正文');
      assert.equal(result.reasoningText, '额度内的未竟思考');
      assert.deepEqual(result.rawAssistantMessage, rawMessage);
      assert.deepEqual([result.promptTokens, result.completionTokens, result.totalTokens], [11, 512, 523]);
    }
  }

  // 海外 Coding Plan 与国内 Coding Plan 同为 native 回放：wire 只带原生 reasoning_content。
  for (const baseURL of ['https://api.kimi.com/coding/v1', 'https://api.kimi.ai/coding/v1']) {
    const client = create({ baseURL, model: 'k3.1-pro', disableThinking: true, reasoningEffort: 'high', maxTokens: 512 });
    const roundMessage = { role: 'assistant', content: null, reasoning_content: '原生思考原文',
      reasoning_details: [{ index: 0, type: 'reasoning.text', text: '原生思考原文', id: 'detail-1' }], tool_calls: [tool] };
    serve('complete', JSON.stringify({ choices: [{ message: roundMessage, finish_reason: 'tool_calls' }] }));
    const before = requests.length;
    const first = await client.chatWithTools(messages, tools);
    assert.equal(first.success, true);
    assert.equal(first.isToolCall, true);
    assert.equal(requests.length, before + 1);
    assert.equal(requests.at(-1).reasoning_effort, 'high');
    assert.equal(Object.hasOwn(requests.at(-1), 'thinking'), false);

    serve('complete', JSON.stringify({ choices: [{ message: { role: 'assistant', content: '完成' }, finish_reason: 'stop' }] }));
    const followup = [...messages, { role: 'assistant', content: '', reasoningReplay: first.reasoningReplay, tool_calls: first.toolCalls },
      { role: 'tool', tool_call_id: first.toolCalls[0].id, name: 'inspect', content: '结果' }];
    assert.equal((await client.chatWithTools(followup, tools)).success, true);
    const sent = requests.at(-1).messages.find((message) => message.tool_calls?.length);
    assert.equal(sent.reasoning_content, '原生思考原文');
    assert.equal(Object.hasOwn(sent, 'reasoning_details'), false, 'native 协议只回放原生 reasoning_content');
    assert.equal(Object.hasOwn(sent, 'reasoningReplay'), false);
  }

  // 固定思考模型保存关闭偏好时，工具轮回放安全仍按思考开启裁决，不借用关闭豁免。
  for (const [baseURL, model] of [
    ['https://api.moonshot.cn/v1', 'kimi-k3'],
    ['https://api.kimi.com/coding/v1', 'k3.1-pro'],
    ['https://api.kimi.ai/coding/v1', 'k3'],
  ]) {
    const client = create({ baseURL, model, disableThinking: true, reasoningEffort: 'high', maxTokens: 512 });
    const brokenDetails = [
      { index: 0, type: 'reasoning.encrypted', id: 'a', data: 'a' },
      { index: 0, type: 'reasoning.encrypted', id: 'b', data: 'b' },
    ];
    const message = { role: 'assistant', content: '正文', reasoning_details: brokenDetails, tool_calls: [tool] };
    serve('complete', JSON.stringify({ choices: [{ message, finish_reason: 'tool_calls' }] }));
    const before = requests.length;
    const blocked = await client.chatWithTools(messages, tools);
    assert.equal(blocked.success, false, `${model} 固定思考下不得借用关闭偏好跳过回放安全`);
    assert.match(blocked.error, /无法安全回放/);
    assert.equal(requests.length, before + 1, '回放裁决失败不触发重发');
  }

  // thinkingMode 三态在四种聊天入口与连接测试共用同一出站参数，legacy disableThinking 仅在 thinkingMode 缺省时兼容。
  const factory = load('src/platform/ai/OpenAIClient.ts', { './BaseAIClient': { BaseAIClient } });
  const connection = load('src/platform/ai/connectionTest.ts', { './OpenAIClient': factory });
  const reasoning = load('src/platform/ai/reasoning.ts');
  const switchKeys = ['thinking', 'enable_thinking', 'reasoning', 'reasoning_effort'];
  const thinkingFields = body => {
    const picked = {};
    for (const key of switchKeys) if (Object.hasOwn(body, key)) picked[key] = body[key];
    return picked;
  };
  const runThinkingEntries = async (baseURL, model, options, expectedFields, label) => {
    const completeRaw = JSON.stringify({ choices: [{ message: { content: '答复' }, finish_reason: 'stop' }] });
    const streamRaw = sse([text('答复')]);
    globalThis.XMLHttpRequest = undefined;
    const client = factory.createAIClient({ baseURL, apiKey: 'fixture-only-not-a-key', model, ...options });
    const before = requests.length;
    serve('complete', completeRaw);
    assert.equal((await client.chat(messages)).success, true);
    serve('fetch', streamRaw);
    assert.equal((await client.chatStream(messages)).success, true);
    serve('complete', completeRaw);
    assert.equal((await client.chatWithTools(messages, tools)).success, true);
    serve('fetch', streamRaw);
    assert.equal((await client.chatStreamWithTools(messages, tools)).success, true);
    serve('complete', completeRaw);
    const tested = await connection.testAPIConnection(baseURL, 'fixture-only-not-a-key', model, options);
    assert.equal(tested.success, true, label);
    assert.equal(requests.length, before + 5, `${label}：四种入口与连接测试各只发一次 HTTP，不重试`);
    const bodies = requests.slice(before);
    for (const body of bodies) {
      assert.deepEqual(thinkingFields(body), expectedFields, `${label} 思考参数`);
      assert.equal(body.model, model);
      assert.equal('thinkingPolicy' in body || 'supportedParameters' in body || 'supported_parameters' in body, false);
      assert.equal(JSON.stringify(body).includes('reasoningReplay'), false, '内部回放包装不出站');
    }
    return bodies;
  };

  const { fetchModelList } = load('src/platform/ai/modelDiscovery.ts', {
    './baseUrl': load('src/platform/ai/baseUrl.ts'), './errorMapping': load('src/platform/ai/errorMapping.ts'),
  });
  const catalogURL = 'https://relay.invalid/v1';
  const httpFixture = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ data: [
    { id: 'Vendor/A', supported_parameters: ['tools', 'enable_thinking', 'reasoning_effort', 'enable_thinking', 'apiKey'] },
    { id: 'Vendor/B', supported_parameters: ['tools'] },
    { id: 'Vendor/C', supported_parameters: ['thinking', { type: 'enabled' }] },
    { id: 'Vendor/D' }, { id: 'Vendor/E', supported_parameters: [] },
  ] });
  const catalog = await fetchModelList(catalogURL, 'fixture-only');
  globalThis.fetch = httpFixture;
  assert.deepEqual(catalog.map(item => item.supportedParameters), [
    ['enable_thinking', 'reasoning_effort'], [], undefined, undefined, [],
  ]);
  const high = { thinkingMode: 'on', reasoningEffort: 'high' };
  for (const [thinkingPolicy, expected] of [
    [{ supportedParameters: catalog[0].supportedParameters }, { enable_thinking: true, reasoning_effort: 'high' }],
    [{ supportedParameters: ['thinking'] }, { thinking: { type: 'enabled' } }],
    [{ supportedParameters: ['reasoning'] }, { reasoning: { effort: 'high', exclude: false } }],
    [{ supportedParameters: [] }, {}],
    [{ format: 'thinking', supportedParameters: [] }, { thinking: { type: 'enabled' }, reasoning_effort: 'high' }],
    [{ format: 'reasoning_effort' }, { reasoning_effort: 'high' }],
    [{ format: 'none', supportedParameters: ['reasoning'] }, {}],
  ]) {
    await runThinkingEntries(catalogURL, catalog[0].id, { ...high, thinkingPolicy }, expected, JSON.stringify(thinkingPolicy));
  }
  await runThinkingEntries(catalogURL, 'Vendor/A', { ...high, thinkingMode: 'off', thinkingPolicy: { format: 'enable_thinking' } },
    { enable_thinking: false }, '手动关闭不带强度');
  const conflict = { ...high, thinkingPolicy: { format: 'none', supportedParameters: [] } };
  await runThinkingEntries('https://api.moonshot.cn/v1', 'kimi-k3', { ...conflict, thinkingMode: 'off' },
    { reasoning_effort: 'high' }, '固定思考不受外部格式覆盖');
  await runThinkingEntries('https://api.deepseek.com/v1', 'deepseek-v4-flash', conflict,
    { thinking: { type: 'enabled' }, reasoning_effort: 'high' }, 'DeepSeek 官方格式');
  await runThinkingEntries('https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-3-pro', conflict,
    { reasoning_effort: 'high' }, 'Gemini 官方兼容接口');
  await runThinkingEntries('https://openrouter.ai/api/v1', 'Vendor/A', conflict, {}, 'OpenRouter 未声明支持');
  await runThinkingEntries('https://openrouter.ai/api/v1', 'Vendor/A',
    { ...high, thinkingPolicy: { format: 'none', supportedParameters: ['reasoning'] } },
    { reasoning: { effort: 'high', exclude: false } }, 'OpenRouter 声明支持');

  for (const [baseURL, model] of [
    ['https://api.moonshot.cn/v1', 'kimi-k3'],
    ['https://api.moonshot.ai/v1', 'kimi-k3.1-pro'],
    ['https://api.kimi.com/coding/v1', 'k3.1-pro'],
    ['https://api.kimi.com/coding', 'k3.2-flash'],
    ['https://api.kimi.com/coding', 'k3'],
  ]) {
    for (const mode of ['default', 'on', 'off']) {
      assert.equal(reasoning.resolveThinkingDisabled(baseURL, model, mode), false, `${model} 固定思考恒为 false`);
      assert.equal(reasoning.resolveThinkingPlan({ baseURL, model, thinkingMode: mode }).thinkingDisabled, false);
      await runThinkingEntries(baseURL, model, { thinkingMode: mode, disableThinking: mode !== 'off', reasoningEffort: 'auto' }, {}, `${model}/${mode}/auto`);
      await runThinkingEntries(baseURL, model, { thinkingMode: mode, reasoningEffort: 'high' }, { reasoning_effort: 'high' }, `${model}/${mode}/high`);
    }
  }

  for (const [baseURL, model, onFields, offFields] of [
    ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen3-32b', { enable_thinking: true }, { enable_thinking: false }],
    ['https://api.deepseek.com/v1', 'deepseek-v4-flash', { thinking: { type: 'enabled' } }, { thinking: { type: 'disabled' } }],
    ['https://api.moonshot.cn/v1', 'kimi-k2.6', { thinking: { type: 'enabled' } }, { thinking: { type: 'disabled' } }],
    ['https://open.bigmodel.cn/api/paas/v4', 'glm-5.2', { thinking: { type: 'enabled' } }, { thinking: { type: 'disabled' } }],
  ]) {
    assert.equal(reasoning.resolveThinkingDisabled(baseURL, model, 'default'), undefined);
    assert.equal(reasoning.resolveThinkingDisabled(baseURL, model, 'on'), false);
    assert.equal(reasoning.resolveThinkingDisabled(baseURL, model, 'off'), true);
    await runThinkingEntries(baseURL, model, { thinkingMode: 'default' }, {}, `${model}/default/auto`);
    await runThinkingEntries(baseURL, model, { thinkingMode: 'on' }, onFields, `${model}/on/auto`);
    await runThinkingEntries(baseURL, model, { thinkingMode: 'off' }, offFields, `${model}/off/auto`);
    // thinkingMode 显式存在时绝不被旧布尔覆盖。
    await runThinkingEntries(baseURL, model, { thinkingMode: 'default', disableThinking: false }, {}, `${model}/default 覆盖 false`);
    await runThinkingEntries(baseURL, model, { thinkingMode: 'default', disableThinking: true }, {}, `${model}/default 覆盖 true`);
    await runThinkingEntries(baseURL, model, { thinkingMode: 'on', disableThinking: true }, onFields, `${model}/on 覆盖 true`);
    await runThinkingEntries(baseURL, model, { thinkingMode: 'off', disableThinking: false }, offFields, `${model}/off 覆盖 false`);
    // 旧布尔兼容与完全未指定路径。
    await runThinkingEntries(baseURL, model, { disableThinking: false }, onFields, `${model}/legacy false`);
    await runThinkingEntries(baseURL, model, { disableThinking: true }, offFields, `${model}/legacy true`);
    await runThinkingEntries(baseURL, model, {}, {}, `${model}/未指定思考开关`);
    assert.equal(reasoning.resolveThinkingDisabled(baseURL, model, true), true, 'resolveThinkingDisabled 兼容旧布尔');
    assert.equal(reasoning.resolveThinkingDisabled(baseURL, model, false), false);
    assert.equal(reasoning.resolveThinkingDisabled(baseURL, model), undefined);
  }
  // default 仅在显式非 auto 强度时发强度字段（Qwen3 与 GLM-5.2 官方强度映射后仍为 high）。
  await runThinkingEntries('https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen3-32b',
    { thinkingMode: 'default', reasoningEffort: 'high' }, { reasoning_effort: 'high' }, 'Qwen3 default/high 只发强度');
  await runThinkingEntries('https://open.bigmodel.cn/api/paas/v4', 'glm-5.3',
    { thinkingMode: 'off' }, {}, 'GLM-5.3 off 不发非法关闭参数');

  const orURL = 'https://openrouter.ai/api/v1';
  await runThinkingEntries(orURL, 'qwen/qwen3-32b', { thinkingMode: 'default', reasoningEffort: 'auto' }, {}, 'OpenRouter toggle default/auto');
  await runThinkingEntries(orURL, 'qwen/qwen3-32b', { thinkingMode: 'default', reasoningEffort: 'high' }, { reasoning: { effort: 'high' } }, 'OpenRouter toggle default/high');
  await runThinkingEntries(orURL, 'qwen/qwen3-32b', { thinkingMode: 'on', reasoningEffort: 'auto' }, { reasoning: { enabled: true, exclude: false } }, 'OpenRouter toggle on/auto');
  await runThinkingEntries(orURL, 'qwen/qwen3-32b', { thinkingMode: 'on', reasoningEffort: 'high' }, { reasoning: { effort: 'high', exclude: false } }, 'OpenRouter toggle on/high');
  await runThinkingEntries(orURL, 'anthropic/claude-sonnet-4.5', { thinkingMode: 'default', reasoningEffort: 'high' }, { reasoning: { effort: 'high' } }, 'OpenRouter 非 toggle default/high');
  await runThinkingEntries(orURL, 'anthropic/claude-sonnet-4.5', { thinkingMode: 'on', reasoningEffort: 'auto' }, { reasoning: { exclude: false } }, 'OpenRouter 非 toggle on/auto');
  await runThinkingEntries(orURL, 'anthropic/claude-sonnet-4.5', { thinkingMode: 'on', reasoningEffort: 'high' }, { reasoning: { effort: 'high', exclude: false } }, 'OpenRouter 非 toggle on/high');
  for (const model of ['qwen/qwen3-32b', 'anthropic/claude-sonnet-4.5']) {
    for (const effort of ['auto', 'high']) {
      await runThinkingEntries(orURL, model, { thinkingMode: 'off', reasoningEffort: effort, disableThinking: false }, { reasoning: { enabled: false } }, `OpenRouter off/${effort}`);
    }
  }

  const relayURL = 'https://unknown-relay-08.invalid/v1', relayModel = 'unknown-relay-model-x';
  await runThinkingEntries(relayURL, relayModel, { thinkingMode: 'default' }, {}, '未知中转站 default/auto');
  await runThinkingEntries(relayURL, relayModel, { thinkingMode: 'default', reasoningEffort: 'high' }, { reasoning_effort: 'high' }, '未知中转站 default/high 不加 exclude');
  await runThinkingEntries(relayURL, relayModel, { thinkingMode: 'on' }, {}, '未知非可切换模型 on/auto 不主动发开关');
  await runThinkingEntries(relayURL, relayModel, { thinkingMode: 'on', reasoningEffort: 'high', disableThinking: true },
    { reasoning_effort: 'high', reasoning: { exclude: false } }, '未知中转站 on/high 附 exclude:false');
  await runThinkingEntries(relayURL, relayModel, { thinkingMode: 'off' }, { thinking: { type: 'disabled' } }, '未知中转站 off/auto');
  await runThinkingEntries(relayURL, relayModel, { thinkingMode: 'off', reasoningEffort: 'high' }, { thinking: { type: 'disabled' } }, '未知中转站 off/high');

  // DeepSeek 官方带工具：default 与 on 保留纯历史补空与工具续轮回放，off 关闭两者。
  const dsURL = 'https://api.deepseek.com/v1', dsModel = 'deepseek-v4-flash';
  const pureHistory = [{ role: 'user', content: '先聊一句' }, { role: 'assistant', content: '纯历史正文' }, ...messages];
  for (const mode of ['default', 'on', 'off']) {
    const client = factory.createAIClient({ baseURL: dsURL, apiKey: 'fixture-only-not-a-key', model: dsModel, thinkingMode: mode, disableThinking: mode !== 'off' });
    serve('complete', JSON.stringify({ choices: [{ message: { role: 'assistant', reasoning_content: '真实思考', content: '', tool_calls: [tool] }, finish_reason: 'tool_calls' }] }));
    const beforeFirst = requests.length;
    const turn = await client.chatWithTools(pureHistory, tools);
    assert.equal(turn.success, true, `DeepSeek ${mode} 工具首回合`);
    assert.equal(requests.length, beforeFirst + 1, 'DeepSeek 工具首回合只发一次 HTTP');
    const historySent = requests.at(-1).messages.find(item => item.content === '纯历史正文');
    if (mode === 'off') {
      assert.equal(Object.hasOwn(historySent, 'reasoning_content'), false, 'off 关闭纯历史补空');
      assert.equal(reasoning.resolveThinkingDisabled(dsURL, dsModel, mode), true);
    } else {
      assert.equal(historySent.reasoning_content, '', 'default/on 保留纯历史补空');
    }

    serve('complete', JSON.stringify({ choices: [{ message: { role: 'assistant', content: '续轮完成' }, finish_reason: 'stop' }] }));
    const next = [...pureHistory, { role: 'assistant', content: '', reasoningReplay: turn.reasoningReplay, tool_calls: turn.toolCalls },
      { role: 'tool', tool_call_id: tool.id, name: 'inspect', content: '观察' }];
    const beforeNext = requests.length;
    assert.equal((await client.chatWithTools(next, tools)).success, true);
    assert.equal(requests.length, beforeNext + 1, 'DeepSeek 工具续轮只发一次 HTTP');
    const replayed = requests.at(-1).messages.find(item => item.tool_calls);
    assert.equal(replayed.reasoning_content, '真实思考', '工具续轮回放原生思考原文');
    assert.equal(Object.hasOwn(replayed, 'reasoningReplay'), false, '回放不双重编码内部字段');
  }
  assertions += 5;

  console.log(`可选元数据：${metadataChecks} 组容错、${toolChecks} 组回放裁决及冲突／快照回归通过。`);
  console.log(`AI 思考兼容：${assertions} 组三传输样本、原文诊断、工具续轮元数据、逐字分片、快照、取消与 400 验证通过。`);
} finally {
  globalThis.fetch = original.fetch;
  globalThis.XMLHttpRequest = original.xhr;
}
