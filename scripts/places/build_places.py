"""Build place avatars for the census explorer (states: flags; counties: free seal/logo/flag, else outline).

Stages (each cached under data/raw/places/, rerun freely):
  places    -> states and county FIPS from data/parquet/census.parquet
  wikidata  -> candidate Commons files (state P41; county P158 seal, P154 logo, P41 flag)
  commons   -> imageinfo + extmetadata for every candidate (batched, 50 titles per call)
  images    -> download accepted thumbnails, write 64x64 WebP
  outlines  -> SVG silhouettes from the Census cartographic boundary file for the rest
  manifest  -> web/public/places/manifest.json and CREDITS.md

Usage: python scripts/places/build_places.py [stage ...]   (no stage = all)
"""
import html
import json
import re
import sys
import time
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "data" / "raw" / "places"
OUT = ROOT / "web" / "public" / "places"
PARQUET = ROOT / "data" / "parquet" / "census.parquet"
UA = "census-places/0.1 (agricultural census explorer; generic client)"
SIZE = 64

# Generic {{Insignia}} restriction: Commons still treats the file as free; the template only
# warns against use that implies endorsement. Set False to reject every insignia-tagged file.
ALLOW_GENERIC_INSIGNIA = True

# Horizontal crop focus for flags whose emblem sits at the hoist (0 = hoist edge, 0.5 = center).
FLAG_FOCUS = {"GA": 0.0, "HI": 0.0, "MN": 0.0, "NC": 0.0, "NV": 0.0, "SC": 0.15, "TX": 0.0}
# Wordmark logos wider than this are unreadable in a small circle; the next candidate is used.
MAX_LOGO_ASPECT = 2.2

# NASS publishes Alaska by its own districts. Outline source for each (namesake borough or union).
ALASKA_OUTLINE = {"02010": ["02013", "02016"]}


def session():
    import requests

    s = requests.Session()
    s.headers["User-Agent"] = UA
    return s


def get(s, url, **kw):
    for attempt in range(6):
        r = s.get(url, timeout=60, **kw)
        if r.status_code in (429, 503):
            ra = r.headers.get("Retry-After", "0")
            wait = max(int(ra) if ra.isdigit() else 0, 10 * 2**attempt)  # never hammer on a tiny Retry-After
            print(f"  {r.status_code}, waiting {wait}s", flush=True)
            time.sleep(wait)
            continue
        r.raise_for_status()
        return r
    r.raise_for_status()


def load(name):
    return json.loads((RAW / name).read_text())


def save(name, obj):
    RAW.mkdir(parents=True, exist_ok=True)
    (RAW / name).write_text(json.dumps(obj, indent=1, ensure_ascii=False))


# ---------------------------------------------------------------- places
def stage_places():
    import duckdb

    c = duckdb.connect()
    states = c.execute(
        f"select distinct state, state_name, state_fips from '{PARQUET}' "
        "where level in ('STATE','COUNTY') and state <> 'US' order by 1"
    ).fetchall()
    counties = c.execute(
        f"select county_fips, any_value(county), any_value(state) from '{PARQUET}' "
        "where level='COUNTY' and county_fips is not null group by 1 order by 1"
    ).fetchall()
    save(
        "places.json",
        {
            "states": [{"alpha": a, "name": n, "fips": f} for a, n, f in states],
            "counties": [{"fips": f, "name": n, "state": s} for f, n, s in counties],
        },
    )
    print(f"places: {len(states)} states, {len(counties)} counties")


# ---------------------------------------------------------------- wikidata
def sparql(s, q):
    r = s.post(
        "https://query.wikidata.org/sparql",
        data={"query": q},
        headers={"Accept": "application/sparql-results+json"},
        timeout=120,
    )
    r.raise_for_status()
    return r.json()["results"]["bindings"]


def file_title(url):
    return "File:" + urllib.parse.unquote(url.rsplit("/", 1)[1]).replace("_", " ")


