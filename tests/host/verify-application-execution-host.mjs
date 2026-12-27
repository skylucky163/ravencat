/** 常驻应用宿主分发与请求资源归还；不检查源码形状或内部 helper。 */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { loadTypeScriptModule } from '../helpers/load-typescript-module.mjs';

const completed = [];
const received = [];
let handler = async (kind, data, context) => { received.push({ kind, data, context }); };
let listener;
const pending = [];
const invoke = kind => (data, context) => handler(kind, data, context);
const owner = loadTypeScriptModule('src/host/runtime/ApplicationExecutionHost.ts', {
  '@platform/device': {
    completeApplicationExecution: async id => completed.push(id),
    subscribeApplicationExecutions: callback => { listener = callback; },
    connectApplicationExecutionHost: async () => {
      assert.ok(listener, '桥接握手前必须已经订阅请求，避免初始化夹缝丢失通知');
      pending.push({ id: 'bridge-ready', kind: 'conversation', data: {}, remainingMs: 60_000 });
      listener();
    },
    takeApplicationExecutions: async () => pending.splice(0),
  },
  '@features/companion': { runCompanionWake: invoke('companion') },
  '@features/companion/composition': { executeFloatingMessage: invoke('floating') },
  '@features/media/composition': { executeUserImageGeneration: (jobId, signal) => handler('image_generation', jobId, { signal }) },
  './ExecuteConversationTurns': { executeConversationTurns: invoke('conversation') },
  './ExecuteHostRelationshipReply': { executeHostRelationshipReply: invoke('relationship') },
  './ExecuteDirectBlockReaction': { executeDirectBlockReaction: invoke('direct_block') },
  './ExecuteMomentMention': { executeMomentMentionFromHost: invoke('moment_mention') },
  './ExecuteMailReply': { executeMailReplyFromHost: invoke('mail') },
  './ExecuteTogetherListeningDecline': { executeTogetherListeningDecline: invoke('together_decline') },
  './ExecuteCall': { executeCall: invoke('call') },
  '../notifications/CallNotificationAction': { executeCallNotificationAction: invoke('call_action') },
  '../notifications/TogetherListeningNotificationAction': { executeTogetherListeningNotificationAction: invoke('together_action') },
});
const kinds = ['conversation', 'relationship', 'companion', 'floating', 'call', 'call_action', 'together_action', 'together_decline', 'direct_block', 'mail', 'moment_mention'];
for (const kind of kinds) {
  await owner.executeApplicationRequest({ id: kind, kind, data: { identity: kind }, remainingMs: 60_000 });
  assert.equal(received.at(-1).kind, kind);
  assert.deepEqual(received.at(-1).data, { identity: kind });
}
assert.equal(completed.length, kinds.length);
const longing = { triggerKind: 'longing', ownerAIId: 'ai-1', source: 'work-manager' };
await owner.executeApplicationRequest({ id: 'longing', kind: 'companion', data: longing, remainingMs: 60_000 });
assert.equal(received.at(-1).kind, 'companion');
assert.deepEqual(received.at(-1).data, longing);
assert.equal(completed.at(-1), 'longing');
let release;
handler = async (_kind, _data, execution) => {
  assert.equal(execution.signal.aborted, false);
  await new Promise(resolve => { release = resolve; });
};
const running = owner.executeApplicationRequest({ id: 'waiting', kind: 'image_generation', data: { jobId: 'image' }, remainingMs: 60_000 });
await Promise.resolve();
assert.equal(completed.includes('waiting'), false, '图片处理尚未结束时请求仍由常驻宿主持有');
release(); await running;
assert.equal(completed.at(-1), 'waiting');
handler = async (_kind, _data, execution) => {
  assert.equal(execution.signal.aborted, true);
  assert.ok(execution.executionDeadlineAt <= performance.now());
};
await owner.executeApplicationRequest({ id: 'expired', kind: 'conversation', data: {}, remainingMs: 0 });
handler = async () => { throw new Error('model failed'); };
await assert.rejects(owner.executeApplicationRequest({ id: 'failed', kind: 'conversation', data: {}, remainingMs: 60_000 }), /model failed/);
assert.equal(completed.at(-1), 'failed', '失败只归还本次请求，不结束应用宿主');
handler = async (_kind, _data, execution) => {
  await new Promise(resolve => execution.signal.addEventListener('abort', resolve, { once: true }));
  assert.equal(execution.signal.aborted, true, '剩余预算耗尽必须传递业务取消');
};
await owner.executeApplicationRequest({ id: 'deadline', kind: 'image_generation', data: { jobId: 'image' }, remainingMs: 10 });
assert.equal(completed.at(-1), 'deadline');
handler = async (kind, data, context) => { received.push({ kind, data, context }); };
owner.configureApplicationExecutionHost();
await new Promise(resolve => setImmediate(resolve));
assert.equal(completed.filter(id => id === 'bridge-ready').length, 1, '握手时到达的请求只消费一次');

