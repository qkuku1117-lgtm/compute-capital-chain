// 地图页：谁付钱给谁。上面是地图，下面是同一批资金流按金额排的清单，再下面是绕回原处的循环融资。
import { useMemo, useState } from 'react';
import type { EntityView, Relation, RelationKind, Snapshot } from '../../shared/types.ts';
import { SourceChip } from '../components.tsx';
import { Sec } from '../deco.tsx';
import { asOfLabel, bn, daysBetween, entityCode, fmtPct, hrefFor, KIND_LABEL, useUnseen } from '../lib.ts';
import { FanMap } from './flows/FanMap.tsx';
import { BAND, threads, UNIT } from './flows/layout.ts';
import { Loops } from './flows/Loops.tsx';

const KINDS: RelationKind[] = ['order', 'equity', 'credit', 'rate'];
const SPANS = [{ days: 0, label: 'All', title: 'All dates' }, { days: 31, label: '1M', title: 'As of a date within the past month' }, { days: 92, label: '3M', title: 'As of a date within the past three months' }];
const FIRST = 10;

/** 这笔钱的日期在不在最近几天里。只写到月份的按月末算，只写到年份的不算 */
function within(asOf: string, today: string, days: number) {
  const m = /^(\d{4})-(\d{2})(-\d{2})?$/.exec(asOf);
  if (!m) return false;
  const end = m[3] ? asOf : `${m[1]}-${m[2]}-${new Date(Number(m[1]), Number(m[2]), 0).getDate()}`;
  return `${m[1]}-${m[2]}${m[3] ?? '-01'}` <= today && daysBetween(end, today) <= days;
}

function Ranking({ list, snap, onReset }: { list: Relation[]; snap: Snapshot; onReset?: () => void }) {
  const [all, setAll] = useState(false);
  const who = (id: string) => <a href={hrefFor('flows', id)}>{snap.entities.find((e) => e.id === id)?.name ?? id}</a>;
  const rows = all ? list : list.slice(0, FIRST);
  return (
    <Sec id="fl-rank" title="Capital flows by disclosed amount" count={list.length} className="fl-rank" aside={onReset && <button type="button" className="link" onClick={onReset}>Clear filters</button>}>
      <table className="fl-table">
        <thead><tr><th scope="col">Disclosed amount</th><th scope="col">Provider</th><th scope="col">Recipient</th><th scope="col">Type</th><th scope="col">Terms and source</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="fl-c-amt">
                {r.amountBn === undefined ? <span className="fl-none">Undisclosed</span> : bn(r.amountBn)}
                {(r.amountBn ?? 0) >= UNIT / 2 && <svg className={`fl-tally k-${r.kind}`} width={threads(r) * 4} height="5" aria-hidden="true"><rect width={threads(r) * 4} height="5" /></svg>}
              </td>
              <td className="fl-c-from">{who(r.from)}</td>
              <td className="fl-c-to"><span className="fl-to" aria-hidden="true">to </span>{who(r.to)}</td>
              <td className="fl-c-kind"><span className="kind"><i className={`sw sw-${r.kind}`} />{KIND_LABEL[r.kind]}</span></td>
              <td className="fl-c-what"><p title={r.note}>{r.label}</p><p className="fl-c-src"><SourceChip source={snap.sources[r.src]} /><span className="num muted">As of {asOfLabel(r.asOf)}</span></p></td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.length === 0 && <p className="rows-empty">No capital flows match the selected filters.</p>}
      {list.length > FIRST && <button type="button" className="btn-ghost fl-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>{all ? `Show top ${FIRST}` : `Show all ${list.length}`}</button>}
    </Sec>
  );
}

export function FlowsView({ snap }: { snap: Snapshot }) {
  const [kinds, setKinds] = useState<RelationKind[]>(KINDS);
  const [days, setDays] = useState(0);
  const unseen = useUnseen(snap);
  // 美联储 → 美债 → 信贷是利率传导，没有金额：画在图上，不进金额清单
  const money = useMemo(() => snap.relations.filter((r) => r.kind !== 'rate').sort((a, b) => (b.amountBn ?? 0) - (a.amountBn ?? 0)), [snap.relations]);
  const list = useMemo(() => money.filter((r) => kinds.includes(r.kind) && (!days || within(r.asOf, snap.meta.asOf, days))), [money, kinds, days, snap.meta.asOf]);
  const rates = useMemo(() => snap.relations.filter((r) => r.kind === 'rate'), [snap.relations]);
  const all = useMemo(() => [...money, ...rates], [money, rates]);
  const filtered = list.length < money.length || !kinds.includes('rate');
  const ids = useMemo(() => (filtered ? new Set([...list, ...(kinds.includes('rate') ? rates : [])].map((r) => r.id)) : null), [list, filtered, kinds, rates]);
  const y10 = snap.rates.monthly.y10.at(-1);
  /** 名字下的读数。上市公司两行：代码与最近收盘价，近三个月涨跌（上市不足三个月写本月）；其余一行，写最能代表它的一个读数 */
  const latest = (id: string) => snap.metrics.find((m) => m.id === id)?.history.at(-1);
  const notes = (e: EntityView, compact: boolean): string[] => {
    if (e.id === 'fed') return [latest('fed.range')?.text.match(/\d\.\d+–\d\.\d+%/)?.[0] ?? ''];
    if (e.id === 'ust') return [y10 ? `10Y ${y10.close.toFixed(2)}%` : ''];
    if (e.id === 'credit') return [`HY OAS ${latest('credit.hyoas')?.text ?? ''}`];
    if (e.id === 'pcredit') return [`SOFR ${latest('fed.sofr')?.text ?? ''}`];
    const value = latest(`${e.id}.valuation`)?.value;
    if (!e.ticker) return [value ? `Valued ${bn(value)}` : entityCode(e)];
    if (!e.stats) return [e.ticker];
    const m = e.stats.month;
    const close = `$${e.stats.last.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const move = m.m3 === null ? `MTD ${fmtPct(m.mtd, 0)}` : `3M ${fmtPct(m.m3, 0)}`;
    return [compact ? close : `${e.ticker}  ${close}`, move.replace(/[−+-]0%/, '0%')];
  };
  const toggle = (k: RelationKind) => setKinds((prev) => { const next = prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]; return next.length ? next : KINDS; });
  return (
    <>
      <section className="fl-plate">
        <h1 id="view-heading" className="plate-title" tabIndex={-1}>Map</h1>
        <div className="fl-controls">
          <div className="chips" role="group" aria-label="Flow type">
            {KINDS.map((k) => <button key={k} type="button" className="chip chip-soft" aria-pressed={kinds.includes(k)} onClick={() => toggle(k)}><i className={`sw sw-${k}`} />{KIND_LABEL[k]}</button>)}
          </div>
          <div className="seg" role="group" aria-label="As-of date">
            {SPANS.map((s) => <button key={s.label} type="button" title={s.title} aria-pressed={days === s.days} onClick={() => setDays(s.days)}>{s.label}</button>)}
          </div>
          <p className="fl-scale"><i style={{ height: UNIT * BAND }} aria-hidden="true" />{bn(UNIT * UNIT)}</p>
        </div>
        <FanMap entities={snap.entities} notes={notes} relations={all} bright={list} filtered={ids} sources={snap.sources} unseen={unseen} />
      </section>
      <Ranking list={list} snap={snap} onReset={filtered ? () => { setKinds(KINDS); setDays(0); } : undefined} />
      <Loops snap={snap} />
    </>
  );
}
