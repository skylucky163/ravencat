/** AI 个人资料列表由 Expo Router 承载；返回与保存边界交给 Host。 */
import { Redirect, type Href, useLocalSearchParams } from 'expo-router';
import AssistantProfileRouteContent from '@host/navigation/AssistantProfileRouteContent';

export default function AssistantProfileEditRoute() {
  const params = useLocalSearchParams<{ aiId?: string | string[] }>();
  const aiId = Array.isArray(params.aiId) ? params.aiId[0] : params.aiId;
  return aiId ? <AssistantProfileRouteContent key={aiId} aiId={aiId} /> : <Redirect href={'/conversations' as Href} />;
}
