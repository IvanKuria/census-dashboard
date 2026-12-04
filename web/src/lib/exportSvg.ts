// Publication-ready SVG & 2x PNG export for MapView and ChartView.
// Resolves CSS variables to computed colors and wraps the chart/map in a clean editorial frame with title + NASS source.

function resolveVars(svgText: string): string {
  const cs = getComputedStyle(document.documentElement);
  const get = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  const map: Record<string, string> = {
    'var(--accent-ink)': get('--accent-ink', '#2563eb'),
    'var(--color-border)': get('--border', '#e4e4e7'),
    'var(--color-background)': get('--background', '#ffffff'),
    'var(--color-foreground)': get('--foreground', '#18181b'),
    'var(--color-muted-foreground)': get('--muted-foreground', '#71717a'),
    'var(--color-muted)': get('--muted', '#f4f4f5'),
  };
  let out = svgText;
  for (const [k, v] of Object.entries(map)) out = out.split(k).join(v);
  return out;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildFramedSvg(svgEl: SVGSVGElement, title: string, subtitle?: string): { xml: string; w: number; h: number } {
  const vb = svgEl.viewBox.baseVal;
  const innerW = vb && vb.width > 0 ? vb.width : svgEl.clientWidth || 800;
  const innerH = vb && vb.height > 0 ? vb.height : svgEl.clientHeight || 460;
  const padX = 28, headerH = subtitle ? 58 : 42, footerH = 30;
  const w = Math.round(innerW + padX * 2);
  const h = Math.round(innerH + headerH + footerH);

  // Serialize inner children cleanly
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  clone.removeAttribute('class');
  clone.setAttribute('x', String(padX));
  clone.setAttribute('y', String(headerH));
  clone.setAttribute('width', String(innerW));
  clone.setAttribute('height', String(innerH));
  const rawInner = new XMLSerializer().serializeToString(clone);

  const xml = resolveVars(
    `<?xml version="1.0" encoding="UTF-8"?>` +
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="font-family:'Public Sans',ui-sans-serif,system-ui,sans-serif;background:#ffffff">` +
      `<rect width="${w}" height="${h}" fill="#ffffff"/>` +
      `<text x="${padX}" y="28" font-size="16" font-weight="600" fill="#18181b">${escapeXml(title)}</text>` +
      (subtitle ? `<text x="${padX}" y="46" font-size="11.5" fill="#71717a">${escapeXml(subtitle)}</text>` : '') +
      rawInner +
      `<text x="${padX}" y="${h - 11}" font-size="10.5" fill="#71717a">Source: USDA National Agricultural Statistics Service, Census of Agriculture.</text>` +
      `</svg>`,
  );
  return { xml, w, h };
}

export function downloadSvg(svgEl: SVGSVGElement | null, title: string, filename: string, subtitle?: string) {
  if (!svgEl) return;
  const { xml } = buildFramedSvg(svgEl, title, subtitle);
  const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${filename}.svg` });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export function downloadPng(svgEl: SVGSVGElement | null, title: string, filename: string, subtitle?: string) {
  if (!svgEl) return;
  const { xml, w, h } = buildFramedSvg(svgEl, title, subtitle);
  const scale = 2;
  const img = new Image();
  const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = w * scale;
    canvas.height = h * scale;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, w, h);
      canvas.toBlob(blob => {
        if (!blob) return;
        const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${filename}.png` });
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      }, 'image/png');
    }
    URL.revokeObjectURL(url);
  };
  img.src = url;
}
