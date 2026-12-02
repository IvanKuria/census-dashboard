"""Stand-in API for UI work while api/server.py is being built: same contract (docs/contract.md), real data, smaller slice.

Reads the raw census parquet files (never census.parquet, which the API build rewrites): census years 2017 and 2022,
national and state rows, and county rows for California. Producer groups use a simple version of the build's rules.
Run: ~/.venvs/census/bin/python scripts/devserver.py  (port 5537; the UI's dev proxy points here with API_PORT=5537).
"""
import csv, io, json, re, sys, threading, time, traceback, uuid, pathlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
import duckdb

ROOT = pathlib.Path(__file__).resolve().parent.parent
P = ROOT / 'data/parquet'
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 5537

con = duckdb.connect()
_local = threading.local()


def cur():
    """One cursor per request thread: a DuckDB connection runs one query at a time, and the server is threaded."""
    c = getattr(_local, "c", None)
    if c is None: c = _local.c = con.cursor()
    return c


t0 = time.time()
src = ' UNION ALL '.join(f"SELECT * FROM '{P}/census_{s}.parquet'" for s in ('demographics', 'crops'))
con.execute(f"""
CREATE TABLE t AS
WITH r AS (SELECT * FROM ({src}) WHERE YEAR IN ('2017', '2022')
  AND (AGG_LEVEL_DESC IN ('NATIONAL', 'STATE') OR (AGG_LEVEL_DESC = 'COUNTY' AND STATE_ALPHA = 'CA')))
SELECT GROUP_DESC AS topic, COMMODITY_DESC AS commodity, STATISTICCAT_DESC || '|' || UNIT_DESC AS measure, UNIT_DESC AS unit,
  SHORT_DESC AS short_desc, DOMAIN_DESC AS breakdown, DOMAINCAT_DESC AS domaincat,
  CASE WHEN DOMAINCAT_DESC LIKE '%SEX = FEMALE%' OR regexp_matches(SHORT_DESC, '^(PRODUCERS|OPERATORS)(, PRINCIPAL)?, FEMALE') THEN 'Female'
       WHEN DOMAINCAT_DESC LIKE '%SEX = MALE%' OR regexp_matches(SHORT_DESC, '^(PRODUCERS|OPERATORS)(, PRINCIPAL)?, MALE') THEN 'Male'
       WHEN DOMAINCAT_DESC LIKE '%ETHNICITY = HISPANIC%' OR regexp_matches(SHORT_DESC, '^(PRODUCERS|OPERATORS)(, PRINCIPAL)?, HISPANIC') THEN 'Hispanic'
       WHEN DOMAINCAT_DESC LIKE '%RACE = ASIAN%' THEN 'Asian'
       WHEN DOMAINCAT_DESC LIKE '%RACE = BLACK%' THEN 'Black or African American'
       WHEN DOMAINCAT_DESC LIKE '%RACE = WHITE%' THEN 'White'
       WHEN DOMAINCAT_DESC LIKE '%RACE = AMERICAN INDIAN%' THEN 'American Indian or Alaska Native'
       WHEN DOMAINCAT_DESC LIKE '%RACE = NATIVE HAWAIIAN%' THEN 'Native Hawaiian or Other Pacific Islander'
       WHEN regexp_matches(SHORT_DESC, '^(PRODUCERS|OPERATORS)(, PRINCIPAL)?, AGE (LT 25|25 TO 34|LT 35)') THEN 'Under 35'
       WHEN regexp_matches(SHORT_DESC, '^(PRODUCERS|OPERATORS)(, PRINCIPAL)?, AGE (65|GE 65|GE 75)') THEN '65 and over'
       WHEN regexp_matches(SHORT_DESC, 'MILITARY SERVICE') THEN 'Veterans'
       ELSE 'All producers' END AS who,
  lower(AGG_LEVEL_DESC) AS level, STATE_ALPHA AS state, STATE_NAME AS state_name,
  CASE WHEN AGG_LEVEL_DESC = 'COUNTY' THEN STATE_FIPS_CODE || COUNTY_CODE END AS county, COUNTY_NAME AS county_name,
  YEAR AS year, TRY_CAST(replace(trim(VALUE), ',', '') AS DOUBLE) AS value,
  CASE WHEN TRY_CAST(replace(trim(VALUE), ',', '') AS DOUBLE) IS NULL THEN trim(VALUE) END AS code,
  TRY_CAST(replace(trim("CV_%"), ',', '') AS DOUBLE) AS cv,
  substr(md5(SHORT_DESC || '|' || DOMAIN_DESC), 1, 12) AS series
FROM r""")
ROWS = cur().execute('SELECT count(*) FROM t').fetchone()[0]
print(f'devserver: {ROWS:,} rows loaded in {time.time() - t0:.1f}s', flush=True)

