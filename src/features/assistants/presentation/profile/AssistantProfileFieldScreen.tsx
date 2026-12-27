/** 单个资料字段编辑页；输入失焦或返回时提交该字段，失败保留草稿。 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ProfileFieldEditor } from '@shared/ui';
import { useAutoSaveDraft } from '@shared/ui/useAutoSaveDraft';
import { updateAIAssistantSettings } from '../../AIAssistantManagement';
import type { AIProfile } from '../../domain/AIProfile';
import AssistantProfilePage from './AssistantProfilePage';
import {
  ASSISTANT_PROFILE_FIELD_LABELS,
  ASSISTANT_PROFILE_FIELD_PLACEHOLDERS,
  assistantProfileFieldValue,
  parseAssistantProfileFieldDraft,
  type AssistantProfileField,
} from './assistantProfileDraft';
import type { AssistantProfileNavigationState } from './AssistantProfileEditScreen';

interface Props {
  aiId: string;
  field: AssistantProfileField;
  onBack(): void;
  onNavigationStateChange(state: AssistantProfileNavigationState): void;
}

function AssistantProfileFieldContent({
  assistant, field, onBack, onNavigationStateChange,
}: Omit<Props, 'aiId'> & { assistant: AIProfile }) {
  const [blocked, setBlocked] = useState(false);
  const initial = useMemo(() => ({ value: assistantProfileFieldValue(assistant, field) }), [assistant, field]);
  const editor = useAutoSaveDraft({
    initial,
    parse: (draft, changed) => parseAssistantProfileFieldDraft(field, draft, changed),
    save: async (patch) => {
      const updated = await updateAIAssistantSettings(assistant.id, patch);
      if (!updated) throw new Error('AI 助手不存在');
    },
  });
  const { flush: flushDraft, dirty } = editor;
  const flush = useCallback(async () => {
    const saved = await flushDraft();
    setBlocked(!saved);
    return saved;
  }, [flushDraft]);
  useEffect(() => { onNavigationStateChange({ dirty, flush }); }, [dirty, flush, onNavigationStateChange]);

  return <ProfileFieldEditor
    title={ASSISTANT_PROFILE_FIELD_LABELS[field]}
    onBack={onBack}
    value={editor.draft.value}
    onChangeText={(value) => editor.change({ value })}
    onBlur={() => void editor.commit()}
    error={editor.errors.value}
    placeholder={ASSISTANT_PROFILE_FIELD_PLACEHOLDERS[field]}
    keyboardType={field === 'age' ? 'number-pad' : 'default'}
    autoGrow={field === 'other' || field === 'signature'}
    saveError={editor.saveError}
    blocked={blocked && !!editor.errors.value}
    onRetry={() => void flush()}
    onRestore={() => { void editor.restore().then(() => setBlocked(false)); }}
  />;
}

export default function AssistantProfileFieldScreen({ aiId, field, ...props }: Props) {
  const title = ASSISTANT_PROFILE_FIELD_LABELS[field];
  return <AssistantProfilePage aiId={aiId} title={title} onBack={props.onBack}>
    {assistant => <AssistantProfileFieldContent key={`${aiId}:${field}`} assistant={assistant} field={field} {...props} />}
  </AssistantProfilePage>;
}
