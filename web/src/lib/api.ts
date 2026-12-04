// Client for the DuckDB API (docs/contract.md). Every filter is repeatable: OR within a dim, AND across dims.
import { fromResponse, toApiError } from './errors';

export const DIMS = ['topic', 'commodity', 'measure', 'who', 'breakdown', 'series', 'level', 'state', 'county', 'year'] as const;
export type Dim = (typeof DIMS)[number];
export type Filters = Partial<Record<Dim, string[]>>;

export interface FacetValue {
  value: string; label: string; count: number;
  kind?: 'group'; members?: string[]; help?: string; source?: string; // a group ("group:Race") and the values it stands for
  group?: string;                                   // the group this value belongs to
  topic?: string; state?: string;                   // a crop's topic, a county's state
}
export const isGroup = (v: string) => v.startsWith('group:');
export interface Facets { series: number; facets: Partial<Record<Dim, FacetValue[]>> }
export interface Series {
  id: string; label: string; nass: { short_desc: string; domain: string };
  unit: string; years: number[]; levels: string[]; categories: number;
  members?: string[]; // sibling statistics shown side by side (one per producer group)
}
export interface SeriesList { total: number; items: Series[] }
export interface Suggestion { dim: Dim; value: string; label: string; detail?: string; count?: number; state?: string }
export interface Cell { value: number | null; code: string | null; cv: number | null }
export interface TableRow { key: string; label: string; kind?: string; fips?: string; state?: string }
export interface Definition { term: string; help: string; source?: string }
export interface TableData {
  id?: string;
  title: string; nass: { short_desc: string; domain: string; short_descs?: string[] }; unit: string;
  rows: TableRow[]; cols: { key: string; label: string }[]; cells: Cell[][];
  codes?: Record<string, { label: string; help: string; source?: string }>;
  definitions?: Definition[];
  total?: Cell[]; total_label?: string; quickstats_url?: string | null; notes?: string[];
}
export type RowsBy = 'place' | 'year' | 'category';
export type ColsBy = 'none' | 'year' | 'category';
export type DisplayMode = 'values' | 'pct_total' | 'pct_change';
export type VizMode = 'table' | 'bars' | 'map';

export function params(filters: Filters, extra: Record<string, string | number | undefined> = {}) {
  const p = new URLSearchParams();
  for (const d of DIMS) for (const v of filters[d] ?? []) p.append(d, v);
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== '') p.set(k, String(v));
  return p;
}

const TIME_LIMIT_MS = 20_000; // a little above the server's own 10 s limit, so its clearer message usually wins

// Fetch with a time limit; the caller's abort (a newer pick) and the time limit are told apart in toApiError.
async function get<T>(path: string, p: URLSearchParams, signal?: AbortSignal): Promise<T> {
  const limit = AbortSignal.timeout(TIME_LIMIT_MS);
  const both = signal ? AbortSignal.any([signal, limit]) : limit;
  let res: Response;
  try { res = await fetch(`/api/${path}?${p}`, { signal: both, headers: { Accept: 'application/json' } }); }
  catch (e) { throw (limit.aborted ? toApiError(Object.assign(new Error('timeout'), { name: 'TimeoutError' })) : toApiError(e, signal)) ?? e; }
  if (!res.ok) throw await fromResponse(res);
  try { return (await res.json()) as T; }
  catch (e) { throw toApiError(e, signal) ?? e; }
}

/** Download the CSV only if the server produced one; otherwise surface its error instead of saving an error page. */
const STATIC_MODE = import.meta.env.VITE_STATIC === '1';

export async function downloadCsv(url: string, name: string) {
  if (STATIC_MODE && url.startsWith('static:')) {
    const p = new URLSearchParams(url.slice(7));
    const f: Filters = {};
    for (const d of DIMS) { const vs = p.getAll(d); if (vs.length) f[d] = vs; }
    const { staticCsvText } = await import('./staticApi');
    const out = await staticCsvText(f);
    const blob = new Blob([out.text], { type: 'text/csv; charset=utf-8' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: out.name || name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    return;
  }
  let res: Response;
  try { res = await fetch(url, { signal: AbortSignal.timeout(60_000) }); }
  catch (e) { throw toApiError(e) ?? e; }
  if (!res.ok) throw await fromResponse(res);
  const blob = await res.blob();
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export const api = STATIC_MODE
  ? {
      facets: async (f: Filters, _s?: AbortSignal) => (await import('./staticApi')).staticFacets(f),
      series: async (f: Filters, limit: number, _s?: AbortSignal, q?: string) => (await import('./staticApi')).staticSeries(f, limit, q ?? ''),
      suggest: async (q: string, _s?: AbortSignal) => (await import('./staticApi')).staticSuggest(q),
      table: async (f: Filters, rows: RowsBy, cols: ColsBy, _s?: AbortSignal) => (await import('./staticApi')).staticTable(f, rows, cols),
      csvUrl: (f: Filters, rows: RowsBy, cols: ColsBy) => `static:${params(f, { rows, cols })}`,
    }
  : {
      facets: (f: Filters, s?: AbortSignal) => get<Facets>('facets', params(f), s),
      series: (f: Filters, limit: number, s?: AbortSignal, q?: string) => get<SeriesList>('series', params(f, { limit, q }), s),
      suggest: (q: string, s?: AbortSignal) => get<Suggestion[]>('suggest', params({}, { q }), s),
      table: (f: Filters, rows: RowsBy, cols: ColsBy, s?: AbortSignal) => get<TableData>('table', params(f, { rows, cols }), s),
      csvUrl: (f: Filters, rows: RowsBy, cols: ColsBy) => `/api/csv?${params(f, { rows, cols })}`,
    };
