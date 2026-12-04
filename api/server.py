"""Census of Agriculture API (docs/contract.md): python3 api/server.py -> http://localhost:5535

Reads data/parquet/census.parquet (one row per published number) and the small catalogs scripts/build.py writes
(catalog_series / catalog_geo / catalog_county). Facets, series lists and suggestions run over the catalogs, held in
memory; tables and CSV read the sorted census.parquet for one series at a time.

Standard library HTTP server + DuckDB. Every error is JSON: {"error": {"code", "message", "hint", "param", "request_id"}}.
"""
import csv, io, json, mimetypes, os, re, sys, time, uuid, hashlib, threading, traceback, pathlib
import urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

import duckdb

ROOT = pathlib.Path(__file__).resolve().parent.parent
P = ROOT / 'data/parquet'
CENSUS = P / 'census.parquet'
LABELS = ROOT / 'data/labels.json'
QS_CACHE = P / 'quickstats_urls.json'
DIST = ROOT / 'web/dist'
sys.path.insert(0, str(ROOT / 'scripts'))
from build import WHO_ORDER  # noqa: E402  (one list of who values, shared with the build)

PORT = int(os.environ.get('PORT') or os.environ.get('CENSUS_API_PORT') or '5535')
HOST = os.environ.get('CENSUS_API_HOST', '0.0.0.0' if os.environ.get('PORT') else '127.0.0.1')
QUERY_TIMEOUT = float(os.environ.get('CENSUS_API_TIMEOUT', '10'))  # seconds per query
MAX_CELLS = 200_000      # table cells (rows x columns) and CSV rows
MAX_Q = 200              # characters in q
MAX_LIMIT = 1000
CENSUS_YEARS = (2002, 2007, 2012, 2017, 2022)
LEVELS = ('national', 'state', 'county')
STATIC = {'topic': 'grp', 'commodity': 'commodity', 'measure': 'measure', 'who': 'who', 'breakdown': 'breakdown', 'series': 'series_id'}
GEO = ('level', 'state', 'year')
FILTERS = tuple(STATIC) + GEO + ('county', 'q')
FACET_DIMS = ('topic', 'commodity', 'measure', 'who', 'breakdown', 'level', 'year', 'state')
ALLOWED = {  # query params each endpoint accepts
    'facets': set(FILTERS), 'series': set(FILTERS) | {'limit', 'offset'},
    'table': set(FILTERS) | {'rows', 'cols', 'category'}, 'csv': set(FILTERS) | {'rows', 'cols', 'category'},
    'suggest': {'q', 'limit'}, 'health': set(), 'quickstats': set(FILTERS) | {'rows', 'cols', 'category'},
}
CODE_HELP = {  # used until data/labels.json has a "code" section
    '(D)': 'Withheld to avoid disclosing data for individual operations.',
    '(Z)': 'Less than half of the unit shown.',
    '(NA)': 'Not available.',
    '(X)': 'Not applicable.',
    '(H)': 'Coefficient of variation is 99.95 percent or more.',
    '(L)': 'Coefficient of variation is less than 0.05 percent.',
}


class ApiError(Exception):
    STATUS = {'bad_param': 400, 'unknown_series': 404, 'not_found': 404, 'too_large': 413, 'timeout': 504,
              'upstream': 502, 'internal': 500}

    def __init__(self, code, message, hint=None, param=None):
        super().__init__(message)
        self.code, self.message, self.hint, self.param = code, message, hint, param
        self.status = self.STATUS[code]


def log(*a):
    print(time.strftime('%H:%M:%S'), *a, file=sys.stderr, flush=True)


# ---- groups: pick a level up ("Race" instead of each race) -----------------------------------------------
# A group is a filter value "group:<name>" that stands for its members (OR). Groups never add numbers up:
# a person can be in several race groups and NASS withholds some numbers, so members are shown side by side.
RACES = ['American Indian or Alaska Native', 'Asian', 'Black or African American',
         'Native Hawaiian or Other Pacific Islander', 'White', 'More than one race']
WHO_GROUPS = [
    ('Sex', ['Female', 'Male']),
    ('Race', RACES + [r + ' (alone or combined)' for r in RACES[:5]]),
    ('Age', ['Under 35', '35 to 64', '65 and over']),
]
REGIONS = [  # US Census Bureau regions
    ('Northeast', 'CT ME MA NH RI VT NJ NY PA'.split()),
    ('Midwest', 'IL IN MI OH WI IA KS MN MO NE ND SD'.split()),
    ('South', 'DE FL GA MD NC SC VA DC WV AL KY MS TN AR LA OK TX'.split()),
    ('West', 'AZ CO ID MT NV NM UT WY AK CA HI OR WA'.split()),
]
MEASURE_KINDS = [  # NASS statistic category (the part of a measure before "|") -> kind
    ('Area', lambda st: st.startswith('AREA')),
    ('Production and yield', lambda st: st in ('PRODUCTION', 'YIELD', 'CAPACITY', 'TAPS', 'TREATED')),
    ('Sales and income', lambda st: st.startswith('SALES') or st in ('RECEIPTS', 'NET INCOME', 'GAIN', 'LOSS', 'ASSET VALUE')),
    ('Expenses', lambda st: st == 'EXPENSE'),
    ('Inventory', lambda st: st in ('INVENTORY', 'DEVICES')),
    ('Farms and people', lambda st: st in ('OPERATIONS', 'PRODUCERS', 'OPERATORS', 'WORKERS', 'PERSONS IN HOUSEHOLD')
        or st.endswith(', AVG')),
]
GROUP_PREFIX = 'group:'
GROUPED = ('who', 'state', 'measure')
GROUP_WORD = {'who': 'producer group', 'state': 'state', 'measure': 'measure'}


def group_name(v):
    return v[len(GROUP_PREFIX):] if isinstance(v, str) and v.startswith(GROUP_PREFIX) else None


# ---- sibling statistics: the same statistic for different producer groups --------------------------------
def family_key(short_desc):
    """'PRODUCERS, ASIAN - NUMBER OF PRODUCERS' -> 'PRODUCERS, * - NUMBER OF PRODUCERS' (None: no group in the name)."""
    from build import MAIN
    head, sep, tail = (short_desc or '').partition(' - ')
    best = None
    for rx, _w in MAIN:
        m = rx.search(head)
        if m and (best is None or m.start() < best.start()):
            best = m
    if best is None:
        return None
    return head[:best.start()] + '*' + head[best.end():] + sep + tail


# ---- text helpers --------------------------------------------------------------------------------------
def stem(w):
    """Plural-insensitive stem used on both sides of every text match: cherries/cherry -> cherr, almonds -> almond."""
    w = w.lower()
    if len(w) > 4 and w.endswith('ies'):
        return w[:-3]
    if len(w) > 4 and w.endswith('y'):
        return w[:-1]
    if len(w) > 4 and w.endswith(('ses', 'xes', 'ches', 'shes', 'oes')):
        return w[:-2]
    if len(w) > 3 and w.endswith('s') and not w.endswith(('ss', 'us', 'is')):
        return w[:-1]
    return w


def words(text):
    return re.findall(r"[a-z0-9]+(?:[-'][a-z0-9]+)*", (text or '').lower())


def title_place(name):
    """NASS prints places in capitals: 'SAN LUIS OBISPO' -> 'San Luis Obispo', 'MCLEAN' -> 'McLean'."""
    t = ' '.join(w.capitalize() for w in (name or '').lower().split())
    t = re.sub(r'\bMc([a-z])', lambda m: 'Mc' + m.group(1).upper(), t)
    t = re.sub(r'\b(Of|And|The|De|La|Du)\b', lambda m: m.group(1).lower() if m.start() else m.group(1), t)
    return t.replace('Other (combined) Counties', 'Other counties (combined)')


def lower_first(s):
    if not s:
        return s
    w = s.split(' ', 1)[0]
    if w in ('USDA', 'NAICS', 'American', 'Alaska', 'Christmas', 'Commodity', 'Hispanic', 'Latino', 'Spanish', 'Asian', 'African', 'Hawaiian', 'Pacific', 'Indian', 'Islander'):
        return s
    return s[:1].lower() + s[1:]


