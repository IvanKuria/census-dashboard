import { useMemo, useState, type ReactNode } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';

// One question column (What, Who, Where, When) as a short tree: a group and its members.
// Picking a group means "all of these, side by side"; members can still be picked one by one.
export interface Node {
  key: string;                 // unique in the column
  label: string;
  count?: number;
  detail?: ReactNode;          // a second line (the NASS name, the definition)
  avatar?: ReactNode;          // a place's seal or flag, right of the name
  children?: Node[];
  state: 'on' | 'off' | 'some' | 'implied'; // implied: on because its group is picked, or the only option left
  emptyNote?: string;          // shown when a group has no members to list yet
}

interface Props {
  title: string;
  question: string;            // the plain question this column answers
  nodes?: Node[];              // undefined while loading
  onName: (n: Node) => void;   // click a name: just this one
  onBox: (n: Node) => void;    // click the box: add or remove
  picked: boolean;
  onClear: () => void;
  unit?: string;
}

const flat = (ns: Node[], parent?: Node): { n: Node; parent?: Node }[] =>
  ns.flatMap(n => [{ n, parent }, ...flat(n.children ?? [], n)]);

export function TreeColumn({ title, question, nodes, onName, onBox, picked, onClear, unit = 'statistics' }: Props) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const all = useMemo(() => flat(nodes ?? []), [nodes]);
  const s = q.trim().toLowerCase();
  const hits = s ? all.filter(({ n }) => n.label.toLowerCase().includes(s)) : null;
  // A group opens by itself when something inside it is picked.
  const isOpen = (n: Node) => open[n.key] ?? (n.children ?? []).some(c => c.state === 'on' || c.state === 'some');

  const row = (n: Node, depth: number, parent?: Node) => {
    const on = n.state !== 'off';
    const kids = n.children ?? [];
    const canOpen = kids.length > 0 || !!n.emptyNote;
    return (
      <div key={n.key}>
        <div className={cn('flex items-start gap-1.5 pr-2 mx-1 py-1.5 rounded-md transition-colors duration-150',
          n.state === 'on' ? 'bg-[color-mix(in_oklch,var(--accent-ink)_9%,white)]' : 'hover:bg-muted')}
          style={{ paddingLeft: 6 + depth * 18 }}>
          {canOpen && !s
            ? <button aria-label={isOpen(n) ? `Close ${n.label}` : `Open ${n.label}`} onClick={() => setOpen(o => ({ ...o, [n.key]: !isOpen(n) }))}
                className="w-4 h-5 shrink-0 grid place-items-center text-muted-foreground hover:text-foreground">
                <span className={cn('inline-block text-[10px] transition-transform duration-200', isOpen(n) && 'rotate-90')}>▶</span>
              </button>
            : <span className="w-4 shrink-0" />}
          <Checkbox
            checked={n.state === 'some' ? 'indeterminate' : on} aria-label={`Add ${n.label}`}
            onCheckedChange={() => onBox(n)}
            className={cn('mt-[3px] data-[state=checked]:bg-[var(--accent-ink)] data-[state=checked]:border-[var(--accent-ink)] data-[state=indeterminate]:bg-[var(--accent-ink)] data-[state=indeterminate]:border-[var(--accent-ink)] data-[state=indeterminate]:text-white',
              n.state === 'implied' && 'opacity-60')}
          />
          <button onClick={() => onName(n)} className="flex-1 min-w-0 text-left">
            <span className="flex items-start gap-2">
              <span className={cn('text-[13px] leading-snug break-words', n.state === 'on' && 'font-medium', kids.length > 0 && 'font-medium')}>{n.label}</span>
              {n.avatar && <span className="mt-px">{n.avatar}</span>}
            </span>
            {s && parent && <span className="block text-[11px] text-muted-foreground">in {parent.label}</span>}
            {n.detail && <span className="block mt-0.5 text-[11px] leading-snug text-muted-foreground break-words">{n.detail}</span>}
          </button>
          {n.count !== undefined && <span title={`${n.count.toLocaleString()} ${unit}`} className="text-[12px] text-muted-foreground tnum mt-px">{n.count.toLocaleString()}</span>}
        </div>
        {!s && isOpen(n) && (kids.length
          ? kids.map(c => row(c, depth + 1, n))
          : n.emptyNote && <div className="text-[12px] text-muted-foreground py-1" style={{ paddingLeft: 6 + (depth + 1) * 18 + 22 }}>{n.emptyNote}</div>)}
      </div>
    );
  };

  return (
    <section className="flex-1 flex flex-col min-w-0 min-h-0 rounded-lg border border-border bg-background shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
      <header className="flex items-baseline gap-2 px-3 pt-2.5 pb-2 border-b border-border">
        <span className={cn('text-[13px] font-semibold', picked ? 'text-[var(--accent-ink)]' : 'text-foreground')}>{title}</span>
        <span className="text-[12px] text-muted-foreground truncate">{question}</span>
        {picked && <button onClick={onClear} className="ml-auto text-[12px] text-muted-foreground hover:text-foreground">Clear</button>}
      </header>
      {all.length > 8 && (
        <input value={q} onChange={e => setQ(e.target.value)} placeholder={`Find in ${title.toLowerCase()}`}
          className="h-9 px-3 border-b border-border text-[13px] outline-none bg-transparent placeholder:text-muted-foreground focus:bg-muted/30" />
      )}
      <div className="flex-1 overflow-y-auto overscroll-contain py-1">
        {!nodes && <div className="px-3 py-2 text-[13px] text-muted-foreground">Loading</div>}
        {nodes && !all.length && <div className="px-3 py-2 text-[13px] text-muted-foreground">Nothing for these picks</div>}
        {hits ? (hits.length ? hits.map(({ n, parent }) => row({ ...n, children: [] , emptyNote: undefined }, 0, parent)) : <div className="px-3 py-2 text-[13px] text-muted-foreground">No match</div>)
          : nodes?.map(n => row(n, 0))}
      </div>
    </section>
  );
}
