/** 验证身份、历史、当前环境与机器触发资料的真实装配契约。 */
import { repoRoot as root } from '../helpers/repo-root.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { CHAT_PROMPT_READING_FLOW } from '../helpers/prompt-reading-flow.mjs';

function load(file, mocks = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'module', 'exports', code)(id => {
    if (Object.hasOwn(mocks, id)) return mocks[id];
    if (id.startsWith('.')) return load(path.relative(root, path.resolve(root, path.dirname(file), id + '.ts')), mocks);
    throw new Error(`${file} 未提供依赖 ${id}`);
  }, module, module.exports);
  return module.exports;
}
const shared = { CHAT_PROMPT_READING_FLOW, ...load('src/shared/prompt/estimateTextTokens.ts'),
  ...load('src/shared/prompt/messageTimestamp.ts'), ...load('src/shared/prompt/assistantPersona.ts') };
const compiler = load('src/host/prompt/compiler/PromptPackCompiler.ts', { '@shared/prompt': shared });
const presets = load('src/host/prompt/compiler/systemPromptPresets.ts');
const momentQueries = [];
const unreadMoments = {
  totalUnreadCount: 1, remainingUnreadCount: 0, nextCursor: null,
  entries: [{ eventType: 'comment_on_your_moment', momentId: 'moment-85', commentId: 'comment-1', actorNames: ['用户'], eventCount: 1, createdAt: '2026-12-16T00:00:00.000Z' }],
};
const { promptPackBlockFactory: factory } = load('src/host/prompt/PromptPackBlockFactory.ts', {
  '@shared': { DEFAULT_SELF_NAME: '枫渡' }, '@features/memory': { recallPassiveMemory: async () => [] },
  '@features/moments': {
    loadSocialInboxSummary: async (_repository, agentId) => { momentQueries.push(agentId); return unreadMoments; },
    formatSocialInboxSummary: () => '【用户 评论了你的时刻（momentId: moment-85）】',
  },
  '@features/assistants': {
    getAssistantNicknamePromptContext: async () => ({ content: '当前昵称：daddy' }),
    getHostAICooldownStatus: async () => ({ appointment: { isInCooldown: true, revokedAIId: 'self', remainingDays: 2, endAt: '2026-10-18' } }),
  },
  '@shared/prompt': { formatAssistantPersona: shared.formatAssistantPersona },
});
const omitted = key => ({ key, title: key, content: '', required: false, status: 'omitted', placement: 'system' });
factory.resolveUserIdentity = async () => ({ displayName: '枫渡', source: 'profile', profile: null });
const history = [{ role: 'user', content: '先前的真实用户输入' }, { role: 'assistant', content: '先前回复' },
  { role: 'user', content: '最后一条真实用户发言，应用触发时也不能被删除' }];
const unreadMail = { total: 1, messages: [{ id: 85, subject: 'AI 私信主题' }] };
const queriedMailboxes = [];
const { renderHostPromptProviderBlock: renderMail } = load('src/host/prompt/providers/HostPromptProviderRegistry.ts', {
  '../catalog': { promptCatalog: { getById: () => ({ contentKind: 'provider', providerId: 'mail.social_inbox' }) } },
  '../PromptPackBlockFactory': { promptPackBlockFactory: factory },
  '@features/mail': { listAssistantUnreadMail: async assistantId => {
    queriedMailboxes.push(assistantId);
    return assistantId === 'self' ? unreadMail : { total: 0, messages: [] };
  } },
});
const { promptPackAssembler: assembler } = load('src/host/prompt/PromptPackAssembler.ts', {
  '@features/companion': { loadAIScheduleContext: async () => '- 测试日程结果：错过任务已跳过，不补跑。' },
  './PromptPackBlockFactory': { promptPackBlockFactory: factory },
  './compiler/PromptPackCompiler': compiler, './compiler/systemPromptPresets': presets,
  './PromptHistoryBuilder': { promptHistoryBuilder: {
    loadPrivateSummaryContext: async () => ({ messages: history, summaryContent: '本会话摘要' }),
    loadGroupSummaryContext: async () => ({ messages: history, summaryContent: '群摘要' }),
    loadBackgroundContext: async () => '跨会话背景', loadRecentMessages: async () => history,
  } },
  './providers': { renderHostPromptProviderBlock: async (id, { params, scenario }) => {
    if (id === 'context.mail_social_inbox') return renderMail(id, { params, scenario });
    if (id === 'context.moments_social_inbox') return factory.createMomentSocialInboxBlock(params.aiConfig, params.toolContext);
    if (id === 'context.assistant_nickname') return factory.createAssistantNicknameBlock(params.aiConfig.id);
    if (id === 'context.host_cooldown') return factory.createHostCooldownBlock(params.aiConfig);
    if (id === 'context.group_chat') return factory.createGroupChatContextBlock(params.runtimeContext);
    return omitted({ 'context.protocol_space': 'protocol_space', 'context.agent_registry': 'agent_registry_summary',
      'context.passive_memory': 'passive_memory' }[id]);
  } },
});
const params = { sessionId: 'session', currentInput: '你好', aiConfig: { id: 'self', agentId: 'actor-self', name: 'AI', systemPrompt: '角色人设' },
  toolContext: { repositories: { moment: {} } }, runtimeContext: {} };
