// 观点：我相信什么，哪些读数在印证，哪些在推翻。状态由读数算出来，不用人填。
// 这一页是用来读长文的：左边一列目录，右边一次一篇，没有版画。正文在前，指标、证据、检验依次在后，细节点开才展开。
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { ChangeView, EntityView, Evidence, Gauge, GaugeMeasure, HistoricalTest, Snapshot, Thesis } from '../../shared/types.ts';
import { MEASURES, placeOf, readGauge, readThesis, stateOf, type ConvictionState, type GaugeReading, type Tally } from '../../shared/gauges.ts';
import { addMonths } from '../../shared/market.ts';
import { testsOf, whenOf } from '../agenda.ts';
import { ChangeRow, Phrase, SourceChip } from '../components.tsx';
import { Sec } from '../deco.tsx';
import { asOfFull, gaugeText, GaugeLine, SIDE_LABEL, sideLabel } from '../gaugeviz.tsx';
import {
  boardToday,
  countdown,
  entityCode,
  fmtPct,
  hrefFor,
  hrefForThesis,
  MONTH_EN,
  shortDate,
  STATIC,
  useNarrow,
  useRoute,
  useTheses,
  type ThesisInput,
} from '../lib.ts';

interface View { t: Thesis; readings: GaugeReading[]; tally: Tally; state: ConvictionState }
const monthName = (ym: string) => MONTH_EN[Number(ym.slice(5, 7)) - 1];

// ---- 目录 ----

/** 桌面上一直停在左边；窄屏收成一行，点开再选 */
function Index({ views, current, onPick }: { views: View[]; current?: string; onPick: () => void }) {
  const narrow = useNarrow();
  const list = (
    <ol>
      {views.map((v) => (
        <li key={v.t.id}>
          <a href={hrefForThesis(v.t.id)} aria-current={v.t.id === current ? 'page' : undefined} onClick={onPick}>
            <b>{v.t.title}</b>
            <span>{v.state}</span>
          </a>
        </li>
      ))}
    </ol>
  );
  return (
    <nav className="th-index" aria-label="Convictions">
      <h1 id="view-heading" tabIndex={-1} className="plate-title">Convictions</h1>
      {narrow ? <details key={current}><summary>Contents<span className="count">{views.length}</span></summary>{list}</details> : list}
    </nav>
  );
}

// ---- 判断 ----

const maxAgeOf = (g: Pick<Gauge, 'series' | 'maxAge'>) => g.maxAge ?? (g.series ? 45 : 150);

/** 上个月底时的状态：只用那时已经有、而且那时还没过期的读数（时限与 shared/gauges.ts 一致） */
function stateAt(t: Thesis, rs: GaugeReading[], month: string): ConvictionState {
  const endOf = (ym: string) => Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0);
  return stateOf(t, rs.map((r) => {
    const pt = r.history.findLast((h) => h.month !== null && h.month <= month);
    const age = pt ? (endOf(month) - (/^\d{4}-\d{2}-\d{2}$/.test(pt.asOf) ? Date.parse(pt.asOf) : endOf(pt.month!))) / 864e5 : Infinity;
    const p = pt && age <= maxAgeOf(r.gauge) ? placeOf(r.gauge, pt.value) : null;
    return { ...r, p, side: p === null ? 'none' : p >= 1 ? 'confirms' : p <= 0 ? 'breaks' : 'between' };
  }));
}
/** 近一个月有没有动：最近的读数落在本月或上月，才和更早那次比；季度数字没出新的，就是没动 */
function movesOf(rs: GaugeReading[], month: string) {
  const fresh = rs.filter((r) => (r.history.at(-1)?.month ?? '') >= addMonths(month, -1) && r.drift !== null);
  const firmer = fresh.filter((r) => r.drift! > 0.02).length;
  const weaker = fresh.filter((r) => r.drift! < -0.02).length;
  return { firmer, weaker };
}

interface Swing { dist: number; state: ConvictionState; line: number; up: boolean }
/** 离改变结论最近的一条线：分别假设越过印证线、推翻线后重算状态，取会让结论改变的、距离最短的那条 */
function swingOf(v: View, r: GaugeReading): Swing | null {
  if (r.p === null) return null;
  const { confirms, breaks } = r.gauge;
  const up = confirms > breaks;
  const steps: { side: GaugeReading['side']; dist: number; line: number; up: boolean }[] = [
    r.side === 'confirms' ? { side: 'between', dist: r.p - 1, line: confirms, up: !up } : { side: 'confirms', dist: 1 - r.p, line: confirms, up },
    r.side === 'breaks' ? { side: 'between', dist: -r.p, line: breaks, up } : { side: 'breaks', dist: r.p, line: breaks, up: !up },
  ];
  return steps.flatMap((s) => {
    const state = stateOf(v.t, v.readings.map((x) => (x === r ? { ...x, side: s.side } : x)));
    return state === v.state ? [] : [{ dist: s.dist, state, line: s.line, up: s.up }];
  }).sort((a, b) => a.dist - b.dist)[0] ?? null;
}
const marginOf = (r: GaugeReading) => (r.p === null ? 9 : Math.min(Math.abs(r.p), Math.abs(1 - r.p)));