DIMS = ['topic', 'commodity', 'measure', 'who', 'breakdown', 'series', 'level', 'state', 'county', 'year']
WHO_ORDER = ['All producers', 'Female', 'Male', 'Hispanic', 'American Indian or Alaska Native', 'Asian', 'Black or African American',
             'Native Hawaiian or Other Pacific Islander', 'White', 'Under 35', '65 and over', 'Veterans']
STATE_NAMES = dict(cur().execute("SELECT DISTINCT state, state_name FROM t WHERE level = 'state'").fetchall())
COUNTY_NAMES = dict(cur().execute("SELECT DISTINCT county, county_name FROM t WHERE county IS NOT NULL").fetchall())
SMALL = {'and', 'or', 'of', 'in', 'on', 'for', 'with', 'to', 'the'}


def plain(s):
    """Rough sentence case for raw NASS text (the real API uses data/labels.json)."""
    if not s: return s
    s = s.replace(' & ', ' and ').replace('(EXCL ', '(excluding ').replace(' GE ', ' at least ').replace(' LT ', ' under ')
    words = s.lower().split(' ')
    return ' '.join(words)[:1].upper() + ' '.join(words)[1:]


def label(dim, v):
    if dim == 'state': return STATE_NAMES.get(v, v)
    if dim == 'county': return (COUNTY_NAMES.get(v) or v).title()
    if dim == 'measure':
        stat, unit = v.split('|', 1); return f'{plain(stat)} ({unit.lower()})'
    if dim in ('level', 'year', 'who', 'series'): return v.title() if dim == 'level' else v
    return plain(v)


class Bad(Exception):
    def __init__(self, status, code, message, hint=None, param=None):
        super().__init__(message); self.status, self.code, self.message, self.hint, self.param = status, code, message, hint, param


def filters(qs):
    f = {}
    for d in DIMS:
        v = [x for x in qs.get(d, []) if x]
        if any(len(x) > 300 for x in v): raise Bad(400, 'bad_param', f'The value for {d} is too long.', param=d)
        if v: f[d] = v
    return f


def where(f, skip=None):
    parts, args = [], []
    for d, vals in f.items():
        if d == skip: continue
        parts.append(f'{d} IN ({",".join("?" * len(vals))})'); args += vals
    return (' WHERE ' + ' AND '.join(parts)) if parts else '', args


def facets(f):
    out = {}
    for d in DIMS:
        if d == 'series' or (d == 'county' and 'state' not in f): continue
        w, a = where(f, skip=d)
        rows = cur().execute(f'SELECT {d}, count(DISTINCT series) n FROM t{w}{" AND" if w else " WHERE"} {d} IS NOT NULL GROUP BY 1', a).fetchall()
        vals = [{'value': v, 'label': label(d, v), 'count': n} for v, n in rows]
        if d == 'year': vals.sort(key=lambda x: x['value'], reverse=True)
        elif d == 'who': vals.sort(key=lambda x: WHO_ORDER.index(x['value']) if x['value'] in WHO_ORDER else 99)
        elif d in ('state', 'county'): vals.sort(key=lambda x: x['label'])
        else: vals.sort(key=lambda x: -x['count'])
        out[d] = vals
    w, a = where(f)
    return {'series': cur().execute(f'SELECT count(DISTINCT series) FROM t{w}', a).fetchone()[0], 'facets': out}


