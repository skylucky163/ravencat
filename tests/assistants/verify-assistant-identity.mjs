/** Assistant 创建、不可变身份与仓储行为验证。 */

import { repoRoot as ROOT } from '../helpers/repo-root.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ts from 'typescript';

let schemas;


function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function loadTypeScriptModuleWithMocks(relativePath, mocks = {}) {
  const sourcePath = path.join(ROOT, relativePath);
  const compiled = ts.transpileModule(read(relativePath), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: sourcePath,
    reportDiagnostics: true,
  });
  const errors = (compiled.diagnostics ?? []).filter(
    (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
  );
  assert.deepEqual(errors, [], `${relativePath} 无法编译`);

  const module = { exports: {} };
  const requireMock = (specifier) => {
    if (Object.hasOwn(mocks, specifier)) return mocks[specifier];
    if (specifier.startsWith('.')) {
      return loadTypeScriptModuleWithMocks(
        path.relative(ROOT, path.resolve(path.dirname(sourcePath), `${specifier}.ts`)), mocks,
      );
    }
    assert.fail(`${relativePath} 存在未声明的外部运行时依赖：${specifier}`);
  };
  const executeModule = new Function(
    'exports',
    'require',
    'module',
    '__filename',
    '__dirname',
    compiled.outputText,
  );
  executeModule(module.exports, requireMock, module, sourcePath, path.dirname(sourcePath));
  return module.exports;
}

function createExecutor(db) {
  return {
    execAsync: async (sql) => db.exec(sql),
    getFirstAsync: async (sql, params = []) => db.prepare(sql).get(...params) ?? null,
    getAllAsync: async (sql, params = []) => db.prepare(sql).all(...params),
    runAsync: async (sql, params = []) => {
      const result = db.prepare(sql).run(...params);
      return {
        changes: Number(result.changes),
        lastInsertRowId: Number(result.lastInsertRowid),
      };
    },
  };
}

function createCoordinator(db) {
  const executor = createExecutor(db);
  return {
    openTaskExecutor() {
      return {
        ...executor,
        async withExclusiveTransactionAsync(task) {
          db.exec('BEGIN;');
          try {
            const value = await task(executor);
            db.exec('COMMIT;');
            return value;
          } catch (error) {
            db.exec('ROLLBACK;');
            throw error;
          }
        },
      };
    },
  };
}

// 实体工厂不得为缺失的 actor key 生成猜测身份。
{
  const { createAIProfile } = loadTypeScriptModuleWithMocks(
    'src/features/assistants/domain/AIProfile.ts',
    {
      '@shared/prompt': {
        DEFAULT_PRIVATE_CONTEXT_PRIMARY_LIMIT: 30,
        DEFAULT_PRIVATE_CONTEXT_SECONDARY_LIMIT: 10,
        DEFAULT_GROUP_CONTEXT_PRIMARY_LIMIT: 40,
        DEFAULT_GROUP_CONTEXT_SECONDARY_LIMIT: 5,
      },
    },
  );
  assert.throws(
    () => createAIProfile({ id: 'assistant-missing-agent' }),
    /缺少不可变 agentId/,
    '缺失 agentId 时必须暴露身份契约错误，不能生成 fallback',
  );
  assert.equal(
    createAIProfile({ id: 'assistant-valid', agentId: 'actor-valid' }).agentId,
    'actor-valid',
  );
}

// Fresh schema 必须要求每个 Assistant 都有 actor key。
{
  const schemaModule = loadTypeScriptModuleWithMocks('src/platform/persistence/sqlite/schema.ts');
  schemas = schemaModule.SCHEMAS;
  const db = new DatabaseSync(':memory:');
  db.exec(schemas.aiAssistants);
  const agentIdColumn = db.prepare("PRAGMA table_info('ai_assistants')").all()
    .find((column) => column.name === 'agent_id');
  assert.equal(agentIdColumn.notnull, 1, 'fresh schema 的 agent_id 必须为 NOT NULL');
  db.close();
}

