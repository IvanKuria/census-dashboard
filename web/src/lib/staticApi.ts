// In-browser DuckDB-Wasm API engine for 100% static GitHub Pages deployment.
// Reads catalog_series/geo/county.parquet and census.parquet via HTTP Range requests—never downloads all 66 MB at once.
import * as duckdb from '@duckdb/duckdb-wasm';
import type {
  Cell,
  ColsBy,
  Definition,
  Dim,
  Facets,
  FacetValue,
  Filters,
  RowsBy,
  Series,
  SeriesList,
  Suggestion,
  TableData,
  TableRow,
} from './api';
import { ApiError } from './errors';

const BASE = import.meta.env.BASE_URL;
const absUrl = (rel: string) => new URL(`${BASE}${rel.replace(/^\//, '')}`, location.origin).href;

const CENSUS_YEARS = [2002, 2007, 2012, 2017, 2022];
const LEVELS = ['national', 'state', 'county'] as const;
const GROUP_PREFIX = 'group:';
const STATIC_COLS: Record<string, string> = {
  topic: 'grp',
  commodity: 'commodity',
  measure: 'measure',
  who: 'who',
  breakdown: 'breakdown',
  series: 'series_id',
};
const FACET_DIMS: Dim[] = ['topic', 'commodity', 'measure', 'who', 'breakdown', 'level', 'year', 'state'];
const GROUPED: Dim[] = ['who', 'state', 'measure'];
const GROUP_WORD: Record<string, string> = { who: 'producer group', state: 'state', measure: 'measure' };

const RACES = [
  'American Indian or Alaska Native',
  'Asian',
  'Black or African American',
  'Native Hawaiian or Other Pacific Islander',
  'White',
  'More than one race',
];
const WHO_GROUPS: [string, string[]][] = [
  ['Sex', ['Female', 'Male']],
  ['Race', [...RACES, ...RACES.slice(0, 5).map(r => `${r} (alone or combined)`)]],
  ['Age', ['Under 35', '35 to 64', '65 and over']],
];
const REGIONS: [string, string[]][] = [
  ['Northeast', 'CT ME MA NH RI VT NJ NY PA'.split(' ')],
  ['Midwest', 'IL IN MI OH WI IA KS MN MO NE ND SD'.split(' ')],
  ['South', 'DE FL GA MD NC SC VA DC WV AL KY MS TN AR LA OK TX'.split(' ')],
  ['West', 'AZ CO ID MT NV NM UT WY AK CA HI OR WA'.split(' ')],
];
const MEASURE_KINDS: [string, (st: string) => boolean][] = [
  ['Area', st => st.startsWith('AREA')],
  ['Production and yield', st => ['PRODUCTION', 'YIELD', 'CAPACITY', 'TAPS', 'TREATED'].includes(st)],
  ['Sales and income', st => st.startsWith('SALES') || ['RECEIPTS', 'NET INCOME', 'GAIN', 'LOSS', 'ASSET VALUE'].includes(st)],
  ['Expenses', st => st === 'EXPENSE'],
  ['Inventory', st => ['INVENTORY', 'DEVICES'].includes(st)],
  ['Farms and people', st => ['OPERATIONS', 'PRODUCERS', 'OPERATORS', 'WORKERS', 'PERSONS IN HOUSEHOLD'].includes(st) || st.endsWith(', AVG')],
];

const WHO_WORDS: Record<string, string> = {
  Female: 'women woman female females womens lady ladies',
  Male: 'men man male males mens',
  Hispanic: 'hispanic hispanics latino latina latinas latinos latinx latine',
  'American Indian or Alaska Native': 'american-indian native-american alaska-native indigenous tribal',
  Asian: 'asian asian-american',
  'Black or African American': 'black african-american',
  'Native Hawaiian or Other Pacific Islander': 'native-hawaiian hawaiian pacific-islander',
  White: 'white',
  'More than one race': 'multiracial multi-race mixed-race two-or-more-races',
  'Under 35': 'young youth younger under-35 young-farmers young-producers',
  '35 to 64': 'middle-aged',
  '65 and over': 'older senior seniors elderly over-65 65-and-over',
  'New and beginning': 'new beginning beginner beginners new-and-beginning new-farmers beginning-farmers',
  Veterans: 'veteran veterans military vets vet',
};
const AMBIG_CODES = new Set('in or me hi ok oh de la al id ma pa co ne mo ga mt nd sd ct'.split(' '));
const STOP = new Set('a an and the of in on for by with to from at all data total number farms farm census us usa agriculture ag'.split(' '));
const SERIES_STOP = new Set('a an and the of in on for by with to from'.split(' '));
const CODE_HELP: Record<string, string> = {
  '(D)': 'Withheld to avoid disclosing data for individual operations.',
  '(Z)': 'Less than half of the unit shown.',
  '(NA)': 'Not available.',
  '(X)': 'Not applicable.',
  '(H)': 'Coefficient of variation is 99.95 percent or more.',
  '(L)': 'Coefficient of variation is less than 0.05 percent.',
};

interface LabelEntry { label?: string; unit?: string; help?: string; source?: string; order?: number }
type LabelsMap = Record<string, Record<string, LabelEntry>>;
interface StaticMeta {
  states: Record<string, [string, string]>;
  counties: Record<string, [string, string]>;
  fam_of: Record<string, string>;
  fam: Record<string, { key: string; domain: string; series: string[] }>;
  who_order: string[];
}
interface SeriesMeta {
  sid: string; short_desc: string; breakdown: string; unit: string;
  commodity: string; measure: string; grp: string; stat: string;
}

const groupName = (v: string) => (v.startsWith(GROUP_PREFIX) ? v.slice(GROUP_PREFIX.length) : null);

