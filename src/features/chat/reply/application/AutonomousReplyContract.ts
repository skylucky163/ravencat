/** 自主唤醒的显式静默信号；只匹配整段最终正文，不解释自然语言。 */
export const AUTONOMOUS_SILENT_REPLY = '[[NO_MESSAGE]]';

export function isAutonomousSilentReply(text: string): boolean {
  return text.trim() === AUTONOMOUS_SILENT_REPLY;
}

export const PRIVATE_CHAT_SILENCE_INSTRUCTION =
  `如果这轮选择保持沉默，正文第一行只写 ${AUTONOMOUS_SILENT_REPLY}，第二行写一句简短理由。理由供你在后续单聊中回顾，不会发送给用户。不要添加其它正文，也不要用这个格式发送普通消息。`;

export function readPrivateChatSilenceReason(text: string): string | null {
  const lines = text.trim().split(/\r?\n/);
  return lines.length === 2 && lines[0] === AUTONOMOUS_SILENT_REPLY
    ? lines[1].trim() || null
    : null;
}

export function isInvalidPrivateChatSilence(turn: {
  assistantText: string;
  finishReason: string;
  toolCalls: readonly unknown[];
}): boolean {
  if (turn.finishReason === 'cancelled') return false;
  const text = turn.assistantText.trim();
  const stoppedEarly = turn.finishReason === 'length' || turn.finishReason === 'content_filter';
  if (text.startsWith(AUTONOMOUS_SILENT_REPLY)) {
    return !readPrivateChatSilenceReason(text) || stoppedEarly || turn.toolCalls.length > 0;
  }
  // 少量方括号也可能是正文；截断或已经出现标记字母时按残缺的控制输出处理。
  return text.length > 0 && AUTONOMOUS_SILENT_REPLY.startsWith(text) && (stoppedEarly || text.length > 2);
}