// Repository 使用真实 schema；模型增量只能写入其拥有的字段。
{
  const db = new DatabaseSync(':memory:');
  for (const sql of Object.values(schemas)) db.exec(sql);
  // 当前 schema 的版本也必须匹配；重复初始化不能覆盖已经保存的选择。
  db.exec(`INSERT INTO ai_assistants (id, agent_id, name, model, created_at, updated_at)
    VALUES ('existing-role', 'existing-actor', '旧角色', 'model-a', 'created', 'old-time')`);
  const { runMigrations, DATABASE_SCHEMA_VERSION } = loadTypeScriptModuleWithMocks('src/platform/persistence/sqlite/migrations.ts');
  db.exec(`PRAGMA user_version = ${DATABASE_SCHEMA_VERSION}`);
  await runMigrations(createExecutor(db));
  assert.equal(db.prepare("SELECT disable_thinking FROM ai_assistants WHERE id = 'existing-role'").get().disable_thinking, 0);
  db.exec("UPDATE ai_assistants SET disable_thinking = 1 WHERE id = 'existing-role'");
  await runMigrations(createExecutor(db));
  assert.equal(db.prepare("SELECT name, disable_thinking FROM ai_assistants WHERE id = 'existing-role'").get().disable_thinking, 1);
  db.exec(`INSERT INTO ai_assistants (id, agent_id, name, model, created_at, updated_at)
    VALUES ('assistant-a', 'actor-a', '旧名称', 'model-a', 'created', 'old-time')`);

  let avatarResolutionCount = 0;
  const assistantRepositoryModule = loadTypeScriptModuleWithMocks(
    'src/features/assistants/infrastructure/SQLiteAssistantRepository.ts',
    {
      '@features/profile': { removeConversationWallpaperInTransaction: async () => [] },
      '@features/media': {
        collectAssistantMediaAssetCandidatesInTransaction: async () => [],
        resolveMediaAssetReferenceUri: async ({ mediaAssetId, legacyUri }) => {
          avatarResolutionCount += 1;
          return mediaAssetId ? `asset://${mediaAssetId}` : legacyUri;
        },
      },
      '@platform/persistence': { databaseCoordinator: createCoordinator(db) },
      '../application/AuxiliaryModelInitialization': {},
      '../domain/AIProfile': { createAIProfile: (value) => aiProfileModule.createAIProfile(value) },
      '../domain/HostRepository': {
        createHostAIAppointmentCooldown: () => ({}),
        HOST_AI_RELATIONSHIP_STATE_ID: 'host_ai_relationship_state',
      },
    },
  );
  const repository = new assistantRepositoryModule.AIAssistantRepository();
  const updateSettings = (id, settings) => createCoordinator(db).openTaskExecutor().withExclusiveTransactionAsync(
    transaction => repository.updateSettingsInTransaction(transaction, id, settings),
  );

  assert.deepEqual(await repository.listIds(), ['existing-role', 'assistant-a'],
    '身份遍历返回全量助手 ID，不要求头像或模型资料可用');
  assert.equal(avatarResolutionCount, 0, '身份遍历不访问无关的头像文件');

  // 表单创建入口必须先形成完整领域实体，再交给 Repository 落库。
  // 这样 AIProfile 扩展必填字段时，由领域工厂和 TypeScript 契约共同暴露遗漏。
  const aiProfileModule = loadTypeScriptModuleWithMocks(
    'src/features/assistants/domain/AIProfile.ts',
    {
      '@shared/prompt': {
        DEFAULT_PRIVATE_CONTEXT_PRIMARY_LIMIT: 30,
        DEFAULT_PRIVATE_CONTEXT_SECONDARY_LIMIT: 10,
        DEFAULT_GROUP_CONTEXT_PRIMARY_LIMIT: 40,
        DEFAULT_GROUP_CONTEXT_SECONDARY_LIMIT: 5,
      },
    },
  );
  const addAIFormHelpers = loadTypeScriptModuleWithMocks(
    'src/features/assistants/presentation/management/addAIFormHelpers.ts',
    { '../../domain/AIProfile': aiProfileModule },
  );
  const newProfile = addAIFormHelpers.buildNewAI({
    name: ' 新 AI ',
    selectedModel: 'model-new',
    apiKey: ' key-new ',
    apiBaseUrl: ' https://example.com/v1 ',
    systemPrompt: '',
  });
  await repository.insert(newProfile);
  const { temperature, topP, maxTokens } = await repository.getById(newProfile.id);
  assert.deepEqual({ temperature, topP, maxTokens }, { temperature: null, topP: null, maxTokens: null });
  assert.equal((await repository.getById(newProfile.id)).showTokenUsage, true, '新增角色默认保存为显示 Token');
  assert.equal((await repository.getById(newProfile.id)).showActionSteps, true, '新增角色默认显示行动步骤');
  assert.equal((await repository.getById(newProfile.id)).manualReply, true, '新增角色默认手动召唤回复');
  assert.deepEqual({
    gender: (await repository.getById(newProfile.id)).gender,
    age: (await repository.getById(newProfile.id)).age,
    signature: (await repository.getById(newProfile.id)).signature,
  }, { gender: '', age: null, signature: '' }, '新增 AI 的性别、年龄与签名初值为空');
  const oldOther = '\n旧 AI 长人设保留正文与换行。\n' + '完整设定。'.repeat(2000) + '\n末行。\n';
  await updateSettings('assistant-a', { gender: '女', age: 0, signature: '保持好奇', systemPrompt: oldOther });
  const profiled = await repository.getById('assistant-a');
  assert.deepEqual({ gender: profiled.gender, age: profiled.age, signature: profiled.signature, systemPrompt: profiled.systemPrompt },
    { gender: '女', age: 0, signature: '保持好奇', systemPrompt: oldOther }, '资料字段经真实 SQLite 保存重读，年龄 0 与长人设正文保持');
  assert.equal((await repository.getById(newProfile.id)).gender, '', '资料修改不串到其他 AI');
  await updateSettings('assistant-a', { gender: '', age: null, signature: '', systemPrompt: '' });
  const clearedProfile = await repository.getById('assistant-a');
  assert.deepEqual({ gender: clearedProfile.gender, age: clearedProfile.age, signature: clearedProfile.signature, systemPrompt: clearedProfile.systemPrompt },
    { gender: '', age: null, signature: '', systemPrompt: null }, '清空资料字段后重读为空');
  assert.throws(() => db.prepare("UPDATE ai_assistants SET age = -1 WHERE id = 'assistant-a'").run(), /CHECK/u);
  assert.throws(() => db.prepare("UPDATE ai_assistants SET age = 1.5 WHERE id = 'assistant-a'").run(), /CHECK/u);
  for (const manualReply of [true, false]) {
    await updateSettings('assistant-a', { manualReply });
    assert.equal((await new assistantRepositoryModule.AIAssistantRepository().getById('assistant-a')).manualReply,
      manualReply, '表情包发送偏好经 SQLite 保存和重读后保留');
    assert.equal((await repository.getById(newProfile.id)).manualReply, true, '手动召唤偏好不影响其他 AI');
  }
  assert.equal((await repository.getById(newProfile.id)).streamingReply, null, '新增角色默认跟随主题');
  for (const streamingReply of [true, false, null]) {
    await updateSettings('assistant-a', { streamingReply });
    assert.equal((await new assistantRepositoryModule.AIAssistantRepository().getById('assistant-a')).streamingReply,
      streamingReply, '回复方式经真实 SQLite 保存和重读后保留');
    assert.equal((await repository.getById(newProfile.id)).streamingReply, null, '回复方式不影响其他 AI');
  }
  assert.deepEqual(
    {
      ...db.prepare(`
        SELECT name, private_context_primary_limit, private_context_secondary_limit,
               group_context_primary_limit, group_context_secondary_limit,
               image_processing_mode, temperature, top_p
        FROM ai_assistants
        WHERE id = ?
      `).get(newProfile.id),
    },
    {
      name: '新 AI',
      private_context_primary_limit: 30,
      private_context_secondary_limit: 10,
      group_context_primary_limit: 40,
      group_context_secondary_limit: 5,
      image_processing_mode: 'direct',
      temperature: null,
      top_p: null,
    },
    '新增 AI 必须带齐领域默认值并成功落库',
  );

  // 已有数字不自动改写；明确清空必须在真实 SQLite 与领域读取后仍保持 null。
  const existing = await repository.getById('assistant-a');
  assert.equal(existing.showTokenUsage, true, '旧角色迁移后的展示默认值保持开启');
  await updateSettings('assistant-a', { showTokenUsage: false });
  assert.equal((await new assistantRepositoryModule.AIAssistantRepository().getById('assistant-a')).showTokenUsage, false,
    '关闭 Token 展示经过真实 SQLite 写入与重读后保留');
  assert.equal((await repository.getById(newProfile.id)).showTokenUsage, true, '展示开关不影响其他角色');
  assert.equal(existing.showActionSteps, true);
  await updateSettings('assistant-a', { showActionSteps: false });
  assert.equal((await new assistantRepositoryModule.AIAssistantRepository().getById('assistant-a')).showActionSteps, false,
    '行动步骤选择经过 SQLite 保存与重读后保留');
  assert.equal((await repository.getById(newProfile.id)).showActionSteps, true, '行动步骤开关不影响其他 AI');
  assert.equal((await repository.getById('assistant-a')).showTokenUsage, false, '行动步骤开关不覆盖 Token 选择');
  assert.equal(existing.temperature, 0.7);
  assert.equal(existing.topP, 1);
  await repository.updateModelSettings('assistant-a', { temperature: 0, topP: 0 });
  assert.equal((await repository.getById('assistant-a')).temperature, 0);
  assert.equal((await repository.getById('assistant-a')).topP, 0);
  const cleared = await repository.updateModelSettings('assistant-a', { temperature: null, topP: null });
  assert.equal(cleared.temperature, null);
  assert.equal(cleared.topP, null);
  const reopened = await new assistantRepositoryModule.AIAssistantRepository().getById('assistant-a');
  assert.equal(reopened.temperature, null);
  assert.equal(reopened.topP, null);
  assert.deepEqual(
    { ...db.prepare("SELECT temperature, top_p FROM ai_assistants WHERE id = 'assistant-a'").get() },
    { temperature: null, top_p: null },
  );

  await updateSettings('assistant-a', { name: '新名称', systemPrompt: '新的人设' });
  await updateSettings('assistant-a', {
    privateContextPrimaryLimit: 48, privateContextSecondaryLimit: 12,
    groupContextPrimaryLimit: 60, groupContextSecondaryLimit: 8, allowMultipleBubbles: false,
  });
  const conversationSettings = await repository.getById('assistant-a');
  assert.deepEqual({
    privatePrimary: conversationSettings.privateContextPrimaryLimit,
    privateSecondary: conversationSettings.privateContextSecondaryLimit,
    groupPrimary: conversationSettings.groupContextPrimaryLimit,
    groupSecondary: conversationSettings.groupContextSecondaryLimit,
    allowMultipleBubbles: conversationSettings.allowMultipleBubbles,
  }, { privatePrimary: 48, privateSecondary: 12, groupPrimary: 60, groupSecondary: 8, allowMultipleBubbles: false }, '对话设置命令持久保存四项上下文与气泡选择');
  await updateSettings('assistant-a', { streamingReply: false });
  await repository.updateModelSettings('assistant-a', { model: 'model-b', temperature: 1.2, disableThinking: true, reasoningEffort: 'max' });
  assert.equal((await repository.getById('assistant-a')).reasoningEffort, 'max', '思考强度经增量写入与重新读取保留');
  assert.equal((await repository.getById(newProfile.id)).reasoningEffort, 'auto', '新角色默认自动强度');
  assert.equal((await repository.getById('assistant-a')).streamingReply, false, '模型设置更新不覆盖手动非流式选择');
  assert.equal((await repository.getById('assistant-a')).disableThinking, true, '关闭思考选择必须经过 SQLite 增量写入并在重新读取后保留');
  assert.equal((await repository.getById('assistant-a')).privateContextPrimaryLimit, 48, '模型更新保留对话上下文设置');
  assert.equal((await repository.getById('assistant-a')).allowMultipleBubbles, false, '模型更新保留对话气泡设置');
  assert.equal((await repository.getById('assistant-a')).showTokenUsage, false, '模型更新保留 Token 展示选择');
  assert.equal((await repository.getById(newProfile.id)).disableThinking, false, '新增角色保留服务商默认思考行为');
  assert.deepEqual(
    { ...db.prepare("SELECT agent_id, name, system_prompt, model, temperature FROM ai_assistants WHERE id = 'assistant-a'").get() },
    { agent_id: 'actor-a', name: '新名称', system_prompt: '新的人设', model: 'model-b', temperature: 1.2 },
    '模型增量更新不得覆盖其他入口拥有的名称、人设和身份',
  );
  await assert.rejects(repository.updateModelSettings('missing', { model: 'model' }), /AI 助手不存在/);

  db.prepare(`
    UPDATE ai_assistants
    SET avatar = NULL, avatar_media_asset_id = 'asset-current'
    WHERE id = 'assistant-a'
  `).run();
  await updateSettings('assistant-a', { name: '只改名称' });
  assert.deepEqual(
    { ...db.prepare("SELECT avatar, avatar_media_asset_id FROM ai_assistants WHERE id = 'assistant-a'").get() },
    { avatar: null, avatar_media_asset_id: 'asset-current' },
    '对话设置未修改头像时必须保留 canonical asset 引用',
  );

  const persisted = await repository.updateModelSettings('assistant-a', { apiKey: 'new-key' });
  assert.equal(persisted.name, '只改名称');
  assert.equal(persisted.systemPrompt, '新的人设');
  assert.equal(persisted.apiKey, 'new-key');
  assert.deepEqual(
    { ...db.prepare("SELECT avatar, avatar_media_asset_id FROM ai_assistants WHERE id = 'assistant-a'").get() },
    { avatar: null, avatar_media_asset_id: 'asset-current' },
    '模型更新不拥有头像，也不得覆盖 canonical asset 引用',
  );

  await updateSettings('assistant-a', {
    avatar: 'file:///persistent-media/avatars/ai/new.jpg',
    avatarMediaAssetId: null,
  });
  assert.deepEqual(
    { ...db.prepare("SELECT avatar, avatar_media_asset_id FROM ai_assistants WHERE id = 'assistant-a'").get() },
    {
      avatar: 'file:///persistent-media/avatars/ai/new.jpg',
      avatar_media_asset_id: null,
    },
    '主动更换 legacy 头像时必须显式清除旧 canonical asset 引用',
  );
  await repository.commitAvatarMediaAssetReferenceInTransaction(createExecutor(db), {
    ownerId: 'assistant-a',
    expectedAvatar: 'file:///persistent-media/avatars/ai/new.jpg',
    expectedAvatarMediaAssetId: null,
    mediaAssetId: 'new-avatar-asset',
  });
  assert.deepEqual(
    { ...db.prepare("SELECT name, model, api_key, avatar_media_asset_id FROM ai_assistants WHERE id = 'assistant-a'").get() },
    { name: '只改名称', model: 'model-b', api_key: 'new-key', avatar_media_asset_id: 'new-avatar-asset' },
    '头像提交只能更换头像，不得写回名称或模型配置',
  );
  db.close();
}

