import type { AIProtocolRejectionReason } from '@platform/ai';

/** 自主唤醒的显式静默信号；只匹配整段最终正文，不解释自然语言。 */
export const AUTONOMOUS_SILENT_REPLY = '[[NO_MESSAGE]]';

export function isAutonomousSilentReply(text: string): boolean {
  return text.trim() === AUTONOMOUS_SILENT_REPLY;
}

export const PRIVATE_CHAT_SILENCE_INSTRUCTION =
  `如果这轮选择保持沉默，正文第一行只写 ${AUTONOMOUS_SILENT_REPLY}，第二行写一句简短理由。理由不会作为聊天消息发送，会留在记录里供你在后续单聊中回顾。不要添加其它正文，也不要用这个格式发送普通消息。`;

export function readPrivateChatSilenceReason(text: string): string | null {
  const lines = text.trim().split(/\r?\n/);
  return lines.length === 2 && lines[0] === AUTONOMOUS_SILENT_REPLY
    ? lines[1].trim() || null
    : null;
}

export function privateChatSilenceRejectionReason(turn: {
  assistantText: string;
  finishReason: string;
  toolCalls: readonly unknown[];
}): AIProtocolRejectionReason | null {
  if (turn.finishReason === 'cancelled') return null;
  const text = turn.assistantText.trim();
  const stoppedEarly = turn.finishReason === 'length' || turn.finishReason === 'content_filter';
  if (text.startsWith(AUTONOMOUS_SILENT_REPLY)) {
    if (turn.toolCalls.length > 0) return 'private_silence_with_tools';
    if (stoppedEarly) return 'private_silence_truncated';
    if (!readPrivateChatSilenceReason(text)) return 'private_silence_missing_reason';
    return null;
  }
  // 少量方括号也可能是正文；截断或已经出现标记字母时按残缺的控制输出处理。
  if (text.length > 0 && AUTONOMOUS_SILENT_REPLY.startsWith(text) && (stoppedEarly || text.length > 2)) {
    return 'private_silence_partial_marker';
  }
  return null;
}

export function isInvalidPrivateChatSilence(turn: {
  assistantText: string;
  finishReason: string;
  toolCalls: readonly unknown[];
}): boolean {
  return privateChatSilenceRejectionReason(turn) !== null;
}