def plain_nass_text(s):
    """Expand NASS abbreviations in short_desc fragments into plain English."""
    if not s:
        return ''
    s = s.replace(' & ', ' and ').replace('&', ' and ')
    s = re.sub(r'\(EXCL ([^)]*)\)', r'(excluding \1)', s, flags=re.I)
    s = re.sub(r'\bEXCL\b', 'excluding', s, flags=re.I)
    s = re.sub(r'\bINCL\b', 'including', s, flags=re.I)
    s = re.sub(r'\bGOVT\b', 'government', s, flags=re.I)
    s = re.sub(r'\bAG\b', 'agricultural', s, flags=re.I)
    s = re.sub(r'\bMGMT\b', 'management', s, flags=re.I)
    s = re.sub(r'\bAGE LT (\d+)\b', r'age under \1', s, flags=re.I)
    s = re.sub(r'\bAGE LE (\d+)\b', r'age \1 or under', s, flags=re.I)
    s = re.sub(r'\bAGE GE (\d+)\b', r'age \1 and over', s, flags=re.I)
    s = re.sub(r'\bAGE GT (\d+)\b', r'age over \1', s, flags=re.I)
    s = re.sub(r'\bLT (\d+)\b', r'under \1', s, flags=re.I)
    s = re.sub(r'\bLE (\d+)\b', r'\1 or under', s, flags=re.I)
    s = re.sub(r'\bGE (\d+)\b', r'\1 and over', s, flags=re.I)
    s = re.sub(r'\bGT (\d+)\b', r'over \1', s, flags=re.I)
    s = re.sub(r'\bAVG\b', 'average', s, flags=re.I)
    s = re.sub(r'\bPCT\b', 'percent', s, flags=re.I)
    s = re.sub(r'\bSQ FT\b', 'square feet', s, flags=re.I)
    s = re.sub(r'\bCWT\b', 'hundredweight', s, flags=re.I)
    s = re.sub(r'\bBU\b', 'bushels', s, flags=re.I)
    s = re.sub(r'\bGCFI\b', 'gross cash farm income', s, flags=re.I)
    s = re.sub(r'\bNOP\b', 'National Organic Program', s, flags=re.I)
    s = re.sub(r'\bCCC\b', 'Commodity Credit Corporation', s, flags=re.I)
    s = s.replace('$ / OPERATION', 'dollars per farm').replace('$ / ACRE', 'dollars per acre')
    s = re.sub(r'\bIN \$\b', 'in dollars', s, flags=re.I)
    s = re.sub(r'\s+', ' ', s).strip()
    return s


def cat_sort_key(dc, who_rank):
    """Natural order for categories: by producer group, then labels.json order (or numeric fallback)."""
    order = LBL.entry('category', dc).get('order')
    if isinstance(order, int):
        return (who_rank, 0, order, 0, dc)
    if dc == 'NOT SPECIFIED':
        return (who_rank, -1, 0, 0, dc)
    inner = dc.split(': (', 1)[-1]
    nums = [float(x.replace(',', '')) for x in re.findall(r'\d[\d,]*\.?\d*', inner)]
    lead = -1.0 if re.search(r'LESS THAN|\bLT\b|UNDER', inner) else (nums[0] if nums else 1e18)
    second = nums[1] if len(nums) > 1 else (1e18 if 'OR MORE' in inner else 0)
    return (who_rank, 1, lead, second, dc)


# ---- labels (data/labels.json, written by the census-labels agent; reloaded when it changes) -------------
class Labels:
    def __init__(self):
        self.mtime, self.d, self.lock = None, {}, threading.Lock()

    def get(self):
        try:
            m = LABELS.stat().st_mtime
        except FileNotFoundError:
            return {}
        if m != self.mtime:
            with self.lock:
                if m != self.mtime:
                    try:
                        self.d = json.loads(LABELS.read_text())
                        log('labels loaded', {k: len(v) for k, v in self.d.items() if isinstance(v, dict)})
                    except Exception as e:  # a half-written file: keep the old labels
                        log('labels.json not readable yet:', e)
                    self.mtime = m
        return self.d

    def of(self, section, raw, default=None):
        e = self.get().get(section, {}).get(raw)
        if isinstance(e, dict) and e.get('label'):
            return e['label']
        return default if default is not None else raw

    def entry(self, section, raw):
        e = self.get().get(section, {}).get(raw)
        return e if isinstance(e, dict) else {}


LBL = Labels()


# ---- data ------------------------------------------------------------------------------------------------
class Data:
    """The catalogs in memory, plus lookup tables. Swapped as a whole when the build writes new files."""

    def __init__(self):
        t0 = time.time()
        con = duckdb.connect()
        con.execute("SET threads TO 8")
        f = lambda n: f"'{P}/catalog_{n}.parquet'"
        con.execute(f"""CREATE TABLE units AS
            SELECT row_number() OVER (ORDER BY series_id, who)::INTEGER AS uid, series_id, who, sector, grp, commodity,
              "class", stat, unit, stat || '|' || unit AS measure, short_desc, domain AS breakdown, ncat, cats, years, levels,
              nrows, nvalues,
              lower(short_desc || ' ' || domain || ' ' || grp || ' ' || who) AS search
            FROM {f('series')}""")
        con.execute(f"""CREATE TABLE geo AS SELECT u.uid, g.level, g.state, g.year::SMALLINT AS year, g.nrows
            FROM {f('geo')} g JOIN units u USING (series_id, who)""")
        con.execute(f"""CREATE TABLE cty AS SELECT u.uid, c.state, c.county_fips, c.county, c.year::SMALLINT AS year
            FROM {f('county')} c JOIN units u USING (series_id, who)""")
        self.con = con
        q = lambda s, *a: con.execute(s, list(a)).fetchall()
        self.states = {a: (n, fips) for a, n, fips in q(
            f"SELECT DISTINCT state, state_name, state_fips FROM '{CENSUS}' WHERE level = 'STATE'")}
        self.counties = {fips: (st, name) for fips, st, name in q('SELECT county_fips, any_value(state), any_value(county) FROM cty GROUP BY 1')}
        self.series = {r[0]: r for r in q("""SELECT series_id, any_value(short_desc), any_value(breakdown), any_value(unit),
            any_value(commodity), any_value(measure), any_value(grp), any_value(stat) FROM units GROUP BY 1""")}
        self.rows = q(f"SELECT count(*) FROM '{CENSUS}'")[0][0]
        self.built_at = time.strftime('%Y-%m-%dT%H:%M:%S%z', time.localtime(CENSUS.stat().st_mtime))
        # unfiltered counts for suggestions
        self.count = {d: dict(q(f'SELECT {c}, count(DISTINCT series_id) FROM units GROUP BY 1')) for d, c in STATIC.items() if d != 'series'}
        self.count['state'] = dict(q("SELECT g.state, count(DISTINCT u.series_id) FROM geo g JOIN units u USING (uid) WHERE g.state <> '' GROUP BY 1"))
        self.count['county'] = dict(q('SELECT c.county_fips, count(DISTINCT u.series_id) FROM cty c JOIN units u USING (uid) GROUP BY 1'))
        self.count['year'] = {str(y): n for y, n in q('SELECT g.year, count(DISTINCT u.series_id) FROM geo g JOIN units u USING (uid) GROUP BY 1')}
        self.topic_of = dict(q('SELECT commodity, any_value(grp) FROM units GROUP BY 1'))
        self.who_of = dict(q('SELECT series_id, any_value(who) FROM units GROUP BY 1'))
        self.mtimes = Data.stamp()
        # groups, keeping only members that exist; a group needs at least two members to be worth offering
        measures = list(self.count['measure'])
        kinds = [(k, [m for m in measures if test(m.split('|')[0])]) for k, test in MEASURE_KINDS]
        raw = {'who': WHO_GROUPS, 'state': REGIONS, 'measure': kinds}
        have = {'who': set(self.count['who']), 'state': set(self.states), 'measure': set(measures)}
        self.groups = {d: {g: [m for m in ms if m in have[d]] for g, ms in gs} for d, gs in raw.items()}
        self.groups = {d: {g: ms for g, ms in gs.items() if len(ms) >= 2} for d, gs in self.groups.items()}
        self.group_of = {d: {m: g for g, ms in gs.items() for m in ms} for d, gs in self.groups.items()}
        # families: series whose names differ only in the producer group (one per race, sex, age...)
        fams = {}
        for sid, sd, dom, *_ in self.series.values():
            k = family_key(sd)
            if k:
                fams.setdefault((k, dom), []).append(sid)
        self.fam_of, self.fam = {}, {}
        for (k, dom), sids in fams.items():
            if len(sids) > 1:
                fid = 'f' + hashlib.md5(f'{k}|{dom}'.encode()).hexdigest()[:11]
                self.fam[fid] = {'key': k, 'domain': dom, 'series': sids}
                for sid in sids:
                    self.fam_of[sid] = fid
        con.execute('CREATE TABLE famap (series_id VARCHAR, fam VARCHAR)')
        con.executemany('INSERT INTO famap VALUES (?, ?)', list(self.fam_of.items()))
        con.execute('ALTER TABLE units ADD COLUMN fam VARCHAR')
        con.execute('UPDATE units SET fam = COALESCE((SELECT f.fam FROM famap f WHERE f.series_id = units.series_id), series_id)')
        # include plain-English labels in units.search so "Find in statistic" matches plain words too
        search_rows = []
        for uid, grp, com, meas, brk, who, sd in q('SELECT uid, grp, commodity, measure, breakdown, who, short_desc FROM units'):
            parts = [
                sd, brk, grp, who,
                LBL.of('topic', grp), LBL.of('commodity', com),
                LBL.entry('measure', meas).get('label') or '',
                '' if brk == 'TOTAL' else LBL.of('breakdown', brk, ''),
                LBL.of('who', who),
                plain_nass_text(sd),
            ]
            search_rows.append((' '.join(p for p in parts if p).lower(), uid))
        con.execute('CREATE TEMP TABLE smap (s VARCHAR, uid INTEGER)')
        con.executemany('INSERT INTO smap VALUES (?, ?)', search_rows)
        con.execute('UPDATE units SET search = smap.s FROM smap WHERE units.uid = smap.uid')
        con.execute('DROP TABLE smap')
        self.index = Suggester(self)
        log(f'data loaded in {time.time() - t0:.1f}s:', {t: q(f'SELECT count(*) FROM {t}')[0][0] for t in ('units', 'geo', 'cty')},
            'census rows', self.rows)

    @staticmethod
    def stamp():
        return tuple((P / n).stat().st_mtime for n in ('census.parquet', 'catalog_series.parquet', 'catalog_geo.parquet', 'catalog_county.parquet'))


