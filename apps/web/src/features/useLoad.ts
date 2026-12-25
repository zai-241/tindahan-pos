import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';

export const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(500, e instanceof Error ? e.message : String(e)));

/** Loads one screen's data, again whenever the address changes. Only the latest answer counts. */
export function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const latest = useRef(0);
  const load = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const answer = await api<T>(path);
      if (mine !== latest.current) return;
      setData(answer);
      setError(null);
    } catch (e) {
      if (mine === latest.current) setError(asApiError(e));
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, setData, error, load };
}
