/** 验证诊断页两层展示：第一层默认安全摘要与复制、三态文案；第二层默认折叠、确认展开与重开复位。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import React from 'react';
import { act, create } from 'react-test-renderer';
import ts from 'typescript';
import { loadTypeScriptModule } from '../helpers/load-typescript-module.mjs';

const require = createRequire(import.meta.url);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const errorMapping = loadTypeScriptModule('src/platform/ai/errorMapping.ts');
const { buildHttpDiagnosticSummary } = loadTypeScriptModule('src/platform/ai/HttpDiagnosticSummary.ts', {
  './errorMapping': errorMapping,
  './OpenAIMessageDecoder': loadTypeScriptModule('src/platform/ai/OpenAIMessageDecoder.ts'),
});

const USER_SECRET = 'SYNTH_USER_PROMPT_SECRET_71';
const REPLY_SECRET = 'SYNTH_REPLY_BODY_SECRET_82';
const REASONING_SECRET = 'SYNTH_REASONING_SECRET_93';
const RAW_ERROR_SECRET = 'SYNTH_RAW_ERROR_MESSAGE_104';
const QUERY_SECRET = 'SYNTH_QUERY_TRACE_115';

const cleanRequestBody = JSON.stringify({
  model: 'clean-model', stream: false, reasoning_effort: 'high', temperature: 0, max_tokens: 0,
  messages: [{ role: 'user', content: USER_SECRET }],
});
const cleanResponseBody = JSON.stringify({
  id: 'msg-1', usage: { prompt_tokens: 5, completion_tokens: 0, total_tokens: 5, prompt_tokens_details: { cached_tokens: 0 } },
  choices: [{ finish_reason: 'stop', message: { content: '', reasoning_content: '' } }],
});
const cleanRecord = {
  id: 'clean', startedAt: '2026-10-28T01:00:00.000Z', completedAt: '2026-10-28T01:00:01.000Z',
  url: `https://api.example.com/v1/chat/completions?trace=${QUERY_SECRET}`, method: 'POST', model: 'clean-model',
  transport: 'complete', status: 200, requestBody: cleanRequestBody, responseBody: cleanResponseBody, error: null,
  summary: buildHttpDiagnosticSummary({
    scope: 'chat', transport: 'complete', requestBody: cleanRequestBody, responseBody: cleanResponseBody,
    status: 200, startedAt: '2026-10-28T01:00:00.000Z', completedAt: '2026-10-28T01:00:01.000Z',
  }),
  protocolIssues: [{ code: 'invalid_detail', path: 'reasoning_details[0]', frame: 1 }],
};

const largeRequestBody = JSON.stringify({
  model: 'large-model', stream: true, messages: [{ role: 'user', content: `${USER_SECRET}${'请'.repeat(3990) + '📦' + '求'.repeat(3998) + '🐈'}` }],
});
const richRecord = {
  id: 'rich', startedAt: '2026-10-28T01:10:00.000Z', completedAt: '2026-10-28T01:10:02.000Z',
  url: `https://example.com/v1/chat/completions?trace=${QUERY_SECRET}&keep=1#frag=${QUERY_SECRET}`, method: 'POST', model: 'large-model',
  transport: 'stream', status: 200, requestBody: largeRequestBody,
  responseBody: `data: {"text":"${REPLY_SECRET}"}\r\n\r\n`.repeat(20_000),
  error: `${RAW_ERROR_SECRET}：复述了 ${USER_SECRET}`,
  summary: buildHttpDiagnosticSummary({
    scope: 'chat', transport: 'stream', requestBody: largeRequestBody,
    responseBody: `data: {"text":"${REPLY_SECRET}"}\r\n\r\n`.repeat(20_000),
    status: 200, startedAt: '2026-10-28T01:10:00.000Z', completedAt: '2026-10-28T01:10:02.000Z',
    error: new Error(RAW_ERROR_SECRET),
  }),
};

const nonJsonRaw = '<html>SYNTH_HTML_RAW_116</html>';
const notCollectedRecord = {
  id: 'not-collected', startedAt: '2026-10-28T02:00:00.000Z', completedAt: '2026-10-28T02:00:00.100Z',
  url: 'https://api.example.com/v1/chat/completions', method: 'POST', model: 'err-model',
  transport: 'complete', status: 502, requestBody: '{"model":"err-model"}', responseBody: nonJsonRaw,
  error: RAW_ERROR_SECRET + ' HTML',
  summary: buildHttpDiagnosticSummary({
    scope: 'chat', transport: 'complete', requestBody: '{"model":"err-model"}', responseBody: nonJsonRaw,
    status: 502, startedAt: '2026-10-28T02:00:00.000Z', completedAt: '2026-10-28T02:00:00.100Z',
    error: new Error(RAW_ERROR_SECRET),
  }),
};

const legacyRecord = {
  id: 'legacy', startedAt: '2026-10-20T00:00:00.000Z', completedAt: '2026-10-20T00:00:01.000Z',
  url: 'https://legacy.example/v1/chat/completions?token=hidden', method: 'POST', model: 'legacy-model',
  transport: 'complete', status: 200,
  requestBody: '本轮含私有上下文，已省略原文。', responseBody: '本轮含私有上下文，已省略原文。', error: null,
};

const nonChatRequest = JSON.stringify({ model: 'img-model', prompt: USER_SECRET });
const nonChatRecord = {
  id: 'non-chat', startedAt: '2026-10-28T03:00:00.000Z', completedAt: '2026-10-28T03:00:00.300Z',
  url: `https://images.example/v1/images/generations?api_key=${QUERY_SECRET}`, method: 'POST', model: 'img-model',
  transport: 'complete', status: 200, requestBody: nonChatRequest, responseBody: '[图片内容已省略：base64]', error: null,
  summary: buildHttpDiagnosticSummary({
    scope: 'non_chat', transport: 'complete', requestBody: nonChatRequest, responseBody: '[图片内容已省略：base64]',
    status: 200, startedAt: '2026-10-28T03:00:00.000Z', completedAt: '2026-10-28T03:00:00.300Z',
  }),
};

const rejectedRequest = JSON.stringify({
  model: 'rejected-model', stream: false, messages: [{ role: 'user', content: USER_SECRET }],
});
const rejectedResponse = JSON.stringify({
  id: 'msg-rejected', choices: [{ finish_reason: 'tool_calls', message: {
    content: REPLY_SECRET, thought_signature: 'SYNTH_SIG_PRESENTATION',
    tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'lookup', arguments: '{"q":"SYNTH_ARG_SECRET_66"}' } }],
  } }],
});
const rejectedRecord = {
  id: 'rejected', startedAt: '2026-10-28T04:00:00.000Z', completedAt: '2026-10-28T04:00:01.000Z',
  url: `https://api.example.com/v1/chat/completions?trace=${QUERY_SECRET}`, method: 'POST', model: 'rejected-model',
  transport: 'complete', status: 200, requestBody: rejectedRequest, responseBody: rejectedResponse, error: null,
  summary: {
    ...buildHttpDiagnosticSummary({
      scope: 'chat', transport: 'complete', requestBody: rejectedRequest, responseBody: rejectedResponse,
      status: 200, startedAt: '2026-10-28T04:00:00.000Z', completedAt: '2026-10-28T04:00:01.000Z',
      correlation: { runId: 'run-06d-corr', stepIndex: 4 },
    }),
    protocolRejection: { reason: 'private_silence_with_tools' },
  },
};
const unknownReasonRecord = {
  ...rejectedRecord,
  id: 'unknown-reason', model: 'unknown-reason-model',
  summary: { ...rejectedRecord.summary, protocolRejection: { reason: 'legacy_synthetic_reason' } },
};

const PROVIDER_FREE_SECRET = 'SYNTH_PROVIDER_FREE_TEXT_209';
const backfillRecord = {
  ...cleanRecord,
  id: 'backfill', model: 'backfill-model',
  summary: buildHttpDiagnosticSummary({
    scope: 'chat', transport: 'complete', requestBody: cleanRequestBody, responseBody: cleanResponseBody,
    status: 200, startedAt: '2026-10-28T04:10:00.000Z', completedAt: '2026-10-28T04:10:01.000Z',
    correlation: { runId: 'run-live-backfill', stepIndex: 3 },
  }),
};
const unsafeProviderResponse = JSON.stringify({
  id: `id-line\n${PROVIDER_FREE_SECRET}${'z'.repeat(300)}`,
  choices: [{ finish_reason: `stop\n${PROVIDER_FREE_SECRET}`, message: { content: 'ok' } }],
});
const unsafeProviderRecord = {
  ...cleanRecord,
  id: 'unsafe-provider', model: 'unsafe-provider-model', responseBody: unsafeProviderResponse,
  summary: {
    ...buildHttpDiagnosticSummary({
      scope: 'chat', transport: 'complete', requestBody: cleanRequestBody, responseBody: unsafeProviderResponse,
      status: 200, startedAt: '2026-10-28T04:20:00.000Z', completedAt: '2026-10-28T04:20:01.000Z',
    }),
    providerErrorCode: `code\n${PROVIDER_FREE_SECRET}`,
    protocolRejection: { reason: `reason line1\n${PROVIDER_FREE_SECRET}${'r'.repeat(200)}` },
  },
};

let dialog;
let dialogOpens = 0;
let copyFailure = false;
let diagnosticsListener = null;
let diagnosticsEnabled = true;
let diagnosticsRecords = [cleanRecord, richRecord, notCollectedRecord, legacyRecord, nonChatRecord,
  rejectedRecord, unknownReasonRecord, backfillRecord, unsafeProviderRecord];
let snapshotReads = 0;
const copied = [];
const ListItemStub = ({ titleContent, rightContent, onPress, style }) =>
  React.createElement('TouchableOpacity', { onPress, style }, titleContent ?? null, rightContent ?? null);
const mocks = {
  'react-native': {
    ScrollView: 'ScrollView', Text: 'Text', TouchableOpacity: 'TouchableOpacity', View: 'View',
    Animated: {
      View: 'AnimatedView',
      Value: class { setValue() {} interpolate() { return '0deg'; } },
      timing: () => ({ start() {} }),
    },
    Easing: { linear: value => value },
  },
  'lucide-react-native': { ChevronDown: 'ChevronDown', ChevronRight: 'ChevronRight', RefreshCw: 'RefreshCw' },
  'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
  '@platform/ai': { aiHttpDiagnostics: {
    getSnapshot: async () => {
      snapshotReads += 1;
      return { enabled: diagnosticsEnabled, error: null, records: diagnosticsRecords };
    },
    subscribe: listener => {
      diagnosticsListener = listener;
      return () => { diagnosticsListener = null; };
    },
    setEnabled: async enabled => {
      diagnosticsEnabled = enabled;
      diagnosticsListener();
    },
    clear: async () => {
      diagnosticsRecords = [];
      diagnosticsListener();
    },
  } },
  '@platform/device': {
    TextSelectionScrollView: 'TextSelectionScrollView',
    copyTextToClipboard: value => {
      if (copyFailure) throw new Error('剪贴板不可用');
      copied.push(value);
    },
  },
  '@shared/theme': {
    useTheme: () => ({ colors: { text: { secondary: 'gray', tertiary: 'gray' } } }),
    ThemedSurface: 'ThemedSurface',
  },
  '@shared/ui': {
    Button: 'Button', ToggleField: 'ToggleField', EmptyState: 'EmptyState', ListItem: ListItemStub,
    showAppDialog: value => { dialog = value; dialogOpens += 1; },
    ModalSheet: ({ visible, children }) => visible ? React.createElement('ModalSheet', null, children) : null,
  },
  '@shared/ui/NavigationHeader': { __esModule: true, default: 'NavigationHeader' },
  './AIRequestDiagnosticsScreen.styles': {
    createHttpDiagnosticsStyles: () => ({ raw: 'RAW_BODY_STYLE' }),
  },
};
const module = { exports: {} };
const code = ts.transpileModule(fs.readFileSync(new URL('../../src/features/miniPrograms/presentation/httpDiagnostics/AIRequestDiagnosticsScreen.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText;
new Function('require', 'module', 'exports', code)(id => {
  if (id === 'react' || id === 'react/jsx-runtime') return require(id);
  assert.ok(Object.hasOwn(mocks, id), `缺少依赖 ${id}`);
  return mocks[id];
}, module, module.exports);

let screen;
const allTexts = () => screen.root.findAllByType('Text').map(item => item.children.join('')).join('\n');
const rawBodies = () => screen.root.findAllByType('Text').filter(item => item.props.style === 'RAW_BODY_STYLE')
  .map(item => item.children.join(''));
const button = (node, title) => node.findAllByType('Button').find(item => item.props.title === title);
const textsOf = node => node.findAllByType('Text').map(item => item.children.join('')).join(' ');
const rowValue = label => {
  const labelNode = screen.root.findAllByType('Text').find(item => item.children.join('') === label);
  assert.ok(labelNode, `摘要行标签应存在：${label}`);
  const texts = labelNode.parent.findAllByType('Text').map(item => item.children.join(''));
  return texts[1];
};
const toggle = label => screen.root.findAllByType('TouchableOpacity')
  .find(item => item.props.accessibilityLabel?.startsWith(`${label}，`));
const press = async node => {
  assert.ok(node, '操作入口应存在');
  assert.ok(!node.props.disabled, '操作应可用');
  await act(async () => { node.props.onPress(); });
};
const pressDialogButton = async text => {
  const item = dialog?.buttons.find(entry => entry.text === text);
  assert.ok(item, `弹窗按钮应存在：${text}`);
  await act(async () => { await item.onPress?.(); });
};
const openRecord = async model => {
  await press(screen.root.findAllByType('TouchableOpacity').find(item => textsOf(item).includes(`${model} ·`)));
};
const closeModal = async () => {
  await act(async () => { screen.root.findByType(mocks['@shared/ui'].ModalSheet).props.onClose(); });
};
const openSecondLayer = async () => {
  await press(toggle('原始请求与响应'));
  assert.match(dialog.message, /聊天正文|提示词/);
  assert.deepEqual(rawBodies(), [], '确认弹窗出现期间第二层仍保持折叠');
  await pressDialogButton('展开查看');
};
const copyRaw = async label => {
  await press(button(screen.root, `复制${label}`));
  await pressDialogButton(`复制${label}`);
};
const paginateAll = async title => {
  await press(toggle(title));
  const sectionRoot = toggle(title).parent;
  const pages = [];
  for (;;) {
    const bodyNodes = sectionRoot.findAllByType('Text').filter(item => item.props.style === 'RAW_BODY_STYLE');
    assert.equal(bodyNodes.length, 1);
    const page = bodyNodes[0].children.join('');
    assert.ok(page.length > 0 && page.length <= 8192, '每次只向原生排版提交有界文本');
    assert.ok(page.isWellFormed(), '页边界不能拆开 emoji 代理对');
    pages.push(page);
    const next = button(sectionRoot, '下一页');
    if (next.props.disabled) break;
    await press(next);
  }
  return pages;
};

try {
  await act(async () => { screen = create(React.createElement(module.exports.AIRequestDiagnosticsScreen, { onBack() {} })); });
  assert.equal(snapshotReads, 1);
  const helpText = screen.root.findByType('NavigationHeader').props.help.sections
    .map(section => `${section.title}${section.body}`).join('\n');
  assert.match(helpText, /不进入应用备份/);
  assert.match(helpText, /不自动上传/);
  assert.match(helpText, /关闭开关只停止新增/);
  assert.match(helpText, /恢复出厂删除记录/);
  assert.doesNotMatch(helpText, /随本地备份|原样保存，不分析/u);

  // 列表页只显示主机+路径与分类标签，不显示 query、原始错误或正文。
  const listText = allTexts();
  assert.ok(listText.includes('api.example.com/v1/chat/completions'));
  assert.ok(!listText.includes(QUERY_SECRET) && !listText.includes('trace='), '列表绝不显示 URL query');
  assert.ok(!listText.includes(RAW_ERROR_SECRET) && !listText.includes(USER_SECRET), '列表不显示原始错误或正文');
  assert.ok(listText.includes('正常') && listText.includes('HTTP 拒绝'), '列表显示简短错误分类标签');
  const listItemFor = model => screen.root.findAllByType('TouchableOpacity')
    .find(item => textsOf(item).includes(`${model} ·`));
  assert.match(textsOf(listItemFor('rejected-model')), /HTTP 200 · 协议拒收/);
  assert.doesNotMatch(textsOf(listItemFor('rejected-model')), /正常/, '已协议拒收回合不能用“正常”概括');
  assert.match(textsOf(listItemFor('unknown-reason-model')), /协议拒收/);
  assert.doesNotMatch(textsOf(listItemFor('clean-model')), /协议拒收/, '普通 HTTP 200 记录不标协议拒收');

  // 1) 第一层默认摘要：区分 0 与“未返回该字段”，不含任何原文、原始错误与 query，复制一致。
  await openRecord('clean-model');
  assert.equal(rowValue('temperature'), '0');
  assert.equal(rowValue('max_tokens'), '0');
  assert.equal(rowValue('cached_tokens'), '0');
  assert.equal(rowValue('completion_tokens'), '0');
  assert.equal(rowValue('正文字符数'), '0');
  assert.equal(rowValue('推理字符数'), '0');
  assert.equal(rowValue('top_p'), '未返回该字段');
  assert.equal(rowValue('协议问题数'), '1');
  assert.equal(rowValue('providerMessageId'), 'msg-1');
  assert.equal(rowValue('finishReason'), 'stop');
  assert.equal(rowValue('签名/密文字段'), '否');
  assert.match(rowValue('错误分类'), /正常（none）/);
  assert.ok(button(screen.root, '复制安全摘要'));
  assert.equal(button(screen.root, '复制请求正文'), undefined);
  assert.equal(button(screen.root, '复制响应正文'), undefined);
  const cleanFirstLayer = allTexts();
  for (const secret of [USER_SECRET, QUERY_SECRET, REASONING_SECRET, RAW_ERROR_SECRET]) {
    assert.ok(!cleanFirstLayer.includes(secret), `第一层不得包含 ${secret}`);
  }
  assert.deepEqual(rawBodies(), [], '第二层折叠时原生 Text 中无原文');

  const readsBeforeCopy = snapshotReads;
  const dialogsBeforeCopy = dialogOpens;
  await press(button(screen.root, '复制安全摘要'));
  assert.equal(dialogOpens, dialogsBeforeCopy, '复制安全摘要无需弹窗确认');
  assert.ok(copied.at(-1).includes('cached_tokens：0') && copied.at(-1).includes('top_p：未返回该字段'));
  for (const secret of [USER_SECRET, QUERY_SECRET, REASONING_SECRET, RAW_ERROR_SECRET, 'trace=']) {
    assert.ok(!copied.at(-1).includes(secret), `复制的安全摘要不得包含 ${secret}`);
  }
  assert.match(allTexts(), /已复制安全摘要/);
  assert.equal(snapshotReads, readsBeforeCopy, '复制摘要与第一层展示不触发额外 getSnapshot');

  // 2) 第二层确认取消与确认展开：取消不展开；确认后出现原始错误与内部折叠正文区，且不读存储。
  await press(toggle('原始请求与响应'));
  assert.equal(button(screen.root, '复制请求正文'), undefined);
  await pressDialogButton('取消');
  assert.equal(button(screen.root, '复制请求正文'), undefined, '取消后仍保持折叠');
  await openSecondLayer();
  assert.ok(allTexts().includes('原始错误：无'), '确认后第二层显示原始错误区');
  assert.equal(rawBodies().length, 0, '展开第二层后内部正文区仍各自默认折叠');
  assert.equal(snapshotReads, 1, '展开第二层不触发 getSnapshot');

  await press(toggle('请求正文（原文）'));
  const singlePage = rawBodies();
  assert.equal(singlePage.join(''), cleanRequestBody, '短正文完整展示且不附加分页内容');
  await copyRaw('请求正文');
  assert.equal(copied.at(-1), cleanRequestBody);
  await closeModal();

  // 1b) HTTP 200 协议拒收记录：第一层与复制安全摘要展示 runId/stepIndex/中文原因码且不含正文。
  await openRecord('rejected-model');
  assert.equal(rowValue('HTTP 状态'), 'HTTP 200');
  assert.equal(rowValue('runId'), 'run-06d-corr');
  assert.equal(rowValue('stepIndex'), '4');
  assert.equal(rowValue('协议拒绝原因码'), '私聊静默同时调用工具（private_silence_with_tools）');
  assert.equal(rowValue('HTTP 状态'), 'HTTP 200');
  assert.doesNotMatch(rowValue('错误分类'), /正常/, '协议拒收详情错误分类不得写正常');
  assert.equal(rowValue('签名/密文字段'), '是');
  await press(button(screen.root, '复制安全摘要'));
  const rejectedSafeText = copied.at(-1);
  assert.ok(rejectedSafeText.includes('runId：run-06d-corr'));
  assert.ok(rejectedSafeText.includes('stepIndex：4'));
  assert.ok(rejectedSafeText.includes('协议拒绝原因码：私聊静默同时调用工具（private_silence_with_tools）'));
  assert.ok(!rejectedSafeText.includes('正常'), '协议拒收复制摘要不得含“正常”');
  for (const secret of [USER_SECRET, REPLY_SECRET, QUERY_SECRET, 'lookup', 'SYNTH_ARG_SECRET_66']) {
    assert.ok(!rejectedSafeText.includes(secret), `复制安全摘要不得包含 ${secret}`);
    assert.ok(!allTexts().includes(secret), `第一层详情不得包含 ${secret}`);
  }

  await closeModal();
  await openRecord('unknown-reason-model');
  assert.equal(rowValue('协议拒绝原因码'), 'legacy_synthetic_reason');
  await press(button(screen.root, '复制安全摘要'));
  assert.ok(copied.at(-1).includes('协议拒绝原因码：legacy_synthetic_reason'));
  await closeModal();

  // 1c) 服务商自由文本、超长标识、多行异常 finish_reason / reason 不进入第一层或复制摘要，合法短标识保留。
  await openRecord('unsafe-provider-model');
  assert.equal(rowValue('finishReason'), '[结束原因异常，已隐藏]');
  assert.equal(rowValue('providerMessageId'), '[标识异常，已隐藏]');
  assert.equal(rowValue('Provider 错误码'), '[错误码异常，已隐藏]');
  assert.equal(rowValue('协议拒绝原因码'), '未识别的协议拒收原因');
  await press(button(screen.root, '复制安全摘要'));
  for (const surface of [allTexts(), copied.at(-1)]) {
    assert.ok(!surface.includes(PROVIDER_FREE_SECRET), '服务商自由文本绝不进入第一层或复制摘要');
    assert.ok(!surface.includes('z'.repeat(100)), '超长标识绝不原样进入第一层或复制摘要');
  }
  await closeModal();

  // 大正文记录：重开自动折叠、分页无缺失且代理对完整、复制完整原文、开关弹窗不触发存储读取。
  await openRecord('large-model');
  assert.deepEqual(rawBodies(), []);
  assert.equal(button(screen.root, '复制请求正文'), undefined, '重开详情自动恢复第二层折叠');
  assert.ok(!allTexts().includes(RAW_ERROR_SECRET) && !allTexts().includes(QUERY_SECRET), '重开后第一层仍无原始报错与 query');
  assert.equal(snapshotReads, 1);
  await openSecondLayer();
  assert.ok(allTexts().includes(RAW_ERROR_SECRET), '确认后第二层显示脱敏原始错误文本');
  const requestPages = await paginateAll('请求正文（原文）');
  assert.ok(requestPages.length > 1);
  assert.equal(requestPages.join(''), largeRequestBody, '逐页阅读完整请求无缺失或重复');
  await press(button(toggle('请求正文（原文）').parent, '上一页'));
  await copyRaw('请求正文');
  assert.equal(copied.at(-1), largeRequestBody, '翻页后复制仍是完整请求');

  const responsePages = await paginateAll('响应正文（原文）');
  assert.equal(responsePages.join(''), richRecord.responseBody, '百万级响应逐页拼接完整');
  await copyRaw('响应正文');
  assert.equal(copied.at(-1), richRecord.responseBody, '复制响应正文为完整原文');
  assert.equal(snapshotReads, 1, '第二层展开、分页与复制均为纯本地交互');

  copyFailure = true;
  await press(button(screen.root, '复制安全摘要'));
  assert.match(allTexts(), /复制失败：剪贴板不可用/);
  copyFailure = false;

  // 3) 未采集三态、旧记录无 summary 与非对话记录展示。
  await closeModal();
  await openRecord('err-model');
  assert.equal(rowValue('正文字符数'), '未采集');
  assert.equal(rowValue('工具调用数'), '未采集');
  assert.equal(rowValue('签名/密文字段'), '未采集', '解析失败时签名不可判断，不能显示为否');
  assert.equal(rowValue('Provider 错误码'), '未返回该字段');
  assert.match(rowValue('错误分类'), /HTTP 拒绝（http）/);
  assert.ok(!allTexts().includes(RAW_ERROR_SECRET) && !allTexts().includes('SYNTH_HTML_RAW_116'));

  await closeModal();
  await openRecord('legacy-model');
  assert.match(allTexts(), /旧记录未采集摘要/);
  assert.deepEqual(rawBodies(), [], '旧记录默认同样折叠第二层');

  await closeModal();
  await openRecord('img-model');
  assert.match(allTexts(), /非对话请求/);
  assert.ok(!allTexts().includes(USER_SECRET) && !allTexts().includes(QUERY_SECRET), 'non_chat 第一层不含提示词或 query');
  assert.deepEqual(rawBodies(), []);

  // 4) 关闭开关保留记录、开启确认、清空与单次刷新。
  await closeModal();
  await act(async () => { screen.root.findByType('ToggleField').props.onValueChange(false); });
  assert.equal(diagnosticsEnabled, false);
  assert.equal(snapshotReads, 2, '关闭记录只应由平台通知触发一次快照刷新');
  await openRecord('clean-model');
  assert.match(rowValue('错误分类'), /正常/);
  assert.deepEqual(rawBodies(), []);
  await closeModal();
  await act(async () => { screen.root.findByType('ToggleField').props.onValueChange(true); });
  assert.equal(diagnosticsEnabled, false, '开启需经确认弹窗');
  assert.match(dialog.message, /所有对话请求一视同仁/);
  assert.match(dialog.message, /不进入应用备份/);
  await pressDialogButton('开启记录');
  assert.equal(diagnosticsEnabled, true);
  assert.equal(snapshotReads, 3, '开启记录只应由平台通知触发一次快照刷新');
  await press(button(screen.root, '清空记录'));
  await pressDialogButton('清空');
  assert.equal(snapshotReads, 4, '清空记录只应由平台通知触发一次快照刷新');
  assert.equal(diagnosticsRecords.length, 0);

  // 5) 详情打开后收到协议拒收回填：列表、详情、复制摘要一致更新，HTTP 状态独立，原文保持折叠；清空不闪空。
  diagnosticsRecords = [backfillRecord];
  await act(async () => {
    diagnosticsListener();
    await new Promise(resolve => setImmediate(resolve));
  });
  await openRecord('backfill-model');
  assert.ok(!screen.root.findAllByType('Text').some(item => item.children.join('') === '协议拒绝原因码'),
    '回填前不显示协议拒绝原因码');
  assert.match(textsOf(listItemFor('backfill-model')), /HTTP 200 · 正常/);
  diagnosticsRecords = diagnosticsRecords.map(record => record.id === 'backfill'
    ? { ...record, summary: { ...record.summary, protocolRejection: { reason: 'empty_final_turn' } } }
    : record);
  await act(async () => {
    diagnosticsListener();
    await new Promise(resolve => setImmediate(resolve));
  });
  assert.match(textsOf(listItemFor('backfill-model')), /HTTP 200 · 协议拒收/);
  assert.doesNotMatch(textsOf(listItemFor('backfill-model')), /正常/);
  assert.equal(rowValue('HTTP 状态'), 'HTTP 200');
  assert.equal(rowValue('协议拒绝原因码'), '最终回合正文与思考均为空（empty_final_turn）');
  assert.doesNotMatch(rowValue('错误分类'), /正常/);
  assert.deepEqual(rawBodies(), [], '记录回填更新不得自动展开原文');
  assert.equal(button(screen.root, '复制请求正文'), undefined);
  await press(button(screen.root, '复制安全摘要'));
  assert.ok(copied.at(-1).includes('协议拒绝原因码：最终回合正文与思考均为空（empty_final_turn）'));
  assert.ok(copied.at(-1).includes('HTTP 状态：HTTP 200') && !copied.at(-1).includes('正常'));
  diagnosticsRecords = [];
  await act(async () => {
    diagnosticsListener();
    await new Promise(resolve => setImmediate(resolve));
  });
  assert.ok(button(screen.root, '复制安全摘要'), '清空列表时详情保留至手动关闭');
  assert.equal(rowValue('HTTP 状态'), 'HTTP 200');
  assert.deepEqual(rawBodies(), [], '清空更新不展开原文');
  await closeModal();

  console.log('通过：两层展示、摘要三态与安全复制、原文确认折叠与重开复位、纯本地展开、旧记录/未采集/non_chat 兼容、单次刷新及协议拒收实时回填一致。');
} finally {
  await act(async () => { screen?.unmount(); });
}