const chat = await assembler.assembleChatPromptPack(params);
assert.match(chat.stableSystemPrompt, /角色人设[\s\S]*当前昵称：daddy/);
const profiled = await assembler.assembleChatPromptPack({ ...params, aiConfig: { ...params.aiConfig,
  name: '公开 AI', gender: '女', age: 0, signature: '保持好奇', systemPrompt: '长人设正文\n第二行', avatar: 'file:///local/ai.jpg' } });
for (const expected of ['名称：公开 AI', '性别：女', '年龄：0', '签名：保持好奇', '其他：\n长人设正文\n第二行']) {
  assert.ok(profiled.stableSystemPrompt.includes(expected), `真实 Prompt Pack 携带资料：${expected}`);
}
assert.ok(!profiled.stableSystemPrompt.includes('file:///local/ai.jpg'), '真实 Prompt Pack 不发送本机头像 URI');
const bare = await assembler.assembleChatPromptPack({ ...params, aiConfig: { ...params.aiConfig,
  name: '公开 AI', gender: ' ', age: null, signature: '  ', systemPrompt: '  \n ' } });
for (const label of ['性别：', '年龄：', '签名：', '其他：']) {
  assert.ok(!bare.stableSystemPrompt.includes(label), `真实 Prompt Pack 空项整行省略：${label}`);
}
assert.doesNotMatch(chat.stableSystemPrompt, /本轮交互环境|冷静期状态/);
assert.match(chat.dynamicSystemPrompt, /一对一单聊/);
assert.match(chat.dynamicSystemPrompt, /冷静期剩余 2 天/);
assert.equal(chat.modelMessages.at(-1).content, '你好');
assert.deepEqual(chat.modelMessages.slice(0, history.length), history);
const groupContext = { groupId: 'group', groupName: '我们的群', currentAIId: 'self', currentAIName: 'AI',
  currentAgentId: 'actor-self', recentWindowLimit: 10, members: [{ aiAssistantId: 'self', agentId: 'actor-self', name: 'AI' }] };
const group = await assembler.assembleChatPromptPack({ ...params, runtimeContext: { groupChat: groupContext } });
assert.match(group.stableSystemPrompt, /群聊身份背景[\s\S]*你自己/);
assert.ok(group.stableSystemPrompt.includes(`group_id：${groupContext.groupId}`), '实际群回复提示词必须提供当前群工具标识');
assert.match(group.dynamicSystemPrompt, /交互位置：多 AI 群聊“我们的群”/);
assert.doesNotMatch(group.dynamicSystemPrompt, /【群成员】/);
const ledger = await assembler.assembleLedgerPromptPack({ ...params, currentInput: '新增支出：午饭 20 元',
  runtimeContext: { inputSource: 'application', forceAppendUserText: true, triggerSource: 'ledger' } });