/** 判断的来由：几条支持、几条不支持，离改变结论最近的是哪条线 */
function Verdict({ v, month, lead }: { v: View; month: string; lead: { r: GaugeReading; swing: Swing } | null }) {
  const n = (f: (r: GaugeReading) => boolean) => v.readings.filter(f).length;
  const stale = v.readings.filter((r) => r.stale);
  const counts = [
    { label: SIDE_LABEL.confirms, k: n((r) => r.side === 'confirms') },
    { label: SIDE_LABEL.between, k: n((r) => r.side === 'between') },
    { label: SIDE_LABEL.breaks, k: n((r) => r.side === 'breaks') },
    { label: 'Stale', k: stale.length },
    { label: SIDE_LABEL.none, k: n((r) => r.side === 'none' && !r.stale) },
  ].filter((c) => c.k > 0);
  const moves = movesOf(v.readings, month);
  const prior = addMonths(month, -1);
  const was = stateAt(v.t, v.readings, prior);
  return (
    <dl className="th-spec">
      <div><dt>Assessment</dt><dd>{v.state}{was !== v.state && was !== 'No data' && `, ${was.toLowerCase()} at end-${monthName(prior)}`}</dd></div>
      <div><dt>Readings</dt><dd>{counts.map((c) => `${c.k} ${c.label.toLowerCase()}`).join(', ')}</dd></div>
      <div title="Metrics with a new reading in the past month, compared with the prior comparable reading">
        <dt>1M change</dt>
        <dd>{moves.firmer + moves.weaker === 0 ? 'No change' : [moves.firmer && `${moves.firmer} strengthened`, moves.weaker && `${moves.weaker} weakened`].filter(Boolean).join(', ')}</dd>
      </div>
      <div><dt>Invalidated if</dt><dd>{v.t.breakAt} of {v.t.gauges.length} contradicting{v.t.gauges.some((g) => g.decisive) && ', or any decisive metric contradicting'}</dd></div>
      {lead && <div><dt>Nearest threshold</dt><dd>{lead.r.gauge.label} {lead.swing.up ? 'above' : 'below'} {gaugeText(lead.r.gauge, lead.swing.line, lead.r.unit)}, {lead.swing.state.toLowerCase()}</dd></div>}
    </dl>
  );
}

// ---- 指标 ----

/** 读数的出处：指标带信源，行情写明取自哪里；加总的列出每一家 */
function GaugeSource({ r, snap }: { r: GaugeReading; snap: Snapshot }) {
  const { series, sum } = r.gauge;
  if (series) return <span className="src"><span className="tag">Market data</span><span>{/^US\d+Y$/.test(series) ? 'moomoo / US Treasury' : 'moomoo, closing price'}</span></span>;
  const ids = sum ? sum.map((id) => snap.metrics.find((m) => m.id === id)?.history.at(-1)?.src) : [r.history.at(-1)?.src];
  return <>{[...new Set(ids)].map((id) => (id ? <SourceChip key={id} source={snap.sources[id]} /> : null))}</>;
}

/** 一行一条指标：读数和两条阈值；点开是走势、理由、阈值依据和来源 */
function GaugeRow({ r, snap }: { r: GaugeReading; snap: Snapshot }) {
  const g = r.gauge;
  // 当月的月线收在最近一个交易日
  const asOf = r.asOf && (g.series && r.asOf === snap.clock.month ? snap.meta.asOf : r.asOf);
  return (
    <li>
      <details className={`th-g is-${r.side}`}>
        <summary>
          <span className="th-g-k">{g.label}{g.decisive && <span className="tag">Decisive</span>}</span>
          <b className="num">{r.value === null ? '—' : gaugeText(g, r.value, r.unit)}</b>
          <span className="th-g-t num" data-k="Invalidation">{gaugeText(g, g.breaks, r.unit)}</span>
          <span className="th-g-t num" data-k="Supporting">{gaugeText(g, g.confirms, r.unit)}</span>
          <span className="th-g-side">{sideLabel(r)}</span>
        </summary>
        <div className="th-g-more">
          <GaugeLine snap={snap} reading={r} />
          <p>{g.why}</p>
          {g.basis && <p>{g.basis}</p>}
          {asOf && <div className="th-g-src"><span className="num">As of {asOfFull(asOf)}</span><GaugeSource r={r} snap={snap} /></div>}
        </div>
      </details>
    </li>
  );
}

