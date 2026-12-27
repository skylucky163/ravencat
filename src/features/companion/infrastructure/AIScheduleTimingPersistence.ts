/** 与日程状态转换共用事务的重复推进和未回复等待，不拥有独立调度队列。 */
import type { DatabaseReadExecutor, DatabaseTransactionExecutor } from '@platform/persistence';
import { AI_SCHEDULE_START_GRACE_MS, createAISchedule, createAIScheduleFromRow, type AISchedule, type AIScheduleRow } from '../domain/AISchedule';
import { nextAIScheduleTime } from '../domain/AIScheduleTiming';

const SCHEDULE_ENABLED = 'EXISTS (SELECT 1 FROM raven_cat_companion_state WHERE desired_enabled=1)';
const LONGING_ENABLED = 'EXISTS (SELECT 1 FROM raven_cat_longing_settings WHERE enabled=1)';
const PERSONAL_LONGING_OFF = "json_extract(preferences, '$.disabled') IS 1";

export async function isOrdinaryScheduleEnabled(db: Pick<DatabaseReadExecutor, 'getFirstAsync'>) {
  return Boolean((await db.getFirstAsync<{ enabled: number }>(`SELECT ${SCHEDULE_ENABLED} AS enabled`))!.enabled);
}

export async function readScheduleAvailability(db: Pick<DatabaseReadExecutor, 'getFirstAsync'>) {
  const row = (await db.getFirstAsync<{ scheduled: number; longing: number; unanswered: number }>(`SELECT
    ${SCHEDULE_ENABLED} AS scheduled, ${LONGING_ENABLED} AS longing,
    (${SCHEDULE_ENABLED} OR ${LONGING_ENABLED}) AND EXISTS (
      SELECT 1 FROM raven_cat_contact_settings WHERE follow_up_enabled=1
    ) AS unanswered`))!;
  return { scheduled: Boolean(row.scheduled), longing: Boolean(row.longing), unanswered: Boolean(row.unanswered) };
}

/** 供工具暴露检查当前 AI 是否启用了未回复跟进（含在途续轮）。 */
export async function readFollowUpAvailability(
  db: Pick<DatabaseReadExecutor, 'getFirstAsync'>,
  ownerAIId?: string,
): Promise<boolean> {
  const row = (await db.getFirstAsync<{ available: number }>(`SELECT
    EXISTS (SELECT 1 FROM raven_cat_contact_settings WHERE id='default' AND follow_up_enabled=1)
    AND (${SCHEDULE_ENABLED}
      OR (${LONGING_ENABLED} AND NOT EXISTS (
        SELECT 1 FROM raven_cat_longing_profiles WHERE ai_id=? AND ${PERSONAL_LONGING_OFF}
      ))
      OR (${LONGING_ENABLED} AND EXISTS (
        SELECT 1 FROM raven_cat_ai_schedules
        WHERE owner_ai_id=? AND trigger_kind='unanswered' AND status IN ('scheduled','claimed')
      ))) AS available`, [ownerAIId ?? null, ownerAIId ?? null]))!;
  return Boolean(row.available);
}

/** 最后一个来源关闭或用户关闭跟进时，撤销旧回复代次，迟到的回合不能恢复等待。 */
export async function stopAllFollowUps(tx: DatabaseTransactionExecutor, at: string): Promise<void> {
  await tx.runAsync('DELETE FROM raven_cat_ai_schedule_unanswered');
  await tx.runAsync('UPDATE raven_cat_ai_schedule_wait SET revision=revision+1, active_run_id=NULL, silent_streak=0');
  await tx.runAsync(`UPDATE raven_cat_ai_schedules SET status='cancelled', cancelled_at=?,
    updated_at=? WHERE trigger_kind='unanswered' AND status='scheduled'`, [at, at]);
}

