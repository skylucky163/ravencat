/** 两个方向独立，只有发起方能修改自己的拉黑。 */
export interface DirectChatBlock {
  userAt: string | null;
  assistantAt: string | null;
}

export function isDirectChatBlocked(block: DirectChatBlock): boolean {
  return block.userAt !== null || block.assistantAt !== null;
}

export function describeDirectChatBlockForAssistant(block: DirectChatBlock): string {
  return [
    ...(block.userAt !== null ? ['用户已拉黑你。'] : []),
    ...(block.assistantAt !== null ? ['你已拉黑用户。'] : []),
  ].join('');
}

export function directChatBlockTip(actor: 'user' | 'assistant', blocked: boolean) {
  const subject = actor === 'user' ? '你' : '对方';
  const target = actor === 'user' ? '该 AI' : '你';
  return blocked ? `${subject}已拉黑${target}` : `${subject}已解除对${target}的拉黑`;
}
