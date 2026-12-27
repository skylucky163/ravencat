import { useEffect, useMemo, useRef, useState } from 'react';
import type { ThinkingFormat, ThinkingPolicy } from '@platform/ai';
import type { AIProfile } from '../../../domain/AIProfile';
import { updateAssistantThinkingPolicy } from '../../../AIAssistantManagement';
import { getServiceThinkingPolicy } from '../../../ModelServices';
import type useModelSelection from './useModelSelection';
import type useModelSettingsForm from './useModelSettingsForm';

/** 角色拥有思考意图。格式和服务商声明随连接、模型切换，不属于角色的增量表单。 */
export default function useThinkingPolicy({ aiAssistant, form, selection, onShowAlert }: {
  aiAssistant: AIProfile;
  form: ReturnType<typeof useModelSettingsForm>;
  selection: ReturnType<typeof useModelSelection>;
  onShowAlert?: (title: string, message: string) => void;
}) {
  const { id, serviceConfigId = null } = aiAssistant;
  const model = form.selectedModel.trim();
  const apiBaseUrl = form.apiBaseUrl.trim();
  const apiKey = form.apiKey.trim();
  const target = useMemo(() => ({ serviceConfigId, model, apiBaseUrl, apiKey }), [serviceConfigId, model, apiBaseUrl, apiKey]);
  const complete = Boolean(model && apiBaseUrl && apiKey);
  const policyReady = complete && aiAssistant.model === model && aiAssistant.apiBaseUrl === apiBaseUrl
    && aiAssistant.apiKey === apiKey;
  const [lookup, setLookup] = useState<{ target: typeof target; policy?: ThinkingPolicy }>();
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const declared = selection.selectedInfo?.supportedParameters;

  // 尚未失焦的输入也可以测试连接。只查询本地已有配置，不收录新连接。
  useEffect(() => {
    if (!complete || policyReady) return;
    let active = true;
    void getServiceThinkingPolicy(apiBaseUrl, apiKey, model, id).then(policy => {
      if (active) setLookup({ target, policy });
    }, () => {
      if (active) onShowAlert?.('无法读取思考设置', '请重新打开角色模型设置后再测试。');
    });
    return () => { active = false; };
  }, [apiBaseUrl, apiKey, complete, id, model, onShowAlert, policyReady, target]);

  // 仅持久化当前模型明确返回的能力，不把整份目录、请求地址或凭据写入策略。
  const stored = aiAssistant.thinkingPolicy;
  const storedParameters = stored?.supportedParameters?.join(',');
  // 每次取得的模型声明只消费一次，其他角色刷新共享配置时不能用本页旧目录写回。
  const consumed = useRef(new WeakSet<readonly string[]>());
  useEffect(() => {
    if (!policyReady || !declared || consumed.current.has(declared)) return;
    consumed.current.add(declared);
    if (declared.join(',') === storedParameters) return;
    let active = true;
    setSyncing(true);
    void updateAssistantThinkingPolicy(id, target, { supportedParameters: declared }).catch(() => {
      if (active) onShowAlert?.('模型能力未保存', '请确认连接与模型后重新获取列表。');
    }).finally(() => { if (active) setSyncing(false); });
    return () => { active = false; setSyncing(false); };
  }, [declared, id, onShowAlert, policyReady, storedParameters, target]);

  const draft = lookup?.target === target ? lookup.policy : undefined;
  const thinkingPolicy = policyReady ? stored : declared ? { ...draft, supportedParameters: declared } : draft;
  const policyBusy = saving || syncing || (complete && !policyReady && lookup?.target !== target);
  const setThinkingFormat = async (format: ThinkingFormat | null) => {
    setSaving(true);
    try {
      await updateAssistantThinkingPolicy(id, target, { format });
    } catch {
      onShowAlert?.('参数格式未保存', '请确认当前连接与模型后再试。');
    } finally {
      setSaving(false);
    }
  };
  return { thinkingPolicy, policyReady, policyBusy, setThinkingFormat };
}
