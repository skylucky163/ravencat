/** 用已填写的 AI 资料生成模型人设；空项整行省略，头像等展示字段不进入提示词。 */
export interface AssistantPersonaFields {
  name?: string | null;
  gender?: string | null;
  age?: number | null;
  signature?: string | null;
  systemPrompt?: string | null;
}

export function formatAssistantPersona(fields: AssistantPersonaFields): string {
  const lines: string[] = [];
  const name = String(fields.name ?? '').trim();
  if (name) lines.push(`- 名称：${name}`);
  const gender = String(fields.gender ?? '').trim();
  if (gender) lines.push(`- 性别：${gender}`);
  if (fields.age !== null && fields.age !== undefined) lines.push(`- 年龄：${fields.age}`);
  const signature = String(fields.signature ?? '').trim();
  if (signature) lines.push(`- 签名：${signature}`);
  const other = fields.systemPrompt ?? '';
  if (other.trim()) lines.push(`- 其他：\n${other}`);
  return lines.length ? ['【AI 资料】', ...lines].join('\n') : '';
}
