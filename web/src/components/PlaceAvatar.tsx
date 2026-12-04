import { useEffect, useState } from 'react';

// Small round flag (states) or free seal/logo/flag or Census outline (counties), from web/public/places/manifest.json.
interface Entry { kind: 'flag' | 'seal' | 'logo' | 'outline'; src: string; credit?: string; license?: string }
const BASE = import.meta.env.BASE_URL;
let manifest: Promise<Record<string, Entry>> | null = null;
const load = (): Promise<Record<string, Entry>> =>
  (manifest ??= fetch(`${BASE}places/manifest.json`).then(r => (r.ok ? r.json() : {})).catch(() => ({})) as Promise<Record<string, Entry>>);

export function PlaceAvatar({ id, size = 20 }: { id?: string; size?: number }) {
  const [entry, setEntry] = useState<Entry | null>(null);
  const [broken, setBroken] = useState(false); // a missing or bad image file hides the avatar, never shows a broken icon
  useEffect(() => { let live = true; setBroken(false); if (id) load().then(m => live && setEntry(m[id] ?? null)); return () => { live = false; }; }, [id]);
  if (!id || !entry || broken) return null;
  const src = `${BASE}${entry.src.replace(/^\//, '')}`;
  const onError = () => setBroken(true);
  const title = entry.credit ? `${entry.credit}${entry.license ? `, ${entry.license}` : ''}` : undefined;
  return entry.kind === 'outline'
    ? <span title="County outline, US Census Bureau" className="inline-grid place-items-center shrink-0 rounded-full bg-muted text-foreground/70" style={{ width: size, height: size }}>
        <img src={src} alt="" onError={onError} className="opacity-70" style={{ width: size * 0.7, height: size * 0.7 }} />
      </span>
    : <img src={src} alt="" title={title} onError={onError} className="shrink-0 rounded-full object-cover ring-1 ring-black/10" style={{ width: size, height: size }} />;
}
