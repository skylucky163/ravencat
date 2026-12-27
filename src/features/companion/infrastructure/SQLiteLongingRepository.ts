import { databaseCoordinator, type DatabaseTransactionExecutor } from '@platform/persistence';
import {
  describeLongingBlockSummary, getLongingItemStatus, initialPreferences, isNaturalMinutes,
  MAX_NATURAL_MINUTES, MIN_NATURAL_MINUTES, normalizeLongingPreferences,
  type LongingRepository, type RecentActivity,
} from '../domain/Longing';
import { AI_SCHEDULE_START_GRACE_MS } from '../domain/AISchedule';
import { isOrdinaryScheduleEnabled, readScheduleAvailability, startLongingFollowUp, stopAllFollowUps } from './AIScheduleTimingPersistence';

const db = () => databaseCoordinator.openTaskExecutor({ name: 'companion.longing', feature: 'companion', priority: 'runtime' });
type Profile = {
  start_ms: number; revision: number; preferences: string; moment_seq: number; mail_id: number; last_action_at: number;
};
type Settings = { enabled: number; natural_minutes: number };
const personalOff = "json_extract(preferences, '$.disabled') IS 1";
const settingsQuery = 'SELECT enabled,natural_minutes FROM raven_cat_longing_settings WHERE id=1';

function assertNaturalMinutes(value: unknown): asserts value is number {
  if (!isNaturalMinutes(value)) {
    throw new Error(`自然积满时间必须为 ${MIN_NATURAL_MINUTES} 至 ${MAX_NATURAL_MINUTES} 分钟的整数`);
  }
}

async function ensureProfile(tx: DatabaseTransactionExecutor, aiId: string, now: number) {
  await tx.runAsync(`INSERT OR IGNORE INTO raven_cat_longing_profiles(ai_id,start_ms,preferences)
    SELECT id,?,? FROM ai_assistants WHERE id=? AND deleted_at IS NULL`,
  [now, JSON.stringify(initialPreferences), aiId]);
}

