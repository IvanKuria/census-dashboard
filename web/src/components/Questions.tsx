import type { Dim, FacetValue, Facets, Filters, SeriesList } from '@/lib/api';
import { cn } from '@/lib/utils';
import { TreeColumn, type Node } from './TreeColumn';
import { PlaceAvatar } from './PlaceAvatar';

// Four questions instead of NASS's ten columns: What, Who, Where, When. Each is a short tree, so any of them can be
// answered at any level ("Race" or "Asian", "West" or "California"). NASS's own layers (topic, geography level)
// live inside the trees; measure, breakdown and the exact statistic are asked only when they still differ (WhichOne).

export const TITLES: Record<Dim, string> = {
  topic: 'Topic', commodity: 'Crop or item', measure: 'Measure', who: 'Producers', breakdown: 'Breakdown',
  series: 'Statistic', level: 'Geography', state: 'State', county: 'County', year: 'Year',
};

type Set = (f: Filters) => void;
const vals = (f: Filters, d: Dim) => f[d] ?? [];
const without = (xs: string[], ys: string[]) => xs.filter(x => !ys.includes(x));
const put = (f: Filters, ch: Partial<Filters>): Filters => ({ ...f, ...ch });

// ---- a grouped list in one dim (Producers: Race > Asian; State: West > California) ------------------------
function grouped(f: Filters, d: Dim, items: FacetValue[], extra?: (v: FacetValue) => Partial<Node>, childrenOf?: (v: FacetValue) => Node[] | undefined) {
  const sel = vals(f, d);
  const groups = items.filter(i => i.kind === 'group');
  const member = (v: FacetValue, g?: FacetValue): Node => ({
    key: `${d}:${v.value}`, label: v.label, count: v.count, ...extra?.(v),
    state: sel.includes(v.value) ? 'on' : g && sel.includes(g.value) ? 'implied' : 'off',
    children: childrenOf?.(v),
  });
  const nodes: Node[] = [];
  for (const i of items) {
    if (i.kind === 'group') {
      const kids = items.filter(m => m.group === i.value).map(m => member(m, i));
      nodes.push({
        key: `${d}:${i.value}`, label: i.label, count: i.count, detail: i.help, children: kids,
        state: sel.includes(i.value) ? 'on' : kids.some(k => k.state === 'on') ? 'some' : 'off',
      });
    } else if (!i.group || !groups.some(g => g.value === i.group)) nodes.push(member(i));
  }
  return nodes;
}
// Click handlers for a grouped dim. Unticking one member of a picked group keeps the rest of the group.
function groupedActions(f: Filters, set: Set, d: Dim, items: FacetValue[], also: Partial<Filters> = {}) {
  const value = (n: Node) => n.key.slice(d.length + 1);
  const groupOf = (v: string) => items.find(i => i.value === v)?.group;
  const membersOf = (g: string) => items.filter(i => i.group === g).map(i => i.value);
  return {
    name(n: Node) {
      const v = value(n), sel = vals(f, d);
      set(put(f, { [d]: sel.length === 1 && sel[0] === v ? [] : [v], ...also }));
    },
    box(n: Node) {
      const v = value(n), sel = vals(f, d), g = groupOf(v);
      if (g && sel.includes(g)) return set(put(f, { [d]: [...without(sel, [g]), ...without(membersOf(g), [v])], ...also }));
      if (items.find(i => i.value === v)?.kind === 'group') {
        return set(put(f, { [d]: sel.includes(v) ? without(sel, [v]) : [...without(sel, membersOf(v)), v], ...also }));
      }
      set(put(f, { [d]: sel.includes(v) ? without(sel, [v]) : [...sel, v], ...also }));
    },
  };
}

