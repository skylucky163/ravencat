import { randomUUID } from 'expo-crypto';
import { getAIAssistantById, listAIAssistantSummaries } from '@features/assistants';
import { postApplicationExecution } from '@platform/device';
import {
  MAIL_BODY_LIMIT, MAIL_REPLY_MAX_DELAY_MS, MAIL_REPLY_MIN_DELAY_MS, MAIL_REPLY_TIMEOUT_MS, MAIL_SUBJECT_LIMIT,
  type AssistantMailSearch, type MailAssistant, type MailMessage, type MailPreview, type MailReplyAttempt, type MailThreadMessage,
} from '../domain/Mail';
import type { MailRepository } from '../domain/MailRepository';

let configuredRepository: MailRepository | undefined;
type MailChange = 'content' | 'unread';
const listeners = new Set<(change: MailChange) => void>();

export function configureMailRepository(repository: MailRepository): void {
  configuredRepository = repository;
}

function repository(): MailRepository {
  if (!configuredRepository) throw new Error('邮件仓储尚未装配');
  return configuredRepository;
}

function emitMailChanged(change: MailChange = 'content'): void {
  for (const listener of listeners) listener(change);
}

export function subscribeMailChanged(listener: (change: MailChange) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function listMailPreviews(): Promise<MailPreview[]> {
  return repository().listPreviews();
}

export function listMailThread(threadId: string): Promise<MailThreadMessage[]> {
  return repository().listThread(threadId, new Date().toISOString());
}

export function searchAssistantMail(assistantId: string, search: AssistantMailSearch) {
  return repository().searchForAssistant(assistantId, search);
}

export function listAssistantUnreadMail(assistantId: string, limit: number) {
  return repository().listUnreadForAssistant(assistantId, limit);
}

export function readAssistantMail(assistantId: string, messageId: number) {
  return repository().readForAssistant(assistantId, messageId, new Date().toISOString());
}

export function countUnreadMail(): Promise<number> {
  return repository().countUnread();
}

export async function markMailRead(messageId: number): Promise<void> {
  if (await repository().markRead(messageId, new Date().toISOString())) emitMailChanged('unread');
}

export async function listMailRecipients() {
  return (await listAIAssistantSummaries()).filter(assistant => !assistant.isBlocked);
}

function normalizeLetter(subject: string, body: string) {
  subject = subject.trim();
  body = body.trim();
  if (!subject || !body) throw new Error('请填写邮件主题和正文');
  if (subject.length > MAIL_SUBJECT_LIMIT || body.length > MAIL_BODY_LIMIT) throw new Error('邮件主题或正文过长');
  return { subject, body };
}

type SendMailInput = { subject: string; body: string } & (
  { assistantIds: readonly string[]; threadId?: never } | { assistantId: string; threadId: string }
);

export async function sendMailToAssistants(input: SendMailInput): Promise<string[]> {
  const letter = normalizeLetter(input.subject, input.body);
  const recipientIds = 'assistantIds' in input ? [...new Set(input.assistantIds)] : [input.assistantId];
  if (recipientIds.length === 0) throw new Error('请至少选择一位收件人');
  const recipients = await Promise.all(recipientIds.map(async id => {
    const assistant = await getAIAssistantById(id);
    if (!assistant || assistant.isBlocked) throw new Error(
      assistant ? `「${assistant.nickname ?? assistant.name}」当前无法接收邮件` : '所选收件人已不存在',
    );
    return assistant;
  }));
  const now = Date.now();
  const letters = recipients.map(assistant => ({
    ...letter, threadId: input.threadId ?? randomUUID(),
    assistantId: assistant.id, assistantName: assistant.nickname?.trim() || assistant.name,
    createdAt: new Date(now).toISOString(),
  }));
  const attempts = await repository().sendToAssistants(letters, new Date(now + MAIL_REPLY_TIMEOUT_MS).toISOString(), input.threadId !== undefined);
  emitMailChanged();
  // 邮件已提交。回信交接的异常单独记录，避免发件方误以为需要重发原信。
  await Promise.all(attempts.map(attempt => wakeForMail(attempt).catch(error => {
    console.error('[Mail] 无法记录已发送邮件的回信唤醒结果', error);
  })));
  return letters.map(mail => mail.threadId);
}

export async function retryMailReply(messageId: number): Promise<void> {
  const now = Date.now();
  const attempt = await repository().retryReply(messageId, new Date(now).toISOString(), new Date(now + MAIL_REPLY_TIMEOUT_MS).toISOString());
  if (!attempt) return;
  emitMailChanged();
  await wakeForMail(attempt);
}

async function wakeForMail(attempt: MailReplyAttempt): Promise<void> {
  let accepted: boolean;
  try {
    accepted = await postApplicationExecution('mail', attempt, MAIL_REPLY_TIMEOUT_MS);
  } catch {
    accepted = false;
  }
  if (!accepted && await repository().failReply(attempt, '邮件已保存，暂时无法唤醒 AI，可重试')) emitMailChanged();
}

export async function sendMailFromAssistant(input: {
  assistantId: string; recipient: string; subject: string; body: string; operationId: string; deliverAt?: number;
}) {
  const letter = normalizeLetter(input.subject, input.body);
  const assistant = await getAIAssistantById(input.assistantId);
  if (!assistant || assistant.isBlocked) throw new Error('这个 AI 当前无法发送邮件');
  const assistantRecipient = input.recipient === 'user' ? null : await resolveMailAssistant(input.recipient);
  const submission = await repository().sendFromAssistant({
    ...letter, threadId: randomUUID(), assistantId: assistant.id,
    assistantName: assistant.nickname?.trim() || assistant.name, createdAt: new Date().toISOString(),
    senderAgentId: assistant.agentId, assistantRecipient,
  }, input.operationId, input.deliverAt);
  if (submission.status === 'sent' && submission.added && assistantRecipient === null) emitMailChanged('unread');
  return submission;
}

export async function deliverDueMail(): Promise<void> {
  if (await repository().deliverDue(Date.now())) emitMailChanged('unread');
}

export class MailRecipientUnavailableError extends Error {}

async function resolveMailAssistant(agentId: string): Promise<MailAssistant> {
  const recipient = (await listAIAssistantSummaries()).find(assistant => assistant.agentId === agentId);
  if (!recipient) throw new MailRecipientUnavailableError('未找到该 Agent ID 对应的收件人。');
  if (recipient.isBlocked) throw new MailRecipientUnavailableError('该 AI 当前无法接收邮件。');
  return { id: recipient.id, agentId: recipient.agentId, name: recipient.nickname?.trim() || recipient.name };
}

export async function executeMailReply(attempt: MailReplyAttempt, run: (input: {
  message: MailMessage; prior: MailMessage[];
}) => Promise<{ body: string; deliverImmediately: boolean }>): Promise<void> {
  const store = repository();
  const message = await store.claimReply(attempt, new Date().toISOString());
  if (!message) return;
  emitMailChanged();
  let body: string;
  let deliverImmediately = false;
  try {
    const prior = await store.readPriorThread(message.threadId, message.id, 30);
    const reply = await run({ message, prior });
    body = reply.body.trim();
    deliverImmediately = reply.deliverImmediately;
    if (!body) throw new Error('AI 没有生成回信，可重试');
  } catch (error) {
    if (await store.failReply(attempt, error instanceof Error ? error.message : 'AI 回信失败，可重试')) emitMailChanged();
    return;
  }
  const delay = MAIL_REPLY_MIN_DELAY_MS + Math.floor(Math.random() * (MAIL_REPLY_MAX_DELAY_MS - MAIL_REPLY_MIN_DELAY_MS + 1));
  const now = Date.now();
  // 已生效的工具结果需要立即说明；回填时间只保留邮件回复的时间观感。
  const deliverAt = deliverImmediately ? now - delay : now + delay;
  if (await store.completeReply(attempt, body, deliverAt) && deliverImmediately) await deliverDueMail();
}
