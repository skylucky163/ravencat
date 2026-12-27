import { repoRoot as root } from '../helpers/repo-root.mjs';
import { agentToolSchemaDependencies } from '../helpers/agent-tool-schema-dependencies.mjs';
/** 验证工具包实际暴露与执行边界，覆盖两种模型传输形式。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const cache = new Map();
function load(relativePath) {
  if (cache.has(relativePath)) return cache.get(relativePath);
  const module = { exports: {} };
  cache.set(relativePath, module.exports);
  const code = ts.transpileModule(fs.readFileSync(path.join(root, relativePath), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'exports', 'module', code)((specifier) => {
    if (Object.hasOwn(agentToolSchemaDependencies, specifier)) return agentToolSchemaDependencies[specifier];
    if (specifier === '@platform/ai') return { aiHttpDiagnostics: { attachProtocolRejection: async () => {} } };
    if (specifier === '@shared/aiTools') return load('src/shared/aiTools/AgentToolInputSchema.ts');
    assert.ok(specifier.startsWith('.'), `未声明依赖：${specifier}`);
    return load(path.posix.normalize(path.posix.join(path.posix.dirname(relativePath), specifier + '.ts')));
  }, module.exports, module);
  return module.exports;
}
const { AgentRuntime } = load('src/platform/agentRuntime/AgentRuntime.ts');
const { AgentToolRegistry } = load('src/platform/agentRuntime/AgentToolRegistry.ts');
const { registerToolPackagesForHostRun } = load('src/host/composition/agent/ToolPackageExposure.ts');
const { AgentToolExecutor } = load('src/platform/agentRuntime/AgentToolExecutor.ts');
function createFixture(allowedToolNames = ['read_memory', 'open_app', 'netease_search_songs'], directToolNames = []) {
  const registry = new AgentToolRegistry();
  const calls = [];
  const bindings = [['memory', 'read_memory'], ['memory', 'remember_memory'], ['deviceControl', 'open_app'], ['neteaseMusic', 'netease_search_songs']].map(([packageId, name]) => {
    const tool = {
      descriptor: { name, description: `简介 ${name}`, inputSchema: {
        type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false,
      }, owner: packageId, source: 'local', risk: 'safe_read', idempotency: 'idempotent' },
      execute: async (input) => { calls.push({ name, input }); return { status: 'success', data: input, modelContent: '查询成功' }; },
    };
    registry.register(tool);
    return { packageId, tool };
  });
  const exposure = registerToolPackagesForHostRun({ registry, allowedToolNames, bindings, directToolNames });
  return { registry, exposure, calls, allowedToolNames: [...allowedToolNames, ...exposure.metaToolNames] };
}
let callId = 0;
function call(name, args) { return { id: `call-${++callId}`, name, arguments: JSON.stringify(args) }; }
function turn(calls = [], text = '') {
  return { historyItems: [{ role: 'assistant', content: text, reasoningText: '', toolCalls: calls }],
    assistantText: text, reasoningText: '', toolCalls: calls, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    finishReason: calls.length ? 'tool_calls' : 'stop' };
}
async function run(fixture, turns, transport = 'complete', overrides = {}) {
  const requests = [];
  const runtime = new AgentRuntime({ registry: fixture.registry, modelGateway: { runTurn: async (request) => {
    requests.push({ names: request.tools.map(({ name }) => name), tools: request.tools });
    const next = turns[requests.length - 1];
    assert.ok(next, '缺少脚本模型输出');
    return typeof next === 'function' ? next(request) : next;
  } } });
  const result = await runtime.run({ runId: 'package-run', task: {
    id: 'package-task', type: 'chat_reply', source: 'chat', assistantId: 'ai1', sessionId: 's1', goal: '验证拆包',
    allowedToolNames: fixture.allowedToolNames, modelTransport: transport, maxSteps: 8, maxToolCalls: 12,
    maxToolCallsPerStep: 3, createdAt: new Date().toISOString(),
  }, initialHistory: [], resolveVisibleToolNames: () => [...fixture.exposure.metaToolNames, ...fixture.exposure.visibleToolNames()],
  resolveDeferredToolPackage: fixture.exposure.resolveDeferredToolPackage, ...overrides });
  return { result, requests };
}
for (const transport of ['complete', 'stream']) {
  // 特批可在首次请求直接调用；同包剩余工具仍需拆包，展开不重复暴露特批项。
  const directFixture = createFixture(['read_memory', 'remember_memory', 'open_app'], ['read_memory']);
  const directCatalog = directFixture.exposure.instructions().catalog;
  assert.match(directCatalog, /memory：记忆/u);
  assert.doesNotMatch(directCatalog, /用户特批工具|read_memory|remember_memory|简介 |close_tool_package/u);
  assert.equal(directFixture.registry.get('close_tool_package'), undefined);
  const directRun = await run(directFixture, [
    turn([call('read_memory', { query: '直接回忆' }), call('open_tool_package', { package_id: 'memory' })]),
    turn([call('remember_memory', { query: '新记忆' })]), turn([], '完成'),
  ], transport);
  assert.equal(directRun.result.terminalCode, 'COMPLETED');
  assert.deepEqual(new Set(directRun.requests[0].names), new Set(['open_tool_package', 'read_memory']));
  assert.equal(directRun.requests[0].tools.find(({ name }) => name === 'read_memory').description, '简介 read_memory', '特批工具完整说明由 schema 提供');
  assert.deepEqual(new Set(directRun.requests[1].names), new Set(['open_tool_package', 'read_memory', 'remember_memory']));
  assert.equal(directRun.requests[1].names.length, 3, '拆包不得重复暴露特批工具');
  assert.equal(directFixture.exposure.instructions().catalog, directCatalog);
  assert.deepEqual(directFixture.calls.map(({ name }) => name), ['read_memory', 'remember_memory']);
  const fixture = createFixture();
  assert.equal(
    fixture.registry.get('open_tool_package').descriptor.description,
    '拆开工具包，下一步即可使用包内工具，仅本次回复有效。',
  );
  assert.deepEqual(fixture.exposure.visibleToolNames(), []);
  const initialInstructions = fixture.exposure.instructions();
  assert.match(initialInstructions.catalog, /网易云音乐/u);
  assert.doesNotMatch(initialInstructions.catalog, /read_memory|remember_memory|open_app|netease_search_songs/u);
  assert.doesNotMatch(initialInstructions.catalog, /简介 |"description"/u);
  assert.doesNotMatch(initialInstructions.catalog, /"properties"|"required"|"state"/u);
  const { result, requests } = await run(fixture, [
    turn([call('open_tool_package', { package_id: 'memory' }), call('open_tool_package', { package_id: 'neteaseMusic' })]),
    turn([call('read_memory', { query: '记忆' }), call('netease_search_songs', { query: '音乐' })]),
    turn([call('read_memory', { query: '继续记忆' }), call('netease_search_songs', { query: '继续音乐' })]),
    turn([], '正式回复'),
  ], transport);
  assert.equal(result.terminalCode, 'COMPLETED');
  assert.deepEqual(requests[0].names, ['open_tool_package']);
  assert.deepEqual(new Set(requests[1].names), new Set(['open_tool_package', 'read_memory', 'netease_search_songs']));
  assert.deepEqual(requests[1].tools.find(({ name }) => name === 'read_memory').inputSchema.required, ['query']);
  assert.equal(requests[1].tools.find(({ name }) => name === 'read_memory').description, '简介 read_memory', '拆包后完整说明仍随 schema 提供');
  assert.deepEqual(new Set(requests[2].names), new Set(['open_tool_package', 'read_memory', 'netease_search_songs']),
    '同一 Run 后续模型请求持续提供已展开工具');
  assert.equal(fixture.calls.length, 4);
  const openedInstructions = fixture.exposure.instructions();
  assert.equal(openedInstructions.catalog, initialInstructions.catalog, '拆包不得改变包级用途目录');
  assert.deepEqual(openedInstructions, initialInstructions, '拆包状态由 schema 与 observation 表达，固定提示词保持不变');
  assert.equal(createFixture().exposure.instructions().catalog,
    initialInstructions.catalog, '新运行目录不携带上一轮展开事实');
  assert.deepEqual(createFixture().exposure.visibleToolNames(), [], '同一会话 AI 的下一次独立 Run 不继承展开状态');

  const managed = createFixture(['read_memory', 'remember_memory', 'open_app'], ['read_memory']);
  const followUp = await run(managed, [
    turn([call('open_tool_package', { package_id: 'memory' }), call('open_tool_package', { package_id: 'deviceControl' })]),
    turn([call('read_memory', { query: '直接回忆' }), call('open_app', { query: '继续使用' })]),
    turn([call('read_memory', { query: '再查一次' })]),
    turn([], '完成'),
  ], transport);
  assert.equal(followUp.result.terminalCode, 'COMPLETED');
  assert.ok(followUp.requests[1].names.includes('remember_memory'));
  assert.ok(followUp.requests[2].names.includes('open_app'), '已展开工具在后续请求仍然可见');
  assert.deepEqual(managed.exposure.visibleToolNames().sort(), ['open_app', 'read_memory', 'remember_memory'].sort());

  const repeat = createFixture(['read_memory', 'remember_memory']);
  const repeatedOpen = await run(repeat, [
    turn([call('open_tool_package', { package_id: 'memory' })]),
    turn([call('open_tool_package', { package_id: 'memory' })]),
    turn([], '完成'),
  ], transport);
  assert.equal(repeatedOpen.result.terminalCode, 'COMPLETED');
  assert.equal(repeatedOpen.result.steps[0].toolCalls[0].outcome.metadata.currentRunOnly, true);
  assert.equal(repeatedOpen.result.steps[1].toolCalls[0].outcome.status, 'success', '重复拆包保持幂等成功');
  for (const step of repeatedOpen.result.steps.slice(0, 2)) {
    const receipt = step.toolCalls[0].outcome.modelContent;
    assert.match(receipt, /\bread_memory\b/u);
    assert.match(receipt, /\bremember_memory\b/u);
    assert.doesNotMatch(receipt, /open_app|schema|properties|简介/u);
  }
  assert.deepEqual(new Set(repeat.exposure.visibleToolNames()), new Set(['read_memory', 'remember_memory']));

  for (const [terminal, expectedCode] of [
    ['failed', 'MODEL_PROTOCOL_ERROR'], ['cancelled', 'CANCELLED_BY_USER'], ['superseded', 'SUPERSEDED'],
  ]) {
    const terminalFixture = createFixture(['read_memory', 'remember_memory']);
    const controller = new AbortController();
    const { result: terminalResult } = await run(terminalFixture, [
      turn([call('open_tool_package', { package_id: 'memory' })]),
      () => {
        if (terminal === 'failed') return turn([call('open_app', { query: '未暴露' })]);
        controller.abort(terminal === 'cancelled' ? 'CANCELLED_BY_USER' : 'SUPERSEDED');
        return turn([], '停止');
      },
    ], transport, { signal: controller.signal });
    assert.equal(terminalResult.terminalCode, expectedCode, `${terminal} 终态符合 Runtime 裁决`);
    assert.ok(terminalFixture.exposure.visibleToolNames().includes('remember_memory'), '终态前拆包只在本次 Run 生效');
    assert.deepEqual(createFixture().exposure.visibleToolNames(), [], `${terminal} 后的新 Run 不继承展开状态`);
  }
}
// 全包特批时没有空拆包入口；关闭调用权限、未知工具与工具总关闭都不能被星标赋权。
{
  const fixture = createFixture(['read_memory'], ['read_memory', 'open_app', 'retired_tool']);
  assert.deepEqual(fixture.exposure.metaToolNames, []);
  assert.deepEqual(fixture.exposure.visibleToolNames(), ['read_memory']);
  assert.equal(fixture.exposure.instructions().catalog, '');
  const { result } = await run(fixture, [turn([call('read_memory', { query: '常驻' })]), turn([], '完成')]);
  assert.equal(result.terminalCode, 'COMPLETED');
  assert.deepEqual(createFixture([], ['read_memory']).exposure.instructions(), { catalog: '' });
  assert.deepEqual(createFixture([], ['read_memory']).exposure.visibleToolNames(), []);
  assert.deepEqual(createFixture(['read_memory']).exposure.visibleToolNames(), [], '取消星标后恢复拆包流程');
  const partial = createFixture(['read_memory']);
  const receipt = await partial.registry.get('open_tool_package').execute({ package_id: 'memory' });
  assert.match(receipt.modelContent, /\bread_memory\b/u);
  assert.doesNotMatch(receipt.modelContent, /remember_memory/u);
  assert.deepEqual(partial.exposure.visibleToolNames(), ['read_memory'],
    '拆包不能暴露同包未授权的 remember_memory');
  assert.equal(new AgentToolExecutor(partial.registry).prepare(call('remember_memory', { query: '越权' }), {
    allowedToolNames: partial.allowedToolNames,
  }).status, 'rejected', '未授权工具不能通过拆包获得调用资格');
}
// 已授权但尚未拆包的工具调用返回可恢复错误，随后主动拆包并按真实 schema 调用一次成功；同一步拆包与子工具混合整批不执行。
for (const transport of ['complete', 'stream']) {
  const skipped = createFixture(['open_app']);
  const skippedCall = call('open_app', { query: '应用', guessed_reason: '不存在的猜测参数' });
  const recovered = await run(skipped, [
    turn([skippedCall]),
    (request) => {
      const toolObservation = request.history.find((item) => item.role === 'tool');
      assert.equal(toolObservation.toolCallId, skippedCall.id, '保持原始 tool_call_id 配对');
      assert.equal(
        toolObservation.content,
        'open_app 尚未加载，本次调用未执行。请先调用 open_tool_package 加载 deviceControl，下一步按工具定义重新调用。',
      );
      assert.deepEqual(request.tools.map(({ name }) => name), ['open_tool_package'], '可恢复拒绝不得自动拆包');
      return turn([call('open_tool_package', { package_id: 'deviceControl' })]);
    },
    (request) => {
      assert.deepEqual(new Set(request.tools.map(({ name }) => name)), new Set(['open_tool_package', 'open_app']));
      return turn([call('open_app', { query: '真实参数调用' })]);
    },
    turn([], '已打开应用'),
  ], transport);
  assert.equal(recovered.result.terminalCode, 'COMPLETED');
  assert.equal(recovered.result.steps[0].toolCalls[0].outcome.code, 'TOOL_PACKAGE_NOT_OPEN');
  assert.equal(recovered.result.steps[0].toolCalls[0].outcome.retryable, true);
  assert.equal(recovered.result.steps[0].toolCalls[0].outcome.metadata.currentRunOnly, true);
  assert.deepEqual(skipped.calls, [{ name: 'open_app', input: { query: '真实参数调用' } }], '跳步调用不执行业务，拆包后只执行一次');

  const mixedBatch = createFixture(['read_memory', 'open_app'], ['read_memory']);
  const openInBatch = call('open_tool_package', { package_id: 'deviceControl' });
  const directInBatch = call('read_memory', { query: '同批已暴露副作用操作' });
  const unopenedInBatch = call('open_app', { query: '同批未拆包工具' });
  const mixedResult = await run(mixedBatch, [
    turn([openInBatch, directInBatch, unopenedInBatch]),
    (request) => {
      assert.deepEqual(mixedBatch.calls, [], '包含未暴露工具的混合批次整批不执行，避免部分副作用已执行');
      assert.deepEqual(mixedBatch.exposure.visibleToolNames(), ['read_memory'], '同批的拆包调用也不得提前生效');
      assert.deepEqual(
        request.history.filter((item) => item.role === 'tool').map((item) => item.toolCallId),
        [openInBatch.id, directInBatch.id, unopenedInBatch.id],
      );
      return turn([call('open_tool_package', { package_id: 'deviceControl' })]);
    },
    turn([call('read_memory', { query: '重排后执行' }), call('open_app', { query: '拆包后执行' })]),
    turn([], '混合恢复完成'),
  ], transport);
  assert.equal(mixedResult.result.terminalCode, 'COMPLETED');
  assert.deepEqual(
    mixedResult.result.steps[0].toolCalls.map(({ outcome }) => outcome.code),
    ['TOOL_NOT_EXECUTED', 'TOOL_NOT_EXECUTED', 'TOOL_PACKAGE_NOT_OPEN'],
  );
  assert.ok(mixedResult.result.steps[0].toolCalls.every(({ outcome }) => outcome.metadata?.currentRunOnly === true));
  assert.deepEqual(mixedBatch.calls.map(({ name }) => name), ['read_memory', 'open_app']);

  // 已拆包后仍可能猜错工具名。整批不执行，纠错只列出当前请求已经暴露的名称。
  const typo = createFixture(['read_memory', 'open_app']);
  const valid = call('read_memory', { query: '同批未执行' });
  const guessed = call('unknown_tool', {});
  const corrected = await run(typo, [
    turn([call('open_tool_package', { package_id: 'memory' })]),
    turn([valid, guessed]),
    request => {
      assert.deepEqual(typo.calls, []);
      const observations = request.history.slice(-2);
      assert.deepEqual(observations.map(item => item.toolCallId), [valid.id, guessed.id]);
      assert.match(observations[1].content, /read_memory/);
      assert.doesNotMatch(observations[1].content, /remember_memory|open_app|deviceControl/);
      return turn([call('read_memory', { query: '重新选择' })]);
    },
    turn([], '完成'),
  ], transport);
  assert.equal(corrected.result.terminalCode, 'COMPLETED');
  assert.deepEqual(corrected.result.steps[1].toolCalls.map(item => item.outcome.code), ['TOOL_NOT_EXECUTED', 'TOOL_NOT_FOUND']);
  assert.equal(corrected.result.toolCallCount, 4);
  assert.deepEqual(typo.calls, [{ name: 'read_memory', input: { query: '重新选择' } }]);

  // 已注册但未授权的工具仍不可通过猜名获得拆包提示。
  for (const illegalCall of [call('remember_memory', { query: '未授权同包工具' }), call('open_app', { query: '未授权其他包工具' })]) {
    const unauthorizedFixture = createFixture(['read_memory']);
    const { result } = await run(unauthorizedFixture, [turn([illegalCall])], transport);
    assert.equal(result.terminalCode, 'MODEL_PROTOCOL_ERROR');
    assert.equal(result.steps[0].toolCalls.length, 0);
    assert.equal(unauthorizedFixture.calls.length, 0);
  }
}
// 工具预算耗尽后即使跳步调用未拆包工具也直接进入无工具收口，不能绕过预算重新打开工具阶段。
{
  const exhaustedFixture = createFixture(['open_app']);
  const { result, requests } = await run(exhaustedFixture, [
    turn([call('open_app', { query: '占用唯一工具预算' })]),
    turn([], '预算收口完成'),
  ], 'complete', {
    task: {
      id: 'unopened-budget', type: 'chat_reply', source: 'chat', assistantId: 'ai1', sessionId: 's1', goal: '未拆包预算收口',
      allowedToolNames: exhaustedFixture.allowedToolNames, modelTransport: 'complete',
      maxSteps: 3, maxToolCalls: 1, maxToolCallsPerStep: 1, createdAt: new Date().toISOString(),
    },
  });
  assert.equal(result.terminalCode, 'COMPLETED');
  assert.equal(result.steps[0].toolCalls[0].outcome.code, 'TOOL_PACKAGE_NOT_OPEN');
  assert.deepEqual(requests[1].names, [], '唯一工具额度耗尽后下一步强制无工具最终回答');
}
// 历史保存的包 ID 不能赋权，未授权工具连简介都不可见。
{
  const fixture = createFixture(['open_app']);
  assert.deepEqual(fixture.exposure.visibleToolNames(), []);
  assert.doesNotMatch(fixture.exposure.instructions().catalog, /read_memory|netease_search_songs/u);
  assert.match(fixture.exposure.instructions().catalog, /打开应用/u);
  assert.doesNotMatch(fixture.exposure.instructions().catalog, /闹钟|记忆|网易云音乐/u);
  const executor = new AgentToolExecutor(fixture.registry);
  const rejected = executor.prepare(call('open_tool_package', { package_id: 'memory' }), { allowedToolNames: fixture.allowedToolNames });
  assert.equal(rejected.outcome.code, 'TOOL_INPUT_INVALID');
  const opened = await fixture.registry.get('open_tool_package').execute({ package_id: 'deviceControl' });
  assert.equal(opened.status, 'success');
  assert.deepEqual(fixture.exposure.visibleToolNames(), ['open_app']);
}
// 参数继续由唯一 Runtime 输入边界校验。
{
  const fixture = createFixture(['read_memory'], ['read_memory']);
  const { result } = await run(fixture, [turn([call('read_memory', {})]), turn([], '参数不足')]);
  assert.equal(result.steps[0].toolCalls[0].outcome.code, 'TOOL_INPUT_INVALID');
  assert.equal(fixture.calls.length, 0);
}
// 工具预算用尽仍强制收口；拆包调用同样消耗工具预算。
{
  const fixture = createFixture(['read_memory']);
  const { result, requests } = await run(fixture, [turn([call('open_tool_package', { package_id: 'memory' })]), turn([], '完成')], 'complete', {
    task: { id: 'budget', type: 'chat_reply', source: 'chat', assistantId: 'ai1', sessionId: 's1', goal: '预算',
      allowedToolNames: fixture.allowedToolNames, modelTransport: 'complete', maxSteps: 3, maxToolCalls: 1, maxToolCallsPerStep: 1, createdAt: new Date().toISOString() },
  });
  assert.equal(result.terminalCode, 'COMPLETED');
  assert.deepEqual(requests[1].names, []);
}
{
  const fixture = createFixture([]);
  assert.deepEqual(fixture.exposure.metaToolNames, []);
  assert.deepEqual(fixture.exposure.instructions(), { catalog: '' });
}
console.log('工具包拆封、即时 schema 暴露、多包、权限隔离、两种传输与预算收口验证通过。');
