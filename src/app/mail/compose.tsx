import { type Href, useLocalSearchParams, useRouter } from 'expo-router';
import { MailComposerScreen } from '@features/mail';

export default function MailComposeRoute() {
  const router = useRouter();
  const { threadId } = useLocalSearchParams<{ threadId?: string }>();

  return <MailComposerScreen key={threadId} threadId={threadId} onBack={() => {
    if (router.canGoBack()) router.back();
    else router.replace('/mail');
  }} onSent={threadIds => {
    if (threadIds.length > 1) {
      router.dismissTo('/mail');
      return;
    }
    const thread = `/mail/${encodeURIComponent(threadIds[0])}` as Href;
    if (threadId !== undefined) router.dismissTo(thread);
    else router.replace(thread);
  }} />;
}
