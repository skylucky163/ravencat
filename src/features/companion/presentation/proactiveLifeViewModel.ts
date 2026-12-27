/** 日历与日程详情的时间、终态及命令错误文案。 */
import type { ProactiveLifeCalendarRecord, ProactiveLifeCompletionDisposition } from '../domain/ProactiveLifeReadRepository';
import type { AIScheduleApplicationErrorCode } from '../application/AIScheduleApplication';
import type { AISchedule } from '../domain/AISchedule';
import type { AIScheduleRecurrence } from '../domain/AIScheduleTiming';

/** 未来一期从规则预览转为实际安排时保留显示身份；历史事实仍按自身 ID 区分。 */
export function proactiveLifeCalendarItemKey(entry: ProactiveLifeCalendarRecord): string {
  const identity = entry.kind === 'future' ? entry.item.seriesId ?? entry.item.sourceId : entry.item.sourceId;
  return `${entry.kind}:${identity}@${entry.item.plannedAt}`;
}

export function proactiveLifeRecurrenceLabel(recurrence: AIScheduleRecurrence): string {
  if (recurrence.frequency === 'daily') return '每天重复';
  if (recurrence.frequency === 'monthly') return `每月 ${recurrence.monthDay} 号重复`;
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  return `每周${recurrence.weekdays!.map(day => weekdays[day]).join('、')}重复`;
}


/** 将 read model 的稳定终态映射为用户可理解的历史状态。 */
export function proactiveLifeCompletionDispositionLabel(
  disposition: ProactiveLifeCompletionDisposition,
  modelResponded = false,
): string {
  const label = disposition === 'completed' ? '已执行'
    : disposition === 'cancelled' ? '已取消'
    : disposition === 'unexecuted' ? '未执行'
    : disposition === 'interrupted' ? '执行因故障中断' : '执行失误';
  return modelResponded && disposition !== 'completed' ? `AI 已响应 · ${label}` : label;
}

const scheduleResultMessages = new Map([
  ['MODEL_REQUEST_FAILED:network', '连接 AI 服务时发生网络错误，没能收到完整回复。'],
  ['MODEL_REQUEST_FAILED:timeout', '等了太久，AI 服务没有及时回复。'],
  ['MODEL_REQUEST_FAILED:auth', 'AI 服务拒绝了当前的访问凭证。'],
  ['MODEL_REQUEST_FAILED:permission', '当前账号没有权限使用这个 AI 服务。'],
  ['MODEL_REQUEST_FAILED:quota', 'AI 服务的余额或可用次数不足。'],
  ['MODEL_REQUEST_FAILED:service_busy', 'AI 服务当时太忙，没能回复。'],
  ['MODEL_REQUEST_FAILED:not_found', '当前配置的 AI 服务或模型找不到。'],
  ['MODEL_REQUEST_FAILED:param', 'AI 服务不接受当前的模型设置。'],
  ['MODEL_REQUEST_FAILED:request', 'AI 服务请求失败，没能完成回复。'],
  ['MODEL_REQUEST_FAILED', 'AI 服务请求失败，当时没有记录具体原因。'],
  ['MODEL_PROTOCOL_ERROR', 'AI 返回的内容有问题，这次没能完成。'],
  ['RUNTIME_UNAVAILABLE', '应用处理这次日程时出错，没能完成。'],
  ['execution_failed', '应用处理这次日程时出错，没能完成。'],
  ['dispatch_failed', '应用准备执行这次日程时出错，日程没有开始。'],
  ['execution_interrupted', '这次日程在完成前被中断。'],
  ['interrupted', '这次日程在完成前被中断。'],
  ['CANCELLED_BY_USER', '这次日程在完成前被停止。'],
  ['SUPERSEDED', '这次日程由更新的安排接替。'],
  ['tool_failed', 'AI 执行时有操作没能完成。'],
  ['expired', '计划时间过了 15 分钟仍未开始，这次日程已跳过。'],
  ['merged_chat', '这次日程已交给当前聊天一起处理。'],
  ['merged_schedule', '这次日程已并入另一条日程。'],
]);

export function describeProactiveLifeScheduleResult(schedule: AISchedule, resultReason: string | null, now: number): string | null {
  const reason = resultReason ?? schedule.cancelledReason ?? schedule.completionDisposition;
  if (reason) {
    const message = scheduleResultMessages.get(reason);
    if (message) return message;
  }
  switch (schedule.status) {
    case 'scheduled': return Date.parse(schedule.remindAt) <= now ? '已到计划时间，日程还没有开始。' : null;
    case 'claimed': return '日程正在执行。';
    case 'cancelled': return '这次日程已取消。';
    case 'consumed': return '这次日程已结束。';
  }
}


function pad2(value: number): string {
  return String(value).padStart(2, '0');
}


/** 本地时钟时间，例如 18:32。 */
export function formatProactiveLifeClock(isoTime: string): string {
  const date = new Date(isoTime);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}


/** 详情弹层使用的完整本地时间，例如 2026年9月12日 20:00。 */
export function formatProactiveLifeFullDateTime(isoTime: string): string {
  return `${formatProactiveLifeDate(isoTime)} ${formatProactiveLifeClock(isoTime)}`;
}

export function formatProactiveLifeDate(isoTime: string): string {
  const date = new Date(isoTime);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}


/**
 * AI Schedule 用户可理解的取消/编辑失败文案。
 * Domain 规则是最终裁决者（例如到点即不可取消），UI 只把失败 code 翻译成业务反馈。
 */
export function resolveAIScheduleCommandErrorMessage(
  code: AIScheduleApplicationErrorCode,
): string {
  switch (code) {
    case 'companion_disabled':
      return 'AI 日程已关闭，现有安排已暂停。';
    case 'not_found':
      return '这条日程已经不存在了。';
    case 'not_owner':
      return '这条日程不属于这位 AI。';
    case 'not_scheduled':
    case 'already_claimed':
      return '这条日程已经在执行或已结束，无法更改。';
    case 'already_past':
      return '这条日程已经过了执行时间，无法更改。';
    case 'invalid_time':
      return '日程时间无效。';
    case 'invalid_content':
      return '日程内容无效。';
    case 'invalid_source':
      return '日程来源对话无效。';
    case 'invalid_range':
      return '查询时间范围无效。';
    case 'stale_projection':
      return '日程已更新，请重新打开后再修改。';
    case 'not_claimed':
    case 'run_mismatch':
    case 'not_due':
    default:
      return '操作失败，请稍后重试。';
  }
}


/** UI 侧的取消按钮可见性预判；真正裁决仍以 cancel 命令的 Domain 错误为准。 */
export function canCancelAISchedule(
  schedule: Pick<AISchedule, 'status' | 'remindAt'>,
  now: Date,
): boolean {
  return schedule.status === 'scheduled' && Date.parse(schedule.remindAt) > now.getTime();
}
