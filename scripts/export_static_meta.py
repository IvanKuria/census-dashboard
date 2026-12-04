"""Export compact metadata JSON for the static DuckDB-Wasm GitHub Pages build.

Writes <out_dir>/static_meta.json containing:
  - states:   { ALPHA: [STATE_NAME, STATE_FIPS] }
  - counties: { FIPS: [STATE_ALPHA, COUNTY_NAME] }
  - fam_of:   { series_id: fam_id }
  - fam:      { fam_id: { key, domain, series: [...] } }
  - who_order: [...]
"""
import json, pathlib, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'api'))
sys.path.insert(0, str(ROOT / 'scripts'))
import server  # noqa: E402
from build import WHO_ORDER  # noqa: E402


def main():
    out = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'web/dist/data/static_meta.json'
    out.parent.mkdir(parents=True, exist_ok=True)
    D = server.data()
    payload = {
        'states': {k: list(v) for k, v in D.states.items()},
        'counties': {k: list(v) for k, v in D.counties.items()},
        'fam_of': D.fam_of,
        'fam': D.fam,
        'who_order': WHO_ORDER,
    }
    out.write_text(json.dumps(payload, separators=(',', ':')))
    print(f'wrote {out} ({out.stat().st_size / 1024:.0f} KB)')


if __name__ == '__main__':
    main()