export async function insertSchedule(tx: DatabaseTransactionExecutor, schedule: AISchedule): Promise<void> {
  await tx.runAsync(`INSERT INTO raven_cat_ai_schedules (
    schedule_id,owner_ai_id,remind_at,summary,details,system_calendar,source_conversation_id,
    source_message_ids_json,source_excerpt,status,claimed_by_run_id,claimed_at,consumed_at,
    completion_disposition,cancelled_at,cancelled_reason,created_at,updated_at,
    recurrence_json,series_id,trigger_kind,conversation_id,reply_revision,longing_follow_up
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
    schedule.scheduleId,schedule.ownerAIId,schedule.remindAt,schedule.summary,schedule.details,
    schedule.systemCalendar ? 1 : 0,schedule.sourceConversationId,
    schedule.sourceMessageIds ? JSON.stringify(schedule.sourceMessageIds) : null,schedule.sourceExcerpt,
    schedule.status,schedule.claimedByRunId,schedule.claimedAt,schedule.consumedAt,
    schedule.completionDisposition,schedule.cancelledAt,schedule.cancelledReason,schedule.createdAt,schedule.updatedAt,
    schedule.recurrence ? JSON.stringify(schedule.recurrence) : null,schedule.seriesId,schedule.triggerKind,
    schedule.conversationId,schedule.replyRevision,Number(schedule.longingFollowUp),
  ]);
}

export async function advanceRecurrence(tx: DatabaseTransactionExecutor, schedule: AISchedule, at: string): Promise<void> {
  if (!schedule.recurrence) return;
  const next = nextAIScheduleTime(schedule.recurrence, new Date(Math.max(Date.parse(at), Date.parse(schedule.remindAt))).toISOString());
  if (!next) return;
  const seriesId = schedule.seriesId!;
  await insertSchedule(tx, createAISchedule({ ...schedule,
    scheduleId: `${seriesId}@${next}@${at}`, remindAt: next, status: 'scheduled',
    claimedByRunId: null, claimedAt: null, consumedAt: null, completionDisposition: null,
    cancelledAt: null, cancelledReason: null, conversationId: null, replyRevision: null,
    createdAt: at, updatedAt: at,
  }));
}

async function cancelPendingFollowUp(tx: DatabaseTransactionExecutor, conversationId: string, at: string, exceptId = ''): Promise<string[]> {
  // 撤销等待没有交接日程背景，沿用普通取消语义。仅返回本事务实际撤销的原生调度键。
  const cancelled = await tx.getAllAsync<{ schedule_id: string }>(`UPDATE raven_cat_ai_schedules SET status='cancelled', cancelled_at=?,
    updated_at=? WHERE conversation_id=? AND trigger_kind='unanswered' AND status='scheduled' AND schedule_id<>?
    RETURNING schedule_id`, [at, at, conversationId, exceptId]);
  return cancelled.map(row => row.schedule_id);
}

/** 发送、召唤和自主回复在各自事务内裁决回复事实，显式停止跟进直接撤销等待。 */
export async function acknowledgeScheduleReplyInTransaction(
  tx: DatabaseTransactionExecutor, conversationId: string, at: string,
  source?: { kind: 'manual_message' } | { kind: 'summon' | 'autonomous_reply'; inputAt: string },
): Promise<string[]> {
  if (source?.kind === 'manual_message') {
    // 偏好尚未启用或读取时可能没有设置行。只有用户保存了关闭才保留等待。
    const keepWaiting = await tx.getFirstAsync(
      "SELECT 1 FROM raven_cat_contact_settings WHERE id='default' AND stop_follow_up_on_manual_message=0",
    );
    if (keepWaiting) return [];
  }
  if (source && source.kind !== 'manual_message') {
    const waiting = (await tx.getFirstAsync<{ first_visible_at: string | null }>(
      'SELECT MIN(first_visible_at) AS first_visible_at FROM raven_cat_ai_schedule_unanswered WHERE conversation_id=?',
      [conversationId],
    ))!;
    // 自主首轮读到旧输入不能阻止它开启新的等待。只有本次联系之后的消息能回答它。
    if (!waiting.first_visible_at && source.kind === 'autonomous_reply') return [];
    if (waiting.first_visible_at && Date.parse(source.inputAt) < Date.parse(waiting.first_visible_at)) return [];
  }
  await tx.runAsync(`INSERT INTO raven_cat_ai_schedule_wait(conversation_id,revision,silent_streak) VALUES (?,1,0)
    ON CONFLICT(conversation_id) DO UPDATE SET revision=revision+1, active_run_id=NULL, silent_streak=0`, [conversationId]);
  await tx.runAsync('DELETE FROM raven_cat_ai_schedule_unanswered WHERE conversation_id=?', [conversationId]);
  return cancelPendingFollowUp(tx, conversationId, at);
}

export async function claimScheduleWait(tx: DatabaseTransactionExecutor, schedule: AISchedule, runId: string, conversationId: string, at: string): Promise<number | null> {
  await tx.runAsync('INSERT OR IGNORE INTO raven_cat_ai_schedule_wait(conversation_id) VALUES (?)', [conversationId]);
  const state = (await tx.getFirstAsync<{ revision: number }>('SELECT revision FROM raven_cat_ai_schedule_wait WHERE conversation_id=?', [conversationId]))!;
  if (schedule.triggerKind === 'unanswered') {
    const waiting = await tx.getFirstAsync('SELECT schedule_id FROM raven_cat_ai_schedule_unanswered WHERE conversation_id=? LIMIT 1', [conversationId]);
    if (!waiting || schedule.replyRevision !== state.revision) return null;
  }
  await cancelPendingFollowUp(tx, conversationId, at, schedule.scheduleId);
  await tx.runAsync('UPDATE raven_cat_ai_schedule_wait SET active_run_id=? WHERE conversation_id=?', [runId, conversationId]);
  return state.revision;
}

export interface FollowUpRunFacts {
  /** 本轮有已提交的有效工具操作；与可见私聊同属有效行动。 */
  hadAction?: boolean;
  /** 正常结束且没有行动，包括明确静默和仅有思考的空回合。 */
  countsAsSilence?: boolean;
}

export async function finishScheduleWait(
  tx: DatabaseTransactionExecutor, schedule: AISchedule, at: string, firstVisibleAt: string | null,
  facts: FollowUpRunFacts = {},
): Promise<void> {
  if (!schedule.conversationId) return;
  const state = await tx.getFirstAsync<{ revision: number; active_run_id: string | null; silent_streak: number }>(
    'SELECT revision,active_run_id,silent_streak FROM raven_cat_ai_schedule_wait WHERE conversation_id=?', [schedule.conversationId]);
  if (!state || state.revision !== schedule.replyRevision || state.active_run_id !== schedule.claimedByRunId) return;
  await tx.runAsync('UPDATE raven_cat_ai_schedule_wait SET active_run_id=NULL WHERE conversation_id=?', [schedule.conversationId]);
  const settings = (await tx.getFirstAsync<{
    can_follow_up: number; follow_up_interval_minutes: number; follow_up_max_silent_count: number;
  }>(
    `SELECT follow_up_enabled AND (${SCHEDULE_ENABLED} OR ${LONGING_ENABLED}) AS can_follow_up,
     follow_up_interval_minutes,follow_up_max_silent_count FROM raven_cat_contact_settings WHERE id='default'`))!;
  if (!settings.can_follow_up) return;
  const hadAction = Boolean(firstVisibleAt) || Boolean(facts.hadAction);
  if (hadAction) {
    await tx.runAsync('UPDATE raven_cat_ai_schedule_wait SET silent_streak=0 WHERE conversation_id=?', [schedule.conversationId]);
  }
  if (firstVisibleAt && schedule.triggerKind === 'scheduled') {
    await rememberUnansweredMessages(tx, schedule, firstVisibleAt);
  }
  const waiting = await tx.getFirstAsync<AIScheduleRow>(`SELECT s.* FROM raven_cat_ai_schedule_unanswered u
    JOIN raven_cat_ai_schedules s ON s.schedule_id=u.schedule_id WHERE u.conversation_id=?
    ORDER BY s.longing_follow_up, u.first_visible_at DESC, u.schedule_id LIMIT 1`, [schedule.conversationId]);
  if (!waiting) return;
  if (!hadAction && facts.countsAsSilence) {
    const streak = state.silent_streak + 1;
    if (streak >= settings.follow_up_max_silent_count) {
      // 沉默结束跟进，但没有产生新的联系事实。
      await tx.runAsync(`UPDATE raven_cat_ai_schedule_wait SET revision=revision+1, active_run_id=NULL, silent_streak=0
        WHERE conversation_id=?`, [schedule.conversationId]);
      await tx.runAsync('DELETE FROM raven_cat_ai_schedule_unanswered WHERE conversation_id=?', [schedule.conversationId]);
      return;
    }
    await tx.runAsync('UPDATE raven_cat_ai_schedule_wait SET silent_streak=? WHERE conversation_id=?',
      [streak, schedule.conversationId]);
  }
  // 普通日程静默时，原本来自思念的未回复消息并未变成有日程目的的新联系。
  const source = schedule.triggerKind === 'scheduled' && waiting.longing_follow_up === 1
    ? { ...createAIScheduleFromRow(waiting)!, replyRevision: schedule.replyRevision }
    : schedule;
  await insertFollowUp(tx, source, schedule.claimedByRunId!, at, settings.follow_up_interval_minutes);
}

/** 首次思念回合没有原日程。仅在发出私聊后，才以真实续轮作为等待记录的关联日程。 */
export async function startLongingFollowUp(tx: DatabaseTransactionExecutor, input: {
  runId: string; ownerAIId: string; conversationId: string; replyRevision: number; firstVisibleAt: string; at: string;
}): Promise<boolean> {
  const settings = await tx.getFirstAsync<{ minutes: number }>(`SELECT c.follow_up_interval_minutes AS minutes
    FROM raven_cat_contact_settings c JOIN raven_cat_ai_schedule_wait w ON w.conversation_id=?
    WHERE c.id='default' AND c.follow_up_enabled=1 AND w.revision=? AND w.active_run_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM raven_cat_ai_schedules s WHERE s.conversation_id=w.conversation_id
        AND s.trigger_kind='unanswered' AND s.status='scheduled' AND julianday(s.remind_at)>=julianday(?))`,
  [input.conversationId, input.replyRevision, new Date(Date.parse(input.at) - AI_SCHEDULE_START_GRACE_MS).toISOString()]);
  if (!settings) return false;
  await tx.runAsync('UPDATE raven_cat_ai_schedule_wait SET silent_streak=0 WHERE conversation_id=?', [input.conversationId]);
  const schedule = await insertFollowUp(tx, {
    ownerAIId: input.ownerAIId, conversationId: input.conversationId, replyRevision: input.replyRevision, longingFollowUp: true,
    summary: '主动联系后等待回复', details: '结合上次主动联系以来的聊天，自行决定是否继续。',
    sourceConversationId: null, sourceMessageIds: null, sourceExcerpt: null,
  }, input.runId, input.at, settings.minutes);
  await rememberUnansweredMessages(tx, schedule, input.firstVisibleAt);
  return true;
}

async function insertFollowUp(tx: DatabaseTransactionExecutor, source: Pick<AISchedule,
  'ownerAIId' | 'conversationId' | 'replyRevision' | 'longingFollowUp' | 'summary' | 'details' |
  'sourceConversationId' | 'sourceMessageIds' | 'sourceExcerpt'>, runId: string, at: string, interval: number) {
  const schedule = createAISchedule({ ...source, scheduleId: `unanswered:${runId}`,
    remindAt: new Date(Date.parse(at) + interval * 60_000).toISOString(),
    triggerKind: 'unanswered', systemCalendar: false,
    recurrence: null, seriesId: null, status: 'scheduled', claimedByRunId: null, claimedAt: null,
    consumedAt: null, completionDisposition: null, cancelledAt: null, cancelledReason: null,
    createdAt: at, updatedAt: at,
  });
  await insertSchedule(tx, schedule);
  return schedule;
}

/** 新日程接替旧执行时只交接已发消息，不延续旧执行权或重跑动作。 */
export async function rememberUnansweredMessages(tx: DatabaseTransactionExecutor, schedule: AISchedule, firstVisibleAt: string): Promise<void> {
  await tx.runAsync(`INSERT OR IGNORE INTO raven_cat_ai_schedule_unanswered(schedule_id,conversation_id,first_visible_at)
    VALUES (?,?,?)`, [schedule.scheduleId,schedule.conversationId,firstVisibleAt]);
  await tx.runAsync(`INSERT OR IGNORE INTO raven_cat_ai_schedule_unanswered(schedule_id,conversation_id,first_visible_at)
    SELECT c.schedule_id,?,? FROM raven_cat_ai_schedule_context c JOIN raven_cat_ai_schedules s ON s.schedule_id=c.schedule_id
    WHERE c.target_schedule_id=? AND c.reason='merged_schedule' AND s.trigger_kind='scheduled'`,
  [schedule.conversationId,firstVisibleAt,schedule.scheduleId]);
}
