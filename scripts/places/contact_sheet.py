"""Contact sheet of place avatars as the UI shows them (circle, 24px and 64px).

Usage: python scripts/places/contact_sheet.py OUT.png [--n 60] [--seed 7] [--keys K1,K2,...]
Outline SVGs are drawn from their own path data (M/L/Z only), tinted like the UI would.
"""
import argparse
import json
import random
import re
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
PUB = ROOT / "web" / "public"
SS = 4  # supersampling for outlines and circle masks


def render(entry, px):
    if entry["src"].endswith(".svg"):
        d = re.search(r' d="([^"]+)"', (PUB / entry["src"].lstrip("/")).read_text()).group(1)
        big = 64 * SS
        mask = Image.new("1", (big, big), 0)
        for ring in re.findall(r"M([^Z]+)Z", d):
            pts = [tuple(float(v) * SS for v in p.split()) for p in ring.split("L")]
            layer = Image.new("1", (big, big), 0)
            ImageDraw.Draw(layer).polygon(pts, fill=1)
            mask = ImageChops.logical_xor(mask, layer)  # even-odd fill
        bg = Image.new("RGBA", (big, big), (241, 245, 249, 255))
        ink = Image.new("RGBA", (big, big), (51, 65, 85, 255))
        bg.paste(ink, (0, 0), mask.convert("L"))
        im = bg.resize((px, px), Image.LANCZOS)
    else:
        src = Image.open(PUB / entry["src"].lstrip("/")).convert("RGBA")
        bg = Image.new("RGBA", src.size, (241, 245, 249, 255))
        im = Image.alpha_composite(bg, src).resize((px, px), Image.LANCZOS)
    circle = Image.new("L", (px * SS, px * SS), 0)
    ImageDraw.Draw(circle).ellipse((0, 0, px * SS - 1, px * SS - 1), fill=255)
    im.putalpha(circle.resize((px, px), Image.LANCZOS))
    return im


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--n", type=int, default=60)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--keys", default="")
    a = ap.parse_args()
    man = json.loads((PUB / "places" / "manifest.json").read_text())
    if a.keys:
        keys = a.keys.split(",")
    else:  # spread the sample over kinds so the rarer ones are reviewed too
        rnd = random.Random(a.seed)
        by = {}
        for k, v in man.items():
            by.setdefault("state" if len(k) == 2 else v["kind"], []).append(k)
        quota = {"state": 12, "seal": 14, "logo": 3, "flag": 10}
        keys = []
        for kind, q in quota.items():
            pool = by.get(kind, [])
            keys += rnd.sample(pool, min(q, len(pool)))
        keys += rnd.sample(by.get("outline", []), a.n - len(keys))
    cols, cw, ch = 10, 110, 112
    rows = (len(keys) + cols - 1) // cols
    sheet = Image.new("RGBA", (cols * cw + 20, rows * ch + 20), (255, 255, 255, 255))
    dr = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 11)
    except OSError:
        font = ImageFont.load_default()
    for i, k in enumerate(keys):
        x, y = 10 + (i % cols) * cw, 10 + (i // cols) * ch
        e = man[k]
        sheet.alpha_composite(render(e, 64), (x, y))
        sheet.alpha_composite(render(e, 24), (x + 72, y + 20))
        dr.text((x, y + 70), f"{k} {e['kind']}", fill=(30, 30, 30), font=font)
    sheet.convert("RGB").save(a.out)
    print(f"{a.out}: {len(keys)} avatars")


if __name__ == "__main__":
    main()
