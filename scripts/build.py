"""data/parquet/census_<sector>.parquet -> data/parquet/census.parquet (one clean table) + catalog_*.parquet (for the API).

Keeps national, state and county rows of census years, parses numbers, keeps NASS's codes ((D) withheld,
(Z) less than half a unit, ...) and adds:
  who        the producer group a row is about (see classify_* below), from the statistic's name
             ("PRODUCERS, FEMALE - ...") or from the breakdown ("PRODUCERS, PRINCIPAL: (SEX = FEMALE)").
  series_id  stable id of the series (short_desc, domain): first 12 hex of md5("short_desc|domain").
Rows are sorted by series so the API's per-series reads skip most of the file.

Catalogs (small, read by api/server.py at start):
  catalog_series.parquet  one row per series x who: what the series is, its categories, years, levels.
  catalog_geo.parquet     one row per series x who x level x state x year (state '' for national).
  catalog_county.parquet  one row per series x who x county x year.
"""
import os, re, sys, time, pathlib, duckdb

root = pathlib.Path(__file__).resolve().parent.parent
P = root / 'data/parquet'

# ---- who -------------------------------------------------------------------------------------------
# Final who values, in display order. "All producers" means no producer group at all in the row's text.
WHO_ORDER = [
    'All producers', 'Female', 'Male', 'Hispanic',
    'American Indian or Alaska Native', 'Asian', 'Black or African American',
    'Native Hawaiian or Other Pacific Islander', 'White', 'More than one race',
    'American Indian or Alaska Native (alone or combined)', 'Asian (alone or combined)',
    'Black or African American (alone or combined)', 'Native Hawaiian or Other Pacific Islander (alone or combined)',
    'White (alone or combined)',
    'Under 35', '35 to 64', '65 and over', 'New and beginning', 'Veterans', 'Other producer groups',
]
_COMB = r'(?P<comb>,\s*ALONE OR COMBINED WITH (?:OTHER|ITHER) RACES)?'  # 'ITHER' is a NASS typo
_RACES = [  # NASS spells some race groups several ways (and once 'ALSAKA'); each maps to one group
    (r'AMERICAN INDIAN OR AL(?:AS|SA)KA NATIVE', 'American Indian or Alaska Native'),
    (r'BLACK OR AFRICAN AMERICAN', 'Black or African American'),
    (r'NATIVE HAWAIIAN OR OTHER PACIFIC ISLANDER|NATIVE HAWAIIAN|PACIFIC ISLANDER', 'Native Hawaiian or Other Pacific Islander'),
    (r'ASIAN', 'Asian'),  # 'ASIAN, CHINESE' etc. are subgroups of Asian
    (r'WHITE', 'White'),
]
# Main groups: (regex, who). The group named first in NASS's text wins ("FEMALE, AGE LT 35" -> Female).
MAIN = [(re.compile(r'\b(?:RACE = )?(?:' + rx + r')\b' + _COMB), w) for rx, w in _RACES] + [
    (re.compile(r'\b(?:RACE = )?MULTI-RACE\b'), 'More than one race'),
    (re.compile(r'\bFEMALE\b'), 'Female'),
    (re.compile(r'\bMALE\b'), 'Male'),
    (re.compile(r'(?<!NOT )\bHISPANIC\b'), 'Hispanic'),
    (re.compile(r'\bAGE (?:LT 25|25 TO 34|LT 35|LE 35)\b'), 'Under 35'),
    (re.compile(r'\bAGE (?:35 TO 44|45 TO 54|55 TO 64)\b'), '35 to 64'),
    (re.compile(r'\bAGE (?:65 TO 74|GE 75|GE 65)\b'), '65 and over'),
    # NASS: new and beginning = 10 years or less on any operation
    (re.compile(r'YEARS ON ANY OPERATION, (?:LT 11|LT 6|6 TO 10|LT 3|3 TO 4|5 TO 9) YEARS'), 'New and beginning'),
    (re.compile(r'MILITARY SERVICE(?:,| =) ACTIVE DUTY NOW OR IN THE PAST'), 'Veterans'),
]
# Other producer subgroups: not one of the groups above, but not all producers either.
OTHER = re.compile(r'DECISIONMAKING|DAYS WORKED OFF|HIRED MANAGER|OCCUPATION|RESIDENCE|YEARS ON (?:ANY|PRESENT) OPERATION'
                   r'|MILITARY SERVICE|NOT HISPANIC|\bAGE \w')
# Roles are not groups: PRODUCERS / PRODUCERS, (ALL) / PRODUCERS, PRINCIPAL / PRODUCERS, (EXCL PRINCIPAL) / OPERATORS...
ROLE = re.compile(r'^(?:PRODUCERS|OPERATORS)(?:, (?:\(ALL\)|PRINCIPAL|\(EXCL PRINCIPAL\)|\(EXCL PRINCIPAL OPERATORS\)))?(?:, |$)')


