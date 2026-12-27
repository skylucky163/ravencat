/** 所选 AI 的日程日历。 */
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { ProactiveLifeScreen } from '@features/companion';

export default function RavenCatProactiveLifeRoute() {
  const router = useRouter();
  const params = useLocalSearchParams<{ aiId?: string | string[] }>();
  const aiId = Array.isArray(params.aiId) ? params.aiId[0] : params.aiId;
  if (!aiId) return <Redirect href="/raven-cat" />;
  return (
    <ProactiveLifeScreen
      key={aiId} ownerAIId={aiId}
      onBack={() => router.back()}
    />
  );
}
