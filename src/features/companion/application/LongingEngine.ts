import { getCompanionRuntimeDependencies as dependencies } from './CompanionRuntimeDependencies';
import { CONFLICT_REVIEW_DELAY_MS, describeLongingBlockFact, earliestLonging, emptySocial, scoreLonging, type LongingSettings, type LongingConfiguration, type LongingPreferences, type LongingDeferralReason, type RecentActivity } from '../domain/Longing';
import { reconcileAIScheduleProjections } from './AIScheduleProjectionOwner';
import { buildLongingBlocks } from './CompanionPromptBlocks';
import { runHostAutonomousAgent } from './RunHostAutonomousAgent';

const active = new Map<string, { aiId: string; controller: AbortController }>();
const repository = () => dependencies().repositories.longing;
export function getLongingSettings(aiId?: string) { return repository().settings(aiId); }
export function listLongingProfiles() { return repository().profiles(Date.now()); }

export async function updateLongingSettings(patch: Partial<LongingSettings>) {
  await repository().updateSettings(patch, Date.now());
  if (patch.enabled === false) {
    for (const { controller } of active.values()) controller.abort('longing_disabled');
  }
  await Promise.all([
    refreshLongingReview(),
    patch.enabled === undefined ? undefined : reconcileAIScheduleProjections(),
  ]);
}

export async function configureLonging(aiId: string, patch: LongingConfiguration) {
  await repository().configure(aiId, patch, Date.now());
  if ('disabled' in patch && patch.disabled) {
    for (const run of active.values()) {
      if (run.aiId === aiId) run.controller.abort('longing_disabled');
    }
  }
  await refreshLongingReview();
}

export async function editLonging(aiId: string, edit: (preferences: LongingPreferences) => void) {
  const result = await repository().edit(aiId, edit, Date.now());
  requestLongingReview();
  return result;
}

export async function inspectLonging(aiId: string, sessionId: string | null) {
  const state = await repository().state(aiId, sessionId, Date.now());
  if (!state) return null;
  const social = state.settings.enabled ? await dependencies().longing.social(aiId) : emptySocial;
  const now = Date.now();
  const delay = reviewDelay(aiId, state);
  return { state, social, score: scoreLonging(state, social, now),
    deferredReview: delay ? { until: new Date(delay.until).toISOString(), reason: delay.reason } : null };
}

// 最近一次计算决定唯一待复核的投影。Worker 回调仍须取得 Chat 执行权及 SQLite 领取资格。
let generation = 0;
let startup: Promise<void> | undefined;
// 只延后发生冲突的那次机会。等待 Chat 执行权期间，新输入可能已经开始下一轮计分。
const deferred = new Map<string, { until: number; anchor: number; reason: LongingDeferralReason }>();
function reviewDelay(aiId: string, state: { start: number; contact: number }) {
  const delay = deferred.get(aiId);
  if (!delay) return undefined;
  if (Math.max(state.start, state.contact) > delay.anchor || delay.until <= Date.now()) {
    deferred.delete(aiId);
    return undefined;
  }
  return delay;
}

// Worker 可以先于界面冷启动。两种入口共享孤立记录的清理，不能把刚开始的回合标为中断。
function ensureLongingStarted() {
  return startup ??= repository().interruptOrphans([...active.keys()], new Date().toISOString())
    .catch(error => { startup = undefined; throw error; });
}
export async function startLongingEngine() {
  await ensureLongingStarted();
  if (startup) await refreshLongingReview();
}
export async function stopLongingForReset() {
  startup = undefined;
  generation++;
  deferred.clear();
  await dependencies().native.companion.scheduleLongingReview(null, 0);
}
export function requestLongingReview() {
  if (startup) void refreshLongingReview().catch(error => console.warn('[思念] 无法更新复核时间', error));
}
/** 日程交还会话执行权、续轮被取消或关闭后，按当前联系事实重排思念复核。 */
export async function refreshLongingAfterSchedule(aiId?: string) {
  if (aiId) deferred.delete(aiId);
  else deferred.clear();
  // 纯后台日程可能是本进程的第一个任务，Worker 回执前必须登记下次复核。
  await startLongingEngine();
}

/** 真实交流改变思念起点，按新事实重排原生复核。 */
export function notifyLongingContact(aiId: string) {
  deferred.delete(aiId);
  requestLongingReview();
}

async function refreshLongingReview() {
  const token = ++generation;
  const deps = dependencies();
  let candidate: string | null = null;
  let at = Infinity;
  if ((await getLongingSettings()).enabled) {
    const assistants = await deps.repositories.assistants.listSummaries();
    for (const ai of assistants) {
      if (generation !== token) return;
      if (!ai.model || ai.isBlocked) continue;
      const state = await repository().state(ai.id, ai.canonicalConversationId, Date.now());
      if (!state || !state.settings.enabled || state.running) continue;
      let next = earliestLonging(state);
      if (next <= Date.now()) {
        // 某位 AI 的社交资料读取失败时，其他人的计时仍需登记。
        let social;
        try { social = await deps.longing.social(ai.id); }
        catch (error) {
          console.warn('[思念] 无法读取这位 AI 的社交资料', ai.id, error);
          continue;
        }
        next = scoreLonging(state, social, Date.now()).next;
      }
      const due = Math.max(next, reviewDelay(ai.id, state)?.until ?? 0);
      if (due < at) { candidate = ai.id; at = due; }
    }
  }
  if (token === generation) await deps.native.companion.scheduleLongingReview(candidate, candidate ? at : 0);
}