def _first_group(text):
    """(main group or None, other-group flag) for one piece of NASS text."""
    best = None
    for rx, who in MAIN:
        m = rx.search(text)
        if m and (best is None or m.start() < best[0]):
            w = who + (' (alone or combined)' if 'comb' in rx.groupindex and m.group('comb') else '')
            best = (m.start(), w)
    return (best[1] if best else None), bool(OTHER.search(text))


def classify_short_desc(sd):
    """Group in the statistic's name: 'PRODUCERS, FEMALE, AGE LT 35 - NUMBER OF PRODUCERS' -> Female."""
    if not re.match(r'^(PRODUCERS|OPERATORS)\b', sd or ''):
        return None, False
    head = sd.split(' - ')[0]
    return _first_group(ROLE.sub('', head, count=1))


_CLAUSE = re.compile(r'\(([^()]*(?:(?:SEX|RACE|ETHNICITY|MILITARY SERVICE) =|\b(?:FEMALE|MALE) (?:PRODUCERS|OPERATORS))[^()]*)\)')


def classify_domaincat(dc):
    """Group in the breakdown: 'PRODUCERS, PRINCIPAL: (SEX = FEMALE)' -> Female,
    'PRODUCERS: (2 FEMALE PRODUCERS)' (operations with 2 female producers) -> Female,
    'PRODUCERS: (3 TO 4 PRODUCERS)' -> None (a breakdown by number of producers, no group)."""
    best, other = None, False
    if not re.search(r'PRODUCERS|OPERATORS', dc or ''):
        return None, False
    for m in _CLAUSE.finditer(dc):
        w, o = _first_group(m.group(1))
        other |= o
        if w and best is None:
            best = w
    return best, other


def who_of(stat, dom):
    """The statistic's own group wins (it names who is counted), then the breakdown's."""
    (sm, so), (dm, do) = stat, dom
    return sm or dm or ('Other producer groups' if so or do else 'All producers')


# ---- build -----------------------------------------------------------------------------------------
def build(con):
    t0 = time.time()
    src = ' UNION ALL '.join(f"SELECT * FROM '{P}/census_{s}.parquet'" for s in ('demographics', 'crops'))
    con.execute(f"""CREATE TEMP TABLE r AS SELECT * FROM ({src})
        WHERE AGG_LEVEL_DESC IN ('NATIONAL', 'STATE', 'COUNTY') AND YEAR IN ('2002', '2007', '2012', '2017', '2022')""")
    sds = [r[0] for r in con.execute('SELECT DISTINCT SHORT_DESC FROM r').fetchall()]
    dcs = [r[0] for r in con.execute('SELECT DISTINCT DOMAINCAT_DESC FROM r').fetchall()]
    sd_map = {s: classify_short_desc(s) for s in sds}
    dc_map = {d: classify_domaincat(d) for d in dcs}
    con.execute('CREATE TEMP TABLE sdw (sd VARCHAR, sm VARCHAR, so BOOLEAN)')
    con.executemany('INSERT INTO sdw VALUES (?, ?, ?)', [(s, *v) for s, v in sd_map.items()])
    con.execute('CREATE TEMP TABLE dcw (dc VARCHAR, dm VARCHAR, do_ BOOLEAN)')
    con.executemany('INSERT INTO dcw VALUES (?, ?, ?)', [(d, *v) for d, v in dc_map.items()])
    print(f'classified {len(sds)} short_desc, {len(dcs)} domaincat in {time.time() - t0:.1f}s', flush=True)

    con.execute(f"""
    COPY (
      SELECT
        SECTOR_DESC AS sector, GROUP_DESC AS grp, COMMODITY_DESC AS commodity, CLASS_DESC AS class,
        STATISTICCAT_DESC AS stat, UNIT_DESC AS unit, SHORT_DESC AS short_desc,
        DOMAIN_DESC AS domain, DOMAINCAT_DESC AS domaincat,
        COALESCE(sdw.sm, dcw.dm, CASE WHEN sdw.so OR dcw.do_ THEN 'Other producer groups' END, 'All producers') AS who,
        AGG_LEVEL_DESC AS level, STATE_ALPHA AS state, STATE_NAME AS state_name, STATE_FIPS_CODE AS state_fips,
        COUNTY_NAME AS county, CASE WHEN AGG_LEVEL_DESC = 'COUNTY' THEN STATE_FIPS_CODE || COUNTY_CODE END AS county_fips,
        CAST(YEAR AS INTEGER) AS year,
        TRY_CAST(replace(trim(VALUE), ',', '') AS DOUBLE) AS value,
        CASE WHEN TRY_CAST(replace(trim(VALUE), ',', '') AS DOUBLE) IS NULL THEN trim(VALUE) END AS code,
        TRY_CAST(replace(trim("CV_%"), ',', '') AS DOUBLE) AS cv,
        substr(md5(SHORT_DESC || '|' || DOMAIN_DESC), 1, 12) AS series_id
      FROM r LEFT JOIN sdw ON sdw.sd = r.SHORT_DESC LEFT JOIN dcw ON dcw.dc = r.DOMAINCAT_DESC
      ORDER BY series_id, level, state_fips, county_fips, year, domaincat
    ) TO '{P}/census.parquet.tmp' (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE 100000)""")
    os.replace(P / 'census.parquet.tmp', P / 'census.parquet')  # readers never see a half-written file
    print(f'census.parquet written in {time.time() - t0:.1f}s', flush=True)
    con.execute('DROP TABLE r')
    return sd_map, dc_map