_data, _data_lock = None, threading.Lock()


def data():
    """Current data; reloads (in this request) when scripts/build.py has written new files."""
    global _data
    try:
        changed = _data is None or Data.stamp() != _data.mtimes
    except FileNotFoundError:
        changed = False
    if changed:
        with _data_lock:
            if _data is None or Data.stamp() != _data.mtimes:
                try:
                    _data = Data()
                except Exception:
                    if _data is None:
                        raise
                    log('reload failed, keeping the loaded data\n' + traceback.format_exc())
    return _data


def run(con, sql, params=(), timeout=QUERY_TIMEOUT):
    """One query on its own cursor, interrupted after `timeout` seconds (-> 504)."""
    cur = con.cursor()
    timer = threading.Timer(timeout, cur.interrupt)
    timer.start()
    try:
        return cur.execute(sql, list(params)).fetchall()
    except duckdb.InterruptException:
        raise ApiError('timeout', f'The query took longer than {timeout:g} seconds.',
                       'Narrow the picks: choose a state, fewer years, or one statistic.')
    finally:
        timer.cancel()
        cur.close()


# ---- request parsing -------------------------------------------------------------------------------------
def parse(endpoint, qs):
    """Validated filters: {dim: [values]} plus extras. Unknown values are kept (they match nothing)."""
    raw = urllib.parse.parse_qs(qs, keep_blank_values=True)
    allowed = ALLOWED[endpoint]
    for k in raw:
        if k not in allowed:
            raise ApiError('bad_param', f'"{k}" is not a parameter of /api/{endpoint}.',
                           'Accepted: ' + ', '.join(sorted(allowed)) + '.' if allowed else 'This endpoint takes no parameters.', k)
    f = {k: [v.strip() for v in vs if v.strip()] for k, vs in raw.items()}
    for y in f.get('year', []):
        if not re.fullmatch(r'\d{4}', y):
            raise ApiError('bad_param', f'"{y}" is not a year.', 'Use a census year: ' + ', '.join(map(str, CENSUS_YEARS)) + '.', 'year')
    f['level'] = [v.lower() for v in f.get('level', [])]
    for v in f['level']:
        if v not in LEVELS:
            raise ApiError('bad_param', f'"{v}" is not a geography level.', 'Use national, state or county.', 'level')
    f['state'] = [v if v.startswith(GROUP_PREFIX) else v.upper() for v in f.get('state', [])]
    for v in f['state']:
        if not v.startswith(GROUP_PREFIX) and not re.fullmatch(r'[A-Z]{2}', v):
            raise ApiError('bad_param', f'"{v}" is not a state code.', 'Use the two-letter postal code, for example CA.', 'state')
    for v in f.get('county', []):
        if not re.fullmatch(r'\d{5}', v):
            raise ApiError('bad_param', f'"{v}" is not a county FIPS code.', 'Use the 5-digit code, for example 06019 for Fresno County, California.', 'county')
    for k, lo, hi, default in (('limit', 1, MAX_LIMIT, 50), ('offset', 0, 10**7, 0)):
        if k in allowed:
            v = (f.get(k) or [str(default)])[-1]
            if not re.fullmatch(r'\d+', v) or not lo <= int(v) <= hi:
                raise ApiError('bad_param', f'"{k}" must be a whole number from {lo} to {hi}.', None, k)
            f[k] = int(v)
    q = ' '.join(f.get('q', []))
    if len(q) > MAX_Q:
        raise ApiError('bad_param', f'The search text is {len(q)} characters long; the limit is {MAX_Q}.', 'Use fewer words.', 'q')
    f['q'] = q
    # group values stand for their members; unknown groups are kept as they are (they match nothing)
    D = data()
    f['_groups'] = {}
    for d in GROUPED:
        vs = f.get(d) or []
        if any(group_name(v) for v in vs):
            out = []
            for v in vs:
                g = group_name(v)
                if g and g in D.groups[d]:
                    f['_groups'].setdefault(d, []).append(g)
                    out += D.groups[d][g]
                else:
                    out.append(v)
            f[d] = list(dict.fromkeys(out))
    for k, ok in (('rows', ('place', 'year', 'category')), ('cols', ('none', 'year', 'category'))):
        if k in allowed:
            v = (f.get(k) or [None])[-1]
            if v is not None and v not in ok:
                raise ApiError('bad_param', f'"{v}" is not a choice for {k}.', 'Use ' + ', '.join(ok) + '.', k)
            f[k] = v
    return f


STOP = set('a an and the of in on for by with to from at all data total number farms farm census us usa agriculture ag'.split())
SERIES_STOP = set('a an and the of in on for by with to from'.split())


def q_terms(q, stop=STOP):
    return [stem(w) for w in words(q) if w not in stop and len(w) > 1]


class Where:
    """SQL pieces for the filters, over units u, geo g, cty c."""

    def __init__(self, f):
        self.f = f

    def units(self, skip=None):
        skips = skip if isinstance(skip, (set, frozenset)) else {skip}
        parts, ps = [], []
        for d, col in STATIC.items():
            vs = self.f.get(d)
            if d not in skips and vs:
                if d == 'series':  # a statistic, or a set of sibling statistics (one per producer group)
                    qs = ','.join('?' * len(vs))
                    parts.append(f"(u.series_id IN ({qs}) OR u.fam IN ({qs}))")
                    ps += vs + vs
                    continue
                parts.append(f"u.{col} IN ({','.join('?' * len(vs))})")
                ps += vs
        if 'q' not in skips:
            for t in q_terms(self.f.get('q'), SERIES_STOP):
                parts.append('u.search LIKE ?')
                ps.append(f'%{t}%')
        return parts, ps

    def geo(self, skip=None, alias='g'):
        parts, ps = [], []
        for d in GEO:
            vs = self.f.get(d)
            if d != skip and vs:
                parts.append(f"{alias}.{d} IN ({','.join('?' * len(vs))})")
                ps += [int(v) for v in vs] if d == 'year' else vs
        return parts, ps

    def county(self, skip_year=False):
        vs = self.f.get('county')
        if not vs:
            return [], []
        parts = [f"c.county_fips IN ({','.join('?' * len(vs))})"]
        ps = list(vs)
        if self.f.get('year') and not skip_year:
            parts.append(f"c.year IN ({','.join('?' * len(self.f['year']))})")
            ps += [int(y) for y in self.f['year']]
        if self.f.get('level') and 'county' not in self.f['level']:
            parts.append('false')
        return parts, ps

    def all_units(self, skip=None):
        """WHERE clause (over u) for units matching every filter except `skip` (a dim or a set of dims)."""
        skips = skip if isinstance(skip, (set, frozenset)) else {skip}
        parts, ps = self.units(skips)
        gp, gps = self.geo(next(iter(skips & set(GEO)), None))
        if gp:
            parts.append(f"u.uid IN (SELECT g.uid FROM geo g WHERE {' AND '.join(gp)})")
            ps += gps
        cp, cps = self.county(skip_year=('year' in skips))
        if cp and 'county' not in skips:
            parts.append(f"u.uid IN (SELECT c.uid FROM cty c WHERE {' AND '.join(cp)})")
            ps += cps
        return (' AND '.join(parts) or 'true'), ps


