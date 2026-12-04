import { useState } from 'react';
import { Bookmark, Check, Link2, Trash2 } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { copyText } from '@/lib/clipboard';

// Saved searches are named URLs kept in this browser.
interface Saved { name: string; search: string; at: string }
const KEY = 'census-saved-searches';

const load = (): Saved[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter(s => typeof s?.name === 'string' && typeof s?.search === 'string' && s.search.startsWith('?')) : [];
  } catch { return []; }
};

export function SavedMenu({ title, onOpen }: { title: string; onOpen: (search: string) => void }) {
  const [list, setList] = useState(load);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(null), 2000); };

  const store = (l: Saved[]) => {
    try { localStorage.setItem(KEY, JSON.stringify(l)); setList(l); return true; }
    catch { flash("Couldn't save in this browser."); return false; }
  };

  const saveCurrent = (e: React.FormEvent) => {
    e.preventDefault();
    if (!location.search) return;
    const name = (draft.trim() || title || 'Untitled query').slice(0, 120);
    if (store([{ name, search: location.search, at: new Date().toISOString() }, ...list.filter(s => s.search !== location.search)])) {
      setDraft('');
      flash('Saved');
    }
  };

  return (
    <div className="flex items-center gap-1.5">
      {msg && (
        <span role="status" className="inline-flex items-center gap-1 text-[12px] text-muted-foreground mr-1">
          <Check className="size-3.5 text-[var(--accent-ink)]" />{msg}
        </span>
      )}
      <Button
        variant="ghost" size="sm"
        className="h-8 gap-1.5 text-[12.5px] font-normal text-muted-foreground hover:text-foreground"
        onClick={async () => flash((await copyText(location.href)) ? 'Link copied' : "Couldn't copy link")}
      >
        <Link2 className="size-3.5" />
        Copy link
      </Button>
      <Popover open={open} onOpenChange={v => { setOpen(v); if (v) setDraft(title || ''); }}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" className="h-8 gap-1.5 text-[12.5px] font-normal">
            <Bookmark className="size-3.5 text-muted-foreground" />
            Saved{list.length ? <span className="tnum text-muted-foreground">({list.length})</span> : ''}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[340px] p-2 gap-2">
          <form onSubmit={saveCurrent} className="flex items-center gap-1.5">
            <input
              value={draft} onChange={e => setDraft(e.target.value)}
              disabled={!location.search}
              placeholder={location.search ? 'Name this query…' : 'Pick filters to save'}
              className="flex-1 min-w-0 h-8 px-2.5 rounded-sm border border-input bg-background text-[12.5px] outline-none placeholder:text-muted-foreground focus:border-[var(--accent-ink)] disabled:opacity-50"
            />
            <button
              type="submit" disabled={!location.search}
              className="h-8 px-2.5 rounded-sm bg-[var(--accent-ink)] text-white text-[12px] font-medium hover:opacity-90 disabled:opacity-40"
            >
              Save
            </button>
          </form>
          {list.length > 0 ? (
            <div className="border-t border-border pt-1.5 max-h-[260px] overflow-auto space-y-0.5">
              {list.map(s => (
                <div key={s.search} className="group flex items-start gap-1.5 rounded-sm hover:bg-muted px-2 py-1.5">
                  <button
                    type="button"
                    onClick={() => { onOpen(s.search); setOpen(false); }}
                    className="flex-1 min-w-0 text-left text-[12.5px] leading-snug break-words"
                  >
                    {s.name}
                  </button>
                  <button
                    type="button" aria-label={`Delete ${s.name}`}
                    onClick={() => store(list.filter(x => x !== s))}
                    className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-0.5 text-muted-foreground hover:text-foreground transition-opacity"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[12px] text-muted-foreground px-1 py-1">Saved queries stay in this browser.</p>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
