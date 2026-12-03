import { useState } from 'react';
import { downloadCsv, type Cell, type ColsBy, type RowsBy, type TableData } from '@/lib/api';
import { toApiError, type ApiError } from '@/lib/errors';
import { copyText } from '@/lib/clipboard';
import { ErrorNote } from './Problem';
import { cn } from '@/lib/utils';
import { PlaceAvatar } from './PlaceAvatar';

// NASS codes in plain words (labels.json will replace these with cited wording).
const CODE: Record<string, { label: string; help: string }> = {
  '(D)': { label: 'Withheld', help: 'Withheld to avoid disclosing data for individual farms.' },
  '(Z)': { label: 'Under half a unit', help: 'Less than half of the unit shown.' },
  '(X)': { label: 'Not applicable', help: 'Not applicable.' },
  '(NA)': { label: 'Not available', help: 'Not available.' },
};

function CellView({ c, cv }: { c?: Cell; cv: boolean }) {
  if (!c) return <span className="text-muted-foreground">·</span>;
  if (c.value === null && !c.code) return <span title="NASS published no number for this combination" className="text-muted-foreground">–</span>;
  if (c.value === null) {
    const k = CODE[c.code ?? ''] ?? { label: c.code ?? '', help: '' };
    return <span title={k.help} className="inline-block text-[11px] px-1.5 py-px rounded border border-border text-muted-foreground whitespace-nowrap">{k.label}</span>;
  }
  return (
    <span className="tnum">
      {c.value.toLocaleString(undefined, { maximumFractionDigits: 2 })}
      {cv && c.cv !== null && <span className="ml-1.5 text-[11px] text-muted-foreground">±{c.cv}%</span>}
    </span>
  );
}

const Seg = <T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) => (
  <label className="flex items-center gap-2 text-[12.5px]">
    <span className="text-muted-foreground">{label}</span>
    <span className="inline-flex p-0.5 rounded-md bg-muted">
      {options.map(([v, t]) => (
        <button key={v} onClick={() => onChange(v)} className={cn('h-7 px-2.5 rounded-[5px]', value === v ? 'bg-background shadow-sm font-medium' : 'text-muted-foreground hover:text-foreground')}>{t}</button>
      ))}
    </span>
  </label>
);