// ---- What: topic > crop or item -------------------------------------------------------------------------
function what(f: Filters, set: Set, facets?: Facets) {
  if (!facets) return { nodes: undefined, name: () => {}, box: () => {} };
  const topics = facets.facets.topic ?? [], crops = facets.facets.commodity ?? [];
  const selT = vals(f, 'topic'), selC = vals(f, 'commodity');
  const nodes: Node[] = topics.map(t => {
    const kids: Node[] = crops.filter(c => c.topic === t.value).map(c => ({
      key: `commodity:${c.value}`, label: c.label, count: c.count,
      state: selC.includes(c.value) ? 'on' : selT.includes(t.value) ? 'implied' : 'off',
    }));
    return {
      key: `topic:${t.value}`, label: t.label, count: t.count, children: kids,
      state: selT.includes(t.value) ? 'on' : kids.some(k => k.state === 'on') ? 'some' : 'off',
    };
  });
  const topicOf = (c: string) => crops.find(x => x.value === c)?.topic;
  return {
    nodes,
    name(n: Node) {
      const [d, v] = [n.key.split(':')[0] as Dim, n.key.slice(n.key.indexOf(':') + 1)];
      if (d === 'topic') set(put(f, { topic: selT.length === 1 && selT[0] === v && !selC.length ? [] : [v], commodity: [] }));
      else set(put(f, { commodity: selC.length === 1 && selC[0] === v ? [] : [v], topic: [] }));
    },
    box(n: Node) {
      const [d, v] = [n.key.split(':')[0] as Dim, n.key.slice(n.key.indexOf(':') + 1)];
      if (d === 'topic') {
        const mine = crops.filter(c => c.topic === v).map(c => c.value);
        return set(put(f, { topic: selT.includes(v) ? without(selT, [v]) : [...selT, v], commodity: without(selC, mine) }));
      }
      const t = topicOf(v);
      if (t && selT.includes(t)) {
        const rest = crops.filter(c => c.topic === t && c.value !== v).map(c => c.value);
        return set(put(f, { topic: without(selT, [t]), commodity: [...selC, ...rest] }));
      }
      set(put(f, { commodity: selC.includes(v) ? without(selC, [v]) : [...selC, v] }));
    },
  };
}

// ---- Where: United States > region > state > county -------------------------------------------------------
function where(f: Filters, set: Set, facets?: Facets) {
  if (!facets) return { nodes: undefined, name: () => {}, box: () => {} };
  const states = facets.facets.state ?? [], counties = facets.facets.county ?? [];
  const levels = (facets.facets.level ?? []).map(l => l.value);
  const selS = vals(f, 'state'), selC = vals(f, 'county'), lv = vals(f, 'level');
  const national = lv.length === 1 && lv[0] === 'national';
  const countiesOf = (st: string): Node[] | undefined => {
    if (!selS.includes(st)) return undefined;
    const mine = counties.filter(c => c.state === st);
    if (!mine.length) return undefined;
    const all = lv.includes('county') && !selC.some(c => mine.some(m => m.value === c));
    return [
      { key: `allc:${st}`, label: 'All counties', detail: 'One row per county', state: all ? 'on' : 'off' },
      ...mine.map(c => ({ key: `county:${c.value}`, label: c.label, count: c.count, state: selC.includes(c.value) ? 'on' : all ? 'implied' : 'off',
        avatar: <PlaceAvatar id={c.value} size={18} /> } as Node)),
    ];
  };
  const stateNodes = grouped(f, 'state', states, v => (v.kind ? {} : { avatar: <PlaceAvatar id={v.value} size={18} />, emptyNote: levels.includes('county') ? 'Pick it to list its counties' : undefined }), v => (v.kind ? undefined : countiesOf(v.value)));
  const nodes: Node[] = [
    ...(levels.includes('national') ? [{ key: 'us', label: 'United States', detail: 'The national total', state: national ? 'on' : 'off' } as Node] : []),
    ...stateNodes,
  ];
  const ga = groupedActions(f, set, 'state', states, { county: [], level: [] });
  const stateOfCounty = (c: string) => counties.find(x => x.value === c)?.state;
  return {
    nodes,
    name(n: Node) {
      if (n.key === 'us') return set(put(f, { level: national ? [] : ['national'], state: [], county: [] }));
      if (n.key.startsWith('allc:')) { const st = n.key.slice(5); return set(put(f, { state: [st], county: [], level: ['county'] })); }
      if (n.key.startsWith('county:')) {
        const c = n.key.slice(7), st = stateOfCounty(c)!;
        return set(put(f, { county: selC.length === 1 && selC[0] === c ? [] : [c], state: selS.includes(st) ? selS : [st], level: ['county'] }));
      }
      ga.name(n);
    },
    box(n: Node) {
      if (n.key === 'us') return this.name(n);
      if (n.key.startsWith('allc:')) {
        const st = n.key.slice(5);
        return set(put(f, { state: selS.includes(st) ? selS : [...selS, st], county: [], level: lv.includes('county') && !selC.length ? [] : ['county'] }));
      }
      if (n.key.startsWith('county:')) {
        const c = n.key.slice(7), st = stateOfCounty(c)!;
        const next = selC.includes(c) ? without(selC, [c]) : [...selC, c];
        return set(put(f, { county: next, state: selS.includes(st) ? selS : [...selS, st], level: next.length ? ['county'] : [] }));
      }
      ga.box(n);
    },
  };
}

