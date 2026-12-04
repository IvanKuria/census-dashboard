import { useEffect, useMemo, useRef, useState } from 'react';
import { flexRender, type SortingState } from '@tanstack/react-table';
import {
  getCoreRowModel,
  getSortedRowModel,
  legacyCreateColumnHelper as createColumnHelper,
  useLegacyTable as useReactTable,
  type LegacyColumnDef,
} from '@tanstack/react-table/legacy';
import { useVirtualizer } from '@tanstack/react-virtual';
import { motion } from 'motion/react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BarChart2,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Map as MapIcon,
  Search,
  Table as TableIcon,
  X,
} from 'lucide-react';
import {
  downloadCsv,
  type Cell,
  type ColsBy,
  type DisplayMode,
  type RowsBy,
  type TableData,
  type TableRow,
  type VizMode,
} from '@/lib/api';
import { toApiError, type ApiError } from '@/lib/errors';
import { copyText } from '@/lib/clipboard';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ErrorNote } from './Problem';
import { cn } from '@/lib/utils';
import { PlaceAvatar } from './PlaceAvatar';
import { ChartView } from './ChartView';
import { MapView } from './MapView';

// Fallback NASS codes when data.codes from labels.json isn't present.
const CODE: Record<string, { label: string; help: string; source?: string }> = {
  '(D)': { label: 'Withheld', help: 'Withheld to avoid disclosing data for individual farms.' },
  '(Z)': { label: 'Under half a unit', help: 'Less than half of the unit shown.' },
  '(X)': { label: 'Not applicable', help: 'Not applicable.' },
  '(NA)': { label: 'Not available', help: 'Not available.' },
  '(H)': { label: 'CV 99.95%+', help: 'Coefficient of variation is greater than or equal to 99.95 percent.' },
  '(L)': { label: 'CV under 0.05%', help: 'Coefficient of variation is less than 0.05 percent.' },
  '(S)': { label: 'Too few reports', help: 'Insufficient number of reports to establish an estimate.' },
  '(IC)': { label: 'Independent city', help: 'Independent city.' },
  '-': { label: 'Zero', help: 'Represents zero.' },
};

function CodeBadge({ code, codes }: { code: string; codes?: TableData['codes'] }) {
  const k = codes?.[code] ?? CODE[code] ?? { label: code, help: '' };
  if (!k.help) {
    return <span className="inline-block text-[11px] px-1.5 py-px rounded border border-border text-muted-foreground whitespace-nowrap">{k.label}</span>;
  }
  return (
    <HoverCard openDelay={180} closeDelay={80}>
      <HoverCardTrigger asChild>
        <span className="inline-block text-[11px] px-1.5 py-px rounded border border-border text-muted-foreground whitespace-nowrap cursor-help hover:border-foreground/40">
          {k.label}
        </span>
      </HoverCardTrigger>
      <HoverCardContent align="end">
        <div className="font-medium text-foreground mb-1">{code} — {k.label}</div>
        <p className="text-muted-foreground">{k.help}</p>
        {k.source && <p className="mt-1.5 text-[11px] text-muted-foreground/80 border-t border-border pt-1">{k.source}</p>}
      </HoverCardContent>
    </HoverCard>
  );
}

function CellView({
  c,
  cv,
  codes,
  mode,
  totalVal,
  barPct,
}: {
  c?: Cell;
  cv: boolean;
  codes?: TableData['codes'];
  mode: DisplayMode;
  totalVal?: number | null;
  barPct?: number;
}) {
  if (!c) return <span className="text-muted-foreground/60">·</span>;
  if (c.value === null && !c.code) {
    return <span title="NASS published no number for this combination" className="text-muted-foreground/60">–</span>;
  }
  if (c.value === null) return <CodeBadge code={c.code ?? ''} codes={codes} />;

  let text: string;
  if (mode === 'pct_total') {
    if (!totalVal || totalVal === 0) return <span className="text-muted-foreground/60">–</span>;
    text = `${((c.value / totalVal) * 100).toFixed(1)}%`;
  } else {
    text = c.value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  const highCv = cv && c.cv !== null && c.cv >= 30;
  return (
    <span className="relative inline-flex items-baseline justify-end w-full">
      {barPct !== undefined && barPct > 0 && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 right-0 rounded-[2px]"
          style={{ width: `${Math.min(100, barPct)}%`, background: 'color-mix(in oklch, var(--accent-ink) 8%, transparent)' }}
        />
      )}
      <span className="relative tnum">
        {text}
        {cv && c.cv !== null && (
          <span
            title={highCv ? 'High coefficient of variation (≥ 30%): interpret with caution' : 'Coefficient of variation'}
            className={cn('ml-1.5 text-[11px]', highCv ? 'text-amber-700 font-medium' : 'text-muted-foreground')}
          >
            ±{c.cv}%
          </span>
        )}
      </span>
    </span>
  );
}

