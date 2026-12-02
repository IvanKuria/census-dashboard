# Contract between the parts (lead owns this file; propose changes with hc send t7j)

Users: researchers (like Prof. Rocha) and extension staff. Precision first; exact NASS text always available for citing.

## Data
- `data/parquet/census.parquet` (scripts/build.py): one clean table, national/state/county, census years 2002-2022, both bulk sectors (demographics, crops).
  Columns: sector, grp, commodity, class, stat, unit, short_desc, domain, domaincat, who, level, state, state_name, state_fips, county, county_fips, year, value (double or null), code ((D), (Z), (NA), (X), (H), (L)... when value is null), cv.
- `who`: the producer group, merged from both NASS encodings (statistic name "PRODUCERS, FEMALE - ..." and breakdown "PRODUCERS, PRINCIPAL: (SEX = FEMALE)").
- A **series** = one NASS statistic with one breakdown: (short_desc, domain). Its cells vary by place, year and domaincat.

## Labels (`data/labels.json`, labels agent)
```json
{ "topic":     { "<GROUP_DESC>": { "label": "Fruit and tree nuts" } },
  "commodity": { "<COMMODITY_DESC>": { "label": "Almonds" } },
  "measure":   { "<STATISTICCAT_DESC>|<UNIT_DESC>": { "label": "Acres harvested", "unit": "acres" } },
  "breakdown": { "<DOMAIN_DESC>": { "label": "Farm sales class", "help": "...", "source": "NASS 2022 Census Appendix B, p. B-x" } },
  "category":  { "<DOMAINCAT_DESC>": { "label": "$10,000 to $24,999", "order": 3 } },
  "who":       { "<who>": { "label": "Female producers", "order": 1 } },
  "code":      { "(D)": { "label": "Withheld", "help": "Withheld to avoid disclosing data for individual operations." } } }
```
Every label must be plain English; `help` only where a term needs it; definitions cite NASS.

## API (data-api agent): `python3 api/server.py` on http://localhost:5535, JSON, CORS open for localhost
Filters (query params, all optional, EVERY one repeatable: OR within a dim, AND across dims): `topic`, `commodity`, `measure`, `who`, `breakdown`, `level` (national|state|county), `state` (alpha, e.g. CA), `county` (5-digit FIPS), `year`, `series` (id from /api/series), `q` (free text).

1. `GET /api/facets?<filters>`
   `{ "series": 1234, "facets": { "<dim>": [ { "value": "<raw>", "label": "<plain>", "count": 12 } ] } }`
   dims: topic, commodity, measure, who, breakdown, level, year, state, and county (value FIPS, label county name) when a state is filtered. Count = distinct series matching all OTHER filters (standard faceting). Values with count 0 omitted. Sorted by count desc, except year (desc) and who/category (label order).
2. `GET /api/suggest?q=<text>` -> `[ { "dim": "who|commodity|state|county|topic|measure|breakdown|year", "value": "...", "label": "...", "detail": "County, California", "count": 12 } ]`
   Recognises several things in one query ("female fresno almonds" -> who Female, county 06019, commodity ALMONDS). Ambiguous places return each option (Washington state vs Washington County, IA...). At most 12.
3. `GET /api/series?<filters>&limit=50` -> `{ "total": N, "items": [ { "id": "<stable id>", "label": "<plain title>", "nass": { "short_desc": "...", "domain": "..." }, "unit": "acres", "years": [2022, 2017], "levels": ["national","state","county"], "categories": 9 } ] }`, most relevant first.
4. `GET /api/table?series=<id>&rows=place|year|category&cols=none|year|category&level=state|county&state=CA&year=2022&who=...`
   -> `{ "title": "...", "nass": {...}, "unit": "...", "rows": [ { "key": "06019", "label": "Fresno", "kind": "county", "fips": "06019", "state": "CA" } ], "cols": [ { "key": "2022", "label": "2022" } ], "cells": [[ { "value": 589673, "code": null, "cv": 2.1 } ]], "total": { ... }, "quickstats_url": "https://quickstats.nass.usda.gov/...", "notes": ["..."] }`
5. `GET /api/csv?<same as table>` -> text/csv with the NASS text, codes kept as printed.

## Errors (all endpoints)
- Body: `{ "error": { "code": "bad_param|unknown_series|not_found|too_large|timeout|internal", "message": "plain sentence", "hint": "what to do (optional)", "param": "name (optional)", "request_id": "..." } }`
- Status: 400 bad_param, 404 unknown_series/not_found, 413 too_large (> 200k cells), 504 timeout (10 s per query), 500 internal. Never a stack trace or SQL in a response; log those to stderr with the request id.
- Unknown filter VALUES are not errors: 200 with empty results. One bad request never takes the server down.
- `GET /api/health` -> `{ "ok": true, "rows": N, "built_at": "..." }`.
- CSV errors return the JSON error with a non-200 status, never a half-written file.

## Place images (places agent) -> `web/public/places/`
- `states/<ALPHA>.webp` (flag), `counties/<FIPS>.webp` (free seal/logo/flag) or `counties/<FIPS>.svg` (Census outline silhouette), all square, 64x64 source for 20-24px display.
- `web/public/places/manifest.json`: `{ "<ALPHA or FIPS>": { "kind": "flag|seal|logo|outline", "src": "/places/...", "credit": "...", "license": "...", "file_url": "https://commons.wikimedia.org/wiki/File:..." } }`

## Front end (lead): `web/` Vite + React + TS + Tailwind 4 + shadcn, Public Sans, http://localhost:5536, proxies /api to 5535.
