/** 验证真实诊断存储的留存、备份恢复与回滚、失败、凭据清洗及并发边界。 */
import { repoRoot as root } from '../helpers/repo-root.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';


const compiled = ts.transpileModule(fs.readFileSync(path.join(root, 'src/platform/ai/HttpExchangeDiagnostics.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function storage() {
  const files = new Map();
  const faults = new Map();
  const holds = new Map();
  const writes = [];
  async function gate(action) {
    const hold = holds.get(action);
    if (hold) {
      holds.delete(action);
      hold.entered.resolve();
      await hold.release.promise;
    }
    if (faults.has(action)) {
      const error = faults.get(action);
      faults.delete(action);
      throw error;
    }
  }
  const api = {
    documentDirectory: 'file:///private/files/',
    cacheDirectory: 'file:///private/cache/',
    async getInfoAsync(uri) { await gate('info'); return { exists: files.has(uri) }; },
    async readAsStringAsync(uri) {
      await gate('read');
      assert.ok(files.has(uri), '只读取存在的文件');
      return files.get(uri);
    },
    async makeDirectoryAsync() { await gate('mkdir'); },
    async writeAsStringAsync(uri, content) {
      await gate('write');
      files.set(uri, content);
      writes.push(content);
    },
    async moveAsync({ from, to }) {
      await gate('move');
      assert.ok(files.has(from));
      files.set(to, files.get(from));
      files.delete(from);
    },
    async deleteAsync(uri) {
      await gate('delete');
      for (const name of files.keys()) {
        if (name === uri || (uri.endsWith('/') && name.startsWith(uri))) files.delete(name);
      }
    },
  };
  return {
    api, files, writes,
    fail(action, message) { faults.set(action, new Error(message)); },
    hold(action) {
      const hold = { entered: deferred(), release: deferred() };
      holds.set(action, hold);
      return { entered: hold.entered.promise, release: hold.release.resolve };
    },
  };
}

function load(relative, mocks = {}) {
  const output = ts.transpileModule(fs.readFileSync(path.join(root, relative), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', output)((name) => {
    assert.ok(Object.hasOwn(mocks, name), `${relative} 缺少依赖 ${name}`);
    return mocks[name];
  }, module, module.exports);
  return module.exports;
}

const summaryModule = load('src/platform/ai/HttpDiagnosticSummary.ts', {
  './errorMapping': load('src/platform/ai/errorMapping.ts'),
  './OpenAIMessageDecoder': load('src/platform/ai/OpenAIMessageDecoder.ts'),
});

function open(disk) {
  const module = { exports: {} };
  new Function('require', 'module', 'exports', compiled)((name) => {
    if (name === 'expo-file-system/legacy') return disk.api;
    if (name === './HttpDiagnosticSummary') return summaryModule;
    throw new Error(`HTTP 诊断存储存在未预期依赖：${name}`);
  }, module, module.exports);
  return module.exports.aiHttpDiagnostics;
}

function exchange(id, patch = {}) {
  return {
    id: String(id), startedAt: '2026-10-21T01:00:00.000Z', completedAt: '2026-10-21T01:00:01.000Z',
    url: 'https://provider.example/v1/chat/completions', method: 'POST', model: 'test-model',
    transport: 'complete', status: 200, requestBody: '{"messages":[]}', responseBody: '{"choices":[]}',
    error: null, ...patch,
  };
}

// 默认关闭且不因一次网络调用创建正文；首次捕获会恢复用户之前的启用选择。
{
  const disk = storage();
  const store = open(disk);
  assert.deepEqual(await store.getSnapshot(), { enabled: false, records: [], error: null });
  assert.equal(await store.beginCapture(), null);
  await store.record(exchange(0));
  assert.equal(disk.files.size, 0);
  await store.setEnabled(true);
  const reopened = open(disk);
  assert.equal(typeof await reopened.beginCapture(), 'number');
  assert.equal((await reopened.getSnapshot()).enabled, true);
}

// 清理缓存后，未满十条的完整记录和开关仍可恢复；关闭仅暂停新增，清空也不改变开关。
{
  const disk = storage();
  const store = open(disk);
  await store.setEnabled(true);
  for (let id = 0; id < 3; id++) await store.record(exchange(id));
  const saved = await store.getSnapshot();
  await disk.api.deleteAsync(disk.api.cacheDirectory);
  disk.api.cacheDirectory = null;
  const restarted = open(disk);
  assert.deepEqual(await restarted.getSnapshot(), saved);
  await restarted.setEnabled(false);
  const paused = open(disk);
  assert.deepEqual(await paused.getSnapshot(), { ...saved, enabled: false });
  assert.equal(await paused.beginCapture(), null);
  await paused.record(exchange('ignored'));
  assert.deepEqual((await paused.getSnapshot()).records, saved.records);
  await paused.setEnabled(true);
  assert.deepEqual(await open(disk).getSnapshot(), saved);
  await paused.setEnabled(false);
  await paused.clear();
  assert.deepEqual(await open(disk).getSnapshot(), { enabled: false, records: [], error: null });
}

// 第十条不淘汰既有记录；第十一条仅移除最旧的一条，重启保持其余十条。
{
  const disk = storage();
  const store = open(disk);
  await store.setEnabled(true);
  for (let id = 0; id < 10; id++) await store.record(exchange(id));
  assert.deepEqual((await open(disk).getSnapshot()).records.map(record => record.id),
    ['9', '8', '7', '6', '5', '4', '3', '2', '1', '0']);
  await store.record(exchange(10));
  assert.deepEqual((await open(disk).getSnapshot()).records.map(record => record.id),
    ['10', '9', '8', '7', '6', '5', '4', '3', '2', '1']);
}

// 覆盖升级时迁移旧缓存的已提交记录和开关；未提交临时文件不参与恢复。
{
  const disk = storage();
  const legacy = `${disk.api.cacheDirectory}ai-http-diagnostics/`;
  const records = [exchange('legacy')];
  disk.files.set(`${legacy}exchanges.json`, JSON.stringify({ version: 1, enabled: true, records }));
  disk.files.set(`${legacy}exchanges.json.tmp`, '{broken');
  const migrated = open(disk);
  assert.deepEqual(await migrated.getSnapshot(), { enabled: true, records, error: null });
  assert.equal([...disk.files.keys()].some(uri => uri.startsWith(legacy)), false);
  await disk.api.deleteAsync(disk.api.cacheDirectory);
  assert.deepEqual(await open(disk).getSnapshot(), await migrated.getSnapshot());
  // 已有持久状态优先，不能用遗留缓存覆盖用户后来的选择。
  await migrated.setEnabled(false);
  disk.files.set(`${legacy}exchanges.json`, JSON.stringify({ version: 1, enabled: true, records: [exchange('stale')] }));
  assert.deepEqual(await open(disk).getSnapshot(), { enabled: false, records, error: null });
  await migrated.reset();
  assert.equal(disk.files.size, 0);
  assert.deepEqual(await open(disk).getSnapshot(), { enabled: false, records: [], error: null });
}

// 迁移失败保留旧文件并报告错误，下一次启动仍能完成迁移。
{
  const disk = storage();
  const legacyFile = `${disk.api.cacheDirectory}ai-http-diagnostics/exchanges.json`;
  disk.files.set(legacyFile, JSON.stringify({ version: 1, enabled: true, records: [exchange('legacy')] }));
  disk.fail('move', '迁移被拒绝');
  const failed = await open(disk).getSnapshot();
  assert.equal(failed.enabled, false);
  assert.match(failed.error, /读取失败.*迁移被拒绝/);
  assert.equal(disk.files.has(legacyFile), true);
  assert.equal((await open(disk).getSnapshot()).records[0].id, 'legacy');
}

// 未初始化时直接恢复出厂，也必须删除旧缓存，不能在下次启动重新迁入。
{
  const disk = storage();
  const legacyFile = `${disk.api.cacheDirectory}ai-http-diagnostics/exchanges.json`;
  disk.files.set(legacyFile, JSON.stringify({ version: 1, enabled: true, records: [exchange('legacy')] }));
  await open(disk).reset();
  assert.equal(disk.files.size, 0);
  assert.deepEqual(await open(disk).getSnapshot(), { enabled: false, records: [], error: null });
}

// 正文不截断；并发完成串行提交，保留最近十份完整往返，重启后保持顺序和全文。
{
  const disk = storage();
  const store = open(disk);
  await store.setEnabled(true);
  const token = await store.beginCapture();
  const fullBody = '完整正文📦'.repeat(400_000);
  await Promise.all(Array.from({ length: 13 }, (_, id) => store.record(exchange(id, {
    transport: id % 2 ? 'stream' : 'complete', responseBody: id === 12 ? fullBody : `body-${id}`,
  }), '', token)));
  const snapshot = await store.getSnapshot();
  assert.deepEqual(snapshot.records.map((record) => record.id), ['12', '11', '10', '9', '8', '7', '6', '5', '4', '3']);
  assert.equal(snapshot.records[0].responseBody, fullBody);
  assert.deepEqual(await open(disk).getSnapshot(), snapshot);
  snapshot.records[0].responseBody = '消费者修改';
  snapshot.records.pop();
  assert.equal((await store.getSnapshot()).records[0].responseBody, fullBody);
  assert.equal((await store.getSnapshot()).records.length, 10);
}

// URL 用户信息、编码后的凭据查询名、API key 原文和额外 headers 均不会落盘。
{
  const disk = storage();
  const store = open(disk);
  await store.setEnabled(true);
  const key = 'sk-secret-123';
  await store.record(exchange(1, {
    url: 'https://alice:password@provider.example/v1/chat?api%5Fkey=query-secret&access_token=other-secret&access_token=third-secret&region=cn%2F1#token=fragment-secret',
    model: `model-${key}`, requestBody: `{"secret":"${key}","text":"完整正文"}`,
    responseBody: `data: ${key}\n\ndata: [DONE]\n`, error: `HTTP failed: ${key}`,
    headers: { Authorization: 'Bearer extra-header-secret' },
  }), key);
  const snapshot = await store.getSnapshot();
  const saved = snapshot.records[0];
  assert.equal(saved.url, 'https://provider.example/v1/chat?api%5Fkey=%5BREDACTED%5D&access_token=%5BREDACTED%5D&access_token=%5BREDACTED%5D&region=cn%2F1');
  assert.equal(saved.requestBody, '{"secret":"[REDACTED]","text":"完整正文"}');
  assert.equal(saved.responseBody, 'data: [REDACTED]\n\ndata: [DONE]\n');
  assert.equal(saved.error, 'HTTP failed: [REDACTED]');
  for (const persisted of disk.writes) {
    for (const secret of [key, 'alice', 'password@', 'query-secret', 'other-secret', 'third-secret', 'fragment-secret', 'extra-header-secret']) {
      assert.ok(!persisted.includes(secret), `磁盘写入不得包含 ${secret}`);
    }
  }
  await store.record(exchange(2, { url: 'not a URL', requestBody: '无 key 正文' }), '');
  assert.equal((await store.getSnapshot()).records[0].requestBody, '无 key 正文');
  assert.equal((await store.getSnapshot()).records[0].url, '[无效 URL]');
  assert.deepEqual(await open(disk).getSnapshot(), await store.getSnapshot());
}

// 写入和原子替换失败不伪装保存成功；旧文件可恢复，临时正文清理，后续操作继续工作。
for (const action of ['write', 'move']) {
  const disk = storage();
  const store = open(disk);
  await store.setEnabled(true);
  await store.record(exchange('old'));
  disk.fail(action, '磁盘写入失败');
  await store.record(exchange('new'));
  const snapshot = await store.getSnapshot();
  assert.match(snapshot.error, /保存失败.*磁盘写入失败/);
  assert.deepEqual(snapshot.records.map((record) => record.id), ['old']);
  assert.equal(disk.files.size, 1);
  assert.deepEqual((await open(disk).getSnapshot()).records.map((record) => record.id), ['old']);
  await store.record(exchange('next'));
  assert.equal((await store.getSnapshot()).error, null);
}

// 清空失败应向用户报错并保留可查看的旧记录；关闭失败也不会继续接受捕获。
{
  const disk = storage();
  const store = open(disk);
  await store.setEnabled(true);
  await store.record(exchange('old'));
  disk.fail('write', '清空写入失败');
  await assert.rejects(store.clear(), /清空写入失败/);
  assert.match((await store.getSnapshot()).error, /清空失败/);
  assert.equal((await store.getSnapshot()).records.length, 1);
  disk.fail('write', '设置写入被拒绝');
  await assert.rejects(store.setEnabled(false), /设置写入被拒绝/);
  assert.equal(await store.beginCapture(), null);
  assert.match((await store.getSnapshot()).error, /关闭失败.*设置写入被拒绝/);
  await store.setEnabled(false);
  assert.deepEqual((await open(disk).getSnapshot()).records.map(record => record.id), ['old']);
  disk.fail('delete', '删除被拒绝');
  await assert.rejects(store.reset(), /删除被拒绝/);
  assert.match((await store.getSnapshot()).error, /重置失败.*删除被拒绝/);
  await store.reset();
  assert.equal(disk.files.size, 0);
  assert.deepEqual(await open(disk).getSnapshot(), { enabled: false, records: [], error: null });
}

// 清空、关闭和重置会废弃在途 token；迟到的捕获不能跨过这些边界写回。
for (const mutation of ['clear', 'disable', 'reset']) {
  const disk = storage();
  const store = open(disk);
  await store.setEnabled(true);
  const token = await store.beginCapture();
  const hold = disk.hold('write');
  const recording = store.record(exchange('writing'), undefined, token);
  await hold.entered;
  const pending = mutation === 'clear' ? store.clear() : mutation === 'reset' ? store.reset() : store.setEnabled(false);
  const late = store.record(exchange('late'), undefined, token);
  hold.release();
  await Promise.all([recording, pending, late]);
  const retained = mutation === 'disable' ? ['writing'] : [];
  assert.deepEqual((await store.getSnapshot()).records.map(record => record.id), retained);
  assert.deepEqual((await open(disk).getSnapshot()).records.map(record => record.id), retained);
  if (mutation !== 'clear') await store.setEnabled(true);
  await store.record(exchange('after-reenable'), undefined, token);
  assert.deepEqual((await store.getSnapshot()).records.map(record => record.id), retained);
  const freshToken = await store.beginCapture();
  assert.notEqual(freshToken, token);
  await store.record(exchange('fresh'), undefined, freshToken);
  assert.deepEqual((await store.getSnapshot()).records.map((record) => record.id), ['fresh', ...retained]);
}

// summary（含 06D 预留可选字段）白名单持久化、字符串脱敏、深拷贝快照与重开恢复；旧无 summary 记录兼容。
{
  const disk = storage();
  const store = open(disk);
  await store.setEnabled(true);
  const key = 'sk-summary-redact-key';
  const summary = summaryModule.buildHttpDiagnosticSummary({
    scope: 'chat', transport: 'complete',
    requestBody: JSON.stringify({ model: 'm', messages: [], temperature: 0 }),
    responseBody: JSON.stringify({ id: `msg-${key}`, choices: [{ finish_reason: `stop-${key}`, message: { content: '' } }] }),
    status: 200, startedAt: '2026-12-24T01:00:00.000Z', completedAt: '2026-12-24T01:00:00.500Z', apiKey: key,
  });
  summary.providerErrorCode = `code-${key}`;
  summary.correlation = { runId: `run-${key}`, stepIndex: 2, extra: key };
  summary.protocolRejection = { reason: `reject-${key}` };
  const dirty = { ...summary, headers: key, extraTop: key };
  await store.record(exchange('with-summary', { summary: dirty }), key);
  const snapshot = await store.getSnapshot();
  const savedSummary = snapshot.records[0].summary;
  assert.equal(summaryModule.isAIHttpDiagnosticSummary(savedSummary), true);
  assert.equal(savedSummary.providerErrorCode, 'code-[REDACTED]');
  assert.equal(savedSummary.response.providerMessageId, 'msg-[REDACTED]');
  assert.equal(savedSummary.response.finishReason.value, 'stop-[REDACTED]');
  assert.deepEqual(savedSummary.correlation, { runId: 'run-[REDACTED]', stepIndex: 2 });
  assert.deepEqual(savedSummary.protocolRejection, { reason: 'reject-[REDACTED]' });
  assert.deepEqual(savedSummary.request.temperature, { state: 'value', value: 0 });
  assert.equal(Object.hasOwn(savedSummary, 'extraTop'), false);
  assert.equal(Object.hasOwn(savedSummary, 'headers'), false);
  assert.ok(!JSON.stringify(savedSummary).includes(key), 'summary 字符串字段必须脱敏 apiKey');
  assert.ok([...disk.files.values()].every(text => !text.includes(key)), '落盘文件不含 apiKey');

  // 快照深拷贝 summary：调用方改嵌套字段不污染存储内部状态。
  snapshot.records[0].summary.response.providerMessageId = '外部篡改';
  snapshot.records[0].summary.correlation.stepIndex = 99;
  snapshot.records[0].summary.request.temperature.value = 777;
  const again = await store.getSnapshot();
  assert.equal(again.records[0].summary.response.providerMessageId, 'msg-[REDACTED]');
  assert.equal(again.records[0].summary.correlation.stepIndex, 2);
  assert.deepEqual(again.records[0].summary.request.temperature, { state: 'value', value: 0 });

  const reopened = await open(disk).getSnapshot();
  assert.deepEqual(reopened.records[0].summary, again.records[0].summary, '重开后 summary 不被白名单剥掉');

  // 旧格式无 summary（含历史占位正文）无痛读取；额外字段仍清洗。
  await store.record(exchange('legacy-placeholder', {
    requestBody: '本轮含私有上下文，已省略原文。', responseBody: '本轮含私有上下文，已省略原文。',
    headers: { Authorization: 'extra-secret' },
  }), key);
  const withLegacy = await open(disk).getSnapshot();
  assert.equal(Object.hasOwn(withLegacy.records[0], 'summary'), false);
  assert.equal(withLegacy.records[0].requestBody, '本轮含私有上下文，已省略原文。');
  assert.equal(Object.hasOwn(withLegacy.records[0], 'headers'), false);

  // 落盘文件携带畸形 summary 属于文件格式无效，按读取失败保护并允许清空恢复。
  const file = `${disk.api.documentDirectory}ai-http-diagnostics/exchanges.json`;
  disk.files.set(file, JSON.stringify({ version: 1, enabled: true, records: [
    exchange('bad-summary', { summary: { summaryVersion: 1, scope: 'chat' } }),
  ] }));
  const badLoaded = await open(disk).getSnapshot();
  assert.equal(badLoaded.enabled, false);
  assert.match(badLoaded.error, /读取失败/);
  assert.equal(summaryModule.isAIHttpDiagnosticSummary({ ...summary, correlation: { stepIndex: 0 } }), false);
  assert.equal(summaryModule.isAIHttpDiagnosticSummary({ ...summary, scope: 'video' }), false);

  // 非法 token 值退为 not_collected 后 summary 仍通过边界校验，落盘重开整份保留不被丢弃。
  const tokenSummary = summaryModule.buildHttpDiagnosticSummary({
    scope: 'chat', transport: 'complete', requestBody: '{"model":"m","messages":[]}',
    responseBody: JSON.stringify({ id: 'msg-invalid-usage', usage: { prompt_tokens: -1, completion_tokens: 1.5, total_tokens: 9 },
      choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }),
    status: 200, startedAt: '2026-12-24T02:00:00.000Z', completedAt: '2026-12-24T02:00:00.100Z',
  });
  assert.equal(summaryModule.isAIHttpDiagnosticSummary(tokenSummary), true);
  await store.record(exchange('invalid-usage-summary', { summary: tokenSummary }));
  const afterDiskReload = await open(disk).getSnapshot();
  assert.deepEqual(afterDiskReload.records.find(record => record.id === 'invalid-usage-summary')?.summary, tokenSummary);
}

// App 备份与回滚快照均排除诊断；旧包带诊断字段（含畸形/超10条/未来版本）一律忽略且不改动本机状态与在途 generation。
{
  const disk = storage();
  const store = open(disk);
  const localMarker = 'SYNTH_DIAG_LOCAL_ONLY_9f3c';
  let coverFiles = [];
  let coversExist = true;
  function gatewayFor() {
    const { ApplicationBackupSourceGateway } = load('src/features/backup/infrastructure/ApplicationBackupSourceGateway.ts', {
      '@platform/persistence': {},
      // 故意不提供 @platform/ai mock：网关若再导入诊断单例，装载器会直接报未声明依赖。
      '@platform/device': { getPersistentMediaRootUri: () => 'file:///source/persistent-media/' },
      '@platform/device/DeviceMediaService': {
        PERSISTENT_IMAGE_CATEGORY: { chatCodeCover: 'chatCodeCover' }, getPersistentImageCategoryPrefix: () => 'covers/chat-code/',
        getPersistentImageInfoInRoot: async (root, key) => ({
          exists: !key.startsWith('covers/chat-code/') || (coversExist && root !== 'file:///cover-missing/'),
          isDirectory: false, size: 1,
        }),
      }, '@features/media': {},
      '@shared/theme': {
        loadStoredThemeBackupState: async () => ({}), parseStoredThemeBackupState: state => state,
        restoreStoredThemeBackupState: async () => {},
      },
      '../../../../modules/ravencat-floating-layer': {
        getBubbleSkinBackupSource: async () => ({ settingsJson: '{}', rootUri: 'file:///skins/' }),
        validateBubbleSkinBackupSettings: async () => {}, restoreBubbleSkinBackupSettings: async () => {},
      },
      './stableSettingsBackupState': load('src/features/backup/infrastructure/stableSettingsBackupState.ts'),
    });
    const credentials = { export: async () => [], validate: async () => {}, restore: async () => {} };
    return new ApplicationBackupSourceGateway({ readMediaInventory: async () => [], readChatCodeCoverFiles: async () => coverFiles.slice(), searchCredentials: credentials, mcpCredentials: credentials });
  }

  // 未开启诊断时导出备份也不触碰诊断存储、不创建目录文件。
  const freshDisk = storage();
  const freshGateway = gatewayFor();
  assert.equal(freshDisk.files.size, 0);
  await freshGateway.exportStableSettingsJson();

  await store.setEnabled(true);
  for (let id = 0; id < 9; id++) await store.record(exchange(id));
  const summary = summaryModule.buildHttpDiagnosticSummary({
    scope: 'chat', transport: 'complete', requestBody: '{"model":"m"}', responseBody: '{}', status: 200,
    startedAt: '2026-12-24T01:00:00.000Z', completedAt: '2026-12-24T01:00:01.000Z',
  });
  await store.record(exchange('local-full', {
    requestBody: `${localMarker}${'完整提示词📦'.repeat(50_000)}`, summary,
  }));
  const source = gatewayFor();
  const { stableSettingsJson } = await source.readNonDatabaseSources('file:///snapshot.db');
  const incoming = JSON.parse(stableSettingsJson);
  assert.equal(Object.hasOwn(incoming, 'aiHttpDiagnostics'), false);
  assert.ok(!stableSettingsJson.includes(localMarker), '对外稳定设置不含诊断独有标记');
  const rollbackJson = await source.exportStableSettingsJson();
  assert.equal(Object.hasOwn(JSON.parse(rollbackJson), 'aiHttpDiagnostics'), false);
  assert.ok(!rollbackJson.includes(localMarker), '内部回滚设置快照同样不含诊断');

  // 作品封面预检原有行为不受影响。
  const target = gatewayFor();
  const validate = json => target.validateStableSettingsJson(json, 'file:///skins/', 'file:///media/', 'file:///snapshot.db');
  await validate(stableSettingsJson);
  coverFiles = ['version-one_1.jpg'];
  await source.readNonDatabaseSources('file:///snapshot.db');
  coversExist = false;
  await assert.rejects(source.readNonDatabaseSources('file:///snapshot.db'), /作品封面缺失/, 'create 侧封面文件缺失时拒绝产出备份');
  coversExist = true;
  await validate(stableSettingsJson);
  await assert.rejects(target.validateStableSettingsJson(stableSettingsJson, 'file:///skins/', 'file:///cover-missing/', 'file:///snapshot.db'),
    /作品封面缺失/, 'restore preflight 拒绝封面缺失的备份');
  coverFiles = [];

  const legacyVariants = [
    { version: 1, enabled: false, records: [exchange('from-old-package')] },
    null,
    'broken-string',
    { version: 2, enabled: true, records: [] },
    { version: 1, enabled: true, records: Array(11).fill(exchange('too-many')) },
    { records: [{}], enabled: 'yes' },
  ];
  for (let index = 0; index < legacyVariants.length; index++) {
    const json = JSON.stringify({ ...incoming, aiHttpDiagnostics: legacyVariants[index] });
    await validate(json);
    const before = await store.getSnapshot();
    const inflightToken = await store.beginCapture();
    assert.notEqual(inflightToken, null);
    await target.restoreStableSettingsJson(json);
    const after = await store.getSnapshot();
    assert.equal(after.enabled, true, '恢复不覆盖本机诊断开关');
    assert.deepEqual(after.records, before.records, '恢复不替换或清空本机诊断记录');
    // 恢复前已发放的在途 token 继续有效，证明恢复没有 bump 诊断 generation。
    await store.record(exchange(`inflight-after-${index}`), undefined, inflightToken);
    assert.equal((await store.getSnapshot()).records[0].id, `inflight-after-${index}`);
  }

  // 完整恢复失败与内部回滚流程也不触碰本机诊断；回滚 JSON 同样无诊断字段。
  const rollbackSnapshot = await target.exportStableSettingsJson();
  let action = { kind: 'apply_settings', stableSettingsJson: JSON.stringify({ ...incoming,
    aiHttpDiagnostics: { version: 1, enabled: true, records: [exchange('incoming-diag')] } }) };
  const beforeRollbackFlow = await store.getSnapshot();
  const tokenAcrossRestore = await store.beginCapture();
  const { runPendingBackupRestoreCompletion } = load('src/host/composition/runPendingBackupRestoreCompletion.ts');
  await assert.rejects(runPendingBackupRestoreCompletion({
    consumeRestoreFailure: async () => null, readPendingRestoreAction: async () => action,
    initializeDatabase: async () => {}, closeDatabaseForRollback: async () => {},
    restoreStableSettings: json => target.restoreStableSettingsJson(json),
    commitActivatedRestore: async () => {
      const mid = await store.getSnapshot();
      assert.deepEqual(mid.records, beforeRollbackFlow.records, '应用 incoming 设置时本机诊断从未被替换');
      assert.equal(mid.enabled, true);
      throw new Error('模拟提交失败');
    },
    rollbackActivatedRestore: async failureMessage => {
      action = { kind: 'restore_rollback_settings', stableSettingsJson: rollbackSnapshot, failureMessage };
    },
    completeRolledBackRestore: async () => {}, collectRestoreGarbage: async () => {},
  }), /原数据已回滚.*模拟提交失败/);
  const afterRollbackFlow = await store.getSnapshot();
  assert.deepEqual(afterRollbackFlow.records, beforeRollbackFlow.records, '回滚后不混入旧包诊断也不丢本机记录');
  await store.record(exchange('inflight-after-rollback'), undefined, tokenAcrossRestore);
  assert.equal((await store.getSnapshot()).records[0].id, 'inflight-after-rollback');

  // 本机诊断文件损坏/存储报错不再阻塞 App 备份导出与回滚设置快照。
  const brokenDisk = storage();
  const brokenOwner = open(brokenDisk);
  await brokenOwner.setEnabled(true);
  await brokenOwner.record(exchange('x'));
  const brokenFile = [...brokenDisk.files.keys()][0];
  brokenDisk.files.set(brokenFile, '{broken');
  const brokenStore = open(brokenDisk);
  assert.ok((await brokenStore.getSnapshot()).error, '损坏文件读取错误在诊断存储内暴露');
  const brokenGateway = gatewayFor();
  // 网关不消费诊断，因此即使传入的存储不可用也完全不影响导出。
  const brokenExport = JSON.parse(await brokenGateway.exportStableSettingsJson());
  assert.equal(Object.hasOwn(brokenExport, 'aiHttpDiagnostics'), false);
  await brokenGateway.readNonDatabaseSources('file:///snapshot.db');
}

// 开始恢复时发生清空，不得给已经越过用户清空边界的请求发放旧 token。
{
  const disk = storage();
  const first = open(disk);
  await first.setEnabled(true);
  await first.record(exchange('old'));
  const store = open(disk);
  const hold = disk.hold('read');
  const capture = store.beginCapture();
  await hold.entered;
  const clearing = store.clear();
  hold.release();
  assert.equal(await capture, null);
  await clearing;
  assert.deepEqual((await open(disk).getSnapshot()).records, []);
}

// 文件是信任边界；损坏/读取失败/目录不可用时默认停止捕获，明确暴露错误并允许用户清理。
for (const mode of ['corrupt', 'shape', 'read', 'unavailable']) {
  const disk = storage();
  const first = open(disk);
  await first.setEnabled(true);
  await first.record(exchange('old'));
  const file = [...disk.files.keys()][0];
  if (mode === 'corrupt') disk.files.set(file, '{broken');
  if (mode === 'shape') disk.files.set(file, JSON.stringify({ version: 1, enabled: true, records: [{}] }));
  if (mode === 'read') disk.fail('read', '读取被拒绝');
  if (mode === 'unavailable') disk.api.documentDirectory = null;
  const store = open(disk);
  assert.equal(await store.beginCapture(), null);
  const snapshot = await store.getSnapshot();
  assert.equal(snapshot.enabled, false);
  assert.deepEqual(snapshot.records, []);
  assert.match(snapshot.error, /读取失败/);
  if (mode === 'unavailable') {
    await assert.rejects(store.setEnabled(true), /持久存储目录不可用/);
    assert.match((await store.getSnapshot()).error, /开启失败/);
  } else {
    await store.clear();
    assert.deepEqual(await open(disk).getSnapshot(), { enabled: false, records: [], error: null });
    assert.equal((await store.getSnapshot()).error, null);
  }
}

// 页面订阅读取已提交的状态；存储错误也通知，取消订阅后不再回调。
{
  const disk = storage();
  const store = open(disk);
  const observations = [];
  const reads = [];
  const unsubscribe = store.subscribe(() => {
    reads.push(store.getSnapshot().then((snapshot) => { observations.push(snapshot); }));
  });
  const flush = async () => { await Promise.all(reads.splice(0)); };
  await store.setEnabled(true);
  await flush();
  assert.equal(observations.at(-1).enabled, true);
  await store.record(exchange('first'));
  await flush();
  assert.equal(observations.at(-1).records[0].id, 'first');
  disk.fail('write', '空间不足');
  await store.record(exchange('lost'));
  await flush();
  assert.match(observations.at(-1).error, /保存失败.*空间不足/);
  await store.clear();
  await flush();
  assert.deepEqual(observations.at(-1).records, []);
  assert.equal(observations.at(-1).error, null);
  const count = observations.length;
  unsubscribe();
  await store.setEnabled(false);
  assert.equal(observations.length, count);
}

// 可选协议问题独立于 HTTP/模型失败保存；重开后保留位置，同时沿用凭据脱敏。
{
  const disk = storage(), store = open(disk), key = 'fixture-private-key';
  await store.setEnabled(true);
  const protocolIssues = [{ code: 'invalid_detail_field', path: `reasoning_details[0].${key}`, frame: 2 }];
  const responseBody = '{"content":"VALID_ANSWER","reasoning_details":{}}';
  await store.record(exchange('optional', { status: 200, error: null, responseBody, protocolIssues }), key);
  const record = (await open(disk).getSnapshot()).records[0];
  assert.equal(record.error, null, '容错成功不能记录成整次 HTTP 失败');
  assert.equal(record.responseBody, responseBody);
  assert.deepEqual(record.protocolIssues, [{ code: 'invalid_detail_field', path: 'reasoning_details[0].[REDACTED]', frame: 2 }]);
  assert.equal([...disk.files.values()].some(value => value.includes(key)), false);
}

// 06D：correlation 构建校验、apiKey 脱敏与 catch 兜底同样携带关联键。
{
  const base = {
    scope: 'chat', transport: 'complete', requestBody: '{"model":"m","messages":[]}',
    responseBody: '{"choices":[{"finish_reason":"stop","message":{"content":"ok"}}]}',
    status: 200, startedAt: '2026-12-25T01:00:00.000Z', completedAt: '2026-12-25T01:00:01.000Z',
  };
  const key = 'sk-correlation-key';
  const redacted = summaryModule.buildHttpDiagnosticSummary({
    ...base, apiKey: key, correlation: { runId: `run-${key}-a`, stepIndex: 3 },
  });
  assert.deepEqual(redacted.correlation, { runId: 'run-[REDACTED]-a', stepIndex: 3 });
  assert.equal(summaryModule.isAIHttpDiagnosticSummary(redacted), true);
  for (const invalid of [{ runId: '', stepIndex: 1 }, { runId: 'r', stepIndex: 0 }, { runId: 'r', stepIndex: 1.5 }]) {
    assert.equal(Object.hasOwn(summaryModule.buildHttpDiagnosticSummary({ ...base, correlation: invalid }), 'correlation'), false);
  }
  assert.equal(Object.hasOwn(summaryModule.buildHttpDiagnosticSummary(base), 'correlation'), false);
  const fallback = summaryModule.buildHttpDiagnosticSummary({
    ...base, apiKey: key, correlation: { runId: `fb-${key}`, stepIndex: 4 },
    get startedAt() { throw new Error('强制进入摘要兜底'); },
  });
  assert.equal(fallback.durationMs, 0);
  assert.deepEqual(fallback.correlation, { runId: 'fb-[REDACTED]', stepIndex: 4 });
  assert.equal(summaryModule.isAIHttpDiagnosticSummary(fallback), true);
}

function correlatedExchange(id, runId, stepIndex, extraSummary = {}) {
  const summary = summaryModule.buildHttpDiagnosticSummary({
    scope: 'chat', transport: 'complete', requestBody: '{"model":"m","messages":[]}',
    responseBody: '{"choices":[{"finish_reason":"stop","message":{"content":"合成正文"}}]}',
    status: 200, startedAt: '2026-12-25T01:00:00.000Z', completedAt: '2026-12-25T01:00:01.000Z',
    correlation: runId === null ? undefined : { runId, stepIndex },
  });
  return exchange(id, { summary: { ...summary, ...extraSummary } });
}

// attachProtocolRejection：精确匹配、最新一条优先、持久重开、各种 no-op 边界与关闭后补齐。
{
  const disk = storage();
  const store = open(disk);
  // 诊断未开启：即使已有同名内存关联也不新建记录、不改开关。
  await store.attachProtocolRejection({ runId: 'off-run', stepIndex: 1, reason: 'empty_final_turn' });
  assert.deepEqual(await store.getSnapshot(), { enabled: false, records: [], error: null });
  assert.equal(disk.files.size, 0);

  await store.setEnabled(true);
  await store.record(correlatedExchange('s1-a', 'run-A', 1));
  await store.record(correlatedExchange('s2-a', 'run-A', 2));
  await store.record(correlatedExchange('s1-b', 'run-B', 1));
  // 同一 runId + stepIndex 再记录一条更新的交换，回填必须命中最新（最靠前）的一条。
  await store.record(correlatedExchange('s2-a-new', 'run-A', 2));
  await store.record(exchange('no-summary'));

  await store.attachProtocolRejection({ runId: 'run-A', stepIndex: 2, reason: 'tool_call_with_no_exposed_tools' });
  let snapshot = await store.getSnapshot();
  const byId = Object.fromEntries(snapshot.records.map(record => [record.id, record]));
  assert.deepEqual(byId['s2-a-new'].summary.protocolRejection, { reason: 'tool_call_with_no_exposed_tools' });
  assert.equal(byId['s2-a'].summary.protocolRejection, undefined, '同 runId+stepIndex 旧记录不被误改');
  assert.equal(byId['s1-a'].summary.protocolRejection, undefined, '同 runId 不同 stepIndex 不错配');
  assert.equal(byId['s1-b'].summary.protocolRejection, undefined, '不同 runId 同 stepIndex 不错配');
  assert.equal(byId['no-summary'].summary, undefined);
  assert.equal(snapshot.records.length, 5, '回填绝不新增记录');
  assert.equal(snapshot.error, null);
  assert.deepEqual(await open(disk).getSnapshot(), snapshot, '回填后重开持久化可见');

  // 无匹配 runId / stepIndex 直接 no-op，不写盘不通知变更。
  await store.attachProtocolRejection({ runId: 'run-A', stepIndex: 99, reason: 'empty_final_turn' });
  await store.attachProtocolRejection({ runId: 'missing-run', stepIndex: 1, reason: 'empty_final_turn' });
  assert.deepEqual(await open(disk).getSnapshot(), snapshot);

  // 超过 10 条淘汰最旧记录后，被淘汰的关联键也不能重新建出记录。
  for (let index = 0; index < 10; index++) await store.record(correlatedExchange(`extra-${index}`, `extra-run-${index}`, 1));
  assert.equal((await store.getSnapshot()).records.length, 10);
  await store.attachProtocolRejection({ runId: 'run-A', stepIndex: 2, reason: 'empty_final_turn' });
  assert.ok((await store.getSnapshot()).records.every(record => record.summary?.protocolRejection?.reason !== 'empty_final_turn'));

  // 用户关闭开关后允许补齐已存在记录，但仍绝不新建记录、不重新开启开关。
  await store.setEnabled(false);
  await store.attachProtocolRejection({ runId: 'extra-run-9', stepIndex: 1, reason: 'private_silence_truncated' });
  await store.attachProtocolRejection({ runId: 'extra-run-missing', stepIndex: 1, reason: 'private_silence_truncated' });
  snapshot = await store.getSnapshot();
  assert.equal(snapshot.enabled, false);
  assert.equal(snapshot.records.find(record => record.id === 'extra-9').summary.protocolRejection.reason, 'private_silence_truncated');
  assert.equal(snapshot.records.length, 10);
  assert.equal(await store.beginCapture(), null);

  // 磁盘写失败：不向调用方抛错、不污染内存记录、设置错误状态；下一次成功回填清空错误并通知。
  await store.setEnabled(true);
  let notifications = 0;
  const unsubscribe = store.subscribe(() => { notifications += 1; });
  disk.fail('write', '回填磁盘写入失败');
  await store.attachProtocolRejection({ runId: 'extra-run-8', stepIndex: 1, reason: 'empty_final_turn' });
  snapshot = await store.getSnapshot();
  assert.match(snapshot.error, /保存失败.*回填磁盘写入失败/);
  assert.equal(snapshot.records.find(record => record.id === 'extra-8').summary.protocolRejection, undefined);
  assert.ok(!JSON.stringify(await open(disk).getSnapshot()).includes('empty_final_turn'));
  await store.attachProtocolRejection({ runId: 'extra-run-8', stepIndex: 1, reason: 'group_silence_partial_marker' });
  snapshot = await store.getSnapshot();
  assert.equal(snapshot.error, null);
  assert.equal(snapshot.records.find(record => record.id === 'extra-8').summary.protocolRejection.reason, 'group_silence_partial_marker');
  assert.ok(notifications >= 2);
  unsubscribe();

  // clear 与 reset 之后均无匹配记录可回填，不重建目录或记录。
  await store.clear();
  await store.attachProtocolRejection({ runId: 'extra-run-8', stepIndex: 1, reason: 'empty_final_turn' });
  assert.deepEqual(await open(disk).getSnapshot(), { enabled: true, records: [], error: null });
  await store.record(correlatedExchange('before-reset', 'reset-run', 1));
  await store.reset();
  await store.attachProtocolRejection({ runId: 'reset-run', stepIndex: 1, reason: 'empty_final_turn' });
  assert.deepEqual(await open(disk).getSnapshot(), { enabled: false, records: [], error: null });
}

// 旧版 boolean 形式的 hasSignatureOrEncryptedDetail 仍可校验落盘，读取快照时归一化为三态字段。
{
  const disk = storage();
  const store = open(disk);
  await store.setEnabled(true);
  const legacy = summaryModule.buildHttpDiagnosticSummary({
    scope: 'chat', transport: 'complete', requestBody: '{"messages":[]}',
    responseBody: '{"choices":[{"finish_reason":"stop","message":{"content":"a"}}]}',
    status: 200, startedAt: '2026-12-25T01:00:00.000Z', completedAt: '2026-12-25T01:00:01.000Z',
  });
  legacy.response.hasSignatureOrEncryptedDetail = false;
  assert.equal(summaryModule.isAIHttpDiagnosticSummary(legacy), true);
  await store.record(exchange('legacy-sig-bool', { summary: legacy }));
  const loaded = (await store.getSnapshot()).records[0].summary;
  assert.deepEqual(loaded.response.hasSignatureOrEncryptedDetail, { state: 'value', value: false });
  assert.equal(summaryModule.isAIHttpDiagnosticSummary(loaded), true);
}

console.log('HTTP exchange diagnostics: 持久留存、十条淘汰、关闭保留、旧缓存迁移、summary 校验/脱敏/重开恢复、旧格式兼容、备份排除与旧包忽略、回滚不动诊断、凭据清洗、清空/关闭/重置竞态与协议拒收回填全部通过。');