function Seg<T extends string>({
  id,
  value,
  options,
  onChange,
  label,
}: {
  id: string;
  value: T;
  options: { value: T; label: string; icon?: React.ReactNode; disabled?: boolean; title?: string }[];
  onChange: (v: T) => void;
  label?: string;
}) {
  return (
    <div className="flex items-center gap-1.5 text-[12px]">
      {label && <span className="text-muted-foreground">{label}</span>}
      <span className="inline-flex p-0.5 rounded-md bg-muted/70 border border-border/60">
        {options.map(o => {
          const active = value === o.value;
          return (
            <button
              key={o.value}
              type="button"
              disabled={o.disabled}
              title={o.title}
              onClick={() => !o.disabled && onChange(o.value)}
              className={cn(
                'relative h-6 px-2 rounded-[4px] inline-flex items-center gap-1 transition-colors',
                active ? 'text-foreground font-medium' : 'text-muted-foreground hover:text-foreground',
                o.disabled && 'opacity-40 cursor-not-allowed hover:text-muted-foreground',
              )}
            >
              {active && (
                <motion.span
                  layoutId={`seg-${id}`}
                  transition={{ type: 'spring', stiffness: 500, damping: 38 }}
                  className="absolute inset-0 rounded-[4px] bg-background shadow-[0_1px_2px_rgba(0,0,0,0.06)] border border-border/70"
                />
              )}
              <span className="relative z-10 inline-flex items-center gap-1">
                {o.icon}
                {o.label}
              </span>
            </button>
          );
        })}
      </span>
    </div>
  );
}

interface GridRow {
  row: TableRow;
  cells: Cell[];
  pctChange: number | null;
}

const colHelper = createColumnHelper<GridRow>();

export interface Breadcrumb { label: string; onClick?: () => void }

