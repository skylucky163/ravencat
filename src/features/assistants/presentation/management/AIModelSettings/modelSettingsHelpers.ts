/** 角色模型输入边界：只转换实际修改字段，不生成整份 AIProfile。 */
import type { AIProfile } from '../../../domain/AIProfile';
import type { AIModelSettingsUpdate } from '../../../domain/AssistantRepository';
import type { DraftCommit, DraftErrors } from '@shared/ui/AutoSaveDraftEditor';
import { readDraftInteger, readDraftNumber } from '@shared/ui/draftValidation';
import {
  REASONING_EFFORT_LABELS, type ReasoningEffort, type ThinkingMode, type ThinkingPolicy, type resolveThinkingPlan,
} from '@platform/ai';

export interface ConnectionParams {
  temperature: number | null;
  topP: number | null;
  maxTokens: number | null;
  maxTokensField: AIProfile['maxTokensField'];
  thinkingMode: ThinkingMode;
  reasoningEffort: ReasoningEffort;
  thinkingPolicy?: ThinkingPolicy;
}
export interface ModelSettingsDraft {
  serviceConfigId: string;
  apiBaseUrl: string;
  apiKey: string;
  selectedModel: string;
  tempInput: string;
  topPInput: string;
  maxTokens: string;
  maxTokensField: AIProfile['maxTokensField'];
  enableTools: boolean;
  thinkingMode: ThinkingMode;
  reasoningEffort: ReasoningEffort;
}
export function getModelSettingsDraft(ai: AIProfile): ModelSettingsDraft {
  return {
    serviceConfigId: ai.serviceConfigId ?? '',
    apiBaseUrl: ai.apiBaseUrl ?? '', apiKey: ai.apiKey ?? '', selectedModel: ai.model,
    tempInput: ai.temperature === null ? '' : String(ai.temperature),
    topPInput: ai.topP === null ? '' : String(ai.topP), maxTokens: ai.maxTokens === null ? '' : String(ai.maxTokens),
    maxTokensField: ai.maxTokensField,
    enableTools: ai.enableTools, thinkingMode: ai.thinkingMode, reasoningEffort: ai.reasoningEffort,
  };
}
export function parseModelSettingsDraft(draft: ModelSettingsDraft, changed: (keyof ModelSettingsDraft)[]): DraftCommit<ModelSettingsDraft, AIModelSettingsUpdate> {
  const patch: AIModelSettingsUpdate = {};
  const accepted: (keyof ModelSettingsDraft)[] = [];
  const errors: DraftErrors<ModelSettingsDraft> = {};
  const numeric = {
    tempInput: { field: 'temperature', label: 'Temperature', min: 0, max: 2 },
    topPInput: { field: 'topP', label: 'Top P', min: 0, max: 1 },
  } as const;
  for (const key of changed) {
    if (key === 'tempInput' || key === 'topPInput') {
      const spec = numeric[key];
      const parsed = readDraftNumber(draft[key], spec.label, spec.min, spec.max, true);
      if (parsed.error) { errors[key] = parsed.error; continue; }
      patch[spec.field] = parsed.value;
    } else if (key === 'maxTokens') {
      const parsed = readDraftInteger(draft.maxTokens, 'Max Tokens', true);
      if (parsed.error) { errors[key] = parsed.error; continue; }
      patch.maxTokens = parsed.value;
    } else if (key === 'maxTokensField') {
      patch.maxTokensField = draft.maxTokensField;
    } else if (key === 'serviceConfigId') {
      patch.serviceConfigId = draft.serviceConfigId || null;
    } else if (key === 'selectedModel') {
      if (!draft.selectedModel.trim()) {
        errors.selectedModel = '请填写或选择模型。';
        continue;
      }
      patch.model = draft.selectedModel.trim();
    } else if (key === 'apiBaseUrl' || key === 'apiKey') {
      patch[key] = draft[key].trim();
    } else if (key === 'enableTools') {
      patch.enableTools = draft.enableTools;
    } else if (key === 'thinkingMode') {
      patch.thinkingMode = draft.thinkingMode;
    } else if (key === 'reasoningEffort') {
      patch.reasoningEffort = draft.reasoningEffort;
    }
    accepted.push(key);
  }
  return { patch, accepted, errors };
}

