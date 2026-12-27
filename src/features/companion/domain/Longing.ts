import type { DatabaseTransactionExecutor } from '@platform/persistence';

/** 时间是唯一能独立触发的信号。事件在领取时消费，查看分数不会改变它。 */
export const MINUTE = 60_000;
export const MIN_NATURAL_MINUTES = 5;
export const MAX_NATURAL_MINUTES = 1440;
export const DEFAULT_NATURAL_MINUTES = 1440;
/** 最后一次有效交流后的冷静期包含在自然积满时间内；时间分数在冷静期结束后才增长。 */
export const CONTACT_COOLDOWN_MS = MINUTE;
/** 两次思念自主行动之间的最小间隔；日程和未回复续轮不受此限制。 */
export const MIN_ACTION_INTERVAL_MS = 5 * MINUTE;
/** 聊天或日程占用执行权时，延后复核的最短间隔；与交流冷静期语义分开。 */
export const CONFLICT_REVIEW_DELAY_MS = 15 * MINUTE;

export function isNaturalMinutes(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= MIN_NATURAL_MINUTES && (value as number) <= MAX_NATURAL_MINUTES;
}

export const MAX_EXTRA = 70;

export interface LongingBlock {
  user: boolean;
  assistant: boolean;
}
export interface LongingItem {
  id: string;
  text: string;
  date?: string;
  leadHours?: number;
  link?: { type: 'memory' | 'protocol'; id: string };
  used?: boolean;
}
export interface LongingPreferences {
  disabled?: boolean;
  /** null 表示跟随全局默认自然积满时间。 */
  naturalMinutes: number | null;
  items: LongingItem[];
  weights: { moment: number; mail: number; block: number; expectation: number; date: number };
}
export const initialPreferences: LongingPreferences = {
  naturalMinutes: null, items: [], weights: { moment: 10, mail: 10, block: 20, expectation: 15, date: 30 },
};
export function normalizeLongingPreferences(
  raw: Partial<LongingPreferences> & { weights?: Partial<LongingPreferences['weights']> },
): LongingPreferences {
  return {
    ...raw,
    naturalMinutes: raw.naturalMinutes ?? null,
    items: Array.isArray(raw.items) ? raw.items : [],
    weights: { ...initialPreferences.weights, ...raw.weights },
  };
}
export function describeLongingBlockSummary(block: LongingBlock): string {
  if (block.user && block.assistant) return '互相拉黑';
  return block.user ? '被用户拉黑' : '已拉黑用户';
}
export function describeLongingBlockFact(block: LongingBlock): string {
  if (block.user && block.assistant) return '私聊正处于双方互相拉黑状态';
  return block.user ? '用户目前将你拉黑了' : '你目前将用户拉黑了';
}
export type LongingConfiguration = { disabled: boolean } | { naturalMinutes: number | null };
export interface LongingSettings { enabled: boolean; naturalMinutes: number }
export interface LongingState {
  aiId: string; sessionId: string | null; revision: number;
  settings: LongingSettings; preferences: LongingPreferences;
  start: number; contact: number; momentSeq: number; mailId: number;
  lastActionAt: number;
  running: boolean;
}
export interface SocialSignals {
  moment?: { seq: number; id: string };
  mailId?: number;
  block?: LongingBlock;
  posts: number;
  letters: number;
}
export const emptySocial: SocialSignals = { posts: 0, letters: 0 };

export interface LongingProfileSummary {
  aiId: string;
  disabled: boolean;
  naturalMinutes: number | null;
  activeItemCount: number;
  running: boolean;
}
export type LongingItemStatus = 'active' | 'upcoming' | 'used' | 'expired' | 'muted';

