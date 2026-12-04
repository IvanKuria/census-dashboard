import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Info, X } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { cn } from '@/lib/utils';

export interface Option {
  value: string; label: string; count?: number; detail?: ReactNode; avatar?: ReactNode;
  members?: number;   // a group ("Race", "West"): how many members it stands for
  group?: string;     // the group this option belongs to
  help?: string;      // NASS definition
  source?: string;    // NASS Appendix B / Glossary citation
}

interface Props {
  title: string;
  options?: Option[];          // undefined while loading
  selected: string[];
  active: boolean;             // the column being worked in is wide; the rest are compact
  onFocus: () => void;
  onOnly: (v: string) => void; // click a name or press Enter: pick just this one
  onToggle: (v: string) => void; // click the box or press Space: add or remove it
  onClear: () => void;
  unit?: string;               // what the counts count, for the tooltip
  onQuery?: (q: string) => void; // search on the server instead of within the loaded options
  footer?: ReactNode;           // a note under the list
  resetSeq?: number;            // incremented on "Clear all" to reset column search state
}

// One column of the Finder/Quick Stats cascade.
// - 1-option ("Only option") columns fold into a slim vertical spine when inactive so remaining columns pull into view.
// - Group options (Census regions, Sex/Race/Age, measure kinds) pin as a compact strip at the top so all individual
//   options (e.g. all 51 states + flags) stay immediately visible and scrollable below.
// - Full keyboard navigation: ↑/↓ moves highlight, Enter picks, Space toggles checkbox, typing filters immediately.
export function Column({ title, options, selected, active, onFocus, onOnly, onToggle, onClear, unit = 'statistics', onQuery, footer, resetSeq }: Props) {
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => { if (!resetSeq) return; setQ(''); onQuery?.(''); }, [resetSeq]);

  const { groups, items } = useMemo(() => {
    const all = options ?? [];
    const grp = all.filter(o => !!o.members);
    const nonGrp = all.filter(o => !o.members);
    const s = q.trim().toLowerCase();
    if (s && onQuery) return { groups: grp, items: nonGrp };
    if (s) {
      return {
        groups: grp,
        items: nonGrp.filter(o => o.label.toLowerCase().includes(s) || o.value.toLowerCase().includes(s)),
      };
    }
    const isPicked = (o: Option) => selected.includes(o.value);
    return {
      groups: grp,
      items: [...nonGrp.filter(isPicked), ...nonGrp.filter(o => !isPicked(o))],
    };
  }, [options, q, selected, onQuery]);

  // Reset row highlight when active column or list length changes
  useEffect(() => {
    if (!active) setHi(-1);
    else if (hi >= items.length) setHi(items.length ? 0 : -1);
  }, [active, items.length]);

  // Scroll keyboard-highlighted row into view
  useEffect(() => {
    if (!active || hi < 0) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-row-idx="${hi}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active, hi]);

  const realCount = options ? options.filter(o => !o.members).length : undefined;
  const implied = !selected.length && realCount === 1 ? (options?.find(o => !o.members)?.value ?? null) : null;
  const impliedLabel = implied ? options?.find(o => o.value === implied)?.label : undefined;
  const picked = selected.length > 0;
  const folded = !active && !picked && implied !== null;

  // Auto-folded slim spine for single-option columns
  if (folded) {
    return (
      <button
        type="button"
        onClick={onFocus}
        title={`${title}: ${impliedLabel} (only option) — click to expand`}
        className="flex flex-col items-center justify-between w-[42px] shrink-0 border-r border-border last:border-r-0 bg-muted/25 hover:bg-muted/50 py-3 px-1 transition-[width,background-color] duration-200 cursor-pointer"
      >
        <span className="size-1.5 rounded-full bg-border" />
        <span
          className="text-[11.5px] font-medium text-muted-foreground tracking-wide select-none whitespace-nowrap"
          style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}
        >
          {title}
        </span>
        <span className="text-[10.5px] text-muted-foreground/70 tnum">1</span>
      </button>
    );
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!active) return;
    const inInput = document.activeElement === inputRef.current;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHi(h => Math.min(h + 1, items.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHi(h => Math.max(h - 1, 0));
    } else if (e.key === 'Enter' && hi >= 0 && items[hi]) {
      e.preventDefault();
      onOnly(items[hi].value);
    } else if (e.key === ' ' && !inInput && document.activeElement?.tagName !== 'BUTTON' && hi >= 0 && items[hi]) {
      e.preventDefault();
      onToggle(items[hi].value);
    } else if (e.key === 'Escape' && q) {
      e.preventDefault();
      setQ('');
      onQuery?.('');
    } else if (!inInput && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.length === 1 && e.key !== ' ' && e.key !== '/' && e.key !== '[') {
      // Typing immediately filters the focused column
      if (inputRef.current) {
        inputRef.current.focus();
      } else if ((realCount ?? 0) > 0 || onQuery) {
        setQ(prev => prev + e.key);
        onQuery?.(q + e.key);
      }
    }
  };

  return (
    <section
      onClick={onFocus}
      onKeyDown={handleKeyDown}
      tabIndex={active ? 0 : -1}
      className={cn(
        'flex flex-col shrink-0 border-r border-border last:border-r-0 transition-[width] duration-200 outline-none',
        active ? 'w-[300px] bg-background' : picked ? 'w-[196px] bg-muted/[0.15]' : 'w-[228px] bg-background',
      )}
    >
      <header className={cn(
        'flex items-center gap-2 h-9 px-3 border-b border-border shrink-0',
        active ? 'bg-muted/50' : 'bg-muted/30',
      )}>
        <span className={cn('text-[12px] font-semibold tracking-normal', picked ? 'text-[var(--accent-ink)]' : 'text-foreground')}>{title}</span>
        <span className="text-[11.5px] text-muted-foreground tnum">{realCount !== undefined ? realCount.toLocaleString() : ''}</span>
        {!active && q && (
          <button
            type="button"
            onClick={e => { e.stopPropagation(); setQ(''); onQuery?.(''); }}
            title={`Clear search "${q}"`}
            className="ml-auto inline-flex items-center gap-0.5 text-[11px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground hover:text-foreground"
          >
            <span className="max-w-[7ch] truncate">{q}</span>
            <X className="size-3" />
          </button>
        )}
        {picked && (
          <button
            type="button"
            onClick={e => { e.stopPropagation(); onClear(); }}
            className={cn('text-[11.5px] text-muted-foreground hover:text-foreground', !(!active && q) && 'ml-auto')}
          >
            Clear
          </button>
        )}
      </header>

      {active && ((realCount ?? 0) > 7 || q || onQuery) && (
        <div className="relative flex items-center border-b border-border shrink-0">
          <input
            ref={inputRef}
            value={q}
            onChange={e => { setQ(e.target.value); onQuery?.(e.target.value); setHi(0); }}
            placeholder={`Filter ${title.toLowerCase()}…`}
            className="w-full h-8 pl-3 pr-7 text-[12.5px] outline-none bg-transparent placeholder:text-muted-foreground focus:bg-muted/25"
          />
          {q && (
            <button
              type="button" aria-label={`Clear ${title.toLowerCase()} filter`}
              onClick={e => { e.stopPropagation(); setQ(''); onQuery?.(''); inputRef.current?.focus(); }}
              className="absolute right-2 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Pinned group strip: Census regions, Sex/Race/Age, measure kinds — always one click away without hiding the list below */}
      {groups.length > 0 && !q && (
        <div className="flex flex-wrap gap-1 px-2.5 py-1.5 border-b border-border/80 bg-muted/15 shrink-0">
          {groups.map(g => {
            const on = selected.includes(g.value);
            return (
              <button
                key={g.value}
                type="button"
                title={g.help ?? `${g.label} (${g.members})`}
                onClick={e => { e.stopPropagation(); onOnly(g.value); }}
                className={cn(
                  'inline-flex items-center gap-1 h-6 px-2 rounded-sm text-[11.5px] border transition-colors',
                  on
                    ? 'border-[var(--accent-ink)] bg-[color-mix(in_oklch,var(--accent-ink)_12%,white)] text-[var(--accent-ink)] font-medium'
                    : 'border-border bg-background text-foreground/80 hover:bg-muted',
                )}
              >
                <span>{g.label}</span>
                <span className="text-[10.5px] opacity-65 tnum">{g.members}</span>
              </button>
            );
          })}
        </div>
      )}

      <div ref={listRef} className="flex-1 overflow-y-auto overscroll-contain py-1">
        {!options && <div className="px-3 py-2 text-[12.5px] text-muted-foreground">Loading…</div>}
        {options && !items.length && (
          <div className="px-3 py-2 text-[12.5px] text-muted-foreground">{q ? 'No match' : 'Nothing for these picks'}</div>
        )}
        {items.map((o, idx) => {
          const viaGroup = !!o.group && selected.includes(o.group);
          const on = selected.includes(o.value) || implied === o.value || viaGroup;
          const highlighted = active && idx === hi;
          return (
            <div
              key={o.value}
              data-row-idx={idx}
              onMouseEnter={() => { if (active) setHi(idx); }}
              className={cn(
                'group flex items-start gap-2 px-2 mx-1 py-1.5 rounded-sm transition-colors',
                on && !viaGroup
                  ? 'bg-[color-mix(in_oklch,var(--accent-ink)_9%,white)]'
                  : highlighted
                    ? 'bg-muted'
                    : 'hover:bg-muted/70',
              )}
            >
              <Checkbox
                checked={on}
                aria-label={`Add ${o.label}`}
                disabled={implied === o.value || (viaGroup && !selected.includes(o.value))}
                onCheckedChange={() => onToggle(o.value)}
                onClick={e => e.stopPropagation()}
                className="mt-[3px] data-[state=checked]:bg-[var(--accent-ink)] data-[state=checked]:border-[var(--accent-ink)]"
              />
              <div className="flex-1 min-w-0 flex items-start gap-1">
                <button
                  type="button"
                  onClick={e => { e.stopPropagation(); onOnly(o.value); }}
                  className="flex-1 min-w-0 text-left"
                >
                  <span className="flex items-start gap-2">
                    {o.avatar && <span className="inline-grid place-items-center w-[18px] h-[18px] shrink-0 mt-px">{o.avatar}</span>}
                    <span className={cn('text-[13px] leading-snug break-words', (on && !viaGroup) && 'font-medium')}>
                      {o.label}
                    </span>
                  </span>
                  {o.detail && active && <span className="block mt-0.5 text-[11px] leading-snug text-muted-foreground break-words">{o.detail}</span>}
                  {implied === o.value && <span className="block text-[11px] text-muted-foreground">Only option</span>}
                </button>
                {o.help && active && (
                  <HoverCard openDelay={200} closeDelay={100}>
                    <HoverCardTrigger asChild>
                      <button
                        type="button"
                        aria-label={`Definition of ${o.label}`}
                        onClick={e => e.stopPropagation()}
                        className="opacity-0 group-hover:opacity-100 focus:opacity-100 mt-0.5 p-0.5 text-muted-foreground hover:text-foreground transition-opacity shrink-0"
                      >
                        <Info className="size-3.5" />
                      </button>
                    </HoverCardTrigger>
                    <HoverCardContent side="right">
                      <div className="font-medium text-foreground mb-1">{o.label}</div>
                      <p className="text-muted-foreground">{o.help}</p>
                      {o.source && <p className="mt-1.5 text-[11px] text-muted-foreground/80 border-t border-border pt-1">{o.source}</p>}
                    </HoverCardContent>
                  </HoverCard>
                )}
              </div>
              {o.count !== undefined && (
                <span title={`${o.count.toLocaleString()} ${unit}`} className="text-[11.5px] text-muted-foreground tnum mt-px shrink-0">
                  {o.count.toLocaleString()}
                </span>
              )}
            </div>
          );
        })}
        {footer && <div className="px-3 py-2 text-[11.5px] leading-snug text-muted-foreground border-t border-border/60 mt-1">{footer}</div>}
      </div>
    </section>
  );
}
