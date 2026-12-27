import { useRouter, type Href } from 'expo-router';
import { MomentInboxScreen } from '@features/moments';

export default function MomentInboxRoute() {
  const router = useRouter();
  return <MomentInboxScreen onBack={() => router.back()} onOpen={(momentId, commentId) => {
    const target = commentId ? '?commentId=' + encodeURIComponent(commentId) : '';
    router.push((`/moments/${encodeURIComponent(momentId)}` + target) as Href);
  }} />;
}
