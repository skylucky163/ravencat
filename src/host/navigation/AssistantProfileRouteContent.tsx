/** 个人页按钮、系统返回与手势共用保存边界；具体路由由 App 执行。 */
import { useRef, useState } from 'react';
import { useNavigation, useRouter, type Href } from 'expo-router';
import { usePreventRemove } from '@react-navigation/native';
import {
  AssistantProfileEditScreen,
  AssistantProfileFieldScreen,
  type AssistantProfileField,
  type AssistantProfileNavigationState,
} from '@features/assistants';

interface Props {
  aiId: string;
  field?: AssistantProfileField;
}

export default function AssistantProfileRouteContent({ aiId, field }: Props) {
  const router = useRouter();
  const navigation = useNavigation();
  const [state, setState] = useState<AssistantProfileNavigationState | null>(null);
  const leaving = useRef(false);
  usePreventRemove(state?.dirty ?? false, ({ data }) => {
    if (leaving.current) return;
    leaving.current = true;
    void state!.flush().then((saved) => { if (saved) navigation.dispatch(data.action); })
      .finally(() => { leaving.current = false; });
  });
  const common = { aiId, onBack: () => router.back(), onNavigationStateChange: setState };
  return field
    ? <AssistantProfileFieldScreen key={`${aiId}:${field}`} {...common} field={field} />
    : <AssistantProfileEditScreen key={aiId} {...common}
        onOpenField={(next) => router.push(`/assistants/${encodeURIComponent(aiId)}/edit/${next}` as Href)} />;
}
