/** 单聊对话设置路由。 */
import { Redirect, type Href, useLocalSearchParams, useRouter } from 'expo-router';
import { AssistantChatSettingsScreen } from '@features/chat';

export default function AssistantChatSettingsRoute() {
  const params = useLocalSearchParams<{ aiId?: string | string[] }>();
  const aiId = Array.isArray(params.aiId) ? params.aiId[0] : params.aiId;
  const router = useRouter();
  return aiId ? <AssistantChatSettingsScreen key={aiId} aiId={aiId} onBack={() => router.back()} />
    : <Redirect href={'/conversations' as Href} />;
}
