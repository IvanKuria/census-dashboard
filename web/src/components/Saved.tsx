import { useState } from 'react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { copyText } from '@/lib/clipboard';

// Saved searches are named URLs kept in this browser.
interface Saved { name: string; search: string; at: string }
const KEY = 'census-saved-searches';
// Bad or old entries are dropped, not trusted: each needs a name and a query string.
const load = (): Saved[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter(s => typeof s?.name === 'string' && typeof s?.search === 'string' && s.search.startsWith('?')) : [];
  } catch { return []; }
};

export function SavedMenu({ title, onOpen }: { title: string; onOpen: (search: string) => void }) {
  const [list, setList] = useState(load);
  const [msg, setMsg] = useState<string | null>(null);
  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(null), 2200); };
  // Private windows and full storage refuse writes; say so instead of pretending it saved.
  const store = (l: Saved[]) => {
    try { localStorage.setItem(KEY, JSON.stringify(l)); setList(l); return true; }
    catch { flash("Couldn't save in this browser. Use Copy link instead."); return false; }
  };

  return (
    <div className="flex items-center gap-2">
      {msg && <span role="status" className="text-[12.5px] text-muted-foreground">{msg}</span>}
      <Button variant="ghost" size="sm" onClick={async () => flash((await copyText(location.href)) ? 'Link copied' : "Couldn't copy. Copy the address bar instead.")}>
        Copy link
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="outline" size="sm">Saved searches{list.length ? ` (${list.length})` : ''}</Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-[340px]">
          <DropdownMenuItem disabled={!location.search} onSelect={() => {
            const name = prompt('Name this search', title || 'My search')?.trim().slice(0, 120);
            if (name && store([{ name, search: location.search, at: new Date().toISOString() }, ...list.filter(s => s.search !== location.search)])) flash('Saved');
          }}>Save this search</DropdownMenuItem>
          {list.length > 0 && <><DropdownMenuSeparator /><DropdownMenuLabel className="text-[12px] text-muted-foreground font-normal">Saved in this browser</DropdownMenuLabel></>}
          {list.map(s => (
            <DropdownMenuItem key={s.search} onSelect={() => onOpen(s.search)} className="flex items-start gap-2">
              <span className="flex-1 break-words">{s.name}</span>
              <button className="text-[11px] text-muted-foreground hover:text-foreground" onClick={e => { e.stopPropagation(); e.preventDefault(); store(list.filter(x => x !== s)); }}>Delete</button>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
