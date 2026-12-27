/** AI 资料卡字段草稿与校验；每个字段独立提交到助手设置。 */
import type { AIProfile } from '../../domain/AIProfile';
import type { AIAssistantSettingsUpdate } from '../../domain/AssistantRepository';
import type { DraftCommit } from '@shared/ui/AutoSaveDraftEditor';

export const ASSISTANT_PROFILE_FIELDS = ['name', 'nickname', 'gender', 'age', 'other', 'signature'] as const;
export type AssistantProfileField = typeof ASSISTANT_PROFILE_FIELDS[number];

export const ASSISTANT_PROFILE_FIELD_LABELS: Record<AssistantProfileField, string> = {
  name: '用户名', nickname: '专属昵称', gender: '性别', age: '年龄', other: '其他', signature: '签名',
};

export const ASSISTANT_PROFILE_FIELD_PLACEHOLDERS: Record<AssistantProfileField, string> = {
  name: '填写用户名（最多 20 字）',
  nickname: '你的专属称呼，留空使用用户名',
  gender: '自由填写，例如女、男、霸王龙',
  age: '填写非负整数，也可以留空',
  other: '写下 AI 的身份、性格、关系与表达方式',
  signature: '写下一句 AI 的个性签名',
};

export function isAssistantProfileField(value: unknown): value is AssistantProfileField {
  return ASSISTANT_PROFILE_FIELDS.some((field) => field === value);
}

export function assistantProfileFieldValue(profile: AIProfile, field: AssistantProfileField): string {
  if (field === 'age') return profile.age === null ? '' : String(profile.age);
  if (field === 'other') return profile.systemPrompt ?? '';
  if (field === 'nickname') return profile.nickname ?? '';
  return profile[field];
}

export function parseAssistantProfileFieldDraft(
  field: AssistantProfileField,
  draft: { value: string },
  changed: readonly (keyof { value: string })[],
): DraftCommit<{ value: string }, AIAssistantSettingsUpdate> {
  const result: DraftCommit<{ value: string }, AIAssistantSettingsUpdate> = { patch: {}, accepted: [], errors: {} };
  if (!changed.includes('value')) return result;
  const raw = draft.value;
  if (field === 'name') {
    const value = raw.trim();
    if (!value) { result.errors.value = '用户名不能为空；这次修改尚未保存。'; return result; }
    if (Array.from(value).length > 20 || /[\r\n]/.test(value)) {
      result.errors.value = '用户名需为单行，最多 20 个字符；这次修改尚未保存。'; return result;
    }
    result.patch.name = value;
  } else if (field === 'nickname') {
    const value = raw.trim();
    if (Array.from(value).length > 20 || /[\r\n]/.test(value)) {
      result.errors.value = '专属昵称需为单行，最多 20 个字符；这次修改尚未保存。'; return result;
    }
    result.patch.nickname = value || null;
  } else if (field === 'gender') {
    result.patch.gender = raw.trim();
  } else if (field === 'age') {
    const value = raw.trim();
    if (!value) {
      result.patch.age = null;
    } else if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
      result.errors.value = '年龄请填写非负整数，或留空；不能包含文字、小数或特殊字符。'; return result;
    } else {
      result.patch.age = Number(value);
    }
  } else if (field === 'other') {
    // 保留正文与换行，不限制长度，也不在应用侧截断。
    result.patch.systemPrompt = raw;
  } else {
    result.patch.signature = raw.trim();
  }
  result.accepted.push('value');
  return result;
}
