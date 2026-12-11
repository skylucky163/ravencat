import type { AgentToolExecutionContext, AgentToolExecutionResult, ToolDefinition } from '@shared/aiTools';
import { READ_IN_APP_MAIL_TOOL, SEARCH_IN_APP_MAIL_TOOL } from '@shared/aiTools/mailToolNames';
import { throwIfAbortSignalAborted } from '@shared/runtime/abortSignal';
import { ASSISTANT_MAIL_PAGE_SIZE, type AssistantMailSearch, type AssistantMailSummary } from '../domain/Mail';
import { readAssistantMail, searchAssistantMail } from './Mail';

const mailIdSchema = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const;

function mailMetadata({ id, threadId, subject, createdAt, direction, assistantId, assistantName, senderAgentId, assistantRecipient }: AssistantMailSummary) {
  const user = { type: 'user', name: '用户' } as const;
  const assistant = { type: 'assistant', id: assistantId, name: assistantName, ...(senderAgentId === null ? {} : { agentId: senderAgentId }) } as const;
  return {
    id, threadId, subject, createdAt,
    sender: direction === 'from_assistant' ? assistant : user,
    recipient: assistantRecipient ? { type: 'assistant' as const, ...assistantRecipient }
      : direction === 'from_assistant' ? user : assistant,
  };
}

type MailMetadata = ReturnType<typeof mailMetadata>;
type MailSearchPage = { messages: MailMetadata[]; nextBeforeId: number | null };
type MailDetail = MailMetadata & { body: string };

export const SearchInAppMailTool = {
  name: SEARCH_IN_APP_MAIL_TOOL,
  definition: {
    name: SEARCH_IN_APP_MAIL_TOOL,
    description: `按邮件主题或正文关键词、发送时间检索应用内邮件。省略筛选条件时浏览邮件列表，每页 ${ASSISTANT_MAIL_PAGE_SIZE} 封，nextBeforeId 对应下一页的 beforeId。`,
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '匹配邮件主题或正文中的文字' },
        from: { type: 'string', format: 'date-time', description: '最早发送时间，含时区的 ISO 8601 时间，包含该时刻' },
        to: { type: 'string', format: 'date-time', description: '最晚发送时间，含时区的 ISO 8601 时间，包含该时刻' },
        beforeId: { ...mailIdSchema, description: '上一页结果中的 nextBeforeId' },
      },
      additionalProperties: false,
    },
  } satisfies ToolDefinition,
  async execute(input: AssistantMailSearch, context: AgentToolExecutionContext): Promise<AgentToolExecutionResult<MailSearchPage>> {
    throwIfAbortSignalAborted(context.abortSignal);
    const from = input.from === undefined ? undefined : new Date(input.from);
    const to = input.to === undefined ? undefined : new Date(input.to);
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime())) || (from && to && from > to)) {
      return { status: 'error', code: 'INVALID_MAIL_TIME_RANGE', retryable: false, modelContent: '邮件查询时间范围无效。' };
    }
    const rows = await searchAssistantMail(context.task.assistantId, {
      keyword: input.keyword?.trim(), from: from?.toISOString(), to: to?.toISOString(), beforeId: input.beforeId,
    });
    const data = {
      messages: rows.slice(0, ASSISTANT_MAIL_PAGE_SIZE).map(mailMetadata),
      nextBeforeId: rows.length > ASSISTANT_MAIL_PAGE_SIZE ? rows[ASSISTANT_MAIL_PAGE_SIZE - 1].id : null,
    };
    return { status: 'success', data, modelContent: JSON.stringify(data), metadata: { modelContentForCurrentRunOnly: true } };
  },
};

export const ReadInAppMailTool = {
  name: READ_IN_APP_MAIL_TOOL,
  definition: {
    name: READ_IN_APP_MAIL_TOOL,
    description: '按邮件 ID 读取一封应用内邮件的主题、收发信息和完整正文。打开收到的 AI 来信会标记该封邮件已读。',
    parameters: {
      type: 'object',
      properties: { id: { ...mailIdSchema, description: '邮件列表中的 id' } },
      required: ['id'],
      additionalProperties: false,
    },
  } satisfies ToolDefinition,
  async execute(input: { id: number }, context: AgentToolExecutionContext): Promise<AgentToolExecutionResult<MailDetail>> {
    throwIfAbortSignalAborted(context.abortSignal);
    const mail = await readAssistantMail(context.task.assistantId, input.id);
    if (!mail) return { status: 'error', code: 'MAIL_NOT_FOUND', retryable: false, modelContent: '未找到该邮件。' };
    const data = { ...mailMetadata(mail), body: mail.body };
    return { status: 'success', data, modelContent: JSON.stringify(data), metadata: { modelContentForCurrentRunOnly: true } };
  },
};
