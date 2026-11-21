// 第一层：资金链地图 + 两个关键数字 + 最新几条变动。点一个主体，右栏换成它的摘要卡（第二层）；再点"档案"才是第三层。
// 点"循环交易"：地图只留成圈的连线，右栏换成这些圈的清单，指着或展开哪一圈，地图上就只亮那一圈。
import { useEffect, useRef, useState } from 'react';
import type { ChangeView, Loop, Relation, Snapshot } from '../../shared/types.ts';
import { Delta, Entry, FlowRow, SourceChip, VerifyItem } from '../components.tsx';
import { bn, boardToday, hrefFor, ipoStage, KIND_LABEL, LAYER_LABEL, longDate, price, signed, todayIso } from '../lib.ts';
import { IpoSteps, Spark, SplitBar } from '../viz.tsx';
import { ChainMap } from './ChainMap.tsx';

const weight = (c: ChangeView) => Math.max(0, ...c.reactions.map((r) => Math.abs(r.z ?? 0)));
const CAPEX = ['msft', 'googl', 'amzn', 'meta'];

function Overview({ snap }: { snap: Snapshot }) {
  const latest = snap.changes.reduce((a, c) => (c.date > a ? c.date : a), '');
  const all = snap.changes.filter((c) => c.date === latest).sort((a, b) => weight(b) - weight(a));
  // 每个主体先各出一条，再按反应大小补齐，免得一家公司占满整栏
  const seen = new Set<string>();
  const firsts = all.filter((c) => (seen.has(c.entity) ? false : (seen.add(c.entity), true)));
  const list = [...firsts, ...all.filter((c) => !firsts.includes(c))].slice(0, 6);
  const upcoming = snap.calendar.filter((c) => c.date && c.date >= todayIso()).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 4);

  const capex = CAPEX.map((id) => ({
    key: id,
    name: snap.entities.find((e) => e.id === id)?.zh ?? id,
    value: snap.metrics.find((m) => m.id === `${id}.capex26`)?.history.at(-1)?.value ?? 0,
  }));
  const capexSum = capex.reduce((a, p) => a + p.value, 0);
  const live = snap.quotes.US10Y;
  const last = snap.rates.daily.at(-1);
  const prev = snap.rates.daily.at(-2);
  const y10 = live?.price ?? last?.y10;
  const y10chg = live?.chg ?? (last && prev ? (last.y10 - prev.y10) * 100 : 0);
  const y10line = snap.rates.daily.slice(-60).map((r) => r.y10);

  return (
    <>
      <div className="tiles swap">
        <a className="card tile" href={hrefFor('map', 'ust')}>
          <span className="tile-top">
            <span className="tile-main">
              <span className="stat-label">10 年期美债</span>
              <span className="stat-value num">{y10 === undefined ? '—' : `${y10.toFixed(2)}%`}</span>
              <span className="stat-sub num">{signed(y10chg, 1)}bp</span>
            </span>
            <Spark values={live ? [...y10line, live.price] : y10line} width={128} height={44} label="10 年期美债收益率，近 60 个交易日" />
          </span>
        </a>
        <div className="card tile">
          <span className="tile-main">
            <span className="stat-label">四大云巨头 2026 资本开支指引</span>
            <span className="stat-value num">${capexSum.toFixed(0)}B</span>
          </span>
          <SplitBar parts={capex} format={(v) => `$${v.toFixed(0)}B`} />
        </div>
      </div>
      <section className="card list swap" aria-labelledby="latest-title">
        <div className="card-head">
          <h2 id="latest-title" className="title">最新动态</h2>
          <span className="count">{longDate(latest)}</span>
          <a className="more" href={hrefFor('ledger')}>全部 {snap.changes.length} ›</a>
        </div>
        <div className="rows">
          {list.map((c) => <Entry key={c.id} change={c} snap={snap} view="map" />)}
        </div>
      </section>
      <section className="card list swap" aria-labelledby="next-title">
        <div className="card-head">
          <h2 id="next-title" className="title">近期日程</h2>
          <a className="more" href={hrefFor('verify')}>全部 {snap.calendar.length} ›</a>
        </div>
        <div className="rows">
          {upcoming.map((c) => <VerifyItem key={c.id} c={c} snap={snap} view="map" />)}
        </div>
      </section>
    </>
  );
}

