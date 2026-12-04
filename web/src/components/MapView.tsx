import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { geoAlbersUsa, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import type { Cell, TableData, TableRow } from '@/lib/api';
import { PlaceAvatar } from './PlaceAvatar';
import { cn } from '@/lib/utils';

// Lazy-loaded US Atlas TopoJSON (offline, bundled from us-atlas)
let statesCache: Promise<FeatureCollection<Geometry>> | null = null;
let countiesCache: Promise<FeatureCollection<Geometry>> | null = null;

const loadStates = () =>
  (statesCache ??= import('us-atlas/states-10m.json').then(m => {
    const topo = (m.default ?? m) as unknown as Topology<{ states: GeometryCollection }>;
    return feature(topo, topo.objects.states) as FeatureCollection<Geometry>;
  }));

const loadCounties = () =>
  (countiesCache ??= import('us-atlas/counties-10m.json').then(m => {
    const topo = (m.default ?? m) as unknown as Topology<{ counties: GeometryCollection }>;
    return feature(topo, topo.objects.counties) as FeatureCollection<Geometry>;
  }));

interface Props {
  data: TableData;
  onDrillState?: (state: string) => void;
  onResetPlace?: () => void;
  resetLabel?: string;
}

// State-level or county-level US choropleth map using d3-geo Albers USA.
// Withheld (D) places render with a crisp diagonal hatch so they are never confused with zero or missing.
export function MapView({ data, onDrillState, onResetPlace, resetLabel }: Props) {
  const [colIdx, setColIdx] = useState(0);
  const safeCol = colIdx < data.cols.length ? colIdx : 0;
  const [geo, setGeo] = useState<FeatureCollection<Geometry> | null>(null);
  const [hover, setHover] = useState<{ label: string; id?: string; cell?: Cell } | null>(null);

  // Escape steps back out to all US states when zoomed into a state/county
  useEffect(() => {
    if (!onResetPlace) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (e.key === 'Escape' && tag !== 'INPUT' && tag !== 'TEXTAREA') {
        onResetPlace();
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onResetPlace]);

  const hasCounties = data.rows.some(r => r.kind === 'county' && r.fips);
  const hasStates = !hasCounties && data.rows.some(r => r.kind === 'state' && r.fips);

  useEffect(() => {
    let live = true;
    setGeo(null);
    if (hasCounties) loadCounties().then(fc => live && setGeo(fc));
    else if (hasStates) loadStates().then(fc => live && setGeo(fc));
    return () => { live = false; };
  }, [hasCounties, hasStates]);

  const byFips = useMemo(() => {
    const m = new Map<string, { row: TableRow; cell?: Cell }>();
    data.rows.forEach((r, i) => {
      if (r.fips) m.set(r.fips.padStart(hasCounties ? 5 : 2, '0'), { row: r, cell: data.cells[i]?.[safeCol] });
    });
    return m;
  }, [data, safeCol, hasCounties]);

  const statePrefixes = useMemo(() => {
    if (!hasCounties) return null;
    const s = new Set<string>();
    for (const k of byFips.keys()) s.add(k.slice(0, 2));
    return s;
  }, [byFips, hasCounties]);

  const { features, pathGen, maxVal, minVal } = useMemo(() => {
    if (!geo) return { features: [] as Feature<Geometry>[], pathGen: null, maxVal: 1, minVal: 0 };
    // When showing counties of 1–6 states, zoom cleanly to those states; otherwise show the full US.
    const feats = hasCounties && statePrefixes && statePrefixes.size > 0 && statePrefixes.size <= 6
      ? geo.features.filter(f => statePrefixes.has(String(f.id ?? '').padStart(5, '0').slice(0, 2)))
      : geo.features;
    const fc: FeatureCollection<Geometry> = { type: 'FeatureCollection', features: feats };
    const proj = geoAlbersUsa().fitExtent([[20, 16], [780, 444]], fc);
    const pg = geoPath(proj);
    const vals = [...byFips.values()].map(x => x.cell?.value).filter((v): v is number => v !== null && v !== undefined && v >= 0);
    return { features: feats, pathGen: pg, maxVal: Math.max(...vals, 1), minVal: Math.min(...vals, 0) };
  }, [geo, hasCounties, statePrefixes, byFips]);

  if (!hasCounties && !hasStates) {
    return (
      <div className="mt-3 rounded-md border border-border bg-muted/20 px-4 py-8 text-center text-[13px] text-muted-foreground">
        Map view shows states or counties. Switch Rows to Places (at state or county geography) to view the map.
      </div>
    );
  }

  const fillOf = (cell?: Cell) => {
    if (!cell) return 'oklch(0.96 0 0)';
    if (cell.value === null && cell.code) return 'url(#census-hatch)';
    if (cell.value === null) return 'oklch(0.96 0 0)';
    const t = Math.max(0, Math.min(1, (cell.value - minVal) / Math.max(1e-9, maxVal - minVal)));
    // Monochrome sequential ramp in our single --accent-ink blue hue (255)
    const l = 0.94 - Math.pow(t, 0.72) * 0.56;
    const c = 0.02 + Math.pow(t, 0.72) * 0.13;
    return `oklch(${l.toFixed(3)} ${c.toFixed(3)} 255)`;
  };

  return (
    <div className="mt-3 rounded-md border border-border bg-background p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2 min-h-7">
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
        <div className="text-[12.5px] min-h-5 flex items-center gap-2">
          {hover ? (
            <>
              {hover.id && <PlaceAvatar id={hover.id} size={16} />}
              <span className="font-medium">{hover.label}</span>
              <span className="tnum text-muted-foreground">
                {hover.cell?.value != null
                  ? hover.cell.value.toLocaleString(undefined, { maximumFractionDigits: 2 })
                  : hover.cell?.code
                    ? (data.codes?.[hover.cell.code]?.label ?? hover.cell.code)
                    : 'No data'}
              </span>
              {hover.cell?.cv != null && <span className="text-[11px] text-muted-foreground tnum">±{hover.cell.cv}% CV</span>}
            </>
          ) : (
            <span className="text-[12px] text-muted-foreground">
              {hasStates && onDrillState ? 'Hover a state for its value · click to view its counties' : 'Hover a county for its value'}
            </span>
          )}
        </div>
      </div>

      {!geo || !pathGen ? (
        <div className="h-[420px] grid place-items-center text-[13px] text-muted-foreground">Loading map geometry…</div>
      ) : (
        <svg viewBox="0 0 800 460" className="w-full h-auto max-h-[500px] select-none">
          <defs>
            <pattern id="census-hatch" width="6" height="6" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
              <rect width="6" height="6" fill="oklch(0.965 0 0)" />
              <line x1="0" y1="0" x2="0" y2="6" stroke="oklch(0.82 0 0)" strokeWidth="1.5" />
            </pattern>
          </defs>
          <g onMouseLeave={() => setHover(null)}>
            {features.map(f => {
              const id = String(f.id ?? '').padStart(hasCounties ? 5 : 2, '0');
              const hit = byFips.get(id);
              const d = pathGen(f) ?? '';
              if (!d) return null;
              const name = hit?.row.label ?? String((f.properties as { name?: string })?.name ?? id);
              const canDrill = hasStates && !!hit?.row.state && !!onDrillState;
              return (
                <path
                  key={id}
                  d={d}
                  fill={fillOf(hit?.cell)}
                  stroke="white"
                  strokeWidth={hasCounties ? 0.5 : 0.9}
                  onMouseEnter={() => setHover({ label: name, id: hit?.row.fips ?? hit?.row.state, cell: hit?.cell })}
                  onClick={() => canDrill && onDrillState!(hit!.row.state!)}
                  className={cn('transition-opacity hover:opacity-80', canDrill && 'cursor-pointer')}
                />
              );
            })}
          </g>
        </svg>
      )}

      {/* Minimal sequential legend + withheld swatch */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3 text-[11.5px] text-muted-foreground">
        <div className="flex items-center gap-2">
          <span className="tnum">{minVal.toLocaleString(undefined, { maximumFractionDigits: 1 })}</span>
          <div className="w-32 h-2 rounded-xs" style={{ background: 'linear-gradient(to right, oklch(0.94 0.02 255), oklch(0.38 0.15 255))' }} />
          <span className="tnum">{maxVal.toLocaleString(undefined, { maximumFractionDigits: 1 })}</span>
          <span className="ml-1">{data.unit}</span>
        </div>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 h-3 rounded-xs border border-border" style={{ backgroundImage: 'repeating-linear-gradient(-45deg, transparent, transparent 2px, oklch(0.82 0 0) 2px, oklch(0.82 0 0) 3px)' }} />
            Withheld / coded
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 h-3 rounded-xs border border-border bg-muted/60" />
            No published number
          </span>
        </div>
      </div>
    </div>
  );
}
