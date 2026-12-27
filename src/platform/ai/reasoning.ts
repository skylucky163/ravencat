/** 思考强度的协议边界；界面与请求共享能力表，自动表示不指定强度。 */
import type { ReasoningEffort } from './types';
export type { ReasoningEffort } from './types';
export type ThinkingMode = 'default' | 'on' | 'off';
export type ThinkingFormat = 'thinking' | 'enable_thinking' | 'reasoning_effort' | 'reasoning' | 'none';

/** 连接与原始模型 ID 已由角色仓储匹配。参数格式与角色的开关、强度偏好独立。 */
export interface ThinkingPolicy {
  format?: ThinkingFormat;
  supportedParameters?: readonly string[];
}

export const REASONING_EFFORTS: readonly ReasoningEffort[] = ['auto', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
  auto: '服务商默认', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高',
};

const DIRECT_THINKING_HOSTS = new Set([
  'api.openai.com', 'api.deepseek.com', 'api.moonshot.cn', 'api.moonshot.ai', 'api.kimi.com',
  'open.bigmodel.cn', 'api.z.ai', 'dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com',
  'generativelanguage.googleapis.com', 'api.anthropic.com', 'api.mistral.ai', 'api.x.ai',
]);
const OPENAI_OFFICIAL_URL = /^https:\/\/api\.openai\.com(?::443)?(?:\/v1)?\/*$/i;
const DASHSCOPE_URL = /^https:\/\/dashscope(?:-intl)?\.aliyuncs\.com(?::443)?(?:\/|$)/i;

function modelName(model: string): string { return model.toLowerCase().split('/').pop()!; }
function isOpenRouter(baseURL: string): boolean { return /^https?:\/\/openrouter\.ai(?:[/:]|$)/i.test(baseURL); }
type KimiEndpointKind = 'open-platform' | 'coding-plan';
type ReasoningProtocolKind = 'openrouter' | 'openai' | 'kimi-open-platform' | 'kimi-coding-plan' | 'dashscope' | 'generic';

const KIMI_THINKING_EFFORTS: readonly ReasoningEffort[] = ['auto', 'low', 'high', 'max'];

interface KimiModelContract {
  efforts: readonly ReasoningEffort[];
  fixedSampling: boolean;
}

/**
 * 只收录官方确认的端点与模型 ID；开放平台与 Coding Plan 模型命名不互通。
 * 开放平台 K3 固定采样（非 1.0/0.95 报错），Coding Plan 缺少固定采样证据，保留显式采样参数。
 */
const OFFICIAL_KIMI_CONTRACTS: Record<KimiEndpointKind, ReadonlyMap<string, KimiModelContract>> = {
  'open-platform': new Map(
    ['kimi-k3', 'kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed'].map((model): [string, KimiModelContract] => [
      model, { efforts: KIMI_THINKING_EFFORTS, fixedSampling: true },
    ]),
  ),
  // k3 / k3-256k 即将下线且关闭思考会被服务端换模型，同样只走不关闭的强度分支。
  'coding-plan': new Map(
    ['k3.2-flash', 'k3.1-pro', 'k3.1-pro-highspeed', 'k3', 'k3-256k'].map((model): [string, KimiModelContract] => [
      model, { efforts: KIMI_THINKING_EFFORTS, fixedSampling: false },
    ]),
  ),
};