# ---- endpoints -------------------------------------------------------------------------------------------
POOL = ThreadPoolExecutor(max_workers=12)


def label_of(dim, v, D):
    if group_name(v):
        return group_name(v)
    if dim == 'topic':
        return LBL.of('topic', v)
    if dim == 'commodity':
        return LBL.of('commodity', v)
    if dim == 'measure':
        e = LBL.entry('measure', v)
        return e.get('label') or v.replace('|', ', ')
    if dim == 'who':
        return LBL.of('who', v)
    if dim == 'breakdown':
        return LBL.of('breakdown', v, 'TOTAL (no breakdown)' if v == 'TOTAL' else v)
    if dim == 'level':
        return v.capitalize()
    if dim == 'state':
        return title_place(D.states.get(v, (v,))[0])
    if dim == 'county':
        return title_place(D.counties.get(v, (None, v))[1])
    return str(v)


def who_rank(v):
    e = LBL.entry('who', v)
    if isinstance(e.get('order'), (int, float)):
        return e['order']
    return WHO_ORDER.index(v) if v in WHO_ORDER else len(WHO_ORDER)


SKIP_ALSO = {}  # each column narrows by every other pick (the cascade); a dim can name others to ignore


def facets(f):
    D = data()
    W = Where(f)
    jobs = {}
    for d in FACET_DIMS:
        if d in STATIC:
            w, ps = W.all_units(skip={d} | SKIP_ALSO.get(d, set()))
            jobs[d] = (f'SELECT u.{STATIC[d]}, count(DISTINCT u.series_id) FROM units u WHERE {w} GROUP BY 1', ps)
        else:
            up, ups = W.units()
            gp, gps = W.geo(skip=d)
            cp, cps = W.county(skip_year=(d == 'year')) if d != 'state' else ([], [])
            parts = up + gp + ([f"u.uid IN (SELECT c.uid FROM cty c WHERE {' AND '.join(cp)})"] if cp else [])
            if d == 'state':
                parts.append("g.state <> ''")
            jobs[d] = (f"SELECT g.{d}, count(DISTINCT u.series_id) FROM geo g JOIN units u USING (uid) "
                       f"WHERE {' AND '.join(parts) or 'true'} GROUP BY 1", ups + gps + cps)
    if f.get('state'):
        up, ups = W.units()
        parts = up + [f"c.state IN ({','.join('?' * len(f['state']))})"]
        ps = ups + f['state']
        if f.get('year'):
            parts.append(f"c.year IN ({','.join('?' * len(f['year']))})")
            ps += [int(y) for y in f['year']]
        if f.get('level') and 'county' not in f['level']:
            parts.append('false')
        jobs['county'] = (f"SELECT c.county_fips, count(DISTINCT u.series_id) FROM cty c JOIN units u USING (uid) "
                          f"WHERE {' AND '.join(parts)} GROUP BY 1", ps)
    w, ps = W.all_units()
    jobs['_total'] = (f'SELECT count(DISTINCT u.fam) FROM units u WHERE {w}', ps)
    # a group's count is the statistics matching ANY member (not a sum of member counts)
    for d in GROUPED:
        gs = D.groups.get(d) or {}
        if not gs or d not in jobs:
            continue
        sql, ps = jobs[d]
        col = f'u.{STATIC[d]}' if d in STATIC else f'g.{d}'
        whens = ' '.join(f"WHEN {col} IN ({','.join('?' * len(ms))}) THEN ?" for ms in gs.values())
        gps = [x for g, ms in gs.items() for x in (*ms, g)]
        head, _, rest = sql.partition(' FROM ')
        rest = rest.rsplit(' GROUP BY 1', 1)[0]
        jobs[d + '#g'] = (f"SELECT CASE {whens} END AS grp_, count(DISTINCT u.series_id) FROM {rest} GROUP BY 1", gps + ps)
    futs = {d: POOL.submit(run, D.con, sql, ps) for d, (sql, ps) in jobs.items()}
    res = {d: fu.result() for d, fu in futs.items()}
    out = {}
    for d, rows in res.items():
        if d == '_total' or d.endswith('#g'):
            continue
        items = []
        for v, n in rows:
            if not n:
                continue
            sv = str(v)
            it = {'value': sv, 'label': label_of(d, sv if d != 'year' else v, D), 'count': n}
            if d in ('topic', 'commodity', 'measure', 'who', 'breakdown'):
                e = LBL.entry(d, sv)
                if e.get('help'):
                    it['help'] = e['help']
                if e.get('source'):
                    it['source'] = e['source']
            items.append(it)
        if d == 'commodity':
            for it in items:
                it['topic'] = D.topic_of.get(it['value'])
        elif d == 'county':
            for it in items:
                it['state'] = D.counties.get(it['value'], (None,))[0]
        if d == 'year':
            items.sort(key=lambda x: -int(x['value']))
        elif d == 'who':
            items.sort(key=lambda x: (who_rank(x['value']), x['label']))
        elif d == 'level':
            items.sort(key=lambda x: LEVELS.index(x['value']))
        else:
            items.sort(key=lambda x: (-x['count'], x['label']))
        out[d] = items
    # groups go where their first member is; members carry the group they belong to
    for d in GROUPED:
        if d not in out or d + '#g' not in res:
            continue
        gcount = {g: n for g, n in res[d + '#g'] if g}
        present = {i['value'] for i in out[d]}
        items, placed = [], set()
        for it in out[d]:
            g = D.group_of[d].get(it['value'])
            if g and g in gcount:
                members = [m for m in D.groups[d][g] if m in present]
                if len(members) >= 2:
                    if g not in placed:
                        placed.add(g)
                        items.append({'value': GROUP_PREFIX + g, 'label': g, 'count': gcount[g], 'kind': 'group',
                                      'members': members, 'help': f'All {len(members)} together, side by side. Never added up.'})
                    it = {**it, 'group': GROUP_PREFIX + g}
            items.append(it)
        out[d] = items
    return {'series': res['_total'][0][0], 'facets': out}


def series_label(sid, D, who=None):
    s = D.series.get(sid)
    if not s:
        return sid
    short_desc, breakdown, commodity = s[1], s[2], s[4]
    lab = LBL.entry('commodity', commodity).get('label')
    if lab and short_desc.startswith(commodity):
        text = lab + plain_nass_text(short_desc[len(commodity):]).lower()
    else:
        text = plain_nass_text(short_desc)
        text = text[:1].upper() + text[1:].lower() if text else short_desc
    if breakdown != 'TOTAL':
        text += ', by ' + lower_first(label_of('breakdown', breakdown, D))
    return text


def family_label(fid, whos, D):
    """'PRODUCERS, * - NUMBER OF PRODUCERS' with Asian, White... -> 'Producers - number of producers, by race'."""
    fm = D.fam[fid]
    s0 = D.series[fm['series'][0]]
    commodity = s0[4]
    text = fm['key'].replace(', *', '').replace('*, ', '').replace('*', '')
    lab = LBL.entry('commodity', commodity).get('label')
    if lab and text.startswith(commodity):
        text = lab + plain_nass_text(text[len(commodity):]).lower()
    else:
        text = plain_nass_text(text)
        text = text[:1].upper() + text[1:].lower() if text else text
    groups = {D.group_of['who'].get(w) for w in (whos or [])}
    by = next(iter(groups)).lower() if len(groups) == 1 and None not in groups else 'producer group'
    text += f', by {by}'
    if fm['domain'] != 'TOTAL':
        text += ' and ' + lower_first(label_of('breakdown', fm['domain'], D))
    return text


