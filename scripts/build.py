"""data/parquet/census_<sector>.parquet -> data/parquet/census.parquet: one clean table for the app.

Keeps national, state and county rows of census years, parses numbers, keeps NASS's codes ((D) withheld,
(Z) less than half a unit, ...) and adds `who`: the producer group a row is about, whether NASS put it in
the statistic's name ("PRODUCERS, FEMALE - ...") or in the breakdown ("PRODUCERS, PRINCIPAL: (SEX = FEMALE)").
"""
import duckdb, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
P = root / 'data/parquet'
con = duckdb.connect()
src = ' UNION ALL '.join(f"SELECT * FROM '{P}/census_{s}.parquet'" for s in ('demographics', 'crops'))

con.execute(f"""
COPY (
  WITH r AS (SELECT * FROM ({src})
    WHERE AGG_LEVEL_DESC IN ('NATIONAL', 'STATE', 'COUNTY')
      AND YEAR IN ('2002', '2007', '2012', '2017', '2022')),
  w AS (SELECT *,
    -- the producer group, from the breakdown first, else from the statistic's name
    COALESCE(
      CASE WHEN DOMAINCAT_DESC LIKE '%SEX = FEMALE%' THEN 'Female'
           WHEN DOMAINCAT_DESC LIKE '%SEX = MALE%' THEN 'Male'
           WHEN DOMAINCAT_DESC LIKE '%ETHNICITY = HISPANIC%' THEN 'Hispanic'
           WHEN DOMAINCAT_DESC LIKE '%RACE = %' THEN 'Race: ' || regexp_extract(DOMAINCAT_DESC, 'RACE = ([A-Z ]+?)(,|\\))', 1)
      END,
      CASE WHEN regexp_matches(SHORT_DESC, '^(PRODUCERS|OPERATORS)(, PRINCIPAL)?, FEMALE') THEN 'Female'
           WHEN regexp_matches(SHORT_DESC, '^(PRODUCERS|OPERATORS)(, PRINCIPAL)?, MALE') THEN 'Male'
           WHEN regexp_matches(SHORT_DESC, '^(PRODUCERS|OPERATORS)(, PRINCIPAL)?, HISPANIC') THEN 'Hispanic'
           WHEN regexp_matches(SHORT_DESC, '^(PRODUCERS|OPERATORS)(, PRINCIPAL)?, (AGE LT 35|AGE LT 25|AGE 25 TO 34)') THEN 'Under 35'
           WHEN regexp_matches(SHORT_DESC, '^(PRODUCERS|OPERATORS)(, PRINCIPAL)?, (AGE GE 65|AGE 65|AGE GE 75)') THEN '65 and over'
           WHEN regexp_matches(SHORT_DESC, '^(PRODUCERS|OPERATORS)(, PRINCIPAL)?, (NEW|BEGINNING)') THEN 'New and beginning'
           WHEN regexp_matches(SHORT_DESC, '^(PRODUCERS|OPERATORS)(, PRINCIPAL)?, (MILITARY|VETERAN)') THEN 'Veterans'
           WHEN regexp_matches(SHORT_DESC, '^(PRODUCERS|OPERATORS)(, PRINCIPAL)?, (AMERICAN INDIAN|ASIAN|BLACK|WHITE|NATIVE HAWAIIAN)') THEN 'Race: ' || regexp_extract(SHORT_DESC, ', (AMERICAN INDIAN|ASIAN|BLACK|WHITE|NATIVE HAWAIIAN)', 1)
      END,
      'All producers') AS who
    FROM r)
  SELECT
    SECTOR_DESC AS sector, GROUP_DESC AS grp, COMMODITY_DESC AS commodity, CLASS_DESC AS class,
    STATISTICCAT_DESC AS stat, UNIT_DESC AS unit, SHORT_DESC AS short_desc,
    DOMAIN_DESC AS domain, DOMAINCAT_DESC AS domaincat, who,
    AGG_LEVEL_DESC AS level, STATE_ALPHA AS state, STATE_NAME AS state_name, STATE_FIPS_CODE AS state_fips,
    COUNTY_NAME AS county, CASE WHEN AGG_LEVEL_DESC = 'COUNTY' THEN STATE_FIPS_CODE || COUNTY_CODE END AS county_fips,
    CAST(YEAR AS INTEGER) AS year,
    TRY_CAST(replace(trim(VALUE), ',', '') AS DOUBLE) AS value,
    CASE WHEN TRY_CAST(replace(trim(VALUE), ',', '') AS DOUBLE) IS NULL THEN trim(VALUE) END AS code,
    TRY_CAST(replace(trim("CV_%"), ',', '') AS DOUBLE) AS cv
  FROM w
) TO '{P}/census.parquet' (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE 200000)
""")
q = lambda s: con.execute(s).fetchall()
T = f"'{P}/census.parquet'"
print('rows', q(f'SELECT count(*) FROM {T}')[0][0], 'size MB', round((P / 'census.parquet').stat().st_size / 2**20))
print('by level/year', q(f'SELECT level, year, count(*) FROM {T} GROUP BY 1,2 ORDER BY 1,2'))
print('who', q(f'SELECT who, count(*) FROM {T} GROUP BY 1 ORDER BY 2 DESC'))
print('codes', q(f'SELECT code, count(*) FROM {T} WHERE code IS NOT NULL GROUP BY 1 ORDER BY 2 DESC'))