// ---- When: every census year > each year ---------------------------------------------------------------------
function when(f: Filters, set: Set, facets: Facets | undefined, shownYear?: string) {
  if (!facets) return { nodes: undefined, name: () => {}, box: () => {} };
  const years = (facets.facets.year ?? []).map(y => y.value);
  const sel = vals(f, 'year');
  const every = years.length > 1 && years.every(y => sel.includes(y));
  const nodes: Node[] = [
    ...(years.length > 1 ? [{ key: 'every', label: 'Every census year', detail: 'Compare over time', state: every ? 'on' : sel.length ? 'some' : 'off',
      children: [] } as Node] : []),
    ...(facets.facets.year ?? []).map(y => ({
      key: `year:${y.value}`, label: y.value, count: y.count,
      detail: !sel.length && y.value === shownYear ? 'Latest, shown by default' : undefined,
      state: sel.includes(y.value) ? 'on' : !sel.length && y.value === shownYear ? 'implied' : 'off',
    } as Node)),
  ];
  return {
    nodes,
    name(n: Node) {
      if (n.key === 'every') return set(put(f, { year: every ? [] : years }));
      const y = n.key.slice(5);
      set(put(f, { year: sel.length === 1 && sel[0] === y ? [] : [y] }));
    },
    box(n: Node) {
      if (n.key === 'every') return this.name(n);
      const y = n.key.slice(5);
      set(put(f, { year: sel.includes(y) ? without(sel, [y]) : [...sel, y] }));
    },
  };
}

export function Questions({ filters, facets, set, shownYear, className }: {
  filters: Filters; facets?: Facets; series?: SeriesList; set: Set; shownYear?: string; className?: string;
}) {
  const w = what(filters, set, facets);
  const whoItems = facets?.facets.who ?? [];
  const who = facets ? { nodes: grouped(filters, 'who', whoItems), ...groupedActions(filters, set, 'who', whoItems) } : { nodes: undefined, name: () => {}, box: () => {} };
  const wh = where(filters, set, facets);
  const wn = when(filters, set, facets, shownYear);
  const cols = [
    { title: 'What', question: 'Crop, livestock or topic', c: w, picked: !!(filters.topic?.length || filters.commodity?.length), clear: { topic: [], commodity: [] } },
    { title: 'Who', question: 'Producer group', c: who, picked: !!filters.who?.length, clear: { who: [] } },
    { title: 'Where', question: 'Nation, region, state or county', c: wh, picked: !!(filters.state?.length || filters.level?.length), clear: { state: [], county: [], level: [] } },
    { title: 'When', question: 'Census year', c: wn, picked: !!filters.year?.length, clear: { year: [] } },
  ];
  return (
    <div className={cn('grid gap-3 grid-cols-1 md:grid-cols-2 xl:grid-cols-4', className)}>
      {cols.map(c => (
        <div key={c.title} className="flex max-h-[360px] md:h-[360px]">
          <TreeColumn title={c.title} question={c.question} nodes={c.c.nodes} onName={c.c.name} onBox={c.c.box}
            picked={c.picked} onClear={() => set(put(filters, c.clear as Partial<Filters>))} />
        </div>
      ))}
    </div>
  );
}