assert.equal(ledger.currentInput, null);
assert.equal(ledger.modelMessages.at(-1).role, 'system');
assert.deepEqual(ledger.modelMessages.slice(0, history.length), history);
assert.match(ledger.dynamicSystemPrompt, /一对一单聊[\s\S]*记账应用[\s\S]*新增支出：午饭 20 元/);
assert.doesNotMatch(ledger.stableSystemPrompt, /账本回复要求|新增支出/);
assert.match(ledger.outputRequirement, /1~3 句/);
const { buildAIScheduleTriggerBlocks } = load('src/features/companion/application/CompanionPromptBlocks.ts', {
  '@features/chat': load('src/features/chat/reply/application/AutonomousReplyContract.ts'),
});
const scheduleBlocks = buildAIScheduleTriggerBlocks({ scheduleId: 'due-schedule', remindAt: '2026-10-16T01:00:00Z',
  triggeredAt: '2026-10-16T01:00:03Z', summary: '约好的问候', details: '看看用户现在怎样', sourceExcerpt: null,
  triggerKind:'scheduled',recurrence:null,unanswered:[],followUpEnabled:false,followUpIntervalMinutes:10 });
const autonomous = await assembler.assembleChatPromptPack({ ...params, currentInput: '', additionalBlocks: scheduleBlocks,
  runtimeContext: { inputSource: 'application', forceAppendUserText: true, triggerSource: 'raven_cat_ai_schedule' } });
assert.equal(autonomous.currentInput, null);
assert.deepEqual(autonomous.modelMessages.slice(0, history.length), history);
assert.equal(autonomous.modelMessages.at(-1).role, 'system');
assert.equal(autonomous.stableSystemPrompt, chat.stableSystemPrompt, '日程复用单聊固定背景，不把触发规则塞进前缀');
assert.match(autonomous.dynamicSystemPrompt, /自主活动时间[\s\S]*due-schedule[\s\S]*约好的问候/);
assert.match(autonomous.outputRequirement, /独立气泡/);
assert.doesNotMatch(autonomous.dynamicSystemPrompt, /普通 assistant\/final 文本作为行动记录/);
assert.equal(autonomous.modelMessages.length, history.length + 1, '机器触发不额外伪造 user 消息');
const feedback = await assembler.assembleChatPromptPack({ ...params,
  runtimeContext: { triggerSource: 'chat', replyRunId: 'feedback-run' } });
assert.equal(feedback.stableSystemPrompt, chat.stableSystemPrompt, '日程结果只进入动态环境，不污染稳定前缀');
assert.match(feedback.blocks.find(block => block.key === 'interaction_environment').content, /错过任务已跳过/);
assert.match(feedback.modelMessages.at(-2).content, /错过任务已跳过/, '结果真实进入请求，而不是只存在于展示块');
const regenerated = await assembler.assembleChatPromptPack({ ...params,
  runtimeContext: { triggerSource: 'chat', replyRunId: 'regenerate-run', isRegeneration: true } });