const CLOSE = <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M1.5 1.5l9 9M10.5 1.5l-9 9" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>;

/** 循环交易的清单。折叠时是各方和每一段钱的相对大小（一段一条，颜色跟着钱的种类）；展开是每一笔的条款、日期和信源。 */
function Loops({ snap, onActive, onClose }: { snap: Snapshot; onActive: (l: Loop | null) => void; onClose: () => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const byId = new Map(snap.relations.map((r) => [r.id, r]));
  const zh = (id: string) => snap.entities.find((e) => e.id === id)?.zh ?? id;
  const legs = (l: Loop) => l.legs.map((ids) => ids.map((x) => byId.get(x)).filter((r): r is Relation => Boolean(r)));
  const max = Math.max(1, ...snap.loops.flatMap((l) => legs(l).map((leg) => leg.reduce((a, r) => a + (r.amountBn ?? 0), 0))));
  const active = hover ?? open;
  useEffect(() => { onActive(snap.loops.find((l) => l.id === active) ?? null); }, [active, snap.loops, onActive]);
  useEffect(() => () => onActive(null), [onActive]);

  const row = (l: Loop) => {
    const parts = legs(l);
    return (
      <details key={l.id} className="row loop" name="loop"
        onToggle={(ev) => { const on = ev.currentTarget.open; setOpen((cur) => (on ? l.id : cur === l.id ? null : cur)); }}
        onPointerEnter={() => setHover(l.id)} onPointerLeave={() => setHover(null)}>
        <summary>
          <span className="row-name loop-name">
            {l.nodes.map((n, i) => <span key={n}>{i > 0 && <span className="loop-sep" aria-hidden="true">{l.nodes.length === 2 ? '⇄' : '→'}</span>}{zh(n)}</span>)}
          </span>
          <span className="lanes" aria-hidden="true">
            {parts.map((leg, i) => (
              <span key={i} className="lane">
                {leg.map((r) => <i key={r.id} className={`bar-${r.kind}${r.amountBn === undefined ? ' bar-none' : ''}`} style={r.amountBn === undefined ? undefined : { width: `${(r.amountBn / max) * 100}%` }} />)}
              </span>
            ))}
          </span>
        </summary>
        <div className="row-body">
          {parts.map((leg, i) => (
            <div key={i} className="leg">
              <p className="leg-head">{zh(l.nodes[i])} <span aria-hidden="true">→</span><span className="sr-only">付给</span> {zh(l.nodes[(i + 1) % l.nodes.length])}</p>
              {leg.map((r) => (
                <div key={r.id} className="leg-item">
                  <p className="leg-line">
                    <span className="kind"><i className={`sw sw-${r.kind}`} />{KIND_LABEL[r.kind]}</span>
                    {r.amountBn !== undefined && <span className="leg-amt num">{bn(r.amountBn)}</span>}
                  </p>
                  <p className="leg-label">{r.label}</p>
                  {r.note && <p>{r.note}</p>}
                  <p className="meta"><span className="num muted">{r.asOf}</span><SourceChip source={snap.sources[r.src]} />{r.refs?.map((x) => <SourceChip key={x} source={snap.sources[x]} />)}</p>
                </div>
              ))}
            </div>
          ))}
        </div>
      </details>
    );
  };
  const two = snap.loops.filter((l) => l.nodes.length === 2);
  const three = snap.loops.filter((l) => l.nodes.length > 2);
  return (
    <section className="card list swap" aria-labelledby="loops-title">
      <div className="focus-head">
        <div className="focus-top">
          <h2 id="loops-title" className="title">循环交易</h2>
          <button type="button" className="icon-btn" aria-label="关闭循环交易" onClick={onClose}>{CLOSE}</button>
        </div>
        <p className="focus-role">一方付出的钱，经另一笔关系又回到这一方。</p>
      </div>
      {two.length > 0 && (
        <div>
          <p className="sub-label">两方 {two.length}</p>
          <div className="rows">{two.map(row)}</div>
        </div>
      )}
      {three.length > 0 && (
        <div>
          <p className="sub-label">三方 {three.length}</p>
          <div className="rows">{three.map(row)}</div>
        </div>
      )}
    </section>
  );
}

function Focus({ snap, id, onClear }: { snap: Snapshot; id: string; onClear: () => void }) {
  const e = snap.entities.find((x) => x.id === id);
  if (!e) return null;
  const out = snap.relations.filter((r) => r.from === id && r.kind !== 'rate');
  const inn = snap.relations.filter((r) => r.to === id && r.kind !== 'rate');
  const recent = snap.changes.filter((c) => c.entity === id || c.related?.includes(id)).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
  const q = e.ticker ? snap.quotes[e.ticker] : undefined;
  const ipo = e.ticker ? undefined : e.ipo;
  const flowMax = Math.max(0, ...[...out, ...inn].map((r) => r.amountBn ?? 0));
  return (
    <section className="card list swap" aria-labelledby="focus-title">
      <div className="focus-head">
        <div className="focus-top">
          <span className="label">{LAYER_LABEL[e.layer]}{e.ticker ? ` · ${e.ticker}` : ipo ? ` · ${ipo.ticker} · ${ipoStage(ipo, boardToday(snap))}` : e.proxies?.length ? ' · 未上市' : ''}</span>
          <button type="button" className="icon-btn" aria-label="取消选择" onClick={onClear}>
            {CLOSE}
          </button>
        </div>
        <h2 id="focus-title" className="title">{e.zh}</h2>
        {e.stats && e.ticker && (
          <div className="focus-quote">
            <div>
              <p className="quote-price"><span className="title-xl num">{price(q?.price ?? e.stats.last)}</span><Delta value={q?.chg ?? e.stats.d1} /></p>
              <p className="label">20 日 <Delta value={e.stats.d20} digits={1} /></p>
            </div>
            <Spark values={e.stats.spark} width={104} height={40} label={`${e.zh} 近 ${e.stats.spark.length} 个交易日收盘价`} />
          </div>
        )}
        {ipo && (
          <>
            <p className="quote-price"><span className="title-xl num">{ipo.range}</span><span className="label">{ipo.range.includes('–') ? '发行区间' : '发行价'}</span></p>
            <IpoSteps ipo={ipo} today={boardToday(snap)} />
          </>
        )}
        <p className="focus-role">{e.role}</p>
      </div>
      {out.length > 0 && (
        <div>
          <p className="sub-label">资金流出 {out.length}</p>
          <div className="rows">{out.map((r) => <FlowRow key={r.id} r={r} dir="out" snap={snap} view="map" max={flowMax} />)}</div>
        </div>
      )}
      {inn.length > 0 && (
        <div>
          <p className="sub-label">资金流入 {inn.length}</p>
          <div className="rows">{inn.map((r) => <FlowRow key={r.id} r={r} dir="in" snap={snap} view="map" max={flowMax} />)}</div>
        </div>
      )}
      {recent.length > 0 && (
        <div>
          <p className="sub-label">动态</p>
          <div className="rows">{recent.map((c) => <Entry key={c.id} change={c} snap={snap} view="map" by="date" />)}</div>
        </div>
      )}
      <p className="focus-actions"><a className="btn" href={hrefFor('map', id)}>查看详情 ›</a></p>
    </section>
  );
}

export function MapView({ snap }: { snap: Snapshot }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [loopsOnly, setLoopsOnly] = useState(false);
  const [activeLoop, setActiveLoop] = useState<Loop | null>(null);
  const rail = useRef<HTMLElement>(null);
  // 窄屏时右栏排在地图下面：选中主体后把摘要卡带进视野
  useEffect(() => {
    const el = rail.current;
    if (!selected || !el || el.getBoundingClientRect().top < innerHeight * 0.7) return;
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
  }, [selected]);
  return (
    <div className={`home${loopsOnly && !selected ? ' home-loops' : ''}`}>
      <section aria-label="资金流向图">
        <ChainMap snap={snap} selected={selected} onSelect={setSelected} loopsOnly={loopsOnly} onLoopsOnly={setLoopsOnly} activeLoop={loopsOnly ? activeLoop : null} />
      </section>
      <aside className="rail" ref={rail}>
        {selected ? <Focus key={selected} snap={snap} id={selected} onClear={() => setSelected(null)} />
          : loopsOnly ? <Loops snap={snap} onActive={setActiveLoop} onClose={() => setLoopsOnly(false)} />
          : <Overview snap={snap} />}
      </aside>
    </div>
  );
}
