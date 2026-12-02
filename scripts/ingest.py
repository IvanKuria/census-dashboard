"""Bulk Quick Stats files (data/raw/qs.<sector>.txt.gz) -> census-only Parquet (data/parquet/census_<sector>.parquet)."""
import sys, duckdb, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
con = duckdb.connect()
for sector in sys.argv[1:]:
    src, out = root / f'data/raw/qs.{sector}.txt.gz', root / f'data/parquet/census_{sector}.parquet'
    # Rows end in CRLF; a few NASS fields carry a bare LF, so only CRLF ends a row. Rows that still don't fit are counted, not dropped silently.
    con.execute(rf"""COPY (SELECT * FROM read_csv('{src}', delim='\t', header=true, all_varchar=true, quote='', new_line='\r\n', store_rejects=true)
        WHERE SOURCE_DESC = 'CENSUS') TO '{out}' (FORMAT parquet, COMPRESSION zstd)""")
    n = con.execute(f"SELECT count(*) FROM '{out}'").fetchone()[0]
    rej = con.execute('SELECT count(*) FROM reject_errors').fetchone()[0]
    print(sector, 'rejected rows', rej)
    print(sector, n, 'rows', round(out.stat().st_size / 2**20), 'MB')
