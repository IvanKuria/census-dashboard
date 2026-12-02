import { useState } from 'react';
import type { Dim, Facets, Filters, SeriesList } from '@/lib/api';
import { cn } from '@/lib/utils';

// When several statistics still match, ask only about what differs between them (acres or operations? all
// producers or the principal one?), instead of making people compare long NASS names.
const SHOW = 10;

function Chips({ title, items, selected, onPick, onClear }: {
  title: string; items: { value: string; label: string; count?: number; detail?: string }[]; selected: string[];
  onPick: (v: string) => void; onClear: () => void;
}) {
  const [all, setAll] = useState(false);
  const sorted = [...items.filter(i => selected.includes(i.value)), ...items.filter(i => !selected.includes(i.value))];
  const shown = all ? sorted : sorted.slice(0, SHOW);
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1.5">
      <span className="w-[92px] shrink-0 text-[12.5px] text-muted-foreground">{title}</span>
      <div className="flex-1 flex flex-wrap gap-1.5">
        {shown.map(i => {
          const on = selected.includes(i.value);
          return (
            <button key={i.value} onClick={() => (on ? onClear() : onPick(i.value))} title={i.detail}
              className={cn('inline-flex items-baseline gap-1.5 min-h-7 px-2.5 py-1 rounded-full border text-[12.5px] text-left transition-colors duration-150',
                on ? 'border-transparent bg-[var(--accent-ink)] text-white' : 'border-border bg-background hover:bg-muted')}>
              <span className="break-words">{i.label}</span>
              {i.count !== undefined && !on && <span className="text-[11px] text-muted-foreground tnum">{i.count.toLocaleString()}</span>}
              {on && <span aria-hidden>×</span>}
            </button>
          );
        })}
        {sorted.length > SHOW && (
          <button onClick={() => setAll(a => !a)} className="min-h-7 px-2 text-[12.5px] text-muted-foreground hover:text-foreground">
            {all ? 'Show fewer' : `Show all ${sorted.length}`}
          </button>
        )}
      </div>
    </div>
  );
}

export function WhichOne({ filters, facets, series, set }: { filters: Filters; facets?: Facets; series?: SeriesList; set: (f: Filters) => void }) {
  if (!facets || !series) return null;
  const pick = (d: Dim) => (v: string) => set({ ...filters, [d]: [v] });
  const clear = (d: Dim) => () => set({ ...filters, [d]: [] });
  const list = (d: Dim) => (facets.facets[d] ?? []).filter(i => i.kind !== 'group');
  const rows: { d: Dim; title: string; items: { value: string; label: string; count?: number; detail?: string }[] }[] = [];
  for (const [d, title] of [['measure', 'Count'], ['breakdown', 'Split by']] as [Dim, string][]) {
    const items = list(d);
    if (items.length > 1 || filters[d]?.length) rows.push({ d, title, items });
  }
  // The statistics themselves once 80 or fewer match: the 10 most common first, the rest behind "Show all".
  if ((series.total > 1 && series.total <= 80) || filters.series?.length) {
    rows.push({ d: 'series', title: 'Table', items: series.items.map(s => ({ value: s.id, label: s.label, detail: `${s.nass.short_desc}${s.nass.domain !== 'TOTAL' ? ` (${s.nass.domain})` : ''}` })) });
  }
  const chosen = rows.some(r => filters[r.d]?.length);
  // Only once it can help: after What is answered, or when few enough tables are left to choose from.
  const answeredWhat = !!(filters.topic?.length || filters.commodity?.length);
  if (!chosen && (series.total <= 1 || (!answeredWhat && series.total > 80))) return null;
  return (
    <section className="rounded-lg border border-border bg-muted/30 px-4 py-3 space-y-2">
      <p className="text-[13px]">
        {series.total > 1
          ? <><span className="font-medium">Narrow it to one table.</span> <span className="text-muted-foreground">{series.total.toLocaleString()} fit your answers so far.</span></>
          : <span className="text-muted-foreground">Chosen</span>}
      </p>
      {rows.map(r => <Chips key={r.d} title={r.title} items={r.items} selected={filters[r.d] ?? []} onPick={pick(r.d)} onClear={clear(r.d)} />)}
    </section>
  );
}
