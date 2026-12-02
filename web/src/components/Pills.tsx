import type { Dim, Facets, Filters, SeriesList } from '@/lib/api';
import { cn } from '@/lib/utils';

// The picks read as one sentence: What · Who · Where · When, then the "which one" choices.
type Pill = { id: string; title: string; text: string; clear: Partial<Filters>; implied?: boolean };

export function describe(f: Filters, facets?: Facets, series?: SeriesList, shownYear?: string): Pill[] {
  const name = (d: Dim, v: string) => facets?.facets[d]?.find(o => o.value === v)?.label ?? v.replace(/^group:/, '');
  const list = (d: Dim) => {
    const vs = f[d] ?? [];
    const ns = vs.map(v => name(d, v));
    return ns.length > 3 ? `${ns.slice(0, 2).join(', ')} and ${ns.length - 2} more` : ns.join(', ');
  };
  const out: Pill[] = [];
  const whatVals = [...(f.topic ?? []).map(v => name('topic', v)), ...(f.commodity ?? []).map(v => name('commodity', v))];
  if (whatVals.length) out.push({ id: 'what', title: 'What', text: whatVals.length > 3 ? `${whatVals.slice(0, 2).join(', ')} and ${whatVals.length - 2} more` : whatVals.join(', '), clear: { topic: [], commodity: [] } });
  if (f.who?.length) out.push({ id: 'who', title: 'Who', text: list('who'), clear: { who: [] } });
  const lv = f.level ?? [];
  if (lv[0] === 'national') out.push({ id: 'where', title: 'Where', text: 'United States', clear: { level: [] } });
  else if (f.county?.length) out.push({ id: 'where', title: 'Where', text: list('county') + (f.state?.length === 1 ? `, ${name('state', f.state[0])}` : ''), clear: { county: [], level: [] } });
  else if (f.state?.length) out.push({ id: 'where', title: 'Where', text: (lv[0] === 'county' ? 'Counties of ' : '') + list('state'), clear: { state: [], county: [], level: [] } });
  if (f.year?.length) out.push({ id: 'when', title: 'When', text: list('year'), clear: { year: [] } });
  else if (shownYear) out.push({ id: 'when', title: 'When', text: `${shownYear} (latest)`, clear: {}, implied: true });
  if (f.measure?.length) out.push({ id: 'measure', title: 'Measure', text: list('measure'), clear: { measure: [] } });
  if (f.breakdown?.length) out.push({ id: 'breakdown', title: 'Broken down by', text: list('breakdown'), clear: { breakdown: [] } });
  if (f.series?.length) out.push({ id: 'series', title: 'Statistic', text: f.series.map(v => series?.items.find(s => s.id === v)?.label ?? v).join(', '), clear: { series: [] } });
  return out;
}

export function Pills({ filters, facets, series, shownYear, set }: {
  filters: Filters; facets?: Facets; series?: SeriesList; shownYear?: string; set: (f: Filters) => void;
}) {
  const pills = describe(filters, facets, series, shownYear);
  if (!pills.some(p => !p.implied)) {
    return <p className="text-[13px] text-muted-foreground">Start with any question, or search. Pick a group (like Race or West) to see its members side by side.</p>;
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {pills.map(p => (
        <span key={p.id} className={cn('inline-flex items-center gap-1 min-h-7 pl-2.5 rounded-full text-[12.5px] border',
          p.implied ? 'pr-2.5 border-dashed border-border text-muted-foreground' : 'pr-1 border-transparent bg-[color-mix(in_oklch,var(--accent-ink)_10%,white)] text-foreground')}>
          <span className="text-muted-foreground">{p.title}:</span>
          <span className="break-words max-w-[52ch]">{p.text}</span>
          {!p.implied && <button aria-label={`Clear ${p.title}`} onClick={() => set({ ...filters, ...p.clear })}
            className="grid place-items-center w-5 h-5 rounded-full text-muted-foreground hover:bg-black/5 hover:text-foreground">×</button>}
        </span>
      ))}
      <button onClick={() => set({})} className="ml-1 text-[12.5px] text-muted-foreground hover:text-foreground">Clear all</button>
    </div>
  );
}
