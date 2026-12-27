import type { PromptPackRuntimeContext } from '@shared/prompt';
import type { AIReplyConfig } from './ChatReplyTypes';
import { generateReplyBody } from './GenerateReplyBody';

/** 邮件复用聊天的请求准备与模型执行，正文由调用方作为一封回信提交。 */
export async function runMailChatTurn(input: {
  sessionId: string;
  aiConfig: AIReplyConfig;
  currentInput: string;
  mail: NonNullable<PromptPackRuntimeContext['mail']>;
  runId: string;
  signal: AbortSignal;
  executionDeadlineAt: number;
}): Promise<string> {
  return generateReplyBody(input, {
    triggerSource: 'mail', triggerReason: 'user_mail',
    mail: input.mail,
  });
}
