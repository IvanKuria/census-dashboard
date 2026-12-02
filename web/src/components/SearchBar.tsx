import { useEffect, useRef, useState } from 'react';
import { api, type Suggestion } from '@/lib/api';
import { cn } from '@/lib/utils';
import { TITLES } from './Cascade';
import { PlaceAvatar } from './PlaceAvatar';

// One box that jumps into the cascade: "female almonds fresno" offers Female, Almonds, Fresno County as picks.
export function SearchBar({ onPick }: { onPick: (s: Suggestion) => void }) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (q.trim().length < 2) { setItems([]); return; }
    const ctl = new AbortController();
    const t = setTimeout(() => api.suggest(q, ctl.signal).then(s => { setItems(s); setHi(0); }).catch(() => {}), 140);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [q]);

  // "/" focuses the search from anywhere.
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === '/' && document.activeElement?.tagName !== 'INPUT') { e.preventDefault(); input.current?.focus(); } };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, []);

  const pick = (s: Suggestion) => { onPick(s); setQ(''); setItems([]); input.current?.focus(); };

  return (
    <div className="relative">
      <input
        ref={input} value={q} onChange={e => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setHi(h => Math.min(h + 1, items.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(h - 1, 0)); }
          if (e.key === 'Enter' && items[hi]) pick(items[hi]);
          if (e.key === 'Escape') { setQ(''); input.current?.blur(); }
        }}
        placeholder="Search, e.g. female producers almonds Fresno"
        className="w-full h-11 px-4 rounded-md border border-input bg-background text-[15px] outline-none placeholder:text-muted-foreground focus:border-[var(--accent-ink)] focus:ring-3 focus:ring-[color-mix(in_oklch,var(--accent-ink)_15%,transparent)]"
      />
      <kbd className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-muted-foreground border border-border rounded px-1.5">/</kbd>
      {open && items.length > 0 && (
        <ul className="absolute z-30 mt-1 w-full max-h-[360px] overflow-auto rounded-md border border-border bg-popover p-1 shadow-md">
          {items.map((s, i) => (
            <li key={`${s.dim}:${s.value}`}>
              <button
                onMouseDown={e => e.preventDefault()} onClick={() => pick(s)} onMouseEnter={() => setHi(i)}
                className={cn('w-full flex items-center gap-3 px-3 py-2 rounded-sm text-left', i === hi && 'bg-muted')}
              >
                <span className="w-[92px] shrink-0 text-[12px] text-muted-foreground">{TITLES[s.dim]}</span>
                <span className="flex items-center gap-2 min-w-0">
                  <span className="text-[14px] break-words">{s.label}</span>
                  {(s.dim === 'state' || s.dim === 'county') && <PlaceAvatar id={s.value} size={18} />}
                </span>
                {s.detail && <span className="text-[12px] text-muted-foreground">{s.detail}</span>}
                {s.count !== undefined && <span className="ml-auto text-[12px] text-muted-foreground tnum">{s.count.toLocaleString()}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
