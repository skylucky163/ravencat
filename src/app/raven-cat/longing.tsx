import { type Href, useLocalSearchParams, useRouter } from 'expo-router';
import { LongingScreen } from '@features/companion';

export default function LongingRoute() {
  const router = useRouter();
  const params = useLocalSearchParams<{ aiId?: string | string[] }>();
  const aiId = Array.isArray(params.aiId) ? params.aiId[0] : params.aiId;
  return <LongingScreen key={aiId} aiId={aiId} onBack={() => router.back()}
    onChoose={id => router.push(('/raven-cat/longing?aiId=' + encodeURIComponent(id)) as Href)} />;
}
