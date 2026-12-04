import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, GripHorizontal } from 'lucide-react';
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
  resetSeq?: number;
  collapsed: boolean; setCollapsed: (v: boolean) => void;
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
    help: o.help, source: o.source,
    avatar: d === 'state' || d === 'county' ? <PlaceAvatar id={o.value} size={18} /> : undefined,
  }));
}

export function Cascade({ filters, facets, series, active, setActive, onOnly, onToggle, onClear, resetSeq, collapsed, setCollapsed }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(350);
  // Typing in the Statistic column searches every matching statistic on the server, not just the ones loaded.
  const [sq, setSq] = useState('');
  const [sqDone, setSqDone] = useState('');
  useEffect(() => { const t = setTimeout(() => setSqDone(sq.trim()), 220); return () => clearTimeout(t); }, [sq]);
  const sKey = sqDone ? params(filters, { q: sqDone }).toString() : null;
  const found = useFetch(sKey, sig => api.series(filters, 80, sig, sqDone));
  const list = sqDone ? (found.data ?? (found.loading ? series : undefined)) : series;
  const dims = ORDER.filter(d => d !== 'county' || (filters.state?.length ?? 0) > 0);

  // Follow the work: glide the row so the column you're moving to is cleanly in view.
  const clicked = useRef(false);
  useEffect(() => {
    if (collapsed) return;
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
      const left = Math.max(0, (prev ?? el).offsetLeft);
      const fits = el.offsetLeft + el.offsetWidth - row.scrollLeft <= row.clientWidth && el.offsetLeft >= row.scrollLeft;
      if (!fits || left > row.scrollLeft) row.scrollTo({ left, behavior: 'smooth' });
    }, 210);
    return () => clearTimeout(t);
  }, [active, collapsed]);

  // Finder-style ← / → column navigation & "[" to collapse/expand the cascade
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === '[') {
        e.preventDefault();
        setCollapsed(!collapsed);
        return;
      }
      if (collapsed) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const i = dims.indexOf(active);
        if (i < 0) return;
        const next = dims[i + (e.key === 'ArrowRight' ? 1 : -1)];
        if (next) {
          e.preventDefault();
          setActive(next);
          setTimeout(() => box.current?.querySelector<HTMLElement>(`[data-dim="${next}"] section`)?.focus(), 20);
        }
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [active, dims, collapsed, setActive, setCollapsed]);

  // Draggable vertical resize handle for the cascade
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = height;
    const onMove = (ev: PointerEvent) => setHeight(Math.max(170, Math.min(540, startH + (ev.clientY - startY))));
    const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  if (collapsed) {
    return (
      <div className="flex items-center justify-between border-y border-border py-1.5 text-[12px] text-muted-foreground">
        <span>Filter columns tucked away</span>
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          className="inline-flex items-center gap-1 text-foreground hover:text-[var(--accent-ink)]"
        >
          <ChevronDown className="size-3.5" />
          Show columns <kbd className="ml-1 font-mono text-[10.5px] text-muted-foreground border border-border rounded px-1">[</kbd>
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-md border border-border bg-background overflow-hidden">
      <div ref={box} style={{ height }} className="relative flex overflow-x-auto scroll-smooth">
        {dims.map(d => (
          <div key={d} data-dim={d} className="flex">
            <Column
              title={TITLES[d]}
              options={optionsFor(d, facets, d === 'series' ? list : series)}
              selected={filters[d] ?? []}
              active={active === d}
              onFocus={() => { if (active !== d) { clicked.current = true; setActive(d); } }}
              onOnly={v => onOnly(d, v)}
              onToggle={v => onToggle(d, v)}
              onClear={() => onClear(d)}
              unit="statistics"
              onQuery={d === 'series' ? setSq : undefined}
              resetSeq={resetSeq}
              footer={d === 'series' && list && list.total > list.items.length
                ? `Showing the ${list.items.length} plainest of ${list.total.toLocaleString()}. Type above to find others.` : undefined}
            />
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between h-6 px-3 border-t border-border bg-muted/25 text-[11px] text-muted-foreground select-none">
        <span className="hidden sm:inline">← → columns · ↑ ↓ rows · Enter pick · Space multi-select</span>
        <div
          onPointerDown={startResize}
          title="Drag to resize columns"
          className="flex items-center justify-center px-4 h-full cursor-ns-resize hover:text-foreground"
        >
          <GripHorizontal className="size-3.5" />
        </div>
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          className="inline-flex items-center gap-1 hover:text-foreground"
        >
          <ChevronUp className="size-3" />
          Hide <kbd className="font-mono text-[10px] border border-border rounded px-1">[</kbd>
        </button>
      </div>
    </div>
  );
}
