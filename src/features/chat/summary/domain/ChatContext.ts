/** 同一投影决定摘要与尚未总结原文；对话计数，应用事件随所属范围交接。 */
import type { ChatMessage } from '../../messages/domain/ChatMessage';
import type { PromptModelReplay, PromptReplayTarget } from '@shared/prompt';
import type { ChatToolExecutionSnapshot } from '../../messages/domain/chatMessageMetadata';
import { formatChatFileReference } from '../../messages/domain/ChatAttachment';
import { buildChatCodeWorkReference } from '../../messages/domain/ChatCodeBlock';
import { buildChatSystemEventModelText, buildSessionPreviewTextFromMessage, buildVoiceMessageModelText, buildReplyQuoteModelText, getMessageAttachments, getMessageSticker, getMessageSharedRecord, getMessageSharedMoment, isCallStatusMessageMetadata, isCurrentRunOnlyToolExecution, isTogetherListeningMessageMetadata, parseMessageMetadata } from '../../messages/domain/chatMessageMetadata';
import { buildStickerModelText } from '../../messages/domain/ChatSticker';
import { buildSharedChatRecordText, type SharedChatRecord } from '../../messages/domain/SharedChatRecord';
import { buildSharedMomentText, type SharedMoment } from '../../messages/domain/SharedMoment';

export type ChatCanonicalCursor = readonly [string, number, number, number];
export interface ChatContextItem {
  cursor: ChatCanonicalCursor;
  messageId: number;
  kind: 'dialogue' | 'app_event';
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  logicalMessageId: string | null;
  /** 语音事实随原文传递，不能靠转写正文中的标签猜测。 */
  isVoiceMessage?: true;
  /** 流式原文可进入当轮上下文，但摘要游标不能越过仍会更新的条目。 */
  pending?: true;
  sharedRecord?: SharedChatRecord;
  sharedMoment?: SharedMoment;
  sharedComment?: string;
  /** 群共享投影只携带公开身份；原消息供当前输入的附件投影使用。 */
  actor?: { assistantId: string | null; agentId: string | null; name: string };
  message?: ChatMessage;
  groupPlanId?: string | null;
  modelReplay?: { messageIds: number[]; payload: PromptModelReplay };
}
export function projectChatContextMessage(message: ChatMessage, cursor: ChatCanonicalCursor, includePrivateDeclineReason?: boolean): ChatContextItem | null {
  if (message.status === 'sent' && message.deliveryStatus !== 'cancelled' && parseMessageMetadata(message)?.blockedScheduleMessage) {
    return { cursor, messageId: message.id, kind: 'dialogue', role: 'assistant',
      content: `[在用户拉黑你期间尝试发送] ${message.text || buildSessionPreviewTextFromMessage(message)}`,
      timestamp: message.createdAt, logicalMessageId: message.logicalMessageId ?? null };
  }
  const eventText = buildChatSystemEventModelText(message, includePrivateDeclineReason);
  if (eventText) return { cursor, messageId: message.id, kind: 'app_event', role: 'user',
    content: eventText, timestamp: message.createdAt, logicalMessageId: null,
    ...(message.status === 'streaming' ? { pending: true } : {}) };
  if (message.status !== 'sent' || message.deliveryStatus === 'cancelled'
    || (message.senderType !== 'user' && message.senderType !== 'assistant')) return null;
  const metadata = parseMessageMetadata(message);
  if (isCallStatusMessageMetadata(metadata)) return null;
  if (isTogetherListeningMessageMetadata(metadata)
    && !(message.isMe && metadata.phase === 'pending_ai_response')) return null;
  const sticker = getMessageSticker(message);
  const voice = buildVoiceMessageModelText(message);
  const sharedRecord = getMessageSharedRecord(message);
  const sharedMoment = getMessageSharedMoment(message);
  const text = sharedMoment ? buildSharedMomentText(sharedMoment) : sharedRecord ? buildSharedChatRecordText(sharedRecord, message.text) : voice || (sticker ? buildStickerModelText(sticker)
    : message.isMe ? buildSessionPreviewTextFromMessage(message) : buildChatCodeWorkReference(message) ?? message.text);
  // 历史原文携带按需读取的标识，附件正文仍由当前输入或单独读取工具提供。
  const attachmentReferences = getMessageAttachments(message).flatMap(attachment =>
    attachment.type === 'file'
      ? [formatChatFileReference(message.id, attachment)]
      : attachment.mediaAssetId ? [`图片：${attachment.fileName || '未命名图片'}；mediaAssetId=${attachment.mediaAssetId}`] : []);
  const content = [text, ...attachmentReferences].filter(Boolean).join('\n').trim();
  if (!content) return null;
  return { cursor, messageId: message.id, kind: 'dialogue', role: message.isMe ? 'user' : 'assistant',
    content: [buildReplyQuoteModelText(message), content].filter(Boolean).join('\n'),
    timestamp: message.createdAt, logicalMessageId: message.logicalMessageId ?? null,
    ...(voice !== null ? { isVoiceMessage: true as const } : {}),
    ...(sharedRecord ? { sharedRecord, sharedComment: message.text } : {}),
    ...(sharedMoment ? { sharedMoment } : {}) };
}