export async function executeLongingReview(aiId: string, signal: AbortSignal, executionDeadlineAt: number) {
  const deps = dependencies();
  await ensureLongingStarted();
  if (!startup) return;
  let claimed = false;
  let attempted = false;
  let anchor = Date.now();
  let terminal: string | undefined;
  let deferralReason: LongingDeferralReason = 'review_interrupted';
  try {
    if (signal.aborted || !(await getLongingSettings(aiId)).enabled) return;
    const assistant = await deps.repositories.assistants.getById(aiId);
    if (!assistant || assistant.isBlocked || !assistant.model) return;
    const session = await deps.chat.resolveCanonicalConversation({ aiId });
    const snapshot = await inspectLonging(aiId, session.id);
    if (!snapshot?.score.ready || signal.aborted) return;
    attempted = true;
    anchor = Math.max(snapshot.state.start, snapshot.state.contact);
    const runId = deps.generateAutonomousRunId();
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    active.set(runId, { aiId, controller });
    try {
      const reviewAt = new Date().toISOString();
      const admission = await deps.chat.runInConversation(session.id, runId,
        { triggerKind: 'longing', scheduleId: runId, plannedAt: reviewAt, updatedAt: reviewAt }, async execution => {
        const { state, social, score } = snapshot;
        const at = new Date().toISOString();
        const claim = await repository().claim(state, score, runId, at);
        if (claim !== 'claimed') {
          deferralReason = claim;
          return;
        }
        claimed = true;
        let outcome = 'interrupted';
        try {
          if (execution.signal.aborted) return;
          const [detail, settings] = await Promise.all([
            deps.longing.detail(aiId, score),
            deps.repositories.companionSettings.ensureDefault(),
          ]);
          if (detail === null) {
            await repository().discardUnavailable(runId, state);
            claimed = false;
            deferralReason = 'source_unavailable';
            return;
          }
          if (execution.signal.aborted) return;
          const result = await runHostAutonomousAgent({
            ownerAIId: aiId, sessionId: session.id, runId, correlationId: runId, triggeredAt: at,
            scenarioId: 'chat.private_reply', triggerSource: 'raven_cat_longing', triggerReason: 'longing',
            relatedEntityType: 'raven_cat_longing', relatedEntityId: runId, taskSource: 'raven_cat_longing',
            taskGoal: '结合近况，自行决定是否做些什么。',
            signal: execution.signal, executionDeadlineAt,
            canCommit: tx => repository().canCommit(tx, runId),
            additionalPromptBlocks: buildLongingBlocks([
              state.contact ? '上次私聊的时间 ' + new Date(state.contact).toISOString() : '',
              score.block ? describeLongingBlockFact(score.block) : '',
              ...score.items.map(item => (item.date ? item.date : '还在期待') + ' · ' + item.text),
              social.posts + social.letters >= 5 ? '社交盒子里积了些未读，可以挑一件在意的看看。' : '',
              detail,
            ].filter(Boolean).join('\n'), {
              followUpEnabled: settings.followUpEnabled,
              followUpIntervalMinutes: settings.followUpIntervalMinutes,
            }),
          });
          terminal = result.terminalCode;
          outcome = terminal === 'COMPLETED' ? 'completed' : 'failed';
        } finally {
          if (claimed) {
            const [proof] = await deps.chat.listAgentActivityEvidence([runId]);
            const followUp = await repository().finish(runId, new Date().toISOString(),
              execution.signal.aborted ? 'interrupted' : outcome, proof?.firstVisibleAt ?? null);
            if (followUp) await reconcileAIScheduleProjections();
          }
        }
      }, controller.signal);
      if (admission.status !== 'ran') deferralReason = admission.status === 'chat_busy' ? 'chat_busy' : 'schedule_pending';
    } finally {
      active.delete(runId);
      signal.removeEventListener('abort', abort);
    }
  } finally {
    // 聊天或日程占用了机会时，在下一个执行冲突复核窗口重新评估，避免立即反复申请同一会话。
    if (startup) {
      if ((attempted || signal.aborted) && !claimed) {
        deferred.set(aiId, { anchor, until: Date.now() + CONFLICT_REVIEW_DELAY_MS, reason: deferralReason });
      } else deferred.delete(aiId);
      // 纯后台启动时没有页面再来排程。必须在本次 Worker 交还执行权之前登记下一次复核。
      await refreshLongingReview();
    }
  }
  return terminal;
}

export async function recentActivities(aiId?: string, before?: RecentActivity) {
  const rows = await repository().recent(aiId, before);
  const page = rows.slice(0, 40);
  const runIds = page.flatMap(row => row.runId ? [row.runId] : []);
  const [evidence, actions] = await Promise.all([
    dependencies().chat.listAgentActivityEvidence(runIds), dependencies().chat.listActivityActions(runIds),
  ]);
  const proofs = new Map(evidence.map(proof => [proof.runId, proof]));
  return { hasMore: rows.length > page.length, items: page.map(row => ({
    ...row, actions: actions.filter(action => action.runId === row.runId).map(action => action.text),
    proof: row.runId ? proofs.get(row.runId) : undefined,
  })) };
}
