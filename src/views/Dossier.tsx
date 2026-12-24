// 第三层：一家公司一页。上半张是版画：名字、月 K 主图、月线位置；没有行情的公司，主图换成资金扇面。
// 下半张依次是资金往来、假设、按月的事件，指标与日历收着。
import { useMemo, useState, type CSSProperties } from 'react';
import type { ChangeView, EntityView, Loop, MonthlyBar, Profile, Relation, Snapshot } from '../../shared/types.ts';
import { MonthlyKChart, type MonthlyEvent } from '../charts.tsx';
import { ChangeRow, FlowRow, MetricRow, Section, SourceChip, VerifyItem } from '../components.tsx';
import { barsOf, readThesis } from '../../shared/gauges.ts';
import { asOfLabel, bn, boardToday, entityCode, fmtBp, fmtMonth, fmtPct, hrefFor, hrefForThesis, ipoStage, KIND_LABEL, useWidth, type NewsKind, type ViewId } from '../lib.ts';
import { LOGOS } from '../logos.ts';
import { IpoSteps } from '../viz.tsx';
import { Filings, Financials } from './Financials.tsx';

// ---- 月线位置 ----
interface Read { k: string; v: string; title?: string }

function stockReads(e: EntityView): Read[] {
  const m = e.stats!.month;
  const all: (Read | null)[] = [
    { k: 'This month', v: fmtPct(m.mtd), title: 'Close vs previous month-end' },
    e.stats!.early ? { k: 'Since listing', v: fmtPct(e.stats!.early.since, 0), title: 'Latest close vs first-day close' } : null,
    m.m3 === null ? null : { k: '3M', v: fmtPct(m.m3, 0) },
    m.m12 === null ? null : { k: '12M', v: fmtPct(m.m12, 0) },
    m.m36 === null ? null : { k: '36M', v: fmtPct(m.m36, 0) },
    m.rel12 === null ? null : { k: 'vs Nasdaq, 12M', v: `${fmtPct(m.rel12, 0).replace('%', '')} pp`, title: '12M return minus Nasdaq 100, percentage points' },
    { k: 'Off high', v: fmtPct(m.offHigh, 0), title: `High of the last ${m.months} months, ${fmtMonth(m.high.month)}` },
    { k: 'Streak', v: m.streak === 0 ? '0' : `${Math.abs(m.streak)} ${m.streak > 0 ? 'up' : 'down'}`, title: 'Consecutive months closing in the same direction' },
  ];
  return all.filter((r): r is Read => r !== null);
}
function rateReads(bars: MonthlyBar[]): Read[] {
  const last = bars.at(-1)!;
  const since = (k: number) => (bars.length > k ? (last.close - bars.at(-1 - k)!.close) * 100 : null);
  const high = Math.max(...bars.map((b) => b.high));
  return [
    { k: 'This month', v: fmtBp(last.chgBp) },
    { k: '3M', v: fmtBp(since(3)) },
    { k: '12M', v: fmtBp(since(12)) },
    { k: '36M', v: fmtBp(since(36)) },
    { k: 'Off high', v: fmtBp((last.close - high) * 100) },
  ].filter((r) => r.v !== '—');
}
/** 单位用正文字体：版画字体没有小写 */
const Value = ({ v }: { v: string }) => {
  const m = /^(.*?)\s?(bp|pp)$/.exec(v);
  return m ? <>{m[1]}<small>{m[2]}</small></> : <>{v}</>;
};

