import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { subscribeMailChanged } from '../application/Mail';

export function useMailQuery<T>(query: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useRef<(() => void) | null>(null);

  useFocusEffect(useCallback(() => {
    let revision = 0;
    const load = async () => {
      const request = ++revision;
      try {
        const result = await query();
        if (request !== revision) return;
        setData(result);
        setError(null);
      } catch {
        if (request === revision) setError('无法读取邮箱，请重试');
      }
    };
    const reload = () => { void load(); };
    const unsubscribe = subscribeMailChanged(reload);
    const appState = AppState.addEventListener('change', state => { if (state === 'active') reload(); });
    refresh.current = reload;
    reload();
    return () => {
      revision++;
      refresh.current = null;
      unsubscribe();
      appState.remove();
    };
  }, [query]));

  return { data, error, reload: () => refresh.current?.() };
}
