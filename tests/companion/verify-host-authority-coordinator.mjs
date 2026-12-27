import { repoRoot } from '../helpers/repo-root.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';


function loadTypeScriptModule(relativePath, mocks = {}) {
  const sourcePath = path.join(repoRoot, relativePath);
  const output = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: sourcePath,
    reportDiagnostics: true,
  });
  const errors = (output.diagnostics ?? []).filter(
    (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
  );
  assert.deepEqual(errors, [], `${relativePath} 无法编译`);

  const module = { exports: {} };
  const requireMock = (specifier) => {
    assert.ok(Object.hasOwn(mocks, specifier), `未声明的运行时依赖：${specifier}`);
    return mocks[specifier];
  };
  new Function('exports', 'require', 'module', output.outputText)(
    module.exports,
    requireMock,
    module,
  );
  return module.exports;
}

const abortSignalRuntime = loadTypeScriptModule(
  'src/shared/runtime/abortSignal.ts',
);

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const { HostAuthorityCoordinator } = loadTypeScriptModule(
  'src/features/assistants/application/HostAuthorityCoordinator.ts',
);

let currentHostAiId = 'host-a';
const coordinator = new HostAuthorityCoordinator({
  getCurrentHostAIId: async () => currentHostAiId,
});

assert.deepEqual(
  await coordinator.runAsCurrentHost('host-a', async () => 'done'),
  { status: 'authorized', value: 'done' },
);
currentHostAiId = 'host-b';
let staleActionExecuted = false;
assert.deepEqual(
  await coordinator.runAsCurrentHost('host-a', async () => {
    staleActionExecuted = true;
  }),
  { status: 'not_current_host' },
  '已撤销或替换的旧主理 AI 必须按执行时身份拒绝',
);
assert.equal(staleActionExecuted, false);
assert.equal(
  (await coordinator.runAsCurrentHost('host-b', async () => 'new-host')).status,
  'authorized',
  '新主理 AI 必须拥有执行时 authority',
);

const actionStarted = deferred();
const releaseAction = deferred();
const actionFirstOrder = [];
const actionFirst = coordinator.runAsCurrentHost('host-b', async () => {
  actionFirstOrder.push('action:start');
  actionStarted.resolve();
  await releaseAction.promise;
  actionFirstOrder.push('action:end');
});
await actionStarted.promise;
const mutationAfterAction = coordinator.runHostMutation(async () => {
  actionFirstOrder.push('mutation');
  currentHostAiId = null;
});
await Promise.resolve();
assert.deepEqual(actionFirstOrder, ['action:start']);
releaseAction.resolve();
await Promise.all([actionFirst, mutationAfterAction]);
assert.deepEqual(actionFirstOrder, ['action:start', 'action:end', 'mutation']);

currentHostAiId = 'host-a';
const mutationStarted = deferred();
const releaseMutation = deferred();
const mutationFirst = coordinator.runHostMutation(async () => {
  mutationStarted.resolve();
  await releaseMutation.promise;
  currentHostAiId = 'host-b';
});
await mutationStarted.promise;
const actionAfterMutation = coordinator.runAsCurrentHost('host-a', async () => {
  staleActionExecuted = true;
});
releaseMutation.resolve();
await mutationFirst;
assert.deepEqual(await actionAfterMutation, { status: 'not_current_host' });

