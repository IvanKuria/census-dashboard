import { useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, Search, X } from 'lucide-react';
import { api, type Dim, type Suggestion } from '@/lib/api';
import { toApiError } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { TITLES } from './Cascade';
import { PlaceAvatar } from './PlaceAvatar';

// One flat inline box that jumps straight into the cascade:
// "female almonds fresno" offers an "Apply all" composite pick on one Enter, plus individual picks below.
export function SearchBar({ onPick, onPickMany }: { onPick: (s: Suggestion) => void; onPickMany: (items: Suggestion[]) => void }) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (q.trim().length < 2) { setItems([]); return; }
    const ctl = new AbortController();
    const t = setTimeout(() => api.suggest(q, ctl.signal)
      .then(s => { setItems(s); setHi(0); setFailed(false); })
      .catch(e => { if (toApiError(e, ctl.signal)) { setItems([]); setFailed(true); } }), 120);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [q]);

  // "/" focuses the search from anywhere (when not already in an input).
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        e.preventDefault();
        input.current?.focus();
      }
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, []);

  // When the API recognizes multiple distinct dimensions in one query ("female almonds fresno"),
  // build a top composite pick taking the best match per dimension.
  const composite = useMemo(() => {
    if (items.length < 2) return null;
    const seen = new Set<Dim>();
    const best: Suggestion[] = [];
    for (const s of items) {
      if (!seen.has(s.dim)) {
        seen.add(s.dim);
        best.push(s);
      }
    }
    return best.length >= 2 ? best : null;
  }, [items]);

  const totalRows = items.length + (composite ? 1 : 0);

  const pickOne = (s: Suggestion) => { onPick(s); setQ(''); setItems([]); setOpen(false); };
  const pickAll = () => { if (!composite) return; onPickMany(composite); setQ(''); setItems([]); setOpen(false); };

  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
      <input
        ref={input} value={q} onChange={e => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 140)}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setHi(h => Math.min(h + 1, Math.max(0, totalRows - 1))); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(h - 1, 0)); }
          if (e.key === 'Enter' && totalRows > 0) {
            e.preventDefault();
            if (composite && hi === 0) pickAll();
            else {
              const target = items[composite ? hi - 1 : hi];
              if (target) pickOne(target);
            }
          }
          if (e.key === 'Escape') { setQ(''); setItems([]); input.current?.blur(); }
        }}
        placeholder="Jump to anything, e.g. female producers almonds Fresno 2022"
        className="w-full h-10 pl-10 pr-10 rounded-md border border-input bg-background text-[14px] outline-none placeholder:text-muted-foreground focus:border-[var(--accent-ink)] focus:ring-2 focus:ring-[color-mix(in_oklch,var(--accent-ink)_14%,transparent)]"
      />
      {q ? (
        <button
          type="button" aria-label="Clear search"
          onClick={() => { setQ(''); setItems([]); input.current?.focus(); }}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      ) : (
        <kbd className="hidden sm:block absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-mono text-muted-foreground border border-border rounded px-1.5 py-px">/</kbd>
      )}

      {open && q.trim().length >= 2 && (failed || items.length === 0) && (
        <div className="absolute z-30 mt-1 w-full rounded-md border border-border bg-popover px-3.5 py-2.5 text-[13px] text-muted-foreground shadow-sm">
          {failed ? "Search isn't available right now. Use the columns below." : `Nothing found for "${q.trim()}". Try a crop, a state, a county, or a group like women.`}
        </div>
      )}

      {open && items.length > 0 && (
        <ul className="absolute z-30 mt-1 w-full max-h-[380px] overflow-auto rounded-md border border-border bg-popover p-1 shadow-sm">
          {composite && (
            <li className="border-b border-border pb-1 mb-1">
              <button
                onMouseDown={e => e.preventDefault()} onClick={pickAll} onMouseEnter={() => setHi(0)}
                className={cn(
                  'w-full flex items-center gap-3 px-3 py-2 rounded-sm text-left',
                  hi === 0 ? 'bg-[color-mix(in_oklch,var(--accent-ink)_10%,white)]' : 'hover:bg-muted',
                )}
              >
                <span className="w-[92px] shrink-0 text-[11.5px] font-medium text-[var(--accent-ink)]">Apply all</span>
                <span className="flex flex-wrap items-center gap-1.5 min-w-0 flex-1 text-[13.5px]">
                  {composite.map((s, idx) => (
                    <span key={`${s.dim}:${s.value}`} className="inline-flex items-center gap-1.5">
                      {idx > 0 && <span className="text-muted-foreground">+</span>}
                      {(s.dim === 'state' || s.dim === 'county') && (
                        <span className="inline-grid place-items-center w-[16px] h-[16px] shrink-0"><PlaceAvatar id={s.value} size={16} /></span>
                      )}
                      <span className="font-medium">{s.label}</span>
                    </span>
                  ))}
                </span>
                <CornerDownLeft className="size-3.5 text-muted-foreground shrink-0" />
              </button>
            </li>
          )}
          {items.map((s, i) => {
            const idx = composite ? i + 1 : i;
            return (
              <li key={`${s.dim}:${s.value}`}>
                <button
                  onMouseDown={e => e.preventDefault()} onClick={() => pickOne(s)} onMouseEnter={() => setHi(idx)}
                  className={cn('w-full flex items-center gap-3 px-3 py-1.5 rounded-sm text-left', idx === hi && 'bg-muted')}
                >
                  <span className="w-[92px] shrink-0 text-[12px] text-muted-foreground">{TITLES[s.dim]}</span>
                  <span className="flex items-center gap-2 min-w-0">
                    {(s.dim === 'state' || s.dim === 'county') && (
                      <span className="inline-grid place-items-center w-[18px] h-[18px] shrink-0"><PlaceAvatar id={s.value} size={18} /></span>
                    )}
                    <span className="text-[13.5px] break-words">{s.label}</span>
                  </span>
                  {s.detail && <span className="text-[12px] text-muted-foreground">{s.detail}</span>}
                  {s.count !== undefined && <span className="ml-auto text-[12px] text-muted-foreground tnum">{s.count.toLocaleString()}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