function Gauges({ v, snap }: { v: View; snap: Snapshot }) {
  // 离改变结论最近的排最前
  const rows = useMemo(() => v.readings.map((r, i) => {
    const swing = swingOf(v, r);
    return { r, swing, rank: r.p === null ? 500 + i : swing ? swing.dist : 100 + marginOf(r) };
  }).sort((a, b) => a.rank - b.rank), [v]);
  if (!rows.length) return null;
  const { r, swing } = rows[0];
  return (
    <Sec id="th-gauges" title="Key metrics">
      <Verdict v={v} month={snap.clock.month} lead={swing && { r, swing }} />
      <p className="th-g-cols" aria-hidden="true"><span>Metric</span><span>Latest</span><span>Invalidation</span><span>Supporting</span><span>Reading</span></p>
      <ol className="th-gs">{rows.map((x) => <GaugeRow key={x.r.gauge.id} r={x.r} snap={snap} />)}</ol>
    </Sec>
  );
}

// ---- 证据与历史检验 ----

const TIER_LABEL: Record<Evidence['tier'], string> = { filing: 'Company filing', official: 'Official statistics', market: 'Market data', research: 'Research', media: 'Media report' };
/** 只有 http(s) 地址才给链接 */
const Out = ({ url, children }: { url: string; children: ReactNode }) => (/^https?:\/\//.test(url) ? <a href={url} target="_blank" rel="noreferrer noopener">{children}</a> : <span>{children}</span>);

const EVIDENCE_SHOWN = 6;
/** 叙述里没写到的数字，放在句首 */
const bare = (e: Evidence) => /\d/.test(e.figure) && !(e.figure.match(/\d[\d,.]*/g) ?? []).every((x) => e.claim.includes(x));
/** 像文末注释：一句事实，下面一行是日期和出处 */
function EvidenceList({ list }: { list: Evidence[] }) {
  if (!list.length) return null;
  const row = (e: Evidence, i: number) => (
    <li key={i}>
      <p>{bare(e) && <b className="num">{e.figure}</b>}{e.claim}</p>
      {e.note && <p className="th-ev-n">{e.note}</p>}
      <p className="th-ev-s"><Out url={e.url}>{e.publisher}</Out><span>{TIER_LABEL[e.tier]}</span><span className="num">As of {asOfFull(e.asOf)}</span></p>
    </li>
  );
  return (
    <Sec id="th-evidence" title="Evidence" count={list.length}>
      <ol className="th-evs">{list.slice(0, EVIDENCE_SHOWN).map(row)}</ol>
      {list.length > EVIDENCE_SHOWN && <details className="th-more"><summary>{list.length - EVIDENCE_SHOWN} more</summary><ol className="th-evs" start={EVIDENCE_SHOWN + 1}>{list.slice(EVIDENCE_SHOWN).map((e, i) => row(e, EVIDENCE_SHOWN + i))}</ol></details>}
    </Sec>
  );
}

const VERDICT_LABEL: Record<HistoricalTest['verdict'], string> = { supports: 'Supports', mixed: 'Inconclusive', rejects: 'Rejects' };

/** 三种结论同样大小、同样的位置，按原来的顺序排，不把不支持的往后放 */
function Tests({ list }: { list: HistoricalTest[] }) {
  if (!list.length) return null;
  return (
    <Sec id="th-tests" title="Historical tests" count={list.length}>
      <ol className="th-tests">
        {list.map((t, i) => (
          <li key={i}>
            <h3>{t.question}</h3>
            <p className="th-ht-r"><b>{VERDICT_LABEL[t.verdict]}</b>{t.result}</p>
            <details>
              <summary>Method, sample and limitations</summary>
              <dl className="th-ht-d">
                <div><dt>Method</dt><dd>{t.method}</dd></div>
                <div><dt>Sample</dt><dd>{t.sample}</dd></div>
                <div><dt>Limitations</dt><dd>{t.limits}</dd></div>
                {t.sources.length > 0 && <div><dt>Sources</dt><dd className="th-ht-s">{t.sources.map((x, k) => <Out key={k} url={x.url}>{x.name}</Out>)}</dd></div>}
              </dl>
            </details>
          </li>
        ))}
      </ol>
    </Sec>
  );
}

// ---- 验证、公司、动态、复盘 ----

function Dates({ thesis, snap, today }: { thesis: Thesis; snap: Snapshot; today: string }) {
  const tests = useMemo(() => testsOf(snap).filter((x) => x.theses.some((t) => t.id === thesis.id)), [snap, thesis.id]);
  const loose = snap.calendar.filter((c) => thesis.calendar.includes(c.id) && !c.date && !whenOf(c, today));
  if (!tests.length && !loose.length) return null;
  const open = <ol className="th-dates">{loose.map((c) => <li key={c.id}><span className="th-date">TBC</span><p title={c.dateNote}>{c.title}</p></li>)}</ol>;
  return (
    <Sec id="th-dates" title="Upcoming catalysts">
      {tests.length > 0 && (
        <ol className="th-dates">
          {tests.map(({ item, when }) => (
            <li key={item.id}>
              <span className="th-date num">{when.label}</span>
              <p title={item.dateNote}>{item.title}</p>
              {when.exact && <span className="th-date-in num">{countdown(when.date, today)}</span>}
            </li>
          ))}
        </ol>
      )}
      {loose.length > 0 && (tests.length ? <details className="th-more"><summary>{loose.length} undated</summary>{open}</details> : open)}
    </Sec>
  );
}

function Companies({ list, thesis }: { list: EntityView[]; thesis: string }) {
  if (!list.length) return null;
  return (
    <Sec id="th-cos" title="Related companies">
      <ul className="th-cos">
        {list.map((e) => (
          <li key={e.id}>
            <a href={hrefFor('thesis', e.id, thesis)}>{e.name}</a>
            {e.stats && e.ticker && e.stats.month.m12 !== null
              ? <span className="num"><i>12M</i> {fmtPct(e.stats.month.m12)}</span>
              : <span>{entityCode(e)}</span>}
          </li>
        ))}
      </ul>
    </Sec>
  );
}

function Events({ thesis, snap }: { thesis: Thesis; snap: Snapshot }) {
  const list = useMemo(() => {
    const ids = new Set(thesis.changes);
    const linked = snap.changes.filter((c) => ids.has(c.id));
    const ents = new Set(thesis.entities);
    // 没有手动关联时，取这几家公司最近的几条重要变动
    const base = linked.length ? linked : snap.changes.filter((c) => ents.has(c.entity) && c.weight);
    return [...base].sort((a, b) => b.date.localeCompare(a.date)).slice(0, linked.length ? undefined : 6);
  }, [thesis, snap.changes]);
  if (!list.length) return null;
  const row = (c: ChangeView) => <ChangeRow key={c.id} change={c} snap={snap} view="thesis" by="month" />;
  return (
    <Sec id="th-events" title="Related events">
      <div className="rows">{list.slice(0, 4).map(row)}</div>
      {list.length > 4 && <details className="th-more"><summary>{list.length - 4} more</summary><div className="rows">{list.slice(4).map(row)}</div></details>}
    </Sec>
  );
}

function Log({ thesis, busy, onAdd, children }: { thesis: Thesis; busy: boolean; onAdd: (text: string) => Promise<boolean>; children: ReactNode }) {
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState('');
  const notes = [...thesis.notes].sort((a, b) => b.date.localeCompare(a.date));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (text.trim() && !busy && await onAdd(text.trim())) { setText(''); setWriting(false); }
  };
  return (
    <details className="th-log">
      <summary><span className="title">Review log</span>{notes.length > 0 && <span className="count">{notes.length}</span>}</summary>
      {notes.length > 0 && (
        <ol className="th-notes">
          {notes.map((n, i) => <li key={i}><span className="th-date num" title={n.date}>{shortDate(n.date)}</span><p>{n.text}</p></li>)}
        </ol>
      )}
      {writing ? (
        <form className="th-write" onSubmit={(e) => void submit(e)}>
          {/* 点了按钮才出现，焦点直接交给它 */}
          <textarea autoFocus rows={4} aria-label="Review note" value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
          <div className="th-tools">
            <button type="submit" className="btn btn-small" disabled={busy || !text.trim()}>{busy ? 'Saving' : 'Save note'}</button>
            <button type="button" className="btn-ghost btn-small" disabled={busy} onClick={() => { setWriting(false); setText(''); }}>Cancel</button>
          </div>
        </form>
      ) : (
        <div className="th-tools"><button type="button" className="btn-ghost btn-small" onClick={() => setWriting(true)}>Add note</button>{children}</div>
      )}
    </details>
  );
}

