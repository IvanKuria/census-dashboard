import { useEffect, useRef } from 'react';
import type { Dim, Facets, Filters, SeriesList } from '@/lib/api';
import { Column, type Option } from './Column';
import { PlaceAvatar } from './PlaceAvatar';

export const TITLES: Record<Dim, string> = {
  topic: 'Topic', commodity: 'Crop or item', measure: 'Measure', who: 'Producers', breakdown: 'Breakdown',
  series: 'Statistic', level: 'Geography', state: 'State', county: 'County', year: 'Year',
};
// Left to right is the suggested order, never a required one.
export const ORDER: Dim[] = ['topic', 'commodity', 'measure', 'who', 'breakdown', 'series', 'level', 'state', 'county', 'year'];

interface Props {
  filters: Filters; facets?: Facets; series?: SeriesList;
  active: Dim; setActive: (d: Dim) => void;
  onOnly: (d: Dim, v: string) => void; onToggle: (d: Dim, v: string) => void; onClear: (d: Dim) => void;
}

export function optionsFor(d: Dim, facets?: Facets, series?: SeriesList): Option[] | undefined {
  if (d === 'series') return series?.items.map(s => ({
    value: s.id, label: s.label,
    detail: <>{s.nass.short_desc}{s.nass.domain && s.nass.domain !== 'TOTAL' ? <> · by {s.nass.domain.toLowerCase()}</> : null} · {s.years.join(', ')}</>,
  }));
  const v = facets?.facets[d];
  if (!v) return facets ? [] : undefined;
  return v.map(o => ({
    ...o,
    avatar: d === 'state' ? <PlaceAvatar id={o.value} size={18} /> : d === 'county' ? <PlaceAvatar id={o.value} size={18} /> : undefined,
  }));
}

export function Cascade({ filters, facets, series, active, setActive, onOnly, onToggle, onClear }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const dims = ORDER.filter(d => d !== 'county' || (filters.state?.length ?? 0) > 0);

  // Keep the column being worked in visible.
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>(`[data-dim="${active}"]`);
    el?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
  }, [active]);

  return (
    <div ref={box} className="flex h-[380px] overflow-x-auto snap-x rounded-md border border-border bg-background">
      {dims.map(d => (
        <div key={d} data-dim={d} className="flex">
          <Column
            title={TITLES[d]} options={optionsFor(d, facets, series)} selected={filters[d] ?? []}
            active={active === d} onFocus={() => setActive(d)}
            onOnly={v => onOnly(d, v)} onToggle={v => onToggle(d, v)} onClear={() => onClear(d)}
            unit={d === 'series' ? 'statistics' : 'statistics'}
          />
        </div>
      ))}
      {series && series.total > series.items.length && active === 'series' && (
        <div className="self-end p-3 text-[12px] text-muted-foreground">Showing {series.items.length} of {series.total.toLocaleString()}. Narrow the other columns to see the rest.</div>
      )}
    </div>
  );
}
