import { useMemo, useState, type ReactNode } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';

export interface Option {
  value: string; label: string; count?: number; detail?: ReactNode; avatar?: ReactNode;
  members?: number;   // a group ("Race"): how many it stands for
  group?: string;     // the group this option belongs to (shown indented under it)
}

interface Props {
  title: string;
  options?: Option[];          // undefined while loading
  selected: string[];
  active: boolean;             // the column being worked in is wide; the rest are compact
  onFocus: () => void;
  onOnly: (v: string) => void; // click a name: pick just this one
  onToggle: (v: string) => void; // click the box: add or remove it
  onClear: () => void;
  unit?: string;               // what the counts count, for the tooltip
  onQuery?: (q: string) => void; // search on the server instead of within the loaded options
  footer?: ReactNode;           // a note under the list
}

// One column of the cascade. Options that no longer exist are simply not offered (the API leaves them out).
export function Column({ title, options, selected, active, onFocus, onOnly, onToggle, onClear, unit = 'statistics', onQuery, footer }: Props) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const list = useMemo(() => {
    const all = options ?? [];
    const s = q.trim().toLowerCase();
    // Searching shows every match, members included, as a flat list.
    if (s && onQuery) return all; // the server already searched
    if (s) return all.filter(o => o.label.toLowerCase().includes(s) || o.value.toLowerCase().includes(s));
    // Otherwise a group is one entry with its members right under it (when open). Picked entries stay on top,
    // a group counting as picked when it or any member is, so a picked race never leaves its Race group.
    const groups = new Set(all.filter(o => o.members).map(o => o.value));
    const top = all.filter(o => !o.group || !groups.has(o.group));
    const membersOf = (g: string) => all.filter(o => o.group === g);
    const isPicked = (o: Option) => selected.includes(o.value) || (!!o.members && membersOf(o.value).some(m => selected.includes(m.value)));
    const ordered = [...top.filter(isPicked), ...top.filter(o => !isPicked(o))];
    return ordered.flatMap(o => (o.members ? [o, ...membersOf(o.value)] : [o]));
  }, [options, q, selected, onQuery]);
  // A group starts open in a short column (12 or fewer options: nothing worth hiding) or when one of its
  // members is picked; otherwise closed until its button is clicked.
  const isOpen = (g: string) => open[g] ?? ((options?.length ?? 0) <= 12 || (options ?? []).some(o => o.group === g && selected.includes(o.value)));
  const implied = !selected.length && options?.length === 1 ? options[0].value : null;
  const picked = selected.length > 0;

  return (
    <section
      onClick={onFocus}
      className={cn(
        'flex flex-col shrink-0 border-r border-border last:border-r-0 transition-[width] duration-200 snap-start',
        active ? 'w-[300px]' : picked || implied ? 'w-[190px]' : 'w-[230px]',
      )}
    >
      <header className="flex items-center gap-2 h-10 px-3 border-b border-border bg-muted/40">
        <span className={cn('text-[12px] font-semibold uppercase-none tracking-normal', picked ? 'text-[var(--accent-ink)]' : 'text-foreground')}>{title}</span>
        <span className="text-[12px] text-muted-foreground tnum">{options ? options.length.toLocaleString() : ''}</span>
        {picked && <button onClick={e => { e.stopPropagation(); onClear(); }} className="ml-auto text-[12px] text-muted-foreground hover:text-foreground">Clear</button>}
      </header>

      {active && ((options?.length ?? 0) > 7 || (onQuery && q)) && (
        <input
          value={q} onChange={e => { setQ(e.target.value); onQuery?.(e.target.value); }} placeholder={`Find in ${title.toLowerCase()}`}
          className="h-9 px-3 border-b border-border text-[13px] outline-none placeholder:text-muted-foreground focus:bg-muted/30"
        />
      )}

      <div className="flex-1 overflow-y-auto overscroll-contain py-1">
        {!options && <div className="px-3 py-2 text-[13px] text-muted-foreground">Loading</div>}
        {options && !list.length && <div className="px-3 py-2 text-[13px] text-muted-foreground">{q ? 'No match' : 'Nothing for these picks'}</div>}
        {list.filter(o => q || !o.group || !list.some(x => x.value === o.group) || isOpen(o.group)).map(o => {
          // a member is ticked when its group is picked: the group stands for all of them
          const viaGroup = !!o.group && selected.includes(o.group);
          const on = selected.includes(o.value) || implied === o.value || viaGroup;
          const indent = !!o.group && !q && list.some(x => x.value === o.group);
          return (
            <div key={o.value} className={cn('group flex items-start gap-2 px-2 mx-1 py-1.5 rounded-sm', indent && 'ml-5',
              on && !viaGroup ? 'bg-[color-mix(in_oklch,var(--accent-ink)_9%,white)]' : 'hover:bg-muted')}>
              <Checkbox
                checked={on} aria-label={`Add ${o.label}`} disabled={implied === o.value || viaGroup}
                onCheckedChange={() => onToggle(o.value)} onClick={e => e.stopPropagation()}
                className="mt-[3px] data-[state=checked]:bg-[var(--accent-ink)] data-[state=checked]:border-[var(--accent-ink)]"
              />
              <div className="flex-1 min-w-0 flex items-start gap-1.5">
                <button onClick={e => { e.stopPropagation(); onOnly(o.value); }} className="min-w-0 text-left">
                  <span className="flex items-start gap-2">
                    {o.avatar && <span className="inline-grid place-items-center w-[18px] h-[18px] shrink-0 mt-px">{o.avatar}</span>}
                    <span className={cn('text-[13px] leading-snug break-words', (on && !viaGroup) && 'font-medium', o.members && 'font-medium')}>
                      {o.label}
                    </span>

                  </span>
                  {o.detail && active && <span className="block mt-0.5 text-[11px] leading-snug text-muted-foreground break-words">{o.detail}</span>}
                  {implied === o.value && <span className="block text-[11px] text-muted-foreground">Only option</span>}
                </button>
                  {o.members && !q ? (
                    <button type="button" aria-expanded={isOpen(o.value)} aria-label={`${isOpen(o.value) ? 'Hide' : 'Show'} the ${o.members} in ${o.label}`}
                      onClick={e => { e.stopPropagation(); setOpen(v => ({ ...v, [o.value]: !isOpen(o.value) })); }}
                      className="mt-px shrink-0 inline-flex items-center gap-1 h-5 px-1.5 rounded-full border border-border text-[11px] text-muted-foreground hover:text-foreground hover:bg-background">
                      {o.members}
                      <span className={cn('inline-block transition-transform duration-200', isOpen(o.value) && 'rotate-180')}>▾</span>
                    </button>
                  ) : null}
              </div>
              {o.count !== undefined && <span title={`${o.count.toLocaleString()} ${unit}`} className="text-[12px] text-muted-foreground tnum mt-px">{o.count.toLocaleString()}</span>}
            </div>
          );
        })}
        {footer && <div className="px-3 py-2 text-[12px] leading-snug text-muted-foreground">{footer}</div>}
      </div>
    </section>
  );
}
