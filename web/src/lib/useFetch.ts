import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, toApiError } from './errors';

export interface FetchState<T> { data?: T; error?: ApiError; loading: boolean; retry: () => void; stale: boolean }

// Fetch on key change. A newer key aborts the older request; the last good result stays on screen (marked stale)
// while a new one loads or if it fails. When the service is unreachable, retries by itself with growing waits.
export function useFetch<T>(key: string | null, run: (signal: AbortSignal) => Promise<T>): FetchState<T> {
  const [s, set] = useState<{ data?: T; dataKey?: string; error?: ApiError; loading: boolean }>({ loading: false });
  const [attempt, setAttempt] = useState(0);
  const runRef = useRef(run); runRef.current = run;
  const retry = useCallback(() => setAttempt(a => a + 1), []);

  useEffect(() => {
    if (key === null) { set({ loading: false }); return; }
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const go = () => {
      set(p => ({ ...p, loading: true }));
      runRef.current(ctl.signal).then(
        data => { if (!ctl.signal.aborted) set({ data, dataKey: key, loading: false }); },
        err => {
          const e = toApiError(err, ctl.signal);
          if (!e) return; // aborted by a newer pick: not an error
          // A one-off server hiccup gets one quiet retry before anything is shown.
          if (e.kind === 'server' && tries === 0) { tries++; timer = setTimeout(go, 500); return; }
          set(p => ({ ...p, error: e, loading: false }));
          if (e.kind === 'offline') timer = setTimeout(go, Math.min(2000 * 2 ** tries++, 15000)); // the service may be starting
        },
      );
    };
    go();
    return () => { ctl.abort(); clearTimeout(timer); };
  }, [key, attempt]);

  return { data: s.data, error: s.error, loading: s.loading, retry, stale: !!s.data && s.dataKey !== key };
}