let managedHostAiId = null;
let setHostCalls = 0;
let deleteCalls = 0;
const assistantUnavailableCalls = [];
let pendingRevoke = null;
const assistantManagement = loadTypeScriptModule(
  'src/features/assistants/AIAssistantManagement.ts',
  {
    '@platform/persistence': { databaseCoordinator: { transaction: (_meta, commit) => commit({}) } },
    '@shared/runtime/abortSignal': abortSignalRuntime,
    '@shared/errors/SettingChangeConflictError': {},
    './domain/ApplicationSettingsAccess': {},
    '@platform/device': {},
    '@features/media': {
      createMediaAssetWithReference: async () => {},
      collectChatSessionMediaAssetCandidates: async () => [],
      releaseMediaAssetCandidates: async () => {},
      MEDIA_ASSET_STORAGE_BACKEND: { persistentImage: 'persistent-image' },
    },
    './domain/HostRepository': {
      HostRelationshipError: class HostRelationshipError extends Error {},
    },
    './application/HostAuthorityCoordinator': { HostAuthorityCoordinator },
    './infrastructure/SQLiteAssistantRepository': {
      aiAssistantRepository: {
        getById: async (aiId) => ({
          id: aiId,
          isBlocked: false,
          isHostAI: managedHostAiId === aiId,
          model: 'chat-model',
        }),
        readHostAppointmentCandidate: async () => ({ model: 'chat-model', blocked_until: null }),
        listDirectSessionIds: async () => [],
        delete: async (aiId) => {
          deleteCalls += 1;
          if (managedHostAiId === aiId) managedHostAiId = null;
          // 删除事务同时给出本次删除带走的 media asset 引用候选（真实实现由级联范围决定）。
          return { deleted: true, mediaAssetCandidates: [] };
        },
      },
    },
    './infrastructure/SQLiteHostRepository': {
      aiHostRepository: {
        getCurrentHostAIId: async () => managedHostAiId,
        setHostAIInTransaction: async (_tx, aiId) => {
          setHostCalls += 1;
          managedHostAiId = aiId;
          return true;
        },
        revokeHostAI: async () => {
          pendingRevoke.started.resolve();
          await pendingRevoke.release.promise;
          managedHostAiId = null;
          return true;
        },
      },
    },
    './infrastructure/SQLiteAssistantRecycleBinRepository': {
      assistantRecycleBinRepository: {
        recycle: async (aiId, suspend) => {
          deleteCalls++;
          const wasHost = managedHostAiId === aiId;
          if (wasHost) managedHostAiId = null;
          return { wasHost, afterCommit: await suspend({}) };
        },
      },
    },
  },
);
assistantManagement.configureAssistantRuntime({
  recordRecycleLifecycleInTransaction: async () => () => {},
  suspendAssistantInTransaction: async () => async () => {},
  onHostRelationshipChanged: async () => {},
  ensureInitialSession: async () => ({ session: null }),
  onAssistantUnavailable: async (aiId) => {
    assistantUnavailableCalls.push(aiId);
  },
});

const laneOccupied = deferred();
const releaseLane = deferred();
const occupyingMutation = assistantManagement.runHostAuthorityMutation(async () => {
  laneOccupied.resolve();
  await releaseLane.promise;
});
await laneOccupied.promise;
const appointing = assistantManagement.appointHostAIAssistant('host-a');
await Promise.resolve();
assert.equal(setHostCalls, 0, '任命入口必须进入同一 authority lane');
releaseLane.resolve();
await Promise.all([occupyingMutation, appointing]);

pendingRevoke = { started: deferred(), release: deferred() };
const revoking = assistantManagement.revokeHostAIAssistant('host-a');
await pendingRevoke.started.promise;
const staleActionAfterRevoke = assistantManagement.runAsCurrentHostAuthority(
  'host-a',
  async () => 'unexpected',
);
pendingRevoke.release.resolve();
await revoking;
assert.deepEqual(await staleActionAfterRevoke, { status: 'not_current_host' });
assert.equal(assistantUnavailableCalls.length, 0, '主理撤销不触发日程所属身份清理');

managedHostAiId = 'host-delete';
const deleteActionStarted = deferred();
const releaseDeleteAction = deferred();
const actionBeforeDelete = assistantManagement.runAsCurrentHostAuthority(
  'host-delete',
  async () => {
    deleteActionStarted.resolve();
    await releaseDeleteAction.promise;
  },
);
await deleteActionStarted.promise;
const deletingCurrentHost = assistantManagement.deleteAIAssistant('host-delete');
await Promise.resolve();
assert.equal(deleteCalls, 0, '高权限动作结束前不得删除当前主理 AI');
releaseDeleteAction.resolve();
await Promise.all([actionBeforeDelete, deletingCurrentHost]);
assert.equal(deleteCalls, 1);
assert.deepEqual(assistantUnavailableCalls, ['host-delete'], '回收 AI 时必须清理其日程执行资格');
await assistantManagement.deleteAIAssistant('ordinary-delete');
assert.deepEqual(assistantUnavailableCalls, ['host-delete', 'ordinary-delete'], '普通 AI 回收使用同一生命周期');

