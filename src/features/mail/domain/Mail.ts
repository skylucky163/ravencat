export const MAIL_SUBJECT_LIMIT = 120;
export const MAIL_BODY_LIMIT = 16_000;
export const MAIL_REPLY_TIMEOUT_MS = 540_000;
export const MAIL_REPLY_MIN_DELAY_MS = 5 * 60_000;
export const MAIL_REPLY_MAX_DELAY_MS = 30 * 60_000;

export interface MailMessage {
  id: number;
  threadId: string;
  assistantId: string;
  assistantName: string;
  subject: string;
  body: string;
  direction: 'to_assistant' | 'from_assistant';
  transport: 'in_app';
  createdAt: string;
  readAt: string | null;
  replyState: 'queued' | 'running' | 'replied' | 'failed' | null;
  replyError: string | null;
}

export type MailThreadMessage = MailMessage & { replyToId: number | null };

export type MailPreview = Pick<MailMessage,
  'id' | 'threadId' | 'assistantId' | 'assistantName' | 'subject' | 'direction' | 'createdAt' | 'readAt'
> & { bodyPreview: string };

export type AssistantMailSummary = Pick<MailMessage,
  'id' | 'threadId' | 'assistantId' | 'assistantName' | 'subject' | 'direction' | 'createdAt'
> & { senderAgentId: string | null; assistantRecipient: MailAssistant | null };

export type AssistantMailDetail = AssistantMailSummary & Pick<MailMessage, 'body'>;

export interface AssistantMailSearch {
  keyword?: string;
  from?: string;
  to?: string;
  beforeId?: number;
}

export const ASSISTANT_MAIL_PAGE_SIZE = 20;

export interface AssistantUnreadMailSummary {
  total: number;
  messages: Pick<MailMessage, 'id' | 'subject'>[];
}

export interface MailReplyAttempt {
  messageId: number;
  attempt: number;
}

export interface NewMail {
  threadId: string;
  assistantId: string;
  assistantName: string;
  subject: string;
  body: string;
  createdAt: string;
}

export interface MailAssistant {
  id: string;
  agentId: string;
  name: string;
}

export type NewAssistantMail = NewMail & { senderAgentId: string; assistantRecipient: MailAssistant | null };

export type AssistantMailSubmission =
  | { status: 'sent'; added: boolean }
  | { status: 'scheduled'; deliverAt: number };