assert.doesNotMatch(regenerated.dynamicSystemPrompt, /错过任务已跳过/, '显式重写不消费新的日程交接');
// 单聊、群聊与应用触发的本轮状态必须遵循中心顺序，不能被旧预设的排序数值覆盖。
for (const pack of [chat, group, ledger, autonomous]) {
  const mailBlock = pack.blocks.find(block => block.key === 'mail_social_inbox');
  assert.deepEqual(JSON.parse(mailBlock.content.split('\n')[1]), unreadMail);
  assert.doesNotMatch(pack.stableSystemPrompt, /AI 私信主题/u);
  assert.ok(pack.modelMessages.some(message => message.role === 'system' && message.content.includes(mailBlock.content)));
  assert.ok(pack.dynamicSystemPrompt.indexOf('【未读邮件】') < pack.dynamicSystemPrompt.indexOf('【本轮交互环境】'));
  const stateKeys = ['interaction_environment', 'host_cooldown', 'time_awareness'];
  assert.deepEqual(pack.blocks.filter(block => stateKeys.includes(block.key)).map(block => block.key), stateKeys,
    `${pack.scenario} 应先读环境和当前身份，再读当前时间`);
}
const emptyMailbox = await assembler.assembleChatPromptPack({ ...params, aiConfig: { ...params.aiConfig, id: 'other' } });
assert.deepEqual(queriedMailboxes.slice(-1), ['other']);
assert.doesNotMatch(emptyMailbox.dynamicSystemPrompt, /未读邮件|AI 私信主题/u);
const priorQueries = queriedMailboxes.length;
const mailReply = await assembler.assembleChatPromptPack({ ...params, runtimeContext: {
  triggerSource: 'mail', mail: { history: [], userBlockedAssistant: false, assistantBlockedUser: false },
} });
assert.equal(queriedMailboxes.length, priorQueries, '用户寄信的回信回合不查询其他 AI 的未读来信');
assert.doesNotMatch(mailReply.dynamicSystemPrompt, /未读邮件/u);
// 真实 Wallet 入口只交付账目资料，Host 网关保留应用触发来源。
let walletRequest;
const { createWalletChatReplyGateway } = load('src/host/composition/createWalletChatReplyGateway.ts', {
  '@features/chat': { resolveCanonicalConversation: async () => ({ id: 'wallet-chat' }),
    requestProactiveChatReply: async request => { walletRequest = request; return { message: '午饭记好了' }; } },
});
const { triggerLedgerAIReply } = load('src/features/wallet/application/TriggerLedgerAIReply.ts');
const ledgerProviderAddress = 'https://ledger-provider.example/v1';
const ledgerResult = await triggerLedgerAIReply({
  aiProfile: { id: 'self', agentId: 'actor-self', name: 'AI', model: 'test', apiKey: 'test', apiBaseUrl: ledgerProviderAddress },
  newRecords: [{ id: 'record-1', recordDate: '2026-10-16', type: 'expense', category: '午饭', amount: 20, detail: null }],
}, { hostRepository: { cleanupExpiredBlocks: async () => {}, isAIBlocked: async () => ({ isBlocked: false }) },
  ledgerRepository: { getRecords: async () => [] }, chatReplyGateway: createWalletChatReplyGateway() });
