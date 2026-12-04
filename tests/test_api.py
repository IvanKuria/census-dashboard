"""Checks for api/server.py against data/parquet and data/labels.json.

Run: ~/.venvs/census/bin/python -m unittest tests.test_api
"""
import csv, io, json, pathlib, re, sys, unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'api'))
import server  # noqa: E402

BANNED = re.compile(r'\b(GE|GT|LE|LT|EXCL|INCL|PCT|AVG|GOVT|MGMT|CWT|BU|SQ FT|GCFI|NOP|CCC|AG)\b', re.I)
LABELS = json.loads((ROOT / 'data/labels.json').read_text())


class ApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.D = server.data()

    def test_health(self):
        h = server.health({})
        self.assertTrue(h['ok'])
        self.assertGreater(h['rows'], 0)

    def test_facets_and_series_counts_match(self):
        for qs in ('', 'who=group:Race', 'who=group:Sex', 'commodity=ALMONDS&state=CA'):
            f_fac = server.parse('facets', qs)
            f_ser = server.parse('series', qs + ('&' if qs else '') + 'limit=50')
            fac = server.facets(f_fac)
            ser = server.series_list(f_ser)
            self.assertEqual(fac['series'], ser['total'], f'Mismatch for {qs!r}')

    def test_facets_groups_and_counties(self):
        fac = server.facets(server.parse('facets', 'state=CA'))
        who_vals = {o['value']: o for o in fac['facets']['who']}
        self.assertIn('group:Race', who_vals)
        self.assertEqual(who_vals['group:Race']['kind'], 'group')
        self.assertGreaterEqual(len(who_vals['group:Race']['members']), 2)
        self.assertIn('county', fac['facets'])
        self.assertTrue(any(c['value'] == '06019' for c in fac['facets']['county']))
        # NASS definitions from labels.json are surfaced on facet items
        self.assertTrue(any(o.get('help') and o.get('source') for o in fac['facets']['who']))

    def test_series_plain_english_search_and_labels(self):
        for q in ('farms', 'number of farms', 'legal status'):
            res = server.series_list(server.parse('series', f'q={q}&limit=20'))
            self.assertGreater(res['total'], 0, f'Expected matches for q={q!r}')
        # No NASS abbreviations should leak into any series label
        for sid in self.D.series:
            lab = server.series_label(sid, self.D)
            self.assertFalse(BANNED.search(lab), f'Abbreviation in label: {lab}')
            self.assertNotIn('&', lab)

    def test_suggest_county_state_and_ambig_narrowing(self):
        res = server.suggest(server.parse('suggest', 'q=female almonds fresno'))
        by_dim = {r['dim']: r for r in res}
        self.assertEqual(by_dim['who']['value'], 'Female')
        self.assertEqual(by_dim['commodity']['value'], 'ALMONDS')
        self.assertEqual(by_dim['county']['value'], '06019')
        self.assertEqual(by_dim['county'].get('state'), 'CA')

        # Ambiguous 2-letter state code after a county name narrows it
        benton = server.suggest(server.parse('suggest', 'q=benton or'))
        counties = [r for r in benton if r['dim'] == 'county']
        self.assertTrue(counties)
        self.assertTrue(all(c.get('state') == 'OR' for c in counties), counties)
        self.assertFalse(any(r['dim'] == 'state' for r in benton))

        # Plain-English measure and group suggestions
        farms = server.suggest(server.parse('suggest', 'q=number of farms'))
        self.assertTrue(any(r['dim'] == 'measure' and r['value'] == 'OPERATIONS|OPERATIONS' for r in farms))
        area = server.suggest(server.parse('suggest', 'q=area'))
        self.assertTrue(any(r['dim'] == 'measure' and r['value'] == 'group:Area' for r in area))

    def test_family_table_and_real_nass_names(self):
        ser = server.series_list(server.parse('series', 'who=group:Sex&topic=PRODUCERS&limit=10'))
        fam_item = next(it for it in ser['items'] if it['id'].startswith('f'))
        tbl = server.table(server.parse('table', f"series={fam_item['id']}&who=group:Sex&level=state&year=2022&rows=place&cols=category"))
        self.assertGreater(len(tbl['rows']), 0)
        self.assertGreaterEqual(len(tbl['cols']), 2)
        self.assertIsNone(tbl['quickstats_url'])
        self.assertTrue(tbl['nass'].get('short_descs'))
        for sd in tbl['nass']['short_descs']:
            self.assertNotIn('*', sd)
        self.assertTrue(tbl.get('definitions'))
        self.assertTrue(any(d.get('source', '').startswith('NASS ') for d in tbl['definitions']))

    def test_category_order_uses_labels_json(self):
        ser = server.series_list(server.parse('series', 'topic=FARMS+%26+LAND+%26+ASSETS&breakdown=ORGANIZATION&limit=5'))
        sid = ser['items'][0]['id']
        tbl = server.table(server.parse('table', f'series={sid}&level=national&year=2022&rows=category&cols=none'))
        orders = [LABELS['category'][r['key']]['order'] for r in tbl['rows'] if r['key'] in LABELS['category']]
        self.assertEqual(orders, sorted(orders))

    def test_table_errors_and_csv(self):
        ser = server.series_list(server.parse('series', 'commodity=ALMONDS&limit=1'))
        sid = ser['items'][0]['id']
        with self.assertRaises(server.ApiError) as ctx:
            server.table(server.parse('table', f'series={sid}&level=state&rows=year&cols=year'))
        self.assertEqual(ctx.exception.code, 'bad_param')
        with self.assertRaises(server.ApiError) as ctx2:
            server.table(server.parse('table', 'series=nonexistent123'))
        self.assertEqual(ctx2.exception.code, 'unknown_series')

        text, _ = server.csv_text(server.parse('csv', f'series={sid}&level=state&state=CA&year=2022'))
        rows = list(csv.reader(io.StringIO(text)))
        self.assertGreater(len(rows), 1)
        self.assertEqual(rows[0][0], 'Program')


if __name__ == '__main__':
    unittest.main()
