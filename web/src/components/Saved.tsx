import { useState } from 'react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';

// Saved searches are named URLs kept in this browser.
interface Saved { name: string; search: string; at: string }
const KEY = 'census-saved-searches';
const load = (): Saved[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]'); } catch { return []; } };

export function SavedMenu({ title, onOpen }: { title: string; onOpen: (search: string) => void }) {
  const [list, setList] = useState(load);
  const store = (l: Saved[]) => { localStorage.setItem(KEY, JSON.stringify(l)); setList(l); };
  const [copied, setCopied] = useState(false);

  return (
    <div className="flex items-center gap-2">
      <Button variant="ghost" size="sm" onClick={() => { navigator.clipboard.writeText(location.href); setCopied(true); setTimeout(() => setCopied(false), 1200); }}>
        {copied ? 'Link copied' : 'Copy link'}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="outline" size="sm">Saved searches{list.length ? ` (${list.length})` : ''}</Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-[340px]">
          <DropdownMenuItem disabled={!location.search} onSelect={() => {
            const name = prompt('Name this search', title || 'My search');
            if (name) store([{ name, search: location.search, at: new Date().toISOString() }, ...list.filter(s => s.search !== location.search)]);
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