// ---- 编辑表单 ----

type Source = '' | 'sum' | `s:${string}` | `m:${string}`;
interface GaugeDraft { key: number; id: string; label: string; source: Source; sum: string[]; measure: GaugeMeasure; vs: string; confirms: string; breaks: string; unit: string; why: string; basis: string; maxAge: string; decisive: boolean }
let draftKey = 0;
const parseNum = (s: string) => (s.trim() === '' ? NaN : Number(s.trim().replace('−', '-')));
const toDraft = (g: Gauge): GaugeDraft => ({
  key: ++draftKey, id: g.id, label: g.label, source: g.series ? `s:${g.series}` : g.metric ? `m:${g.metric}` : 'sum', sum: g.sum ?? [],
  measure: g.measure ?? (g.series ? 'close' : 'value'), vs: g.vs ?? '', confirms: String(g.confirms), breaks: String(g.breaks), unit: g.unit ?? '', why: g.why,
  basis: g.basis ?? '', maxAge: g.maxAge ? String(g.maxAge) : '', decisive: g.decisive === true,
});
const isRel = (m: GaugeMeasure) => m === 'rel3' || m === 'rel12';
const toGauge = (d: GaugeDraft): Gauge => ({
  id: d.id, label: d.label.trim(),
  ...(d.source === 'sum' ? { sum: d.sum } : d.source.startsWith('s:') ? { series: d.source.slice(2) } : { metric: d.source.slice(2) }),
  measure: d.measure, ...(isRel(d.measure) && d.vs ? { vs: d.vs } : {}),
  confirms: parseNum(d.confirms), breaks: parseNum(d.breaks), ...(d.unit.trim() ? { unit: d.unit.trim() } : {}), why: d.why.trim(),
  ...(d.basis.trim() ? { basis: d.basis.trim() } : {}), ...(d.maxAge.trim() ? { maxAge: parseNum(d.maxAge) } : {}), ...(d.decisive ? { decisive: true } : {}),
});