def catalogs(con):
    t0 = time.time()
    T = f"'{P}/census.parquet'"
    con.execute(f"""COPY (
      SELECT series_id, who, any_value(sector) AS "sector", any_value(grp) AS "grp", any_value(commodity) AS "commodity",
        any_value("class") AS "class", any_value(stat) AS "stat", any_value(unit) AS "unit", any_value(short_desc) AS "short_desc",
        any_value(domain) AS "domain", count(DISTINCT domaincat) AS ncat, list(DISTINCT domaincat ORDER BY domaincat) AS cats,
        list(DISTINCT year ORDER BY year DESC) AS years, list(DISTINCT lower(level)) AS levels, count(*) AS nrows,
        count(value) AS nvalues
      FROM {T} GROUP BY series_id, who ORDER BY series_id, who
    ) TO '{P}/catalog_series.parquet.tmp' (FORMAT parquet, COMPRESSION zstd)""")
    con.execute(f"""COPY (
      SELECT series_id, who, lower(level) AS level, CASE WHEN level = 'NATIONAL' THEN '' ELSE state END AS state, year,
        count(*) AS nrows, count(value) AS nvalues
      FROM {T} GROUP BY ALL ORDER BY ALL
    ) TO '{P}/catalog_geo.parquet.tmp' (FORMAT parquet, COMPRESSION zstd)""")
    con.execute(f"""COPY (
      SELECT series_id, who, state, county_fips, any_value(county) AS "county", year, count(*) AS nrows
      FROM {T} WHERE level = 'COUNTY' AND county_fips IS NOT NULL GROUP BY series_id, who, state, county_fips, year ORDER BY ALL
    ) TO '{P}/catalog_county.parquet.tmp' (FORMAT parquet, COMPRESSION zstd)""")
    for f in ('series', 'geo', 'county'):
        os.replace(P / f'catalog_{f}.parquet.tmp', P / f'catalog_{f}.parquet')
        n = con.execute(f"SELECT count(*) FROM '{P}/catalog_{f}.parquet'").fetchone()[0]
        print(f'catalog_{f}.parquet {n} rows', flush=True)
    print(f'catalogs written in {time.time() - t0:.1f}s', flush=True)


def report(con, sd_map, dc_map):
    q = lambda s: con.execute(s).fetchall()
    T = f"'{P}/census.parquet'"
    print('rows', q(f'SELECT count(*) FROM {T}')[0][0], 'size MB', round((P / 'census.parquet').stat().st_size / 2**20))
    print('who', q(f'SELECT who, count(*) FROM {T} GROUP BY 1 ORDER BY 2 DESC'))
    unknown = sorted({r[0] for r in q(f'SELECT DISTINCT who FROM {T}')} - set(WHO_ORDER))
    print('who values not in WHO_ORDER', unknown)
    # where statistic and breakdown name different groups, the statistic's wins; count them for review
    conflicts = q(f"""SELECT count(*), count(DISTINCT series_id) FROM {T} t
        WHERE regexp_matches(short_desc, '^(PRODUCERS|OPERATORS)') AND regexp_matches(domaincat, '(SEX|RACE|ETHNICITY|MILITARY SERVICE) =|FEMALE PRODUCERS|MALE PRODUCERS')
        AND who NOT IN ('All producers', 'Other producer groups')""")
    print('rows with a group in both the statistic and the breakdown (statistic wins):', conflicts)
    # anything producer-like left as All producers?
    leak = q(f"""SELECT short_desc, domaincat, count(*) FROM {T} WHERE who = 'All producers'
        AND (regexp_matches(split_part(short_desc, ' - ', 1), 'FEMALE|\\bMALE|HISPANIC|RACE|ASIAN|WHITE|BLACK|INDIAN|HAWAIIAN|PACIFIC|AGE |MILITARY|YEARS ON|DECISION|OCCUPATION|RESIDENCE|DAYS WORKED|HIRED MANAGER')
          OR regexp_matches(domaincat, 'SEX =|RACE =|ETHNICITY =|MILITARY|FEMALE|\\bMALE'))
        GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 20""")
    print('possible leaks into All producers:', leak)


if __name__ == '__main__':
    con = duckdb.connect()
    if '--catalogs-only' not in sys.argv:
        sd_map, dc_map = build(con)
    else:
        sd_map, dc_map = {}, {}
    catalogs(con)
    report(con, sd_map, dc_map)