/** 只允许当前主会话中完整、同源的步骤替代展示投影。被摘要或清理过的半个步骤仍按可见事件提供。 */
export function attachChatModelReplays(items: ChatContextItem[], rows: ChatMessage[], target: PromptReplayTarget) {
  const visible = new Map(items.map(item => [item.messageId, item]));
  const segments = new Map<string, number[]>();
  const tools = new Map<string, { id: number; executions: readonly ChatToolExecutionSnapshot[] }>();
  for (const row of rows) {
    if (row.senderType === 'assistant' && row.logicalMessageId && (row.segmentTotal ?? 1) > 1
      && visible.get(row.id)?.kind === 'dialogue') {
      const ids = segments.get(row.logicalMessageId) ?? [];
      ids.push(row.id);
      segments.set(row.logicalMessageId, ids);
    }
    if (row.senderType === 'system' && row.turnRunId && visible.has(row.id)) {
      const metadata = parseMessageMetadata(row);
      if (metadata?.type === 'toolStatus' && metadata.toolExecutions) {
        tools.set(`${row.turnRunId}:${metadata.stepIndex}`, { id: row.id, executions: metadata.toolExecutions });
      }
    }
  }
  for (const row of rows) {
    if (!row.modelReplayJson) continue;
    const item = visible.get(row.id);
    if (!item || item.pending || (item.actor && item.actor.assistantId !== target.assistantId)) continue;
    const saved = JSON.parse(row.modelReplayJson);
    if (saved.assistantId !== target.assistantId || saved.endpoint !== target.endpoint || saved.model !== target.model) continue;
    const raw = saved.message;
    const message: PromptModelReplay['message'] = {};
    if (raw.content === null || typeof raw.content === 'string' || Array.isArray(raw.content)) message.content = raw.content;
    const native = raw.reasoning_content ?? raw.reasoning;
    if (typeof native === 'string') message.reasoning_content = native;
    if (Array.isArray(raw.reasoning_details)) message.reasoning_details = raw.reasoning_details;
    if (typeof raw.thought_signature === 'string') message.thought_signature = raw.thought_signature;
    if (typeof raw.thoughtSignature === 'string') message.thoughtSignature = raw.thoughtSignature;
    if (raw.extra_content?.google) message.extra_content = { google: raw.extra_content.google };
    const payload: PromptModelReplay = { message };
    const ids = row.senderType === 'assistant' && row.logicalMessageId && (row.segmentTotal ?? 1) > 1
      ? segments.get(row.logicalMessageId) : [row.id];
    if (!ids || ids.length !== (row.segmentTotal ?? 1)) continue;
    const messageIds = [...ids];
    if (raw.tool_calls?.length) {
      const tool = tools.get(`${row.turnRunId}:${saved.stepIndex}`);
      if (!tool || !Array.isArray(raw.tool_calls) || tool.executions.length !== raw.tool_calls.length) continue;
      const results: NonNullable<PromptModelReplay['results']> = [];
      for (const [index, call] of raw.tool_calls.entries()) {
        const outcome = tool.executions[index];
        if (call?.id !== outcome.toolCallId || call.function?.name !== outcome.name
          || typeof call.function.arguments !== 'string'
          || isCurrentRunOnlyToolExecution(outcome)
          || outcome.modelContent === undefined) break;
        results.push({ role: 'tool', tool_call_id: call.id, name: outcome.name, content: outcome.modelContent });
      }
      if (results.length !== raw.tool_calls.length) continue;
      // 无正文调用可能省略 content，不能借用工具状态卡片的文字填充 assistant 正文。
      if (message.content === undefined) message.content = null;
      message.tool_calls = raw.tool_calls;
      payload.results = results;
      if (tool.id !== row.id) messageIds.push(tool.id);
    } else if (row.senderType !== 'assistant') continue;
    item.modelReplay = { messageIds, payload };
  }
}

export function parseChatContextCursor(value: string | null): ChatCanonicalCursor | null {
  if (value === null) return null;
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || parsed.length !== 4 || typeof parsed[0] !== 'string'
    || !parsed.slice(1).every((item) => typeof item === 'number' && Number.isFinite(item))) throw new Error('摘要处理游标损坏');
  return parsed as unknown as ChatCanonicalCursor;
}
