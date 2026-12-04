import { useMemo, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import type { RowsBy, TableData } from '@/lib/api';
import { PlaceAvatar } from './PlaceAvatar';
import { cn } from '@/lib/utils';

interface Props {
  data: TableData;
  rowsBy: RowsBy;
  onDrillState?: (state: string) => void;
  onResetPlace?: () => void;
  resetLabel?: string;
}

const fmt = (v: number) =>
  Math.abs(v) >= 1_000_000
    ? `${(v / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 2 })}M`
    : v.toLocaleString(undefined, { maximumFractionDigits: 1 });

// Clean, Tufte-style SVG visualization:
// - When rows are Years (2+ census years), renders a minimal multi-series line chart with a 2017 methodology marker.
// - Otherwise renders a ranked horizontal bar chart (top 40 rows, with "(D) withheld" clearly hatched, never hidden).
export function ChartView({ data, rowsBy, onDrillState, onResetPlace, resetLabel }: Props) {
  const [colIdx, setColIdx] = useState(0);
  const safeCol = colIdx < data.cols.length ? colIdx : 0;

  // Multi-year line chart when rows are census years
  const isYearSeries = rowsBy === 'year' && data.rows.length >= 2;
  if (isYearSeries) {
    const years = data.rows.map(r => Number(r.key)).filter(n => !Number.isNaN(n));
    const vals = data.cells.flatMap(row => row.map(c => c?.value)).filter((v): v is number => v !== null && v !== undefined);
    const maxV = Math.max(...vals, 1);
    const minV = Math.min(0, ...vals);
    const W = 760, H = 260, padL = 68, padR = 24, padT = 24, padB = 34;
    const xOf = (i: number) => padL + (i / Math.max(1, data.rows.length - 1)) * (W - padL - padR);
    const yOf = (v: number) => padT + (1 - (v - minV) / Math.max(1e-9, maxV - minV)) * (H - padT - padB);
    const showShift = years.some(y => y <= 2012) && years.some(y => y >= 2017);
    const idx2017 = data.rows.findIndex(r => r.key === '2017');
    const strokes = ['var(--accent-ink)', '#3f3f46', '#0f766e', '#b45309', '#7c3aed', '#be123c'];

    return (
      <div className="mt-3 rounded-md border border-border bg-background p-4">
        <div className="overflow-x-auto">
          <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-[820px] h-auto text-foreground">
            {/* Horizontal gridlines */}
            {[0, 0.25, 0.5, 0.75, 1].map(t => {
              const v = minV + t * (maxV - minV);
              const y = yOf(v);
              return (
                <g key={t}>
                  <line x1={padL} x2={W - padR} y1={y} y2={y} stroke="var(--color-border)" strokeDasharray={t === 0 ? undefined : '2 3'} />
                  <text x={padL - 8} y={y + 3.5} textAnchor="end" className="fill-muted-foreground text-[10.5px] tnum">{fmt(v)}</text>
                </g>
              );
            })}
            {/* 2017 Census methodology shift annotation */}
            {showShift && idx2017 >= 0 && (
              <g>
                <line x1={xOf(idx2017)} x2={xOf(idx2017)} y1={padT} y2={H - padB} stroke="var(--color-border)" strokeWidth="1.5" strokeDasharray="3 3" />
                <text x={xOf(idx2017) + 4} y={padT + 10} className="fill-muted-foreground text-[10px]">2017: Operators → Producers</text>
              </g>
            )}
            {/* Lines (up to 6 columns) */}
            {data.cols.slice(0, 6).map((col, j) => {
              const pts = data.rows
                .map((_, i) => ({ x: xOf(i), v: data.cells[i]?.[j]?.value }))
                .filter((p): p is { x: number; v: number } => p.v !== null && p.v !== undefined);
              if (!pts.length) return null;
              const d = pts.map((p, k) => `${k === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${yOf(p.v).toFixed(1)}`).join(' ');
              const color = strokes[j % strokes.length];
              return (
                <g key={col.key}>
                  <path d={d} fill="none" stroke={color} strokeWidth="2" />
                  {pts.map((p, k) => (
                    <circle key={k} cx={p.x} cy={yOf(p.v)} r="3.5" fill="var(--color-background)" stroke={color} strokeWidth="2">
                      <title>{col.label}: {p.v.toLocaleString()}</title>
                    </circle>
                  ))}
                </g>
              );
            })}
            {/* X-axis year labels */}
            {data.rows.map((r, i) => (
              <text key={r.key} x={xOf(i)} y={H - 10} textAnchor="middle" className="fill-muted-foreground text-[11px] tnum">{r.label}</text>
            ))}
          </svg>
        </div>
        {data.cols.length > 1 && (
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted-foreground">
            {data.cols.slice(0, 6).map((c, j) => (
              <span key={c.key} className="inline-flex items-center gap-1.5">
                <span className="inline-block w-3 h-0.5" style={{ background: strokes[j % strokes.length] }} />
                {c.label}
              </span>
            ))}
            {data.cols.length > 6 && <span>+{data.cols.length - 6} more columns in Table view</span>}
          </div>
        )}
      </div>
    );
  }

  // Ranked horizontal bar chart
  const ranked = useMemo(() => {
    const list = data.rows.map((row, i) => ({ row, cell: data.cells[i]?.[safeCol] }));
    list.sort((a, b) => (b.cell?.value ?? -Infinity) - (a.cell?.value ?? -Infinity));
    return list;
  }, [data, safeCol]);

  const shown = ranked.slice(0, 40);
  const maxVal = Math.max(...shown.map(r => r.cell?.value ?? 0), 1);
  const placeRows = data.rows.some(r => r.fips || r.kind === 'state' || r.kind === 'county');

  return (
    <div className="mt-3 rounded-md border border-border bg-background p-4">
      {(onResetPlace || data.cols.length > 1) && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[12px]">
          {onResetPlace && (
            <button
              type="button"
              onClick={onResetPlace}
              className="h-6 px-2 mr-1 inline-flex items-center gap-1 rounded-sm border border-border bg-background text-foreground hover:bg-muted transition-colors"
            >
              <ArrowLeft className="size-3" />
              {resetLabel ?? 'All US states'}
            </button>
          )}
          {data.cols.length > 1 && (
            <>
              <span className="text-muted-foreground mr-1">Column:</span>
              {data.cols.map((c, j) => (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => setColIdx(j)}
                  className={cn(
                    'h-6 px-2 rounded-sm border transition-colors',
                    j === safeCol
                      ? 'border-[var(--accent-ink)] bg-[color-mix(in_oklch,var(--accent-ink)_10%,white)] text-foreground font-medium'
                      : 'border-border text-muted-foreground hover:text-foreground',
                  )}
                >
                  {c.label}
                </button>
              ))}
            </>
          )}
        </div>
      )}

      <div className="space-y-1.5">
        {shown.map(({ row, cell }) => {
          const val = cell?.value;
          const pct = val != null && val > 0 ? Math.max(0.5, (val / maxVal) * 100) : 0;
          const canDrill = row.kind === 'state' && !!row.state && !!onDrillState;
          return (
            <div key={row.key} className="grid grid-cols-[170px_1fr_92px] sm:grid-cols-[210px_1fr_104px] items-center gap-3 text-[12.5px]">
              <button
                type="button"
                disabled={!canDrill}
                onClick={() => canDrill && onDrillState!(row.state!)}
                className={cn(
                  'inline-flex items-center gap-2 min-w-0 text-left truncate',
                  canDrill ? 'hover:text-[var(--accent-ink)] hover:underline underline-offset-2 cursor-pointer' : 'cursor-default',
                )}
              >
                {placeRows && (
                  <span className="inline-grid place-items-center w-[16px] h-[16px] shrink-0">
                    <PlaceAvatar id={row.fips ?? row.state ?? row.key} size={16} />
                  </span>
                )}
                <span className="truncate">{row.label}</span>
              </button>
              <div className="h-4 bg-muted/45 rounded-[2px] overflow-hidden relative">
                {val != null ? (
                  <div
                    className="h-full rounded-[2px] transition-[width] duration-300"
                    style={{ width: `${pct}%`, background: 'var(--accent-ink)', opacity: 0.78 }}
                  />
                ) : cell?.code ? (
                  <div
                    className="h-full w-full opacity-50"
                    style={{ backgroundImage: 'repeating-linear-gradient(-45deg, transparent, transparent 4px, var(--color-border) 4px, var(--color-border) 5px)' }}
                    title={data.codes?.[cell.code]?.help ?? cell.code}
                  />
                ) : null}
              </div>
              <span className="text-right tnum text-foreground/90">
                {val != null
                  ? val.toLocaleString(undefined, { maximumFractionDigits: 2 })
                  : <span className="text-[11px] text-muted-foreground">{cell?.code ? (data.codes?.[cell.code]?.label ?? cell.code) : '–'}</span>}
              </span>
            </div>
          );
        })}
      </div>

      {ranked.length > shown.length && (
        <p className="mt-3 text-[12px] text-muted-foreground">
          Showing top {shown.length} of {ranked.length.toLocaleString()} rows. Switch to Table to inspect all rows.
        </p>
      )}
    </div>
  );
}