const hostToolController = new AbortController();
const toolContext = {
  isHostAI: () => true,
  getAIId: () => 'host-a',
  getAgentId: () => 'host-agent-a',
  abortSignal: hostToolController.signal,
};
const targetAssistant = {
  id: 'target-ai',
  agentId: 'target-agent',
  name: '目标 AI',
  isHostAI: false,
};
let activeBlock = null;
let blockWrites = 0;
let unblockWrites = 0;
let lastBlockInput = null;
let abortAfterBlockStateRead = null;
const toolMocks = {
  '@shared/runtime/abortSignal': abortSignalRuntime,
  '../infrastructure/SQLiteAssistantRepository': {
    aiAssistantRepository: { getAll: async () => [targetAssistant] },
  },
  '../infrastructure/SQLiteHostRepository': {
    aiHostRepository: {
      cleanupExpiredBlocks: async () => true,
      isAIBlocked: async () => {
        const result = { isBlocked: activeBlock !== null, blockInfo: activeBlock };
        abortAfterBlockStateRead?.();
        return result;
      },
      blockAI: async (input) => {
        blockWrites += 1;
        lastBlockInput = input;
        activeBlock = { ...input, id: 'block-1' };
        return activeBlock;
      },
      unblockAI: async () => {
        unblockWrites += 1;
        activeBlock = null;
        return true;
      },
    },
  },
  '../AIAssistantManagement': {
    runAsCurrentHostAuthority: async (actorAiId, action) => (
      actorAiId === currentHostAiId
        ? { status: 'authorized', value: await action() }
        : { status: 'not_current_host' }
    ),
  },
};
const blockTool = loadTypeScriptModule(
  'src/features/assistants/aiTools/BlockAIAssistantTool.ts',
  toolMocks,
);
const unblockTool = loadTypeScriptModule(
  'src/features/assistants/aiTools/UnblockAIAssistantTool.ts',
  toolMocks,
);

currentHostAiId = 'host-b';
assert.equal((await blockTool.execute({
  targetAgentId: targetAssistant.agentId,
  durationMinutes: 10,
}, toolContext)).success, false);
assert.equal((await unblockTool.execute({
  targetAgentId: targetAssistant.agentId,
}, toolContext)).success, false);
assert.equal(blockWrites, 0);
assert.equal(unblockWrites, 0);

currentHostAiId = 'host-a';
const abortedBlockController = new AbortController();
abortAfterBlockStateRead = () => abortedBlockController.abort(new Error('block cancelled'));
await assert.rejects(
  () => blockTool.execute({
    targetAgentId: targetAssistant.agentId,
    durationMinutes: 10,
  }, { ...toolContext, abortSignal: abortedBlockController.signal }),
  /block cancelled/u,
  '读取状态后已 abort 的主理工具不得提交 block',
);
assert.equal(blockWrites, 0);
abortAfterBlockStateRead = null;

assert.equal((await blockTool.execute({
  targetAgentId: targetAssistant.agentId,
  durationMinutes: 10,
}, toolContext)).success, true);

const abortedUnblockController = new AbortController();
abortAfterBlockStateRead = () => abortedUnblockController.abort(new Error('unblock superseded'));
await assert.rejects(
  () => unblockTool.execute({
    targetAgentId: targetAssistant.agentId,
  }, { ...toolContext, abortSignal: abortedUnblockController.signal }),
  /unblock superseded/u,
  '读取状态后已 abort 的主理工具不得提交 unblock',
);
assert.equal(unblockWrites, 0);
assert.notEqual(activeBlock, null);
abortAfterBlockStateRead = null;

assert.equal((await unblockTool.execute({
  targetAgentId: targetAssistant.agentId,
}, toolContext)).success, true);
assert.equal(blockWrites, 1);
assert.equal(lastBlockInput.blockedByAIId, 'host-a', 'actor 必须来自可信 ToolContext');
assert.equal(unblockWrites, 1);

console.log('Host authority coordinator verification passed.');
