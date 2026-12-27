import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { bootstrapSqlite, createSqliteExecutor } from '../helpers/sqlite-bootstrap-fixture.mjs';
import { loadTypeScriptModule } from '../helpers/load-typescript-module.mjs';

const db = new DatabaseSync(':memory:');
const tx = createSqliteExecutor(db);
await bootstrapSqlite(tx);
tx.withExclusiveTransactionAsync = async action => {
  db.exec('BEGIN IMMEDIATE');
  try { const value = await action(tx); db.exec('COMMIT'); return value; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
};
const load = (file, mocks) => loadTypeScriptModule('src/features/companion/' + file + '.ts', mocks);
const domain = load('domain/Longing');
const timing = load('domain/AIScheduleTiming');
const schedule = load('domain/AISchedule', { './AIScheduleTiming': timing });
const wait = load('infrastructure/AIScheduleTimingPersistence', {
  '../domain/AISchedule': schedule, '../domain/AIScheduleTiming': timing,
});
const { recordLongingContact } = load('infrastructure/LongingContactPersistence');
const { longingRepository: repo } = load('infrastructure/SQLiteLongingRepository', {
  '@platform/persistence': { databaseCoordinator: { openTaskExecutor: () => tx } },
  '../domain/Longing': domain, '../domain/AISchedule': schedule, './AIScheduleTimingPersistence': wait,
});
const { SQLiteAIScheduleRepository } = load('infrastructure/SQLiteAIScheduleRepository', {
  '@platform/persistence': { databaseCoordinator: { openTaskExecutor: () => tx } },
  '../domain/AISchedule': schedule, './AIScheduleTimingPersistence': wait, './LongingContactPersistence': { recordLongingContact },
});
const schedules = new SQLiteAIScheduleRepository();
const { MINUTE, CONTACT_COOLDOWN_MS, MIN_ACTION_INTERVAL_MS, scoreLonging, emptySocial } = domain;
const HOUR = 60 * MINUTE;
const start = Date.parse('2026-12-14T00:00:00Z');
const at = ms => new Date(ms).toISOString();
db.exec(`PRAGMA foreign_keys=ON;
  INSERT INTO ai_assistants(id,agent_id,name,model,created_at,updated_at) VALUES ('a','actor','甲','m','2026-12-01','2026-12-01');
  INSERT INTO sessions(id,ai_assistant_id,name,created_at,updated_at) VALUES ('s','a','单聊','2026-12-01','2026-12-01');
  INSERT OR REPLACE INTO raven_cat_companion_state(id,desired_enabled,activation_status,created_at,updated_at)
    VALUES ('default',0,'disabled','2026-12-01','2026-12-01');
  INSERT OR REPLACE INTO raven_cat_contact_settings(id,follow_up_enabled,created_at,updated_at) VALUES('default',1,'2026-12-01','2026-12-01');`);
const read = () => repo.state('a', 's', start);
assert.deepEqual(await repo.settings(), { enabled: false, naturalMinutes: 1440 });
for (const invalid of [4, 1441, 1.5]) {
  assert.throws(() => repo.updateSettings({ naturalMinutes: invalid }, start), /自然积满时间/u);
}
assert.throws(() => repo.configure('a', { naturalMinutes: 4 }, start), /自然积满时间/u);
await repo.updateSettings({ enabled: true }, start);
const initial = await read();
assert.deepEqual(initial.settings, { enabled: true, naturalMinutes: 1440 });
const day = start + 24 * HOUR;
assert.equal(scoreLonging(initial, emptySocial, day - 1).ready, false);
assert.equal(scoreLonging(initial, emptySocial, day).ready, true);
await recordLongingContact(tx, 's', at(day));
assert.equal(await repo.claim(initial, scoreLonging(initial, emptySocial, day), 'race', at(day)), 'eligibility_changed');
await repo.edit('a', prefs => {
  prefs.items = Array.from({ length: 6 }, (_, id) => ({ id: String(id), text: '期待' + id }));
}, day);
const state = await read();
assert.equal(scoreLonging(state, emptySocial, day + CONTACT_COOLDOWN_MS).time, 0);
assert.equal(scoreLonging(state, emptySocial, day + CONTACT_COOLDOWN_MS).score, 70);
const due = day + 8 * HOUR;
const social = { moment: { id: 'p', seq: 8 }, mailId: 17, posts: 1, letters: 1 };
const score = scoreLonging(state, social, due);
const span = 24 * HOUR - CONTACT_COOLDOWN_MS;
assert.equal(domain.earliestLonging(state), day + CONTACT_COOLDOWN_MS + Math.ceil(span * 0.3));
const dated = { ...state, preferences: { ...state.preferences, items: [{ id: 'd', text: '面试', date: at(due), leadHours: 4 }] } };
assert.equal(scoreLonging(dated, emptySocial, due - 2 * HOUR).extra, 15);
assert.equal(scoreLonging(dated, emptySocial, due).extra, 30);
assert.equal(scoreLonging(dated, emptySocial, due + 4 * HOUR).extra, 0);

// 自然积满时间 5、20、60、1440 分钟；交流冷静期包含在内；牵挂按剩余比例提前唤醒。
const naturalState = (naturalMinutes, contactAt, startMs, extra = {}) => ({
  aiId: 'x', sessionId: 's', revision: 0,
  settings: { enabled: true, naturalMinutes },
  preferences: {
    naturalMinutes: null, items: [], weights: { moment: 10, mail: 10, expectation: 15, date: 30 }, ...extra,
  },
  start: startMs, contact: contactAt, momentSeq: 0, mailId: 0, lastActionAt: 0, running: false,
});
for (const minutes of [5, 20, 60, 1440]) {
  const t0 = Date.parse('2026-12-15T00:00:00Z');
  const period = minutes * MINUTE;
  const withoutContact = naturalState(minutes, 0, t0);
  assert.equal(scoreLonging(withoutContact, emptySocial, t0 + period - 1).ready, false, `${minutes} 分钟未满`);
  assert.equal(scoreLonging(withoutContact, emptySocial, t0 + period).ready, true, `${minutes} 分钟自然积满`);
  const withContact = naturalState(minutes, t0, t0 - 1000);
  assert.equal(scoreLonging(withContact, emptySocial, t0 + CONTACT_COOLDOWN_MS).time, 0, '冷静期内时间分数为 0');
  assert.ok(scoreLonging(withContact, emptySocial, t0 + CONTACT_COOLDOWN_MS + 1).time > 0, '冷静期结束后开始累计');
  assert.equal(scoreLonging(withContact, emptySocial, t0 + period - 1).ready, false);
  assert.equal(scoreLonging(withContact, emptySocial, t0 + period).ready, true);
  const eager = naturalState(minutes, t0, t0 - 1000, {
    weights: { moment: 10, mail: 10, expectation: 20, date: 30 },
    items: [{ id: 'e', text: '期待' }],
  });
  const dueWithExtra = t0 + CONTACT_COOLDOWN_MS + Math.ceil((period - CONTACT_COOLDOWN_MS) * 0.8);
  assert.equal(scoreLonging(eager, emptySocial, dueWithExtra - 1).ready, false, `${minutes} 分钟牵挂提前量`);
  assert.equal(scoreLonging(eager, emptySocial, dueWithExtra).ready, true);
  assert.equal(scoreLonging(eager, emptySocial, dueWithExtra).score, 100);
}
// 当前 85% 时收到贡献 20% 的新动态，满足条件立即获得机会。
{
  const t0 = Date.parse('2026-12-15T08:00:00Z');
  const period = 60 * MINUTE;
  const span = period - CONTACT_COOLDOWN_MS;
  const base = naturalState(60, t0, t0 - 1000);
  const now = t0 + CONTACT_COOLDOWN_MS + Math.floor(span * 0.85);
  const before = scoreLonging(base, emptySocial, now);
  assert.equal(before.score, 85);
  assert.equal(before.ready, false);
  const boosted = scoreLonging(base, { ...social, moment: { id: 'new', seq: 1 }, mailId: 1 }, now);
  assert.equal(boosted.extra, 20);
  assert.equal(boosted.ready, true);
  assert.equal(boosted.score, 100);
}
// 两次思念自主行动至少间隔 5 分钟；其他牵挂满分也不能提前。
{
  const last = Date.parse('2026-12-15T09:00:00Z');
  const state = { ...naturalState(5, 0, last, {
    items: Array.from({ length: 5 }, (_, i) => ({ id: String(i), text: '期待' + i })),
  }), lastActionAt: last };
  assert.equal(domain.earliestLonging(state), last + MIN_ACTION_INTERVAL_MS);
  assert.equal(scoreLonging(state, emptySocial, last + MIN_ACTION_INTERVAL_MS - 1).ready, false);
  assert.equal(scoreLonging(state, emptySocial, last + MIN_ACTION_INTERVAL_MS).ready, true);
  const followed = naturalState(60, 0, last);
  followed.preferences.naturalMinutes = null;
  followed.settings.naturalMinutes = 60;
  assert.equal(scoreLonging(followed, emptySocial, last + 60 * MINUTE).ready, true);
  followed.preferences.naturalMinutes = 20;
  assert.equal(scoreLonging(followed, emptySocial, last + 20 * MINUTE).ready, true);
  assert.equal(scoreLonging(followed, emptySocial, last + 20 * MINUTE - 1).ready, false);
  followed.preferences.naturalMinutes = null;
  followed.settings.naturalMinutes = 30;
  assert.equal(scoreLonging(followed, emptySocial, last + 30 * MINUTE).ready, true, '跟随默认设置随全局变化');
  followed.settings.enabled = false;
  assert.equal(scoreLonging(followed, emptySocial, last + 30 * MINUTE).ready, false, '总开关关闭时不触发');
  assert.equal(scoreLonging(followed, emptySocial, last + 30 * MINUTE).score, 0);
}
// 重要日期只在峰值附近短暂满分。按固定六分钟复核会从 99% 直接跳到回落后的 99%。
const peak = start + 17 * HOUR;
const shortWindow = { ...initial, preferences: { ...initial.preferences,
  items: [{ id: 'peak', text: '面试结束', date: at(peak), leadHours: 1 }] } };
const beforePeak = scoreLonging(shortWindow, emptySocial, peak - 3 * 60_000);
assert.equal(beforePeak.ready, false);
assert.equal(scoreLonging(shortWindow, emptySocial, peak + 3 * 60_000).ready, false);
assert.equal(scoreLonging(shortWindow, emptySocial, beforePeak.next).ready, true);
assert.ok(beforePeak.next < peak);
assert.equal(await repo.claim(state, score, 'silent', at(due)), 'claimed');
assert.equal(await repo.claim(state, score, 'duplicate', at(due)), 'eligibility_changed');
assert.equal(await repo.finish('silent', at(due + HOUR), 'completed', null), false);
assert.equal(db.prepare("SELECT COUNT(*) n FROM raven_cat_ai_schedules WHERE trigger_kind='unanswered'").get().n, 0,
  '首次思念唤醒直接静默不创建未回复续轮');
const fresh = await read();
assert.equal(scoreLonging(fresh, social, due + HOUR).score, 0);
const next = due + 25 * HOUR;
assert.equal(await repo.claim(fresh, scoreLonging(fresh, social, next), 'visible', at(next)), 'claimed');
assert.equal(await repo.finish('visible', at(next + 5000), 'completed', at(next)), true);
const follow = db.prepare("SELECT * FROM raven_cat_ai_schedules WHERE status='scheduled'").all();
assert.equal(follow.length, 1);
assert.equal(follow[0].trigger_kind, 'unanswered');
assert.equal(follow[0].longing_follow_up, 1, '持久化思念续轮来源');
assert.equal(follow[0].remind_at, at(next + 605000));
assert.equal((await repo.recent('a')).length, 2);
const ordinary = await schedules.createScheduled(schedule.createAISchedule({
  ...schedule.createAIScheduleFromRow(follow[0]), scheduleId: 'ordinary', triggerKind: 'scheduled', longingFollowUp: false, conversationId: null, replyRevision: null,
}), at(next));
assert.equal(ordinary.status, 'companion_disabled', '只开启思念不会放行普通日程');
const project = { scheduleId: follow[0].schedule_id, ownerAIId: 'a', expectedRemindAt: follow[0].remind_at, projectionToken: follow[0].updated_at };
db.exec("UPDATE raven_cat_contact_settings SET stop_follow_up_on_manual_message=0 WHERE id='default'");
await wait.acknowledgeScheduleReplyInTransaction(tx, 's', at(next + 6000), { kind: 'manual_message' });
assert.equal((await schedules.prepareDispatch({ ...project, occurredAt: follow[0].remind_at })).scheduleId, project.scheduleId);
const continuation = await schedules.claimScheduled({ ...project, runId: 'longing-continuation', conversationId: 's', claimedAt: follow[0].remind_at });
assert.equal(continuation.status, 'claimed', '普通日程关闭时，思念的续轮仍能取得执行权');
await schedules.consumeClaimed({ scheduleId: project.scheduleId, runId: 'longing-continuation', consumedAt: at(next + 606000),
  completionDisposition: 'agent_terminal', firstVisibleAt: null });
const pendingBeforeDisable = db.prepare("SELECT schedule_id FROM raven_cat_ai_schedules WHERE status='scheduled'").get();
assert.ok(pendingBeforeDisable, '仅思念开启时，已领取的续轮仍可安排下一次');
assert.equal((await schedules.getByScheduleId(pendingBeforeDisable.schedule_id)).longingFollowUp, true, '继续跟进不改变来源');
db.exec("UPDATE raven_cat_contact_settings SET stop_follow_up_on_manual_message=1 WHERE id='default'");
await repo.updateSettings({ enabled: false }, next + 607000);
assert.equal((await schedules.getByScheduleId(pendingBeforeDisable.schedule_id)).status, 'cancelled');
assert.deepEqual(await schedules.listUnanswered('s'), [], '关闭最后一个来源结束等待');
await wait.acknowledgeScheduleReplyInTransaction(tx, 's', at(next + 6000));
assert.equal(db.prepare("SELECT COUNT(*) n FROM raven_cat_ai_schedules WHERE status='scheduled'").get().n, 0);
const prior = await read();
await repo.updateSettings({ enabled: false }, next);
assert.equal(await repo.claim(prior, scoreLonging(prior, emptySocial, next + 30 * HOUR), 'late', at(next + 30 * HOUR)), 'eligibility_changed');
assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
// 应用宿主到单聊 Agent 的整条路径使用真实 SQLite，模型和原生桥接只记录外部调用。
db.exec('DELETE FROM raven_cat_longing_contacts');
const realNow = next + 36 * HOUR;
mock.timers.enable({ apis: ['Date'], now: realNow });
await repo.updateSettings({ enabled: true }, realNow - 30 * HOUR);
const controllers = [];
const completions = [];
let initialized = false;
const runs = [];
let runNumber = 0;
const deps = {
  initializeDatabase: async () => { initialized = true; },
  native: { companion: {
    scheduleLongingReview: async (id, at) => { controllers.push({ id, at }); },
    consumeExecutionCancellation: async () => false,
    recordRunnerCompletion: async completion => { completions.push({ completion, next: controllers.at(-1) }); },
  } },
  repositories: { longing: repo, companionSettings: {
    ensureDefault: async () => ({ followUpEnabled: true, followUpIntervalMinutes: 10 }),
  }, assistants: {
    getById: async id => ({ id, model: 'test', isBlocked: false }),
    listSummaries: async () => [{ id: 'a', model: 'test', canonicalConversationId: 's' }],
  } },
  generateAutonomousRunId: () => 'run-' + ++runNumber,
  chat: {
    resolveCanonicalConversation: async () => ({ id: 's' }),
    runInConversation: async (session, id, priority, execute, signal) => {
      assert.equal(session, 's');
      assert.equal(priority.triggerKind, 'longing');
      return { status: 'ran', value: await execute({ signal }) };
    },
    listAgentActivityEvidence: async () => [],
    listActivityActions: async () => [],
  },
  longing: {
    social: async () => ({ posts: 3, letters: 3, mailId: 18 }),
    detail: async () => '面试结束了',
  },
};
const runtime = { getCompanionRuntimeDependencies: () => deps };
const createEngine = () => load('application/LongingEngine', {
  './CompanionRuntimeDependencies': runtime, '../domain/Longing': domain,
  '../domain/AISchedule': schedule,
  './AIScheduleProjectionOwner': { reconcileAIScheduleProjections: async () => {
    assert.equal(db.prepare("SELECT COUNT(*) n FROM raven_cat_ai_schedules WHERE status='scheduled' AND trigger_kind='unanswered'").get().n, 0,
      '只切换思念开关时不会凭空生成续轮');
  } },
  './CompanionPromptBlocks': load('application/CompanionPromptBlocks', {
    '@features/chat': loadTypeScriptModule('src/features/chat/reply/application/AutonomousReplyContract.ts'),
  }),
  './RunHostAutonomousAgent': { runHostAutonomousAgent: async input => {
    runs.push(input);
    assert.equal(await input.canCommit(tx), true);
    return { terminalCode: 'COMPLETED' };
  } },
});
const engine = createEngine();
const tool = load('aiTools/LongingTool', {
  '../application/LongingEngine': engine, '../application/CompanionRuntimeDependencies': runtime,
  '@shared/runtime/abortSignal': { throwIfAbortSignalAborted: signal => signal.throwIfAborted() },
}).ManageLongingTool;
const context = { task: { assistantId: 'a' }, abortSignal: new AbortController().signal };
const added = await tool.execute({ action: 'add', text: '等面试结果' }, context);
assert.equal(added.status, 'success');
const item = added.data.items.at(-1);
assert.equal((await tool.execute({ action: 'add', text: item.text }, context)).status, 'error');
// 一个助手的信号查询出错，不应让另一个已满分的助手失去唯一的原生计时。
db.exec("INSERT INTO ai_assistants(id,agent_id,name,model,created_at,updated_at) VALUES ('other','actor-other','其他','m','2026-12-01','2026-12-01')");
await repo.state('other', null, realNow - 30 * HOUR);
const assistants = deps.repositories.assistants;
const list = assistants.listSummaries;
const getSocial = deps.longing.social;
assistants.listSummaries = async () => [...await list(), { id: 'other', model: 'test', canonicalConversationId: null }];
deps.longing.social = async id => {
  if (id === 'other') throw new Error('模拟他人的社交资料不可用');
  return getSocial(id);
};
await engine.startLongingEngine();
assert.equal(controllers.at(-1).id, 'a');
assert.ok(controllers.at(-1).at > 0 && controllers.at(-1).at <= Date.now());
assistants.listSummaries = list;
deps.longing.social = getSocial;
const detail = deps.longing.detail;
deps.longing.detail = async () => null;
await engine.executeLongingReview('a', context.abortSignal, Infinity);
assert.equal(runs.length, 0);
assert.equal((await read()).preferences.items.at(-1).used, undefined);
assert.equal((await read()).mailId, 17);
const deferred = await engine.inspectLonging('a', 's');
assert.equal(deferred.score.ready, true);
assert.equal(deferred.deferredReview.reason, 'source_unavailable');
assert.ok(Date.parse(deferred.deferredReview.until) > Date.now());
await engine.refreshLongingAfterSchedule('a');
assert.equal((await engine.inspectLonging('a', 's')).deferredReview, null, '续轮结束清除旧的执行冲突延后');
deps.longing.detail = detail;
const admitConversation = deps.chat.runInConversation;
deps.chat.runInConversation = async () => ({ status: 'chat_busy' });
await engine.executeLongingReview('a', context.abortSignal, Infinity);
assert.equal((await engine.inspectLonging('a', 's')).deferredReview.reason, 'chat_busy');
deps.chat.runInConversation = admitConversation;
await engine.refreshLongingAfterSchedule('a');
// 模拟应用进程重新创建，只有 Worker 入口。日程关闭时仍要执行并在回执前排好下一次。
db.exec("UPDATE raven_cat_companion_state SET desired_enabled=0");
controllers.length = 0;
const wake = load('application/ExecuteCompanionWake', {
  './CompanionExecutionCancellation': load('application/CompanionExecutionCancellation'),
  './CompanionRuntimeDependencies': runtime, './RunHeadlessAISchedule': {}, './LongingEngine': createEngine(),
});
const review = { eventId: 'longing-review', deliveryEventId: 'longing-review@v1',
  ownerAIId: 'a', source: 'work-manager', triggerKind: 'longing', projectionToken: 'v1' };
await wake.runCompanionWake(review, context.abortSignal, Infinity);
assert.equal(initialized, true);
assert.equal(completions[0].completion.deliveryEventId, review.deliveryEventId);
assert.equal(completions[0].next.id, 'a');
assert.ok(completions[0].next.at > Date.now());
db.exec("UPDATE raven_cat_companion_state SET desired_enabled=1");
assert.equal(runs.length, 1);
assert.equal(runs[0].ownerAIId, 'a');
assert.equal(runs[0].triggerReason, 'longing');
assert.match(runs[0].additionalPromptBlocks[0].content, /stop_follow_up/u, '思念首轮应告知可调用 stop_follow_up 取消本轮后的续轮');
assert.match(runs[0].additionalPromptBlocks[1].content, /面试结束了/u);
assert.match(runs[0].additionalPromptBlocks[1].content, /社交盒子/u);
assert.match(runs[0].additionalPromptBlocks[1].content, /未回复续轮：已开启，每 10 分钟跟进一次/u);
await engine.executeLongingReview('a', context.abortSignal, Infinity);
assert.equal(runs.length, 1);
const edited = await tool.execute({ action: 'edit', id: item.id, text: '面试结果' }, context);
assert.equal(edited.data.items.at(-1).used, true);
await tool.execute({ action: 'close', id: item.id }, context);
assert.equal((await read()).preferences.items.some(current => current.id === item.id), false);
await engine.updateLongingSettings({ enabled: false });
assert.equal(controllers.at(-1).id, null);
await wake.runCompanionWake({ ...review, deliveryEventId: 'longing-review@v2', projectionToken: 'v2' }, context.abortSignal, Infinity);
assert.equal(runs.length, 1, '关闭后迟到的 Worker 不得再启动模型');
assert.equal(completions.at(-1).next.id, null, '关闭后迟到的 Worker 不得重新登记');
assert.equal((await tool.execute({ action: 'list' }, context)).status, 'error');
await engine.stopLongingForReset();
// 关闭会撤销已经领取的提交资格，恢复不能让旧回合重新生效。
await repo.updateSettings({ enabled: true }, realNow);
const inFlightAt = realNow + 24 * HOUR;
const reopened = await read();
assert.equal(await repo.claim(reopened, scoreLonging(reopened, emptySocial, inFlightAt), 'in-flight', at(inFlightAt)), 'claimed');
assert.equal(await repo.canCommit(tx, 'in-flight'), true);
await repo.updateSettings({ enabled: false }, inFlightAt + 1000);
await repo.updateSettings({ enabled: true }, inFlightAt + 2000);
assert.equal(await repo.canCommit(tx, 'in-flight'), false);
assert.equal(await repo.finish('in-flight', at(inFlightAt + 3000), 'completed', at(inFlightAt)), false);
// 个人停用保留其余 AI 的机会。总开关优先，恢复时保留个人选择。
db.exec("INSERT INTO ai_assistants(id,agent_id,name,model,created_at,updated_at) VALUES ('b','actor-b','乙','m','2026-12-01','2026-12-01')");
const currentA = await read();
const later = inFlightAt + 26 * HOUR;
mock.timers.setTime(later);
assert.equal(await repo.claim(currentA, scoreLonging(currentA, emptySocial, later), 'personal', at(later)), 'claimed');
await engine.configureLonging('a', { disabled: true });
assert.equal(await repo.canCommit(tx, 'personal'), false);
assert.equal((await repo.settings('a')).enabled, false);
assert.equal((await repo.settings('b')).enabled, true);
assert.equal((await tool.execute({ action: 'list' }, context)).status, 'error');
assert.equal(scoreLonging(await read(), emptySocial, later + 50 * HOUR).ready, false);
await repo.updateSettings({ enabled: false }, later);
await repo.configure('a', { naturalMinutes: 720 }, later);
assert.equal((await repo.settings('b')).enabled, false);
await repo.configure('b', { disabled: false }, later);
assert.equal((await repo.settings('b')).enabled, false);
await repo.updateSettings({ enabled: true }, later + HOUR);
assert.equal((await repo.settings('a')).enabled, false);
assert.equal((await repo.settings('b')).enabled, true);
await repo.configure('a', { disabled: false }, later + 2 * HOUR);
assert.equal((await read()).preferences.naturalMinutes, 720);
assert.equal((await read()).start, later + 2 * HOUR);
assert.equal((await repo.settings('a')).enabled, true);
await repo.configure('a', { naturalMinutes: null }, later + 2 * HOUR);
assert.equal((await read()).preferences.naturalMinutes, null);
// 有效交流重置未联系时间并重新进入 1 分钟冷静期。
await repo.configure('a', { naturalMinutes: 60 }, later + 3 * HOUR);
const contactAt = later + 4 * HOUR;
await recordLongingContact(tx, 's', at(contactAt));
const contacted = await read();
assert.equal(contacted.contact, contactAt);
assert.equal(scoreLonging(contacted, emptySocial, contactAt + CONTACT_COOLDOWN_MS).time, 0);
assert.equal(scoreLonging(contacted, emptySocial, contactAt + CONTACT_COOLDOWN_MS + 30 * MINUTE).time, 30 * MINUTE * 100 / (60 * MINUTE - CONTACT_COOLDOWN_MS));
const secondContact = contactAt + 40 * MINUTE;
await recordLongingContact(tx, 's', at(secondContact));
const recontacted = await read();
assert.equal(recontacted.contact, secondContact);
assert.equal(scoreLonging(recontacted, emptySocial, secondContact + CONTACT_COOLDOWN_MS).time, 0, '再次有效交流重新开始');
assert.equal(scoreLonging(recontacted, emptySocial, secondContact + CONTACT_COOLDOWN_MS).ready, false);
db.exec("UPDATE ai_assistants SET deleted_at='2026-12-16' WHERE id='a'");
assert.deepEqual(await repo.recent(), []);
db.exec("UPDATE ai_assistants SET deleted_at=NULL WHERE id='a'");
assert.ok((await repo.recent()).length > 0);
// 5 分钟思念和 10 分钟跟进冲突，用户回复后新周期不能继承上一轮的 15 分钟延后。
mock.timers.setTime(secondContact + HOUR);
const now = Date.now();
const cycleStart = now - 6 * MINUTE;
await repo.updateSettings({ enabled: false }, cycleStart);
await repo.updateSettings({ enabled: true }, cycleStart);
await repo.configure('a', { naturalMinutes: 5 }, cycleStart);
db.exec('DELETE FROM raven_cat_longing_contacts');
const revision = db.prepare("SELECT revision FROM raven_cat_ai_schedule_wait WHERE conversation_id='s'").get().revision;
assert.ok(await wait.startLongingFollowUp(tx, {
  runId: 'short-cycle', conversationId: 's', ownerAIId: 'a', replyRevision: revision,
  firstVisibleAt: at(cycleStart), at: at(now - 10 * MINUTE),
}));
const short = createEngine();
await short.executeLongingReview('a', context.abortSignal, Infinity);
assert.ok(controllers.at(-1).at >= now + 15 * MINUTE);
await tx.withExclusiveTransactionAsync(async () => {
  await wait.acknowledgeScheduleReplyInTransaction(tx, 's', at(now));
  await recordLongingContact(tx, 's', at(now));
});
short.notifyLongingContact('a');
await new Promise(resolve => setImmediate(resolve));
assert.equal((await short.inspectLonging('a', 's')).deferredReview, null);
assert.ok(controllers.at(-1).at > now && controllers.at(-1).at <= now + 5 * MINUTE,
  '用户回复后必须提前登记新一轮复核');
controllers.length = 0;
await createEngine().refreshLongingAfterSchedule('a');
assert.equal(controllers.at(-1).id, 'a', '日程冷启动结束等待时，须在交还执行权前安排思念复核');

// 日程联系人已发出消息时重算思念，但它尚未到期的续轮不会阻挡下一次思念。
db.exec("UPDATE raven_cat_contact_settings SET follow_up_enabled=1, follow_up_interval_minutes=360 WHERE id='default'");
await repo.configure('a', { naturalMinutes: 5 }, now);
const purposeful = schedule.createAISchedule({
  ...schedule.createAIScheduleFromRow(follow[0]), scheduleId: 'purposeful', triggerKind: 'scheduled', longingFollowUp: false,
  conversationId: null, replyRevision: null, remindAt: at(now), updatedAt: at(now - 1000),
});
assert.equal((await schedules.createScheduled(purposeful, at(now - 1000))).status, 'created');
const purposefulClaim = await schedules.claimScheduled({ scheduleId: purposeful.scheduleId, ownerAIId: 'a', runId: 'purposeful-run',
  claimedAt: at(now), expectedRemindAt: purposeful.remindAt, projectionToken: purposeful.updatedAt, conversationId: 's' });
assert.equal(purposefulClaim.status, 'claimed');
await schedules.consumeClaimed({ scheduleId: purposeful.scheduleId, runId: 'purposeful-run', consumedAt: at(now),
  completionDisposition: 'agent_terminal', firstVisibleAt: at(now) });
assert.equal((await repo.state('a', 's', now)).contact, now, '真实可见的日程联系更新思念起点');
const longFollowUpAt = now + 360 * MINUTE;
const purposefulFollowUp = await schedules.getByScheduleId('unanswered:purposeful-run');
assert.equal(purposefulFollowUp.longingFollowUp, false);
assert.equal(Date.parse(purposefulFollowUp.remindAt), longFollowUpAt);
const atCollision = await repo.state('a', 's', longFollowUpAt);
assert.equal(await repo.claim(atCollision, scoreLonging(atCollision, emptySocial, longFollowUpAt), 'colliding-longing', at(longFollowUpAt)), 'schedule_pending');
mock.timers.setTime(now + 10 * MINUTE);
const longEngine = createEngine();
await longEngine.startLongingEngine();
assert.equal(controllers.at(-1).id, 'a');
assert.ok(controllers.at(-1).at <= Date.now(), '未来续轮不能推迟已到期的思念');
const waitingInspection = await longEngine.inspectLonging('a', 's');
assert.equal(waitingInspection.score.ready, true);
assert.equal(waitingInspection.deferredReview, null);
assert.equal(await repo.claim(waitingInspection.state, waitingInspection.score, 'independent-longing', at(Date.now())), 'claimed');
assert.equal(await repo.finish('independent-longing', at(Date.now()), 'completed', at(Date.now())), false);
assert.deepEqual(await schedules.getByScheduleId(purposefulFollowUp.scheduleId), purposefulFollowUp, '思念即使发了消息，也保留独立日程的跟进');
// 用户真实回复后按新的联系时间排思念复核。
const replyTime = now + 10 * MINUTE;
await tx.withExclusiveTransactionAsync(async () => {
  await wait.acknowledgeScheduleReplyInTransaction(tx, 's', at(replyTime));
  await recordLongingContact(tx, 's', at(replyTime));
});
longEngine.notifyLongingContact('a');
await new Promise(resolve => setImmediate(resolve));
assert.equal((await longEngine.inspectLonging('a', 's')).deferredReview, null);
assert.ok(controllers.at(-1).at > replyTime && controllers.at(-1).at <= replyTime + 5 * MINUTE,
  '用户回复取消长间隔续轮后必须立即重排新的思念复核');

// 思念首轮调用 stopFollowUpForRun 后，即使本轮发出可见私聊，结束后也不创建未回复续轮。
const longingStopTime = replyTime + 10 * MINUTE;
mock.timers.setTime(longingStopTime);
const readyForStop = await repo.state('a', 's', longingStopTime);
assert.equal(await repo.claim(readyForStop, scoreLonging(readyForStop, emptySocial, longingStopTime), 'longing-stop-first', at(longingStopTime)), 'claimed');
assert.deepEqual(await schedules.stopFollowUpForRun({
  ownerAIId: 'a', conversationId: 's', runId: 'longing-stop-first',
  canCommit: async () => true,
}), { status: 'stopped', followUpEnded: false });
assert.equal(await repo.finish('longing-stop-first', at(longingStopTime + 2000), 'completed', at(longingStopTime + 1500)), false,
  '思念首轮主动停止跟进后，即使发了可见私聊也不安排续轮');
assert.equal(db.prepare("SELECT COUNT(*) n FROM raven_cat_ai_schedules WHERE trigger_kind='unanswered' AND status='scheduled'").get().n, 0);
db.exec("UPDATE raven_cat_contact_settings SET follow_up_interval_minutes=10 WHERE id='default'");
// 重开总开关或个人开关都应重新计分，同时保留两次行动之间的硬下限。
const actionAt = longingStopTime + 10 * MINUTE;
mock.timers.setTime(actionAt);
const readyState = await repo.state('a', 's', actionAt);
assert.equal(await repo.claim(readyState, scoreLonging(readyState, emptySocial, actionAt), 'interval', at(actionAt)), 'claimed');
await repo.finish('interval', at(actionAt), 'completed', null);
await repo.edit('a', p => { p.items = Array.from({ length: 5 }, (_, i) => ({ id: String(i), text: '新期待' + i })); }, actionAt);
for (const personal of [true, false]) {
  const toggle = (enabled, time) => personal
    ? repo.configure('a', { disabled: !enabled }, time)
    : repo.updateSettings({ enabled }, time);
  await toggle(false, actionAt + 1000);
  await toggle(true, actionAt + 2000);
  const afterToggle = await read();
  assert.equal(afterToggle.start, actionAt + 2000);
  assert.equal(scoreLonging(afterToggle, emptySocial, actionAt + MIN_ACTION_INTERVAL_MS - 1).ready, false);
  assert.equal(scoreLonging(afterToggle, emptySocial, actionAt + MIN_ACTION_INTERVAL_MS).ready, true);
}
await repo.edit('a', p => { p.items[0].used = true; }, actionAt + 2000);
await repo.configure('other', { disabled: true }, actionAt + 2000);
const summaries = await repo.profiles(actionAt + 2000);
assert.equal(
  summaries.length,
  3,
);
assert.deepEqual(
  summaries.sort((left, right) => left.aiId.localeCompare(right.aiId)),
  [
    { aiId: 'a', disabled: false, naturalMinutes: 5, activeItemCount: 4, running: false },
    { aiId: 'b', disabled: false, naturalMinutes: null, activeItemCount: 0, running: false },
    { aiId: 'other', disabled: true, naturalMinutes: null, activeItemCount: 0, running: false },
  ],
);

// 旧偏好 JSON 缺少 weights.block 时自动补默认 20；单方或双方私聊拉黑均持续计一份分值（不叠加），唤醒摘要与提示词区分方向。
db.prepare('UPDATE raven_cat_longing_profiles SET preferences=? WHERE ai_id=?').run(
  JSON.stringify({ naturalMinutes: 60, items: [], weights: { moment: 10, mail: 10, expectation: 15, date: 30 } }),
  'b',
);
db.exec("INSERT INTO sessions(id,ai_assistant_id,name,created_at,updated_at) VALUES ('sb','b','乙单聊','2026-12-01','2026-12-01')");
const legacyB = await repo.state('b', 'sb', actionAt + 2000);
assert.equal(legacyB.preferences.weights.block, 20, '旧档案自动补齐默认拉黑牵挂权重 20');
const blockCycleStart = actionAt + 10 * HOUR;
await recordLongingContact(tx, 'sb', at(blockCycleStart));
const stateB = await repo.state('b', 'sb', blockCycleStart);
const blockDueAt = blockCycleStart + CONTACT_COOLDOWN_MS + Math.ceil((60 * MINUTE - CONTACT_COOLDOWN_MS) * 0.8);
for (const [blockCase, expectedSummary, expectedFact] of [
  [{ user: true, assistant: false }, '被用户拉黑', '用户目前将你拉黑了'],
  [{ user: false, assistant: true }, '已拉黑用户', '你目前将用户拉黑了'],
  [{ user: true, assistant: true }, '互相拉黑', '私聊正处于双方互相拉黑状态'],
]) {
  const scored = scoreLonging(stateB, { ...emptySocial, block: blockCase }, blockDueAt - 1);
  assert.equal(scored.extra, 20, '单向与双向互拉黑均只计一份 20%，不重复叠加');
  assert.equal(scored.ready, false);
  const readyBlock = scoreLonging(stateB, { ...emptySocial, block: blockCase }, blockDueAt);
  assert.equal(readyBlock.ready, true, '私聊拉黑牵挂将自然唤醒提前 20%');
  assert.deepEqual(readyBlock.block, blockCase);
  assert.equal(domain.describeLongingBlockSummary(readyBlock.block), expectedSummary);
  assert.equal(domain.describeLongingBlockFact(readyBlock.block), expectedFact);
}
// 唤醒领取后，只要拉黑仍未解除，新一轮初始牵挂仍保持 20%，解除拉黑后立即归零；AI 可通过 manage_longing 调整 block 权重。
assert.equal(
  await repo.claim(stateB, scoreLonging(stateB, { ...emptySocial, block: { user: true, assistant: false } }, blockDueAt), 'block-wake-1', at(blockDueAt)),
  'claimed',
);
assert.equal(await repo.finish('block-wake-1', at(blockDueAt + 1000), 'completed', null), false);
assert.equal((await repo.recent('b'))[0].summary, '被用户拉黑', '最近活动记录真实拉黑牵挂摘要');
const afterBlockWake = await repo.state('b', 'sb', blockDueAt + 1000);
assert.equal(scoreLonging(afterBlockWake, { ...emptySocial, block: { user: true, assistant: false } }, blockDueAt + 1000).score, 20,
  '拉黑持续期间新一轮保留 20% 其他牵挂，但时间归零不会连环触发');
assert.equal(scoreLonging(afterBlockWake, emptySocial, blockDueAt + 1000).score, 0, '解除拉黑后牵挂分立即归零');
const contextB = { task: { assistantId: 'b' }, abortSignal: new AbortController().signal };
const listedB = await tool.execute({ action: 'list' }, contextB);
assert.equal(listedB.status, 'success');
assert.equal(listedB.data.weights.block, 20);
const mutedBlock = await tool.execute({ action: 'weight', signal: 'block', points: 0 }, contextB);
assert.equal(mutedBlock.status, 'success');
assert.equal(mutedBlock.data.weights.block, 0);
const mutedStateB = await repo.state('b', 'sb', blockDueAt + 1000);
assert.equal(scoreLonging(mutedStateB, { ...emptySocial, block: { user: true, assistant: true } }, blockDueAt + 1000).extra, 0,
  'block 权重设为 0 时不计分');
await tool.execute({ action: 'weight', signal: 'block', points: 25 }, contextB);
mock.timers.setTime(blockDueAt + 60 * MINUTE);
runs.length = 0;
const originalSocial = deps.longing.social;
const originalResolve = deps.chat.resolveCanonicalConversation;
const originalRunInConversation = deps.chat.runInConversation;
deps.longing.social = async id => (id === 'b' ? { posts: 0, letters: 0, block: { user: false, assistant: true } } : originalSocial(id));
deps.chat.resolveCanonicalConversation = async ({ aiId }) => ({ id: aiId === 'b' ? 'sb' : 's' });
deps.chat.runInConversation = async (session, _id, priority, execute, signal) => {
  assert.equal(session, 'sb');
  assert.equal(priority.triggerKind, 'longing');
  return { status: 'ran', value: await execute({ signal }) };
};
const blockEngine = createEngine();
await blockEngine.executeLongingReview('b', contextB.abortSignal, Infinity);
assert.equal(runs.length, 1);
assert.match(runs[0].additionalPromptBlocks[1].content, /你目前将用户拉黑了/u, '唤醒上下文明确告知拉黑方向');
deps.longing.social = originalSocial;
deps.chat.resolveCanonicalConversation = originalResolve;
deps.chat.runInConversation = originalRunInConversation;

mock.timers.reset();
db.close();

// 评分只看可见的未读事件，打开详情时重新执行该 AI 当前的授权；私聊拉黑信号不依赖工具开关。
let allowed = ['getMomentDetail', 'read_in_app_mail', 'aiCreateMoment'];
let enableTools = true;
let directBlock = { userAt: null, assistantAt: null };
const opened = [];
const { longingSignals } = loadTypeScriptModule('src/host/composition/longingSignals.ts', {
  '@features/assistants': { aiAssistantRepository: { getById: async () => ({ agentId: 'actor', enableTools }) } },
  '@features/chat': {
    getDirectChatBlock: async () => directBlock,
    isDirectChatBlocked: block => block.userAt !== null || block.assistantAt !== null,
  },
  '@features/prompting': { resolveAssistantPromptConfiguration: async () => ({ socialEnabled: true, mailSocialEnabled: true }) },
  './agent': { resolveAllowedToolNames: async () => allowed },
  '@features/memory': {}, '@features/protocol/composition': {}, '@platform/device': {},
  '@features/mail': {
    listAssistantUnreadMail: async () => ({ total: 4, messages: [{ id: 21 }] }),
    readAssistantMail: async (aiId, id) => { opened.push([aiId, id]); return { subject: '面试', body: '通过啦' }; },
  },
  '@features/moments': {
    momentRepository: { listUnreadSocialDeliveries: async () => [
      { actorType: 'user', eventType: 'moment_published', deliverySeq: 1, sourceMomentId: 'old' },
      { actorType: 'user', eventType: 'moment_published', deliverySeq: 2, sourceMomentId: 'new' },
      { actorType: 'ai', eventType: 'like', deliverySeq: 3, sourceMomentId: 'new' },
    ] },
    readMomentDetail: async (_, agentId, id) => { opened.push([agentId, id]); return { message: '今天去面试了' }; },
  },
});
const facts = await longingSignals.social('a');
assert.deepEqual(facts, { posts: 2, letters: 4, moment: { seq: 2, id: 'new' }, mailId: 21 });
enableTools = false;
directBlock = { userAt: '2026-12-20T00:00:00Z', assistantAt: null };
assert.deepEqual(await longingSignals.social('a'), { posts: 0, letters: 0, block: { user: true, assistant: false } },
  '关闭工具的 AI 被用户拉黑时仍计入私聊拉黑信号');
enableTools = true;
directBlock = { userAt: null, assistantAt: null };
assert.deepEqual(opened, []);
allowed = [];
assert.equal(await longingSignals.detail('a', facts), null);
assert.deepEqual(opened, []);
allowed = ['getMomentDetail', 'read_in_app_mail', 'aiCreateMoment'];
const content = await longingSignals.detail('a', { ...facts, items: [] });
assert.match(content, /今天去面试了.*通过啦/su);
assert.match(content, /发条新时刻/u);
assert.doesNotMatch(content, /写一封新信/u);
assert.deepEqual(opened, [['actor', 'new'], ['a', 21]]);
console.log('思念引擎通过自由自然积满时间、冷静期、牵挂提前唤醒、最短间隔、个人继承、去重、静默重计、可见私聊续轮和关闭检查。');
