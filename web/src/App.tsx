import { useCallback, useMemo, useState } from 'react';
import { api, DIMS, params, type ColsBy, type Filters, type RowsBy, type Suggestion } from '@/lib/api';
import { clean, read, toggle, write, type UrlState, type View } from '@/lib/url';
import { useFetch } from '@/lib/useFetch';
import { Questions, TITLES } from '@/components/Questions';
import { WhichOne } from '@/components/WhichOne';
import { Boundary, ErrorNote } from '@/components/Problem';
import { Pills } from '@/components/Pills';
import { SearchBar } from '@/components/SearchBar';
import { DataView } from '@/components/DataView';
import { SavedMenu } from '@/components/Saved';

export default function App() {
  const [state, setState] = useState<UrlState>(() => read());
  const commit = useCallback((s: UrlState) => { write(s); setState(s); }, []);
  const setFilters = (f: Filters) => commit({ ...state, filters: clean(f) });
  const { filters, view } = state;

  const key = params(filters).toString();
  const facets = useFetch(key, s => api.facets(filters, s));
  const series = useFetch(key, s => api.series(filters, 80, s));
  const onPick = (s: Suggestion) => setFilters((filters[s.dim] ?? []).includes(s.value) ? filters : toggle(filters, s.dim, s.value));

  // The table appears as soon as the picks pin down one statistic. Unanswered Where and When get sensible defaults.
  const one = filters.series?.length === 1 ? filters.series[0] : series.data?.total === 1 ? series.data.items[0].id : null;
  const picked = series.data?.items.find(s => s.id === one);
  const levels = facets.data?.facets.level?.map(l => l.value) ?? [];
  const level = filters.level?.length ? filters.level
    : levels.length ? [filters.county?.length && levels.includes('county') ? 'county' : levels.includes('state') ? 'state' : levels[0]] : undefined;
  const latest = facets.data?.facets.year?.map(y => y.value).sort().reverse()[0];
  const years = filters.year?.length ? filters.year : latest ? [latest] : undefined;
  const placeCount = level?.[0] === 'national' ? 1 : level?.[0] === 'state' ? (filters.state?.length || 50) : (filters.county?.length || 2);
  const rows: RowsBy = view.rows !== 'auto' ? view.rows : (years?.length ?? 1) > 1 && placeCount <= 1 ? 'year' : 'place';
  const cols: ColsBy = view.cols !== 'auto' ? view.cols : (picked?.categories ?? 1) > 1 || (picked?.members?.length ?? 0) > 1 ? 'category' : rows !== 'year' && (years?.length ?? 1) > 1 ? 'year' : 'none';
  const tableFilters = useMemo<Filters | null>(() => (one && level && years ? { ...filters, series: [one], level, year: years } : null), [one, level?.join(), years?.join(), key]);
  const table = useFetch(tableFilters ? `${params(tableFilters)}|${rows}|${cols}` : null, s => api.table(tableFilters!, rows, cols, s));
  const note = [
    !filters.level?.length && !filters.state?.length && level?.[0] === 'state' ? 'Where: every state. Pick a place to narrow.' : '',
  ].filter(Boolean).join(' ');
  const setView = (v: Partial<View>) => commit({ ...state, view: { ...view, ...v } });

  // Picks that match nothing any more (an old link or saved search): name them and offer to drop them.
  const gone = facets.data ? DIMS.flatMap(d => (d === 'series' || (d === 'county' && !facets.data!.facets.county) ? [] : (filters[d] ?? [])
    .filter(v => !facets.data!.facets[d]?.some(o => o.value === v)).map(v => ({ d, v })))) : [];
  const dropGone = () => { let f = filters; for (const g of gone) f = toggle(f, g.d, g.v); setFilters(f); };
  // Sibling statistics (one per producer group) count once, the same way the Which one? list shows them.
  const n = series.data?.total ?? facets.data?.series;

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
            These picks match nothing with the others: {gone.map(g => `${TITLES[g.d]} ${g.v.replace(/^group:/, '')}`).join(', ')}.
            <button onClick={dropGone} className="ml-2 underline underline-offset-2">Remove them</button>
          </div>
        )}
        <Boundary name="picks">
          <Pills filters={filters} facets={facets.data} series={series.data} shownYear={filters.year?.length ? undefined : latest} set={setFilters} />
        </Boundary>
        <div className="flex items-center justify-between text-[12.5px] text-muted-foreground">
          <span>
            {n !== undefined ? `${n.toLocaleString()} ${n === 1 ? 'statistic matches' : 'statistics match'}` : facets.loading ? 'Loading' : ''}
            {n === 0 && <button onClick={() => setFilters({})} className="ml-2 underline underline-offset-2">Start over</button>}
          </span>
          <span className="hidden sm:inline">Click a name to pick it. Tick boxes to pick several. Pick a group to compare its members.</span>
        </div>
        <Boundary name="questions">
          <Questions filters={filters} facets={facets.data} series={series.data} set={setFilters} shownYear={filters.year?.length ? undefined : latest} />
        </Boundary>
        <Boundary name="choices">
          <WhichOne filters={filters} facets={facets.data} series={series.data} set={setFilters} />
        </Boundary>

        <div className="pt-2">
          <Boundary name="table">
            {one
              ? <DataView data={table.stale ? undefined : table.data} loading={table.loading} error={table.error} onRetry={table.retry}
                  rows={rows} cols={cols} cv={view.cv} setView={setView} note={note}
                  csvUrl={tableFilters ? api.csvUrl(tableFilters, rows, cols) : null} />
              : <p className="text-[13px] text-muted-foreground">{series.data && series.data.total > 12 ? 'Answer a few more questions above to narrow it to one statistic.' : ''}</p>}
          </Boundary>
        </div>
      </main>

      <footer className="max-w-[1440px] mx-auto px-6 py-8 text-[12px] text-muted-foreground">
        Data: USDA National Agricultural Statistics Service, Census of Agriculture. Place images: Wikimedia Commons (free licenses, see places/CREDITS.md) and US Census Bureau county outlines. Seals and flags identify places only; no endorsement implied.
      </footer>
    </div>
  );
}
