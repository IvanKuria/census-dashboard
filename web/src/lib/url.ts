// The whole query lives in the URL (?commodity=ALMONDS&who=Female...), so a link or a saved search is the query itself.
import { DIMS, type ColsBy, type Dim, type DisplayMode, type Filters, type RowsBy, type VizMode } from './api';

export interface View { rows: RowsBy | 'auto'; cols: ColsBy | 'auto'; cv: boolean; mode: DisplayMode; viz: VizMode }
export interface UrlState { filters: Filters; view: View }

const ROWS = ['auto', 'place', 'year', 'category'] as const;
const COLS = ['auto', 'none', 'year', 'category'] as const;
const MODES = ['values', 'pct_total', 'pct_change'] as const;
const VIZS = ['table', 'bars', 'map'] as const;

export function read(search = location.search): UrlState {
  const p = new URLSearchParams(search);
  const filters: Filters = {};
  for (const d of DIMS) {
    const v = p.getAll(d).filter(x => x.length > 0 && x.length < 300);
    if (v.length) filters[d] = [...new Set(v)];
  }
  const rows = p.get('rows'), cols = p.get('cols'), mode = p.get('mode'), viz = p.get('viz');
  return {
    filters,
    view: {
      rows: (ROWS as readonly string[]).includes(rows ?? '') ? (rows as View['rows']) : 'auto',
      cols: (COLS as readonly string[]).includes(cols ?? '') ? (cols as View['cols']) : 'auto',
      cv: p.get('cv') === '1',
      mode: (MODES as readonly string[]).includes(mode ?? '') ? (mode as DisplayMode) : 'values',
      viz: (VIZS as readonly string[]).includes(viz ?? '') ? (viz as VizMode) : 'table',
    },
  };
}

export function write(s: UrlState) {
  const p = new URLSearchParams();
  for (const d of DIMS) for (const v of s.filters[d] ?? []) p.append(d, v);
  if (s.view.rows !== 'auto') p.set('rows', s.view.rows);
  if (s.view.cols !== 'auto') p.set('cols', s.view.cols);
  if (s.view.cv) p.set('cv', '1');
  if (s.view.mode !== 'values') p.set('mode', s.view.mode);
  if (s.view.viz !== 'table') p.set('viz', s.view.viz);
  const q = p.toString();
  history.replaceState(null, '', q ? `?${q}` : location.pathname);
}

export function toggle(f: Filters, d: Dim, v: string): Filters {
  const cur = f[d] ?? [];
  const next = cur.includes(v) ? cur.filter(x => x !== v) : [...cur, v];
  return clean({ ...f, [d]: next });
}
export const only = (f: Filters, d: Dim, v: string): Filters => clean({ ...f, [d]: (f[d] ?? []).length === 1 && f[d]![0] === v ? [] : [v] });
export const clear = (f: Filters, d: Dim): Filters => clean({ ...f, [d]: [] });
export function clean(f: Filters): Filters {
  const out: Filters = {};
  for (const d of DIMS) if (f[d]?.length) out[d] = f[d];
  // A county only makes sense inside a chosen state.
  if (!out.state) delete out.county;
  return out;
}
