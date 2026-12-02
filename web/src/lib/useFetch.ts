import { useEffect, useState } from 'react';

// Fetch on key change; the previous request is aborted, the previous result stays on screen until the new one lands.
export function useFetch<T>(key: string | null, run: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: false });
  useEffect(() => {
    if (key === null) { setState({ loading: false }); return; }
    const ctl = new AbortController();
    setState(s => ({ ...s, loading: true }));
    run(ctl.signal)
      .then(data => setState({ data, loading: false }))
      .catch(e => { if (!ctl.signal.aborted) setState(s => ({ ...s, error: String(e.message ?? e), loading: false })); });
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state;
}