def stage_wikidata():
    s = session()
    places = load("places.json")
    want_states = {p["alpha"] for p in places["states"]}
    want_counties = {p["fips"] for p in places["counties"]}

    rows = sparql(
        s,
        """SELECT ?item ?alpha ?flag WHERE { ?item wdt:P5086 ?alpha . OPTIONAL { ?item wdt:P41 ?flag } }""",
    )
    states = {}
    for b in rows:
        a = b["alpha"]["value"]
        if a not in want_states:
            continue
        d = states.setdefault(a, {"items": [], "cands": []})
        it = b["item"]["value"].rsplit("/", 1)[1]
        if it not in d["items"]:
            d["items"].append(it)
        if "flag" in b:
            c = ["flag", file_title(b["flag"]["value"])]
            if c not in d["cands"]:
                d["cands"].append(c)
    time.sleep(1)

    rows = sparql(
        s,
        """SELECT ?item ?itemLabel ?fips ?seal ?logo ?flag ?end WHERE {
             ?item wdt:P882 ?fips .
             OPTIONAL { ?item wdt:P158 ?seal } OPTIONAL { ?item wdt:P154 ?logo }
             OPTIONAL { ?item wdt:P41 ?flag } OPTIONAL { ?item wdt:P576 ?end }
             SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } }""",
    )
    items = {}
    for b in rows:
        f = b["fips"]["value"]
        if f not in want_counties:
            continue
        it = b["item"]["value"].rsplit("/", 1)[1]
        d = items.setdefault(
            it,
            {"fips": f, "label": b["itemLabel"]["value"], "dissolved": False, "seal": [], "logo": [], "flag": []},
        )
        if "end" in b:
            d["dissolved"] = True
        for k in ("seal", "logo", "flag"):
            if k in b:
                t = file_title(b[k]["value"])
                if t not in d[k]:
                    d[k].append(t)
    counties = {}
    for it, d in sorted(items.items(), key=lambda kv: kv[1]["dissolved"]):  # live items first
        c = counties.setdefault(d["fips"], {"items": [], "labels": [], "cands": []})
        c["items"].append(it)
        c["labels"].append(d["label"])
    for f, c in counties.items():
        for kind in ("seal", "logo", "flag"):  # owner's preference order
            for it in c["items"]:
                for t in items[it][kind]:
                    if [kind, t] not in c["cands"]:
                        c["cands"].append([kind, t])
    save("wikidata.json", {"states": states, "counties": counties})
    n = sum(1 for c in counties.values() if c["cands"])
    print(f"wikidata: {len(states)} states, {len(counties)} counties matched, {n} with candidate files")


# ---------------------------------------------------------------- commons
def stage_commons():
    s = session()
    wd = load("wikidata.json")
    titles = sorted({t for g in wd.values() for p in g.values() for _, t in p["cands"]})
    cache = load("commons.json") if (RAW / "commons.json").exists() else {}
    todo = [t for t in titles if t not in cache]
    print(f"commons: {len(titles)} files, {len(todo)} to fetch")
    for i in range(0, len(todo), 50):
        batch = todo[i : i + 50]
        r = get(
            s,
            "https://commons.wikimedia.org/w/api.php",
            params={
                "action": "query",
                "titles": "|".join(batch),
                "prop": "imageinfo",
                "iiprop": "extmetadata|url|size|mime",
                "iiurlwidth": 250,
                "redirects": 1,
                "format": "json",
                "formatversion": 2,
                "maxlag": 5,
            },
        ).json()
        q = r.get("query", {})
        alias = {}
        for n in q.get("normalized", []) + q.get("redirects", []):
            alias[n["to"]] = alias.get(n["from"], n["from"])
        for pg in q.get("pages", []):
            info = (pg.get("imageinfo") or [None])[0]
            rec = {"title": pg["title"], "missing": bool(pg.get("missing")) and not info, "info": info}
            cache[pg["title"]] = rec
            src = pg["title"]
            while src in alias:
                src = alias[src]
                cache[src] = rec
        save("commons.json", cache)
        print(f"  {min(i + 50, len(todo))}/{len(todo)}", flush=True)
        time.sleep(1)


