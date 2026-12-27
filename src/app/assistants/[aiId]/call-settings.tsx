/** 角色通话设置按助手 ID 打开，具体路由映射留在 App 层。 */
import { Redirect, type Href, useLocalSearchParams, useRouter } from 'expo-router';
import { CallSettingsScreen } from '@features/calls';

export default function AssistantCallSettingsRoute() {
  const params = useLocalSearchParams<{ aiId?: string | string[] }>();
  const aiId = Array.isArray(params.aiId) ? params.aiId[0] : params.aiId;
  const router = useRouter();
  return aiId ? <CallSettingsScreen key={aiId} assistantId={aiId} onBack={() => router.back()} />
    : <Redirect href={'/conversations' as Href} />;
}