// ---- 资金扇面：左边付钱进来，右边付钱出去，一笔一条线，粗细按披露金额 ----
function FlowFan({ e, inn, out, snap, view }: { e: EntityView; inn: Relation[]; out: Relation[]; snap: Snapshot; view: ViewId }) {
  const [ref, w] = useWidth<HTMLDivElement>(900);
  const narrow = w < 620;
  const row = narrow ? 27 : 30;
  const sort = (l: Relation[]) => [...l].sort((a, b) => (b.amountBn ?? -1) - (a.amountBn ?? -1));
  const most = Math.max(1, ...[...inn, ...out].map((r) => r.amountBn ?? 0));
  const h = Math.max(inn.length, out.length, 4) * row + 8;
  const text = narrow ? Math.min(122, w * 0.35) : 190;
  const both = inn.length > 0 && out.length > 0;
  const cx = both ? w / 2 : inn.length > 0 ? w - 48 : 48;
  const cy = h / 2;
  const hub = narrow ? 20 : 30;
  const logo = LOGOS[e.id];
  const side = (list: Relation[], dir: 'in' | 'out') => sort(list).map((r, i) => {
    const y = cy + (i - (list.length - 1) / 2) * row;
    const x = dir === 'in' ? text : w - text;
    const a = Math.atan2(y - cy, x - cx);
    const other = snap.entities.find((o) => o.id === (dir === 'in' ? r.from : r.to));
    const width = r.amountBn === undefined ? 1 : 1 + Math.sqrt(r.amountBn / most) * (narrow ? 5 : 8);
    return { r, y, x, other, width, x0: cx + Math.cos(a) * (hub + 6), y0: cy + Math.sin(a) * (hub + 6), dir };
  });
  const all = [...side(inn, 'in'), ...side(out, 'out')];
  const kinds = (['order', 'equity', 'credit', 'rate'] as const).filter((k) => all.some((f) => f.r.kind === k));
  return (
    <div className="ds-fan" ref={ref}>
      <div className="ds-fan-head">
        <span className="label">{inn.length > 0 && <>Inflows <b>{inn.length}</b></>}</span>
        <span className="ds-fan-keys">{kinds.map((k) => <span key={k}><i className={`ds-key-${k}`} />{KIND_LABEL[k]}</span>)}</span>
        <span className="label">{out.length > 0 && <>Outflows <b>{out.length}</b></>}</span>
      </div>
      <div className="ds-fan-stage" style={{ height: h }}>
        <svg width={w} height={h} aria-hidden="true">
          {all.map((f) => <path key={f.r.id + f.dir} className={`ds-ray ds-ray-${f.r.kind}`} data-flow={f.r.id} strokeWidth={f.width} d={`M${f.x0} ${f.y0}L${f.x + (f.dir === 'in' ? 10 : -10)} ${f.y}`} />)}
          {logo ? (
            <svg x={cx - hub * 0.62} y={cy - hub * 0.62} width={hub * 1.24} height={hub * 1.24} viewBox={logo.vb.join(' ')}>
              {logo.paths.map((p, i) => <path key={i} className="ds-logo" d={p.d} fillRule={p.evenodd ? 'evenodd' : undefined} opacity={p.soft ? 0.42 : undefined} />)}
            </svg>
          ) : <circle className="ds-hub" cx={cx} cy={cy} r={hub * 0.5} />}
        </svg>
        <ul>
          {all.map((f) => f.other && (
            <li key={f.r.id + f.dir} className={`is-${f.dir}`} style={{ top: f.y - row / 2, height: row, width: text } as CSSProperties}>
              <a href={hrefFor(view, f.other.id)} title={f.r.label}>
                <span className="sr-only">{f.dir === 'in' ? 'From' : 'To'} </span>
                <span className="ds-fan-name">{f.other.name}</span>
                {f.r.amountBn !== undefined && <b className="num">{bn(f.r.amountBn)}</b>}
                <span className="sr-only">, {KIND_LABEL[f.r.kind]}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Loops({ loops, snap, id, view }: { loops: Loop[]; snap: Snapshot; id: string; view: ViewId }) {
  const name = (x: string) => snap.entities.find((e) => e.id === x)?.name ?? x;
  return (
    <ul className="ds-loops">
      {loops.map((l) => {
        // 从本页这家公司起头念
        const k = l.nodes.indexOf(id);
        const nodes = [...l.nodes.slice(k), ...l.nodes.slice(0, k)];
        return (
          <li key={l.id}>
            {nodes.map((x, i) => <span key={x}>{i === 0 ? <b>{name(x)}</b> : <a href={hrefFor(view, x)}>{name(x)}</a>}<i aria-hidden="true">→</i></span>)}
            <b>{name(id)}</b>
          </li>
        );
      })}
    </ul>
  );
}

// ---- 按月的事件：改变资金关系或核心数字的直接列出，其余按月收着 ----
function MonthBlock({ month, list, snap, view, all = false }: { month: string; list: ChangeView[]; snap: Snapshot; view: ViewId; all?: boolean }) {
  const [open, setOpen] = useState(all);
  const major = list.filter((c) => c.weight);
  const shown = open ? list : major;
  const rest = list.length - major.length;
  return (
    <div className="ds-month">
      <h4 className="ds-month-k">{fmtMonth(month)}</h4>
      <div>
        {shown.length > 0 && <div className="rows">{shown.map((c) => <ChangeRow key={c.id} change={c} snap={snap} view={view} by="date" />)}</div>}
        {rest > 0 && !all && <button type="button" className="ds-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? 'Less' : `${rest} more`}</button>}
      </div>
    </div>
  );
}

function groupByMonth(changes: ChangeView[]) {
  const map = new Map<string, ChangeView[]>();
  for (const c of changes) map.set(c.date.slice(0, 7), [...(map.get(c.date.slice(0, 7)) ?? []), c]);
  return [...map.entries()];
}

const NEWS_LABEL: Record<NewsKind, string> = { theses: 'Convictions', events: 'Events', flows: 'Capital flows', metrics: 'Key metrics', calendar: 'Calendar' };
const NEWS_ORDER: NewsKind[] = ['flows', 'theses', 'events', 'metrics', 'calendar'];

/** 公司介绍：做什么、钱从哪来、在链条上的位置，右边是核对过的几个数和值得看的事 */
function ProfileBlock({ p }: { p: Profile }) {
  return (
    <section className="ds-profile" aria-label="Profile">
      <div className="ds-prose">
        <p className="ds-lead">{p.what}</p>
        <h3>Revenue model</h3>
        <p>{p.money}</p>
        <h3>Position in the value chain</h3>
        <p>{p.chain}</p>
        <h3>Key monitorables</h3>
        <ul>{p.watch.map((w) => <li key={w}>{w}</li>)}</ul>
      </div>
      {p.facts.length > 0 && (
        <dl className="ds-facts">
          {p.facts.map((f) => (
            <div key={f.k}>
              <dt>{f.k}</dt>
              <dd><b>{f.v}</b><a href={f.url} target="_blank" rel="noreferrer noopener">{/^\d{4}-\d{2}-\d{2}$/.test(f.asOf) ? asOfLabel(f.asOf) : f.asOf}</a></dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

export function Dossier({ snap, id, view, fresh = [] }: { snap: Snapshot; id: string; view: ViewId; fresh?: NewsKind[] }) {
  const isNew = (k: NewsKind) => fresh.includes(k);
  const [month, setMonth] = useState<string | null>(null);
  const e = snap.entities.find((x) => x.id === id);
  const changes = useMemo(
    () => snap.changes.filter((c) => c.entity === id || c.related?.includes(id)).sort((a, b) => b.date.localeCompare(a.date)),
    [snap.changes, id],
  );
  const months = useMemo(() => groupByMonth(changes), [changes]);
  const marks = useMemo<MonthlyEvent[]>(
    () => months.map(([m, list]) => ({ month: m, count: list.length, titles: [...list].sort((a, b) => Number(Boolean(b.weight)) - Number(Boolean(a.weight))).map((c) => c.title), dated: list.map((c) => ({ date: c.date, title: c.title })) })),
    [months],
  );
  if (!e) return <p className="empty">Not found</p>;

  const today = boardToday(snap);
  const ipo = e.ticker ? undefined : e.ipo;
  const ipoSources = ipo ? [...new Set([ipo.src, ...ipo.steps.flatMap((s) => (s.src ? [s.src] : []))])] : [];
  const metrics = snap.metrics.filter((m) => m.entity === id);
  const out = snap.relations.filter((r) => r.from === id);
  const inn = snap.relations.filter((r) => r.to === id);
  const loops = snap.loops.filter((l) => l.nodes.includes(id));
  const theses = snap.theses.filter((t) => t.entities.includes(id) || metrics.some((m) => t.metrics.includes(m.id)));
  const flowMax = Math.max(0, ...[...out, ...inn].map((r) => r.amountBn ?? 0));
  const cal = snap.calendar.filter((c) => c.entity === id).sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
  const next = cal.filter((c) => !c.date || c.date >= today);
  const past = cal.filter((c) => c.date && c.date < today).reverse();

  // 主图：自己的股价；美联储和美债用 10 年期收益率；都没有就用资金扇面
  const y10 = !e.ticker && e.rates?.length ? snap.rates.monthly.y10 : [];
  const bars = e.stats?.monthlyBars.length ? e.stats.monthlyBars : y10;
  const isRate = bars === y10 && y10.length > 0;
  const reads = bars.length === 0 ? [] : isRate ? rateReads(y10) : stockReads(e);
  const proxies = bars.length ? [] : (e.proxies ?? []).map((s) => {
    const peer = snap.entities.find((x) => x.ticker === s);
    return { symbol: s, name: peer?.name ?? snap.market.find((m) => m.symbol === s)?.name ?? s, id: peer?.id, bars: barsOf(snap, s) };
  }).filter((p) => p.bars.length > 0);
  const logo = LOGOS[id];
  const flows = inn.length + out.length;
  const fan = <FlowFan e={e} inn={inn} out={out} snap={snap} view={view} />;
  const fanInPlate = bars.length === 0 && flows > 0;
  const shownMonths = month ? months.filter(([m]) => m === month) : months;

  return (
    <article className="ds">
      <header className="plate ds-plate">
        <div className="ds-head">
          <h2 id="dossier-title" className="ds-title">{e.name}</h2>
          <p className="ds-code">
            {logo?.mark && <svg viewBox={logo.vb.join(' ')} style={logo.size ? { scale: `${2 * logo.size}`, transformOrigin: 'right center', marginRight: 4 } : undefined} aria-hidden="true">{logo.paths.map((p, i) => <path key={i} d={p.d} fillRule={p.evenodd ? 'evenodd' : undefined} opacity={p.soft ? 0.42 : undefined} />)}</svg>}
            {ipo ? `${ipo.ticker} · ${ipoStage(ipo, today)}` : entityCode(e)}
          </p>
          {!e.profile && <p className="ds-role">{e.role}</p>}
          {fresh.length > 0 && <p className="ds-new"><i className="news-mark" aria-hidden="true" />New in {NEWS_ORDER.filter(isNew).map((k) => NEWS_LABEL[k]).join(', ')}</p>}
        </div>
        {bars.length > 0 && (
          <MonthlyKChart
            bars={bars}
            early={isRate ? undefined : e.stats?.early}
            name={isRate ? 'UST 10Y' : undefined}
            unit={isRate ? '%' : undefined}
            log={!isRate}
            average={!isRate}
            height={360}
            events={marks}
            selectedMonth={month}
            onSelectMonth={(m) => setMonth((cur) => (cur === m ? null : m))}
            ariaLabel={`${isRate ? 'UST 10Y' : e.name} ${e.stats?.early ? `${e.stats.early.unit === 'day' ? 'daily' : 'weekly'} candles since listing` : `monthly candles, last ${bars.length} months`}. Arrow keys read one candle at a time, Enter filters events by month.`}
          />
        )}
        {reads.length > 0 && (
          <dl className="ds-reads">
            {reads.map((r) => <div key={r.k} title={r.title}><dt>{r.k}</dt><dd><Value v={r.v} /></dd></div>)}
          </dl>
        )}
        {ipo && (
          <div className="ds-ipo">
            <p className="ds-ipo-range"><span className="label">{ipo.exchange} · {ipo.range.includes('–') ? 'Price range' : 'IPO price'}</span><b>{ipo.range}</b></p>
            <IpoSteps ipo={ipo} today={today} />
            <p className="meta">{ipoSources.map((s) => <SourceChip key={s} source={snap.sources[s]} />)}</p>
          </div>
        )}
        {fanInPlate && fan}
      </header>

      <div className="ds-body">
        {e.profile && <ProfileBlock p={e.profile} />}
        {proxies.length > 0 && (
          <Section title="Listed proxies" open>
            {proxies.map((p) => (
              <div key={p.symbol} className="kchart-proxy">
                <h4>{p.id ? <a href={hrefFor(view, p.id)}>{p.name}</a> : p.name}</h4>
                <MonthlyKChart bars={p.bars} average log height={280} ariaLabel={`${p.name} monthly candles`} />
              </div>
            ))}
          </Section>
        )}

        {flows > 0 && (
          <Section title="Capital flows" count={flows} open={!fanInPlate} isNew={isNew('flows')}>
            {!fanInPlate && fan}
            {loops.length > 0 && (
              <details className="ds-sub"><summary>Circular financing <span className="count">{loops.length}</span></summary><Loops loops={loops} snap={snap} id={id} view={view} /></details>
            )}
            <details className="ds-sub">
              <summary>Terms <span className="count">{flows}</span></summary>
              {([['Inflows', inn, 'in'], ['Outflows', out, 'out']] as const).map(([label, list, dir]) => list.length > 0 && (
                <div key={dir}>
                  <p className="sub-label">{label}</p>
                  <div className="rows">{list.map((r) => <FlowRow key={r.id} r={r} dir={dir} snap={snap} view={view} max={flowMax} />)}</div>
                </div>
              ))}
            </details>
          </Section>
        )}

        {theses.length > 0 && (
          <Section title="Convictions" count={theses.length} open isNew={isNew('theses')}>
            <ul className="ds-theses">
              {theses.map((t) => { const r = readThesis(snap, t); return <li key={t.id}><a href={hrefForThesis(t.id)}><span>{t.title}</span><i>{r.state}</i></a></li>; })}
            </ul>
          </Section>
        )}

        {changes.length > 0 && (
          <Section title="Events" count={changes.length} open isNew={isNew('events')}>
            {month && <p className="ds-filter"><button type="button" className="link" onClick={() => setMonth(null)}>All months</button></p>}
            {month && shownMonths.length === 0 && <div className="ds-month"><h4 className="ds-month-k">{fmtMonth(month)}</h4><p className="rows-empty">None</p></div>}
            {shownMonths.map(([m, list]) => <MonthBlock key={`${m}-${month ?? ''}`} month={m} list={list} snap={snap} view={view} all={month !== null} />)}
          </Section>
        )}

        {e.fundamentals && e.fundamentals.quarters.length > 0 && <Section title="Financials" open><Financials f={e.fundamentals} /></Section>}

        {metrics.length > 0 && (
          <Section title="Key metrics" count={metrics.length} isNew={isNew('metrics')}>
            <div className="rows">{metrics.map((m) => <MetricRow key={m.id} m={m} snap={snap} />)}</div>
          </Section>
        )}

        {e.fundamentals && e.fundamentals.filings.length > 0 && <Section title="SEC filings" count={e.fundamentals.filings.length}><Filings f={e.fundamentals} /></Section>}

        {cal.length > 0 && (
          <Section title="Calendar" count={next.length} isNew={isNew('calendar')}>
            {([next, past] as const).map((list, i) => {
              const rows = <div className="rows">{list.map((c) => <VerifyItem key={c.id} c={c} snap={snap} view={view} theses={snap.theses.filter((t) => t.calendar.includes(c.id))} />)}</div>;
              if (!list.length) return null;
              return i === 0 ? <div key="next">{rows}</div> : <details key="past" className="ds-sub"><summary>Past <span className="count">{list.length}</span></summary>{rows}</details>;
            })}
          </Section>
        )}
      </div>
    </article>
  );
}