def meta(info, key):
    v = ((info or {}).get("extmetadata") or {}).get(key, {}).get("value", "")
    return v if isinstance(v, str) else str(v)


def plain(s):
    s = re.sub(r"<[^>]+>", " ", s or "")
    return re.sub(r"\s+", " ", html.unescape(s)).strip()


# Owner: files Commons marks as free. "Copyrighted free use" is a Commons free license with no conditions (lead, 2026-12-02).
FREE_SHORT = re.compile(r"^(public domain|pd\b|pd-|cc0|cc[- ]by(-sa)?[- ]\d|cc[- ]by(-sa)?$|copyrighted free use$)", re.I)
FREE_CODE = re.compile(r"^(pd|cc0|cc-by(-sa)?(-\d[\d.]*)?(-[a-z]+)?)$", re.I)


def judge(rec):
    """Return (ok, reason, restrictions)."""
    if not rec or rec.get("missing") or not rec.get("info"):
        return False, "file missing on Commons", ""
    info = rec["info"]
    short = plain(meta(info, "LicenseShortName"))
    code = plain(meta(info, "License"))
    restr = plain(meta(info, "Restrictions"))
    if meta(info, "NonFree").lower() == "true":
        return False, f"marked non-free ({short or code})", restr
    if re.search(r"\b(nc|nd)\b|noncommercial|noderiv|fair use|permission", short + " " + code, re.I):
        return False, f"license not free enough ({short or code})", restr
    if not (FREE_SHORT.search(short) or FREE_CODE.match(code)):
        return False, f"license not on the free list ({short or code or 'none given'})", restr
    tags = {t.strip().lower() for t in restr.split("|") if t.strip()}
    blocking = tags - ({"insignia"} if ALLOW_GENERIC_INSIGNIA else set())
    if blocking:
        return False, f"use restriction: {', '.join(sorted(tags))}", restr
    return True, short or code, restr


