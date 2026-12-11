import { useLocalSearchParams, useRouter } from 'expo-router';
import { MailScreen } from '@features/mail';

export default function MailThreadRoute() {
  const router = useRouter();
  const { threadId, messageId } = useLocalSearchParams<{ threadId: string; messageId?: string }>();
  return <MailScreen threadId={threadId} messageId={messageId} onBack={() => router.back()}
    onCompose={() => router.push(`/mail/compose?threadId=${encodeURIComponent(threadId)}`)} />;
}
