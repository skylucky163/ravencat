import type { AgentToolExecutionContext, AgentToolExecutionResult } from '@shared/aiTools';
import { throwIfAbortSignalAborted } from '@shared/runtime/abortSignal';
import { editLonging, getLongingSettings } from '../application/LongingEngine';
import { getCompanionRuntimeDependencies } from '../application/CompanionRuntimeDependencies';
import type { LongingPreferences } from '../domain/Longing';

type Args = {
  action: 'list' | 'add' | 'edit' | 'close' | 'weight';
  id?: string; text?: string; date?: string; lead_hours?: number;
  link_type?: 'memory' | 'protocol'; link_id?: string;
  signal?: keyof LongingPreferences['weights']; points?: number;
};

class InvalidItem extends Error {}

export const ManageLongingTool = {
  name: 'manage_longing',
  definition: {
    name: 'manage_longing',
    description: '记下你惦记的事，例如等对方告诉你面试结果。可附重要日期，事情结束后关闭。它会影响你何时想起对方，准时提醒请用日程。也可调整自己对各类信号的重视程度。',
    parameters: {
      type: 'object', additionalProperties: false, required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'edit', 'close', 'weight'] },
        id: { type: 'string', description: '编辑或关闭时填事项 ID' },
        text: { type: 'string', minLength: 1, maxLength: 160, description: '新增时填写事项及来由' },
        date: { type: 'string', description: '带时区的未来日期时间，不填表示普通期待事项' },
        lead_hours: { type: 'integer', minimum: 1, maximum: 720, description: '提前多少小时开始留意这个日期' },
        link_type: { type: 'string', enum: ['memory', 'protocol'], description: '可关联自己能读取的记忆或协议' },
        link_id: { type: 'string', description: '对应的记忆或协议 ID' },
        signal: { type: 'string', enum: ['moment', 'mail', 'block', 'expectation', 'date'] },
        points: { type: 'integer', minimum: 0, maximum: 30, description: '调整该类信号的分值，0 表示不计分' },
      },
    },
  },
  async execute(args: Args, context: AgentToolExecutionContext): Promise<AgentToolExecutionResult<unknown>> {
    throwIfAbortSignalAborted(context.abortSignal);
    const aiId = context.task.assistantId;
    const deps = getCompanionRuntimeDependencies();
    if (!(await getLongingSettings(aiId)).enabled) {
      return { status: 'error', code: 'DISABLED', retryable: false, modelContent: '思念引擎已关闭' };
    }
    try {
      const link = args.link_type && args.link_id ? { type: args.link_type, id: args.link_id } : undefined;
      if ((args.link_type || args.link_id) && (!link || !await deps.longing.linkedContent(aiId, link.type, link.id))) {
        throw new InvalidItem('请指定本人能读取的记忆或协议');
      }
      const newId = args.action === 'add' ? deps.generateAutonomousRunId() : undefined;
      const result = args.action === 'list'
        ? (await deps.repositories.longing.state(aiId, null, Date.now()))?.preferences
        : await editLonging(aiId, preferences => {
          throwIfAbortSignalAborted(context.abortSignal);
          const { items, weights } = preferences;
          if (args.action === 'weight') {
            if (!args.signal || args.points === undefined) throw new InvalidItem('请指定信号和分值');
            weights[args.signal] = args.points;
            return;
          }
          const index = items.findIndex(item => item.id === args.id);
          if (args.action !== 'add' && index < 0) throw new InvalidItem('请先查看当前事项，使用已有 ID');
          if (args.action === 'close') { items.splice(index, 1); return; }
          const previous = args.action === 'add' ? undefined : items[index];
          const text = (args.text ?? previous?.text)?.trim();
          if (!text) throw new InvalidItem('请填写期待的事情');
          if (args.date && (!/(?:Z|[+-]\d\d:\d\d)$/u.test(args.date) || !(Date.parse(args.date) > Date.now()))) {
            throw new InvalidItem('请填写带时区的未来时间');
          }
          if (items.some(item => item !== previous && item.text === text)) throw new InvalidItem('这件事已记下，修改请使用原 ID');
          const item = { ...previous, id: previous?.id ?? newId!, text, link: link ?? previous?.link,
            date: args.date ?? previous?.date, leadHours: args.lead_hours ?? previous?.leadHours };
          if (previous) items[index] = item;
          else items.push(item);
        });
      return { status: 'success', data: result, modelContent: JSON.stringify(result), metadata: { modelContentForCurrentRunOnly: true } };
    } catch (error) {
      if (!(error instanceof InvalidItem)) throw error;
      return { status: 'error', code: 'INVALID_ITEM', retryable: true, modelContent: error.message };
    }
  },
} as const;