# ---------------------------------------------------------------- images
def to_square(im, kind, focus=0.5):
    from PIL import Image

    im = im.convert("RGBA")
    if kind == "flag":  # center crop reads best inside a circle
        w, h = im.size
        side = min(w, h)
        x, y = round((w - side) * focus), (h - side) // 2
        im = im.crop((x, y, x + side, y + side))
        return im.resize((SIZE, SIZE), Image.LANCZOS)
    bbox = im.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox()
    if bbox:
        im = im.crop(bbox)
    w, h = im.size
    inner = SIZE - 2  # 1px even padding
    sc = inner / max(w, h)
    im = im.resize((max(1, round(w * sc)), max(1, round(h * sc))), Image.LANCZOS)
    out = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    out.paste(im, ((SIZE - im.width) // 2, (SIZE - im.height) // 2), im)
    return out


def stage_images():
    import hashlib
    import io

    from PIL import Image

    s = session()
    wd = load("wikidata.json")
    cm = load("commons.json")
    thumbs = RAW / "thumbs"
    thumbs.mkdir(parents=True, exist_ok=True)
    import shutil

    for sub in ("states", "counties"):  # start clean so no stale webp/svg survives; run outlines after
        shutil.rmtree(OUT / sub, ignore_errors=True)
    (OUT / "states").mkdir(parents=True, exist_ok=True)
    (OUT / "counties").mkdir(parents=True, exist_ok=True)
    chosen, rejected = {}, []
    for group, sub in (("states", "states"), ("counties", "counties")):
        for key, p in sorted(wd[group].items()):
            for kind, title in p["cands"]:
                rec = cm.get(title)
                ok, why, restr = judge(rec)
                if not ok:
                    rejected.append({"place": key, "kind": kind, "file": title, "reason": why})
                    continue
                info = rec["info"]
                if kind == "logo" and info.get("height") and info["width"] / info["height"] > MAX_LOGO_ASPECT:
                    rejected.append({"place": key, "kind": kind, "file": title, "reason": "free, but a wide wordmark logo that cannot be read in a small circle"})
                    continue
                url = info.get("thumburl") or info["url"]
                cache = thumbs / (hashlib.sha1(url.encode()).hexdigest() + ".img")
                if not cache.exists():
                    cache.write_bytes(get(s, url).content)
                    time.sleep(0.3)
                try:
                    im = Image.open(io.BytesIO(cache.read_bytes()))
                    im.load()
                except Exception as e:  # unreadable source
                    rejected.append({"place": key, "kind": kind, "file": title, "reason": f"unreadable image ({e})"})
                    continue
                to_square(im, kind, FLAG_FOCUS.get(key, 0.5)).save(OUT / sub / f"{key}.webp", "WEBP", quality=90, method=6)
                chosen[key] = {
                    "kind": kind,
                    "src": f"/places/{sub}/{key}.webp",
                    "credit": plain(meta(info, "Artist")) or "Unknown author",
                    "license": why,
                    "license_url": plain(meta(info, "LicenseUrl")),
                    "file_url": info.get("descriptionurl") or "https://commons.wikimedia.org/wiki/" + rec["title"].replace(" ", "_"),
                    "file": rec["title"],
                    "restrictions": restr,
                }
                break
        print(f"images: {group} done, {sum(1 for k in chosen if (len(k) == 2) == (group == 'states'))} chosen", flush=True)
    save("chosen.json", chosen)
    save("rejected.json", rejected)


# ---------------------------------------------------------------- outlines
def read_cb(year):
    import shapefile
    from shapely.geometry import shape

    path = next((RAW / "cb" / str(year)).glob("*.shp"))
    r = shapefile.Reader(str(path))
    fields = [f[0] for f in r.fields[1:]]
    out = {}
    for sr in r.iterShapeRecords():
        rec = dict(zip(fields, sr.record))
        out[rec["GEOID"]] = shape(sr.shape.__geo_interface__)
    return out


def outline_svg(geom):
    import math

    from shapely import affinity
    from shapely.geometry import MultiPolygon, Polygon
    from shapely.ops import transform

    # Aleutians cross 180 degrees: move eastern-hemisphere points west
    g = transform(lambda x, y, z=None: ([xx - 360 if xx > 0 else xx for xx in x], y), geom)
    lat0 = (g.bounds[1] + g.bounds[3]) / 2
    g = affinity.scale(g, xfact=math.cos(math.radians(lat0)), yfact=-1, origin=(0, 0))
    minx, miny, maxx, maxy = g.bounds
    pad = 4
    g = affinity.translate(g, -(minx + maxx) / 2, -(miny + maxy) / 2)
    # Fill the square with even padding, but never past the circle the UI clips avatars to.
    reach = max(math.hypot(x, y) for x, y in g.convex_hull.exterior.coords)
    sc = min((SIZE - 2 * pad) / max(maxx - minx, maxy - miny), (SIZE / 2 - 1) / reach)
    g = affinity.scale(g, sc, sc, origin=(0, 0))
    g = affinity.translate(g, SIZE / 2, SIZE / 2)
    g = g.simplify(0.35, preserve_topology=True)
    polys = list(g.geoms) if isinstance(g, MultiPolygon) else [g]
    polys = [p for p in polys if isinstance(p, Polygon) and not p.is_empty]
    biggest = max(p.area for p in polys)
    polys = [p for p in polys if p.area >= 0.8 or p.area == biggest]  # drop specks under ~1px

    def ring(coords):
        pts = [f"{x:.1f} {y:.1f}" for x, y in list(coords)[:-1]]
        return "M" + "L".join(pts) + "Z"

    d = "".join(ring(p.exterior.coords) + "".join(ring(i.coords) for i in p.interiors if Polygon(i).area >= 0.8) for p in polys)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {SIZE} {SIZE}" width="{SIZE}" height="{SIZE}">'
        f'<path fill="currentColor" fill-rule="evenodd" d="{d}"/></svg>\n'
    )


def stage_outlines():
    from shapely.ops import unary_union

    places = load("places.json")
    chosen = load("chosen.json")
    cb22, cb21 = read_cb(2022), read_cb(2021)
    (OUT / "counties").mkdir(parents=True, exist_ok=True)
    outlines, missing = {}, []
    for c in places["counties"]:
        f = c["fips"]
        if f in chosen:
            continue
        if f in ALASKA_OUTLINE:
            geom, src = unary_union([cb22[g] for g in ALASKA_OUTLINE[f]]), "cb_2022_us_county_5m (" + " + ".join(ALASKA_OUTLINE[f]) + ")"
        elif f in cb22:
            geom, src = cb22[f], "cb_2022_us_county_5m"
        elif f in cb21:  # Connecticut's former counties, replaced by planning regions in 2022
            geom, src = cb21[f], "cb_2021_us_county_5m"
        else:
            missing.append(f)
            continue
        (OUT / "counties" / f"{f}.svg").write_text(outline_svg(geom))
        outlines[f] = src
    save("outlines.json", {"outlines": outlines, "missing": missing})
    print(f"outlines: {len(outlines)} written, missing geometry: {missing}")


# ---------------------------------------------------------------- manifest
def stage_manifest():
    places = load("places.json")
    chosen = load("chosen.json")
    ol = load("outlines.json")["outlines"]
    man = {}
    for p in places["states"]:
        if p["alpha"] in chosen:
            man[p["alpha"]] = chosen[p["alpha"]]
    for c in places["counties"]:
        f = c["fips"]
        if f in chosen:
            man[f] = chosen[f]
        elif f in ol:
            man[f] = {
                "kind": "outline",
                "src": f"/places/counties/{f}.svg",
                "credit": "U.S. Census Bureau, cartographic boundary file " + ol[f],
                "license": "Public domain (U.S. government work)",
                "file_url": "https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.html",
            }
    keep = ("kind", "src", "credit", "license", "file_url")
    slim = {k: {f: v[f] for f in keep} for k, v in man.items()}
    (OUT / "manifest.json").write_text(json.dumps(slim, indent=1, ensure_ascii=False) + "\n")

    names = {p["alpha"]: p["name"].title() for p in places["states"]}
    names.update({c["fips"]: f"{c['name'].title()}, {c['state']}" for c in places["counties"]})
    lines = [
        "# Place image credits",
        "",
        "State flags and county seals, logos and flags come from Wikimedia Commons. Each file is used under",
        "the license shown, as Commons records it. Images were cropped and scaled to 64 by 64 pixels.",
        "County outlines without a credit line below are drawn from U.S. Census Bureau cartographic boundary",
        "files (public domain).",
        "",
        "| Place | Image | File | Author | License |",
        "| --- | --- | --- | --- | --- |",
    ]
    for k, v in man.items():
        if v["kind"] == "outline":
            continue
        lic = f"[{v['license']}]({v['license_url']})" if v.get("license_url") else v["license"]
        note = " (insignia)" if "insignia" in v.get("restrictions", "").lower() else ""
        author = v["credit"].replace("|", "/")
        lines.append(f"| {names.get(k, k)} ({k}) | {v['kind']} | [{v['file'][5:]}]({v['file_url']}) | {author} | {lic}{note} |")
    lines += [
        "",
        "Files marked (insignia) show official insignia. Commons notes that their use may be restricted",
        "where it suggests endorsement. Seals and flags identify places only; no endorsement implied.",
        "",
    ]
    (OUT / "CREDITS.md").write_text("\n".join(lines))
    kinds = {}
    for v in man.values():
        kinds[v["kind"]] = kinds.get(v["kind"], 0) + 1
    print(f"manifest: {len(man)} entries {kinds}")


STAGES = {
    "places": stage_places,
    "wikidata": stage_wikidata,
    "commons": stage_commons,
    "images": stage_images,
    "outlines": stage_outlines,
    "manifest": stage_manifest,
}

if __name__ == "__main__":
    for name in sys.argv[1:] or list(STAGES):
        STAGES[name]()
