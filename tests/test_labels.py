"""Checks for data/labels.json (scripts/labels.py). Run: ~/.venvs/census/bin/python -m unittest tests.test_labels"""
import json, pathlib, re, unittest
import duckdb

root = pathlib.Path(__file__).resolve().parent.parent
LABELS = json.loads((root / 'data/labels.json').read_text())
T = root / 'data/parquet/census.parquet'
COLS = dict(topic='grp', commodity='commodity', measure="stat || '|' || unit", breakdown='domain',
            category='domaincat', who='who', code='code')
# NASS abbreviations that must never reach a label
BANNED = re.compile(r'\b(GE|GT|LE|LT|EXCL|INCL|PCT|AVG|GOVT|MGMT|CWT|BU|SQ FT|GCFI|NOP|CCC|AG)\b')
ALLOWED_CAPS = {'USDA', 'NAICS'}


def texts(field):
    for kind, entries in LABELS.items():
        for key, e in entries.items():
            if field in e: yield kind, key, e[field]


class Labels(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        con = duckdb.connect()
        cls.values = {k: {r[0] for r in con.execute(f"SELECT DISTINCT {c} FROM '{T}' WHERE {c} IS NOT NULL").fetchall()}
                      for k, c in COLS.items()}

    def test_every_value_has_a_label(self):
        for kind, vals in self.values.items():
            missing = sorted(v for v in vals if not LABELS[kind].get(v, {}).get('label'))
            self.assertEqual(missing, [], f'{kind}: {len(missing)} values without a label')

    def test_no_nass_abbreviations(self):
        bad = [(k, key, t) for k, key, t in texts('label') if BANNED.search(t) or '&' in t]
        self.assertEqual(bad, [])

    def test_no_all_caps_words(self):
        bad = [(k, key, t) for k, key, t in texts('label')
               if any(w not in ALLOWED_CAPS for w in re.findall(r'\b[A-Z]{2,}\b', t))]
        self.assertEqual(bad, [])

    def test_no_em_dashes(self):
        for field in ('label', 'help', 'source'):
            bad = [(k, key) for k, key, t in texts(field) if '—' in t or '–' in t]
            self.assertEqual(bad, [], field)

    def test_sentence_case(self):
        bad = [(k, key, t) for k, key, t in texts('label') if t[:1].isalpha() and not t[:1].isupper()]
        self.assertEqual(bad, [])

    def test_every_help_cites_nass(self):
        for kind, key, h in texts('help'):
            src = LABELS[kind][key].get('source', '')
            self.assertTrue(src.startswith('NASS '), f'{kind} {key}: help without a NASS source')

    def test_orders(self):
        for kind in ('category', 'who'):
            for key, e in LABELS[kind].items():
                self.assertIsInstance(e.get('order'), int, f'{kind} {key}')

    def test_classes_sort_naturally(self):
        c = LABELS['category']
        def o(k): return c[k]['order']
        self.assertLess(o('FARM SALES: (LESS THAN 1,000 $)'), o('FARM SALES: (1,000 TO 2,499 $)'))
        self.assertLess(o('FARM SALES: (1,000 TO 2,499 $)'), o('FARM SALES: (2,500 TO 4,999 $)'))
        self.assertLess(o('FARM SALES: (500,000 TO 999,999 $)'), o('FARM SALES: (1,000,000 OR MORE $)'))
        self.assertLess(o('AREA OPERATED: (1.0 TO 9.9 ACRES)'), o('AREA OPERATED: (10.0 TO 49.9 ACRES)'))
        self.assertLess(o('AREA OPERATED: (180 TO 219 ACRES)'), o('AREA OPERATED: (1,000 TO 1,999 ACRES)'))
        self.assertLess(o('OPERATORS, PRINCIPAL: (PRIMARY OCCUPATION, FARMING, AGE LT 25)'),
                        o('OPERATORS, PRINCIPAL: (PRIMARY OCCUPATION, FARMING, AGE 25 TO 34)'))
        self.assertLess(o('OPERATORS, PRINCIPAL: (PRIMARY OCCUPATION, FARMING, AGE 55 TO 64)'),
                        o('OPERATORS, PRINCIPAL: (PRIMARY OCCUPATION, FARMING, AGE GE 65)'))
        self.assertLess(o('PRODUCERS: (1 PRODUCERS)'), o('PRODUCERS: (2 PRODUCERS)'))
        self.assertLess(o('PRODUCERS: (3 TO 4 PRODUCERS)'), o('PRODUCERS: (5 OR MORE PRODUCERS)'))

    def test_examples(self):
        self.assertEqual(LABELS['topic']['FRUIT & TREE NUTS']['label'], 'Fruit and tree nuts')
        self.assertEqual(LABELS['measure']['AREA HARVESTED|ACRES']['label'], 'Acres harvested')
        self.assertEqual(LABELS['breakdown']['FARM SALES']['label'], 'Farm sales class')
        self.assertEqual(LABELS['category']['FARM SALES: (10,000 TO 24,999 $)']['label'], '$10,000 to $24,999')
        self.assertEqual(LABELS['category']['PRODUCERS, PRINCIPAL: (SEX = FEMALE)']['label'], 'Female principal producer')
        self.assertEqual(LABELS['code']['(D)']['label'], 'Withheld')


if __name__ == '__main__':
    unittest.main()