interface Option { id: string; who?: string; text: string; rank: number }
/** 关联对象的多选：收起时只有名字和数量，展开后可以搜 */
function Picker({ label, options, value, onChange }: { label: string; options: Option[]; value: string[]; onChange: (next: string[]) => void }) {
  const [q, setQ] = useState('');
  const set = new Set(value);
  const needle = q.trim().toLowerCase();
  const shown = options
    .filter((o) => !needle || `${o.who ?? ''} ${o.text}`.toLowerCase().includes(needle))
    .sort((a, b) => Number(set.has(b.id)) - Number(set.has(a.id)) || a.rank - b.rank)
    .slice(0, 80);
  return (
    <details className="th-pick">
      <summary><span className="th-f-label">{label}</span><span className="count">{value.length}</span></summary>
      <input type="search" aria-label={`Search ${label.toLowerCase()}`} placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="th-options" role="group" aria-label={label}>
        {shown.map((o) => (
          <label key={o.id}>
            <input type="checkbox" checked={set.has(o.id)} onChange={() => onChange(set.has(o.id) ? value.filter((x) => x !== o.id) : [...value, o.id])} />
            {o.who && <b>{o.who}</b>}
            <span>{o.text}</span>
          </label>
        ))}
        {!shown.length && <p className="muted">No matches</p>}
      </div>
    </details>
  );
}

