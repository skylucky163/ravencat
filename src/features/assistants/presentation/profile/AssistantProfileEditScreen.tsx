/** 资料列表只展示当前值与头像操作，具体字段进入独立编辑页自动保存。 */
import React, { useEffect } from 'react';
import { AIAvatar, ProfileDetailsList } from '@shared/ui';
import type { AIProfile } from '../../domain/AIProfile';
import useAssistantProfileAvatar from './useAssistantProfileAvatar';
import AssistantProfilePage from './AssistantProfilePage';
import {
  ASSISTANT_PROFILE_FIELDS,
  ASSISTANT_PROFILE_FIELD_LABELS,
  assistantProfileFieldValue,
  type AssistantProfileField,
} from './assistantProfileDraft';

export interface AssistantProfileNavigationState {
  dirty: boolean;
  flush(): Promise<boolean>;
}

interface Props {
  aiId: string;
  onBack(): void;
  onOpenField(field: AssistantProfileField): void;
  onNavigationStateChange(state: AssistantProfileNavigationState): void;
}

function AssistantProfileContent({
  assistant, onBack, onOpenField, onNavigationStateChange,
}: Omit<Props, 'aiId'> & { assistant: AIProfile }) {
  const avatar = useAssistantProfileAvatar({ assistant });
  const { dirty, flush } = avatar;
  useEffect(() => { onNavigationStateChange({ dirty, flush }); }, [dirty, flush, onNavigationStateChange]);
  return <ProfileDetailsList
    title="个人"
    onBack={onBack}
    avatar={<AIAvatar name={assistant.name} avatarUrl={avatar.avatarUrl} size="medium" />}
    avatarBusy={avatar.busy}
    onAvatarPress={avatar.handleAvatarPress}
    rows={ASSISTANT_PROFILE_FIELDS.map((field) => ({
      key: field,
      label: ASSISTANT_PROFILE_FIELD_LABELS[field],
      value: assistantProfileFieldValue(assistant, field),
      onPress: () => onOpenField(field),
    }))}
    error={avatar.error}
    onRetry={avatar.retry}
    onRestore={() => void avatar.restore()}
    note="填写的资料会用于模型人设；修改自动保存，未填写的项目不会加入人设。"
  />;
}

export default function AssistantProfileEditScreen({ aiId, ...props }: Props) {
  return <AssistantProfilePage aiId={aiId} title="个人" onBack={props.onBack}>
    {assistant => <AssistantProfileContent key={aiId} assistant={assistant} {...props} />}
  </AssistantProfilePage>;
}