export function DataView({ data, loading, error, onRetry, rows, cols, cv, setView, csvUrl, note }: {
  data?: TableData; loading: boolean; error?: ApiError; onRetry: () => void; rows: RowsBy; cols: ColsBy; cv: boolean;
  setView: (v: { rows?: RowsBy; cols?: ColsBy; cv?: boolean }) => void; csvUrl: string | null; note?: string;
}) {
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);
  const [csv, setCsv] = useState<{ busy: boolean; error?: ApiError }>({ busy: false });
  if (error && !loading) return <ErrorNote error={error} onRetry={onRetry} />;
  if (!data) return <p className="text-[13px] text-muted-foreground">{loading ? 'Loading the table' : ''}</p>;
  const nassName = `${data.nass.short_desc}${data.nass.domain && data.nass.domain !== 'TOTAL' ? ` (${data.nass.domain})` : ''}`;
  const getCsv = async () => {
    if (!csvUrl) return;
    setCsv({ busy: true });
    try { await downloadCsv(csvUrl, `${data.nass.short_desc.slice(0, 60).replace(/[^\w]+/g, '_')}.csv`); setCsv({ busy: false }); }
    catch (e) { setCsv({ busy: false, error: toApiError(e) ?? undefined }); }
  };
  const empty = data.rows.length === 0 || data.cols.length === 0;

  const placeRows = data.rows.some(r => r.fips || r.kind === 'state' || r.kind === 'county');
  return (
    <section className={cn('transition-opacity duration-150', loading && 'opacity-60')}>
      <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-[19px] font-semibold tracking-tight leading-snug">{data.title}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[12.5px] text-muted-foreground">
            <code className="font-mono text-[11.5px] px-1.5 py-0.5 rounded bg-muted text-foreground/80 break-all select-all">{nassName}</code>
            <button onClick={async () => { setCopied((await copyText(nassName)) ? 'ok' : 'fail'); setTimeout(() => setCopied(null), 1600); }} className="hover:text-foreground">
              {copied === 'ok' ? 'Copied' : copied === 'fail' ? "Couldn't copy: select the name and copy it" : 'Copy NASS name'}
            </button>
            <span>· {data.unit}</span>
          </div>
        </div>
        <div className="flex gap-2">
          <button onClick={getCsv} disabled={!csvUrl || csv.busy || empty} className="h-8 px-3 inline-flex items-center rounded-md border border-border text-[12.5px] hover:bg-muted disabled:opacity-50">{csv.busy ? 'Preparing CSV' : 'Download CSV'}</button>
          {data.quickstats_url && <a href={data.quickstats_url} target="_blank" rel="noreferrer" className="h-8 px-3 inline-flex items-center rounded-md border border-border text-[12.5px] hover:bg-muted">Open in Quick Stats</a>}
        </div>
      </div>
      {csv.error && <ErrorNote error={csv.error} onRetry={getCsv} compact className="mt-2" />}
      {error && <ErrorNote error={error} onRetry={onRetry} compact className="mt-2" />}

      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
        <Seg label="Rows" value={rows} onChange={r => setView({ rows: r })} options={[['place', 'Places'], ['year', 'Years'], ['category', 'Categories']]} />
        <Seg label="Columns" value={cols} onChange={c => setView({ cols: c })} options={[['none', 'None'], ['year', 'Years'], ['category', 'Categories']]} />
        <label className="flex items-center gap-2 text-[12.5px] text-muted-foreground cursor-pointer">
          <input type="checkbox" checked={cv} onChange={e => setView({ cv: e.target.checked })} className="accent-[var(--accent-ink)]" /> Show CV
        </label>
        {note && <span className="text-[12.5px] text-muted-foreground">{note}</span>}
      </div>

      {empty && <p className="mt-3 text-[13px] text-muted-foreground">No numbers for these picks. Try another year or geography.</p>}
      <div className={cn('mt-3 max-h-[640px] overflow-auto rounded-md border border-border', empty && 'hidden')}>
        <table className="w-full text-[13.5px]">
          <thead className="sticky top-0 bg-background shadow-[0_1px_0_var(--color-border)]">
            <tr>
              <th className="text-left font-medium text-[12px] text-muted-foreground px-3 py-2">{rows === 'place' ? 'Place' : rows === 'year' ? 'Year' : 'Category'}</th>
              {data.cols.map(c => <th key={c.key} className="text-right font-medium text-[12px] text-muted-foreground px-3 py-2">{c.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {data.total && (
              <tr className="border-b border-border bg-muted/40 font-medium">
                <td className="px-3 py-2">{data.total_label ?? 'Total'}</td>
                {data.total.map((c, i) => <td key={i} className="px-3 py-2 text-right"><CellView c={c} cv={cv} /></td>)}
              </tr>
            )}
            {data.rows.map((r, i) => (
              <tr key={r.key} className="border-b border-border/70 last:border-0 hover:bg-muted/40">
                <td className="px-3 py-1.5">
                  <span className="inline-flex items-center gap-2">
                    {placeRows && <span className="inline-grid place-items-center w-[18px] h-[18px] shrink-0 mt-px"><PlaceAvatar id={r.fips ?? r.state ?? r.key} size={18} /></span>}
                    <span>{r.label}</span>
                  </span>
                </td>
                {data.cols.map((c, j) => <td key={c.key} className="px-3 py-1.5 text-right"><CellView c={data.cells[i]?.[j]} cv={cv} /></td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 text-[12px] text-muted-foreground">
        <span>Source: USDA NASS, Census of Agriculture.</span>
        {data.notes?.map(n => <span key={n}>{n}</span>)}
      </div>
    </section>
  );
}
