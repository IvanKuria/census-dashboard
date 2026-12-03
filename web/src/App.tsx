import { useCallback, useMemo, useState } from 'react';
import { api, params, type ColsBy, type Dim, type Filters, type RowsBy, type Suggestion } from '@/lib/api';
import { clear, only, read, toggle, write, type UrlState, type View } from '@/lib/url';
import { useFetch } from '@/lib/useFetch';
import { Cascade, ORDER, TITLES } from '@/components/Cascade';
import { Boundary, ErrorNote } from '@/components/Problem';
import { Pills } from '@/components/Pills';
import { SearchBar } from '@/components/SearchBar';
import { DataView } from '@/components/DataView';
import { SavedMenu } from '@/components/Saved';

export default function App() {
  const [state, setState] = useState<UrlState>(() => read());
  const commit = useCallback((s: UrlState) => { write(s); setState(s); }, []);
  const setFilters = (f: Filters) => commit({ ...state, filters: f });
  const { filters, view } = state;

  const key = params(filters).toString();
  const facets = useFetch(key, s => api.facets(filters, s));
  const series = useFetch(key, s => api.series(filters, 80, s));

  // The column being worked in: after a pick, move to the next column that still needs a choice.
  const [active, setActive] = useState<Dim>(() => ORDER.find(d => !filters[d]?.length) ?? 'topic');
  const advance = (f: Filters, from: Dim) => {
    const i = ORDER.indexOf(from);
    const next = ORDER.slice(i + 1).find(d => !f[d]?.length && (facets.data?.facets[d]?.length ?? 2) > 1 && (d !== 'county' || f.state?.length));
    if (next) setActive(next);
  };
  const onOnly = (d: Dim, v: string) => { const f = only(filters, d, v); setFilters(f); if (f[d]?.length) advance(f, d); };
  const onToggle = (d: Dim, v: string) => setFilters(toggle(filters, d, v));
  const onPick = (s: Suggestion) => { const f = (filters[s.dim] ?? []).includes(s.value) ? filters : toggle(filters, s.dim, s.value); setFilters(f); setActive(s.dim); };

  // The table appears as soon as the picks pin down one statistic. Unpicked geography and year get sensible defaults.
  const one = filters.series?.length === 1 ? filters.series[0] : series.data?.total === 1 ? series.data.items[0].id : null;
  const picked = series.data?.items.find(s => s.id === one);
  const levels = facets.data?.facets.level?.map(l => l.value) ?? [];
  const level = filters.level?.length ? filters.level : levels.length ? [filters.county?.length && levels.includes('county') ? 'county' : levels.includes('state') ? 'state' : levels[0]] : undefined; // a picked state shows the state itself; counties when a county (or County under Geography) is picked
  const latest = facets.data?.facets.year?.map(y => y.value).sort().reverse()[0];
  const years = filters.year?.length ? filters.year : latest ? [latest] : undefined;
  const placeCount = level?.[0] === 'national' ? 1 : level?.[0] === 'state' ? (filters.state?.length || 50) : (filters.county?.length || 2);
  const rows: RowsBy = view.rows !== 'auto' ? view.rows : (years?.length ?? 1) > 1 && placeCount <= 1 ? 'year' : 'place';
  const cols: ColsBy = view.cols !== 'auto' ? view.cols : (picked?.categories ?? 1) > 1 || (picked?.members?.length ?? 0) > 1 ? 'category' : rows !== 'year' && (years?.length ?? 1) > 1 ? 'year' : 'none';
  const tableFilters = useMemo<Filters | null>(() => (one && level && years ? { ...filters, series: [one], level, year: years } : null), [one, level?.join(), years?.join(), key]);
  const table = useFetch(tableFilters ? `${params(tableFilters)}|${rows}|${cols}` : null, s => api.table(tableFilters!, rows, cols, s));
  const note = [
    !filters.year?.length && latest ? `Showing ${latest}, the latest census. Pick more in Year.` : '',
    !filters.level?.length && level ? `Geography: ${level[0]}.` : '',
  ].filter(Boolean).join(' ');
  const setView = (v: Partial<View>) => commit({ ...state, view: { ...view, ...v } });

  // Picks that match nothing any more (an old link or saved search): name them and offer to drop them.
  const gone = facets.data ? ORDER.flatMap(d => (d === 'series' ? [] : (filters[d] ?? []).filter(v => !facets.data!.facets[d]?.some(o => o.value === v)).map(v => ({ d, v })))) : [];
  const dropGone = () => { let f = filters; for (const g of gone) f = toggle(f, g.d, g.v); setFilters(f); };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border">
        <div className="max-w-[1440px] mx-auto px-6 h-14 flex items-center gap-4">
          <div>
            <div className="font-semibold tracking-tight leading-tight">Census of Agriculture</div>
            <div className="text-[12px] text-muted-foreground leading-tight">USDA NASS, census years 2002 to 2022</div>
          </div>
          <div className="ml-auto"><SavedMenu title={table.data?.title ?? ''} onOpen={s => { history.replaceState(null, '', s); setState(read(s)); }} /></div>
        </div>
      </header>

      <main className="max-w-[1440px] mx-auto px-6 py-5 space-y-4">
        <Boundary name="search"><SearchBar onPick={onPick} /></Boundary>
        {facets.error && <ErrorNote error={facets.error} onRetry={facets.retry} />}
        {series.error && !facets.error && <ErrorNote error={series.error} onRetry={series.retry} />}
        {gone.length > 0 && (
          <div role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-[13px] text-amber-950">
            These picks match nothing with the others: {gone.map(g => `${TITLES[g.d]} ${g.v}`).join(', ')}.
            <button onClick={dropGone} className="ml-2 underline underline-offset-2">Remove them</button>
          </div>
        )}
        <Boundary name="picks">
        <Pills
          filters={filters} facets={facets.data} series={series.data}
          onFocus={setActive} onClear={d => setFilters(clear(filters, d))} onClearAll={() => { setFilters({}); setActive('topic'); }}
        />
        </Boundary>
        <div className="flex items-center justify-between text-[12.5px] text-muted-foreground">
          <span>
            {facets.data ? `${facets.data.series.toLocaleString()} statistics match` : facets.loading ? 'Loading' : ''}
            {facets.data?.series === 0 && <button onClick={() => { setFilters({}); setActive('topic'); }} className="ml-2 underline underline-offset-2">Start over</button>}
          </span>
          <span>Click a name to pick it. Tick boxes to pick several.</span>
        </div>
        <Boundary name="columns">
          <Cascade
            filters={filters} facets={facets.data} series={series.data}
            active={active} setActive={setActive} onOnly={onOnly} onToggle={onToggle} onClear={d => setFilters(clear(filters, d))}
          />
        </Boundary>

        <div className="pt-4">
          <Boundary name="table">
            {one
              ? <DataView data={table.stale ? undefined : table.data} loading={table.loading} error={table.error} onRetry={table.retry}
                  rows={rows} cols={cols} cv={view.cv} setView={setView} note={note}
                  csvUrl={tableFilters ? api.csvUrl(tableFilters, rows, cols) : null} />
              : series.data && series.data.total > 1 && (
                <div className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-muted/30 px-4 py-3 text-[13px]">
                  <span><span className="font-medium">Next:</span> pick one of the {series.data.total.toLocaleString()} statistics, and its numbers appear here.</span>
                  <button onClick={() => setActive('series')} className="h-8 px-3 rounded-md border border-border bg-background hover:bg-muted">Go to Statistic</button>
                </div>
              )}
          </Boundary>
        </div>
      </main>

      <footer className="max-w-[1440px] mx-auto px-6 py-8 text-[12px] text-muted-foreground">
        Data: USDA National Agricultural Statistics Service, Census of Agriculture. Place images: Wikimedia Commons (free licenses, see places/CREDITS.md) and US Census Bureau county outlines. Seals and flags identify places only; no endorsement implied.
      </footer>
    </div>
  );
}