export type ThinkingPlan = ReturnType<typeof resolveThinkingPlan>;
interface ThinkingPlanParameters {
  enable_thinking?: boolean;
  thinking?: { type?: string };
  reasoning?: { enabled?: boolean; exclude?: boolean; effort?: string };
  reasoning_effort?: string;
}

function hasSwitchParam(plan: ThinkingPlan, enabled: boolean): boolean {
  const params = plan.parameters as ThinkingPlanParameters;
  if (enabled) {
    return params.enable_thinking === true || params.thinking?.type === 'enabled' || params.reasoning?.enabled === true;
  }
  return params.enable_thinking === false || params.thinking?.type === 'disabled'
    || params.reasoning?.enabled === false || params.reasoning_effort === 'none';
}

function effortParamNote(plan: ThinkingPlan): string {
  const params = plan.parameters as ThinkingPlanParameters;
  const sendsEffort = plan.effectiveEffort !== 'auto'
    && (typeof params.reasoning_effort === 'string' || typeof params.reasoning?.effort === 'string');
  return sendsEffort ? `请求携带强度参数（${plan.effectiveEffort}）。` : '';
}

/** 只按 resolveThinkingPlan 的实际参数与能力说明效果，不复写模型或域名判断，也不改写偏好。 */
export function describeThinkingMode(plan: ThinkingPlan, thinkingMode: ThinkingMode): string {
  if (plan.alwaysOn) {
    const preference = thinkingMode === 'off' ? '关闭' : '服务商默认';
    return '当前模型固定开启思考，可单独调节强度。'
      + (thinkingMode === 'on' ? '' : `已保留「${preference}」偏好，换回支持开关的模型后恢复。`);
  }
  if (thinkingMode === 'default') {
    return `请求不发送思考开关。服务商决定是否思考、是否返回思考文字。${effortParamNote(plan)}`;
  }
  if (thinkingMode === 'on') {
    if (hasSwitchParam(plan, true)) {
      return `请求发送开启思考参数，服务商可能不返回思考文字。${effortParamNote(plan)}`;
    }
    const params = plan.parameters as ThinkingPlanParameters;
    const excludeNote = params.reasoning?.exclude === false ? '已请求保留思考内容。' : '';
    return `未发送强制开启开关，是否思考由服务商决定。${excludeNote}${effortParamNote(plan)}`;
  }
  if (hasSwitchParam(plan, false)) {
    return '请求发送关闭思考参数。';
  }
  return '当前模型未发送关闭思考参数，实际是否思考由服务商决定。';
}

export function describeReasoningEffort(plan: ThinkingPlan, selected: ReasoningEffort, model: string): string {
  const supported = plan.effortOptions.length > 1;
  if (!model) return '请先选择模型。';
  if (plan.thinkingDisabled === true) return '本次不发送所选强度。强度偏好会保留，切换模式后可继续使用。';
  if (!supported) return '当前请求不发送强度字段。强度偏好会保留。';
  if (selected === 'auto') return '不指定思考强度，由服务商决定。';
  const effectiveLabel = REASONING_EFFORT_LABELS[plan.effectiveEffort];
  const selectedLabel = REASONING_EFFORT_LABELS[selected];
  const mappingNote = plan.effectiveEffort !== selected
    ? `保留「${selectedLabel}」偏好，请求发送「${effectiveLabel}」（${plan.effectiveEffort}）。`
    : `请求发送「${effectiveLabel}」（${plan.effectiveEffort}）。`;
  if (plan.protocol === 'openrouter') {
    return `${mappingNote} OpenRouter 会按模型能力换算强度，不同偏好可能对应相同预算。`;
  }
  return `${mappingNote}服务商决定是否采用。`;
}
