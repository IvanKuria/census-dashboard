import { X } from 'lucide-react';
import type { Dim, Facets, Filters, SeriesList } from '@/lib/api';
import { cn } from '@/lib/utils';
import { ORDER, TITLES, optionsFor } from './Cascade';

// The picks, read left to right as a sentence. Dashed pills are implied: the only option left in that column.
export function Pills({ filters, facets, series, onFocus, onClear, onClearAll }: {
  filters: Filters; facets?: Facets; series?: SeriesList;
  onFocus: (d: Dim) => void; onClear: (d: Dim) => void; onClearAll: () => void;
}) {
  const pills = ORDER.flatMap(d => {
    const opts = optionsFor(d, facets, series) ?? [];
    const name = (v: string) => opts.find(o => o.value === v)?.label ?? v;
    const sel = filters[d] ?? [];
    if (sel.length) return [{ d, text: sel.length > 3 ? `${sel.slice(0, 2).map(name).join(', ')} and ${sel.length - 2} more` : sel.map(name).join(', '), implied: false }];
    if (opts.length === 1) return [{ d, text: opts[0].label, implied: true }];
    return [];
  });
  if (!pills.length) return <p className="text-[13px] text-muted-foreground">Pick from any column, or search. Each pick narrows the other columns to what exists.</p>;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {pills.map(p => (
        <span key={p.d} className={cn(
          'inline-flex items-center gap-1 h-7 pl-2.5 rounded-full text-[12.5px] border',
          p.implied ? 'pr-2.5 border-dashed border-border text-muted-foreground' : 'pr-1 border-transparent bg-[color-mix(in_oklch,var(--accent-ink)_10%,white)] text-foreground',
        )}>
          <button onClick={() => onFocus(p.d)} className="inline-flex gap-1 max-w-[46ch]">
            <span className="text-muted-foreground">{TITLES[p.d]}:</span>
            <span className="truncate-none break-words text-left">{p.text}</span>
          </button>
          {!p.implied && <button aria-label={`Clear ${TITLES[p.d]}`} onClick={() => onClear(p.d)} className="grid place-items-center w-5 h-5 rounded-full text-muted-foreground hover:bg-black/5 hover:text-foreground"><X className="size-3" /></button>}
        </span>
      ))}
      <button onClick={onClearAll} className="ml-1 text-[12.5px] text-muted-foreground hover:text-foreground">Clear all</button>
    </div>
  );
}