assert.equal(ledgerResult.success, true);
assert.equal(walletRequest.aiConfig.apiBaseUrl, ledgerProviderAddress);
assert.equal(walletRequest.triggerSource, 'ledger');
assert.equal(walletRequest.sessionId, 'wallet-chat');
assert.match(walletRequest.currentInput, /午饭[\s\S]*20/);
assert.doesNotMatch(walletRequest.currentInput, /你正在接收|回复控制|保持你自己|不是用户/);
// 换行与动作描写只影响普通聊天正文，开关、覆盖正文与窄任务隔离由真实组装器验证。
let paragraphBreaksEnabled = false;
let actionDescriptionEnabled = false;
let formatGuidelinesEnabled = false;
let socialEnabled = true;
let mailSocialEnabled = true;
let formatOverride = '本轮自定义输出格式规范';
let coreOverride;
const paragraphOverride = '本轮自定义分段规则';
const actionOverride = '本轮自定义动作描写规则';
const resolvedAssembler = load('src/host/prompt/ResolvedPromptPackAssembler.ts', {
  '@features/prompting': {
    listPromptCustomBlocks: async () => [],
    resolveLegacyPromptPreset: async ({ scenarioId }) => ({ preset: presets.getSystemPromptPreset(scenarioId) }),
    resolveAssistantPromptConfiguration: async () => ({
      paragraphBreaksEnabled, actionDescriptionEnabled, formatGuidelinesEnabled, timeEnabled: true, batteryEnabled: false, userStateEnabled: true, socialEnabled, mailSocialEnabled,
      disabledDefinitionIds: [], overrides: {
        'output.paragraph_breaks': paragraphOverride, 'output.action_description': actionOverride,
        ...(formatOverride === undefined ? {} : { 'output.format_guidelines': formatOverride }),
        ...(coreOverride === undefined ? {} : { 'foundation.default_core': coreOverride }),
      }, userPrompts: [],
      agentRegistryExcludedAssistantIds: [], messageTimestampsEnabled: false,
    }),
  },
  './PromptPackAssembler': { promptPackAssembler: assembler }, './compiler': compiler,
  './PromptPackBlockFactory': { promptPackBlockFactory: factory },
  './DeviceBatteryPromptBlock': { createDeviceBatteryPromptBlocks: async () => [] },
});
const closedPack = await resolvedAssembler.assembleResolvedChatPromptPack(params);
// 关闭邮件信息后既不查询未读来信，也不生成对应块。
mailSocialEnabled = false;
const mailOffQueries = queriedMailboxes.length;
const mailOffPack = await resolvedAssembler.assembleResolvedChatPromptPack(params);
assert.equal(mailOffPack.blocks.some((block) => block.key === 'mail_social_inbox'), false, '关闭邮件信息后不注入未读来信');
assert.equal(queriedMailboxes.length, mailOffQueries, '关闭邮件信息后不查询未读来信');
assert.doesNotMatch(mailOffPack.dynamicSystemPrompt, /未读邮件/u);
mailSocialEnabled = true;
// 时刻与邮件两个注入开关独立生效：任意组合下，关闭项不查询也不生成块；mention 回合两者都不附带。
const socialScenarios = [
  ['private', true, true, () => resolvedAssembler.assembleResolvedChatPromptPack(params)],
  ['group', true, true, () => resolvedAssembler.assembleResolvedChatPromptPack({ ...params, runtimeContext: { groupChat: groupContext } })],
  ['ledger', false, true, () => resolvedAssembler.assembleResolvedLedgerPromptPack({ ...params, runtimeContext: { triggerSource: 'ledger', inputSource: 'application' } })],
  ['schedule', true, true, () => resolvedAssembler.assembleResolvedChatPromptPack({ ...params, currentInput: '', additionalBlocks: scheduleBlocks,
    runtimeContext: { triggerSource: 'raven_cat_ai_schedule', inputSource: 'application' } })],
  ['mention', false, false, () => resolvedAssembler.assembleResolvedChatPromptPack({ ...params,
    runtimeContext: { triggerSource: 'moment_mention', forceAppendUserText: true } })],
];
for (const [mode, momentsOn, mailOn] of [['both-on', true, true], ['both-off', false, false], ['moments-off', false, true], ['mail-off', true, false]]) {
  socialEnabled = momentsOn;
  mailSocialEnabled = mailOn;
  for (const [name, wantsMoments, wantsMail, assemble] of socialScenarios) {
    const expectedMoments = momentsOn && wantsMoments;
    const expectedMail = mailOn && wantsMail;
    const momentBefore = momentQueries.length;
    const mailBefore = queriedMailboxes.length;
    const pack = await assemble();
    assert.equal(pack.blocks.some((block) => block.key === 'moments_social_inbox' && block.status === 'ready'), expectedMoments, `${mode}/${name} 时刻块`);
    assert.equal(pack.blocks.some((block) => block.key === 'mail_social_inbox' && block.status === 'ready'), expectedMail, `${mode}/${name} 邮件块`);
    assert.equal(pack.dynamicSystemPrompt.includes('【你的时刻 Social Inbox'), expectedMoments, `${mode}/${name} 时刻正文`);
    assert.equal(pack.dynamicSystemPrompt.includes('【未读邮件】'), expectedMail, `${mode}/${name} 邮件正文`);
    assert.equal(JSON.stringify(pack.modelMessages).includes('moment-85'), expectedMoments, `${mode}/${name} 时刻请求`);
    assert.equal(JSON.stringify(pack.modelMessages).includes('AI 私信主题'), expectedMail, `${mode}/${name} 邮件请求`);
    assert.equal(momentQueries.length - momentBefore, expectedMoments ? 1 : 0, `${mode}/${name} 时刻查询`);
    assert.equal(queriedMailboxes.length - mailBefore, expectedMail ? 1 : 0, `${mode}/${name} 邮件查询`);
  }
}
socialEnabled = true;
mailSocialEnabled = true;
const { AUTONOMOUS_SILENT_REPLY } = load('src/features/chat/reply/application/AutonomousReplyContract.ts');
const { buildChatReplyDeclinePromptBlock } = load('src/features/chat/reply/application/ReplyTaskPromptBlocks.ts');
const canDeclinePack = await resolvedAssembler.assembleResolvedChatPromptPack({ ...params,
  additionalBlocks: [buildChatReplyDeclinePromptBlock()],
});
const hasDeclineInstruction = pack => pack.modelMessages.some(message =>
  message.role === 'system' && message.content.includes(AUTONOMOUS_SILENT_REPLY));
