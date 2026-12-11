import { repoRoot } from '../helpers/repo-root.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const chatRoot = path.join(repoRoot, 'src', 'features', 'chat');

function read(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

function collect(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    return entry.isDirectory() ? collect(entryPath) : [entryPath];
  });
}

function findExportedFunctionParameterCount(relativePath, functionName) {
  const sourcePath = path.join(repoRoot, relativePath);
  const source = fs.readFileSync(sourcePath, 'utf8');
  const scriptKind = relativePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    sourcePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );
  let parameterCount = null;
  function visit(node) {
    if (
      ts.isFunctionDeclaration(node)
      && node.name?.text === functionName
      && node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      parameterCount = node.parameters.length;
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  assert.notEqual(parameterCount, null, `${relativePath} 未找到导出的 ${functionName}`);
  return parameterCount;
}

function collectNamedExports(relativePath) {
  const sourcePath = path.join(repoRoot, relativePath);
  const sourceFile = ts.createSourceFile(
    sourcePath,
    fs.readFileSync(sourcePath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const names = new Set();
  function visit(node) {
    if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const element of node.exportClause.elements) {
        names.add(element.name.text);
      }
    }
    if (
      ts.isFunctionDeclaration(node)
      && node.name
      && node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return names;
}

for (const oldPath of [
  'src/application/useCases/chat',
  'src/application/useCases/groupChat',
  'src/presentation/modules/chat',
  'src/presentation/components/chat',
]) {
  const absolutePath = path.join(repoRoot, oldPath);
  assert.ok(!fs.existsSync(absolutePath) || collect(absolutePath).length === 0, `${oldPath} 仍有遗留文件`);
}

const publicApiSource = read('src/features/chat/index.ts');
assert.equal(
  findExportedFunctionParameterCount(
    'src/features/chat/messages/application/SendUserMessage.ts',
    'sendUserMessage',
  ),
  2,
  '公开 sendUserMessage 必须严格只有 params 与 aiConfig 两个参数',
);
assert.equal(
  findExportedFunctionParameterCount(
    'src/features/chat/messages/application/ReceiveExternalAIMessage.ts',
    'receiveExternalAIMessage',
  ),
  1,
  '公开 receiveExternalAIMessage 必须严格只有一个业务参数对象',
);
const publicApiExports = collectNamedExports('src/features/chat/index.ts');
assert.equal(publicApiExports.has('sendUserMessageInternal'), false,
  '普通 Chat facade 不得导出依赖注入版 sendUserMessageInternal');
assert.equal(publicApiExports.has('receiveExternalAIMessageInternal'), false,
  '普通 Chat facade 不得导出依赖注入版 receiveExternalAIMessageInternal');
assert.equal(publicApiExports.has('SendUserMessageDeps'), false,
  '普通 Chat facade 不得导出 SendUserMessageDeps 结构类型');
assert.equal(publicApiExports.has('ReceiveExternalAIMessageDeps'), false,
  '普通 Chat facade 不得导出 ReceiveExternalAIMessageDeps 结构类型');
const compositionExports = collectNamedExports('src/features/chat/composition.ts');
assert.equal(compositionExports.has('sendUserMessageInternal'), true,
  'Chat composition 必须提供 Host 依赖注入版 sendUserMessageInternal');
assert.equal(compositionExports.has('receiveExternalAIMessageInternal'), true,
  'Chat composition 必须提供内部 receiveExternalAIMessageInternal');
for (const removedPublicSymbol of [
  'CreateMessageInput',
  'UpdateMessageInput',
  'CreateSessionInput',
  'CreateGroupChatRecordInput',
  'CreateGroupSpeechPlanInput',
  'CreateGroupSpeechTaskInput',
]) {
  assert.equal(
    publicApiExports.has(removedPublicSymbol),
    false,
    `普通 Chat facade 不得暴露仓储 DTO：${removedPublicSymbol}`,
  );
}
const chatApplicationRoot = path.join(repoRoot, 'src', 'features', 'chat', 'application');
assert.ok(
  !fs.existsSync(chatApplicationRoot)
    || collect(chatApplicationRoot).length === 0,
  'Chat 顶层 application 目录不得保留业务文件；运行时端口必须归属具体子域',
);
const externalAssistantCommandSource = read(
  'src/features/chat/messages/application/AppendExternalAssistantMessages.ts',
);
assert.equal(
  fs.existsSync(path.join(repoRoot, 'src', 'features', 'chat', 'application', 'index.ts')),
  false,
  'Chat application forwarding layer 不应恢复',
);
assert.doesNotMatch(publicApiSource, /export \*/);
assert.doesNotMatch(publicApiSource, /infrastructure/);
assert.doesNotMatch(
  publicApiSource,
  /\b(?:configureChatRuntimeDependencies|messageRepository|sessionRepository|groupChatRepository|conversationTurnRepository|publishPublicChat|configureAIMessageDeliveryHandler|configureChatCallGateway|executeUserReplyTurn|ConversationTurn(?:Run|Execution)|CHAT_TASK_PROMPT_DEFINITIONS|clearSessionTimelineCache|setChatForegroundContext|syncChatSessionPreview|persistChatImageAttachment|deletePersistedChatAttachment|processAIReply|createLegacySegmentedReplyPersistence|persistChatMessage|persistChatMessages|emitChatMessages(?:Updated|Patched|ReloadRequested)|emitChatTypingStatusChanged|emitAIMessageReceived|resolveAIMessageDeliveryKind|resolveChatImageModelInput)\b/,
);
assert.doesNotMatch(
  publicApiSource,
  /\b(?:Chat(?:Conversation|Message|Group|Reply)RuntimeDependencies|configureChat(?:Conversation|Message|Group|Reply)Runtime|getChat(?:Conversation|Message|Group|Reply)RuntimeDependencies)\b/,
  '普通 Chat facade 不得暴露 Host runtime slot 或其 accessor',
);
assert.match(publicApiSource, /ChatRouterProvider/);
assert.match(publicApiSource, /ChatConversationRouteScreen/);
assert.match(publicApiSource, /appendExternalAssistantMessages/);
for (const groupPublicSymbol of [
  'getActiveGroupSpeechPlan',
  'invokeGroupChat',
  'markGroupConversationAsRead',
  'sendGroupUserMessage',
]) {
  assert.match(
    publicApiSource,
    new RegExp(`\\b${groupPublicSymbol}\\b`),
    `${groupPublicSymbol} 必须继续保留在 Chat 普通公共出口`,
  );
}
assert.match(externalAssistantCommandSource, /repository\.commitMessages\(/);
assert.doesNotMatch(
  externalAssistantCommandSource,
  /persistChatMessages|deliverAssistantMessage\(/,
  '外部 assistant command 不得重新组合旧 persistence/delivery 流程',
);

const chatCompositionSource = read('src/features/chat/composition.ts');
assert.match(chatCompositionSource, /configureChatRuntimeDependencies/);
assert.match(chatCompositionSource, /messageRepository/);
assert.match(chatCompositionSource, /sessionRepository/);
assert.match(chatCompositionSource, /groupChatRepository/);
assert.match(chatCompositionSource, /conversationTurnRepository/);
for (const hostOnlySymbol of [
  'configureChatCallGateway',
  'configureAIMessageDeliveryHandler',
  'executeUserReplyTurn',
  'isChatReplyRunCancellationError',
  'CHAT_TASK_PROMPT_DEFINITIONS',
  'clearSessionTimelineCache',
  'setChatForegroundContext',
  'persistChatImageAttachment',
  'deletePersistedChatAttachment',
  'emitChatMessagesUpdated',
  'emitChatMessagesPatched',
  'emitChatMessagesReloadRequested',
  'emitChatTypingStatusChanged',
]) {
  assert.match(chatCompositionSource, new RegExp(`\\b${hostOnlySymbol}\\b`), `${hostOnlySymbol} 未进入 Chat composition`);
}

const promptTypesSource = read('src/shared/prompt/types.ts');
const promptPackAssemblerApiSource = read('src/host/prompt/PromptPackAssembler.ts');
const promptHistorySource = read('src/host/prompt/PromptHistoryBuilder.ts');
const resolvedPromptAssemblerSource = read('src/host/prompt/ResolvedPromptPackAssembler.ts');
const hostPromptProviderSource = read('src/host/prompt/providers/HostPromptProviderRegistry.ts');
assert.doesNotMatch(promptTypesSource, /AssemblePromptPackParams<|repository\??:/,
  'Prompt Pack 参数不得注入 Chat repository 泛型或字段');
for (const [relativePath, source] of [
  ['src/host/prompt/PromptPackAssembler.ts', promptPackAssemblerApiSource],
  ['src/host/prompt/PromptHistoryBuilder.ts', promptHistorySource],
  ['src/host/prompt/ResolvedPromptPackAssembler.ts', resolvedPromptAssemblerSource],
  ['src/host/prompt/providers/HostPromptProviderRegistry.ts', hostPromptProviderSource],
]) {
  assert.doesNotMatch(source, /AssemblePromptPackParams</, `${relativePath} 不得保留 Prompt Pack repository 泛型`);
  assert.doesNotMatch(source, /params\.repository|repository:\s*messageRepository|repository:\s*promptHistoryRepository/, `${relativePath} 不得注入 Prompt Pack history repository`);
}
assert.match(promptHistorySource, /openConversationTimeline\(\s*\{/, 'PromptHistoryBuilder 必须经 Chat public timeline query 自持历史依赖');
const hostPublicApiSource = read('src/host/index.ts');
assert.doesNotMatch(hostPublicApiSource, /ChatScreen/);

assert.ok(
  !fs.existsSync(path.join(repoRoot, 'src', 'host', 'navigation', `AppContent${'Router'}.tsx`)),
  '旧宿主页分发器仍然存在'
);

const hostSource = read('src/host/KimiPhoneHost.tsx');
assert.match(hostSource, /<ChatRouterProvider/);
assert.match(hostSource, /\/chat\/\$\{encodeURIComponent\(aiId\)\}/);
assert.match(
  hostSource,
  /const markActiveConversationAsRead = useCallback[\s\S]*markGroupConversationAsRead\(context\.groupId\)[\s\S]*markConversationAsRead\(context\.sessionId, context\.aiId\)/,
  '当前单聊与群聊必须共用同一个前台已读入口'
);
assert.match(
  hostSource,
  /if \(state === 'active'\)[\s\S]*const activeContext = activeChatContextRef\.current;[\s\S]*markActiveConversationAsRead\(activeContext\)/,
  '回到前台且当前会话仍真实展示时必须重新标记已读'
);
assert.match(
  hostSource,
  /!notificationResponsesReady[\s\S]*pendingNotificationNavigationRef\.current[\s\S]*processingExternalNavigationRef\.current/,
  '恢复活动通话前必须先消费通知动作，避免闪现待接听中间态'
);

const appLayoutSource = read('src/app/_layout.tsx');
assert.match(
  appLayoutSource,
  /name=["']calls\/\[callId\]["'][\s\S]*options=\{\{ animation: 'none', presentation: 'card' \}\}/,
  '通话页不得使用会露出透明底层的淡入淡出 Modal'
);

const tabsLayoutSource = read('src/app/(tabs)/_layout.tsx');
assert.match(
  tabsLayoutSource,
  /initialRouteName=["']conversations["']/,
  '底部 Tabs 未把会话页声明为 Android 返回目标'
);
assert.match(
  tabsLayoutSource,
  /backBehavior=["']initialRoute["']/,
  '底部 Tabs 未限制 Android 返回只经过一次会话页'
);
assert.doesNotMatch(
  tabsLayoutSource,
  /backBehavior=["'](?:history|fullHistory)["']/,
  '底部 Tabs 仍会按访问历史反复回退'
);

for (const routePath of [
  'src/app/(tabs)/conversations.tsx',
  'src/app/chat/[aiId]/index.tsx',
  'src/app/chat/[aiId]/file-preview.tsx',
]) {
  assert.match(read(routePath), /from '@features\/chat'/, `${routePath} 未通过 Chat 公共出口接入`);
}

for (const [routePath, featurePath] of [
  ['src/app/(tabs)/mini-programs.tsx', '@features/miniPrograms'],
  ['src/app/appearance.tsx', '@features/miniPrograms'],
  ['src/app/calls/[callId].tsx', '@features/calls'],
]) {
  assert.match(read(routePath), new RegExp(`from ['"]${featurePath}`), `${routePath} 仍依赖旧页面适配器`);
}

const hostCompositionSource = read('src/host/composition/configureChatRuntime.ts');
assert.match(hostCompositionSource, /from '@features\/chat\/composition'/);
assert.match(hostCompositionSource, /configureChatRuntimeDependencies/);
assert.match(hostCompositionSource, /messages: messageRepository/);
assert.match(hostCompositionSource, /sessions: sessionRepository/);
assert.match(hostCompositionSource, /groups: groupChatRepository/);
assert.match(hostCompositionSource, /readVisionImage/);
assert.match(hostCompositionSource, /resolveOCRModel/);
assert.match(hostCompositionSource, /capabilityKind: 'ocr'/);
assert.match(hostCompositionSource, /buildToolsDescription/);

const forbiddenFeatureRouteImport = new RegExp(`from ['"](?:@host|@${'app'}|expo-router)`);
for (const filePath of collect(chatRoot).filter((file) => /\.(?:ts|tsx)$/.test(file))) {
  const source = fs.readFileSync(filePath, 'utf8');
  assert.doesNotMatch(source, /Platform\.OS\s*(?:===|!==)\s*['"]ios['"]/, `${filePath} 仍包含 iOS 分支`);
  assert.doesNotMatch(source, forbiddenFeatureRouteImport, `${filePath} 反向依赖宿主路由`);
}

const storageIndexSource = read('src/platform/persistence/index.ts');
assert.doesNotMatch(storageIndexSource, /MessageRepository|SessionRepository|GroupChatRepository/);

const executeUserReplyTurnSource = read(
  'src/features/chat/reply/application/ExecuteUserReplyTurn.ts'
);
const assistantPersistenceSource = read(
  'src/features/chat/reply/application/AssistantReplyPersistence.ts'
);
const assistantDeliverySource = read(
  'src/features/chat/reply/application/AssistantMessageDelivery.ts'
);
assert.match(
  executeUserReplyTurnSource,
  /deliveryTiming: params\.deliveryTiming/,
  'run 执行入口必须把 deliveryTiming 透传到回复运行时上下文'
);
assert.match(assistantPersistenceSource, /deliveryTiming: runtimeContext\.deliveryTiming/);
assert.match(
  assistantPersistenceSource,
  /segments: segmentAssistantReplyText\(normalizedText, policy\.bubbleDeliveryMode\)/,
  '聊天回复必须经 segmentAssistantReplyText 代码分段，不再校验任何 XML 信封'
);
assert.match(
  assistantPersistenceSource,
  /deliverAssistantMessage\(\{[\s\S]*segments: normalizedResponse\.segments/,
  '分段结果必须按段投递'
);
assert.doesNotMatch(
  assistantPersistenceSource,
  /parseAssistantTurnEnvelope|AssistantReplyFormatError/,
  '回复持久化不得再依赖 assistant_turn XML 解析'
);
assert.match(
  assistantDeliverySource,
  /params\.deliveryTiming === 'immediate'[\s\S]*void deliverSegment\(\)[\s\S]*setTimeout/,
  '后台即时回复必须绕过会被冻结的 JavaScript 分段定时器'
);

const messagePresentationSource = read(
  'src/features/chat/presentation/messages/components/chatMessagePresentation.ts'
);
assert.doesNotMatch(messagePresentationSource, /normalizeSegmentedMessageText|<reply\b/);
for (const removedLegacySegmenterPath of [
  'src/features/chat/messages/domain/ChatMessageSegmenter.ts',
  'src/features/chat/messages/domain/messageConstants.ts',
]) {
  assert.equal(
    fs.existsSync(path.join(repoRoot, removedLegacySegmenterPath)),
    false,
    `旧消息分段文件不应恢复：${removedLegacySegmenterPath}`
  );
}

const batchInputSource = read(
  'src/features/chat/reply/application/BuildChatBatchAIInput.ts'
);
const groupMessagingSource = read(
  'src/features/chat/group/application/GroupChatMessaging.ts'
);
const groupSources = [
  read('src/features/chat/group/application/GroupMessageCommit.ts'),
  read('src/features/chat/group/application/GroupSpeakerPlanning.ts'),
  read('src/features/chat/group/application/GroupSpeechTaskExecution.ts'),
  groupMessagingSource,
].join('\n');
// 图片路线与失败行为由 verify-auxiliary-model-runtime 的实际输入输出验证。
assert.match(batchInputSource, /assistantId: string/);
assert.match(
  executeUserReplyTurnSource,
  /assistantId: aiConfig\.id/,
  '回合输入组装必须按目标助手分别选择 OCR 或直接视觉路线'
);
assert.doesNotMatch(
  groupMessagingSource,
  /\b(?:commitMessage|createAIClient|buildChatBatchAIInput|processAIReply|createLegacySegmentedReplyPersistence)\b/,
  'GroupChatMessaging 必须保持为 plan 生命周期薄编排器，不得重新吸收提交、规划或回复执行职责',
);
assert.doesNotMatch(
  groupSources,
  /\buser_reply\b|\bexecuteUserReplyTurn\b/,
  '群聊拆分不得接入 canonical user_reply 或普通 Chat execution host',
);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-concurrency-'));
async function importStandaloneTypeScript(relativePath) {
  const sourcePath = path.join(repoRoot, relativePath);
  const outputPath = path.join(tmpDir, `${path.basename(relativePath, '.ts')}.mjs`);
  const output = ts.transpileModule(read(relativePath), {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
    fileName: sourcePath,
  });
  fs.writeFileSync(outputPath, output.outputText, 'utf8');
  return import(pathToFileURL(outputPath).href);
}

const chatEvents = await importStandaloneTypeScript(
  'src/features/chat/messages/events/ChatEvents.ts'
);
const typingEvents = [];
const groupSpeechPlanEvents = [];
const unsubscribeTyping = chatEvents.setChatEventBus({
  emit: (eventName, payload) => {
    if (eventName === 'typingStatusChanged') typingEvents.push(payload);
    if (eventName === 'groupSpeechPlanChanged') groupSpeechPlanEvents.push(payload);
  },
});
chatEvents.emitChatTypingStatusChanged('session-1', true, 'normal-reply');
chatEvents.emitChatTypingStatusChanged('session-1', true, 'proactive-reply');
chatEvents.emitChatTypingStatusChanged('session-1', false, 'normal-reply');
assert.equal(chatEvents.getActiveChatTypingCount('session-1'), 1);
assert.equal(typingEvents.at(-1).isTyping, true, '一个请求结束时不得隐藏另一个 typing');
chatEvents.emitChatTypingStatusChanged('session-1', false, 'proactive-reply');
assert.equal(typingEvents.at(-1).isTyping, false);
chatEvents.emitChatGroupSpeechPlanChanged('group-1');
assert.deepEqual(
  groupSpeechPlanEvents,
  [{ sessionId: 'group-1' }],
  '群发言 plan 变化事件只携带 groupId，consumer 必须重读持久 query',
);
unsubscribeTyping();

const ordering = await importStandaloneTypeScript(
  'src/features/chat/messages/domain/ChatTimelineOrdering.ts'
);
assert.deepEqual(
  ordering.sortChatTimelineMessages([
    { id: 7, createdAt: '2026-07-28T10:00:01.000Z' },
    { id: 9, createdAt: '2026-07-28T10:00:00.000Z' },
    { id: 8, createdAt: '2026-07-28T10:00:00.000Z' },
  ]).map((message) => message.id),
  [8, 9, 7],
);

assert.equal(
  fs.existsSync(path.join(repoRoot, 'src/app/chat/[aiId]/sessions.tsx')),
  false,
  '单聊历史 session route 必须退役',
);

const db = new DatabaseSync(':memory:');
db.exec(`
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);
const insert = db.prepare(
  'INSERT INTO messages (session_id, text, created_at) VALUES (?, ?, ?)'
);
// 请求先后顺序与提交顺序相反：上下文只认真实提交时间。
insert.run('session-1', '主动回复', '2026-07-28T10:00:00.000Z');
insert.run('session-1', '正常回复', '2026-07-28T10:00:01.000Z');
insert.run('session-1', '同毫秒第二条', '2026-07-28T10:00:01.000Z');
const replay = db.prepare(
  'SELECT text FROM messages WHERE session_id = ? ORDER BY created_at ASC, id ASC'
).all('session-1');
assert.deepEqual(replay.map((row) => row.text), ['主动回复', '正常回复', '同毫秒第二条']);
db.close();

const timelineSyncSource = read(
  'src/features/chat/presentation/messages/components/useChatTimelineSync.ts'
);
const foregroundContextSource = read(
  'src/features/chat/reply/delivery/ChatForegroundContext.ts'
);
assert.doesNotMatch(timelineSyncSource, /TYPING_INDICATOR_VISIBLE_MS|scheduleStopTyping/);
assert.match(timelineSyncSource, /setIsTyping\(payload\.isTyping === true\)/);
assert.match(foregroundContextSource, /foregroundContext\.sessionId === sessionId/);

console.log('Chat 运行时契约检查通过。');