const promptDefaults = {
  DEFAULT_PRIVATE_CONTEXT_PRIMARY_LIMIT: 30,
  DEFAULT_PRIVATE_CONTEXT_SECONDARY_LIMIT: 10,
  DEFAULT_GROUP_CONTEXT_PRIMARY_LIMIT: 40,
  DEFAULT_GROUP_CONTEXT_SECONDARY_LIMIT: 5,
};
const identityAIProfileModule = loadTypeScriptModuleWithMocks(
  'src/features/assistants/domain/AIProfile.ts',
  { '@shared/prompt': promptDefaults },
);

function createAssistantRepositoryHarness(db) {
  const repositoryModule = loadTypeScriptModuleWithMocks(
    'src/features/assistants/infrastructure/SQLiteAssistantRepository.ts',
    {
      '@features/profile': { removeConversationWallpaperInTransaction: async () => null },
      '@features/media': {
        collectAssistantMediaAssetCandidatesInTransaction: async () => [],
        collectChatSessionMediaAssetCandidatesInTransaction: async () => [],
        resolveMediaAssetReferenceUri: async ({ mediaAssetId, legacyUri }) => mediaAssetId ? `asset://${mediaAssetId}` : legacyUri,
      },
      '@platform/persistence': { databaseCoordinator: createCoordinator(db) },
      '../application/AuxiliaryModelInitialization': {},
      '../domain/AIProfile': { createAIProfile: identityAIProfileModule.createAIProfile },
      '../domain/HostRepository': {
        createHostAIAppointmentCooldown: () => ({}),
        HOST_AI_RELATIONSHIP_STATE_ID: 'host_ai_relationship_state',
      },
    },
  );
  return new repositoryModule.AIAssistantRepository();
}

