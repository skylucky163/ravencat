import { useLocalSearchParams, useRouter } from 'expo-router';
import { RecentActivityScreen } from '@features/companion';

export default function RecentActivityRoute() {
  const router = useRouter();
  const params = useLocalSearchParams<{ aiId?: string | string[] }>();
  const aiId = Array.isArray(params.aiId) ? params.aiId[0] : params.aiId;
  return <RecentActivityScreen key={aiId} aiId={aiId} onBack={() => router.back()} />;
}