/** 只认官方 host 与 /coding 路径，兼容可选 :443、/v1、尾斜杠；排除非默认端口、相似域名与无关路径。 */
function officialKimiEndpoint(baseURL: string): KimiEndpointKind | null {
  const url = baseURL.trim();
  if (/^https:\/\/api\.moonshot\.(?:cn|ai)(?::443)?(?:\/v1)?\/*$/i.test(url)) return 'open-platform';
  if (/^https:\/\/api\.kimi\.(?:com|ai)(?::443)?\/coding(?:\/v1)?\/*$/i.test(url)) return 'coding-plan';
  return null;
}

/** 连接层只识别协议方言，不假设同一连接下所有模型能力一致。 */
interface ReasoningConnectionProtocol {
  kind: ReasoningProtocolKind;
  kimiEndpoint: KimiEndpointKind | null;
  directThinkingHost: boolean;
  dashscopeParamHost: boolean;
}

function resolveConnectionProtocol(baseURL: string): ReasoningConnectionProtocol {
  const kimiEndpoint = officialKimiEndpoint(baseURL);
  let kind: ReasoningProtocolKind = 'generic';
  if (isOpenRouter(baseURL)) kind = 'openrouter';
  else if (kimiEndpoint) kind = kimiEndpoint === 'open-platform' ? 'kimi-open-platform' : 'kimi-coding-plan';
  else if (OPENAI_OFFICIAL_URL.test(baseURL.trim())) kind = 'openai';
  else if (DASHSCOPE_URL.test(baseURL.trim())) kind = 'dashscope';
  // 设置页草稿可能尚未构成合法 URL，不能因此中断渲染；完整请求地址仍由 BaseAIClient 校验。
  let hostname = '';
  try { hostname = new URL(baseURL).hostname; } catch { hostname = ''; }
  return {
    kind,
    kimiEndpoint,
    directThinkingHost: DIRECT_THINKING_HOSTS.has(hostname),
    dashscopeParamHost: baseURL.includes('dashscope'),
  };
}

/** 模型能力只描述当前模型在该连接上的已知限制与档位范围，不含用户偏好。 */
interface ModelThinkingCapability {
  alwaysOn: boolean;
  fixedSampling: boolean;
  effortOptions: readonly ReasoningEffort[];
  supportsToggle: boolean;
  openAIEffortFamily: boolean;
  canDisableEffort: boolean;
  supportsThinkingTypeParam: boolean;
  useEnableThinkingParam: boolean;
  mapsXhighToHigh: boolean;
}

function resolveEffortOptions(
  protocol: ReasoningConnectionProtocol,
  model: string,
  name: string,
  contract: KimiModelContract | undefined,
): readonly ReasoningEffort[] {
  if (!model) return ['auto'];
  if (protocol.kind === 'openrouter') return REASONING_EFFORTS;
  if (contract) return contract.efforts;
  if (/^gpt-4o(?:-|$)/.test(name) || name.includes('chat-latest') || (/-pro(?:-|$)/.test(name) && name.startsWith('gpt-'))
    || /^o1-(?:mini|preview)(?:-|$)/.test(name)) {
    return protocol.kind === 'openai' ? ['auto'] : REASONING_EFFORTS;
  }
  if (protocol.kimiEndpoint && /^kimi-k2\.(?:5|6|7-code)(?:-|$)/.test(name)) return ['auto'];
  if (protocol.kind === 'dashscope' && /^qwen-plus(?:-|$)/.test(name)) return ['auto'];
  let efforts: readonly ReasoningEffort[] = [];
  if (/^gpt-(?:6(?:\.1)?|5\.6)(?:-|$)/.test(name)) efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
  else if (/^gpt-5\.[2-5](?:-|$)/.test(name)) efforts = ['low', 'medium', 'high', 'xhigh'];
  else if (/^gpt-5\.1(?:-|$)/.test(name)) efforts = ['low', 'medium', 'high'];
  else if (/^gpt-5(?:-|$)/.test(name) && !name.includes('chat')) efforts = ['minimal', 'low', 'medium', 'high'];
  else if (/^(?:o1|o3|o4)(?:-|$)/.test(name) && !/(?:pro|preview)/.test(name)) efforts = ['low', 'medium', 'high'];
  else if (/^gpt-oss(?:-|$)/.test(name)) efforts = ['low', 'medium', 'high'];
  else if (/^deepseek-(?:v4(?:\.1)?|flash|pro)(?:-|$)/.test(name)) efforts = ['low', 'high', 'max'];
  else if (/^glm-5\.3(?:-|$)/.test(name)) efforts = ['low', 'high', 'max'];
  else if (/^glm-5\.2(?:-|$)/.test(name)) efforts = ['high', 'max'];
  else if (/^gemini-4-hydrogen(?:-|$)/.test(name)) efforts = ['low', 'medium', 'high', 'xhigh'];
  else if (/^gemini-4(?:[.-]|$)/.test(name)) efforts = ['low', 'medium', 'high'];
  else if (/^gemini-3(?:\.1)?-flash(?:-|$)/.test(name)) efforts = ['minimal', 'low', 'medium', 'high'];
  else if (/^gemini-3(?:\.1)?-pro(?:-|$)/.test(name)) efforts = ['low', 'high'];
  else if (/^gemini-2\.5(?:-|$)/.test(name)) efforts = ['low', 'medium', 'high'];
  return efforts.length ? ['auto', ...efforts] : REASONING_EFFORTS;
}

function resolveModelCapability(protocol: ReasoningConnectionProtocol, model: string): ModelThinkingCapability {
  const contract = protocol.kimiEndpoint
    ? OFFICIAL_KIMI_CONTRACTS[protocol.kimiEndpoint].get(model.toLowerCase())
    : undefined;
  const name = modelName(model);
  const qwenToggle = /^(?:qwen3(?:[.-]|$)|qwen-(?:plus|flash|turbo)(?:-|$))/.test(name)
    && !/(?:thinking|instruct|preview)/.test(name);
  const supportsToggle = qwenToggle || /^deepseek-(?:v(?:3\.[12]|4(?:\.1)?)|flash|pro)(?:-|$)/.test(name)
    || /^kimi-k2\.[56](?:-|$)/.test(name)
    || /^glm-(?:4\.[67]|5(?:\.[12])?)(?:-|$)/.test(name);
  return {
    alwaysOn: contract !== undefined,
    fixedSampling: contract?.fixedSampling === true,
    effortOptions: resolveEffortOptions(protocol, model, name, contract),
    supportsToggle,
    openAIEffortFamily: /^(?:gpt-[56]|gpt-oss|o[134](?:-|$)|gemini-)/.test(name),
    canDisableEffort: /^gpt-5\.[1-6](?:-|$)/.test(name) && !/(?:codex|pro|chat)/.test(name)
      || /^gemini-2\.5-flash(?:-|$)/.test(name),
    // GLM-5.3 固定思考，不能发送会被服务端拒绝的关闭参数。
    supportsThinkingTypeParam: !/^glm-5\.3(?:-|$)/.test(name),
    useEnableThinkingParam: name.includes('qwen') || protocol.dashscopeParamHost,
    mapsXhighToHigh: /^deepseek-/.test(name),
  };
}

/** 统一偏好映射到模型的真实枚举，不把同一实际档位伪装成不同计算预算。 */
function mapReasoningEffort(capability: ModelThinkingCapability, effort: ReasoningEffort): ReasoningEffort {
  const options = capability.effortOptions;
  if (options.includes(effort)) return effort;
  if (options.length === 1) return 'auto';
  if (effort === 'minimal' || effort === 'low') return options[1];
  if (effort === 'medium') return 'high';
  // DeepSeek 文档将 xhigh 映射为 high，GLM-5.2 将它映射为 max。
  if (effort === 'xhigh' && capability.mapsXhighToHigh) return 'high';
  return options[options.length - 1];
}

/** 官方直连的硬约束不能由别名策略放宽。中转站只组合明确声明的字段，不合并外部 JSON。 */
function resolveParameterFormat(protocol: ReasoningConnectionProtocol, policy?: ThinkingPolicy) {
  const router = protocol.kind === 'openrouter';
  const canOverride = protocol.kind === 'generic' && !protocol.directThinkingHost;
  const declared = policy?.supportedParameters;
  if (canOverride && policy?.format) {
    return { canOverride, source: 'manual', format: policy.format, effort: policy.format !== 'none' } as const;
  }
  if (declared && (canOverride || router)) {
    // OpenRouter 的 reasoning 是整体参数，不能把普通工具或 include_reasoning 当作开关。
    const format: ThinkingFormat = declared.includes('reasoning') ? 'reasoning'
      : !router && declared.includes('enable_thinking') ? 'enable_thinking'
      : !router && declared.includes('thinking') ? 'thinking'
      : !router && declared.includes('reasoning_effort') ? 'reasoning_effort' : 'none';
    return { canOverride, source: 'metadata', format,
      effort: format === 'reasoning' || (format !== 'none' && declared.includes('reasoning_effort')) } as const;
  }
  return { canOverride, source: canOverride ? 'inferred' : 'official', format: undefined, effort: true } as const;
}

function buildPlanParameters(
  capability: ModelThinkingCapability,
  protocol: ReasoningConnectionProtocol,
  thinkingDisabled: boolean | undefined,
  effectiveEffort: ReasoningEffort,
  format: ThinkingFormat | undefined,
): Record<string, unknown> {
  if (capability.alwaysOn) {
    return effectiveEffort === 'auto' ? {} : { reasoning_effort: effectiveEffort };
  }
  if (format === 'none') return {};
  if (format === 'reasoning' || (!format && protocol.kind === 'openrouter')) {
    if (thinkingDisabled) return { reasoning: { enabled: false } };
    const visibleReasoning = thinkingDisabled === false ? { exclude: false } : {};
    if (effectiveEffort !== 'auto') return { reasoning: { effort: effectiveEffort, ...visibleReasoning } };
    if (thinkingDisabled !== false) return {};
    const toggle = capability.supportsToggle || protocol.kind !== 'openrouter';
    return { reasoning: toggle ? { enabled: true, ...visibleReasoning } : visibleReasoning };
  }
  // 只有推断模式需要沿用未知中转站的思考内容请求。明确格式下严格按选中的字段发送。
  const parameters: Record<string, unknown> = {};
  if (!format && !protocol.directThinkingHost && thinkingDisabled === false && effectiveEffort !== 'auto') {
    parameters.reasoning = { exclude: false };
  }
  if (!format && capability.openAIEffortFamily && thinkingDisabled) {
    return capability.canDisableEffort ? { reasoning_effort: 'none' } : {};
  }
  const inferredToggle = !capability.openAIEffortFamily && capability.supportsThinkingTypeParam
    && (thinkingDisabled || capability.supportsToggle);
  const toggle = format ?? (inferredToggle ? (capability.useEnableThinkingParam ? 'enable_thinking' : 'thinking') : undefined);
  if (thinkingDisabled !== undefined) {
    if (toggle === 'enable_thinking') parameters.enable_thinking = !thinkingDisabled;
    if (toggle === 'thinking') parameters.thinking = { type: thinkingDisabled ? 'disabled' : 'enabled' };
  }
  if (!thinkingDisabled && effectiveEffort !== 'auto') parameters.reasoning_effort = effectiveEffort;
  return parameters;
}

/** thinkingMode 为权威入参；仅在其缺省时兼容旧布尔 disableThinking（未传三态的旧调用方）。 */
function normalizeThinkingDisabled(
  thinkingMode?: ThinkingMode,
  legacyDisableThinking?: boolean,
): boolean | undefined {
  switch (thinkingMode) {
    case 'default': return undefined;
    case 'on': return false;
    case 'off': return true;
    default: return legacyDisableThinking;
  }
}

function resolveEffectiveThinkingDisabled(
  capability: ModelThinkingCapability,
  thinkingDisabled?: boolean,
): boolean | undefined {
  return capability.alwaysOn ? false : thinkingDisabled;
}

/**
 * 连接协议、模型能力与用户偏好的单次纯计算结果。
 * 设置页与请求装配共用同一结果，不改写用户保存的 thinkingMode / disableThinking / reasoningEffort。
 */
export function resolveThinkingPlan(input: {
  baseURL: string;
  model: string;
  thinkingMode?: ThinkingMode;
  thinkingPolicy?: ThinkingPolicy;
  disableThinking?: boolean;
  reasoningEffort?: ReasoningEffort;
}) {
  const protocol = resolveConnectionProtocol(input.baseURL);
  const capability = resolveModelCapability(protocol, input.model);
  const selection = resolveParameterFormat(protocol, input.thinkingPolicy);
  if (!selection.effort) capability.effortOptions = ['auto'];
  const thinkingDisabled = resolveEffectiveThinkingDisabled(
    capability,
    normalizeThinkingDisabled(input.thinkingMode, input.disableThinking),
  );
  const effectiveEffort = mapReasoningEffort(capability, input.reasoningEffort === undefined ? 'auto' : input.reasoningEffort);
  return {
    protocol: protocol.kind,
    policySource: selection.source,
    canOverride: selection.canOverride,
    format: selection.format,
    alwaysOn: capability.alwaysOn,
    fixedSampling: capability.fixedSampling,
    thinkingDisabled,
    effortOptions: capability.effortOptions,
    effectiveEffort,
    parameters: buildPlanParameters(capability, protocol, thinkingDisabled, effectiveEffort, selection.format),
  };
}

/** 返回实际生效的关闭状态：固定思考模型始终为 false；其他模型 'default' 为 undefined、'on' 为 false、'off' 为 true。 */
export function resolveThinkingDisabled(
  baseURL: string,
  model: string,
  preference?: ThinkingMode | boolean,
): boolean | undefined {
  const thinkingDisabled = normalizeThinkingDisabled(
    typeof preference === 'boolean' ? undefined : preference,
    typeof preference === 'boolean' ? preference : undefined,
  );
  return resolveEffectiveThinkingDisabled(resolveModelCapability(resolveConnectionProtocol(baseURL), model), thinkingDisabled);
}
