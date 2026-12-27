import { ScheduleTimelineScreen } from '@features/companion';
import { useRouter } from 'expo-router';

export default function RavenCatSchedulesRoute() {
  const router = useRouter();
  return <ScheduleTimelineScreen onBack={() => router.back()} />;
}