def series_list(f):
    D = data()
    W = Where(f)
    w, ps = W.all_units()
    gp, gps = W.geo(skip='year')
    gp = [p for p in gp if not p.startswith('g.level')]  # years and levels shown for the picked places
    gps = [v for v in gps if v not in f.get('level', [])] if f.get('level') else gps
    geo_w = ' AND '.join(['g.uid = u.uid'] + gp)
    terms = q_terms(f.get('q'), SERIES_STOP)
    score = ' + '.join(['(CASE WHEN lower(u.commodity) LIKE ? THEN 2 ELSE 0 END)'] * len(terms)) or '0'
    # Page first, then years and levels for that page only: doing them for every match took over 10 s.
    sql = f"""
      WITH m AS (SELECT u.* FROM units u WHERE {w}),
      s AS (SELECT CASE WHEN count(DISTINCT series_id) = 1 THEN any_value(series_id) ELSE any_value(fam) END AS series_id,
              sum(ncat) AS ncat, sum(nvalues) AS nvalues, max({score}) AS score,
              bool_or(breakdown = 'TOTAL') AS is_total, bool_or(who = 'All producers') AS all_prod, list(uid) AS uids,
              list(DISTINCT who) AS whos, min(length(short_desc)) AS namelen
            FROM m u GROUP BY fam),
      page AS (SELECT s.*, count(*) OVER () AS total,
                 row_number() OVER (ORDER BY s.score DESC, s.is_total DESC, s.all_prod DESC, s.namelen, s.nvalues DESC, s.series_id) AS ord  -- shortest name = the plain table
               FROM s ORDER BY ord LIMIT ? OFFSET ?)
      SELECT p.series_id, any_value(p.ncat), any_value(p.total), any_value(p.whos),
        list(DISTINCT g.year ORDER BY g.year DESC) FILTER (WHERE g.year IS NOT NULL),
        list(DISTINCT g.level) FILTER (WHERE g.level IS NOT NULL)
      FROM page p, unnest(p.uids) AS x(uid)
      LEFT JOIN geo g ON g.uid = x.uid {('AND ' + ' AND '.join(gp)) if gp else ''}
      GROUP BY p.series_id, p.ord ORDER BY p.ord"""
    params = ps + [f'{t}%' for t in terms] + [f['limit'], f['offset']] + gps
    rows = run(D.con, sql, params)
    total = rows[0][2] if rows else run(D.con, f'SELECT count(DISTINCT u.fam) FROM units u WHERE {w}', ps)[0][0]
    items = []
    for sid, ncat, _, whos, years, levels in rows:
        if sid in D.fam:
            fm = D.fam[sid]
            s0 = D.series[fm['series'][0]]
            items.append({'id': sid, 'label': family_label(sid, whos, D), 'nass': {'short_desc': fm['key'], 'domain': fm['domain']},
                          'unit': LBL.entry('measure', s0[5]).get('unit') or s0[3], 'years': years or [],
                          'levels': sorted(levels or [], key=LEVELS.index), 'categories': int(ncat),
                          'members': [label_of('who', w, D) for w in sorted(whos, key=who_rank)]})
            continue
        s = D.series[sid]
        items.append({'id': sid, 'label': series_label(sid, D), 'nass': {'short_desc': s[1], 'domain': s[2]},
                      'unit': LBL.entry('measure', s[5]).get('unit') or s[3], 'years': years or [],
                      'levels': sorted(levels or [], key=LEVELS.index), 'categories': int(ncat)})
    return {'total': total, 'items': items}


# ---- table / csv -----------------------------------------------------------------------------------------
def table_rows(f):
    """The published numbers for one series under the filters: list of dicts, plus the series tuple."""
    D = data()
    sids = f.get('series', [])
    if len(sids) != 1:
        raise ApiError('bad_param', 'Pick exactly one statistic for a table.' if sids else 'No statistic picked.',
                       'Pass one series id from /api/series.', 'series')
    sid = sids[0]
    fam = D.fam.get(sid)
    if fam:
        members = [m for m in fam['series'] if not f.get('who') or D.who_of.get(m) in f['who']]
        if not members:
            raise ApiError('not_found', 'None of the picked producer groups has this statistic.', 'Pick another group.', 'who')
    if not fam and sid not in D.series:
        raise ApiError('unknown_series', f'There is no statistic with id "{sid}".',
                       'The data may have been rebuilt; search for the statistic again.', 'series')
    if fam:
        parts, ps = [f"series_id IN ({','.join('?' * len(members))})"], list(members)
    else:
        parts, ps = ['series_id = ?'], [sid]
    for d, col in (('level', 'lower(level)'), ('state', 'state'), ('county', 'county_fips'), ('who', 'who'), ('category', 'domaincat')):
        vs = f.get(d)
        if vs:
            parts.append(f"{col} IN ({','.join('?' * len(vs))})")
            ps += vs
    if f.get('year'):
        parts.append(f"year IN ({','.join('?' * len(f['year']))})")
        ps += [int(y) for y in f['year']]
    sql = f"""SELECT lower(level), state, state_name, state_fips, county, county_fips, year, domaincat, who, value, code, cv,
                sector, commodity, short_desc, domain
              FROM '{CENSUS}' WHERE {' AND '.join(parts)} LIMIT {MAX_CELLS + 1}"""
    rows = run(D.con, sql, ps)
    if len(rows) > MAX_CELLS:
        raise ApiError('too_large', f'This selection has more than {MAX_CELLS:,} numbers.',
                       'Pick a state, fewer years, or fewer categories.')
    keys = ('level', 'state', 'state_name', 'state_fips', 'county', 'county_fips', 'year', 'domaincat', 'who', 'value', 'code', 'cv',
            'sector', 'commodity', 'short_desc', 'domain')
    recs = [dict(zip(keys, r)) for r in rows]
    if fam:
        # one category per producer group (and per breakdown category when there is one)
        s0 = D.series[fam['series'][0]]
        for r in recs:
            r['_catlabel'] = label_of('who', r['who'], D) + ('' if r['domaincat'] == 'NOT SPECIFIED' else ', ' + cat_label(r['domaincat'], fam['domain']))
            r['domaincat'] = r['who'] + ('' if r['domaincat'] == 'NOT SPECIFIED' else ' | ' + r['domaincat'])
        return recs, (sid, fam['key'], fam['domain'], s0[3], s0[4], s0[5], s0[6], s0[7]), D
    return recs, D.series[sid], D


def place_of(r):
    if r['level'] == 'national':
        return ('0', 'US'), {'key': 'US', 'label': 'United States', 'kind': 'national', 'fips': None, 'state': 'US'}
    if r['level'] == 'state':
        return ('1', title_place(r['state_name'])), {'key': r['state'], 'label': title_place(r['state_name']), 'kind': 'state',
                                                     'fips': r['state_fips'], 'state': r['state']}
    other = (r['county_fips'] or '').endswith('998')  # NASS's "other (combined) counties" line: not a real FIPS
    name = title_place(r['county'])
    return ('2', title_place(r['state_name']), '1' if other else '0', name), {
        'key': r['county_fips'], 'label': name, 'kind': 'county', 'fips': None if other else r['county_fips'], 'state': r['state']}


def cat_label(dc, domain):
    lab = LBL.entry('category', dc).get('label')
    if lab:
        return lab
    if dc == 'NOT SPECIFIED':
        return 'Total'
    return dc[len(domain) + 2:] if dc.startswith(domain + ': ') else dc


