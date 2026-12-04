import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Download } from 'lucide-react';
import { geoAlbersUsa, geoPath } from 'd3-geo';
import { feature, mesh } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import type { Feature, FeatureCollection, Geometry, MultiLineString } from 'geojson';
import type { Cell, ColsBy, DisplayMode, TableData, TableRow } from '@/lib/api';
import { downloadPng, downloadSvg } from '@/lib/exportSvg';
import { PlaceAvatar } from './PlaceAvatar';
import { cn } from '@/lib/utils';

type ScaleKind = 'quantile' | 'linear' | 'log';

// Lazy-loaded US Atlas TopoJSON (offline, bundled from us-atlas)
let statesCache: Promise<{ fc: FeatureCollection<Geometry>; borders: MultiLineString }> | null = null;
let countiesCache: Promise<{ fc: FeatureCollection<Geometry>; stateBorders: MultiLineString }> | null = null;

const loadStates = () =>
  (statesCache ??= import('us-atlas/states-10m.json').then(m => {
    const topo = (m.default ?? m) as unknown as Topology<{ states: GeometryCollection }>;
    return {
      fc: feature(topo, topo.objects.states) as FeatureCollection<Geometry>,
      borders: mesh(topo, topo.objects.states, (a, b) => a !== b),
    };
  }));

const loadCounties = () =>
  (countiesCache ??= import('us-atlas/counties-10m.json').then(m => {
    const topo = (m.default ?? m) as unknown as Topology<{ counties: GeometryCollection; states: GeometryCollection }>;
    return {
      fc: feature(topo, topo.objects.counties) as FeatureCollection<Geometry>,
      stateBorders: mesh(topo, topo.objects.states, (a, b) => a !== b),
    };
  }));

const SEQ_COLORS = [
  '#e8f0fe',
  '#bdd3fb',
  '#7ea6f5',
  '#3f72e0',
  '#1d4ed8',
];

const DIV_COLORS = [
  '#b45309', // strong decline (< -15%)
  '#e5a97c', // mild decline (-15% to -3%)
  '#e5e7eb', // flat (-3% to +3%)
  '#8eb2f4', // mild growth (+3% to +15%)
  '#1d4ed8', // strong growth (> +15%)
];