export const longingRepository: LongingRepository = {
  async settings(aiId) {
    const row = (await db().getFirstAsync<Settings>(`SELECT enabled AND NOT EXISTS (
      SELECT 1 FROM raven_cat_longing_profiles WHERE ai_id=? AND ${personalOff}
    ) AS enabled,natural_minutes FROM raven_cat_longing_settings WHERE id=1`, [aiId ?? null]))!;
    return { enabled: Boolean(row.enabled), naturalMinutes: row.natural_minutes };
  },
  async profiles(now) {
    const rows = await db().getAllAsync<{ ai_id: string; preferences: string; running: number }>(
      `SELECT p.ai_id,p.preferences,
        EXISTS (SELECT 1 FROM raven_cat_longing_runs r WHERE r.ai_id=p.ai_id AND r.ended_at IS NULL) AS running
       FROM raven_cat_longing_profiles p
       JOIN ai_assistants a ON a.id=p.ai_id
       WHERE a.deleted_at IS NULL`,
    );
    return rows.map(row => {
      const preferences = normalizeLongingPreferences(JSON.parse(row.preferences));
      const activeItemCount = preferences.items.filter(item => {
        const status = getLongingItemStatus(item, preferences.weights, now);
        return status === 'active' || status === 'upcoming';
      }).length;
      return {
        aiId: row.ai_id,
        disabled: Boolean(preferences.disabled),
        naturalMinutes: preferences.naturalMinutes,
        activeItemCount,
        running: Boolean(row.running),
      };
    });
  },
  updateSettings(patch, now) {
    if (patch.naturalMinutes !== undefined) assertNaturalMinutes(patch.naturalMinutes);
    return db().withExclusiveTransactionAsync(async tx => {
      const current = (await tx.getFirstAsync<Settings>(settingsQuery))!;
      const enabled = patch.enabled ?? Boolean(current.enabled);
      await tx.runAsync('UPDATE raven_cat_longing_settings SET enabled=?,natural_minutes=? WHERE id=1',
        [Number(enabled), patch.naturalMinutes ?? current.natural_minutes]);
      // 重启只重置自然计分起点，不能抹掉上一次行动的最短间隔。
      const enabling = Number(enabled && !current.enabled);
      await tx.runAsync(`UPDATE raven_cat_longing_profiles SET revision=revision+1,
        start_ms=CASE WHEN ? THEN ? ELSE start_ms END`, [enabling, now]);
      if (!enabled) {
        const at = new Date(now).toISOString();
        await tx.runAsync("UPDATE raven_cat_longing_runs SET ended_at=?,status='interrupted' WHERE ended_at IS NULL",
          [at]);
        if (current.enabled && !await isOrdinaryScheduleEnabled(tx)) await stopAllFollowUps(tx, at);
      }
    });
  },
  configure(aiId, patch, now) {
    if ('naturalMinutes' in patch && patch.naturalMinutes !== null) assertNaturalMinutes(patch.naturalMinutes);
    return db().withExclusiveTransactionAsync(async tx => {
      await ensureProfile(tx, aiId, now);
      // 用户可在总开关关闭时设置个人偏好。总开关恢复时不会清掉个人选择。
      const disabled = 'disabled' in patch ? patch.disabled : undefined;
      const updated = await tx.runAsync(`UPDATE raven_cat_longing_profiles SET
        preferences=json_set(preferences,?,json(?)), revision=revision+1,
        start_ms=CASE WHEN ${personalOff} AND ? THEN ? ELSE start_ms END
        WHERE ai_id=? AND EXISTS (SELECT 1 FROM ai_assistants WHERE id=? AND deleted_at IS NULL)`,
      ['naturalMinutes' in patch ? '$.naturalMinutes' : '$.disabled',
        JSON.stringify('naturalMinutes' in patch ? patch.naturalMinutes : patch.disabled),
        Number(disabled === false), now, aiId, aiId]);
      if (!updated.changes) throw new Error('找不到这位 AI');
      if (disabled) {
        await tx.runAsync("UPDATE raven_cat_longing_runs SET ended_at=?,status='interrupted' WHERE ai_id=? AND ended_at IS NULL",
          [new Date(now).toISOString(), aiId]);
      }
    });
  },
  async state(aiId, sessionId, now) {
    const query = `SELECT p.*,s.enabled AND NOT (${personalOff}) AS enabled,s.natural_minutes,c.contact_at,
      EXISTS (SELECT 1 FROM raven_cat_longing_runs r WHERE r.ai_id=p.ai_id AND r.ended_at IS NULL) AS running
      FROM raven_cat_longing_profiles p JOIN ai_assistants a ON a.id=p.ai_id
      JOIN raven_cat_longing_settings s ON s.id=1
      LEFT JOIN raven_cat_longing_contacts c ON c.session_id=? WHERE p.ai_id=? AND a.deleted_at IS NULL`;
    const read = () => db().getFirstAsync<Profile & Settings & { contact_at: string | null; running: number }>(query, [sessionId, aiId]);
    let row = await read();
    if (!row) {
      await db().withExclusiveTransactionAsync(tx => ensureProfile(tx, aiId, now));
      row = await read();
    }
    if (!row) return null;
    return { aiId, sessionId, settings: { enabled: Boolean(row.enabled), naturalMinutes: row.natural_minutes },
      revision: row.revision, preferences: normalizeLongingPreferences(JSON.parse(row.preferences)), start: row.start_ms,
      contact: row.contact_at ? Date.parse(row.contact_at) : 0, running: Boolean(row.running),
      momentSeq: row.moment_seq, mailId: row.mail_id, lastActionAt: row.last_action_at };
  },
  edit(aiId, change, now) {
    return db().withExclusiveTransactionAsync(async tx => {
      await ensureProfile(tx, aiId, now);
      const row = await tx.getFirstAsync<Profile>(`SELECT p.* FROM raven_cat_longing_profiles p JOIN ai_assistants a ON a.id=p.ai_id
        WHERE p.ai_id=? AND a.deleted_at IS NULL AND NOT (${personalOff}) AND EXISTS(SELECT 1 FROM raven_cat_longing_settings WHERE enabled=1)`, [aiId]);
      if (!row) throw new Error('思念引擎未开启或 AI 已不可用');
      const preferences = normalizeLongingPreferences(JSON.parse(row.preferences));
      change(preferences);
      await tx.runAsync('UPDATE raven_cat_longing_profiles SET preferences=?,revision=revision+1 WHERE ai_id=?',
        [JSON.stringify(preferences), aiId]);
      return preferences;
    });
  },
  async canCommit(tx, runId) {
    return !!await tx.getFirstAsync('SELECT 1 FROM raven_cat_longing_runs WHERE run_id=? AND ended_at IS NULL', [runId]);
  },
  claim(state, score, runId, at) {
    return db().withExclusiveTransactionAsync(async tx => {
      const { aiId, sessionId, preferences } = state;
      if (!sessionId || !score.ready) return 'eligibility_changed';
      const contact = await tx.getFirstAsync<{ contact_at: string }>('SELECT contact_at FROM raven_cat_longing_contacts WHERE session_id=?', [sessionId]);
      if ((contact ? Date.parse(contact.contact_at) : 0) !== state.contact) return 'eligibility_changed';
      // 只让位给本次确实到期的机会；未来安排与暂停的普通日程不占用当前机会。
      const availability = await readScheduleAvailability(tx);
      const scheduled = await tx.getFirstAsync(`SELECT 1 FROM raven_cat_ai_schedules WHERE owner_ai_id=? AND
        (status='claimed' OR (status='scheduled' AND (CASE trigger_kind WHEN 'scheduled' THEN ? ELSE ? END)
          AND julianday(remind_at) BETWEEN julianday(?) AND julianday(?))) LIMIT 1`,
      [aiId, Number(availability.scheduled), Number(availability.unanswered),
        new Date(Date.parse(at) - AI_SCHEDULE_START_GRACE_MS).toISOString(), at]);
      if (scheduled) return 'schedule_pending';
      const used = new Set(score.items.map(item => item.id));
      const items = preferences.items.map(item => used.has(item.id) ? { ...item, used: true } : item);
      const updated = await tx.runAsync(`UPDATE raven_cat_longing_profiles SET revision=revision+1,
        start_ms=?,last_action_at=?,preferences=?,moment_seq=?,mail_id=? WHERE ai_id=? AND revision=?
        AND NOT (${personalOff}) AND EXISTS(SELECT 1 FROM raven_cat_longing_settings WHERE enabled=1)
        AND EXISTS(SELECT 1 FROM ai_assistants WHERE id=? AND deleted_at IS NULL)
        AND NOT EXISTS(SELECT 1 FROM raven_cat_longing_runs WHERE ai_id=? AND ended_at IS NULL)`,
      [Date.parse(at), Date.parse(at), JSON.stringify({ ...preferences, items }), score.moment?.seq ?? state.momentSeq,
        score.mailId ?? state.mailId, aiId, state.revision, aiId, aiId]);
      if (!updated.changes) return 'eligibility_changed';
      await tx.runAsync('INSERT OR IGNORE INTO raven_cat_ai_schedule_wait(conversation_id) VALUES(?)', [sessionId]);
      const summary = [
        score.block && describeLongingBlockSummary(score.block),
        score.moment && '新时刻',
        score.mailId && '新来信',
        ...score.items.map(item => item.text),
      ]
        .filter(Boolean).join(' · ').slice(0, 160) || '有一阵子没联系了';
      await tx.runAsync(`INSERT INTO raven_cat_longing_runs(run_id,ai_id,session_id,started_at,status,summary,reply_revision)
        SELECT ?,?,?,?,'running',?,revision FROM raven_cat_ai_schedule_wait WHERE conversation_id=?`,
      [runId, aiId, sessionId, at, summary, sessionId]);
      return 'claimed';
    });
  },
  discardUnavailable(runId, state) {
    return db().withExclusiveTransactionAsync(async tx => {
      // 领取后正文失效，模型尚未启动。只撤销这次领取，不能覆盖用户后来修改的设置。
      const removed = await tx.runAsync('DELETE FROM raven_cat_longing_runs WHERE run_id=? AND ended_at IS NULL', [runId]);
      if (!removed.changes) return;
      await tx.runAsync(`UPDATE raven_cat_longing_profiles SET start_ms=?,last_action_at=?,preferences=?,moment_seq=?,mail_id=?,revision=revision+1
        WHERE ai_id=? AND revision=?`, [state.start, state.lastActionAt, JSON.stringify(state.preferences), state.momentSeq,
        state.mailId, state.aiId, state.revision + 1]);
    });
  },
  finish(runId, at, outcome, visible) {
    return db().withExclusiveTransactionAsync(async tx => {
      const run = await tx.getFirstAsync<{ ai_id: string; session_id: string; reply_revision: number; follow_up_stopped: number }>(
        'SELECT * FROM raven_cat_longing_runs WHERE run_id=? AND ended_at IS NULL', [runId]);
      if (!run) return false;
      await tx.runAsync('UPDATE raven_cat_longing_runs SET ended_at=?,status=? WHERE run_id=?', [at, outcome, runId]);
      await tx.runAsync('UPDATE raven_cat_longing_profiles SET start_ms=?,last_action_at=?,revision=revision+1 WHERE ai_id=?',
        [Date.parse(at), Date.parse(at), run.ai_id]);
      if (!visible || outcome !== 'completed' || run.follow_up_stopped) return false;
      return startLongingFollowUp(tx, { runId, conversationId: run.session_id, ownerAIId: run.ai_id,
        replyRevision: run.reply_revision, firstVisibleAt: visible, at });
    });
  },
  async interruptOrphans(active, at) {
    await db().runAsync(`UPDATE raven_cat_longing_runs SET status='interrupted',ended_at=?
      WHERE ended_at IS NULL AND run_id NOT IN (SELECT value FROM json_each(?))`, [at, JSON.stringify(active)]);
  },
  recent(aiId, before) {
    return db().getAllAsync<RecentActivity>(`SELECT * FROM (
      SELECT run_id AS id,ai_id AS aiId,started_at AS at,run_id AS runId,'longing' AS source,summary,status
        FROM raven_cat_longing_runs
      UNION ALL SELECT schedule_id,owner_ai_id,COALESCE(claimed_at,cancelled_at,remind_at),claimed_by_run_id,trigger_kind,summary,
        CASE WHEN status='claimed' THEN 'running' WHEN completion_disposition='agent_terminal' THEN 'completed'
          WHEN completion_disposition='interrupted' THEN 'interrupted' ELSE 'skipped' END
        FROM raven_cat_ai_schedules WHERE status IN ('claimed','consumed') OR cancelled_reason IN ('expired','merged_chat','merged_schedule')
      ) WHERE aiId IN (SELECT id FROM ai_assistants WHERE deleted_at IS NULL)
        AND (? IS NULL OR aiId=?) AND (? IS NULL OR (at,id)<(?,?)) ORDER BY at DESC,id DESC LIMIT 41`,
    [aiId ?? null, aiId ?? null, before?.at ?? null, before?.at ?? null, before?.id ?? null]);
  },
};