export function formatNaturalDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分钟`;
}

export function getLongingItemStatus(
  item: LongingItem,
  weights: LongingPreferences['weights'],
  now: number,
): LongingItemStatus {
  if (item.used) return 'used';
  if (!item.date) return weights.expectation > 0 ? 'active' : 'muted';
  if (weights.date <= 0) return 'muted';
  const at = Date.parse(item.date);
  const window = (item.leadHours ?? 24) * 60 * MINUTE;
  if (now >= at + window) return 'expired';
  if (now < at - window) return 'upcoming';
  return 'active';
}

export function resolveNaturalMinutes(state: LongingState): number {
  return state.preferences.naturalMinutes ?? state.settings.naturalMinutes;
}

function timing(state: LongingState) {
  const naturalMinutes = resolveNaturalMinutes(state);
  const period = naturalMinutes * MINUTE;
  const contact = state.contact;
  const anchor = Math.max(state.start, contact);
  // 最后一次有效交流后的 1 分钟冷静期包含在自然积满时间内：从交流时刻起算满分时刻，但冷静期内时间为 0。
  const accumulationStart = contact > 0 && contact >= state.start ? contact + CONTACT_COOLDOWN_MS : anchor;
  const fullAt = anchor + period;
  return { naturalMinutes, period, anchor, accumulationStart, fullAt, span: fullAt - accumulationStart };
}

function minimumIntervalDue(state: LongingState) {
  return state.lastActionAt ? state.lastActionAt + MIN_ACTION_INTERVAL_MS : 0;
}

/** 在其他信号全部满分时，也必须等足剩余的安静时间与最小行动间隔。 */
export function earliestLonging(state: LongingState) {
  const { accumulationStart, span } = timing(state);
  return Math.max(accumulationStart + Math.ceil(span * (100 - MAX_EXTRA) / 100), minimumIntervalDue(state));
}

export function scoreLonging(state: LongingState, social: SocialSignals, now: number) {
  const { preferences, settings } = state;
  const { naturalMinutes, accumulationStart, fullAt, span } = timing(state);
  const elapsed = Math.max(0, now - accumulationStart);
  const time = Math.min(100, elapsed * 100 / span);
  const { weights } = preferences;
  const blockWeight = weights.block ?? initialPreferences.weights.block;
  const moment = weights.moment && social.moment && social.moment.seq > state.momentSeq ? social.moment : undefined;
  const mailId = weights.mail && social.mailId && social.mailId > state.mailId ? social.mailId : undefined;
  const block = blockWeight > 0 && social.block && (social.block.user || social.block.assistant)
    ? { user: Boolean(social.block.user), assistant: Boolean(social.block.assistant) }
    : undefined;
  const items: LongingItem[] = [];
  let next = Math.max(fullAt, minimumIntervalDue(state));
  let dateRate = 0;
  let extra = (moment ? weights.moment : 0) + (mailId ? weights.mail : 0) + (block ? blockWeight : 0);
  for (const item of preferences.items) {
    if (item.used) continue;
    if (!item.date) {
      if (weights.expectation) { extra += weights.expectation; items.push(item); }
      continue;
    }
    const at = Date.parse(item.date);
    const window = (item.leadHours ?? 24) * 60 * MINUTE;
    const factor = 1 - Math.abs(now - at) / window;
    if (!weights.date || now >= at + window) continue;
    if (now < at - window) {
      next = Math.min(next, at - window);
      continue;
    }
    // 在下一个日期拐点之前，所有日期分数的变化率恒定。固定间隔采样可能完全错过短暂的满分。
    next = Math.min(next, now < at ? at : at + window);
    dateRate += (now < at ? 1 : -1) * weights.date / window;
    if (factor > 0) { extra += weights.date * factor; items.push(item); }
  }
  extra = Math.min(MAX_EXTRA, extra);
  const due = Math.max(accumulationStart + Math.ceil(span * (100 - extra) / 100), minimumIntervalDue(state));
  const ready = settings.enabled && !state.running && now >= due;
  if (now >= accumulationStart && now < due && dateRate > 0) {
    const remaining = Math.max(1, Math.ceil((100 - time - extra) / (100 / span + dateRate)));
    next = Math.min(next, Math.max(earliestLonging(state), now + remaining));
  }
  return { naturalMinutes, time, extra, score: settings.enabled ? (ready ? 100 : Math.min(99, Math.floor(time + extra))) : 0,
    ready, next: Math.min(next, due), items, moment, mailId, block };
}
export type LongingScore = ReturnType<typeof scoreLonging>;
export interface RecentActivity {
  id: string; aiId: string; at: string; runId: string | null;
  source: 'longing' | 'scheduled' | 'unanswered'; summary: string; status: string;
}

export type LongingClaimResult = 'claimed' | 'schedule_pending' | 'eligibility_changed';
export type LongingDeferralReason =
  | Exclude<LongingClaimResult, 'claimed'>
  | 'chat_busy' | 'source_unavailable' | 'review_interrupted';

export interface LongingRepository {
  settings(aiId?: string): Promise<LongingSettings>;
  profiles(now: number): Promise<LongingProfileSummary[]>;
  configure(aiId: string, patch: LongingConfiguration, now: number): Promise<void>;
  updateSettings(patch: Partial<LongingSettings>, now: number): Promise<void>;
  state(aiId: string, sessionId: string | null, now: number): Promise<LongingState | null>;
  edit(aiId: string, change: (preferences: LongingPreferences) => void, now: number): Promise<LongingPreferences>;
  canCommit(tx: DatabaseTransactionExecutor, runId: string): Promise<boolean>;
  claim(state: LongingState, score: LongingScore, runId: string, at: string): Promise<LongingClaimResult>;
  discardUnavailable(runId: string, state: LongingState): Promise<void>;
  finish(runId: string, at: string, outcome: string, visible: string | null): Promise<boolean>;
  interruptOrphans(active: string[], at: string): Promise<void>;
  recent(aiId: string | undefined, before?: { at: string; id: string }): Promise<RecentActivity[]>;
}