assert.equal(hasDeclineInstruction(canDeclinePack), true, '选择不回复的指令必须进入实际发给模型的消息');
const ledgerDeclinePack = await resolvedAssembler.assembleResolvedLedgerPromptPack({ ...params,
  additionalBlocks: [buildChatReplyDeclinePromptBlock('ledger.reply')],
});
assert.equal(hasDeclineInstruction(ledgerDeclinePack), true, '记账自动回复可以成功静默');
assert.equal(hasDeclineInstruction(closedPack), false, '没有待回输入的召唤不应收到单聊静默指令');
assert.equal(closedPack.blocks.some((block) => block.content.includes(paragraphOverride)), false);
assert.equal(closedPack.blocks.some((block) => block.content.includes(actionOverride)), false);
actionDescriptionEnabled = true;
const actionOnlyPack = await resolvedAssembler.assembleResolvedChatPromptPack(params);
assert.ok(actionOnlyPack.stableSystemPrompt.includes(actionOverride), '动作描写规则独立注入稳定前缀');
assert.equal(actionOnlyPack.stableSystemPrompt.includes(paragraphOverride), false, '两条规则的开关互不影响');
paragraphBreaksEnabled = true;
for (const input of [params, { ...params, runtimeContext: { groupChat: groupContext } },
  { ...params, runtimeContext: { triggerSource: 'ledger', inputSource: 'application' } },
  { ...params, currentInput: '', additionalBlocks: scheduleBlocks, runtimeContext: { triggerSource: 'raven_cat_ai_schedule', inputSource: 'application' } }]) {
  const result = await resolvedAssembler.assembleResolvedChatPromptPack(input);
  assert.ok(result.stableSystemPrompt.includes(paragraphOverride), `${result.scenario} 应在稳定前缀使用编辑后的换行规则`);
  assert.ok(result.stableSystemPrompt.includes(actionOverride), `${result.scenario} 应在稳定前缀使用编辑后的动作描写规则`);
  assert.equal(result.outputRequirement.includes(paragraphOverride), false);
  const foundationEnd = result.stableSystemPrompt.indexOf(result.blocks.find((block) => block.definitionId === 'foundation.default_core').content);
  assert.ok(foundationEnd < result.stableSystemPrompt.indexOf(paragraphOverride));
  assert.ok(result.stableSystemPrompt.indexOf(paragraphOverride) < result.stableSystemPrompt.indexOf(actionOverride), '动作描写规则排在换行规则之后');
  assert.ok(result.stableSystemPrompt.indexOf(actionOverride) < result.stableSystemPrompt.indexOf('角色人设'), '两条规则都位于系统基础规则与人设之间');
  assert.equal(result.recentMessages.some((message) => message.content.includes(actionOverride)), false);
}
const callBlocks = load('src/features/calls/application/CallPromptBlocks.ts', { '@shared/prompt': { formatAssistantPersona: shared.formatAssistantPersona } });
// 三条规则的八种组合都走真实解析与编译；关闭时连空占位块也不生成。
const { DEFAULT_FORMAT_GUIDELINES_PROMPT } = load('src/host/prompt/PromptBuiltInContent.ts');
const promptsWithoutRules = new Map();
for (let mask = 0; mask < 8; mask += 1) {
  paragraphBreaksEnabled = Boolean(mask & 1);
  actionDescriptionEnabled = Boolean(mask & 2);
  formatGuidelinesEnabled = Boolean(mask & 4);
  const cases = [
    ['chat.private_reply', () => resolvedAssembler.assembleResolvedChatPromptPack(params)],
    ['chat.group_member_reply', () => resolvedAssembler.assembleResolvedChatPromptPack({ ...params, runtimeContext: { groupChat: groupContext } })],
    ['ledger.reply', () => resolvedAssembler.assembleResolvedLedgerPromptPack({ ...params, runtimeContext: { triggerSource: 'ledger', inputSource: 'application' } })],
    ['chat.private_reply', () => resolvedAssembler.assembleResolvedChatPromptPack({ ...params, currentInput: '', additionalBlocks: scheduleBlocks,
      runtimeContext: { triggerSource: 'raven_cat_ai_schedule', inputSource: 'application' } })],
  ];
  for (const [caseIndex, [scenario, assemble]] of cases.entries()) {
    const result = await assemble();
    assert.equal(result.scenario, scenario);
    const rules = [[paragraphBreaksEnabled, 'output.paragraph_breaks', paragraphOverride],
      [actionDescriptionEnabled, 'output.action_description', actionOverride],
      [formatGuidelinesEnabled, 'output.format_guidelines', formatOverride]];
    const withoutRules = result.stableSystemPrompt.split('\n\n').filter(content => !rules.some(rule => rule[2] === content)).join('\n\n');
    if (mask === 0) promptsWithoutRules.set(caseIndex, withoutRules);
    assert.equal(withoutRules, promptsWithoutRules.get(caseIndex), '规则组合不改变其他稳定正文及其相对顺序');
    assert.deepEqual(result.recentMessages, history, '格式规则不改变历史或摘要交接');
    let previous = result.stableSystemPrompt.indexOf(result.blocks.find(block => block.definitionId === 'foundation.default_core').content);
    for (const [enabled, definitionId, content] of rules) {
      assert.equal(result.blocks.filter(block => block.definitionId === definitionId).length, Number(enabled), `${scenario}/${mask}/${definitionId}`);
      assert.equal(result.systemPrompt.split(content).length - 1, Number(enabled));
      assert.equal(JSON.stringify(result.modelMessages).includes(content), false, '规则只进入稳定 system，不在历史或动态后缀重复');
      if (enabled) {
        const position = result.stableSystemPrompt.indexOf(content);
        assert.ok(position > previous && position < result.stableSystemPrompt.indexOf('角色人设'));
        previous = position;
      }
    }
  }
}
formatOverride = undefined;
const defaultFormatPack = await resolvedAssembler.assembleResolvedChatPromptPack(params);
const { HOST_PROMPT_DEFINITIONS } = load('src/host/prompt/catalog/hostPromptDefinitions.ts');
assert.equal(HOST_PROMPT_DEFINITIONS.find(item => item.id === 'output.format_guidelines').defaultContent, DEFAULT_FORMAT_GUIDELINES_PROMPT);
assert.equal(defaultFormatPack.blocks.find(block => block.definitionId === 'output.format_guidelines').content, DEFAULT_FORMAT_GUIDELINES_PROMPT);
// 模型请求和工具续轮沿用已编译正文；配置变化只能作用于下一轮。
const requests = [];
const { BaseAIClientAgentModelGateway } = load('src/platform/agentRuntime/BaseAIClientAgentModelGateway.ts', {
  '@platform/ai': { AgentModelGateway: class { async complete(request) {
    requests.push(request);
    return { assistantText: '完成', reasoningText: '', toolCalls: [], historyItems: [], finishReason: 'stop' };
  } } }, '@shared/diagnostics/TurnTimelineLog': { logTurnTimeline() {} },
});
const gateway = new BaseAIClientAgentModelGateway({ client: {},
  initialMessages: [{ role: 'system', content: defaultFormatPack.systemPrompt }, ...defaultFormatPack.modelMessages], diagnosticContext: {} });
