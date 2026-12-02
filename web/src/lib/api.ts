// Client for the DuckDB API (docs/contract.md). Every filter is repeatable: OR within a dim, AND across dims.

export const DIMS = ['topic', 'commodity', 'measure', 'who', 'breakdown', 'series', 'level', 'state', 'county', 'year'] as const;
export type Dim = (typeof DIMS)[number];
export type Filters = Partial<Record<Dim, string[]>>;

export interface FacetValue { value: string; label: string; count: number }
export interface Facets { series: number; facets: Partial<Record<Dim, FacetValue[]>> }
export interface Series {
  id: string; label: string; nass: { short_desc: string; domain: string };
  unit: string; years: number[]; levels: string[]; categories: number;
}
export interface SeriesList { total: number; items: Series[] }
export interface Suggestion { dim: Dim; value: string; label: string; detail?: string; count?: number }
export interface Cell { value: number | null; code: string | null; cv: number | null }
export interface TableRow { key: string; label: string; kind?: string; fips?: string; state?: string }
export interface TableData {
  title: string; nass: { short_desc: string; domain: string }; unit: string;
  rows: TableRow[]; cols: { key: string; label: string }[]; cells: Cell[][];
  total?: Cell[]; quickstats_url?: string; notes?: string[];
}
export type RowsBy = 'place' | 'year' | 'category';
export type ColsBy = 'none' | 'year' | 'category';

export function params(filters: Filters, extra: Record<string, string | number | undefined> = {}) {
  const p = new URLSearchParams();
  for (const d of DIMS) for (const v of filters[d] ?? []) p.append(d, v);
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== '') p.set(k, String(v));
  return p;
}

async function get<T>(path: string, p: URLSearchParams, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api/${path}?${p}`, { signal });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text().catch(() => '')}`);
  return res.json() as Promise<T>;
}

export const api = {
  facets: (f: Filters, s?: AbortSignal) => get<Facets>('facets', params(f), s),
  series: (f: Filters, limit: number, s?: AbortSignal) => get<SeriesList>('series', params(f, { limit }), s),
  suggest: (q: string, s?: AbortSignal) => get<Suggestion[]>('suggest', params({}, { q }), s),
  table: (f: Filters, rows: RowsBy, cols: ColsBy, s?: AbortSignal) => get<TableData>('table', params(f, { rows, cols }), s),
  csvUrl: (f: Filters, rows: RowsBy, cols: ColsBy) => `/api/csv?${params(f, { rows, cols })}`,
};