def table(f):
    recs, s, D = table_rows(f)
    sid, short_desc, domain, unit = s[0], s[1], s[2], s[3]
    is_fam = sid in D.fam
    famlab = {r['domaincat']: r['_catlabel'] for r in recs if '_catlabel' in r}
    cat_label_ = (lambda c, dom: famlab.get(c) or c) if is_fam else cat_label
    rows_by = f.get('rows') or 'place'
    cols_by = f.get('cols') or 'none'
    if rows_by == cols_by:
        raise ApiError('bad_param', 'Rows and columns cannot both be ' + rows_by + '.', 'Pick a different layout for one of them.', 'cols')
    places, years, cats = {}, set(), {}
    for r in recs:
        k, p = place_of(r)
        places[p['key']] = (k, p)
        years.add(r['year'])
        cats[r['domaincat']] = r['who']
    axes = {'place': sorted(places, key=lambda k: places[k][0]), 'year': sorted(years),
            'category': sorted(cats, key=lambda c: cat_sort_key(c, who_rank(cats[c])))}
    # dims on neither axis but with several values become part of the row, so no number is dropped
    extra = [d for d in ('place', 'year', 'category') if d not in (rows_by, cols_by) and len(axes[d]) > 1]
    if cols_by == 'none':
        col_keys = ['_']
        cols = [{'key': 'value', 'label': LBL.entry('measure', s[5]).get('label') or unit}]
    else:
        col_keys = axes[cols_by]
        cols = [{'key': str(c), 'label': (str(c) if cols_by == 'year' else cat_label_(c, domain))} for c in col_keys]
    row_keys = [(a,) for a in axes[rows_by]]
    for d in extra:
        row_keys = [rk + (b,) for rk in row_keys for b in axes[d]]
    if len(row_keys) * len(col_keys) > MAX_CELLS:
        raise ApiError('too_large', f'This table would have {len(row_keys) * len(col_keys):,} cells; the limit is {MAX_CELLS:,}.',
                       'Pick a state, fewer years, or fewer categories.')

    def key_of(r, d):
        return place_of(r)[1]['key'] if d == 'place' else r['year'] if d == 'year' else r['domaincat']

    def describe(d, v):
        if d == 'place':
            return dict(places[v][1])
        if d == 'year':
            return {'key': str(v), 'label': str(v), 'kind': 'year'}
        return {'key': v, 'label': cat_label_(v, domain), 'kind': 'category', 'who': cats[v]}

    cell_at = {}
    for r in recs:
        rk = (key_of(r, rows_by),) + tuple(key_of(r, d) for d in extra)
        ck = '_' if cols_by == 'none' else key_of(r, cols_by)
        cell_at[(rk, ck)] = {'value': r['value'], 'code': r['code'], 'cv': r['cv']}
    present = {rk for rk, _ in cell_at}
    row_keys = [rk for rk in row_keys if rk in present]  # combinations NASS never published are left out
    empty = {'value': None, 'code': None, 'cv': None}
    out_rows = []
    for rk in row_keys:
        row = describe(rows_by, rk[0])
        if extra:
            subs = [describe(d, v) for d, v in zip(extra, rk[1:])]
            row['key'] = '|'.join(str(x) for x in rk)
            row['label'] = ', '.join([row['label']] + [x['label'] for x in subs])
            row['sub'] = subs
        out_rows.append(row)
    cells = [[cell_at.get((rk, ck), empty) for ck in col_keys] for rk in row_keys]

    notes = []
    codes = sorted({r['code'] for r in recs if r['code']})
    code_map = {}
    for c in codes:
        e = LBL.entry('code', c)
        hlp = e.get('help') or CODE_HELP.get(c, 'A NASS code; see the census appendix.')
        code_map[c] = {'label': e.get('label') or c, 'help': hlp, **({'source': e['source']} if e.get('source') else {})}
        notes.append(f'{c}: {hlp}')
    if any(r['cv'] is not None for r in recs):
        notes.append('CV is the coefficient of variation, in percent: a measure of how precise an estimate is.')
    if extra:
        notes.append('Rows also split by ' + ' and '.join(extra) + ' because more than one was picked.')
    if not recs:
        notes.append('NASS published no numbers for this statistic with these picks.')
    if sid in data().fam:
        notes.append('Each producer group is its own NASS statistic, shown side by side. They are not added up: '
                     'a producer can be in more than one group, and some numbers are withheld.')

    # Collect cited NASS Appendix B / Glossary definitions for the active series
    definitions, seen_def = [], set()
    for sec, val in (('topic', s[6]), ('commodity', s[4]), ('measure', s[5]), ('breakdown', domain)):
        e = LBL.entry(sec, val)
        if e.get('help') and e['help'] not in seen_def:
            seen_def.add(e['help'])
            definitions.append({'term': e.get('label') or val, 'help': e['help'], 'source': e.get('source')})
    for wv in sorted(set(cats.values()), key=who_rank):
        e = LBL.entry('who', wv)
        if e.get('help') and e['help'] not in seen_def:
            seen_def.add(e['help'])
            definitions.append({'term': e.get('label') or wv, 'help': e['help'], 'source': e.get('source')})

    total, total_label = (None, None) if is_fam else total_row(f, recs, rows_by, cols_by, col_keys, extra, s, D)
    years_s = sorted(years)
    where = summarize_places(f, places)
    title = (family_label(sid, list(cats.values()), D) if is_fam else series_label(sid, D)) + (f', {where}' if where else '') + (f", {', '.join(map(str, years_s))}" if years_s else '')
    nass = {'short_desc': short_desc, 'domain': domain}
    if is_fam:
        nass['short_descs'] = sorted({r['short_desc'] for r in recs})
    out = {'id': sid, 'title': title, 'nass': nass, 'unit': unit,
           'rows': out_rows, 'cols': cols, 'cells': cells, 'codes': code_map, 'definitions': definitions,
           'quickstats_url': None if is_fam else quickstats_url(f, s, D), 'notes': notes}
    if total:
        out['total'], out['total_label'] = total, total_label
    return out


def summarize_places(f, places):
    kinds = {p[1]['kind'] for p in places.values()}
    if f.get('county') and len(f['county']) == 1 and len(places) == 1:
        p = next(iter(places.values()))[1]
        return f"{p['label']}, {title_place(data().states.get(p['state'], (p['state'],))[0])}"
    if 'county' in kinds and f.get('state') and len(f['state']) == 1:
        return title_place(data().states.get(f['state'][0], (f['state'][0],))[0]) + ' counties'
    if kinds == {'state'} and len(places) == 1:
        return next(iter(places.values()))[1]['label']
    if kinds == {'national'}:
        return 'United States'
    return {'state': 'by state', 'county': 'by county'}.get(next(iter(kinds)), '') if len(kinds) == 1 else ''


def total_row(f, recs, rows_by, cols_by, col_keys, extra, s, D):
    """The published number one level up: the nation for states, the state for its counties, or the
    statistic's own total (no breakdown) for categories. Never a sum: withheld numbers would make sums wrong."""
    if extra or not recs:
        return None, None
    if rows_by == 'place':
        levels = {r['level'] for r in recs}
        states = {r['state'] for r in recs}
        if levels == {'state'}:
            parent, pf, label = 'NATIONAL', None, 'United States'
        elif levels == {'county'} and len(states) == 1:
            st = next(iter(states))
            parent, pf, label = 'STATE', st, title_place(D.states.get(st, (st,))[0])
        else:
            return None, None
        parts, ps = ['series_id = ?', 'level = ?'], [s[0], parent]
        if pf:
            parts.append('state = ?')
            ps.append(pf)
        for d, col in (('who', 'who'), ('category', 'domaincat')):
            if f.get(d):
                parts.append(f"{col} IN ({','.join('?' * len(f[d]))})")
                ps += f[d]
        if f.get('year'):
            parts.append(f"year IN ({','.join('?' * len(f['year']))})")
            ps += [int(y) for y in f['year']]
        got = run(D.con, f"SELECT year, domaincat, value, code, cv FROM '{CENSUS}' WHERE {' AND '.join(parts)}", ps)
        at = {(y if cols_by == 'year' else dc if cols_by == 'category' else '_'): {'value': v, 'code': c, 'cv': cv} for y, dc, v, c, cv in got}
        if len({(y, dc) for y, dc, *_ in got}) != len(at):  # more than one number per column: no single total
            return None, None
        return [at.get(k, {'value': None, 'code': None, 'cv': None}) for k in col_keys], label
    if rows_by == 'category' and s[2] != 'TOTAL':
        tid = hashlib.md5(f'{s[1]}|TOTAL'.encode()).hexdigest()[:12]
        if tid not in D.series:
            return None, None
        places = {(r['level'], r['state'], r['county_fips']) for r in recs}
        if len(places) != 1:
            return None, None
        lv, st, cf = next(iter(places))
        parts, ps = ['series_id = ?', 'lower(level) = ?'], [tid, lv]
        if lv != 'national':
            parts.append('state = ?')
            ps.append(st)
        if cf:
            parts.append('county_fips = ?')
            ps.append(cf)
        got = run(D.con, f"SELECT year, value, code, cv FROM '{CENSUS}' WHERE {' AND '.join(parts)}", ps)
        at = {(y if cols_by == 'year' else '_'): {'value': v, 'code': c, 'cv': cv} for y, v, c, cv in got}
        if cols_by == 'none' and len(got) != 1:
            return None, None
        return [at.get(k, {'value': None, 'code': None, 'cv': None}) for k in col_keys], 'Total, all categories'
    return None, None


