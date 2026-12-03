import { useEffect, useRef, useState } from 'react';
import { api, params, type Dim, type Facets, type Filters, type SeriesList } from '@/lib/api';
import { useFetch } from '@/lib/useFetch';
import { Column, type Option } from './Column';
import { PlaceAvatar } from './PlaceAvatar';

export const TITLES: Record<Dim, string> = {
  topic: 'Topic', commodity: 'Crop or item', measure: 'Measure', who: 'Producers', breakdown: 'Breakdown',
  series: 'Statistic', level: 'Geography', state: 'State', county: 'County', year: 'Year',
};
// Left to right is the suggested order, never a required one.
export const ORDER: Dim[] = ['topic', 'commodity', 'level', 'state', 'county', 'who', 'measure', 'breakdown', 'series', 'year'];

interface Props {
  filters: Filters; facets?: Facets; series?: SeriesList;
  active: Dim; setActive: (d: Dim) => void;
  onOnly: (d: Dim, v: string) => void; onToggle: (d: Dim, v: string) => void; onClear: (d: Dim) => void;
}

export function optionsFor(d: Dim, facets?: Facets, series?: SeriesList): Option[] | undefined {
  if (d === 'series') return series?.items.map(s => ({
    value: s.id, label: s.label,
    detail: <>{s.nass.domain && s.nass.domain !== 'TOTAL' ? <>By {s.nass.domain.toLowerCase()} · </> : null}{s.years.join(', ')}</>,
  }));
  const v = facets?.facets[d];
  if (!v) return facets ? [] : undefined;
  return v.map(o => ({
    value: o.value, label: o.label, count: o.count, members: o.members?.length, group: o.group,
    avatar: d === 'state' ? <PlaceAvatar id={o.value} size={18} /> : d === 'county' ? <PlaceAvatar id={o.value} size={18} /> : undefined,
  }));
}

export function Cascade({ filters, facets, series, active, setActive, onOnly, onToggle, onClear }: Props) {
  const box = useRef<HTMLDivElement>(null);
  // Typing in the Statistic column searches every matching statistic on the server, not just the ones loaded.
  const [sq, setSq] = useState('');
  const [sqDone, setSqDone] = useState('');
  useEffect(() => { const t = setTimeout(() => setSqDone(sq.trim()), 250); return () => clearTimeout(t); }, [sq]);
  const sKey = sqDone ? params(filters, { q: sqDone }).toString() : null;
  const found = useFetch(sKey, sig => api.series(filters, 80, sig, sqDone));
  const list = sqDone ? found.data : series;
  const dims = ORDER.filter(d => d !== 'county' || (filters.state?.length ?? 0) > 0);

  // Follow the work: when the active column changes, glide the row so the column you just finished sits at the
  // left edge and the one you're moving to is fully in view. Waits for the 200 ms width animation to settle first,
  // and never moves the page up or down.
  // A column you clicked into yourself never slides out from under the cursor: it only scrolls the little needed
  // to show it whole. The glide is for moving on after a pick.
  const clicked = useRef(false);
  useEffect(() => {
    const byClick = clicked.current;
    clicked.current = false;
    const t = setTimeout(() => {
      const row = box.current;
      const el = row?.querySelector<HTMLElement>(`[data-dim="${active}"]`);
      if (!row || !el) return;
      if (byClick) {
        const over = el.offsetLeft + el.offsetWidth - (row.scrollLeft + row.clientWidth);
        if (over > 0) row.scrollTo({ left: row.scrollLeft + over, behavior: 'smooth' });
        else if (el.offsetLeft < row.scrollLeft) row.scrollTo({ left: el.offsetLeft, behavior: 'smooth' });
        return;
      }
      const prev = el.previousElementSibling as HTMLElement | null;
      // the row is position: relative, so offsetLeft is measured from the row itself
      const left = Math.max(0, (prev ?? el).offsetLeft);
      const fits = el.offsetLeft + el.offsetWidth - row.scrollLeft <= row.clientWidth && el.offsetLeft >= row.scrollLeft;
      if (!fits || left > row.scrollLeft) row.scrollTo({ left, behavior: 'smooth' });
    }, 230);
    return () => clearTimeout(t);
  }, [active]);

  return (
    <div ref={box} className="relative flex h-[380px] overflow-x-auto scroll-smooth rounded-md border border-border bg-background">
      {dims.map(d => (
        <div key={d} data-dim={d} className="flex">
          <Column
            title={TITLES[d]} options={optionsFor(d, facets, d === 'series' ? list : series)} selected={filters[d] ?? []}
            active={active === d} onFocus={() => { if (active !== d) { clicked.current = true; setActive(d); } }}
            onOnly={v => onOnly(d, v)} onToggle={v => onToggle(d, v)} onClear={() => onClear(d)}
            unit="statistics"
            onQuery={d === 'series' ? setSq : undefined}
            footer={d === 'series' && list && list.total > list.items.length
              ? `Showing the ${list.items.length} plainest of ${list.total.toLocaleString()}. Type above to find others.` : undefined}
          />
        </div>
      ))}
    </div>
  );
}
