import { type Href, useRouter } from 'expo-router';
import { MailInboxScreen } from '@features/mail';

export default function MailRoute() {
  const router = useRouter();
  return <MailInboxScreen onBack={() => router.back()}
    onCompose={() => router.push('/mail/compose')}
    onOpenThread={(threadId, messageId) => router.push(`/mail/${encodeURIComponent(threadId)}?messageId=${messageId}` as Href)} />;
}