def series(f, limit):
    w, a = where(f)
    total = cur().execute(f'SELECT count(DISTINCT series) FROM t{w}', a).fetchone()[0]
    rows = cur().execute(f"""SELECT series, any_value(short_desc), any_value(breakdown), any_value(unit),
        list(DISTINCT year ORDER BY year DESC), list(DISTINCT level), count(DISTINCT domaincat), count(*) n
        FROM t{w} GROUP BY series ORDER BY n DESC LIMIT ?""", a + [limit]).fetchall()
    items = [{'id': s, 'label': plain(sd.split(' - ')[0]) + ' - ' + plain(sd.split(' - ', 1)[1]).lower() if ' - ' in sd else plain(sd),
              'nass': {'short_desc': sd, 'domain': dom}, 'unit': unit.lower(), 'years': [int(y) for y in yrs],
              'levels': lv, 'categories': cats} for s, sd, dom, unit, yrs, lv, cats, n in rows]
    for it in items:  # breakdown in the title, so two statistics never read the same
        if it['nass']['domain'] != 'TOTAL': it['label'] += f", by {plain(it['nass']['domain']).lower()}"
    return {'total': total, 'items': items}


SYN = {'women': 'Female', 'woman': 'Female', 'female': 'Female', 'men': 'Male', 'male': 'Male', 'latino': 'Hispanic', 'hispanic': 'Hispanic',
       'young': 'Under 35', 'veteran': 'Veterans', 'veterans': 'Veterans', 'asian': 'Asian', 'black': 'Black or African American', 'white': 'White'}


def suggest(q):
    q = q.strip().lower()[:200]
    out, seen = [], set()
    def add(d, v, detail=None):
        if (d, v) not in seen: seen.add((d, v)); out.append({'dim': d, 'value': v, 'label': label(d, v), 'detail': detail})
    for w in re.findall(r'[a-z]+', q):
        if w in SMALL or len(w) < 3: continue
        if w in SYN: add('who', SYN[w])
        stem = w[:-1] if w.endswith('s') and len(w) > 4 else w
        for (v,) in cur().execute("SELECT DISTINCT commodity FROM t WHERE lower(commodity) LIKE ? LIMIT 4", [f'%{stem}%']).fetchall(): add('commodity', v)
        for code, name in STATE_NAMES.items():
            if name and name.lower().startswith(w): add('state', code, 'State')
        for fips, name in COUNTY_NAMES.items():
            if name and name.lower().startswith(w): add('county', fips, f'County, {STATE_NAMES.get("CA")}')
        for (v,) in cur().execute("SELECT DISTINCT topic FROM t WHERE lower(topic) LIKE ? LIMIT 2", [f'%{stem}%']).fetchall(): add('topic', v)
    return out[:12]


def table(f, rows_by, cols_by):
    if 'series' not in f: raise Bad(400, 'bad_param', 'Pick one statistic first.', param='series')
    w, a = where(f)
    data = cur().execute(f"""SELECT level, state, county, year, domaincat, value, code, cv, short_desc, breakdown, unit FROM t{w}""", a).fetchall()
    if not data: raise Bad(404, 'not_found', 'Nothing matches these picks for this statistic.', 'Clear the last pick.')
    if len(data) > 200_000: raise Bad(413, 'too_large', 'That table is too big to show.', 'Pick fewer places or years.')
    def place(r): return r[2] or r[1] or 'US'
    def place_label(k): return 'United States' if k == 'US' else STATE_NAMES.get(k) or (COUNTY_NAMES.get(k) or k).title()
    key = {'place': place, 'year': lambda r: r[3], 'category': lambda r: r[4], 'none': lambda r: 'Value'}
    rk, ck = key[rows_by], key[cols_by]
    rkeys = sorted({rk(r) for r in data}, key=lambda k: (k != 'US', place_label(k)) if rows_by == 'place' else k, reverse=rows_by == 'year')
    ckeys = sorted({ck(r) for r in data}, reverse=cols_by == 'year')
    grid = {(rk(r), ck(r)): {'value': r[5], 'code': r[6], 'cv': r[7]} for r in data}
    lab = lambda by, k: place_label(k) if by == 'place' else (plain(k.split(': (', 1)[1].rstrip(')')) if by == 'category' and ': (' in k else plain(k) if by == 'category' else k)
    sd, dom, unit = data[0][8], data[0][9], data[0][10]
    return {
        'title': plain(sd), 'nass': {'short_desc': sd, 'domain': dom}, 'unit': unit.lower(),
        'rows': [{'key': k, 'label': lab(rows_by, k), 'kind': ('county' if len(k) == 5 else 'state' if len(k) == 2 else 'national') if rows_by == 'place' else rows_by,
                  **({'fips': k} if rows_by == 'place' and len(k) == 5 else {'state': k} if rows_by == 'place' and len(k) == 2 else {})} for k in rkeys],
        'cols': [{'key': k, 'label': lab(cols_by, k) if cols_by != 'none' else 'Value'} for k in ckeys],
        'cells': [[grid.get((r, c)) for c in ckeys] for r in rkeys],
        'quickstats_url': 'https://quickstats.nass.usda.gov/',
        'notes': ['Stand-in data service: 2017 and 2022, national, state, and California counties.'],
    }


