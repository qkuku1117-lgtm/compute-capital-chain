// 总览里的一栏：各组放到同一把尺子上，谁走在前、谁落在后。点一个名字，下面换成它的月 K 大图。
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { GROUPS, type GroupId } from '../../shared/market.ts';
import type { EarlyBars, MonthlyBar, MonthStats, Snapshot } from '../../shared/types.ts';
import { MonthlyKChart } from '../charts.tsx';
import { Sec } from '../deco.tsx';
import { fmtMonth, fmtPct, hrefFor, signed, useWidth } from '../lib.ts';

interface Row {
  symbol: string;
  name: string;
  group?: GroupId;
  bars: MonthlyBar[];
  early?: EarlyBars;
  month: MonthStats;
  /** 这个月还没有数据时为 null，不拿上个月的顶替 */
  mtd: number | null;
  /** 有档案的公司才有 */
  sheet?: string;
}
type Measure = 'mtd' | 'm3' | 'm12' | 'vsAvg10';
const MEASURES: { id: Measure; label: string; title: string }[] = [
  { id: 'mtd', label: '1M', title: 'Latest close vs previous month-end' },
  { id: 'm3', label: '3M', title: 'Latest close vs 3 month-ends ago' },
  { id: 'm12', label: '12M', title: 'Latest close vs 12 month-ends ago' },
  { id: 'vsAvg10', label: 'vs 10-month average', title: 'Latest close vs the mean of the last 10 monthly closes' },
];
const valueOf = (r: Row, m: Measure) => (m === 'mtd' ? r.mtd : r.month[m]);
const INDEX = 'QQQ';
/** 取整的涨跌：四舍五入到 0 的不带符号 */
const whole = (v: number) => (Math.abs(v) < 0.5 ? '0%' : fmtPct(v, 0));

function rowsOf(snap: Snapshot): Row[] {
  const rows: Row[] = [
    ...snap.market.map((m) => ({ symbol: m.symbol, name: m.name, group: m.group, bars: m.stats.monthlyBars, early: m.stats.early, month: m.stats.month, mtd: m.stats.month.mtd })),
    ...snap.entities.filter((e) => e.ticker && e.stats).map((e) => ({
      symbol: e.ticker!,
      // ETF 直接叫代码：HYG 就是 HYG
      name: GROUPS.some((g) => g.etf === e.ticker) ? e.ticker! : e.name,
      group: e.group, bars: e.stats!.monthlyBars, early: e.stats!.early, month: e.stats!.month, mtd: e.stats!.month.mtd, sheet: hrefFor('map', e.id),
    })),
  ].filter((r) => r.bars.length > 0);
  const end = rows.reduce((m, r) => (r.bars.at(-1)!.month > m ? r.bars.at(-1)!.month : m), '');
  for (const r of rows) if (r.bars.at(-1)!.month < end) r.mtd = null;
  return rows;
}

// ---- 排字：名字跟在记号旁边，撞上了就换一行 ----
const LANE = 26;
let pen: CanvasRenderingContext2D | null = null;
const widthOf = (text: string, font: string) => {
  pen ??= document.createElement('canvas').getContext('2d')!;
  pen.font = font;
  return Math.ceil(pen.measureText(text).width);
};
interface Spot { row: Row; text: string; x: number; left: number; width: number; lane: number; side: 'left' | 'right'; lead: boolean }