function GaugeEditor({ snap, rows, bad, onChange }: { snap: Snapshot; rows: GaugeDraft[]; bad: number | null; onChange: (next: GaugeDraft[]) => void }) {
  const series = useMemo(() => {
    const all = new Map<string, string>();
    for (const r of Object.values(snap.rates.stats)) if (r) all.set(r.symbol, r.name);
    for (const m of snap.market) all.set(m.symbol, m.name);
    for (const e of snap.entities) if (e.ticker && e.stats && !all.has(e.ticker)) all.set(e.ticker, e.name);
    return [...all].map(([id, name]) => ({ id, auto: name, name: name === id ? id : `${name} · ${id}` }));
  }, [snap]);
  const nameOf = useMemo(() => new Map(snap.entities.map((e) => [e.id, e.name])), [snap.entities]);
  const metrics = useMemo(() => {
    const order = new Map(snap.entities.map((e, i) => [e.id, i]));
    return snap.metrics.filter((m) => m.history.some((p) => typeof p.value === 'number')).sort((a, b) => (order.get(a.entity) ?? 99) - (order.get(b.entity) ?? 99));
  }, [snap]);
  const patch = (key: number, p: Partial<GaugeDraft>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const choose = (r: GaugeDraft, source: Source) => {
    const m = source.startsWith('m:') ? snap.metrics.find((x) => x.id === source.slice(2)) : undefined;
    const from = source.startsWith('s:') ? 'series' : 'metric';
    const measure = MEASURES[r.measure].from === from ? r.measure : from === 'series' ? 'close' : 'value';
    const auto = m ? `${nameOf.get(m.entity) ?? ''} ${m.name}`.trim() : series.find((s) => `s:${s.id}` === source)?.auto ?? '';
    patch(r.key, { source, measure, unit: m ? (MEASURES[measure].unit ? '' : m.unit ?? '') : /^s:US\d+Y$/.test(source) && measure === 'close' ? '%' : '', ...(r.label.trim() ? {} : { label: auto }) });
  };
  const input = (r: GaugeDraft, k: 'label' | 'confirms' | 'breaks' | 'unit' | 'why' | 'basis' | 'maxAge', label: string, holder = '') => (
    <label className={`th-e th-e-${k}`}><span className="th-f-label">{label}</span><input data-k={k} placeholder={holder} value={r[k]} onChange={(e) => patch(r.key, { [k]: e.target.value })} /></label>
  );
  return (
    <fieldset className="th-edit">
      <legend className="th-f-label">Key metrics</legend>
      {rows.map((r) => {
        const from = r.source.startsWith('s:') ? 'series' : 'metric';
        const [hi, lo] = [parseNum(r.confirms), parseNum(r.breaks)];
        const lines = Number.isFinite(hi) && Number.isFinite(lo) && hi !== lo;
        const ok = r.source !== '' && (r.source !== 'sum' || r.sum.length > 0);
        const now = ok ? readGauge(snap, { ...toGauge(r), ...(lines ? {} : { confirms: 1, breaks: 0 }) }) : null;
        const says = now?.value != null ? `${gaugeText(now.gauge, now.value, now.unit)}${lines ? `, ${sideLabel(now).toLowerCase()}` : ''}` : '';
        return (
          <div key={r.key} className={`th-edit-row${bad === r.key ? ' is-bad' : ''}`} data-row={r.key}>
            <label className="th-e th-e-source"><span className="th-f-label">Source</span>
              <select data-k="source" value={r.source} onChange={(e) => choose(r, e.target.value as Source)}>
                <option value="" disabled>Select source</option>
                <option value="sum">Sum of metrics</option>
                <optgroup label="Series">{series.map((s) => <option key={s.id} value={`s:${s.id}`}>{s.name}</option>)}</optgroup>
                <optgroup label="Metrics">{metrics.map((m) => <option key={m.id} value={`m:${m.id}`}>{nameOf.get(m.entity)} · {m.name}</option>)}</optgroup>
              </select>
            </label>
            <label className="th-e th-e-measure"><span className="th-f-label">Measure</span>
              <select value={r.measure} onChange={(e) => patch(r.key, { measure: e.target.value as GaugeMeasure, unit: '' })}>
                {(Object.keys(MEASURES) as GaugeMeasure[]).filter((k) => MEASURES[k].from === from && !(r.source === 'sum' && k !== 'value')).map((k) => <option key={k} value={k}>{MEASURES[k].label}</option>)}
              </select>
            </label>
            {isRel(r.measure) && (
              <label className="th-e th-e-vs"><span className="th-f-label">Benchmark</span>
                <select value={r.vs || 'QQQ'} onChange={(e) => patch(r.key, { vs: e.target.value })}>{series.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
              </label>
            )}
            {input(r, 'label', 'Label')}
            {input(r, 'breaks', 'Invalidation threshold')}
            {input(r, 'confirms', 'Supporting threshold')}
            {input(r, 'unit', 'Unit', MEASURES[r.measure].unit)}
            {input(r, 'why', 'Rationale')}
            {input(r, 'basis', 'Threshold basis')}
            {input(r, 'maxAge', 'Maximum age, days', String(maxAgeOf({ series: r.source.startsWith('s:') ? r.source : undefined })))}
            <label className="th-e-decisive"><input type="checkbox" checked={r.decisive} onChange={(e) => patch(r.key, { decisive: e.target.checked })} />Decisive</label>
            {r.source === 'sum' && <Picker label="Component metrics" options={metrics.map((m, i) => ({ id: m.id, who: nameOf.get(m.entity), text: m.name, rank: i }))} value={r.sum} onChange={(sum) => patch(r.key, { sum })} />}
            <p className="th-edit-foot">
              {now && <span className="num">{says ? <>Latest {says}</> : 'No data'}</span>}
              <button type="button" className="link" onClick={() => onChange(rows.filter((x) => x.key !== r.key))}>Remove<span className="sr-only"> {r.label || 'metric'}</span></button>
            </p>
          </div>
        );
      })}
      <button type="button" className="btn-ghost btn-small" onClick={() => onChange([...rows, { key: ++draftKey, id: `g-${Date.now().toString(36)}`, label: '', source: '', sum: [], measure: 'value', vs: '', confirms: '', breaks: '', unit: '', why: '', basis: '', maxAge: '', decisive: false }])}>Add metric</button>
    </fieldset>
  );
}

type Draft = Pick<Thesis, 'title' | 'horizon' | 'statement' | 'wrong' | 'entities' | 'metrics' | 'changes' | 'calendar'> & { breakAt: string; gauges: GaugeDraft[] };
const draftOf = (t: Thesis | null): Draft => ({
  title: t?.title ?? '', horizon: t?.horizon ?? '6–12 个月', statement: t?.statement ?? '', wrong: t?.wrong ?? '', breakAt: String(t?.breakAt ?? 1),
  entities: t?.entities ?? [], metrics: t?.metrics ?? [], changes: t?.changes ?? [], calendar: t?.calendar ?? [], gauges: (t?.gauges ?? []).map(toDraft),
});

function ThesisForm({ thesis, snap, busy, error, onClose, onSave, onDelete }: {
  thesis: Thesis | null; snap: Snapshot; busy: boolean; error: string | null;
  onClose: () => void; onSave: (input: ThesisInput) => Promise<void>; onDelete: (id: string) => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [d, setD] = useState<Draft>(() => draftOf(thesis));
  const [dirty, setDirty] = useState(false);
  const [ask, setAsk] = useState<'discard' | 'delete' | null>(null);
  const [problem, setProblem] = useState<{ text: string; field?: string; row?: number } | null>(null);
  const put = (p: Partial<Draft>) => { setD((x) => ({ ...x, ...p })); setDirty(true); setProblem(null); setAsk(null); };
  const leave = () => { if (dirty && ask !== 'discard') setAsk('discard'); else onClose(); };

  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) el.showModal();
    return () => el?.close();
  }, []);

  const opts = useMemo(() => {
    const name = new Map(snap.entities.map((e) => [e.id, e.name]));
    const mine = new Set(d.entities);
    const near = (id: string) => (mine.has(id) ? 0 : 1e4);
    const today = boardToday(snap);
    return {
      entities: [...snap.entities].sort((a, b) => a.order - b.order).map((e, i): Option => ({ id: e.id, text: e.name, rank: i })),
      metrics: snap.metrics.map((m, i): Option => ({ id: m.id, who: name.get(m.entity), text: m.name, rank: near(m.entity) + i })),
      changes: [...snap.changes].sort((a, b) => b.date.localeCompare(a.date)).map((c, i): Option => ({ id: c.id, who: shortDate(c.date), text: c.title, rank: near(c.entity) + i })),
      calendar: snap.calendar.filter((c) => !c.date || c.date >= today || d.calendar.includes(c.id)).sort((a, b) => (a.date || '9').localeCompare(b.date || '9'))
        .map((c, i): Option => ({ id: c.id, who: whenOf(c, today)?.label ?? 'TBC', text: c.title, rank: near(c.entity) + i })),
    };
  }, [snap, d.entities, d.calendar]);

  const fail = (text: string, field: string, row?: number) => {
    setProblem({ text, field: row === undefined ? field : undefined, row });
    requestAnimationFrame(() => (row === undefined ? document.getElementById(`th-f-${field}`) : ref.current?.querySelector<HTMLElement>(`[data-row="${row}"] [data-k="${field}"]`))?.focus());
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    for (const [k, label] of [['title', 'Title'], ['statement', 'Thesis'], ['wrong', 'Invalidation criteria'], ['horizon', 'Horizon']] as const) if (!d[k].trim()) { fail(`${label} is required`, k); return; }
    for (const g of d.gauges) {
      if (!g.source || (g.source === 'sum' && !g.sum.length)) { fail('Source is required', 'source', g.key); return; }
      if (!g.label.trim()) { fail('Label is required', 'label', g.key); return; }
      if (!Number.isFinite(parseNum(g.breaks))) { fail('Invalidation threshold must be numeric', 'breaks', g.key); return; }
      if (!Number.isFinite(parseNum(g.confirms))) { fail('Supporting threshold must be numeric', 'confirms', g.key); return; }
      if (g.maxAge.trim() && !(parseNum(g.maxAge) > 0)) { fail('Maximum age must be a positive number of days', 'maxAge', g.key); return; }
      if (parseNum(g.confirms) === parseNum(g.breaks)) { fail('The two thresholds must differ', 'confirms', g.key); return; }
    }
    const breakAt = parseNum(d.breakAt);
    const most = Math.max(1, d.gauges.length);
    if (!Number.isInteger(breakAt) || breakAt < 1 || breakAt > most) { fail(`Contradicting metrics for invalidation must be an integer from 1 to ${most}`, 'breakAt'); return; }
    await onSave({
      id: thesis?.id, title: d.title.trim(), horizon: d.horizon.trim(), statement: d.statement.trim(), wrong: d.wrong.trim(), breakAt,
      gauges: d.gauges.map(toGauge), entities: d.entities, metrics: d.metrics, changes: d.changes, calendar: d.calendar, notes: thesis?.notes,
    });
  };
  const field = (k: 'title' | 'horizon' | 'statement' | 'wrong' | 'breakAt', label: string, rows = 0) => {
    const props = { id: `th-f-${k}`, value: d[k], 'aria-invalid': problem?.field === k || undefined, onChange: (e: { target: { value: string } }) => put({ [k]: e.target.value }) };
    return (
      <div className={`th-f th-f-${k}`}>
        <label className="th-f-label" htmlFor={props.id}>{label}</label>
        {rows ? <textarea rows={rows} {...props} /> : <input type="text" inputMode={k === 'breakAt' ? 'numeric' : undefined} {...props} />}
      </div>
    );
  };
  const message = problem?.text ?? error;

  return (
    <dialog ref={ref} className="th-dialog" aria-labelledby="th-form-title" onCancel={(e) => { e.preventDefault(); if (!busy) leave(); }}>
      <form onSubmit={(e) => void submit(e)} noValidate>
        <h2 id="th-form-title" className="title">{thesis ? 'Edit conviction' : 'New conviction'}</h2>
        {field('title', 'Title')}
        {field('statement', 'Thesis', 7)}
        {field('wrong', 'Invalidation criteria', 3)}
        <div className="th-f-pair">{field('horizon', 'Horizon')}{field('breakAt', 'Contradicting metrics for invalidation')}</div>
        <GaugeEditor snap={snap} rows={d.gauges} bad={problem?.row ?? null} onChange={(gauges) => put({ gauges })} />
        <div>
          <Picker label="Related companies" options={opts.entities} value={d.entities} onChange={(entities) => put({ entities })} />
          <Picker label="Related metrics" options={opts.metrics} value={d.metrics} onChange={(metrics) => put({ metrics })} />
          <Picker label="Related events" options={opts.changes} value={d.changes} onChange={(changes) => put({ changes })} />
          <Picker label="Upcoming catalysts" options={opts.calendar} value={d.calendar} onChange={(calendar) => put({ calendar })} />
        </div>
        <div className="th-form-foot">
          {message && <p className="th-problem" role="alert">{message}</p>}
          {thesis && (
            <button type="button" className="btn-ghost btn-danger th-delete" disabled={busy} onBlur={() => setAsk((a) => (a === 'delete' ? null : a))} onClick={() => { if (ask !== 'delete') setAsk('delete'); else void onDelete(thesis.id); }}>
              {ask === 'delete' ? 'Confirm delete' : 'Delete'}
            </button>
          )}
          <button type="button" className="btn-ghost" disabled={busy} onClick={leave}>{ask === 'discard' ? 'Discard changes' : 'Cancel'}</button>
          <button type="submit" className="btn" disabled={busy}>{busy ? 'Saving' : thesis ? 'Save' : 'Create'}</button>
        </div>
      </form>
    </dialog>
  );
}