const activity = { id: 'invite-1', hostAiId: 'host-1', chatSessionId: 'private-1', initiator: 'ai', phase: 'declined_by_user' };
let currentHost = activity.hostAiId;
let group = false;
const dispatched = [];
const sharedTurns = [];
{
  const calls = [];
  const { executeDirectBlockReaction } = loadTypeScriptModule('src/host/runtime/ExecuteDirectBlockReaction.ts', {
    '@features/assistants': { getAIAssistantById: async id => ({ id, systemPrompt: '原单聊人设' }) },
    '@features/chat': { getCanonicalChatConversation: async () => ({ id: 'original' }) },
    '@features/chat/composition': {
      ...loadTypeScriptModule('src/features/chat/reply/domain/ConversationTurn.ts'),
      executeOptionalApplicationChatTurn: async input => calls.push(input),
    },
    '../composition/ensureHostDatabaseReady': { ensureHostDatabaseReady: async () => {} },
    './ConversationTurnCoordinator': {
      toHostChatReplyConfig: async assistant => assistant,
      getConversationTurnCoordinator: () => ({ runAutonomousFromHost: (sessionId, runId, _priority, run, signal) =>
        run({ run: { sessionId, runId }, signal }) }),
    },
  });
  mock.timers.enable({ apis: ['setTimeout'] });
  const abort = new AbortController();
  const request = () => executeDirectBlockReaction({ assistantId: 'ai', messageId: 18 },
    { signal: abort.signal, executionDeadlineAt: performance.now() + 60_000 });
  const work = request();
  mock.timers.tick(1999);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 0);
  mock.timers.tick(1);
  await work;
  assert.equal(calls[0].run.sessionId, 'original');
  assert.equal(calls[0].aiConfig.systemPrompt, '原单聊人设');
  assert.equal(calls[0].entityId, '18');
  const expired = request();
  abort.abort();
  await expired;
  assert.equal(calls.length, 1);
  mock.timers.reset();
}
let appointmentListener;
const authSnapshot = {};
let authorizedAtCommit = true;
const together = loadTypeScriptModule('src/host/runtime/ExecuteTogetherListeningDecline.ts', {
  '@features/assistants': {
    getAIAssistantById: async id => ({ id, isHostAI: id === currentHost, systemPrompt: '同一人设', enableTools: true }),
    subscribeHostAppointmentChanged: listener => {
      appointmentListener = listener;
      return () => { appointmentListener = undefined; };
    },
  },
  '@features/assistants/composition': {
    aiHostRepository: { readCurrentHostAIId: async tx => {
      assert.equal(tx, authSnapshot, '提交资格应在写入事务内判断');
      return currentHost;
    } },
  },
  '@features/chat': {
    getCanonicalChatConversation: async () => ({ id: 'private-1' }),
    getGroupChat: async () => group ? {} : null,
  },
  '@features/chat/composition': {
    executeOptionalApplicationChatTurn: async request => {
      sharedTurns.push(request);
      if (!authorizedAtCommit) {
        currentHost = 'new-host';
        appointmentListener();
      }
      assert.equal(await request.canCommit(authSnapshot), authorizedAtCommit);
    },
    isChatReplyRunCancellationError: () => false,
  },
  '@features/togetherListening': {
    getTogetherListeningActivityById: async id => id === activity.id ? activity : null,
    runPostUserDeclineFollowUp: async event => dispatched.push({ group: event.id }),
  },
  '@platform/device': { postApplicationExecution: async (kind, data) => { dispatched.push({ kind, data }); return true; } },
  '../composition/ensureHostDatabaseReady': { ensureHostDatabaseReady: async () => {} },
  './ConversationTurnCoordinator': {
    toHostChatReplyConfig: async assistant => assistant,
    getConversationTurnCoordinator: () => ({ runAutonomousFromHost: (sessionId, runId, _priority, run, signal) =>
      run({ run: { sessionId, runId }, signal }),
    }),
  },
});
await together.dispatchTogetherListeningDecline(activity);
assert.deepEqual(dispatched, [{ kind: 'together_decline', data: { activityId: activity.id } }]);
group = true;
await together.dispatchTogetherListeningDecline({ ...activity, chatSessionId: 'group-1' });
assert.deepEqual(dispatched.at(-1), { group: activity.id });
const lifetime = { signal: new AbortController().signal, executionDeadlineAt: performance.now() + 60_000 };
await together.executeTogetherListeningDecline({ activityId: activity.id }, lifetime);
assert.equal(sharedTurns.length, 1);
assert.deepEqual(sharedTurns[0].run, { sessionId: 'private-1', runId: 'together_decline:invite-1' });
assert.equal(sharedTurns[0].aiConfig.systemPrompt, '同一人设');
assert.equal(sharedTurns[0].aiConfig.enableTools, true);
assert.match(sharedTurns[0].eventText, /拒绝了你发出的一起听邀请/);
assert.equal(sharedTurns[0].entityId, activity.id);
assert.equal(appointmentListener, undefined);
authorizedAtCommit = false;
await together.executeTogetherListeningDecline({ activityId: activity.id }, lifetime);
assert.equal(sharedTurns.length, 2);
await together.executeTogetherListeningDecline({ activityId: activity.id }, lifetime);
assert.equal(sharedTurns.length, 2, '迟到请求不唤醒已经撤任的 AI');
assert.equal(appointmentListener, undefined);
console.log('应用宿主验证通过：业务入口、等待终态、预算与失败归还。');