function layout(rows: Row[], measure: Measure, X: (v: number) => number, W: number, etf: string | undefined, ref: number | null, font: string) {
  const known = rows.filter((r) => valueOf(r, measure) !== null);
  const lead = known.find((r) => r.symbol === etf);
  const bar = lead ? X(valueOf(lead, measure)!) : null;
  const lanes: [number, number][][] = [];
  const spots: Spot[] = [];
  const put = (row: Row, x: number) => {
    const text = `${row.name} ${whole(valueOf(row, measure)!)}`;
    const width = widthOf(text, row === lead ? font.replace(/^(normal )?\d+/, '700') : font) + 6;
    const sides = (['right', 'left'] as const).map((side) => ({ side, left: side === 'right' ? x + 8 : x - 8 - width }));
    const fits = sides.filter((s) => s.left >= 0 && s.left + width <= W);
    const pool = fits.length ? fits : [{ side: 'right' as const, left: Math.max(0, Math.min(W - width, x + 8)) }];
    // 先躲开 ETF 的粗线，再躲开纳指的细线；实在躲不开就由文字的底色盖住线
    const over = (s: { left: number }, v: number | null) => v !== null && v > s.left - 3 && v < s.left + width + 3;
    const cost = (s: { left: number }) => (row !== lead && over(s, bar) ? 2 : 0) + (over(s, ref) ? 1 : 0);
    const best = Math.min(...pool.map(cost));
    const options = pool.filter((s) => cost(s) === best);
    for (let lane = 0; ; lane++) {
      const taken = (lanes[lane] ??= []);
      for (const o of options) {
        const a = Math.min(o.left, x - 5);
        const z = Math.max(o.left + width, x + 5);
        if (taken.some(([p, q]) => a < q + 10 && z > p - 10)) continue;
        taken.push([a, z]);
        spots.push({ row, text, x, left: o.left, width, lane, side: o.side, lead: row === lead });
        return;
      }
    }
  };
  if (lead) put(lead, X(valueOf(lead, measure)!));
  for (const r of known.filter((k) => k !== lead).sort((a, b) => valueOf(b, measure)! - valueOf(a, measure)!)) put(r, X(valueOf(r, measure)!));
  // 上市不够久、这个口径还没有读数的：从左边找空着的地方放，不碰 ETF 的粗线；没有空地就在下面另起一行
  const full = lanes.length;
  const young = rows.filter((r) => valueOf(r, measure) === null).map((row) => {
    const text = `${row.name}, ${row.bars.length} ${row.bars.length === 1 ? 'month' : 'months'} of trading`;
    const width = widthOf(text, font) + 6;
    for (let lane = 0; ; lane++) {
      const taken = (lanes[lane] ??= []);
      for (const left of [0, ...taken.map(([, z]) => z + 14)]) {
        if (left > 0 && left + width > W) continue;
        if (taken.some(([p, q]) => left < q + 10 && left + width > p - 10)) continue;
        if (lane < full && bar !== null && bar > left - 6 && bar < left + width + 6) continue;
        taken.push([left, left + width]);
        return { row, text, left, lane, width };
      }
    }
  });
  return { spots, lanes: lanes.length, full, lead: bar, young };
}