// ---- 页面 ----

export function ThesisView({ snap }: { snap: Snapshot }) {
  const route = useRoute();
  const { theses, busy, error, isLocalOverride, clearError, saveThesis, addNote, deleteThesis, resetLocal, exportJson } = useTheses(snap);
  const [form, setForm] = useState<{ thesis: Thesis | null } | null>(null);
  const memo = useRef<HTMLElement>(null);
  const today = boardToday(snap);
  const views = useMemo<View[]>(() => theses.map((t) => ({ t, ...readThesis(snap, t) })), [theses, snap]);
  const v = views.find((x) => x.t.id === route.thesis) ?? views[0];

  // 换一篇之后从头读起：正文开头已经滚出屏幕上方时才回去。等这一帧排完再滚，否则会被旧高度截住
  const jump = useRef(false);
  useEffect(() => {
    if (!jump.current) return;
    jump.current = false;
    requestAnimationFrame(() => { if (memo.current && memo.current.getBoundingClientRect().top < 0) memo.current.scrollIntoView({ block: 'start', behavior: 'instant' }); });
  }, [route.thesis]);
  const openForm = (thesis: Thesis | null) => { clearError(); setForm({ thesis }); };
  const t = v?.t;
  const next = t && views.length > 1 ? views[(views.indexOf(v) + 1) % views.length].t : null;

  return (
    <>
      <div className="th-read">
        <Index views={views} current={t?.id} onPick={() => { jump.current = true; }} />
        {!t && <div className="empty"><button type="button" className="btn" onClick={() => openForm(null)}>New conviction</button></div>}
        {t && (
          <article key={t.id} ref={memo} className="th-page" aria-labelledby="th-title">
            <header>
              <h2 id="th-title"><Phrase text={t.title} /></h2>
              <p className="th-meta"><span>{v.state}</span><span>{t.horizon}</span>{t.updatedAt && <span className="num">Updated {shortDate(t.updatedAt)}</span>}</p>
            </header>
            <div className="th-argument">{t.statement.split(/\n\s*\n/).map((p, i) => <p key={i}>{p}</p>)}</div>
            <Sec id="th-wrong" title="Invalidation criteria"><p className="th-wrong">{t.wrong}</p></Sec>
            <Gauges v={v} snap={snap} />
            <EvidenceList list={t.evidence ?? []} />
            <Tests list={t.tests ?? []} />
            <Dates thesis={t} snap={snap} today={today} />
            <Companies list={t.entities.map((id) => snap.entities.find((e) => e.id === id)).filter((e): e is EntityView => Boolean(e))} thesis={t.id} />
            <Events thesis={t} snap={snap} />
            <Log thesis={t} busy={busy} onAdd={async (text) => Boolean(await addNote(t.id, text))}>
              <button type="button" className="btn-ghost btn-small" onClick={() => openForm(t)}>Edit</button>
              <button type="button" className="btn-ghost btn-small" onClick={() => openForm(null)}>New conviction</button>
              {STATIC && isLocalOverride && <><button type="button" className="btn-ghost btn-small" onClick={exportJson}>Export</button><button type="button" className="btn-ghost btn-small" onClick={resetLocal}>Reset</button></>}
            </Log>
            {next && <a className="th-next" href={hrefForThesis(next.id)} onClick={() => { jump.current = true; }}><span>Next</span><b>{next.title}</b></a>}
          </article>
        )}
      </div>
      {error && !form && <div className="th-toast" role="alert"><span>{error}</span><button type="button" className="link" onClick={clearError}>Dismiss</button></div>}
      {form && (
        <ThesisForm
          thesis={form.thesis} snap={snap} busy={busy} error={error} onClose={() => { clearError(); setForm(null); }}
          onSave={async (input) => { const saved = await saveThesis(input); if (saved) { setForm(null); location.hash = hrefForThesis(saved.id); } }}
          onDelete={async (id) => { if (await deleteThesis(id)) { setForm(null); location.hash = hrefFor('thesis'); } }}
        />
      )}
    </>
  );
}