// (M4)(M5) 三态思考偏好 insert / updateModelSettings / getById / getAll 与双写一致性。
{
  const db = new DatabaseSync(':memory:');
  for (const sql of Object.values(schemas)) db.exec(sql);
  const { runMigrations, DATABASE_SCHEMA_VERSION } = loadTypeScriptModuleWithMocks('src/platform/persistence/sqlite/migrations.ts');
  db.exec(`PRAGMA user_version = ${DATABASE_SCHEMA_VERSION}`);
  await runMigrations(createExecutor(db));
  const repository = createAssistantRepositoryHarness(db);
  const readThinking = id => ({ ...db.prepare('SELECT thinking_mode, disable_thinking FROM ai_assistants WHERE id = ?').get(id) });

  const factoryCases = [
    [{}, 'on', false],
    [{ disableThinking: true }, 'off', true],
    [{ disableThinking: false }, 'on', false],
    [{ thinkingMode: 'default' }, 'default', false],
    [{ thinkingMode: 'default', disableThinking: true }, 'default', false],
  ];
  for (const [input, expectedMode, expectedLegacy] of factoryCases) {
    const profile = identityAIProfileModule.createAIProfile({ id: `factory-${input.thinkingMode ?? input.disableThinking ?? 'empty'}`, agentId: 'actor-factory', ...input });
    assert.equal(profile.thinkingMode, expectedMode, 'createAIProfile thinkingMode 推导');
    assert.equal(profile.disableThinking, expectedLegacy, 'createAIProfile disableThinking 布尔投影');
  }

  const defaultEntity = identityAIProfileModule.createAIProfile({
    id: 'm4-new-default', agentId: 'actor-m4-new', name: '新建默认', model: 'model-x',
    apiBaseUrl: 'https://m4-service.example.invalid/v1', apiKey: 'm4-synthetic-key',
  });
  await repository.insert(defaultEntity);
  assert.equal(defaultEntity.thinkingMode, 'on');
  assert.deepEqual(readThinking('m4-new-default'), { thinking_mode: 'on', disable_thinking: 0 });
  assert.equal((await repository.getById('m4-new-default')).thinkingMode, 'on');
  assert.equal((await repository.getById('m4-new-default')).disableThinking, false);

  const defaultInsertEntity = identityAIProfileModule.createAIProfile({
    id: 'm4-insert-default', agentId: 'actor-m4-insert-default', name: '插入 default', model: 'model-x', thinkingMode: 'default',
  });
  await repository.insert(defaultInsertEntity);
  assert.deepEqual(readThinking('m4-insert-default'), { thinking_mode: 'default', disable_thinking: 0 });
  assert.equal((await repository.getById('m4-insert-default')).disableThinking, false);

  const cases = [
    [{ disableThinking: true }, 'off', true, 'off', 1],
    [{ disableThinking: false }, 'on', false, 'on', 0],
    [{ thinkingMode: 'default' }, 'default', false, 'default', 0],
    [{ thinkingMode: 'off' }, 'off', true, 'off', 1],
    [{ thinkingMode: 'on' }, 'on', false, 'on', 0],
    [{ thinkingMode: 'default', disableThinking: true }, 'default', false, 'default', 0],
    [{ thinkingMode: 'off', disableThinking: false }, 'off', true, 'off', 1],
  ];
  for (const [patch, mode, legacy, dbMode, dbLegacy] of cases) {
    const updated = await repository.updateModelSettings('m4-new-default', patch);
    assert.equal(updated.thinkingMode, mode, `updateModelSettings 返回 thinkingMode：${JSON.stringify(patch)}`);
    assert.equal(updated.disableThinking, legacy, `updateModelSettings 返回布尔投影：${JSON.stringify(patch)}`);
    assert.deepEqual(readThinking('m4-new-default'), { thinking_mode: dbMode, disable_thinking: dbLegacy }, 'DB 双写一致且无重复 SET 列');
    const reread = await repository.getById('m4-new-default');
    assert.equal(reread.thinkingMode, mode, 'getById 重读三态一致');
    assert.equal(reread.disableThinking, legacy, 'getById 重读布尔投影一致');
    const inAll = (await repository.getAll()).find(item => item.id === 'm4-new-default');
    assert.equal(inAll.thinkingMode, mode, 'getAll 重读三态一致');
    assert.equal(inAll.disableThinking, legacy, 'getAll 重读布尔投影一致');
  }

  // M5：只改 model / serviceConfigId / temperature 时完整保留思考偏好与 reasoning_effort。
  await repository.updateModelSettings('m4-new-default', { thinkingMode: 'off', reasoningEffort: 'high' });
  const serviceId = db.prepare("SELECT service_config_id FROM ai_assistants WHERE id = 'm4-new-default'").get().service_config_id;
  assert.ok(serviceId, '带连接插入已绑定服务配置，供 serviceConfigId 更新测试引用');
  const afterNonThinkingPatch = await repository.updateModelSettings('m4-new-default', {
    model: 'model-m5-a', serviceConfigId: serviceId, temperature: 0.66,
  });
  assert.equal(afterNonThinkingPatch.serviceConfigId, serviceId);
  assert.equal(afterNonThinkingPatch.thinkingMode, 'off');
  assert.equal(afterNonThinkingPatch.disableThinking, true);
  assert.equal(afterNonThinkingPatch.reasoningEffort, 'high');
  assert.deepEqual(
    { ...db.prepare('SELECT thinking_mode, disable_thinking, reasoning_effort FROM ai_assistants WHERE id = ?').get('m4-new-default') },
    { thinking_mode: 'off', disable_thinking: 1, reasoning_effort: 'high' },
  );
  await repository.updateModelSettings('m4-new-default', { thinkingMode: 'default', reasoningEffort: 'max' });
  await repository.updateModelSettings('m4-new-default', { model: 'model-m5-b', serviceConfigId: serviceId, temperature: null });
  assert.deepEqual(
    { ...db.prepare('SELECT thinking_mode, disable_thinking, reasoning_effort, model, temperature FROM ai_assistants WHERE id = ?').get('m4-new-default') },
    { thinking_mode: 'default', disable_thinking: 0, reasoning_effort: 'max', model: 'model-m5-b', temperature: null },
  );
  db.close();
}