function Board({ rows, measure, symbol, onPick }: { rows: Row[]; measure: Measure; symbol: string; onPick: (symbol: string) => void }) {
  const [ref, w] = useWidth<HTMLDivElement>(1100);
  const [font, setFont] = useState('500 14px sans-serif');
  useLayoutEffect(() => {
    if (!ref.current) return;
    const cs = getComputedStyle(ref.current);
    setFont(`${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`);
  }, [w]);
  const index = rows.find((r) => r.symbol === INDEX);
  const base = index ? valueOf(index, measure) : null;
  const { X, ticks } = useMemo(() => {
    const v = rows.map((r) => valueOf(r, measure)).filter((x): x is number => x !== null).concat(0);
    const lo = Math.min(...v);
    const hi = Math.max(...v);
    const step = [5, 10, 20, 25, 50, 100, 200, 500].find((s) => (hi - lo) / s <= (w < 560 ? 4 : 8)) ?? 1000;
    const [a, z] = [lo - (hi - lo) * 0.02, hi + (hi - lo) * 0.02];
    const scale = (x: number) => 6 + ((x - a) / (z - a || 1)) * (w - 12);
    return { X: scale, ticks: Array.from({ length: Math.floor(hi / step) - Math.ceil(lo / step) + 1 }, (_, i) => (Math.ceil(lo / step) + i) * step) };
  }, [rows, measure, w]);
  const at = base === null ? null : X(base);
  const groups = GROUPS.filter((g) => g.id !== 'index').map((g) => ({ ...g, rows: rows.filter((r) => r.group === g.id) })).filter((g) => g.rows.length > 0);
  const button = (r: Row, children: React.ReactNode, cls = '', style?: React.CSSProperties) => (
    <button key={r.symbol} type="button" className={`st-name${cls}`} style={style} aria-pressed={r.symbol === symbol} onClick={() => onPick(r.symbol)}>{children}</button>
  );
  const indexText = index && base !== null ? `${index.name} ${whole(base)}` : '';
  const indexW = widthOf(indexText, font) + 6;

  return (
    <div className="st-board">
      <div className="st-row st-top">
        <span />
        <div className="st-track" ref={ref}>
          {index && at !== null && button(index, indexText, ' is-index', { left: Math.max(0, Math.min(w - indexW, at - indexW / 2)), width: indexW })}
          {ticks.map((t) => <span key={t} className="st-tick" style={{ left: X(t) }}>{t === 0 ? '0%' : `${signed(t, 0)}%`}</span>)}
        </div>
      </div>
      {groups.map((g) => {
        const l = layout(g.rows, measure, X, w, g.etf, at, font);
        return (
          <div key={g.id} className="st-row">
            <h3>{g.name}</h3>
            <div className="st-track" style={{ height: l.lanes * LANE }}>
              {ticks.map((t) => <i key={t} className={`st-grid${t === 0 ? ' is-zero' : ''}`} style={{ left: X(t) }} />)}
              {at !== null && <i className="st-index" style={{ left: at }} />}
              {l.lead !== null && <i className="st-etf" style={{ left: l.lead, height: l.full * LANE }} />}
              {l.spots.map((s) => button(
                s.row,
                <><span className="st-text">{s.text}</span>{!s.lead && <i className="st-dot" style={s.side === 'right' ? { left: -11 } : { right: -11 }} />}</>,
                s.lead ? ' is-etf' : '',
                { left: s.left, top: s.lane * LANE, width: s.width },
              ))}
              {l.young.map((y) => button(y.row, <span className="st-text">{y.text}</span>, ' is-young', { left: y.left, top: y.lane * LANE, width: y.width }))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function readsOf(r: Row) {
  const m = r.month;
  return [
    { k: 'This month', v: fmtPct(r.mtd), title: MEASURES[0].title },
    { k: '3 months', v: fmtPct(m.m3), title: MEASURES[1].title },
    { k: '12 months', v: fmtPct(m.m12), title: MEASURES[2].title },
    { k: '12 months vs Nasdaq 100', v: r.symbol === INDEX || m.rel12 === null ? '—' : `${signed(m.rel12, 1)}pp`, title: '12-month return minus Nasdaq 100, percentage points' },
    { k: 'vs 10-month average', v: fmtPct(m.vsAvg10), title: MEASURES[3].title },
    { k: m.months >= 60 ? 'Off 5-year high' : 'Off high', v: fmtPct(m.offHigh), title: `High in ${fmtMonth(m.high.month)}` },
  ].filter((x) => x.v !== '—');
}

export function Standings({ snap }: { snap: Snapshot }) {
  const [measure, setMeasure] = useState<Measure>('m12');
  const [symbol, setSymbol] = useState('SOXX');
  const panel = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => rowsOf(snap), [snap]);
  const row = rows.find((r) => r.symbol === symbol) ?? rows[0];
  if (!row) return null;
  // 大图没露全时滚进来，本来就看得见则不动
  const pick = (s: string) => {
    setSymbol(s);
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' }));
  };
  return (
    <Sec
      id="st-title"
      className="st"
      title="Relative performance"
      aside={
        <div className="seg" role="group" aria-label="Measure">
          {MEASURES.map((m) => <button key={m.id} type="button" title={m.title} aria-pressed={measure === m.id} onClick={() => setMeasure(m.id)}>{m.label}</button>)}
        </div>
      }
    >
      <Board rows={rows} measure={measure} symbol={row.symbol} onPick={pick} />
      <div className="st-panel" ref={panel}>
        <div className="st-chart">
          <h3>{row.name}{row.name !== row.symbol && <span>{row.symbol}</span>}{row.sheet && <a href={row.sheet}>Company profile</a>}</h3>
          <MonthlyKChart key={row.symbol} bars={row.bars} early={row.early} average log height={380} ariaLabel={`${row.name} ${row.early ? (row.early.unit === 'day' ? 'daily' : 'weekly') : 'monthly'} candles. Arrow keys read one candle at a time.`} />
        </div>
        <dl className="st-reads">
          {readsOf(row).map((x) => <div key={x.k} title={x.title}><dt>{x.k}</dt><dd>{x.v}</dd></div>)}
        </dl>
      </div>
    </Sec>
  );
}