class H(BaseHTTPRequestHandler):
    def send(self, status, body, ctype='application/json'):
        b = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status); self.send_header('Content-Type', ctype); self.send_header('Content-Length', str(len(b)))
        self.send_header('Access-Control-Allow-Origin', '*'); self.end_headers(); self.wfile.write(b)

    def do_GET(self):
        rid = uuid.uuid4().hex[:8]
        try:
            u = urlparse(self.path); qs = parse_qs(u.query)
            f = filters(qs)
            one = lambda k, d, ok: (qs.get(k, [d])[0] if qs.get(k, [d])[0] in ok else (_ for _ in ()).throw(Bad(400, 'bad_param', f'Unknown {k}.', param=k)))
            if u.path == '/api/health': return self.send(200, {'ok': True, 'rows': ROWS, 'built_at': 'stand-in'})
            if u.path == '/api/facets': return self.send(200, facets(f))
            if u.path == '/api/series':
                lim = qs.get('limit', ['50'])[0]
                if not lim.isdigit() or not 1 <= int(lim) <= 500: raise Bad(400, 'bad_param', 'limit must be 1 to 500.', param='limit')
                return self.send(200, series(f, int(lim)))
            if u.path == '/api/suggest': return self.send(200, suggest(qs.get('q', [''])[0]))
            if u.path in ('/api/table', '/api/csv'):
                t = table(f, one('rows', 'place', ('place', 'year', 'category')), one('cols', 'none', ('none', 'year', 'category')))
                if u.path == '/api/table': return self.send(200, t)
                s = io.StringIO(); w = csv.writer(s)
                w.writerow([t['nass']['short_desc'], t['nass']['domain']]); w.writerow([''] + [c['label'] for c in t['cols']])
                for r, cells in zip(t['rows'], t['cells']):
                    w.writerow([r['label']] + ['' if c is None else c['code'] if c['value'] is None else c['value'] for c in cells])
                return self.send(200, s.getvalue().encode(), 'text/csv; charset=utf-8')
            raise Bad(404, 'not_found', 'No such endpoint.')
        except Bad as e:
            self.send(e.status, {'error': {'code': e.code, 'message': e.message, 'hint': e.hint, 'param': e.param, 'request_id': rid}})
        except Exception:
            print(f'[{rid}] {self.path}\n{traceback.format_exc()}', file=sys.stderr, flush=True)
            self.send(500, {'error': {'code': 'internal', 'message': 'The data service hit a problem.', 'hint': 'Try again.', 'request_id': rid}})

    def log_message(self, *a): pass


class Server(ThreadingHTTPServer):
    request_queue_size = 256  # the default 5 refuses bursts: the UI fires several requests per pick
    daemon_threads = True


srv = Server(("127.0.0.1", PORT), H)
print(f'devserver: http://localhost:{PORT}', flush=True)  # after binding, so 'ready' means ready
srv.serve_forever()