// (M9) 202→203 迁移前后真实出站 requestBody 与 replayTarget 100% 等价（内存 mock fetch，不发网络）。
{
  const reasoningModule = loadTypeScriptModuleWithMocks('src/platform/ai/reasoning.ts');
  const chatReplyRuntime = loadTypeScriptModuleWithMocks('src/features/chat/reply/application/ChatReplyRuntime.ts', {
    '@platform/ai': { resolveThinkingDisabled: reasoningModule.resolveThinkingDisabled },
    '@shared/prompt': { DEFAULT_PRIVATE_CONTEXT_PRIMARY_LIMIT: 30 },
    './ChatReplyRuntimeDependencies': { getChatReplyRuntimeDependencies: () => ({}) },
    './ChatReplyErrors': { saveErrorMessage: () => {} },
    './ChatReplyMetadata': { deriveRuntimeCapabilities: () => [] },
    './ReplyPolicy': { canUseToolsInRuntimeContext: () => true },
  });
  const openAIClientModule = loadTypeScriptModuleWithMocks('src/platform/ai/OpenAIClient.ts', {
    './HttpExchangeCapture': { beginAIHttpCapture: async () => null },
    './VisionRequestImages': {
      countRequestImages: () => 0,
      stripVisionImageSourceMetadata: messages => messages,
      visionRequestImageLimits: () => null,
    },
  });
  const { runMigrations, DATABASE_SCHEMA_VERSION } = loadTypeScriptModuleWithMocks('src/platform/persistence/sqlite/migrations.ts');
  assert.ok(DATABASE_SCHEMA_VERSION >= 203);

  const endpoints = [
    { baseURL: 'https://api.moonshot.cn/v1', model: 'kimi-k3' },
    { baseURL: 'https://api.kimi.com/coding/v1', model: 'k3.1-pro' },
    { baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3-32b' },
    { baseURL: 'https://relay-07b.example.invalid/v1', model: 'qwen3-32b' },
    { baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
    { baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    { baseURL: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-5.2' },
    { baseURL: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-5.3' },
    { baseURL: 'https://openrouter.ai/api/v1', model: 'qwen/qwen3-32b' },
    { baseURL: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-4.5' },
    { baseURL: 'https://unknown-relay-07b.example.invalid/v1', model: 'unknown-relay-model-x' },
  ];
  const db = new DatabaseSync(':memory:');
  for (const sql of Object.values(schemas)) db.exec(sql);
  const insert = db.prepare(`INSERT INTO ai_assistants
    (id, agent_id, name, model, api_base_url, disable_thinking, reasoning_effort, temperature, system_prompt, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0.73, '合成提示词', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`);
  const seeded = [];
  for (const [endpointIndex, endpoint] of endpoints.entries()) {
    for (const legacyDisable of [0, 1]) {
      for (const effort of ['auto', 'high']) {
        const id = `m9-${endpointIndex}-${legacyDisable}-${effort}`;
        insert.run(id, `actor-${id}`, '合成角色', endpoint.model, endpoint.baseURL, legacyDisable, effort);
        seeded.push({ id, ...endpoint, legacyDisable, effort });
      }
    }
  }
  db.exec('ALTER TABLE ai_assistants DROP COLUMN thinking_mode; PRAGMA user_version = 202;');

  const outboundBodies = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    outboundBodies.push(JSON.parse(options.body));
    return new Response(JSON.stringify({
      id: 'm9-fixture-response',
      choices: [{ message: { role: 'assistant', content: '合成答复' }, finish_reason: 'stop' }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const interactionProfile = { enableAssistantMessageSegmentation: true, preferStreamingReply: false };
  const history = [
    { role: 'user', content: '前一个问题' },
    { role: 'assistant', content: '前一轮助手正文' },
    { role: 'user', content: '继续追问' },
  ];
  const tools = [{ type: 'function', function: { name: 'lookup', description: '合成工具', parameters: { type: 'object', properties: {} } } }];
  const captureOutbound = async (profile) => {
    const aiConfig = chatReplyRuntime.buildAssistantReplyModelConfig(profile, interactionProfile);
    const replayTarget = chatReplyRuntime.resolveChatHistoryReplayTarget(aiConfig, { triggerSource: 'user' }) ?? null;
    const client = openAIClientModule.createAIClient(chatReplyRuntime.buildReplyAIClientConfig(aiConfig, { systemPrompt: '合成系统提示' }));
    const start = outboundBodies.length;
    assert.equal((await client.chat(history)).success, true);
    assert.equal((await client.chatWithTools(history, tools)).success, true);
    return { requestBodies: outboundBodies.slice(start), replayTarget };
  };

  try {
    const legacyById = new Map(db.prepare("SELECT * FROM ai_assistants WHERE id LIKE 'm9-%'").all().map(row => [row.id, row]));
    const before = [];
    for (const item of seeded) {
      const row = legacyById.get(item.id);
      const profile = identityAIProfileModule.createAIProfile({
        id: row.id, agentId: row.agent_id, name: row.name, model: row.model,
        apiBaseUrl: row.api_base_url, systemPrompt: row.system_prompt,
        disableThinking: row.disable_thinking === 1, reasoningEffort: row.reasoning_effort,
        temperature: row.temperature, topP: row.top_p, maxTokens: row.max_tokens, maxTokensField: row.max_tokens_field,
      });
      before.push(await captureOutbound(profile));
    }
    await runMigrations(createExecutor(db));
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, DATABASE_SCHEMA_VERSION);
    const repository = createAssistantRepositoryHarness(db);
    const after = [];
    for (const item of seeded) {
      const migrated = await repository.getById(item.id);
      assert.equal(migrated.thinkingMode, item.legacyDisable === 1 ? 'off' : 'on');
      assert.equal(migrated.disableThinking, item.legacyDisable === 1);
      after.push(await captureOutbound(migrated));
    }
    assert.deepEqual(after, before, '迁移前后所有出站请求体与 replayTarget 完全等价');
    assert.ok(before.some(entry => entry.replayTarget !== null), '覆盖存在回放目标的组合');
    assert.ok(before.some(entry => entry.replayTarget === null), '覆盖关闭回放目标的组合');
    const deepseekToolBodies = before
      .filter((_entry, index) => seeded[index].model === 'deepseek-chat')
      .flatMap(entry => entry.requestBodies[1].messages);
    assert.ok(deepseekToolBodies.some(message => message.role === 'assistant' && message.reasoning_content === ''),
      'DeepSeek 开启思考带工具历史补空路径已被真实覆盖');
  } finally {
    globalThis.fetch = previousFetch;
    db.close();
  }
}

console.log('Assistant 创建、不可变身份与仓储行为验证通过。');
