import { useEffect, useState } from 'react';
import { countUnreadMail, subscribeMailChanged } from '../application/Mail';

export function useMailUnreadCount(enabled: boolean): number {
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let revision = 0;
    const reload = async () => {
      const request = ++revision;
      try {
        const next = await countUnreadMail();
        if (revision === request) setCount(next);
      } catch (error) {
        if (revision === request) console.error('[Mail] 无法读取未读邮件数', error);
      }
    };
    const unsubscribe = subscribeMailChanged(change => {
      if (change === 'unread') void reload();
    });
    void reload();
    return () => {
      revision++;
      unsubscribe();
    };
  }, [enabled]);

  return count;
}