def fmt_value(v):
    if v is None:
        return ''
    return f'{v:,.0f}' if float(v).is_integer() else f'{v:,}'


def csv_text(f):
    """Long format, one published number per line, with Quick Stats' own column names and text."""
    recs, s, D = table_rows(f)
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator='\r\n')
    w.writerow(['Program', 'Year', 'Geo Level', 'State', 'State ANSI', 'County', 'County ANSI', 'Commodity', 'Data Item',
                'Domain', 'Domain Category', 'Producer group', 'Value', 'CV (%)'])
    order = sorted(recs, key=lambda r: (place_of(r)[0], r['year'], cat_sort_key(r['domaincat'], who_rank(r['who']))))
    for r in order:
        w.writerow(['CENSUS', r['year'], r['level'].upper(), r['state_name'], r['state_fips'], r['county'] or '',
                    (r['county_fips'] or '')[2:], r['commodity'], r['short_desc'], r['domain'], r['domaincat'], r['who'],
                    r['code'] if r['code'] else fmt_value(r['value']), '' if r['cv'] is None else f"{r['cv']:.1f}"])
    return buf.getvalue(), s


# ---- Quick Stats links -----------------------------------------------------------------------------------
_qs_cache, _qs_lock = None, threading.Lock()


def qs_fields(f, s, D):
    fields = [('source_desc', 'CENSUS'), ('short_desc', s[1]), ('domain_desc', s[2])]
    fields += [('agg_level_desc', lv.upper()) for lv in f.get('level', [])]
    fields += [('state_name', D.states[a][0]) for a in f.get('state', []) if a in D.states]
    fields += [('county_name', D.counties[c][1]) for c in f.get('county', []) if c in D.counties]
    fields += [('year', y) for y in sorted(f.get('year', []))]
    return fields


