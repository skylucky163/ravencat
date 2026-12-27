import { useEffect, useState } from 'react';
import { subscribeAssistantLifecycleChanged } from '@features/assistants';
import { previewUserInbox, subscribeMomentChanges } from '../presentationFacade';

export type MomentInboxPreview = Awaited<ReturnType<typeof previewUserInbox>>;

/** 底栏和封面共用同一份预览，只有消息页可以消费。 */
export function useMomentInbox(enabled: boolean) {
  const [preview, setPreview] = useState<MomentInboxPreview>(null);
  useEffect(() => {
    if (!enabled) return;
    let revision = 0;
    const reload = () => {
      const request = ++revision;
      void previewUserInbox().then(next => {
        if (revision === request) setPreview(next);
      }).catch(error => console.error('[Moments] 无法读取未读提醒', error));
    };
    const unsubscribe = subscribeMomentChanges(kind => { if (kind !== 'mention') reload(); });
    const unsubscribeLifecycle = subscribeAssistantLifecycleChanged(reload);
    reload();
    return () => { revision++; unsubscribe(); unsubscribeLifecycle(); };
  }, [enabled]);
  return preview;
}