function stem(w: string): string {
  w = w.toLowerCase();
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('y')) return w.slice(0, -1);
  if (w.length > 4 && /(ses|xes|ches|shes|oes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

const words = (text: string) => (text || '').toLowerCase().match(/[a-z0-9]+(?:[-'][a-z0-9]+)*/g) ?? [];
const qTerms = (q: string, stop = SERIES_STOP) => words(q).filter(w => !stop.has(w) && w.length > 1).map(stem);

function titlePlace(name: string): string {
  let t = (name || '').toLowerCase().split(/\s+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
  t = t.replace(/\bMc([a-z])/g, (_, c) => `Mc${c.toUpperCase()}`);
  t = t.replace(/\b(Of|And|The|De|La|Du)\b/g, (m, _g, off) => (off ? m.toLowerCase() : m));
  return t.replace('Other (combined) Counties', 'Other counties (combined)');
}

function lowerFirst(s: string): string {
  if (!s) return s;
  const w = s.split(' ', 1)[0];
  if (['USDA', 'NAICS', 'American', 'Alaska', 'Christmas', 'Commodity', 'Hispanic', 'Latino', 'Spanish', 'Asian', 'African', 'Hawaiian', 'Pacific', 'Indian', 'Islander'].includes(w)) {
    return s;
  }
  return s[0].toLowerCase() + s.slice(1);
}

function plainNassText(s: string): string {
  if (!s) return '';
  return s
    .replace(/ & /g, ' and ')
    .replace(/&/g, ' and ')
    .replace(/\(EXCL ([^)]*)\)/gi, '(excluding $1)')
    .replace(/\bEXCL\b/gi, 'excluding')
    .replace(/\bINCL\b/gi, 'including')
    .replace(/\bGOVT\b/gi, 'government')
    .replace(/\bAG\b/gi, 'agricultural')
    .replace(/\bMGMT\b/gi, 'management')
    .replace(/\bAGE LT (\d+)\b/gi, 'age under $1')
    .replace(/\bAGE LE (\d+)\b/gi, 'age $1 or under')
    .replace(/\bAGE GE (\d+)\b/gi, 'age $1 and over')
    .replace(/\bAGE GT (\d+)\b/gi, 'age over $1')
    .replace(/\bLT (\d+)\b/gi, 'under $1')
    .replace(/\bLE (\d+)\b/gi, '$1 or under')
    .replace(/\bGE (\d+)\b/gi, '$1 and over')
    .replace(/\bGT (\d+)\b/gi, 'over $1')
    .replace(/\bAVG\b/gi, 'average')
    .replace(/\bPCT\b/gi, 'percent')
    .replace(/\bSQ FT\b/gi, 'square feet')
    .replace(/\bCWT\b/gi, 'hundredweight')
    .replace(/\bBU\b/gi, 'bushels')
    .replace(/\bGCFI\b/gi, 'gross cash farm income')
    .replace(/\bNOP\b/gi, 'National Organic Program')
    .replace(/\bCCC\b/gi, 'Commodity Credit Corporation')
    .replace('$ / OPERATION', 'dollars per farm')
    .replace('$ / ACRE', 'dollars per acre')
    .replace(/\bIN \$\b/gi, 'in dollars')
    .replace(/\s+/g, ' ')
    .trim();
}

const sqlStr = (s: string) => `'${s.replace(/'/g, "''")}'`;
const sqlIn = (vs: string[]) => `(${vs.map(sqlStr).join(',')})`;
const sqlIntIn = (vs: string[]) => `(${vs.map(v => Number(v)).filter(n => !Number.isNaN(n)).join(',')})`;

interface Engine {
  con: duckdb.AsyncDuckDBConnection;
  labels: LabelsMap;
  meta: StaticMeta;
  series: Map<string, SeriesMeta>;
  topicOf: Map<string, string>;
  whoOf: Map<string, string>;
  counts: Record<string, Map<string, number>>;
  groups: Record<string, Record<string, string[]>>;
  groupOf: Record<string, Map<string, string>>;
  sugIx: Map<string, [Dim, string][]>;
  sugNames: [string, [Dim, string]][];
  countyLoaded: boolean;
}

let enginePromise: Promise<Engine> | null = null;
let queryQueue: Promise<unknown> = Promise.resolve();

// Serialize queries on the single DuckDB-Wasm connection
function queued<T>(fn: () => Promise<T>): Promise<T> {
  const next = queryQueue.then(fn, fn);
  queryQueue = next.then(() => undefined, () => undefined);
  return next;
}

async function queryRows<T = Record<string, unknown>>(con: duckdb.AsyncDuckDBConnection, sql: string): Promise<T[]> {
  const res = await con.query(sql);
  return res.toArray().map(r => {
    const obj = r.toJSON() as Record<string, unknown>;
    for (const k of Object.keys(obj)) {
      if (typeof obj[k] === 'bigint') obj[k] = Number(obj[k]);
    }
    return obj as T;
  });
}

async function initEngine(): Promise<Engine> {
  const [labelsRes, metaRes] = await Promise.all([
    fetch(absUrl('data/labels.json')),
    fetch(absUrl('data/static_meta.json')),
  ]);
  if (!labelsRes.ok || !metaRes.ok) {
    throw new ApiError('offline', 'Could not load census metadata files.');
  }
  const [labels, meta] = (await Promise.all([labelsRes.json(), metaRes.json()])) as [LabelsMap, StaticMeta];

  const bundles = duckdb.getJsDelivrBundles();
  const bundle = await duckdb.selectBundle(bundles);
  const workerUrl = URL.createObjectURL(
    new Blob([`importScripts("${bundle.mainWorker}");`], { type: 'text/javascript' }),
  );
  const worker = new Worker(workerUrl);
  const logger = new duckdb.VoidLogger();
  const db = new duckdb.AsyncDuckDB(logger, worker);
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  URL.revokeObjectURL(workerUrl);

  // Register parquet files via HTTP Range protocol
  await db.registerFileURL('catalog_series.parquet', absUrl('data/catalog_series.parquet'), duckdb.DuckDBDataProtocol.HTTP, false);
  await db.registerFileURL('catalog_geo.parquet', absUrl('data/catalog_geo.parquet'), duckdb.DuckDBDataProtocol.HTTP, false);
  await db.registerFileURL('catalog_county.parquet', absUrl('data/catalog_county.parquet'), duckdb.DuckDBDataProtocol.HTTP, false);
  await db.registerFileURL('census.parquet', absUrl('data/census.parquet'), duckdb.DuckDBDataProtocol.HTTP, false);

  const con = await db.connect();

  await con.query(`CREATE TABLE units AS
    SELECT row_number() OVER (ORDER BY series_id, who)::INTEGER AS uid, series_id, who, sector, grp, commodity,
      "class", stat, unit, stat || '|' || unit AS measure, short_desc, domain AS breakdown, ncat, years, levels,
      nrows, nvalues,
      lower(short_desc || ' ' || domain || ' ' || grp || ' ' || who) AS search
    FROM 'catalog_series.parquet'`);

  await con.query(`CREATE TABLE geo AS
    SELECT u.uid, g.level, g.state, g.year::SMALLINT AS year, g.nrows
    FROM 'catalog_geo.parquet' g JOIN units u USING (series_id, who)`);

  // Attach fam column using precomputed fam_of from static_meta.json
  const famEntries = Object.entries(meta.fam_of);
  await con.query('CREATE TABLE famap (series_id VARCHAR, fam VARCHAR)');
  if (famEntries.length) {
    const chunk = 500;
    for (let i = 0; i < famEntries.length; i += chunk) {
      const vals = famEntries.slice(i, i + chunk).map(([s, f]) => `(${sqlStr(s)},${sqlStr(f)})`).join(',');
      await con.query(`INSERT INTO famap VALUES ${vals}`);
    }
  }
  await con.query('ALTER TABLE units ADD COLUMN fam VARCHAR');
  await con.query('UPDATE units SET fam = COALESCE((SELECT f.fam FROM famap f WHERE f.series_id = units.series_id), series_id)');

  // Load lookup maps + enrich units.search with plain-English labels
  const seriesRows = await queryRows<{
    series_id: string; short_desc: string; breakdown: string; unit: string;
    commodity: string; measure: string; grp: string; stat: string; who: string;
  }>(con, `SELECT series_id, any_value(short_desc) AS short_desc, any_value(breakdown) AS breakdown,
    any_value(unit) AS unit, any_value(commodity) AS commodity, any_value(measure) AS measure,
    any_value(grp) AS grp, any_value(stat) AS stat, any_value(who) AS who FROM units GROUP BY 1`);

  const series = new Map<string, SeriesMeta>();
  const topicOf = new Map<string, string>();
  const whoOf = new Map<string, string>();
  for (const r of seriesRows) {
    series.set(r.series_id, {
      sid: r.series_id, short_desc: r.short_desc, breakdown: r.breakdown, unit: r.unit,
      commodity: r.commodity, measure: r.measure, grp: r.grp, stat: r.stat,
    });
    topicOf.set(r.commodity, r.grp);
    whoOf.set(r.series_id, r.who);
  }

  // Enrich search column with plain labels (fast batched update)
  const unitRows = await queryRows<{
    uid: number; grp: string; commodity: string; measure: string; breakdown: string; who: string; short_desc: string;
  }>(con, 'SELECT uid, grp, commodity, measure, breakdown, who, short_desc FROM units');
  await con.query('CREATE TEMP TABLE smap (uid INTEGER, s VARCHAR)');
  const sChunk = 500;
  for (let i = 0; i < unitRows.length; i += sChunk) {
    const vals = unitRows.slice(i, i + sChunk).map(r => {
      const parts = [
        r.short_desc, r.breakdown, r.grp, r.who,
        labels.topic?.[r.grp]?.label ?? '',
        labels.commodity?.[r.commodity]?.label ?? '',
        labels.measure?.[r.measure]?.label ?? '',
        r.breakdown === 'TOTAL' ? '' : (labels.breakdown?.[r.breakdown]?.label ?? ''),
        labels.who?.[r.who]?.label ?? '',
        plainNassText(r.short_desc),
      ];
      return `(${r.uid},${sqlStr(parts.filter(Boolean).join(' ').toLowerCase())})`;
    }).join(',');
    await con.query(`INSERT INTO smap VALUES ${vals}`);
  }
  await con.query('UPDATE units SET search = smap.s FROM smap WHERE units.uid = smap.uid');
  await con.query('DROP TABLE smap');

  // Counts for suggestions
  const counts: Record<string, Map<string, number>> = {};
  for (const [d, col] of Object.entries(STATIC_COLS)) {
    if (d === 'series') continue;
    const rs = await queryRows<{ v: string; n: number }>(con, `SELECT ${col} AS v, count(DISTINCT series_id) AS n FROM units GROUP BY 1`);
    counts[d] = new Map(rs.map(r => [r.v, Number(r.n)]));
  }
  const stCounts = await queryRows<{ v: string; n: number }>(
    con, "SELECT g.state AS v, count(DISTINCT u.series_id) AS n FROM geo g JOIN units u USING (uid) WHERE g.state <> '' GROUP BY 1",
  );
  counts.state = new Map(stCounts.map(r => [r.v, Number(r.n)]));
  const yrCounts = await queryRows<{ v: number; n: number }>(
    con, 'SELECT g.year AS v, count(DISTINCT u.series_id) AS n FROM geo g JOIN units u USING (uid) GROUP BY 1',
  );
  counts.year = new Map(yrCounts.map(r => [String(r.v), Number(r.n)]));
  counts.county = new Map();

  // Groups
  const measures = [...counts.measure.keys()];
  const kinds: [string, string[]][] = MEASURE_KINDS.map(([k, test]) => [k, measures.filter(m => test(m.split('|')[0]))]);
  const rawGroups: Record<string, [string, string[]][]> = { who: WHO_GROUPS, state: REGIONS, measure: kinds };
  const have: Record<string, Set<string>> = {
    who: new Set(counts.who.keys()),
    state: new Set(Object.keys(meta.states)),
    measure: new Set(measures),
  };
  const groups: Record<string, Record<string, string[]>> = {};
  const groupOf: Record<string, Map<string, string>> = {};
  for (const d of GROUPED) {
    groups[d] = {};
    groupOf[d] = new Map();
    for (const [g, ms] of rawGroups[d]) {
      const kept = ms.filter(m => have[d].has(m));
      if (kept.length >= 2) {
        groups[d][g] = kept;
        for (const m of kept) groupOf[d].set(m, g);
      }
    }
  }

  // Suggester index
  const sugIx = new Map<string, [Dim, string][]>();
  const sugNames: [string, [Dim, string]][] = [];
  const addSug = (phrase: string, cand: [Dim, string], complete = true) => {
    const k = words(phrase.replace(/-/g, ' ')).map(stem).join(' ');
    if (!k) return;
    let arr = sugIx.get(k);
    if (!arr) { arr = []; sugIx.set(k, arr); }
    if (!arr.some(x => x[0] === cand[0] && x[1] === cand[1])) arr.push(cand);
    if (complete) sugNames.push([k, cand]);
  };

  for (const [d, phrases] of [
    ['who', { Race: 'race races racial', Sex: 'sex gender', Age: 'age ages' }],
    ['state', { Northeast: 'northeast', Midwest: 'midwest', South: 'south', West: 'west' }],
    ['measure', Object.fromEntries(Object.keys(groups.measure).map(g => [g, g.replace(/ and /g, ' ')]))],
  ] as [Dim, Record<string, string>][]) {
    for (const [g, ws] of Object.entries(phrases)) {
      if (groups[d]?.[g]) {
        addSug(g, [d, GROUP_PREFIX + g], false);
        for (const w of ws.split(' ')) addSug(w, [d, GROUP_PREFIX + g], false);
      }
    }
  }
  for (const [who, ws] of Object.entries(WHO_WORDS)) {
    for (const w of ws.split(' ')) addSug(w, ['who', who], false);
    addSug(who, ['who', who]);
  }
  for (const c of counts.commodity.keys()) {
    addSug(c, ['commodity', c]);
    const lab = labels.commodity?.[c]?.label;
    if (lab && lab !== c) addSug(lab, ['commodity', c]);
  }
  for (const t of counts.topic.keys()) {
    addSug(t.replace(/&/g, ' '), ['topic', t]);
    const lab = labels.topic?.[t]?.label;
    if (lab && lab !== t) addSug(lab, ['topic', t]);
  }
  for (const m of counts.measure.keys()) {
    addSug(m.split('|')[0], ['measure', m], false);
    const lab = labels.measure?.[m]?.label;
    if (lab && lab !== m) addSug(lab, ['measure', m], false);
  }
  for (const b of counts.breakdown.keys()) {
    if (b === 'TOTAL') continue;
    addSug(b, ['breakdown', b], false);
    const lab = labels.breakdown?.[b]?.label;
    if (lab && lab !== b) addSug(lab, ['breakdown', b], false);
  }
  for (const [a, [name]] of Object.entries(meta.states)) {
    addSug(name, ['state', a]);
    if (!AMBIG_CODES.has(a.toLowerCase())) addSug(a, ['state', a], false);
  }
  for (const [fips, [, name]] of Object.entries(meta.counties)) {
    if (fips.endsWith('998')) continue;
    addSug(name, ['county', fips]);
    addSug(`${name} county`, ['county', fips], false);
    addSug(`${name} co`, ['county', fips], false);
  }
  for (const y of CENSUS_YEARS) addSug(String(y), ['year', String(y)], false);

  return { con, labels, meta, series, topicOf, whoOf, counts, groups, groupOf, sugIx, sugNames, countyLoaded: false };
}

function getEngine(): Promise<Engine> {
  return (enginePromise ??= initEngine());
}

async function ensureCounty(E: Engine) {
  if (E.countyLoaded) return;
  await E.con.query(`CREATE TABLE cty AS
    SELECT u.uid, c.state, c.county_fips, c.county, c.year::SMALLINT AS year
    FROM 'catalog_county.parquet' c JOIN units u USING (series_id, who)`);
  E.countyLoaded = true;
}

function expandFilters(E: Engine, raw: Filters, q = ''): Filters & { q: string } {
  const f: Filters & { q: string } = { q };
  for (const [k, vs] of Object.entries(raw) as [Dim, string[] | undefined][]) {
    if (!vs?.length) continue;
    if (GROUPED.includes(k)) {
      const out: string[] = [];
      for (const v of vs) {
        const g = groupName(v);
        if (g && E.groups[k]?.[g]) out.push(...E.groups[k][g]);
        else out.push(v);
      }
      f[k] = [...new Set(out)];
    } else {
      f[k] = [...vs];
    }
  }
  return f;
}

function labelOf(E: Engine, dim: Dim, v: string): string {
  const g = groupName(v);
  if (g) return g;
  if (dim === 'topic') return E.labels.topic?.[v]?.label ?? v;
  if (dim === 'commodity') return E.labels.commodity?.[v]?.label ?? v;
  if (dim === 'measure') return E.labels.measure?.[v]?.label ?? v.replace('|', ', ');
  if (dim === 'who') return E.labels.who?.[v]?.label ?? v;
  if (dim === 'breakdown') return E.labels.breakdown?.[v]?.label ?? (v === 'TOTAL' ? 'TOTAL (no breakdown)' : v);
  if (dim === 'level') return v[0].toUpperCase() + v.slice(1);
  if (dim === 'state') return titlePlace(E.meta.states[v]?.[0] ?? v);
  if (dim === 'county') return titlePlace(E.meta.counties[v]?.[1] ?? v);
  return String(v);
}

function whoRank(E: Engine, v: string): number {
  const o = E.labels.who?.[v]?.order;
  if (typeof o === 'number') return o;
  const idx = E.meta.who_order.indexOf(v);
  return idx >= 0 ? idx : E.meta.who_order.length;
}

function seriesLabel(E: Engine, sid: string): string {
  const s = E.series.get(sid);
  if (!s) return sid;
  const lab = E.labels.commodity?.[s.commodity]?.label;
  let text: string;
  if (lab && s.short_desc.startsWith(s.commodity)) {
    text = lab + plainNassText(s.short_desc.slice(s.commodity.length)).toLowerCase();
  } else {
    const p = plainNassText(s.short_desc);
    text = p ? p[0].toUpperCase() + p.slice(1).toLowerCase() : s.short_desc;
  }
  if (s.breakdown !== 'TOTAL') text += `, by ${lowerFirst(labelOf(E, 'breakdown', s.breakdown))}`;
  return text;
}

function familyLabel(E: Engine, fid: string, whos: string[]): string {
  const fm = E.meta.fam[fid];
  const s0 = E.series.get(fm.series[0])!;
  const raw = fm.key.replace(', *', '').replace('*, ', '').replace('*', '');
  const lab = E.labels.commodity?.[s0.commodity]?.label;
  let text: string;
  if (lab && raw.startsWith(s0.commodity)) {
    text = lab + plainNassText(raw.slice(s0.commodity.length)).toLowerCase();
  } else {
    const p = plainNassText(raw);
    text = p ? p[0].toUpperCase() + p.slice(1).toLowerCase() : raw;
  }
  const gs = new Set(whos.map(w => E.groupOf.who.get(w)));
  const by = gs.size === 1 && !gs.has(undefined) ? [...gs][0]!.toLowerCase() : 'producer group';
  text += `, by ${by}`;
  if (fm.domain !== 'TOTAL') text += ` and ${lowerFirst(labelOf(E, 'breakdown', fm.domain))}`;
  return text;
}

function buildWhere(f: Filters & { q: string }) {
  const units = (skip?: Dim) => {
    const parts: string[] = [];
    for (const [d, col] of Object.entries(STATIC_COLS) as [Dim, string][]) {
      const vs = f[d];
      if (d !== skip && vs?.length) {
        if (d === 'series') parts.push(`(u.series_id IN ${sqlIn(vs)} OR u.fam IN ${sqlIn(vs)})`);
        else parts.push(`u.${col} IN ${sqlIn(vs)}`);
      }
    }
    for (const t of qTerms(f.q, SERIES_STOP)) {
      parts.push(`u.search LIKE ${sqlStr(`%${t}%`)}`);
    }
    return parts;
  };
  const geo = (skip?: Dim, alias = 'g') => {
    const parts: string[] = [];
    for (const d of ['level', 'state', 'year'] as const) {
      const vs = f[d];
      if (d !== skip && vs?.length) {
        parts.push(d === 'year' ? `${alias}.year IN ${sqlIntIn(vs)}` : `${alias}.${d} IN ${sqlIn(vs)}`);
      }
    }
    return parts;
  };
  const county = (skipYear = false) => {
    const vs = f.county;
    if (!vs?.length) return [];
    const parts = [`c.county_fips IN ${sqlIn(vs)}`];
    if (f.year?.length && !skipYear) parts.push(`c.year IN ${sqlIntIn(f.year)}`);
    if (f.level?.length && !f.level.includes('county')) parts.push('false');
    return parts;
  };
  const allUnits = (skip?: Dim) => {
    const parts = units(skip);
    const gp = geo(skip);
    if (gp.length) parts.push(`u.uid IN (SELECT g.uid FROM geo g WHERE ${gp.join(' AND ')})`);
    const cp = county(skip === 'year');
    if (cp.length && skip !== 'county') parts.push(`u.uid IN (SELECT c.uid FROM cty c WHERE ${cp.join(' AND ')})`);
    return parts.join(' AND ') || 'true';
  };
  return { units, geo, county, allUnits };
}

export async function staticFacets(raw: Filters): Promise<Facets> {
  return queued(async () => {
    const E = await getEngine();
    const f = expandFilters(E, raw);
    if (f.state?.length || f.county?.length) await ensureCounty(E);
    const W = buildWhere(f);
    const out: Partial<Record<Dim, FacetValue[]>> = {};

    for (const d of FACET_DIMS) {
      let sql: string;
      let col: string;
      if (d in STATIC_COLS) {
        const w = W.allUnits(d);
        col = `u.${STATIC_COLS[d]}`;
        sql = `SELECT ${col} AS v, count(DISTINCT u.series_id) AS n FROM units u WHERE ${w} GROUP BY 1`;
      } else {
        const up = W.units();
        const gp = W.geo(d);
        const cp = d !== 'state' ? W.county(d === 'year') : [];
        const parts = [...up, ...gp, ...(cp.length ? [`u.uid IN (SELECT c.uid FROM cty c WHERE ${cp.join(' AND ')})`] : [])];
        if (d === 'state') parts.push("g.state <> ''");
        col = `g.${d}`;
        sql = `SELECT ${col} AS v, count(DISTINCT u.series_id) AS n FROM geo g JOIN units u USING (uid) WHERE ${parts.join(' AND ') || 'true'} GROUP BY 1`;
      }
      const rows = await queryRows<{ v: string | number; n: number }>(E.con, sql);
      let items: FacetValue[] = rows.filter(r => r.n > 0).map(r => {
        const sv = String(r.v);
        const it: FacetValue = { value: sv, label: labelOf(E, d, sv), count: Number(r.n) };
        if (['topic', 'commodity', 'measure', 'who', 'breakdown'].includes(d)) {
          const e = E.labels[d]?.[sv];
          if (e?.help) it.help = e.help;
          if (e?.source) it.source = e.source;
        }
        if (d === 'commodity') it.topic = E.topicOf.get(sv);
        return it;
      });
      if (d === 'year') items.sort((a, b) => Number(b.value) - Number(a.value));
      else if (d === 'who') items.sort((a, b) => whoRank(E, a.value) - whoRank(E, b.value) || a.label.localeCompare(b.label));
      else if (d === 'level') items.sort((a, b) => LEVELS.indexOf(a.value as typeof LEVELS[number]) - LEVELS.indexOf(b.value as typeof LEVELS[number]));
      else items.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

      // Attach group entries
      if (GROUPED.includes(d) && Object.keys(E.groups[d]).length) {
        const gs = E.groups[d];
        const whens = Object.entries(gs).map(([g, ms]) => `WHEN ${col} IN ${sqlIn(ms)} THEN ${sqlStr(g)}`).join(' ');
        const rest = sql.slice(sql.indexOf(' FROM ') + 6).replace(/ GROUP BY 1$/, '');
        const gRows = await queryRows<{ g: string | null; n: number }>(E.con, `SELECT CASE ${whens} END AS g, count(DISTINCT u.series_id) AS n FROM ${rest} GROUP BY 1`);
        const gCount = new Map(gRows.filter(r => r.g).map(r => [r.g!, Number(r.n)]));
        const present = new Set(items.map(i => i.value));
        const merged: FacetValue[] = [];
        const placed = new Set<string>();
        for (const it of items) {
          const g = E.groupOf[d].get(it.value);
          if (g && gCount.has(g)) {
            const members = gs[g].filter(m => present.has(m));
            if (members.length >= 2) {
              if (!placed.has(g)) {
                placed.add(g);
                merged.push({
                  value: GROUP_PREFIX + g, label: g, count: gCount.get(g)!, kind: 'group',
                  members, help: `All ${members.length} together, side by side. Never added up.`,
                });
              }
              merged.push({ ...it, group: GROUP_PREFIX + g });
              continue;
            }
          }
          merged.push(it);
        }
        items = merged;
      }
      out[d] = items;
    }

    if (f.state?.length) {
      const up = W.units();
      const parts = [...up, `c.state IN ${sqlIn(f.state)}`];
      if (f.year?.length) parts.push(`c.year IN ${sqlIntIn(f.year)}`);
      if (f.level?.length && !f.level.includes('county')) parts.push('false');
      const cRows = await queryRows<{ v: string; n: number }>(
        E.con, `SELECT c.county_fips AS v, count(DISTINCT u.series_id) AS n FROM cty c JOIN units u USING (uid) WHERE ${parts.join(' AND ')} GROUP BY 1`,
      );
      out.county = cRows
        .filter(r => r.n > 0)
        .map(r => ({ value: r.v, label: labelOf(E, 'county', r.v), count: Number(r.n), state: E.meta.counties[r.v]?.[0] }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    }

    const totRows = await queryRows<{ n: number }>(E.con, `SELECT count(DISTINCT u.fam) AS n FROM units u WHERE ${W.allUnits()}`);
    return { series: Number(totRows[0]?.n ?? 0), facets: out };
  });
}

export async function staticSeries(raw: Filters, limit = 80, q = ''): Promise<SeriesList> {
  return queued(async () => {
    const E = await getEngine();
    const f = expandFilters(E, raw, q);
    if (f.county?.length) await ensureCounty(E);
    const W = buildWhere(f);
    const w = W.allUnits();
    const gp = W.geo('year').filter(p => !p.startsWith('g.level'));
    const terms = qTerms(f.q, SERIES_STOP);
    const score = terms.length ? terms.map(t => `(CASE WHEN lower(u.commodity) LIKE ${sqlStr(`${t}%`)} THEN 2 ELSE 0 END)`).join(' + ') : '0';

    const rows = await queryRows<{
      series_id: string; ncat: number; total: number; whos: string[]; years: number[] | null; levels: string[] | null;
    }>(E.con, `
      WITH m AS (SELECT u.* FROM units u WHERE ${w}),
      s AS (SELECT CASE WHEN count(DISTINCT series_id) = 1 THEN any_value(series_id) ELSE any_value(fam) END AS series_id,
              sum(ncat) AS ncat, sum(nvalues) AS nvalues, max(${score}) AS score,
              bool_or(breakdown = 'TOTAL') AS is_total, bool_or(who = 'All producers') AS all_prod, list(uid) AS uids,
              list(DISTINCT who) AS whos, min(length(short_desc)) AS namelen
            FROM m u GROUP BY fam),
      page AS (SELECT s.*, count(*) OVER () AS total,
                 row_number() OVER (ORDER BY s.score DESC, s.is_total DESC, s.all_prod DESC, s.namelen, s.nvalues DESC, s.series_id) AS ord
               FROM s ORDER BY ord LIMIT ${limit})
      SELECT p.series_id, any_value(p.ncat) AS ncat, any_value(p.total) AS total, any_value(p.whos) AS whos,
        list(DISTINCT g.year ORDER BY g.year DESC) FILTER (WHERE g.year IS NOT NULL) AS years,
        list(DISTINCT g.level) FILTER (WHERE g.level IS NOT NULL) AS levels
      FROM page p, unnest(p.uids) AS x(uid)
      LEFT JOIN geo g ON g.uid = x.uid ${gp.length ? `AND ${gp.join(' AND ')}` : ''}
      GROUP BY p.series_id, p.ord ORDER BY p.ord`);

    const total = rows.length
      ? Number(rows[0].total)
      : Number((await queryRows<{ n: number }>(E.con, `SELECT count(DISTINCT u.fam) AS n FROM units u WHERE ${w}`))[0]?.n ?? 0);

    const items: Series[] = rows.map(r => {
      const years = Array.from(r.years ?? []).map(Number);
      const levels = Array.from(r.levels ?? []).sort((a, b) => LEVELS.indexOf(a as typeof LEVELS[number]) - LEVELS.indexOf(b as typeof LEVELS[number]));
      if (E.meta.fam[r.series_id]) {
        const fm = E.meta.fam[r.series_id];
        const s0 = E.series.get(fm.series[0])!;
        const whos = Array.from(r.whos ?? []);
        return {
          id: r.series_id, label: familyLabel(E, r.series_id, whos),
          nass: { short_desc: fm.key, domain: fm.domain },
          unit: E.labels.measure?.[s0.measure]?.unit ?? s0.unit,
          years, levels, categories: Number(r.ncat),
          members: [...whos].sort((a, b) => whoRank(E, a) - whoRank(E, b)).map(w => labelOf(E, 'who', w)),
        };
      }
      const s = E.series.get(r.series_id)!;
      return {
        id: r.series_id, label: seriesLabel(E, r.series_id),
        nass: { short_desc: s.short_desc, domain: s.breakdown },
        unit: E.labels.measure?.[s.measure]?.unit ?? s.unit,
        years, levels, categories: Number(r.ncat),
      };
    });
    return { total, items };
  });
}

export async function staticSuggest(q: string, limit = 12): Promise<Suggestion[]> {
  if (!q.trim()) return [];
  const E = await getEngine();
  const raw = words(q.replace(/\//g, ' '));
  const toks = raw.map(stem);
  const spans: { k: string; cands: [Dim, string][]; narrowed?: boolean }[] = [];

  let i = 0;
  while (i < toks.length) {
    let matched = false;
    for (let n = Math.min(5, toks.length - i); n > 0; n--) {
      const k = toks.slice(i, i + n).join(' ');
      const hit = E.sugIx.get(k);
      if (hit) {
        spans.push({ k, cands: [...hit] });
        i += n;
        matched = true;
        break;
      }
    }
    if (!matched) {
      const code = (raw[i] ?? '').toUpperCase();
      if (/^[A-Z]{2}$/.test(code) && E.meta.states[code] && spans.length &&
          spans[spans.length - 1].cands.some(c => c[0] === 'county' && E.meta.counties[c[1]]?.[0] === code)) {
        spans.push({ k: code.toLowerCase(), cands: [['state', code]] });
        i += 1;
        continue;
      }
      if (!STOP.has(toks[i]) && i === toks.length - 1 && toks[i].length >= 2) {
        const pre = toks[i];
        const hits = E.sugNames.filter(([k]) => k.startsWith(pre) || ` ${k}`.includes(` ${pre}`)).map(([, c]) => c);
        if (hits.length) spans.push({ k: `${pre}*`, cands: hits });
      }
      i += 1;
    }
  }

  const statesNamed = new Set(spans.flatMap(sp => sp.cands.filter(c => c[0] === 'state').map(c => c[1])));
  for (const sp of spans) {
    const cty = sp.cands.filter(c => c[0] === 'county');
    const narrowed = cty.filter(c => statesNamed.has(E.meta.counties[c[1]]?.[0]));
    if (narrowed.length) {
      sp.cands = [...sp.cands.filter(c => c[0] !== 'county'), ...narrowed];
      sp.narrowed = true;
    }
  }
  if (spans.some(sp => sp.narrowed)) {
    const narrowedStates = new Set(
      spans.filter(sp => sp.narrowed).flatMap(sp => sp.cands.filter(c => c[0] === 'county').map(c => E.meta.counties[c[1]]?.[0])),
    );
    for (const sp of spans) {
      if (!sp.narrowed && sp.cands.length && sp.cands.every(c => c[0] === 'state' && narrowedStates.has(c[1]))) {
        sp.cands = [];
      }
    }
  }

  const dimOrd: Record<string, number> = { who: 0, commodity: 1, state: 2, county: 3, year: 4, topic: 5, measure: 6, breakdown: 7 };
  const makeCand = ([dim, v]: [Dim, string]): Suggestion => {
    const g = groupName(v);
    if (g) {
      const members = E.groups[dim]?.[g] ?? [];
      const maxC = Math.max(0, ...members.map(m => E.counts[dim]?.get(m) ?? 0));
      return { dim, value: v, label: g, detail: `All ${members.length} ${GROUP_WORD[dim]}s, side by side`, count: maxC };
    }
    const detail =
      dim === 'county' ? `County, ${titlePlace(E.meta.states[E.meta.counties[v]?.[0]]?.[0] ?? '')}` :
      dim === 'state' ? 'State' :
      dim === 'commodity' ? labelOf(E, 'topic', E.topicOf.get(v) ?? '') :
      dim === 'who' ? 'Producer group' :
      dim === 'measure' ? 'Measure' :
      dim === 'breakdown' ? 'Breakdown' :
      dim === 'topic' ? 'Topic' : 'Census year';
    const out: Suggestion = { dim, value: v, label: labelOf(E, dim, v), detail, count: E.counts[dim]?.get(v) ?? 0 };
    if (dim === 'county') out.state = E.meta.counties[v]?.[0];
    return out;
  };

  const lists = spans.map(sp => {
    const uniq = new Map<string, [Dim, string]>();
    for (const c of sp.cands) uniq.set(`${c[0]}:${c[1]}`, c);
    let ranked = [...uniq.values()].sort(
      (a, b) => (dimOrd[a[0]] ?? 9) - (dimOrd[b[0]] ?? 9) || (E.counts[b[0]]?.get(b[1]) ?? 0) - (E.counts[a[0]]?.get(a[1]) ?? 0),
    );
    if (sp.k.endsWith('*')) ranked = ranked.slice(0, 8);
    return ranked.map(makeCand);
  });

  const out: Suggestion[] = [];
  const seen = new Set<string>();
  for (let depth = 0; out.length < limit && lists.some(l => depth < l.length); depth++) {
    for (const l of lists) {
      if (depth < l.length && out.length < limit) {
        const c = l[depth];
        const key = `${c.dim}:${c.value}`;
        if (!seen.has(key)) { seen.add(key); out.push(c); }
      }
    }
  }
  return out;
}

interface RawRec {
  level: string; state: string; state_name: string; state_fips: string;
  county: string | null; county_fips: string | null; year: number;
  domaincat: string; who: string; value: number | null; code: string | null; cv: number | null;
  sector: string; commodity: string; short_desc: string; domain: string;
  _catlabel?: string;
}

function catLabel(E: Engine, dc: string, domain: string): string {
  const lab = E.labels.category?.[dc]?.label;
  if (lab) return lab;
  if (dc === 'NOT SPECIFIED') return 'Total';
  return dc.startsWith(`${domain}: `) ? dc.slice(domain.length + 2) : dc;
}

function catSortKey(E: Engine, dc: string, wRank: number): [number, number, number, string] {
  const ord = E.labels.category?.[dc]?.order;
  if (typeof ord === 'number') return [wRank, 0, ord, dc];
  if (dc === 'NOT SPECIFIED') return [wRank, -1, 0, dc];
  const inner = dc.split(': (')[1] ?? dc;
  const nums = (inner.match(/\d[\d,]*\.?\d*/g) ?? []).map(x => Number(x.replace(/,/g, '')));
  const lead = /LESS THAN|\bLT\b|UNDER/.test(inner) ? -1 : (nums[0] ?? 1e18);
  return [wRank, 1, lead, dc];
}

function placeOf(r: RawRec): { sort: string; row: TableRow } {
  if (r.level === 'national') {
    return { sort: '0|US', row: { key: 'US', label: 'United States', kind: 'national', state: 'US' } };
  }
  if (r.level === 'state') {
    const label = titlePlace(r.state_name);
    return { sort: `1|${label}`, row: { key: r.state, label, kind: 'state', fips: r.state_fips, state: r.state } };
  }
  const other = (r.county_fips ?? '').endsWith('998');
  const name = titlePlace(r.county ?? '');
  return {
    sort: `2|${titlePlace(r.state_name)}|${other ? '1' : '0'}|${name}`,
    row: { key: r.county_fips ?? name, label: name, kind: 'county', fips: other ? undefined : (r.county_fips ?? undefined), state: r.state },
  };
}

async function fetchTableRecs(E: Engine, f: Filters & { q: string }) {
  const sids = f.series ?? [];
  if (sids.length !== 1) throw new ApiError('bad_request', 'Pick exactly one statistic for a table.');
  const sid = sids[0];
  const fam = E.meta.fam[sid];
  let members: string[] = [];
  if (fam) {
    members = fam.series.filter(m => !f.who?.length || f.who.includes(E.whoOf.get(m) ?? ''));
    if (!members.length) throw new ApiError('not_found', 'None of the picked producer groups has this statistic.');
  } else if (!E.series.has(sid)) {
    throw new ApiError('not_found', `There is no statistic with id "${sid}".`);
  }

  const parts = [fam ? `series_id IN ${sqlIn(members)}` : `series_id = ${sqlStr(sid)}`];
  if (f.level?.length) parts.push(`lower(level) IN ${sqlIn(f.level)}`);
  if (f.state?.length) parts.push(`state IN ${sqlIn(f.state)}`);
  if (f.county?.length) parts.push(`county_fips IN ${sqlIn(f.county)}`);
  if (f.who?.length) parts.push(`who IN ${sqlIn(f.who)}`);
  if (f.year?.length) parts.push(`year IN ${sqlIntIn(f.year)}`);

  const recs = await queryRows<RawRec>(E.con, `
    SELECT lower(level) AS level, state, state_name, state_fips, county, county_fips, year, domaincat, who,
      value, code, cv, sector, commodity, short_desc, domain
    FROM 'census.parquet' WHERE ${parts.join(' AND ')} LIMIT 200001`);

  if (recs.length > 200_000) throw new ApiError('too_large', 'This selection has more than 200,000 numbers.');
  if (fam) {
    const s0 = E.series.get(fam.series[0])!;
    for (const r of recs) {
      r._catlabel = labelOf(E, 'who', r.who) + (r.domaincat === 'NOT SPECIFIED' ? '' : `, ${catLabel(E, r.domaincat, fam.domain)}`);
      r.domaincat = r.who + (r.domaincat === 'NOT SPECIFIED' ? '' : ` | ${r.domaincat}`);
    }
    return { recs, s: { ...s0, sid, short_desc: fam.key, breakdown: fam.domain }, isFam: true };
  }
  return { recs, s: E.series.get(sid)!, isFam: false };
}

export async function staticTable(raw: Filters, rowsBy: RowsBy, colsBy: ColsBy): Promise<TableData> {
  return queued(async () => {
    if (rowsBy === colsBy) throw new ApiError('bad_request', `Rows and columns cannot both be ${rowsBy}.`);
    const E = await getEngine();
    const f = expandFilters(E, raw);
    const { recs, s, isFam } = await fetchTableRecs(E, f);

    const famLab = new Map<string, string>();
    if (isFam) for (const r of recs) if (r._catlabel) famLab.set(r.domaincat, r._catlabel);
    const catLab = (c: string) => (isFam ? (famLab.get(c) ?? c) : catLabel(E, c, s.breakdown));

    const places = new Map<string, { sort: string; row: TableRow }>();
    const yearsSet = new Set<number>();
    const cats = new Map<string, string>();
    for (const r of recs) {
      const p = placeOf(r);
      places.set(p.row.key, p);
      yearsSet.add(r.year);
      cats.set(r.domaincat, r.who);
    }

    const placeKeys = [...places.keys()].sort((a, b) => places.get(a)!.sort.localeCompare(places.get(b)!.sort));
    const yearKeys = [...yearsSet].sort((a, b) => a - b);
    const catKeys = [...cats.keys()].sort((a, b) => {
      const ka = catSortKey(E, a, whoRank(E, cats.get(a)!));
      const kb = catSortKey(E, b, whoRank(E, cats.get(b)!));
      return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2] || ka[3].localeCompare(kb[3]);
    });
    const axes: Record<'place' | 'year' | 'category', (string | number)[]> = {
      place: placeKeys, year: yearKeys, category: catKeys,
    };
    const extra = (['place', 'year', 'category'] as const).filter(d => d !== rowsBy && d !== colsBy && axes[d].length > 1);

    const colKeys: (string | number)[] = colsBy === 'none' ? ['_'] : axes[colsBy];
    const cols = colsBy === 'none'
      ? [{ key: 'value', label: E.labels.measure?.[s.measure]?.label ?? s.unit }]
      : colKeys.map(c => ({ key: String(c), label: colsBy === 'year' ? String(c) : catLab(String(c)) }));

    let rowKeys: (string | number)[][] = axes[rowsBy].map(a => [a]);
    for (const d of extra) rowKeys = rowKeys.flatMap(rk => axes[d].map(b => [...rk, b]));

    const keyOf = (r: RawRec, d: 'place' | 'year' | 'category') =>
      d === 'place' ? placeOf(r).row.key : d === 'year' ? r.year : r.domaincat;
    const describe = (d: 'place' | 'year' | 'category', v: string | number): TableRow => {
      if (d === 'place') return { ...places.get(String(v))!.row };
      if (d === 'year') return { key: String(v), label: String(v), kind: 'year' };
      return { key: String(v), label: catLab(String(v)), kind: 'category' };
    };

    const cellAt = new Map<string, Cell>();
    const present = new Set<string>();
    for (const r of recs) {
      const rk = [keyOf(r, rowsBy), ...extra.map(d => keyOf(r, d))].join('\x1f');
      const ck = colsBy === 'none' ? '_' : String(keyOf(r, colsBy));
      cellAt.set(`${rk}\x1e${ck}`, { value: r.value, code: r.code, cv: r.cv });
      present.add(rk);
    }
    rowKeys = rowKeys.filter(rk => present.has(rk.join('\x1f')));
    const empty: Cell = { value: null, code: null, cv: null };
    const outRows: TableRow[] = rowKeys.map(rk => {
      const row = describe(rowsBy, rk[0]);
      if (extra.length) {
        const subs = extra.map((d, idx) => describe(d, rk[idx + 1]));
        row.key = rk.join('|');
        row.label = [row.label, ...subs.map(x => x.label)].join(', ');
      }
      return row;
    });
    const cells: Cell[][] = rowKeys.map(rk => {
      const rkStr = rk.join('\x1f');
      return colKeys.map(ck => cellAt.get(`${rkStr}\x1e${String(ck)}`) ?? empty);
    });

    // Parent benchmark total row (published parent total, never a sum)
    let total: Cell[] | undefined;
    let totalLabel: string | undefined;
    if (!isFam && !extra.length && recs.length && rowsBy === 'place') {
      const lvSet = new Set(recs.map(r => r.level));
      const stSet = new Set(recs.map(r => r.state));
      let parent: string | null = null;
      let pf: string | null = null;
      if (lvSet.size === 1 && lvSet.has('state')) { parent = 'NATIONAL'; totalLabel = 'United States'; }
      else if (lvSet.size === 1 && lvSet.has('county') && stSet.size === 1) {
        pf = [...stSet][0];
        parent = 'STATE';
        totalLabel = titlePlace(E.meta.states[pf]?.[0] ?? pf);
      }
      if (parent) {
        const tp = [`series_id = ${sqlStr(s.sid)}`, `level = ${sqlStr(parent)}`];
        if (pf) tp.push(`state = ${sqlStr(pf)}`);
        if (f.who?.length) tp.push(`who IN ${sqlIn(f.who)}`);
        if (f.year?.length) tp.push(`year IN ${sqlIntIn(f.year)}`);
        const got = await queryRows<{ year: number; domaincat: string; value: number | null; code: string | null; cv: number | null }>(
          E.con, `SELECT year, domaincat, value, code, cv FROM 'census.parquet' WHERE ${tp.join(' AND ')}`,
        );
        const at = new Map<string, Cell>();
        for (const g of got) {
          const k = colsBy === 'year' ? String(g.year) : colsBy === 'category' ? g.domaincat : '_';
          at.set(k, { value: g.value, code: g.code, cv: g.cv });
        }
        const uniqPairs = new Set(got.map(g => `${g.year}|${g.domaincat}`)).size;
        if (got.length && uniqPairs === at.size) {
          total = colKeys.map(k => at.get(String(k)) ?? empty);
        } else {
          totalLabel = undefined;
        }
      }
    }

    // Codes, notes, and NASS Appendix B definitions
    const codesArr = [...new Set(recs.map(r => r.code).filter((c): c is string => !!c))].sort();
    const codes: NonNullable<TableData['codes']> = {};
    const notes: string[] = [];
    for (const c of codesArr) {
      const e = E.labels.code?.[c];
      const hlp = e?.help ?? CODE_HELP[c] ?? 'A NASS code; see the census appendix.';
      codes[c] = { label: e?.label ?? c, help: hlp, ...(e?.source ? { source: e.source } : {}) };
      notes.push(`${c}: ${hlp}`);
    }
    if (recs.some(r => r.cv !== null)) notes.push('CV is the coefficient of variation, in percent: a measure of how precise an estimate is.');
    if (extra.length) notes.push(`Rows also split by ${extra.join(' and ')} because more than one was picked.`);
    if (!recs.length) notes.push('NASS published no numbers for this statistic with these picks.');
    if (isFam) notes.push('Each producer group is its own NASS statistic, shown side by side. They are not added up.');

    const definitions: Definition[] = [];
    const seenDef = new Set<string>();
    for (const [sec, val] of [['topic', s.grp], ['commodity', s.commodity], ['measure', s.measure], ['breakdown', s.breakdown]] as const) {
      const e = E.labels[sec]?.[val];
      if (e?.help && !seenDef.has(e.help)) {
        seenDef.add(e.help);
        definitions.push({ term: e.label ?? val, help: e.help, source: e.source });
      }
    }
    for (const wv of [...new Set(cats.values())].sort((a, b) => whoRank(E, a) - whoRank(E, b))) {
      const e = E.labels.who?.[wv];
      if (e?.help && !seenDef.has(e.help)) {
        seenDef.add(e.help);
        definitions.push({ term: e.label ?? wv, help: e.help, source: e.source });
      }
    }

    const kinds = new Set([...places.values()].map(p => p.row.kind));
    let where = '';
    if (f.county?.length === 1 && places.size === 1) {
      const p = [...places.values()][0].row;
      where = `${p.label}, ${titlePlace(E.meta.states[p.state ?? '']?.[0] ?? p.state ?? '')}`;
    } else if (kinds.has('county') && f.state?.length === 1) {
      where = `${titlePlace(E.meta.states[f.state[0]]?.[0] ?? f.state[0])} counties`;
    } else if (kinds.size === 1 && kinds.has('state') && places.size === 1) {
      where = [...places.values()][0].row.label;
    } else if (kinds.size === 1 && kinds.has('national')) {
      where = 'United States';
    } else if (kinds.size === 1) {
      where = kinds.has('state') ? 'by state' : kinds.has('county') ? 'by county' : '';
    }

    const baseTitle = isFam ? familyLabel(E, s.sid, [...cats.values()]) : seriesLabel(E, s.sid);
    const title = baseTitle + (where ? `, ${where}` : '') + (yearKeys.length ? `, ${yearKeys.join(', ')}` : '');

    return {
      id: s.sid,
      title,
      nass: {
        short_desc: s.short_desc,
        domain: s.breakdown,
        ...(isFam ? { short_descs: [...new Set(recs.map(r => r.short_desc))].sort() } : {}),
      },
      unit: s.unit,
      rows: outRows,
      cols,
      cells,
      codes,
      definitions,
      ...(total ? { total, total_label: totalLabel } : {}),
      quickstats_url: 'https://quickstats.nass.usda.gov/',
      notes,
    };
  });
}

export async function staticCsvText(raw: Filters): Promise<{ text: string; name: string }> {
  return queued(async () => {
    const E = await getEngine();
    const f = expandFilters(E, raw);
    const { recs, s } = await fetchTableRecs(E, f);
    const esc = (v: string | number | null | undefined) => {
      const str = v == null ? '' : String(v);
      return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    };
    const lines = [
      ['Program', 'Year', 'Geo Level', 'State', 'State ANSI', 'County', 'County ANSI', 'Commodity', 'Data Item',
       'Domain', 'Domain Category', 'Producer group', 'Value', 'CV (%)'].join(','),
    ];
    for (const r of recs) {
      lines.push([
        'CENSUS', r.year, r.level.toUpperCase(), r.state_name, r.state_fips, r.county ?? '',
        (r.county_fips ?? '').slice(2), r.commodity, r.short_desc, r.domain, r.domaincat, r.who,
        r.code ?? (r.value == null ? '' : r.value), r.cv == null ? '' : r.cv.toFixed(1),
      ].map(esc).join(','));
    }
    const name = `${s.short_desc.slice(0, 60).replace(/[^\w]+/g, '_')}_nass.csv`;
    return { text: lines.join('\r\n'), name };
  });
}