def qs_encode(fields, timeout):
    """Quick Stats has no query URLs: it stores the form as a uuid (deterministic for the same fields)."""
    global _qs_cache
    key = urllib.parse.urlencode(fields)
    with _qs_lock:
        if _qs_cache is None:
            try:
                _qs_cache = json.loads(QS_CACHE.read_text())
            except Exception:
                _qs_cache = {}
        if key in _qs_cache:
            return _qs_cache[key]
    req = urllib.request.Request('https://quickstats.nass.usda.gov/uuid/encode', data=key.encode(),
                                 headers={'User-Agent': 'census-dashboard', 'Content-Type': 'application/x-www-form-urlencoded'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        uid = json.loads(r.read().decode())
    if not re.fullmatch(r'[0-9A-F-]{36}', uid or ''):
        raise ValueError(f'unexpected answer from Quick Stats: {uid!r}')
    url = f'https://quickstats.nass.usda.gov/results/{uid}'
    with _qs_lock:
        _qs_cache[key] = url
        tmp = QS_CACHE.with_suffix('.tmp')
        tmp.write_text(json.dumps(_qs_cache, indent=0))
        os.replace(tmp, QS_CACHE)
    return url


def quickstats_url(f, s, D):
    """A link to /api/quickstats, which asks Quick Stats for its result page only when clicked:
    a live call here would add up to seconds to every table."""
    keep = [(k, v) for k in ('series', 'level', 'state', 'county', 'year') for v in f.get(k, [])]
    return '/api/quickstats?' + urllib.parse.urlencode(keep)


# ---- suggest ---------------------------------------------------------------------------------------------
WHO_WORDS = {
    'Female': 'women woman female females womens lady ladies',
    'Male': 'men man male males mens',
    'Hispanic': 'hispanic hispanics latino latina latinas latinos latinx latine',
    'American Indian or Alaska Native': 'american-indian native-american alaska-native indigenous tribal',
    'Asian': 'asian asian-american',
    'Black or African American': 'black african-american',
    'Native Hawaiian or Other Pacific Islander': 'native-hawaiian hawaiian pacific-islander',
    'White': 'white',
    'More than one race': 'multiracial multi-race mixed-race two-or-more-races',
    'Under 35': 'young youth younger under-35 young-farmers young-producers',
    '35 to 64': 'middle-aged',
    '65 and over': 'older senior seniors elderly over-65 65-and-over',
    'New and beginning': 'new beginning beginner beginners new-and-beginning new-farmers beginning-farmers',
    'Veterans': 'veteran veterans military vets vet',
}
AMBIG_CODES = {'in', 'or', 'me', 'hi', 'ok', 'oh', 'de', 'la', 'al', 'id', 'ma', 'pa', 'co', 'ne', 'mo', 'ga', 'mt', 'nd', 'sd', 'ct'}


class Suggester:
    """Phrase index: stemmed phrase -> candidates (dim, value, label, detail, count)."""

    def __init__(self, D):
        self.D = D
        self.ix = {}
        self.names = []  # (stemmed phrase, candidate) for prefix completion

        def add(phrase, cand, complete=True):
            k = ' '.join(stem(w) for w in words(phrase.replace('-', ' ')))
            if not k:
                return
            self.ix.setdefault(k, [])
            if cand not in self.ix[k]:
                self.ix[k].append(cand)
            if complete:
                self.names.append((k, cand))

        for d, phrases in (('who', {'Race': 'race races racial', 'Sex': 'sex gender', 'Age': 'age ages'}),
                           ('state', {'Northeast': 'northeast', 'Midwest': 'midwest', 'South': 'south', 'West': 'west'}),
                           ('measure', {g: g.replace(' and ', ' ') for g in D.groups.get('measure', {})})):
            for g, ws in phrases.items():
                if g in D.groups.get(d, {}):
                    add(g, (d, GROUP_PREFIX + g), complete=False)
                    for w in ws.split():
                        add(w, (d, GROUP_PREFIX + g), complete=False)
        for who, ws in WHO_WORDS.items():
            for w in ws.split():
                add(w, ('who', who), complete=False)
            add(who, ('who', who))
        for c in D.count['commodity']:
            add(c, ('commodity', c))
            lab = LBL.of('commodity', c)
            if lab != c:
                add(lab, ('commodity', c))
        for t in D.count['topic']:
            add(t.replace('&', ' '), ('topic', t))
            lab = LBL.of('topic', t)
            if lab != t:
                add(lab, ('topic', t))
        for m in D.count['measure']:
            stat = m.split('|')[0]
            add(stat, ('measure', m), complete=False)
            lab = LBL.of('measure', m)
            if lab != m:
                add(lab, ('measure', m), complete=False)
        for b in D.count['breakdown']:
            if b != 'TOTAL':
                add(b, ('breakdown', b), complete=False)
                lab = LBL.of('breakdown', b)
                if lab != b:
                    add(lab, ('breakdown', b), complete=False)
        for a, (name, _) in D.states.items():
            add(name, ('state', a))
            if a.lower() not in AMBIG_CODES:
                add(a, ('state', a), complete=False)
        for fips, (st, name) in D.counties.items():
            if fips.endswith('998'):
                continue
            add(name, ('county', fips))
            add(name + ' county', ('county', fips), complete=False)
            add(name + ' co', ('county', fips), complete=False)
        for y in CENSUS_YEARS:
            add(str(y), ('year', str(y)), complete=False)

    def candidate(self, c):
        dim, v = c
        D = self.D
        if dim == 'county':
            st = D.counties[v][0]
            detail = f"County, {title_place(D.states.get(st, (st,))[0])}"
        elif dim == 'state':
            detail = 'State'
        elif dim == 'commodity':
            detail = label_of('topic', D.topic_of.get(v, ''), D)
        elif dim == 'who':
            detail = 'Producer group'
        elif dim == 'measure':
            detail = 'Measure'
        elif dim == 'breakdown':
            detail = 'Breakdown'
        elif dim == 'topic':
            detail = 'Topic'
        else:
            detail = 'Census year'
        if group_name(v):
            members = D.groups.get(dim, {}).get(group_name(v), [])
            return {'dim': dim, 'value': v, 'label': group_name(v), 'detail': f'All {len(members)} {GROUP_WORD[dim]}s, side by side',
                    'count': max((D.count.get(dim, {}).get(m, 0) for m in members), default=0)}
        out = {'dim': dim, 'value': v, 'label': label_of(dim, v, D), 'detail': detail, 'count': D.count.get(dim, {}).get(v, 0)}
        if dim == 'county':
            out['state'] = D.counties[v][0]
        return out

    def suggest(self, q, limit=12):
        raw = words(q.replace('/', ' '))
        toks = [stem(w) for w in raw]
        spans, i = [], 0
        while i < len(toks):
            for n in range(min(5, len(toks) - i), 0, -1):
                k = ' '.join(toks[i:i + n])
                if k in self.ix:
                    spans.append([k, list(self.ix[k])])
                    i += n
                    break
            else:
                # a 2-letter state code (even an ambiguous one like IN or OR) right after a county name narrows it
                code = raw[i].upper() if i < len(raw) else ''
                if re.fullmatch(r'[A-Z]{2}', code) and code in self.D.states and spans and any(
                    c[0] == 'county' and self.D.counties[c[1]][0] == code for c in spans[-1][1]
                ):
                    spans.append([code.lower(), [('state', code)]])
                    i += 1
                    continue
                if toks[i] not in STOP and i == len(toks) - 1 and len(toks[i]) >= 2:
                    pre = toks[i]
                    hits = [c for k, c in self.names if k.startswith(pre) or (' ' + pre) in (' ' + k)]
                    if hits:
                        spans.append([pre + '*', hits])
                i += 1
        # place disambiguation: a state next to a county narrows the counties; drop that state as its own chip
        states_named = {v for _, cands in spans for d, v in cands if d == 'state'}
        for sp in spans:
            cands = sp[1]
            cty = [c for c in cands if c[0] == 'county']
            narrowed = [c for c in cty if self.D.counties[c[1]][0] in states_named]
            if narrowed:
                sp[1] = [c for c in cands if c[0] != 'county'] + narrowed
                sp.append('narrowed')
        if any(len(sp) > 2 for sp in spans):
            narrowed_states = {self.D.counties[c[1]][0] for sp in spans if len(sp) > 2 for c in sp[1] if c[0] == 'county'}
            for sp in spans:
                if len(sp) == 2 and all(c[0] == 'state' for c in sp[1]) and {c[1] for c in sp[1]} <= narrowed_states:
                    sp[1] = []
        # within a span, rank: exact who/commodity/state first, then by series count
        order = {'who': 0, 'commodity': 1, 'state': 2, 'county': 3, 'year': 4, 'topic': 5, 'measure': 6, 'breakdown': 7}
        lists = []
        for k, cands, *_ in spans:
            ranked = sorted({c for c in cands}, key=lambda c: (order[c[0]], -self.D.count.get(c[0], {}).get(c[1], 0)))
            if k.endswith('*'):
                ranked = ranked[:8]
            lists.append([self.candidate(c) for c in ranked])
        # every recognised part gets its best option first, then the remaining options round-robin
        out, seen = [], set()
        depth = 0
        while len(out) < limit and any(depth < len(l) for l in lists):
            for l in lists:
                if depth < len(l) and len(out) < limit:
                    c = l[depth]
                    if (c['dim'], c['value']) not in seen:
                        seen.add((c['dim'], c['value']))
                        out.append(c)
            depth += 1
        return out


def suggest(f):
    D = data()
    q = f.get('q', '')
    if not q.strip():
        return []
    return D.index.suggest(q, min(f.get('limit', 12), 12))


# ---- HTTP ------------------------------------------------------------------------------------------------
def health(_f):
    D = data()
    return {'ok': True, 'rows': D.rows, 'built_at': D.built_at}


ROUTES = {'facets': facets, 'series': series_list, 'table': table, 'suggest': suggest, 'health': health}


class Handler(BaseHTTPRequestHandler):
    server_version = 'census-api/1'
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        pass  # one line per request is written in _done

    def cors(self):
        o = self.headers.get('Origin', '')
        if re.match(r'^https?://(localhost|127\.0\.0\.1)(:\d+)?$', o):
            self.send_header('Access-Control-Allow-Origin', o)
            self.send_header('Vary', 'Origin')

    def send(self, status, body, ctype='application/json; charset=utf-8', extra=()):
        data_ = body if isinstance(body, bytes) else body.encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data_)))
        self.send_header('Cache-Control', 'no-store')
        for k, v in extra:
            self.send_header(k, v)
        self.cors()
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(data_)

    def error(self, e, rid):
        err = {'code': e.code, 'message': e.message, 'request_id': rid}
        if e.hint:
            err['hint'] = e.hint
        if e.param:
            err['param'] = e.param
        self.send(e.status, json.dumps({'error': err}))

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header('Access-Control-Allow-Methods', 'GET, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_POST(self):
        self.reject()

    do_PUT = do_DELETE = do_PATCH = do_POST

    def reject(self):
        rid = uuid.uuid4().hex[:8]
        self.error(ApiError('not_found', 'Only GET requests are supported.', 'Use GET /api/facets, /api/series, /api/table, /api/csv or /api/suggest.'), rid)

    def do_HEAD(self):
        self.do_GET()

    def serve_static(self, path):
        if not DIST.is_dir():
            return False
        rel = urllib.parse.unquote(path).lstrip('/')
        dist_root = DIST.resolve()
        target = (dist_root / rel).resolve() if rel else (dist_root / 'index.html')
        if not target.is_relative_to(dist_root) or not target.is_file():
            target = dist_root / 'index.html'
        if not target.is_file():
            return False
        ctype = mimetypes.guess_type(str(target))[0] or 'application/octet-stream'
        if target.suffix == '.webp':
            ctype = 'image/webp'
        elif target.suffix == '.svg':
            ctype = 'image/svg+xml'
        elif target.suffix in ('.html', '.js', '.css', '.json'):
            ctype += '; charset=utf-8'
        cache = 'public, max-age=86400' if ('/assets/' in f'/{rel}' or '/places/' in f'/{rel}') else 'no-cache'
        body = target.read_bytes()
        self.send_response(200)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', cache)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)
        return True

    def do_GET(self):
        rid, t0 = uuid.uuid4().hex[:8], time.time()
        status = 200
        try:
            url = urllib.parse.urlsplit(self.path)
            if not url.path.startswith('/api/') and self.serve_static(url.path):
                return
            m = re.fullmatch(r'/api/(\w+)/?', url.path)
            name = m.group(1) if m else None
            if name not in ROUTES and name not in ('csv', 'quickstats'):
                raise ApiError('not_found', f'There is no endpoint {url.path}.',
                               'Use /api/facets, /api/series, /api/table, /api/csv, /api/suggest or /api/health.')
            f = parse(name, url.query)
            if name == 'csv':
                text, s = csv_text(f)  # built whole before sending: an error never leaves a half-written file
                fname = re.sub(r'[^A-Za-z0-9]+', '-', s[1]).strip('-').lower()[:80] or 'census'
                self.send(200, text, 'text/csv; charset=utf-8', [('Content-Disposition', f'attachment; filename="{fname}.csv"')])
            elif name == 'quickstats':
                D = data()
                sids = f.get('series', [])
                if len(sids) != 1 or sids[0] not in D.series:
                    raise ApiError('unknown_series', 'Pick one statistic to open in Quick Stats.', None, 'series')
                try:
                    url_ = qs_encode(qs_fields(f, D.series[sids[0]], D), timeout=10)
                except Exception as e:
                    log(rid, 'quickstats encode failed:', e)
                    raise ApiError('upstream', 'Quick Stats did not answer.', 'Try again in a minute, or open quickstats.nass.usda.gov.')
                status = 302
                self.send(302, '', 'text/plain', [('Location', url_)])
            else:
                self.send(200, json.dumps(ROUTES[name](f), separators=(',', ':'), default=str))
        except ApiError as e:
            status = e.status
            self.error(e, rid)
        except (BrokenPipeError, ConnectionResetError):
            status = 499
        except Exception:
            status = 500
            log(rid, 'internal error on', self.path, '\n' + traceback.format_exc())
            try:
                self.error(ApiError('internal', 'Something went wrong on the server.',
                                    'Try again; if it keeps happening, report the request id.'), rid)
            except Exception:
                pass
        finally:
            log(rid, status, f'{(time.time() - t0) * 1000:.0f}ms', self.path[:300])


def main():
    data()  # load before taking requests
    class Server(ThreadingHTTPServer):
        request_queue_size = 256  # the default 5 refuses bursts: the UI sends several requests per pick
        daemon_threads = True
    srv = Server((HOST, PORT), Handler)
    log(f'census-api listening on http://{HOST}:{PORT}')
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