const turn = { transport: 'complete', history: [], tools: [],
  toolBudget: { remainingToolCalls: 30, maxToolCallsPerStep: 3, forceFinalResponse: false } };
await gateway.runTurn(turn);
formatOverride = '下一轮才生效的正文';
formatGuidelinesEnabled = false;
await gateway.runTurn({ ...turn, history: [
  { role: 'assistant', content: '', toolCalls: [{ id: 'format-call', name: 'lookup', arguments: '{}' }] },
  { role: 'tool', toolCallId: 'format-call', name: 'lookup', content: '结果' },
] });
assert.deepEqual(requests[1].messages.slice(0, requests[0].messages.length), requests[0].messages);
for (const request of requests) {
  assert.equal(request.messages[0].content, defaultFormatPack.systemPrompt);
  assert.equal(request.messages.map(message => message.content).join('\n').split(DEFAULT_FORMAT_GUIDELINES_PROMPT).length - 1, 1);
}
assert.equal((await resolvedAssembler.assembleResolvedChatPromptPack(params)).systemPrompt.includes(DEFAULT_FORMAT_GUIDELINES_PROMPT), false);
formatGuidelinesEnabled = true;
const callPack = await resolvedAssembler.assembleResolvedChatPromptPack({ ...params,
  runtimeContext: { triggerSource: 'call' }, additionalBlocks: callBlocks.buildCallLivePromptBlocks() });
