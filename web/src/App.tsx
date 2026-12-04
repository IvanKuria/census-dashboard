import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, isGroup, params, type ColsBy, type Dim, type Filters, type RowsBy, type Suggestion } from '@/lib/api';
import { clean, clear, only, read, toggle, write, type UrlState, type View } from '@/lib/url';
import { useFetch } from '@/lib/useFetch';
import { Cascade, ORDER, TITLES } from '@/components/Cascade';
import { Boundary, ErrorNote } from '@/components/Problem';
import { Pills } from '@/components/Pills';
import { SearchBar } from '@/components/SearchBar';
import { DataView, type Breadcrumb } from '@/components/DataView';
import { SavedMenu } from '@/components/Saved';
import { cn } from '@/lib/utils';

export default function App() {
  const [state, setState] = useState<UrlState>(() => read());
  const commit = useCallback((s: UrlState) => { write(s); setState(s); }, []);
  const setFilters = (f: Filters) => commit({ ...state, filters: f });
  const { filters, view } = state;

  const key = params(filters).toString();
  const facets = useFetch(key, s => api.facets(filters, s));
  const series = useFetch(key, s => api.series(filters, 80, s));

  // The column being worked in: after a pick, move to the next column that still needs a choice
  // once the updated facets arrive so 1-option columns are skipped cleanly.
  const [active, setActive] = useState<Dim>(() => ORDER.find(d => !filters[d]?.length) ?? 'topic');
  const [collapsed, setCollapsed] = useState(false);
  const [resetSeq, setResetSeq] = useState(0);
  const pendingAdvance = useRef<{ from: Dim; key: string } | null>(null);
  useEffect(() => {
    const p = pendingAdvance.current;
    if (!p || p.key !== key || !facets.data || facets.stale) return;
    pendingAdvance.current = null;
    const i = ORDER.indexOf(p.from);
    const next = ORDER.slice(i + 1).find(d => {
      if (filters[d]?.length) return false;
      if (d === 'county' && !filters.state?.length) return false;
      if (d === 'series') return (facets.data!.series ?? 0) > 1;
      const realOpts = (facets.data!.facets[d] ?? []).filter(o => !o.members);
      return realOpts.length > 1;
    });
    if (next) setActive(next);
  }, [key, filters, facets.data, facets.stale]);

  const onOnly = (d: Dim, v: string) => {
    const f = only(filters, d, v);
    setFilters(f);
    pendingAdvance.current = f[d]?.length ? { from: d, key: params(f).toString() } : null;
  };
  const onToggle = (d: Dim, v: string) => {
    let f = toggle(filters, d, v);
    // When picking a group (e.g. West), drop redundant individual members already in filters[d].
    if (isGroup(v) && f[d]?.includes(v)) {
      const members = new Set(facets.data?.facets[d]?.find(o => o.value === v)?.members ?? []);
      if (members.size) f = clean({ ...f, [d]: f[d]!.filter(x => x === v || !members.has(x)) });
    }
    setFilters(f);
  };
  const applySuggestions = (items: Suggestion[]) => {
    let f = filters;
    for (const s of items) {
      if (s.dim === 'county' && s.state && !(f.state ?? []).includes(s.state)) {
        f = toggle(f, 'state', s.state);
      }
      if (!(f[s.dim] ?? []).includes(s.value)) f = toggle(f, s.dim, s.value);
    }
    setFilters(f);
    if (items.length) setActive(items[items.length - 1].dim);
  };
  const onPick = (s: Suggestion) => applySuggestions([s]);
  const resetAll = () => { pendingAdvance.current = null; setFilters({}); setActive('topic'); setCollapsed(false); setResetSeq(n => n + 1); };

  // Show the table as soon as one statistic is pinned down, OR preview the plainest matching table
  // once a subject (crop, producer group, measure, breakdown) is picked—no dead zone while narrowing.
  const explicitOne = filters.series?.length === 1 ? filters.series[0] : series.data?.total === 1 ? series.data.items[0].id : null;
  const hasSubject = !!(
    filters.commodity?.length ||
    filters.who?.length ||
    filters.measure?.length ||
    filters.breakdown?.length ||
    (filters.topic?.length && (series.data?.total ?? 999) <= 80)
  );
  const one = explicitOne ?? (hasSubject && series.data?.items[0] ? series.data.items[0].id : null);
  const isPreview = !explicitOne && !!one && (series.data?.total ?? 0) > 1;
  const picked = series.data?.items.find(s => s.id === one);

  const levels = facets.data?.facets.level?.map(l => l.value) ?? [];
  const level = filters.level?.length
    ? filters.level
    : levels.length
      ? [filters.county?.length && levels.includes('county') ? 'county' : levels.includes('state') ? 'state' : levels[0]]
      : undefined;
  const latest = facets.data?.facets.year?.map(y => y.value).sort().reverse()[0];
  const years = filters.year?.length ? filters.year : latest ? [latest] : undefined;
  const stateCount = filters.state?.length
    ? filters.state.reduce((n, v) => n + (facets.data?.facets.state?.find(o => o.value === v)?.members?.length ?? 1), 0)
    : 50;
  const placeCount = level?.[0] === 'national' ? 1 : level?.[0] === 'state' ? stateCount : (filters.county?.length || 2);
  const hasCategories = (picked?.categories ?? 1) > 1 || (picked?.members?.length ?? 0) > 1;
  const rows: RowsBy = view.rows !== 'auto' ? view.rows : (years?.length ?? 1) > 1 && placeCount <= 1 ? 'year' : 'place';
  const cols: ColsBy = view.cols !== 'auto' && view.cols !== rows
    ? view.cols
    : rows !== 'category' && hasCategories ? 'category' : rows !== 'year' && (years?.length ?? 1) > 1 ? 'year' : 'none';
  const tableFilters = useMemo<Filters | null>(
    () => (one && level && years ? { ...filters, series: [one], level, year: years } : null),
    [one, level?.join(), years?.join(), key],
  );
  const table = useFetch(tableFilters ? `${params(tableFilters)}|${rows}|${cols}` : null, s => api.table(tableFilters!, rows, cols, s));
  const note = [
    !filters.year?.length && latest ? `Showing ${latest}, the latest census. Pick more in Year.` : '',
    !filters.level?.length && level ? `Geography: ${level[0]}.` : '',
  ].filter(Boolean).join(' ');

  const setView = (v: Partial<View>) => {
    const next: View = { ...view, ...v };
    const nextRows = next.rows !== 'auto' ? next.rows : rows;
    const nextCols = next.cols !== 'auto' ? next.cols : cols;
    if (v.rows && v.rows === nextCols) next.cols = rows === 'year' || rows === 'category' ? rows : 'auto';
    if (v.cols && v.cols === nextRows) next.rows = cols === 'year' || cols === 'category' ? cols : 'place';
    commit({ ...state, view: next });
  };

  // Click a state row in the table/bars/map to drill into its counties
  const onDrillState = (st: string) => {
    setFilters(clean({ ...filters, state: [st], county: [], level: levels.includes('county') ? ['county'] : filters.level }));
  };

  // Step back out from a county/state drill-down (used by Map/Bars back button and Escape)
  const resetPlace = useMemo(() => {
    if (filters.county?.length && filters.state?.length === 1 && !isGroup(filters.state[0])) {
      const st = filters.state[0];
      const stName = facets.data?.facets.state?.find(o => o.value === st)?.label ?? st;
      return {
        label: `${stName} counties`,
        action: () => setFilters(clean({ ...filters, county: [], level: levels.includes('county') ? ['county'] : filters.level })),
      };
    }
    if (filters.state?.length || level?.[0] === 'county') {
      return {
        label: 'All US states',
        action: () => setFilters(clean({ ...filters, state: [], county: [], level: levels.includes('state') ? ['state'] : [] })),
      };
    }
    return null;
  }, [filters, facets.data, level, levels]);

  // Quiet breadcrumbs for place drill-down
  const breadcrumbs = useMemo<Breadcrumb[] | undefined>(() => {
    const st = filters.state?.length === 1 && !isGroup(filters.state[0]) ? filters.state[0] : null;
    if (!st) return undefined;
    const stName = facets.data?.facets.state?.find(o => o.value === st)?.label ?? st;
    const cty = filters.county?.length === 1 ? filters.county[0] : null;
    const ctyName = cty ? (facets.data?.facets.county?.find(o => o.value === cty)?.label ?? cty) : null;
    const crumbs: Breadcrumb[] = [
      { label: 'United States', onClick: () => setFilters(clean({ ...filters, state: [], county: [], level: ['state'] })) },
    ];
    if (ctyName) {
      crumbs.push({ label: stName, onClick: () => setFilters(clean({ ...filters, state: [st], county: [], level: ['county'] })) });
      crumbs.push({ label: ctyName });
    } else {
      crumbs.push({ label: level?.[0] === 'county' ? `${stName} counties` : stName });
    }
    return crumbs;
  }, [filters, facets.data, level]);

  // Picks that match nothing any more (an old link or saved search): name them and offer to drop them.
  const gone = facets.data ? ORDER.flatMap((d): { d: Dim; v: string }[] => {
    if (d === 'series') {
      return filters.series?.length && facets.data!.series === 0
        ? filters.series.map(v => ({ d, v }))
        : [];
    }
    return (filters[d] ?? []).filter(v => !facets.data!.facets[d]?.some(o => o.value === v)).map(v => ({ d, v }));
  }) : [];
  const dropGone = () => { let f = filters; for (const g of gone) f = toggle(f, g.d, g.v); setFilters(f); };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border">
        <div className="max-w-[1440px] mx-auto px-6 h-13 flex items-center gap-4">
          <div className="flex items-baseline gap-2.5">
            <span className="font-semibold tracking-tight text-[15px]">Census of Agriculture</span>
            <span className="hidden sm:inline text-[12px] text-muted-foreground">USDA NASS · 2002–2022</span>
          </div>
          <div className="ml-auto">
            <SavedMenu title={table.data?.title ?? ''} onOpen={s => { history.replaceState(null, '', s); setState(read(s)); }} />
          </div>
        </div>
      </header>

      <main className="max-w-[1440px] mx-auto px-6 py-4 space-y-3">
        <Boundary name="search"><SearchBar onPick={onPick} onPickMany={applySuggestions} /></Boundary>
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
            onFocus={d => { setCollapsed(false); setActive(d); }}
            onClear={d => setFilters(clear(filters, d))}
            onClearAll={resetAll}
          />
        </Boundary>
        <div className="flex items-center justify-between text-[12px] text-muted-foreground">
          <span>
            {facets.data ? `${facets.data.series.toLocaleString()} statistics match` : facets.loading ? 'Loading…' : ''}
            {facets.data?.series === 0 && <button onClick={resetAll} className="ml-2 underline underline-offset-2">Start over</button>}
          </span>
          <span className="hidden sm:inline">Click a name to pick · tick boxes for several · hover <span className="font-medium">i</span> for NASS definitions</span>
        </div>
        <Boundary name="columns">
          <Cascade
            filters={filters} facets={facets.data} series={series.data}
            active={active} setActive={setActive}
            onOnly={onOnly} onToggle={onToggle} onClear={d => setFilters(clear(filters, d))}
            resetSeq={resetSeq}
            collapsed={collapsed} setCollapsed={setCollapsed}
          />
        </Boundary>

        <div className="pt-3">
          {/* Quiet sibling table switcher when previewing the #1 ranked table among multiple matches */}
          {isPreview && series.data && (
            <div className="mb-3 flex flex-wrap items-center gap-1.5 pb-2.5 border-b border-border/70 text-[12px]">
              <span className="text-muted-foreground mr-1">
                Showing top of <span className="tnum font-medium text-foreground">{series.data.total.toLocaleString()}</span> tables:
              </span>
              {series.data.items.slice(0, 5).map((s, idx) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onOnly('series', s.id)}
                  className={cn(
                    'h-6 px-2 rounded-sm border max-w-[34ch] truncate transition-colors',
                    idx === 0
                      ? 'border-[var(--accent-ink)] bg-[color-mix(in_oklch,var(--accent-ink)_10%,white)] text-foreground font-medium'
                      : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted',
                  )}
                  title={s.label}
                >
                  {s.label}
                </button>
              ))}
              {series.data.total > 5 && (
                <button
                  type="button"
                  onClick={() => { setCollapsed(false); setActive('series'); }}
                  className="h-6 px-2 text-muted-foreground hover:text-[var(--accent-ink)]"
                >
                  All {series.data.total.toLocaleString()} in Statistic →
                </button>
              )}
            </div>
          )}

          <Boundary name="table">
            {one
              ? <DataView
                  data={table.data && (!table.stale || table.data.id === one) ? table.data : undefined}
                  loading={table.loading} error={table.error} onRetry={table.retry}
                  rows={rows} cols={cols} cv={view.cv} mode={view.mode} viz={view.viz}
                  setView={setView} note={note}
                  breadcrumbs={breadcrumbs}
                  onDrillState={onDrillState}
                  onResetPlace={resetPlace?.action}
                  resetLabel={resetPlace?.label}
                  csvUrl={tableFilters ? api.csvUrl(tableFilters, rows, cols) : null}
                />
              : series.data && series.data.total > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-[13px] text-muted-foreground">
                  <span>Pick any crop, producer group, measure, or statistic above to view its numbers.</span>
                  <button
                    type="button"
                    onClick={() => { setCollapsed(false); setActive('series'); }}
                    className="h-7 px-2.5 rounded-sm border border-border text-[12px] text-foreground hover:bg-muted"
                  >
                    Jump to Statistic
                  </button>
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
