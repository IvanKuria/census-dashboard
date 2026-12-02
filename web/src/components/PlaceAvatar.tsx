import { useEffect, useState } from 'react';

// Small round flag (states) or free seal/logo/flag or Census outline (counties), from web/public/places/manifest.json.
interface Entry { kind: 'flag' | 'seal' | 'logo' | 'outline'; src: string; credit?: string; license?: string }
let manifest: Promise<Record<string, Entry>> | null = null;
const load = (): Promise<Record<string, Entry>> =>
  (manifest ??= fetch('/places/manifest.json').then(r => (r.ok ? r.json() : {})).catch(() => ({})) as Promise<Record<string, Entry>>);

export function PlaceAvatar({ id, size = 20 }: { id?: string; size?: number }) {
  const [entry, setEntry] = useState<Entry | null>(null);
  useEffect(() => { let live = true; if (id) load().then(m => live && setEntry(m[id] ?? null)); return () => { live = false; }; }, [id]);
  if (!id || !entry) return null;
  const title = entry.credit ? `${entry.credit}${entry.license ? `, ${entry.license}` : ''}` : undefined;
  return entry.kind === 'outline'
    ? <span title="County outline, US Census Bureau" className="inline-grid place-items-center shrink-0 rounded-full bg-muted text-foreground/70" style={{ width: size, height: size }}>
        <img src={entry.src} alt="" className="opacity-70" style={{ width: size * 0.7, height: size * 0.7 }} />
      </span>
    : <img src={entry.src} alt="" title={title} className="shrink-0 rounded-full object-cover ring-1 ring-black/10" style={{ width: size, height: size }} />;
}