export function DataView({
  data,
  loading,
  error,
  onRetry,
  rows,
  cols,
  cv,
  mode,
  viz,
  setView,
  csvUrl,
  note,
  breadcrumbs,
  onDrillState,
  onResetPlace,
  resetLabel,
}: {
  data?: TableData;
  loading: boolean;
  error?: ApiError;
  onRetry: () => void;
  rows: RowsBy;
  cols: ColsBy;
  cv: boolean;
  mode: DisplayMode;
  viz: VizMode;
  setView: (v: { rows?: RowsBy; cols?: ColsBy; cv?: boolean; mode?: DisplayMode; viz?: VizMode }) => void;
  csvUrl: string | null;
  note?: string;
  breadcrumbs?: Breadcrumb[];
  onDrillState?: (state: string) => void;
  onResetPlace?: () => void;
  resetLabel?: string;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const [csv, setCsv] = useState<{ busy: boolean; error?: ApiError }>({ busy: false });
  const [sorting, setSorting] = useState<SortingState>([]);
  const [rowFilter, setRowFilter] = useState('');
  const [showBars, setShowBars] = useState(true);
  const [defsOpen, setDefsOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Reset sort and row filter when switching statistics or row axis so stale filters never hide rows
  useEffect(() => { setSorting([]); setRowFilter(''); }, [data?.id, rows]);

  const flashCopy = async (label: string, text: string) => {
    setCopied((await copyText(text)) ? label : 'fail');
    setTimeout(() => setCopied(null), 1800);
  };

  const canPctTotal = !!data?.total?.some(c => c?.value != null && c.value !== 0);
  const canPctChange = cols === 'year' && (data?.cols.length ?? 0) >= 2;
  const effectiveMode: DisplayMode =
    mode === 'pct_total' && !canPctTotal ? 'values' :
    mode === 'pct_change' && !canPctChange ? 'values' : mode;

  const canMap = !!data?.rows.some(r => (r.kind === 'state' || r.kind === 'county') && r.fips);
  const effectiveViz: VizMode = viz === 'map' && !canMap ? 'table' : viz;

  // Column maximums for Tufte-style inline micro-bars
  const colMax = useMemo(() => {
    if (!data) return [];
    return data.cols.map((_, j) => {
      let m = 0;
      for (let i = 0; i < data.cells.length; i++) {
        const v = data.cells[i]?.[j]?.value;
        if (v != null && v > m) m = v;
      }
      return m;
    });
  }, [data]);

  const gridRows = useMemo<GridRow[]>(() => {
    if (!data) return [];
    const q = rowFilter.trim().toLowerCase();
    const out: GridRow[] = [];
    for (let i = 0; i < data.rows.length; i++) {
      const row = data.rows[i];
      if (q && !row.label.toLowerCase().includes(q)) continue;
      const cells = data.cells[i] ?? [];
      let pctChange: number | null = null;
      if (canPctChange) {
        const first = cells[0]?.value;
        const last = cells[cells.length - 1]?.value;
        if (first != null && last != null && first !== 0) pctChange = ((last - first) / Math.abs(first)) * 100;
      }
      out.push({ row, cells, pctChange });
    }
    return out;
  }, [data, rowFilter, canPctChange]);

  const placeRows = !!data?.rows.some(r => r.fips || r.kind === 'state' || r.kind === 'county');

  const columns = useMemo((): LegacyColumnDef<GridRow, unknown>[] => {
    if (!data) return [];
    const firstCol = colHelper.accessor(r => r.row.label, {
      id: '__label',
      header: rows === 'place' ? 'Place' : rows === 'year' ? 'Year' : 'Category',
      cell: info => {
        const r = info.row.original.row;
        const canDrill = r.kind === 'state' && !!r.state && !!onDrillState;
        return (
          <span className="inline-flex items-center gap-2 min-w-0">
            {placeRows && (
              <span className="inline-grid place-items-center w-[18px] h-[18px] shrink-0">
                <PlaceAvatar id={r.fips ?? r.state ?? r.key} size={18} />
              </span>
            )}
            {canDrill ? (
              <button
                type="button"
                onClick={() => onDrillState!(r.state!)}
                title={`View ${r.label} counties`}
                className="text-left hover:text-[var(--accent-ink)] hover:underline underline-offset-2 truncate"
              >
                {r.label}
              </button>
            ) : (
              <span className="truncate">{r.label}</span>
            )}
          </span>
        );
      },
    });

    const dataCols = data.cols.map((c, j) =>
      colHelper.accessor(r => r.cells[j]?.value ?? null, {
        id: `c_${j}`,
        header: c.label,
        sortUndefined: 'last',
        sortFn: (a, b) => {
          const av = a.original.cells[j]?.value;
          const bv = b.original.cells[j]?.value;
          if (av == null && bv == null) return 0;
          if (av == null) return 1;
          if (bv == null) return -1;
          return av - bv;
        },
        cell: info => {
          const cell = info.row.original.cells[j];
          const maxV = colMax[j] ?? 0;
          const barPct =
            showBars && effectiveMode === 'values' && cell?.value != null && cell.value > 0 && maxV > 0
              ? (cell.value / maxV) * 100
              : undefined;
          return (
            <CellView
              c={cell}
              cv={cv}
              codes={data.codes}
              mode={effectiveMode === 'pct_total' ? 'pct_total' : 'values'}
              totalVal={data.total?.[j]?.value}
              barPct={barPct}
            />
          );
        },
      }),
    );

    const extraCols =
      effectiveMode === 'pct_change' && canPctChange
        ? [
            colHelper.accessor(r => r.pctChange, {
              id: '__pct_change',
              header: `${data.cols[0].label}→${data.cols[data.cols.length - 1].label}`,
              sortFn: (a, b) => {
                const av = a.original.pctChange;
                const bv = b.original.pctChange;
                if (av == null && bv == null) return 0;
                if (av == null) return 1;
                if (bv == null) return -1;
                return av - bv;
              },
              cell: info => {
                const v = info.getValue();
                if (v == null) return <span className="text-muted-foreground/60">–</span>;
                return (
                  <span className={cn('tnum font-medium', v > 0 ? 'text-emerald-700' : v < 0 ? 'text-red-700' : 'text-muted-foreground')}>
                    {v > 0 ? '+' : ''}
                    {v.toFixed(1)}%
                  </span>
                );
              },
            }),
          ]
        : [];

    return [firstCol, ...dataCols, ...extraCols] as LegacyColumnDef<GridRow, unknown>[];
  }, [data, rows, placeRows, onDrillState, colMax, showBars, effectiveMode, cv, canPctChange]);

  const table = useReactTable({
    data: gridRows,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const sortedRows = table.getRowModel().rows;
  const virtualizer = useVirtualizer({
    count: sortedRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 34,
    overscan: 16,
  });

  if (error && !loading) return <ErrorNote error={error} onRetry={onRetry} />;
  if (!data) {
    return loading ? (
      <div className="space-y-2.5 py-2 animate-pulse">
        <div className="h-6 w-2/5 rounded bg-muted" />
        <div className="h-4 w-3/5 rounded bg-muted/70" />
        <div className="h-48 w-full rounded-md border border-border bg-muted/20" />
      </div>
    ) : null;
  }

  const domainSuffix = data.nass.domain && data.nass.domain !== 'TOTAL' ? ` (${data.nass.domain})` : '';
  const nassList = data.nass.short_descs?.length ? data.nass.short_descs : [data.nass.short_desc];
  const nassName = nassList.map(sd => `${sd}${domainSuffix}`).join('; ');
  const nassShown = nassList.length > 2 ? `${nassList[0]}${domainSuffix} (+${nassList.length - 1} more)` : nassName;
  const citation = `USDA National Agricultural Statistics Service, Census of Agriculture. ${data.title}. Data item: ${nassName}.`;

  // Export pivoted table as shown (TSV for Excel/Sheets/R, or CSV download)
  const buildDelimited = (sep: '\t' | ',') => {
    const esc = (s: string) => (sep === ',' && /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const hdr = [rows === 'place' ? 'Place' : rows === 'year' ? 'Year' : 'Category', ...data.cols.map(c => c.label)];
    if (effectiveMode === 'pct_change' && canPctChange) hdr.push(`${data.cols[0].label} to ${data.cols[data.cols.length - 1].label} (%)`);
    const lines = [hdr.map(esc).join(sep)];
    const fmtCell = (c?: Cell, j?: number) => {
      if (!c) return '';
      if (c.value === null) return c.code ?? '';
      if (effectiveMode === 'pct_total' && j !== undefined && data.total?.[j]?.value) {
        return `${((c.value / data.total[j].value!) * 100).toFixed(1)}%`;
      }
      return String(c.value);
    };
    if (data.total) {
      const tRow = [data.total_label ?? 'Total', ...data.total.map((c, j) => fmtCell(c, j))];
      if (effectiveMode === 'pct_change' && canPctChange) tRow.push('');
      lines.push(tRow.map(esc).join(sep));
    }
    for (const r of sortedRows) {
      const orig = r.original;
      const line = [orig.row.label, ...orig.cells.map((c, j) => fmtCell(c, j))];
      if (effectiveMode === 'pct_change' && canPctChange) line.push(orig.pctChange != null ? `${orig.pctChange.toFixed(1)}%` : '');
      lines.push(line.map(esc).join(sep));
    }
    return lines.join('\n');
  };

  const downloadPivotedCsv = () => {
    const blob = new Blob([buildDelimited(',')], { type: 'text/csv; charset=utf-8' });
    const a = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(blob),
      download: `${data.nass.short_desc.slice(0, 60).replace(/[^\w]+/g, '_')}_table.csv`,
    });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  const getLongCsv = async () => {
    if (!csvUrl) return;
    setCsv({ busy: true });
    try {
      await downloadCsv(csvUrl, `${data.nass.short_desc.slice(0, 60).replace(/[^\w]+/g, '_')}_nass.csv`);
      setCsv({ busy: false });
    } catch (e) {
      setCsv({ busy: false, error: toApiError(e) ?? undefined });
    }
  };

  const empty = data.rows.length === 0 || data.cols.length === 0;
  const vItems = virtualizer.getVirtualItems();
  const padTop = vItems.length > 0 ? vItems[0].start : 0;
  const padBottom = vItems.length > 0 ? virtualizer.getTotalSize() - vItems[vItems.length - 1].end : 0;

  return (
    <section className={cn('transition-opacity duration-150', loading && 'opacity-55')}>
      {/* Quiet breadcrumbs for place drill-down */}
      {breadcrumbs && breadcrumbs.length > 1 && (
        <nav aria-label="Geography" className="mb-1 flex items-center gap-1 text-[12px] text-muted-foreground">
          {breadcrumbs.map((b, i) => (
            <span key={b.label} className="inline-flex items-center gap-1">
              {i > 0 && <ChevronRight className="size-3 opacity-60" />}
              {b.onClick ? (
                <button type="button" onClick={b.onClick} className="hover:text-foreground hover:underline underline-offset-2">
                  {b.label}
                </button>
              ) : (
                <span className="text-foreground font-medium">{b.label}</span>
              )}
            </span>
          ))}
        </nav>
      )}

      {/* Editorial header */}
      <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-[19px] font-semibold tracking-tight leading-snug">{data.title}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-muted-foreground">
            <code title={nassName} className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-muted text-foreground/80 break-all select-all">
              {nassShown}
            </code>
            <button type="button" onClick={() => flashCopy('nass', nassName)} className="inline-flex items-center gap-1 hover:text-foreground">
              {copied === 'nass' ? <><Check className="size-3 text-[var(--accent-ink)]" />Copied</> : 'Copy NASS name'}
            </button>
            <span>·</span>
            <button type="button" onClick={() => flashCopy('cite', citation)} className="inline-flex items-center gap-1 hover:text-foreground">
              {copied === 'cite' ? <><Check className="size-3 text-[var(--accent-ink)]" />Cited</> : 'Copy citation'}
            </button>
            <span>· {data.unit}</span>
          </div>
        </div>

        {/* Quiet researcher export actions */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={empty}
            onClick={() => flashCopy('tsv', buildDelimited('\t'))}
            className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-border text-[12px] hover:bg-muted disabled:opacity-45"
          >
            {copied === 'tsv' ? <Check className="size-3.5 text-[var(--accent-ink)]" /> : <Copy className="size-3.5 text-muted-foreground" />}
            {copied === 'tsv' ? 'Copied TSV' : 'Copy TSV'}
          </button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                disabled={(!csvUrl && empty) || csv.busy || empty}
                className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-border text-[12px] hover:bg-muted disabled:opacity-45"
              >
                <Download className="size-3.5 text-muted-foreground" />
                {csv.busy ? 'Preparing…' : 'CSV'}
                <ChevronDown className="size-3 text-muted-foreground" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[210px]">
              <DropdownMenuItem onSelect={downloadPivotedCsv}>Table as shown (pivoted CSV)</DropdownMenuItem>
              {csvUrl && <DropdownMenuItem onSelect={getLongCsv}>NASS long format (CSV)</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>

          {data.quickstats_url && (
            <a
              href={data.quickstats_url}
              target="_blank"
              rel="noreferrer"
              className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-border text-[12px] hover:bg-muted"
            >
              Quick Stats
              <ExternalLink className="size-3 text-muted-foreground" />
            </a>
          )}
        </div>
      </div>

      {csv.error && <ErrorNote error={csv.error} onRetry={getLongCsv} compact className="mt-2" />}
      {error && <ErrorNote error={error} onRetry={onRetry} compact className="mt-2" />}

      {/* Flat statistical toolbar */}
      <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-2 pb-2 border-b border-border/70">
        <Seg
          id="viz"
          value={effectiveViz}
          onChange={v => setView({ viz: v })}
          options={[
            { value: 'table', label: 'Table', icon: <TableIcon className="size-3" /> },
            { value: 'bars', label: rows === 'year' ? 'Trend' : 'Bars', icon: <BarChart2 className="size-3" /> },
            { value: 'map', label: 'Map', icon: <MapIcon className="size-3" />, disabled: !canMap, title: canMap ? undefined : 'Available for state or county place rows' },
          ]}
        />
        <Seg
          id="rows"
          label="Rows"
          value={rows}
          onChange={r => setView({ rows: r })}
          options={[
            { value: 'place', label: 'Places' },
            { value: 'year', label: 'Years' },
            { value: 'category', label: 'Categories' },
          ]}
        />
        <Seg
          id="cols"
          label="Cols"
          value={cols}
          onChange={c => setView({ cols: c })}
          options={[
            { value: 'none', label: 'None' },
            { value: 'year', label: 'Years' },
            { value: 'category', label: 'Categories' },
          ]}
        />
        <Seg
          id="mode"
          label="Show"
          value={effectiveMode}
          onChange={m => setView({ mode: m })}
          options={[
            { value: 'values', label: 'Values' },
            { value: 'pct_total', label: '% of total', disabled: !canPctTotal, title: canPctTotal ? undefined : 'Requires a published parent total' },
            { value: 'pct_change', label: '% change', disabled: !canPctChange, title: canPctChange ? undefined : 'Pick 2+ years on Columns' },
          ]}
        />
        <div className="flex items-center gap-3 text-[12px] text-muted-foreground">
          <label className="inline-flex items-center gap-1.5 cursor-pointer hover:text-foreground">
            <input type="checkbox" checked={cv} onChange={e => setView({ cv: e.target.checked })} className="accent-[var(--accent-ink)]" />
            CV
          </label>
          {effectiveViz === 'table' && (
            <label className="inline-flex items-center gap-1.5 cursor-pointer hover:text-foreground">
              <input type="checkbox" checked={showBars} onChange={e => setShowBars(e.target.checked)} className="accent-[var(--accent-ink)]" />
              Bars
            </label>
          )}
        </div>
        {effectiveViz === 'table' && data.rows.length > 15 && (
          <div className="relative ml-auto flex items-center">
            <Search className="pointer-events-none absolute left-2 size-3 text-muted-foreground" />
            <input
              value={rowFilter}
              onChange={e => setRowFilter(e.target.value)}
              placeholder={`Filter ${data.rows.length.toLocaleString()} rows…`}
              className="h-7 w-[170px] pl-6 pr-6 rounded-sm border border-border bg-background text-[12px] outline-none placeholder:text-muted-foreground focus:border-[var(--accent-ink)]"
            />
            {rowFilter && (
              <button type="button" onClick={() => setRowFilter('')} className="absolute right-1.5 text-muted-foreground hover:text-foreground">
                <X className="size-3" />
              </button>
            )}
          </div>
        )}
      </div>

      {note && <p className="mt-2 text-[12px] text-muted-foreground">{note}</p>}

      {empty && <p className="mt-3 text-[13px] text-muted-foreground">No numbers for these picks. Try another year or geography.</p>}

      {!empty && effectiveViz === 'bars' && (
        <ChartView
          data={data} rowsBy={rows} colsBy={cols} cv={cv} mode={effectiveMode}
          onDrillState={onDrillState} onResetPlace={onResetPlace} resetLabel={resetLabel}
        />
      )}
      {!empty && effectiveViz === 'map' && (
        <MapView
          data={data} colsBy={cols} mode={effectiveMode} cv={cv}
          onDrillState={onDrillState} onResetPlace={onResetPlace} resetLabel={resetLabel}
        />
      )}

      {!empty && effectiveViz === 'table' && (
        <div ref={scrollRef} className="mt-3 max-h-[620px] overflow-auto rounded-md border border-border">
          <table className="w-full border-collapse text-[13px]">
            <thead className="sticky top-0 z-20 bg-background shadow-[0_1px_0_var(--color-border)]">
              {table.getHeaderGroups().map(hg => (
                <tr key={hg.id}>
                  {hg.headers.map((header, idx) => {
                    const sorted = header.column.getIsSorted();
                    const isFirst = idx === 0;
                    return (
                      <th
                        key={header.id}
                        className={cn(
                          'font-medium text-[12px] text-muted-foreground px-3 py-2 whitespace-nowrap select-none',
                          isFirst ? 'text-left sticky left-0 z-30 bg-background shadow-[1px_0_0_var(--color-border)]' : 'text-right',
                        )}
                      >
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className={cn('inline-flex items-center gap-1 hover:text-foreground', !isFirst && 'flex-row-reverse')}
                        >
                          <span>{flexRender(header.column.columnDef.header, header.getContext())}</span>
                          {sorted === 'asc' ? (
                            <ArrowUp className="size-3 text-[var(--accent-ink)]" />
                          ) : sorted === 'desc' ? (
                            <ArrowDown className="size-3 text-[var(--accent-ink)]" />
                          ) : (
                            <ArrowUpDown className="size-3 opacity-30" />
                          )}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
            <tbody>
              {/* Pinned benchmark total row (published parent total, never a synthetic sum) */}
              {data.total && (
                <tr className="border-b border-border bg-muted/40 font-medium">
                  <td className="px-3 py-2 sticky left-0 z-10 bg-muted/40 shadow-[1px_0_0_var(--color-border)] whitespace-nowrap">
                    {data.total_label ?? 'Total'}
                  </td>
                  {data.total.map((c, j) => (
                    <td key={j} className="px-3 py-2 text-right whitespace-nowrap">
                      <CellView
                        c={c}
                        cv={cv}
                        codes={data.codes}
                        mode={effectiveMode === 'pct_total' ? 'pct_total' : 'values'}
                        totalVal={c?.value}
                      />
                    </td>
                  ))}
                  {effectiveMode === 'pct_change' && canPctChange && (
                    <td className="px-3 py-2 text-right tnum whitespace-nowrap">
                      {(() => {
                        const a = data.total?.[0]?.value;
                        const b = data.total?.[data.total.length - 1]?.value;
                        if (a == null || b == null || a === 0) return <span className="text-muted-foreground/60">–</span>;
                        const pct = ((b - a) / Math.abs(a)) * 100;
                        return (
                          <span className={pct > 0 ? 'text-emerald-700' : pct < 0 ? 'text-red-700' : 'text-muted-foreground'}>
                            {pct > 0 ? '+' : ''}
                            {pct.toFixed(1)}%
                          </span>
                        );
                      })()}
                    </td>
                  )}
                </tr>
              )}

              {padTop > 0 && (
                <tr>
                  <td colSpan={columns.length} style={{ height: padTop }} />
                </tr>
              )}
              {vItems.map(vi => {
                const row = sortedRows[vi.index];
                return (
                  <tr key={row.id} className="group border-b border-border/65 last:border-0 hover:bg-muted/35">
                    {row.getVisibleCells().map((cell, idx) => {
                      const isFirst = idx === 0;
                      return (
                        <td
                          key={cell.id}
                          className={cn(
                            'px-3 py-1.5 whitespace-nowrap',
                            isFirst
                              ? 'sticky left-0 z-10 bg-background group-hover:bg-muted/35 shadow-[1px_0_0_var(--color-border)] max-w-[260px]'
                              : 'text-right',
                          )}
                        >
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
              {padBottom > 0 && (
                <tr>
                  <td colSpan={columns.length} style={{ height: padBottom }} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Notes + Collapsible NASS Appendix B Definitions */}
      <div className="mt-2.5 space-y-2 text-[12px] text-muted-foreground">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>Source: USDA NASS, Census of Agriculture.</span>
          {data.notes?.map(n => <span key={n}>{n}</span>)}
          {data.definitions && data.definitions.length > 0 && (
            <button
              type="button"
              onClick={() => setDefsOpen(o => !o)}
              className="inline-flex items-center gap-1 text-foreground/80 hover:text-[var(--accent-ink)]"
            >
              <BookOpen className="size-3" />
              Definitions & NASS sources ({data.definitions.length})
              <ChevronDown className={cn('size-3 transition-transform', defsOpen && 'rotate-180')} />
            </button>
          )}
        </div>
        {defsOpen && data.definitions && data.definitions.length > 0 && (
          <dl className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2.5 rounded-md border border-border bg-muted/20 p-3.5 text-[12px]">
            {data.definitions.map(d => (
              <div key={d.term}>
                <dt className="font-medium text-foreground">{d.term}</dt>
                <dd className="mt-0.5 leading-relaxed text-muted-foreground">
                  {d.help}
                  {d.source && <span className="block mt-0.5 text-[11px] text-muted-foreground/75">{d.source}</span>}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </section>
  );
}
