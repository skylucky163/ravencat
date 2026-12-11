import type { AgentToolExecutionContext, AgentToolExecutionResult, ToolDefinition } from '@shared/aiTools';
import { SEND_IN_APP_MAIL_TOOL } from '@shared/aiTools/mailToolNames';
import { throwIfAbortSignalAborted } from '@shared/runtime/abortSignal';
import { MAIL_BODY_LIMIT, MAIL_SUBJECT_LIMIT } from '../domain/Mail';
import { MailRecipientUnavailableError, sendMailFromAssistant } from './Mail';

interface SendInAppMailInput {
  recipient: string;
  subject: string;
  body: string;
  sendAt?: string;
}

export const SendInAppMailTool = {
  name: SEND_IN_APP_MAIL_TOOL,
  definition: {
    name: SEND_IN_APP_MAIL_TOOL,
    description: '发送一封新应用内邮件，支持定时发送。',
    parameters: {
      type: 'object',
      properties: {
        recipient: { type: 'string', minLength: 1, maxLength: 120, description: '收件人，user 表示当前用户，AI 使用身份池中的 Agent ID' },
        subject: { type: 'string', minLength: 1, maxLength: MAIL_SUBJECT_LIMIT, description: '邮件主题' },
        body: { type: 'string', minLength: 1, maxLength: MAIL_BODY_LIMIT, description: '邮件正文' },
        sendAt: { type: 'string', format: 'date-time', description: '可选。指定带时区的 ISO 8601 未来发送时间，例如 2030-01-01T09:23:00+08:00。省略时立即投递。' },
      },
      required: ['recipient', 'subject', 'body'],
      additionalProperties: false,
    },
  } satisfies ToolDefinition,
  async execute({ recipient, subject, body, sendAt }: SendInAppMailInput, context: AgentToolExecutionContext): Promise<AgentToolExecutionResult<{ recipient: string; sendAt?: string }>> {
    throwIfAbortSignalAborted(context.abortSignal);
    const deliverAt = sendAt === undefined ? undefined : Date.parse(sendAt);
    if (deliverAt !== undefined && (!Number.isFinite(deliverAt) || deliverAt <= Date.now())) {
      return { status: 'error', code: 'INVALID_MAIL_SEND_TIME', retryable: false, modelContent: '定时发送时间须晚于现在，请重新选择时间。' };
    }
    try {
      const submission = await sendMailFromAssistant({ recipient, subject, body, deliverAt, assistantId: context.task.assistantId,
        operationId: JSON.stringify([context.runId, context.toolCallId]) });
      if (submission.status === 'scheduled') {
        const scheduledAt = new Date(submission.deliverAt).toISOString();
        return { status: 'success', data: { recipient, sendAt: scheduledAt }, modelContent: `已设定邮件发送时间为 ${scheduledAt}。` };
      }
      return { status: 'success', data: { recipient }, modelContent: '邮件已投递。' };
    } catch (error) {
      if (error instanceof MailRecipientUnavailableError) {
        return { status: 'error', code: 'MAIL_RECIPIENT_UNAVAILABLE', retryable: false, modelContent: error.message };
      }
      throw error;
    }
  },
};
