import { useMemo, useState, type ReactNode } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';

export interface Option { value: string; label: string; count?: number; detail?: ReactNode; avatar?: ReactNode }

interface Props {
  title: string;
  options?: Option[];          // undefined while loading
  selected: string[];
  active: boolean;             // the column being worked in is wide; the rest are compact
  onFocus: () => void;
  onOnly: (v: string) => void; // click a name: pick just this one
  onToggle: (v: string) => void; // click the box: add or remove it
  onClear: () => void;
  unit?: string;               // what the counts count, for the tooltip
}

// One column of the cascade. Options that no longer exist are simply not offered (the API leaves them out).
export function Column({ title, options, selected, active, onFocus, onOnly, onToggle, onClear, unit = 'statistics' }: Props) {
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const all = options ?? [];
    const s = q.trim().toLowerCase();
    const hit = s ? all.filter(o => o.label.toLowerCase().includes(s) || o.value.toLowerCase().includes(s)) : all;
    // Picked options stay on top so they're never scrolled out of sight.
    return [...hit.filter(o => selected.includes(o.value)), ...hit.filter(o => !selected.includes(o.value))];
  }, [options, q, selected]);
  const implied = !selected.length && options?.length === 1 ? options[0].value : null;
  const picked = selected.length > 0;

  return (
    <section
      onClick={onFocus}
      className={cn(
        'flex flex-col shrink-0 border-r border-border last:border-r-0 transition-[width] duration-200 snap-start',
        active ? 'w-[300px]' : picked || implied ? 'w-[190px]' : 'w-[230px]',
      )}
    >
      <header className="flex items-center gap-2 h-10 px-3 border-b border-border bg-muted/40">
        <span className={cn('text-[12px] font-semibold uppercase-none tracking-normal', picked ? 'text-[var(--accent-ink)]' : 'text-foreground')}>{title}</span>
        <span className="text-[12px] text-muted-foreground tnum">{options ? options.length.toLocaleString() : ''}</span>
        {picked && <button onClick={e => { e.stopPropagation(); onClear(); }} className="ml-auto text-[12px] text-muted-foreground hover:text-foreground">Clear</button>}
      </header>

      {active && (options?.length ?? 0) > 7 && (
        <input
          value={q} onChange={e => setQ(e.target.value)} placeholder={`Find in ${title.toLowerCase()}`}
          className="h-9 px-3 border-b border-border text-[13px] outline-none placeholder:text-muted-foreground focus:bg-muted/30"
        />
      )}

      <div className="flex-1 overflow-y-auto overscroll-contain py-1">
        {!options && <div className="px-3 py-2 text-[13px] text-muted-foreground">Loading</div>}
        {options && !list.length && <div className="px-3 py-2 text-[13px] text-muted-foreground">{q ? 'No match' : 'Nothing for these picks'}</div>}
        {list.map(o => {
          const on = selected.includes(o.value) || implied === o.value;
          return (
            <div key={o.value} className={cn('group flex items-start gap-2 px-2 mx-1 py-1.5 rounded-sm', on ? 'bg-[color-mix(in_oklch,var(--accent-ink)_9%,white)]' : 'hover:bg-muted')}>
              <Checkbox
                checked={on} aria-label={`Add ${o.label}`} disabled={implied === o.value}
                onCheckedChange={() => onToggle(o.value)} onClick={e => e.stopPropagation()}
                className="mt-[3px] data-[state=checked]:bg-[var(--accent-ink)] data-[state=checked]:border-[var(--accent-ink)]"
              />
              <button onClick={e => { e.stopPropagation(); onOnly(o.value); }} className="flex-1 min-w-0 text-left">
                <span className="flex items-start gap-2">
                  <span className={cn('text-[13px] leading-snug break-words', on && 'font-medium')}>{o.label}</span>
                  {o.avatar && <span className="mt-px">{o.avatar}</span>}
                </span>
                {o.detail && active && <span className="block mt-0.5 text-[11px] leading-snug text-muted-foreground break-words">{o.detail}</span>}
                {implied === o.value && <span className="block text-[11px] text-muted-foreground">Only option</span>}
              </button>
              {o.count !== undefined && <span title={`${o.count.toLocaleString()} ${unit}`} className="text-[12px] text-muted-foreground tnum mt-px">{o.count.toLocaleString()}</span>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