const fmtShort = (v: number, pct = false) => {
  if (pct) return `${v > 0 ? '+' : ''}${v.toFixed(0)}%`;
  const a = Math.abs(v);
  if (a >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (a >= 10_000) return `${Math.round(v / 1_000)}k`;
  if (a >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return v.toLocaleString(undefined, { maximumFractionDigits: 1 });
};

interface Props {
  data: TableData;
  colsBy: ColsBy;
  mode: DisplayMode;
  cv: boolean;
  onDrillState?: (state: string) => void;
  onResetPlace?: () => void;
  resetLabel?: string;
}

interface MetricPoint {
  id: string;
  row: TableRow;
  cell?: Cell;
  val: number | null;
  code: string | null;
  cv: number | null;
  rank?: number;
}

// Editorial US state / county choropleth with Quantile/Linear/Log scales, zero-centered diverging % change,
// interactive legend brushing, overlaid state borders, cursor-anchored tooltip, linked top-10 rail, and SVG/PNG export.
export function MapView({ data, colsBy, mode, cv, onDrillState, onResetPlace, resetLabel }: Props) {
  const [colIdx, setColIdx] = useState(0);
  const safeCol = colIdx < data.cols.length ? colIdx : 0;
  const [scale, setScale] = useState<ScaleKind>('quantile');
  const [hoverBin, setHoverBin] = useState<number | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [geo, setGeo] = useState<{ fc: FeatureCollection<Geometry>; stateBorders?: MultiLineString } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const hasCounties = data.rows.some(r => r.kind === 'county' && r.fips);
  const hasStates = !hasCounties && data.rows.some(r => r.kind === 'state' && r.fips);
  const isDiverging = mode === 'pct_change' && colsBy === 'year' && data.cols.length >= 2;
  const isPctTotal = mode === 'pct_total' && !!data.total?.[safeCol]?.value;

  useEffect(() => {
    if (!onResetPlace) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (e.key === 'Escape' && tag !== 'INPUT' && tag !== 'TEXTAREA') onResetPlace();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onResetPlace]);

  useEffect(() => {
    let live = true;
    setGeo(null);
    if (hasCounties) loadCounties().then(res => live && setGeo({ fc: res.fc, stateBorders: res.stateBorders }));
    else if (hasStates) loadStates().then(res => live && setGeo({ fc: res.fc, stateBorders: res.borders }));
    return () => { live = false; };
  }, [hasCounties, hasStates]);

  // Compute mapped value per FIPS + rankings
  const { byFips, ranked, numericVals } = useMemo(() => {
    const map = new Map<string, MetricPoint>();
    const list: MetricPoint[] = [];
    const totalVal = data.total?.[safeCol]?.value ?? null;
    data.rows.forEach((r, i) => {
      if (!r.fips) return;
      const id = r.fips.padStart(hasCounties ? 5 : 2, '0');
      const cells = data.cells[i] ?? [];
      let val: number | null = null;
      let code: string | null = null;
      let cellCv: number | null = null;
      if (isDiverging) {
        const a = cells[0]?.value;
        const b = cells[cells.length - 1]?.value;
        if (a != null && b != null && a !== 0) val = ((b - a) / Math.abs(a)) * 100;
        else code = cells[cells.length - 1]?.code ?? cells[0]?.code ?? null;
      } else {
        const c = cells[safeCol];
        code = c?.code ?? null;
        cellCv = c?.cv ?? null;
        if (c?.value != null) {
          val = isPctTotal && totalVal ? (c.value / totalVal) * 100 : c.value;
        }
      }
      const pt: MetricPoint = { id, row: r, cell: cells[safeCol], val, code, cv: cellCv };
      map.set(id, pt);
      list.push(pt);
    });
    const sorted = [...list].filter(x => x.val != null).sort((a, b) => (b.val ?? -Infinity) - (a.val ?? -Infinity));
    sorted.forEach((pt, idx) => { pt.rank = idx + 1; });
    return { byFips: map, ranked: sorted, numericVals: sorted.map(x => x.val!).sort((a, b) => a - b) };
  }, [data, safeCol, hasCounties, isDiverging, isPctTotal]);

  // Compute 5 bin thresholds + bin classifier
  const { bins, binOf } = useMemo(() => {
    if (isDiverging) {
      const cuts = [-15, -3, 3, 15];
      const labels = ['< −15%', '−15% to −3%', '−3% to +3%', '+3% to +15%', '> +15%'];
      return {
        bins: DIV_COLORS.map((color, i) => ({ color, label: labels[i], lo: i === 0 ? -Infinity : cuts[i - 1], hi: i === 4 ? Infinity : cuts[i] })),
        binOf: (v: number) => (v < -15 ? 0 : v < -3 ? 1 : v <= 3 ? 2 : v <= 15 ? 3 : 4),
      };
    }
    const vals = numericVals;
    if (!vals.length) {
      return {
        bins: SEQ_COLORS.map(color => ({ color, label: '–', lo: 0, hi: 0 })),
        binOf: () => 0,
      };
    }
    const min = vals[0], max = vals[vals.length - 1];
    let cuts: number[];
    if (min === max) {
      cuts = [min, min, min, min];
    } else if (scale === 'quantile') {
      cuts = [0.2, 0.4, 0.6, 0.8].map(q => vals[Math.min(vals.length - 1, Math.floor(q * vals.length))]);
    } else if (scale === 'log') {
      const lMin = Math.log1p(Math.max(0, min));
      const lMax = Math.log1p(Math.max(0, max));
      cuts = [0.2, 0.4, 0.6, 0.8].map(t => Math.expm1(lMin + t * (lMax - lMin)));
    } else {
      cuts = [0.2, 0.4, 0.6, 0.8].map(t => min + t * (max - min));
    }
    const edges = [min, ...cuts, max];
    const fmt = (n: number) => (isPctTotal ? `${n.toFixed(1)}%` : fmtShort(n));
    return {
      bins: SEQ_COLORS.map((color, i) => ({
        color,
        label: `${fmt(edges[i])}–${fmt(edges[i + 1])}`,
        lo: edges[i],
        hi: edges[i + 1],
      })),
      binOf: (v: number) => {
        for (let i = 0; i < 4; i++) if (v <= cuts[i]) return i;
        return 4;
      },
    };
  }, [numericVals, scale, isDiverging, isPctTotal]);

  const statePrefixes = useMemo(() => {
    if (!hasCounties) return null;
    const s = new Set<string>();
    for (const k of byFips.keys()) s.add(k.slice(0, 2));
    return s;
  }, [byFips, hasCounties]);

  const { features, pathGen, borderPath } = useMemo(() => {
    if (!geo) return { features: [] as Feature<Geometry>[], pathGen: null, borderPath: '' };
    const feats =
      hasCounties && statePrefixes && statePrefixes.size > 0 && statePrefixes.size <= 6
        ? geo.fc.features.filter(f => statePrefixes.has(String(f.id ?? '').padStart(5, '0').slice(0, 2)))
        : geo.fc.features;
    const fc: FeatureCollection<Geometry> = { type: 'FeatureCollection', features: feats };
    const proj = geoAlbersUsa().fitExtent([[16, 12], [784, 448]], fc);
    const pg = geoPath(proj);
    // Only draw national state borders when showing >1 state (avoids stray clipping lines when zoomed into 1 state)
    const bp = geo.stateBorders && (!hasCounties || !statePrefixes || statePrefixes.size > 1) ? (pg(geo.stateBorders) ?? '') : '';
    return { features: feats, pathGen: pg, borderPath: bp };
  }, [geo, hasCounties, statePrefixes]);

  if (!hasCounties && !hasStates) {
    return (
      <div className="mt-3 rounded-md border border-border bg-muted/20 px-4 py-8 text-center text-[13px] text-muted-foreground">
        Map view shows states or counties. Switch Rows to Places (at state or county geography) to view the map.
      </div>
    );
  }

  const hoverPt = hoverId ? byFips.get(hoverId) : null;
  const hoverFallbackName = hoverId && !hoverPt
    ? String((features.find(f => String(f.id ?? '').padStart(hasCounties ? 5 : 2, '0') === hoverId)?.properties as { name?: string })?.name ?? hoverId)
    : null;
  const fname = `${data.nass.short_desc.slice(0, 50).replace(/[^\w]+/g, '_')}_map`;
  const subtitle = isDiverging
    ? `Percent change (${data.cols[0].label} to ${data.cols[data.cols.length - 1].label})`
    : `${data.cols[safeCol]?.label ?? ''} · ${isPctTotal ? '% of total' : data.unit} · ${scale} scale`;

  return (
    <div className="mt-3 rounded-md border border-border bg-background p-4">
      {/* Top map bar: back button, column pills, scale selector, SVG/PNG export */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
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
          {!isDiverging && data.cols.length > 1 && (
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
        </div>

        <div className="flex items-center gap-2 text-[11.5px]">
          {!isDiverging && (
            <span className="inline-flex rounded-sm border border-border overflow-hidden">
              {(['quantile', 'linear', 'log'] as ScaleKind[]).map(sk => (
                <button
                  key={sk}
                  type="button"
                  onClick={() => setScale(sk)}
                  className={cn(
                    'h-6 px-2 capitalize transition-colors border-r border-border last:border-r-0',
                    scale === sk ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {sk}
                </button>
              ))}
            </span>
          )}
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
      </div>

      {/* Map + compact linked ranked rail */}
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_210px] gap-4 items-start">
        <div
          ref={wrapRef}
          className="relative"
          onMouseMove={e => {
            const rect = wrapRef.current?.getBoundingClientRect();
            if (rect) setCursor({ x: e.clientX - rect.left, y: e.clientY - rect.top });
          }}
          onMouseLeave={() => { setHoverId(null); setCursor(null); }}
        >
          {!geo || !pathGen ? (
            <div className="h-[420px] grid place-items-center text-[13px] text-muted-foreground">Loading map geometry…</div>
          ) : (
            <svg ref={svgRef} viewBox="0 0 800 460" className="w-full h-auto max-h-[500px] select-none">
              <defs>
                <pattern id="census-hatch" width="6" height="6" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
                  <rect width="6" height="6" fill="#f4f4f5" />
                  <line x1="0" y1="0" x2="0" y2="6" stroke="#c4c4cc" strokeWidth="1.5" />
                </pattern>
              </defs>
              <g onMouseLeave={() => setHoverId(null)}>
                {features.map(f => {
                  const id = String(f.id ?? '').padStart(hasCounties ? 5 : 2, '0');
                  const pt = byFips.get(id);
                  const d = pathGen(f) ?? '';
                  if (!d) return null;
                  const bin = pt?.val != null ? binOf(pt.val) : null;
                  const fill = pt?.val != null ? bins[bin!].color : pt?.code ? 'url(#census-hatch)' : '#f4f4f5';
                  const dimmed = hoverBin !== null && bin !== hoverBin;
                  const isHovered = hoverId === id;
                  const canDrill = hasStates && !!pt?.row.state && !!onDrillState;
                  return (
                    <path
                      key={id}
                      d={d}
                      fill={fill}
                      stroke={isHovered ? '#18181b' : '#ffffff'}
                      strokeWidth={isHovered ? 1.6 : hasCounties ? 0.45 : 0.85}
                      opacity={dimmed ? 0.2 : 1}
                      onMouseEnter={() => setHoverId(id)}
                      onClick={() => canDrill && onDrillState!(pt!.row.state!)}
                      className={cn('transition-opacity duration-150', canDrill && 'cursor-pointer')}
                    />
                  );
                })}
              </g>
              {/* Overlaid state borders on county & national views */}
              {borderPath && (
                <path
                  d={borderPath}
                  fill="none"
                  stroke={hasCounties ? '#52525b' : '#ffffff'}
                  strokeWidth={hasCounties ? 0.9 : 0.8}
                  strokeOpacity={hasCounties ? 0.55 : 0.9}
                  pointerEvents="none"
                />
              )}
            </svg>
          )}

          {/* Cursor-anchored editorial tooltip */}
          {hoverId && cursor && (
            <div
              className="pointer-events-none absolute z-20 rounded-md border border-border bg-background/95 px-2.5 py-2 text-[12px] shadow-sm backdrop-blur-xs min-w-[165px]"
              style={{
                left: Math.min(cursor.x + 14, (wrapRef.current?.clientWidth ?? 600) - 190),
                top: Math.max(8, cursor.y - 56),
              }}
            >
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                {(hoverPt?.row.fips || hoverPt?.row.state) && (
                  <PlaceAvatar id={hoverPt.row.fips ?? hoverPt.row.state} size={15} />
                )}
                <span>{hoverPt?.row.label ?? hoverFallbackName}</span>
                {hoverPt?.rank && (
                  <span className="ml-auto text-[11px] font-normal text-muted-foreground tnum">
                    #{hoverPt.rank}/{ranked.length}
                  </span>
                )}
              </div>
              <div className="mt-0.5 flex items-baseline justify-between gap-3">
                <span className="tnum text-[13px] font-medium">
                  {hoverPt?.val != null
                    ? isDiverging
                      ? `${hoverPt.val > 0 ? '+' : ''}${hoverPt.val.toFixed(1)}%`
                      : isPctTotal
                        ? `${hoverPt.val.toFixed(1)}%`
                        : hoverPt.val.toLocaleString(undefined, { maximumFractionDigits: 2 })
                    : hoverPt?.code
                      ? (data.codes?.[hoverPt.code]?.label ?? hoverPt.code)
                      : 'No data'}
                </span>
                {cv && hoverPt?.cv != null && (
                  <span className={cn('text-[11px] tnum', hoverPt.cv >= 30 ? 'text-amber-700 font-medium' : 'text-muted-foreground')}>
                    ±{hoverPt.cv}% CV
                  </span>
                )}
              </div>
              {hasStates && hoverPt?.row.state && onDrillState && (
                <div className="mt-0.5 text-[10.5px] text-muted-foreground">Click to view counties</div>
              )}
            </div>
          )}
        </div>

        {/* Linked Top-10 ranked rail (great for tiny NE states & instant scanning) */}
        {ranked.length > 0 && (
          <aside className="border-t lg:border-t-0 lg:border-l border-border pt-3 lg:pt-0 lg:pl-3.5 text-[12px]">
            <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground mb-1.5">
              {isDiverging ? 'Largest gains' : `Top ${Math.min(10, ranked.length)}`}
            </div>
            <ol className="space-y-0.5">
              {ranked.slice(0, 10).map((pt, idx) => {
                const canDrill = hasStates && !!pt.row.state && !!onDrillState;
                return (
                  <li key={pt.id}>
                    <button
                      type="button"
                      onMouseEnter={() => setHoverId(pt.id)}
                      onMouseLeave={() => setHoverId(null)}
                      onClick={() => canDrill && onDrillState!(pt.row.state!)}
                      className={cn(
                        'w-full flex items-center gap-1.5 px-1.5 py-1 rounded-sm text-left transition-colors',
                        hoverId === pt.id ? 'bg-muted' : 'hover:bg-muted/60',
                        canDrill ? 'cursor-pointer' : 'cursor-default',
                      )}
                    >
                      <span className="w-4 text-[11px] text-muted-foreground tnum">{idx + 1}</span>
                      <PlaceAvatar id={pt.row.fips ?? pt.row.state} size={14} />
                      <span className="flex-1 truncate">{pt.row.label}</span>
                      <span className="tnum text-foreground/85 shrink-0">
                        {isDiverging
                          ? `${pt.val! > 0 ? '+' : ''}${pt.val!.toFixed(1)}%`
                          : isPctTotal
                            ? `${pt.val!.toFixed(1)}%`
                            : fmtShort(pt.val!)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </aside>
        )}
      </div>

      {/* Interactive stepped legend: hover a bin to brush/isolate matching places */}
      <div className="mt-3 pt-2.5 border-t border-border/60 flex flex-wrap items-center justify-between gap-3 text-[11.5px] text-muted-foreground">
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-1 text-[11px]">Hover bin to filter:</span>
          {bins.map((b, i) => (
            <button
              key={i}
              type="button"
              onMouseEnter={() => setHoverBin(i)}
              onMouseLeave={() => setHoverBin(null)}
              className={cn(
                'inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded-sm transition-colors',
                hoverBin === i ? 'bg-muted text-foreground font-medium' : 'hover:bg-muted/60',
              )}
            >
              <span className="inline-block w-3 h-2.5 rounded-[2px] border border-black/10" style={{ background: b.color }} />
              <span className="tnum text-[11px]">{b.label}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block w-3 h-2.5 rounded-[2px] border border-border"
              style={{ backgroundImage: 'repeating-linear-gradient(-45deg, transparent, transparent 2px, #c4c4cc 2px, #c4c4cc 3px)' }}
            />
            Withheld
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 h-2.5 rounded-[2px] border border-border bg-muted/60" />
            No data
          </span>
        </div>
      </div>
    </div>
  );
}