assert.equal(callPack.blocks.some((block) => block.content.includes(paragraphOverride)), false, '通话口语不注入换行规则');
assert.equal(callPack.blocks.some((block) => block.content.includes(actionOverride)), false, '通话口语不注入动作描写规则');
assert.equal(callPack.blocks.some((block) => block.definitionId === 'output.format_guidelines'), false);
const outgoing = await resolvedAssembler.assembleResolvedChatPromptPack({ ...params,
  runtimeContext: { triggerSource: 'call_outgoing_decision' }, additionalBlocks: callBlocks.buildOutgoingCallDecisionBlocks() });
assert.equal(outgoing.blocks.some(block => block.definitionId === 'output.format_guidelines'), false);
for (const scenarioId of ['vision.ocr', 'chat.group_admin_schedule', 'call.post_user_hangup', 'together_listening.post_user_decline']) {
  const preset = presets.getSystemPromptPreset(scenarioId);
  const taskBlocks = preset.items.filter(item => item.required && item.definitionId !== 'input.current').map(item => ({
    key: 'persona', definitionId: item.definitionId, slot: item.slot, protection: item.protection,
    title: item.definitionId, content: '内部任务契约', required: true, status: 'ready', placement: 'system',
  }));
  const pack = await resolvedAssembler.assembleResolvedStandalonePromptPack({ scenarioId, assistantId: 'self', currentInput: '任务资料', blocks: taskBlocks });
  assert.equal(pack.blocks.some(block => block.definitionId === 'output.format_guidelines'), false, scenarioId);
}
const summaryTask = { key: 'chat_summary_task', definitionId: 'internal.chat_summary', slot: 'output_contract',
  protection: 'locked', title: '摘要任务', content: '只输出摘要 JSON', required: true, status: 'ready', placement: 'system' };
const summaryPack = await resolvedAssembler.assembleResolvedSummaryPromptPack(params, summaryTask);
assert.equal(summaryPack.blocks.some((block) => block.content.includes(paragraphOverride)), false, '摘要不继承聊天排版要求');
assert.equal(summaryPack.blocks.some((block) => block.content.includes(actionOverride)), false, '摘要不继承动作描写要求');
assert.equal(summaryPack.blocks.some(block => block.definitionId === 'output.format_guidelines'), false, '摘要不继承输出格式规范');
coreOverride = '';
for (const result of [await resolvedAssembler.assembleResolvedChatPromptPack(params), await resolvedAssembler.assembleResolvedSummaryPromptPack(params, summaryTask)]) {
  const core = result.blocks.find((block) => block.definitionId === 'foundation.default_core');
  assert.equal(core.content, '');
  assert.equal(core.status, 'omitted');
  assert.equal(result.systemPrompt.includes(factory.createFoundationBlock(params.aiConfig).content), false, '空基础规则不得回填代码默认正文');
  assert.ok(result.stableSystemPrompt.includes('角色人设'), '省略基础规则仍保留人设');
}
console.log('上下文装配通过：单聊、群聊、账本与日程，三条可选规则的八种组合、目录正文一致、任务隔离，以及实际请求与工具续轮前缀冻结。');
