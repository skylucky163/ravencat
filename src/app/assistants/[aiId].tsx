/** 主页导航由 App 映射，资料页不持有具体路径。 */
import { Redirect, type Href, useLocalSearchParams, useRouter } from 'expo-router';
import { AssistantProfileScreen } from '@features/assistants';

export default function AssistantProfileRoute() {
  const params = useLocalSearchParams<{ aiId?: string | string[] }>();
  const aiId = Array.isArray(params.aiId) ? params.aiId[0] : params.aiId;
  const router = useRouter();
  return aiId ? <AssistantProfileScreen key={aiId} aiId={aiId} onBack={() => router.back()}
    onEdit={() => router.push(`/assistants/${encodeURIComponent(aiId)}/edit` as Href)}
    onSendMessage={() => router.dismissTo(`/chat/${encodeURIComponent(aiId)}` as Href)}
    onOpenMoments={() => router.push(`/assistants/${encodeURIComponent(aiId)}/moments` as Href)}
    onOpenActivity={() => router.push(`/raven-cat/recent?aiId=${encodeURIComponent(aiId)}` as Href)}
    onOpenLonging={() => router.push(`/raven-cat/longing?aiId=${encodeURIComponent(aiId)}` as Href)}
    onOpenSchedule={() => router.push(`/raven-cat/proactive-life?aiId=${encodeURIComponent(aiId)}` as Href)}
    onOpenCodeLibrary={() => router.push(`/assistants/${encodeURIComponent(aiId)}/works` as Href)}
  /> : <Redirect href={'/conversations' as Href} />;
}
