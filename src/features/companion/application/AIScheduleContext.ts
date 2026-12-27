/** 将失效、归并与失败结果交给已有回合；没有主动执行入口。 */
import { getCompanionRuntimeDependencies } from './CompanionRuntimeDependencies';
import type { AIScheduleContextItem } from '../domain/AIScheduleContext';

function plannedTime(iso: string, today: Date): string {
  const date = new Date(iso);
  const day = date.toDateString() === today.toDateString()
    ? '今天'
    : `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `${day} ${hour}:${minute}`;
}

function describeOutcome(reason: string): string {
  // 归并也可能接手已经开始的日程，不能据此断言之前没有发生任何行动。
  switch (reason) {
    case 'merged_chat': return '这件事留到了这次聊天。';
    case 'merged_schedule': return '这件事和本次日程合在了一起。';
    case 'expired': return '当时错过了时间，已跳过。';
    case 'dispatch_failed': return '当时没能启动。';
    case 'tool_failed': return '当时有操作没成功。';
    case 'CANCELLED_BY_USER': return '用户当时停止了这次执行。';
    case 'SUPERSEDED': return '后来有了新的安排。';
    case 'interrupted':
    case 'execution_interrupted': return '这件事中途被打断了。';
    case 'MODEL_PROTOCOL_ERROR': return '当时的回复格式有误，没能完成。';
    case 'MODEL_REQUEST_FAILED:network': return '当时网络出了问题，没能完成回复。';
    case 'MODEL_REQUEST_FAILED:timeout': return '当时等到超时，没能完成回复。';
    default: return reason.startsWith('MODEL_REQUEST_FAILED')
      ? '当时服务请求失败，没能完成回复。'
      : '当时执行出错，没能完成。';
  }
}

function scheduleNotes(item: AIScheduleContextItem): string {
  if (item.reason !== 'merged_chat' && item.reason !== 'merged_schedule') return '';
  const notes = [];
  if (item.details !== item.summary) notes.push(`当时的备注：${item.details}`);
  if (item.sourceExcerpt) notes.push(`当时的对话：${item.sourceExcerpt}`);
  return notes.map(note => `\n  > ${note.replace(/\r\n?|\n/g, '\n  > ')}`).join('');
}

export async function loadAIScheduleContext(input: { ownerAIId: string; runId: string; targetScheduleId: string | null }): Promise<string> {
  const { repositories, chat } = getCompanionRuntimeDependencies();
  const schedules = repositories.aiSchedules;
  const now = new Date();
  // T1 / 新日程的宿主适配已提交背景交接；这里不重新承担执行恢复或 owner 裁决。
  const pending = await schedules.listPendingContext(input.ownerAIId, input.targetScheduleId);
  const states = new Map((await chat.listTurnStates([...new Set(pending.flatMap(item => item.presentedRunId ? [item.presentedRunId] : []))]))
    .map(state => [state.runId, state.status]));
  const acknowledge = pending.filter(item => item.presentedRunId !== null && states.get(item.presentedRunId) === 'committed');
  const present = pending.filter(item => item.presentedRunId === null || item.presentedRunId === input.runId
    || (states.get(item.presentedRunId) !== 'committed' && states.get(item.presentedRunId) !== 'active'));
  const items = await schedules.bindContext({ runId: input.runId, occurredAt: now.toISOString(), acknowledge, present });
  if (!items.length) return '';
  let text = '以下是你之前的安排，仅供参考。是否提起由你决定，已经做过的事不用重复。';
  let shown = 0;
  for (const item of items.slice(0, 20)) {
    const summary = item.summary.replace(/\s+/g, ' ');
    const brief = `\n- ${plannedTime(item.remindAt, now)}，你原本打算「${summary}」。${describeOutcome(item.reason)}`;
    const notes = scheduleNotes(item);
    const row = text.length + brief.length + notes.length <= 7_500
      ? brief + notes
      : `${brief}（备注已省略，可用 get_ai_schedule 查看，编号 ${item.scheduleId}）`;
    if (text.length + row.length > 7_500) break;
    text += row;
    shown++;
  }
  if (shown < items.length) {
    const first = items.reduce((time, item) => item.remindAt < time ? item.remindAt : time, items[0].remindAt);
    const last = items.reduce((time, item) => item.remindAt > time ? item.remindAt : time, items[0].remindAt);
    const from = plannedTime(first, now);
    const to = plannedTime(last, now);
    const range = from === to ? from : `${from} 至 ${to}`;
    text += `\n${range} 共 ${items.length} 项安排，另有 ${items.length - shown} 项未列出。如需了解，可用 list_ai_schedules 按日期查询。`;
  }
  return text;
}
