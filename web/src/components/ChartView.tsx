import { useRef, useState } from 'react';
import { ArrowLeft, Download } from 'lucide-react';
import type { ColsBy, DisplayMode, RowsBy, TableData } from '@/lib/api';
import { downloadPng, downloadSvg } from '@/lib/exportSvg';
import { cn } from '@/lib/utils';

interface Props {
  data: TableData;
  rowsBy: RowsBy;
  colsBy: ColsBy;
  cv: boolean;
  mode: DisplayMode;
  onDrillState?: (state: string) => void;
  onResetPlace?: () => void;
  resetLabel?: string;
}

const fmtShort = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1_000_000) return `${(v / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 2 })}M`;
  if (a >= 10_000) return `${Math.round(v / 1_000).toLocaleString()}k`;
  return v.toLocaleString(undefined, { maximumFractionDigits: 1 });
};

const STROKES = ['var(--accent-ink)', '#3f3f46', '#0f766e', '#b45309', '#7c3aed', '#be123c'];

// Editorial Tufte / NYT statistical charts — all rendered as clean vector SVG with publication SVG/PNG export:
// 1. Trend line (rows === 'year'): direct end-of-line labels (collision-spaced), interactive vertical crosshair, 2017 shift line.
// 2. Dumbbell plot (cols === 'year', 2+ years): hollow start dot -> solid latest dot, colored gain/loss stem, sortable by latest / % / abs change.
// 3. Aligned small-multiples (cols === 'category', 2–6 cols): side-by-side aligned bar columns sharing row order (never stacks overlapping groups).
// 4. Ranked horizontal bars: vertical dashed Median reference line, Tufte ±1 SE CV error whiskers when CV is on, hatched (D) withheld bars.
export function ChartView({ data, rowsBy, colsBy, cv, mode, onDrillState, onResetPlace, resetLabel }: Props) {
  const [colIdx, setColIdx] = useState(0);
  const safeCol = colIdx < data.cols.length ? colIdx : 0;
  const [hoverYrIdx, setHoverYrIdx] = useState<number | null>(null);
  const [dumbbellSort, setDumbbellSort] = useState<'latest' | 'pct' | 'abs'>('latest');
  const [layoutPref, setLayoutPref] = useState<'auto' | 'single'>('auto');
  const svgRef = useRef<SVGSVGElement>(null);

  const fname = `${data.nass.short_desc.slice(0, 50).replace(/[^\w]+/g, '_')}_chart`;

  const ExportBtns = ({ subtitle }: { subtitle?: string }) => (
    <div className="flex items-center gap-1.5 text-[11.5px] ml-auto">
      <button
        type="button"
        onClick={() => downloadSvg(svgRef.current, data.title, fname, subtitle)}
        className="h-6 px-2 inline-flex items-center gap-1 rounded-sm border border-border text-muted-foreground hover:text-foreground hover:bg-muted"
        title="Download vector SVG for slides or papers"
      >
        <Download className="size-3" />SVG
      </button>
      <button
        type="button"
        onClick={() => downloadPng(svgRef.current, data.title, fname, subtitle)}
        className="h-6 px-2 inline-flex items-center gap-1 rounded-sm border border-border text-muted-foreground hover:text-foreground hover:bg-muted"
        title="Download 2x PNG image"
      >
        <Download className="size-3" />PNG
      </button>
    </div>
  );

  // ---- MODE 1: Multi-year Trend Line Chart (rows === 'year') ----
  if (rowsBy === 'year' && data.rows.length >= 2) {
    const years = data.rows.map(r => Number(r.key)).filter(n => !Number.isNaN(n));
    const shownCols = data.cols.slice(0, 6);
    const vals = data.cells.flatMap(row => row.slice(0, 6).map(c => c?.value)).filter((v): v is number => v !== null && v !== undefined);
    const maxV = Math.max(...vals, 1);
    const minV = Math.min(0, ...vals);
    const W = 820, H = 290, padL = 64, padR = 178, padT = 24, padB = 34;
    const xOf = (i: number) => padL + (i / Math.max(1, data.rows.length - 1)) * (W - padL - padR);
    const yOf = (v: number) => padT + (1 - (v - minV) / Math.max(1e-9, maxV - minV)) * (H - padT - padB);
    const showShift = years.some(y => y <= 2012) && years.some(y => y >= 2017);
    const idx2017 = data.rows.findIndex(r => r.key === '2017');

    // Direct end-of-line labels with vertical collision nudging
    const endLabels = shownCols
      .map((col, j) => {
        for (let i = data.rows.length - 1; i >= 0; i--) {
          const v = data.cells[i]?.[j]?.value;
          if (v != null) return { j, label: col.label, v, x: xOf(i), y: yOf(v), color: STROKES[j % STROKES.length] };
        }
        return null;
      })
      .filter((x): x is NonNullable<typeof x> => !!x)
      .sort((a, b) => a.y - b.y);
    for (let k = 1; k < endLabels.length; k++) {
      if (endLabels[k].y - endLabels[k - 1].y < 14) endLabels[k].y = endLabels[k - 1].y + 14;
    }

    return (
      <div className="mt-3 rounded-md border border-border bg-background p-4">
        <div className="flex flex-wrap items-center gap-2 mb-2 min-h-6 text-[12px]">
          {onResetPlace && (
            <button
              type="button"
              onClick={onResetPlace}
              className="h-6 px-2 inline-flex items-center gap-1 rounded-sm border border-border text-foreground hover:bg-muted"
            >
              <ArrowLeft className="size-3" />{resetLabel ?? 'All US states'}
            </button>
          )}
          {hoverYrIdx !== null ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
              <span className="font-semibold tnum">{data.rows[hoverYrIdx]?.label}:</span>
              {shownCols.map((c, j) => {
                const v = data.cells[hoverYrIdx]?.[j]?.value;
                return (
                  <span key={c.key} className="inline-flex items-center gap-1">
                    <span className="inline-block size-2 rounded-full" style={{ background: STROKES[j % STROKES.length] }} />
                    <span className="text-muted-foreground">{c.label}</span>
                    <span className="tnum font-medium">{v != null ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : '–'}</span>
                  </span>
                );
              })}
            </div>
          ) : (
            <span className="text-muted-foreground">Hover any census year to compare values</span>
          )}
          <ExportBtns subtitle={data.unit} />
        </div>

        <div className="overflow-x-auto">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            className="w-full max-w-[880px] h-auto text-foreground select-none"
            onMouseLeave={() => setHoverYrIdx(null)}
          >
            {[0, 0.25, 0.5, 0.75, 1].map(t => {
              const v = minV + t * (maxV - minV);
              const y = yOf(v);
              return (
                <g key={t}>
                  <line x1={padL} x2={W - padR} y1={y} y2={y} stroke="var(--color-border)" strokeDasharray={t === 0 ? undefined : '2 3'} />
                  <text x={padL - 8} y={y + 3.5} textAnchor="end" fontSize="10.5" fill="var(--color-muted-foreground)">{fmtShort(v)}</text>
                </g>
              );
            })}
            {showShift && idx2017 >= 0 && (
              <g>
                <line x1={xOf(idx2017)} x2={xOf(idx2017)} y1={padT} y2={H - padB} stroke="var(--color-border)" strokeWidth="1.5" strokeDasharray="3 3" />
                <text x={xOf(idx2017) + 5} y={padT + 10} fontSize="10" fill="var(--color-muted-foreground)">2017: Operators → Producers</text>
              </g>
            )}
            {/* Interactive hover crosshair */}
            {hoverYrIdx !== null && (
              <line x1={xOf(hoverYrIdx)} x2={xOf(hoverYrIdx)} y1={padT} y2={H - padB} stroke="#a1a1aa" strokeWidth="1" />
            )}
            {shownCols.map((col, j) => {
              const pts = data.rows
                .map((_, i) => ({ i, x: xOf(i), v: data.cells[i]?.[j]?.value }))
                .filter((p): p is { i: number; x: number; v: number } => p.v !== null && p.v !== undefined);
              if (!pts.length) return null;
              const d = pts.map((p, k) => `${k === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${yOf(p.v).toFixed(1)}`).join(' ');
              const color = STROKES[j % STROKES.length];
              return (
                <g key={col.key}>
                  <path d={d} fill="none" stroke={color} strokeWidth="2" />
                  {pts.map(p => (
                    <circle
                      key={p.i}
                      cx={p.x}
                      cy={yOf(p.v)}
                      r={hoverYrIdx === p.i ? 4.5 : 3}
                      fill="var(--color-background)"
                      stroke={color}
                      strokeWidth="2"
                    />
                  ))}
                </g>
              );
            })}
            {/* Direct end-of-line labels */}
            {endLabels.map(el => (
              <text key={el.j} x={el.x + 8} y={el.y + 3.5} fontSize="11" fontWeight="500" fill={el.color}>
                {el.label.length > 18 ? `${el.label.slice(0, 17)}…` : el.label} · {fmtShort(el.v)}
              </text>
            ))}
            {/* Invisible hover hit zones per census year */}
            {data.rows.map((r, i) => {
              const cx = xOf(i);
              const step = (W - padL - padR) / Math.max(1, data.rows.length - 1);
              return (
                <g key={r.key}>
                  <text x={cx} y={H - 10} textAnchor="middle" fontSize="11" fontWeight={hoverYrIdx === i ? '600' : '400'} fill="var(--color-muted-foreground)">
                    {r.label}
                  </text>
                  <rect
                    x={cx - step / 2}
                    y={padT}
                    width={step}
                    height={H - padT - padB + 20}
                    fill="transparent"
                    onMouseEnter={() => setHoverYrIdx(i)}
                  />
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    );
  }

  // ---- MODE 2: Tufte Dumbbell Plot (cols === 'year' with 2+ years) ----
  const isDumbbell = layoutPref === 'auto' && colsBy === 'year' && data.cols.length >= 2;
  if (isDumbbell) {
    const firstLbl = data.cols[0].label;
    const lastIdx = data.cols.length - 1;
    const lastLbl = data.cols[lastIdx].label;

    const pairs = data.rows.map((row, i) => {
      const a = data.cells[i]?.[0]?.value ?? null;
      const b = data.cells[i]?.[lastIdx]?.value ?? null;
      const abs = a != null && b != null ? b - a : null;
      const pct = a != null && b != null && a !== 0 ? ((b - a) / Math.abs(a)) * 100 : null;
      return { row, a, b, abs, pct };
    });
    pairs.sort((x, y) => {
      if (dumbbellSort === 'pct') return (y.pct ?? -Infinity) - (x.pct ?? -Infinity);
      if (dumbbellSort === 'abs') return (y.abs ?? -Infinity) - (x.abs ?? -Infinity);
      return (y.b ?? y.a ?? -Infinity) - (x.b ?? x.a ?? -Infinity);
    });

    const shown = pairs.slice(0, 35);
    const maxV = Math.max(1, ...shown.flatMap(p => [p.a ?? 0, p.b ?? 0]));
    const W = 820, rowH = 26, padL = 175, padR = 148, padT = 26, padB = 14;
    const H = padT + shown.length * rowH + padB;
    const xOf = (v: number) => padL + (Math.max(0, v) / maxV) * (W - padL - padR);

    return (
      <div className="mt-3 rounded-md border border-border bg-background p-4">
        <div className="flex flex-wrap items-center gap-2 mb-3 text-[12px]">
          {onResetPlace && (
            <button
              type="button"
              onClick={onResetPlace}
              className="h-6 px-2 inline-flex items-center gap-1 rounded-sm border border-border text-foreground hover:bg-muted"
            >
              <ArrowLeft className="size-3" />{resetLabel ?? 'All US states'}
            </button>
          )}
          <span className="inline-flex items-center gap-3 text-muted-foreground mr-1">
            <span className="inline-flex items-center gap-1"><span className="inline-block size-2.5 rounded-full border-[1.5px] border-foreground bg-background" />{firstLbl}</span>
            <span className="inline-flex items-center gap-1"><span className="inline-block size-2.5 rounded-full bg-[var(--accent-ink)]" />{lastLbl}</span>
          </span>
          <span className="inline-flex rounded-sm border border-border overflow-hidden text-[11.5px]">
            {([['latest', `Sort: ${lastLbl}`], ['pct', '% change'], ['abs', 'Abs change']] as const).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setDumbbellSort(k)}
                className={cn('h-6 px-2 border-r border-border last:border-r-0', dumbbellSort === k ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground')}
              >
                {lbl}
              </button>
            ))}
          </span>
          <button
            type="button"
            onClick={() => setLayoutPref('single')}
            className="h-6 px-2 rounded-sm border border-border text-[11.5px] text-muted-foreground hover:text-foreground"
          >
            Single year
          </button>
          <ExportBtns subtitle={`${firstLbl} to ${lastLbl} · ${data.unit}`} />
        </div>

        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="w-full h-auto select-none">
          {/* Axis ticks */}
          {[0, 0.25, 0.5, 0.75, 1].map(t => {
            const v = t * maxV;
            const x = xOf(v);
            return (
              <g key={t}>
                <line x1={x} x2={x} y1={padT - 4} y2={H - padB} stroke="var(--color-border)" strokeDasharray={t === 0 ? undefined : '2 3'} />
                <text x={x} y={14} textAnchor="middle" fontSize="10" fill="var(--color-muted-foreground)">{fmtShort(v)}</text>
              </g>
            );
          })}
          {shown.map((p, i) => {
            const y = padT + i * rowH + rowH / 2;
            const canDrill = p.row.kind === 'state' && !!p.row.state && !!onDrillState;
            const gain = p.abs != null && p.abs >= 0;
            const stemColor = p.abs == null ? '#a1a1aa' : gain ? '#15803d' : '#b45309';
            return (
              <g key={p.row.key} className="group">
                <text
                  x={padL - 10}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="11.5"
                  fill="var(--color-foreground)"
                  onClick={() => canDrill && onDrillState!(p.row.state!)}
                  className={cn(canDrill && 'cursor-pointer hover:underline')}
                >
                  {p.row.label.length > 22 ? `${p.row.label.slice(0, 21)}…` : p.row.label}
                </text>
                {p.a != null && p.b != null && (
                  <line x1={xOf(p.a)} x2={xOf(p.b)} y1={y} y2={y} stroke={stemColor} strokeWidth="2" strokeOpacity="0.75" />
                )}
                {p.a != null && (
                  <circle cx={xOf(p.a)} cy={y} r="3.5" fill="var(--color-background)" stroke="#52525b" strokeWidth="1.5">
                    <title>{p.row.label} ({firstLbl}): {p.a.toLocaleString()}</title>
                  </circle>
                )}
                {p.b != null && (
                  <circle cx={xOf(p.b)} cy={y} r="4" fill={p.a != null ? stemColor : 'var(--accent-ink)'}>
                    <title>{p.row.label} ({lastLbl}): {p.b.toLocaleString()}</title>
                  </circle>
                )}
                <text x={W - padR + 10} y={y + 4} fontSize="11" fill="var(--color-foreground)">
                  {p.b != null ? fmtShort(p.b) : '–'}
                </text>
                {p.pct != null && (
                  <text x={W - 6} y={y + 4} textAnchor="end" fontSize="11" fontWeight="500" fill={stemColor}>
                    {p.pct > 0 ? '+' : ''}{p.pct.toFixed(1)}%
                  </text>
                )}
              </g>
            );
          })}
        </svg>
        {pairs.length > shown.length && (
          <p className="mt-2 text-[11.5px] text-muted-foreground">Showing top {shown.length} of {pairs.length.toLocaleString()} rows.</p>
        )}
      </div>
    );
  }

  // ---- MODE 3: Aligned Small-Multiples (2–6 category columns) ----
  const isSmallMultiples = layoutPref === 'auto' && colsBy === 'category' && data.cols.length >= 2 && data.cols.length <= 6;
  if (isSmallMultiples) {
    const ranked = data.rows.map((row, i) => ({
      row,
      cells: data.cells[i] ?? [],
      maxRow: Math.max(...(data.cells[i] ?? []).map(c => c?.value ?? -Infinity)),
    }));
    ranked.sort((a, b) => b.maxRow - a.maxRow);

    const shown = ranked.slice(0, 30);
    const nCols = data.cols.length;
    const colMaxes = data.cols.map((_, j) => Math.max(1, ...shown.map(r => r.cells[j]?.value ?? 0)));
    const padL = 165, colW = Math.floor((820 - padL - 12) / nCols), gap = 14, rowH = 24, padT = 32, padB = 12;
    const W = padL + nCols * colW + 12;
    const H = padT + shown.length * rowH + padB;

    return (
      <div className="mt-3 rounded-md border border-border bg-background p-4">
        <div className="flex flex-wrap items-center gap-2 mb-3 text-[12px]">
          {onResetPlace && (
            <button type="button" onClick={onResetPlace} className="h-6 px-2 inline-flex items-center gap-1 rounded-sm border border-border text-foreground hover:bg-muted">
              <ArrowLeft className="size-3" />{resetLabel ?? 'All US states'}
            </button>
          )}
          <span className="text-muted-foreground">Aligned small multiples (independent scales per column, never stacked)</span>
          <button
            type="button"
            onClick={() => setLayoutPref('single')}
            className="h-6 px-2 rounded-sm border border-border text-[11.5px] text-muted-foreground hover:text-foreground"
          >
            Single column
          </button>
          <ExportBtns subtitle={data.unit} />
        </div>

        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="w-full h-auto select-none">
          <defs>
            <pattern id="sm-hatch" width="5" height="5" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
              <line x1="0" y1="0" x2="0" y2="5" stroke="#d4d4d8" strokeWidth="1.2" />
            </pattern>
          </defs>
          {/* Column headers */}
          {data.cols.map((c, j) => {
            const x0 = padL + j * colW;
            return (
              <g key={c.key}>
                <text x={x0} y={18} fontSize="11" fontWeight="600" fill="var(--color-foreground)">
                  {c.label.length > 18 ? `${c.label.slice(0, 17)}…` : c.label}
                </text>
                <line x1={x0} x2={x0} y1={padT - 4} y2={H - padB} stroke="var(--color-border)" />
              </g>
            );
          })}
          {shown.map((item, i) => {
            const y = padT + i * rowH;
            const canDrill = item.row.kind === 'state' && !!item.row.state && !!onDrillState;
            return (
              <g key={item.row.key}>
                <text
                  x={padL - 10}
                  y={y + 15}
                  textAnchor="end"
                  fontSize="11.5"
                  fill="var(--color-foreground)"
                  onClick={() => canDrill && onDrillState!(item.row.state!)}
                  className={cn(canDrill && 'cursor-pointer hover:underline')}
                >
                  {item.row.label.length > 21 ? `${item.row.label.slice(0, 20)}…` : item.row.label}
                </text>
                {data.cols.map((_, j) => {
                  const x0 = padL + j * colW;
                  const maxBar = colW - gap - 44;
                  const cell = item.cells[j];
                  const val = cell?.value;
                  const bw = val != null && val > 0 ? Math.max(1.5, (val / colMaxes[j]) * maxBar) : 0;
                  return (
                    <g key={j}>
                      {val != null ? (
                        <>
                          <rect x={x0 + 1} y={y + 5} width={bw} height={13} rx="1.5" fill="var(--accent-ink)" fillOpacity="0.78">
                            <title>{item.row.label} · {data.cols[j].label}: {val.toLocaleString()}</title>
                          </rect>
                          <text x={x0 + bw + 5} y={y + 15} fontSize="10" fill="var(--color-muted-foreground)">
                            {fmtShort(val)}
                          </text>
                        </>
                      ) : cell?.code ? (
                        <rect x={x0 + 1} y={y + 5} width={maxBar * 0.45} height={13} fill="url(#sm-hatch)">
                          <title>{item.row.label}: {data.codes?.[cell.code]?.label ?? cell.code}</title>
                        </rect>
                      ) : (
                        <text x={x0 + 4} y={y + 15} fontSize="10" fill="#a1a1aa">–</text>
                      )}
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
      </div>
    );
  }

  // ---- MODE 4: Ranked Horizontal Bar Chart (with Median line & Tufte ±CV% error whiskers) ----
  const totalVal = mode === 'pct_total' ? (data.total?.[safeCol]?.value ?? null) : null;
  const ranked = data.rows.map((row, i) => {
    const cell = data.cells[i]?.[safeCol];
    const raw = cell?.value ?? null;
    const val = raw != null && totalVal ? (raw / totalVal) * 100 : raw;
    return { row, cell, val };
  });
  ranked.sort((a, b) => (b.val ?? -Infinity) - (a.val ?? -Infinity));

  const shown = ranked.slice(0, 40);
  const numericAll = ranked.map(r => r.val).filter((v): v is number => v !== null && v >= 0).sort((a, b) => a - b);
  const median = numericAll.length ? numericAll[Math.floor(numericAll.length / 2)] : null;
  const maxVal = Math.max(
    1,
    ...shown.map(r => {
      if (r.val == null) return 0;
      const se = cv && r.cell?.cv != null ? r.val * (r.cell.cv / 100) : 0;
      return r.val + se;
    }),
  );

  const W = 820, rowH = 25, padL = 185, padR = 96, padT = 26, padB = 14;
  const H = padT + shown.length * rowH + padB;
  const xOf = (v: number) => padL + (Math.max(0, v) / maxVal) * (W - padL - padR);
  const canSwitchAuto = (colsBy === 'year' && data.cols.length >= 2) || (colsBy === 'category' && data.cols.length >= 2 && data.cols.length <= 6);

  return (
    <div className="mt-3 rounded-md border border-border bg-background p-4">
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
            <span className="text-muted-foreground mr-0.5">Column:</span>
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
        {canSwitchAuto && (
          <button
            type="button"
            onClick={() => setLayoutPref('auto')}
            className="h-6 px-2 rounded-sm border border-border text-[11.5px] text-muted-foreground hover:text-foreground"
          >
            {colsBy === 'year' ? 'Dumbbell view' : 'Small multiples'}
          </button>
        )}
        <ExportBtns subtitle={`${data.cols[safeCol]?.label ?? ''} · ${totalVal ? '% of total' : data.unit}${cv ? ' · ±1 SE whiskers' : ''}`} />
      </div>

      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="w-full h-auto select-none">
        <defs>
          <pattern id="bar-hatch" width="6" height="6" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
            <rect width="6" height="6" fill="#f4f4f5" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="#d4d4d8" strokeWidth="1.5" />
          </pattern>
        </defs>
        {/* Axis ticks */}
        {[0, 0.25, 0.5, 0.75, 1].map(t => {
          const v = t * maxVal;
          const x = xOf(v);
          return (
            <g key={t}>
              <line x1={x} x2={x} y1={padT - 4} y2={H - padB} stroke="var(--color-border)" strokeDasharray={t === 0 ? undefined : '2 3'} />
              <text x={x} y={14} textAnchor="middle" fontSize="10" fill="var(--color-muted-foreground)">
                {totalVal ? `${v.toFixed(0)}%` : fmtShort(v)}
              </text>
            </g>
          );
        })}

        {/* Bars */}
        {shown.map(({ row, cell, val }, i) => {
          const y = padT + i * rowH;
          const cy = y + rowH / 2;
          const canDrill = row.kind === 'state' && !!row.state && !!onDrillState;
          const bw = val != null && val > 0 ? Math.max(1.5, xOf(val) - padL) : 0;
          const se = cv && val != null && cell?.cv != null ? val * (cell.cv / 100) : null;
          return (
            <g key={row.key}>
              <text
                x={padL - 10}
                y={cy + 4}
                textAnchor="end"
                fontSize="11.5"
                fill="var(--color-foreground)"
                onClick={() => canDrill && onDrillState!(row.state!)}
                className={cn(canDrill && 'cursor-pointer hover:underline')}
              >
                {row.label.length > 24 ? `${row.label.slice(0, 23)}…` : row.label}
              </text>
              {val != null ? (
                <>
                  <rect x={padL} y={y + 4.5} width={bw} height={15} rx="1.5" fill="var(--accent-ink)" fillOpacity="0.78">
                    <title>{row.label}: {val.toLocaleString()}{cell?.cv != null ? ` (±${cell.cv}% CV)` : ''}</title>
                  </rect>
                  {/* Tufte ±1 SE error whisker when CV is toggled on */}
                  {se != null && se > 0 && (
                    <g stroke={cell!.cv! >= 30 ? '#b45309' : '#18181b'} strokeWidth="1.2">
                      <line x1={xOf(Math.max(0, val - se))} x2={xOf(val + se)} y1={cy} y2={cy} />
                      <line x1={xOf(Math.max(0, val - se))} x2={xOf(Math.max(0, val - se))} y1={cy - 3.5} y2={cy + 3.5} />
                      <line x1={xOf(val + se)} x2={xOf(val + se)} y1={cy - 3.5} y2={cy + 3.5} />
                    </g>
                  )}
                </>
              ) : cell?.code ? (
                <rect x={padL} y={y + 4.5} width={W - padL - padR} height={15} fill="url(#bar-hatch)">
                  <title>{data.codes?.[cell.code]?.help ?? cell.code}</title>
                </rect>
              ) : null}
              <text x={W - 4} y={cy + 4} textAnchor="end" fontSize="11" fill={val != null ? 'var(--color-foreground)' : 'var(--color-muted-foreground)'}>
                {val != null
                  ? totalVal
                    ? `${val.toFixed(1)}%`
                    : val.toLocaleString(undefined, { maximumFractionDigits: 2 })
                  : cell?.code
                    ? (data.codes?.[cell.code]?.label ?? cell.code)
                    : '–'}
              </text>
            </g>
          );
        })}

        {/* Vertical dashed Median reference line */}
        {median != null && shown.length >= 4 && (
          <g pointerEvents="none">
            <line x1={xOf(median)} x2={xOf(median)} y1={padT - 2} y2={H - padB} stroke="#18181b" strokeOpacity="0.45" strokeWidth="1.2" strokeDasharray="3 3" />
            <text x={xOf(median) + 4} y={padT + 9} fontSize="10" fontWeight="500" fill="#52525b">
              Median {totalVal ? `${median.toFixed(1)}%` : fmtShort(median)}
            </text>
          </g>
        )}
      </svg>

      {ranked.length > shown.length && (
        <p className="mt-2.5 text-[11.5px] text-muted-foreground">
          Showing top {shown.length} of {ranked.length.toLocaleString()} rows. Switch to Table to inspect all rows.
        </p>
      )}
    </div>
  );
}
