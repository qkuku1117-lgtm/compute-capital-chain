// 利率页：资金的价格在往哪走。全部按月读：五年月 K + 同一把尺子上的曲线、联储每个人的表态、信用压力最先出现的地方。
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import type { Gauge, Metric, MonthlyBar, Official, Snapshot, Statement, Thesis } from '../../shared/types.ts';
import { monthPrior, readGauge, type GaugeReading } from '../../shared/gauges.ts';
import { MetricRow, SourceChip } from '../components.tsx';
import { Fig, Plate, Sec } from '../deco.tsx';
import { gaugeText } from '../gaugeviz.tsx';
import {
  asOfLabel,
  boardToday,
  fmtBp,
  fmtMonth,
  fmtPct,
  hrefFor,
  hrefForThesis,
  mainText,
  MONTH_EN,
  price,
  shortDate,
  signed,
  useWidth,
} from '../lib.ts';
import { chartable, MiniBars, numericPoints } from '../viz.tsx';

type TenorKey = 'y5' | 'y10' | 'y30';
const TENORS: { key: TenorKey; sym: string; name: string; at: number }[] = [
  { key: 'y5', sym: 'US5Y', name: '5Y', at: 0 },
  { key: 'y10', sym: 'US10Y', name: '10Y', at: 0.38 },
  { key: 'y30', sym: 'US30Y', name: '30Y', at: 1 },
];
type Months = Record<TenorKey, MonthlyBar[]>;

/** 三条序列对齐到共同的月份 */
function alignMonths(m: Snapshot['rates']['monthly']): Months {
  const has = (k: TenorKey) => new Set(m[k].map((b) => b.month));
  const s5 = has('y5'), s10 = has('y10'), s30 = has('y30');
  const both = (b: MonthlyBar) => s5.has(b.month) && s10.has(b.month) && s30.has(b.month);
  return { y5: m.y5.filter(both), y10: m.y10.filter(both), y30: m.y30.filter(both) };
}
/** 数字用大号、单位用小号 */
const U = ({ v, u }: { v: string; u: string }) => <>{v}<span className="rt-u">{u}</span></>;

/** 一条读数上的两条线，以及它属于哪条观点 */
interface Test { r: GaugeReading; thesis: Thesis }
const testsOn = (snap: Snapshot, hit: (g: Gauge) => boolean): Test[] =>
  snap.theses.flatMap((thesis) => thesis.gauges.filter(hit).map((g) => ({ r: readGauge(snap, g), thesis })));
const LINES = ['confirms', 'breaks'] as const;
const LINE_NAME = { confirms: 'Supporting', breaks: 'Invalidation' };
/** 方向由两条阈值的相对位置决定：支持阈值在上方时，读数不低于它为支持，不高于失效阈值为失效；反之亦然 */
const levelText = (g: Gauge, k: (typeof LINES)[number], unit: string) =>
  `${(g.confirms > g.breaks) === (k === 'confirms') ? '≥' : '≤'} ${gaugeText(g, g[k], unit)}`;
const lineText = (g: Gauge, k: (typeof LINES)[number], unit: string) => `${LINE_NAME[k]} threshold ${levelText(g, k, unit)}`;

// ---- 版画：一个月一道拱，三道主线是 5Y / 10Y / 30Y，半径就是收益率；最右边金色的是现在 ----
function RateArches({ m }: { m: Months }) {
  const [ref, W] = useWidth<HTMLDivElement>(1440);
  const [H, setH] = useState(520);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setH(Math.round(e.contentRect.height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  const n = m.y10.length;
  const small = W < 760;
  const base = H - 5;
  const xEnd = W * (small ? 0.62 : 0.8);
  const x = (i: number) => (n < 2 ? xEnd : -W * 0.03 + ((xEnd + W * 0.03) * i) / (n - 1));
  // 读数在左上方：排在它下面的那些月份，拱顶不许碰到字。右边的可以高出去
  const room = (small ? 236 : 300) - (small ? 16 : 26);
  const wide = m.y10.map((_, i) => Math.max(m.y5[i].close, m.y10[i].close, m.y30[i].close));
  const top = Math.max(...wide, 1);
  const k = Math.min(room / Math.max(...wide.filter((_, i) => small || x(i) < W * 0.6), 1), (H - 60) / top);
  const arc = (cx: number, r: number) => `M${(cx - r).toFixed(1)},${base}A${r.toFixed(1)},${r.toFixed(1)} 0 0 1 ${(cx + r).toFixed(1)},${base}`;
  return (
    <div ref={ref} className="rt-art">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        <defs>
          <linearGradient id="rt-hill" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={base - top * k} y2={base}>
            <stop offset="0" stopColor="var(--plate-hi)" /><stop offset="1" stopColor="var(--plate)" />
          </linearGradient>
        </defs>
        {m.y10.map((b, i) => {
          const rs = [m.y5[i].close, b.close, m.y30[i].close];
          const now = i === n - 1;
          const inner = Math.min(...rs);
          const rings: number[] = [];
          for (let r = inner - 0.34; r > 0.2; r -= 0.34) rings.push(r);
          return (
            <g key={b.month} className={now ? 'is-now' : undefined}>
              <path d={arc(x(i), Math.max(...rs) * k)} fill="url(#rt-hill)" stroke="none" />
              <path className="rt-ring" d={rings.map((r) => arc(x(i), r * k)).join('')} />
              <path className="rt-main" d={rs.map((r) => arc(x(i), r * k)).join('')} />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ---- 月 K + 期限差 + 曲线：三块共用一根时间轴和一把收益率尺子 ----
function YieldStage({ snap, m }: { snap: Snapshot; m: Months }) {
  const [tenor, setTenor] = useState<TenorKey>('y10');
  const [picked, setHover] = useState<number | null>(null);
  const [ref, W] = useWidth<HTMLDivElement>(1240);

  const n = m.y10.length;
  const hover = picked !== null && picked < n ? picked : null;
  const at = hover ?? n - 1;
  const spread = m.y30.map((b, i) => (b.close - m.y5[i].close) * 100);

  const rows: { key: TenorKey | 'spread'; name: string; values: number[]; bp: boolean }[] = [
    ...TENORS.map((t) => ({ key: t.key, name: t.name, values: m[t.key].map((b) => b.close * 100), bp: false })),
    { key: 'spread' as const, name: '30Y − 5Y', values: spread, bp: true },
  ];
  const back = (v: number[], k: number) => (at - k >= 0 ? v[at] - v[at - k] : null);

  const move = (x: number | null) => (x === null ? '—' : <U v={signed(Math.round(x), 0)} u="bp" />);

  const wide = W >= 860;
  const L = 44;
  const CW = 236;
  const gap = 64;
  const plotW = wide ? W - L - CW - gap : W - L - 66;
  const PH = wide ? 380 : 250;
  const T = 14;
  const SH = 76;
  const sTop = T + PH + 22;
  const axisY = sTop + SH + 20;
  const cTop = wide ? T : axisY + 34;
  const cH = wide ? PH : 170;
  const cX = wide ? L + plotW + gap : L;
  const cW = wide ? CW - 50 : W - L - 66;
  const H = wide ? axisY + 6 : cTop + cH + 28;

  const all = TENORS.flatMap((t) => m[t.key].flatMap((b) => [b.high, b.low]));
  const lo = Math.floor((Math.min(...all) - 0.15) * 2) / 2;
  const hi = Math.ceil((Math.max(...all) + 0.1) * 2) / 2;
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * PH;
  const cy = (v: number) => cTop + (1 - (v - lo) / (hi - lo)) * cH;
  const slot = plotW / n;
  const x = (i: number) => L + (i + 0.5) * slot;
  const bw = Math.max(2.5, Math.min(12, slot * 0.58));
  const ticks: number[] = [];
  for (let v = Math.ceil(lo); v <= hi; v += 1) ticks.push(v);
  const sHi = Math.max(10, ...spread);
  const sLo = Math.min(0, ...spread);
  const sy = (v: number) => sTop + ((sHi - v) / (sHi - sLo)) * SH;

  const bars = m[tenor];
  const last = bars[n - 1];
  const test = testsOn(snap, (g) => g.series === TENORS.find((q) => q.key === tenor)!.sym && (g.measure ?? 'close') === 'close')[0];
  // 联邦基金利率区间中点：只画有记录的月份
  const ffr = snap.metrics.find((q) => q.id === 'fed.range');
  const ffrSteps = useMemo(() => {
    const pts = ffr ? numericPoints(ffr) : [];
    return m.y10.flatMap((b, i) => {
      const p = pts.filter((q) => q.asOf.slice(0, 7) <= b.month).at(-1);
      return p ? [{ i, v: p.value }] : [];
    });
  }, [ffr, m]);

  const curveX = (t: number) => cX + 8 + t * (cW - 16);
  const curveAt = (i: number) => TENORS.map((t) => `${curveX(t.at)},${cy(m[t.key][i].close)}`).join(' ');
  const curves = (hover !== null && hover !== n - 1
    ? [{ i: hover, cls: 'is-sel', label: fmtMonth(m.y10[hover].month) }]
    : [{ i: n - 13, cls: 'is-y1', label: '12M ago' }, { i: n - 4, cls: 'is-m3', label: '3M ago' }]
  ).filter((c) => c.i >= 0);
  const ends = [...curves, { i: n - 1, cls: 'is-now', label: 'Latest' }].map((c) => ({ ...c, yy: cy(m.y30[c.i].close) })).sort((a, b) => a.yy - b.yy);
  for (let i = 1; i < ends.length; i++) if (ends[i].yy - ends[i - 1].yy < 15) ends[i].yy = ends[i - 1].yy + 15;

  const pick = (e: React.PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setHover(Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - r.left) / r.width) * n))));
  };
  const onKey = (e: KeyboardEvent) => {
    const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (e.key === 'Escape') setHover(null);
    if (!d) return;
    e.preventDefault();
    setHover(Math.max(0, Math.min(n - 1, at + d)));
  };
  const name = TENORS.find((t) => t.key === tenor)!.name;

  return (
    <>
      <table className="rt-table num">
        <thead>
          <tr>
            <th scope="col" className={hover !== null ? 'rt-month is-sel' : 'rt-month'} aria-live="polite">{fmtMonth(m.y10[at].month)}</th>
            <th scope="col">Yield</th><th scope="col">1M</th><th scope="col">3M</th><th scope="col">12M</th>
            <th scope="col" className="rt-wide">36M</th><th scope="col" className="rt-wide">{n >= 60 ? '5-year' : `${n}-month`} range, month-end</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const min = Math.min(...r.values), max = Math.max(...r.values);
            const pos = max > min ? ((r.values[at] - min) / (max - min)) * 100 : 50;
            const on = r.key === tenor;
            const edge = (v: number) => (r.bp ? signed(Math.round(v), 0) : (v / 100).toFixed(2));
            return (
              <tr key={r.key} className={on ? 'is-on' : undefined}>
                <th scope="row">
                  {r.key === 'spread' ? <span className="rt-tenor">{r.name}</span>
                    : <button type="button" className="rt-tenor" aria-pressed={on} onClick={() => setTenor(r.key as TenorKey)}>{r.name}</button>}
                </th>
                <td className="rt-now">{r.bp ? <U v={signed(Math.round(r.values[at]), 0)} u="bp" /> : <U v={(r.values[at] / 100).toFixed(2)} u="%" />}</td>
                <td>{move(back(r.values, 1))}</td>
                <td>{move(back(r.values, 3))}</td>
                <td>{move(back(r.values, 12))}</td>
                <td className="rt-wide">{move(back(r.values, 36))}</td>
                <td className="rt-wide rt-range">{<><small>{edge(min)}</small><span className="rt-rail" role="img" aria-label={`${Math.round(pos)}% of range`}><i style={{ left: `${pos}%` }} /></span><small>{edge(max)}</small></>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div ref={ref} className="rt-stage">
          <div tabIndex={0} role="group" aria-label={`UST ${name} monthly candles with the 5Y–30Y curve; use arrow keys to move by month`} onKeyDown={onKey} onBlur={() => setHover(null)}>
            <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true">
              {ticks.map((t) => (
                <g key={t}>
                  <line className="rt-grid" x1={L} x2={wide ? W - 50 : L + plotW} y1={y(t)} y2={y(t)} />
                  <text className="rt-axis" x={L - 10} y={y(t)} dy=".34em" textAnchor="end">{t}%</text>
                  {!wide && <line className="rt-grid" x1={cX} x2={cX + cW} y1={cy(t)} y2={cy(t)} />}
                </g>
              ))}
              {/* 年份分格 */}
              {m.y10.map((b, i) => (b.month.endsWith('-01') || i === 0) && (
                <g key={b.month}>
                  {i > 0 && <line className="rt-year" x1={L + i * slot} x2={L + i * slot} y1={T} y2={sTop + SH} />}
                  <text className="rt-axis" x={L + i * slot + (i > 0 ? 6 : 0)} y={axisY}>{n <= 14 ? fmtMonth(b.month) : b.month.slice(0, 4)}</text>
                </g>
              ))}
              {hover !== null && <rect className="rt-col" x={L + hover * slot} y={T} width={slot} height={sTop + SH - T} />}

              {/* 另外两个期限 */}
              {TENORS.filter((t) => t.key !== tenor).map((t) => (
                <polyline key={t.key} className="rt-other" points={m[t.key].map((b, i) => `${x(i)},${y(b.close)}`).join(' ')} />
              ))}
              {ffrSteps.length > 0 && (
                <path className="rt-ffr" d={ffrSteps.map((s, k) => `${k ? 'V' : `M${L + s.i * slot},`}${y(s.v)}H${L + (s.i + 1) * slot}`).join('')} />
              )}
              {/* 选中的期限：空心涨、实心跌，当月是金色 */}
              {bars.map((b, i) => {
                const up = b.close >= b.open;
                const t = Math.min(y(b.open), y(b.close));
                return (
                  <g key={b.month} className={`rt-k${up ? '' : ' is-down'}${i === n - 1 ? ' is-now' : ''}`}>
                    <line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={y(b.low)} />
                    <rect x={x(i) - bw / 2} y={t} width={bw} height={Math.max(1, Math.abs(y(b.open) - y(b.close)))} />
                  </g>
                );
              })}
              {/* 观点的两条阈值：宽屏标注在左侧，早期收益率较低，该处留白 */}
              {test && LINES.map((k) => {
                const v = test.r.gauge[k];
                return (
                  <g key={k} className={`rt-line-${k}`}>
                    <line x1={L} x2={L + plotW} y1={y(v)} y2={y(v)} />
                    {wide && <text x={L + 4} y={y(v) - 7}>{lineText(test.r.gauge, k, '%')}</text>}
                  </g>
                );
              })}
              {wide && <line className="rt-link" x1={x(n - 1) + bw} x2={curveX(TENORS.find((t) => t.key === tenor)!.at)} y1={y(last.close)} y2={y(last.close)} />}
              {TENORS.filter((t) => t.key !== tenor).map((t) => (
                <text key={t.key} className="rt-end" x={L + plotW + 6} y={y(m[t.key][n - 1].close)} dy=".34em">{t.name}</text>
              ))}
              {ffrSteps.length > 0 && <text className="rt-end is-ffr" x={L + plotW + 6} y={y(ffrSteps.at(-1)!.v)} dy=".34em">Fed funds</text>}

              {/* 30Y − 5Y */}
              {spread.map((v, i) => (
                <rect key={i} className={`rt-s${v < 0 ? ' is-neg' : ''}${i === n - 1 ? ' is-now' : ''}`} x={x(i) - bw / 2} width={bw} y={v >= 0 ? sy(v) : sy(0)} height={Math.max(1, Math.abs(sy(v) - sy(0)))} />
              ))}
              <line className="rt-zero" x1={L} x2={L + plotW} y1={sy(0)} y2={sy(0)} />
              <text className="rt-axis" x={L - 10} y={sy(0)} dy=".34em" textAnchor="end">0</text>
              <text className="rt-axis" x={L - 10} y={sTop} dy=".7em" textAnchor="end">{Math.round(sHi)}</text>
              <text className="rt-end" x={L + plotW + 6} y={sy(spread[n - 1])} dy=".34em">{wide ? '30Y − 5Y, bp' : '30Y − 5Y'}</text>

              {/* 收益率曲线：与左边同一把尺子 */}
              {TENORS.map((t) => (
                <text key={t.key} className="rt-axis" x={curveX(t.at)} y={wide ? sTop - 4 : cTop + cH + 20} textAnchor="middle">{t.name}</text>
              ))}
              {curves.map((c) => <polyline key={c.cls} className={`rt-curve ${c.cls}`} points={curveAt(c.i)} />)}
              <polyline className="rt-curve is-now" points={curveAt(n - 1)} />
              {TENORS.map((t) => <circle key={t.key} className="rt-dot" cx={curveX(t.at)} cy={cy(m[t.key][n - 1].close)} r={t.key === tenor ? 4 : 2.5} />)}
              {ends.map((e) => <text key={e.cls} className={`rt-end ${e.cls}`} x={cX + cW - 2} y={e.yy} dy=".34em">{e.label}</text>)}

              <rect x={L} y={T} width={plotW} height={sTop + SH - T} fill="transparent" onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setHover(null)} />
            </svg>
          </div>
      </div>
      {/* 窄屏图内放不下阈值标注，移到图下 */}
      {test && !wide && <ul className="rt-keys">{LINES.map((k) => <li key={k} className={`is-${k}`}>{lineText(test.r.gauge, k, '%')}</li>)}</ul>}
      {test && <p className="rt-tests">Related conviction <a href={hrefForThesis(test.thesis.id)}>{test.thesis.title}</a></p>}
    </>
  );
}

// ---- 联储：每个人想怎么走 ----
type Lean = 'cut' | 'hold' | 'hike' | 'larger' | 'none';
/** 从松到紧排，和利率的方向一致 */
const LEAN: { id: Exclude<Lean, 'none'>; label: string; what: string }[] = [
  { id: 'cut', label: 'Dovish', what: 'Rate cuts' },
  { id: 'hold', label: 'Neutral', what: 'Range unchanged' },
  { id: 'hike', label: 'Hawkish', what: 'Further hikes' },
  { id: 'larger', label: 'Most hawkish', what: 'Larger or faster hikes' },
];
/** 只按原文里明说的字面归类，逐个分句看；没有明说利率怎么走的一律算 none，不替人推断。 */
export function leanOf(text: string): Lean {
  const parts = text.split(/[，；。、;,]/);
  const says = (yes: RegExp, no: RegExp) => parts.some((p) => yes.test(p) && !no.test(p));
  const want = '(支持|主张|赞成|倾向|适宜|应|需要|有必要|预计|将采取|将在|呼吁|等待时间过长)';
  if (says(/更大幅度|更激进的措施|超出常规|更加陡峭|(考虑|支持|主张|倾向).{0,4}加.{0,3}50/, /反对|不需要|不必|不支持|不倾向|等同/)) return 'larger';
  if (says(new RegExp(`${want}.*(加息|收紧|提高)|(加息|收紧).*等待时间过长`), /反对.{0,8}(加息|收紧)|(不|未(?!来)|无需|暂停|停止).{0,8}(支持|需要|呼吁|加息|收紧)/)) return 'hike';
  if (says(new RegExp(`${want}.*(降息|放松|下调利率)`), /反对|不|未|才/)) return 'cut';
  if (says(/维持利率不变|按兵不动/, /反对|宣布/)) return 'hold'; // “宣布”是主席转述会议结果，不是个人主张
  return 'none';
}
const latestLean = (o: Official): Lean => o.statements.map((s) => leanOf(s.text)).filter((l) => l !== 'none').at(-1) ?? 'none';

/** 地区联储的投票权按年轮换：[几年一轮, 轮到的余数]。理事、正副主席和纽约联储一直有票 */
const ROTA: Record<string, [number, number]> = {
  芝加哥: [2, 1], 克利夫兰: [2, 0],
  波士顿: [3, 0], 费城: [3, 1], 里士满: [3, 2],
  圣路易斯: [3, 0], 达拉斯: [3, 1], 亚特兰大: [3, 2],
  堪萨斯城: [3, 0], 明尼阿波利斯: [3, 1], 旧金山: [3, 2],
};
function votesIn(o: Official, year: number): boolean {
  if (/理事|副主席|^主席|纽约/.test(o.role)) return true;
  const bank = Object.keys(ROTA).find((b) => o.role.includes(b));
  return bank ? year % ROTA[bank][0] === ROTA[bank][1] : o.voter2026 && year === 2026;
}

const nextMeeting = (snap: Snapshot): string | null =>
  snap.calendar.filter((c) => c.entity === 'fed' && c.kind === 'fed' && c.date > boardToday(snap) && /FOMC.*(决议|会议)/.test(c.title) && !/纪要/.test(c.title)).map((c) => c.date).sort()[0] ?? null;

function StatementLine({ s, snap }: { s: Statement; snap: Snapshot }) {
  return (
    <li>
      <span className="num muted">{shortDate(s.date)}</span>
      <div>
        <p>{s.text}</p>
        {s.quote && <blockquote lang="en">“{s.quote}”</blockquote>}
        <p className="meta">{s.venue && <span className="muted">{s.venue}</span>}<SourceChip source={snap.sources[s.src]} /></p>
      </div>
    </li>
  );
}

function Committee({ snap, meeting }: { snap: Snapshot; meeting: string | null }) {
  const today = boardToday(snap);
  const thisYear = Number(today.slice(0, 4));
  const year = Number((meeting ?? today).slice(0, 4));
  const surname = (o: Official) => o.name.split(' ').at(-1)!;
  const said = snap.officials.filter((o) => o.statements.length > 0);
  // 有票的贴着底线，没票的往上摞
  const of = (id: Lean) => said.filter((o) => latestLean(o) === id).sort((a, b) => Number(votesIn(b, year)) - Number(votesIn(a, year)) || surname(a).localeCompare(surname(b)));
  const groups = [...[...LEAN].reverse(), { id: 'none' as const, label: 'No explicit rate guidance', what: '' }].map((g) => ({ ...g, people: of(g.id) })).filter((g) => g.people.length > 0);
  return (
    <div className="rt-fomc">
      <p className="rt-legend"><span><i className="is-voter" />{meeting ? `Voting at the ${shortDate(meeting)} FOMC` : 'Voting member'}</span><span><i />Non-voting</span></p>
      <div className="rt-stances">
        {LEAN.map((g) => {
          const people = of(g.id);
          return (
            <section key={g.id} aria-label={`${g.label}: ${people.length}`}>
              <ul>{people.map((o) => <li key={o.id} className={votesIn(o, year) ? 'is-voter' : undefined} title={o.name}>{surname(o)}</li>)}</ul>
              <h3>{g.label}<b className="num">{people.length}</b><small>{g.what}</small></h3>
            </section>
          );
        })}
      </div>
      <details className="rt-roster">
        <summary>Statements by official<span className="count">{said.length}</span></summary>
        {groups.map((g) => (
          <section key={g.id}>
            <h3>{g.label}{g.what && `: ${g.what.toLowerCase()}`}</h3>
            {g.people.map((o) => {
              const [last, ...older] = [...o.statements].reverse();
              return (
                <div key={o.id} className="rt-person">
                  <p><b>{o.name}</b><small>{o.role}</small>{thisYear < 2027 && votesIn(o, 2027) && !votesIn(o, 2026) && <small>2027 voter</small>}</p>
                  <div>
                    <ul><StatementLine s={last} snap={snap} /></ul>
                    {older.length > 0 && <details><summary>{older.length} earlier {older.length === 1 ? 'statement' : 'statements'}</summary><ul>{older.map((s, i) => <StatementLine key={i} s={s} snap={snap} />)}</ul></details>}
                  </div>
                </div>
              );
            })}
          </section>
        ))}
      </details>
    </div>
  );
}

function Policy({ snap, meeting }: { snap: Snapshot; meeting: string | null }) {
  const metric = (id: string) => snap.metrics.find((m) => m.id === id);
  // 只留下一次会议的加息概率：开过的会不再显示
  const mon = meeting ? MONTH_EN[Number(meeting.slice(5, 7)) - 1].toLowerCase() : '';
  const rows: { k: string; m: Metric | undefined; monthly?: boolean }[] = [
    ...[25, 50].map((bp) => ({ k: `Implied probability, +${bp}bp`, m: metric(`fed.${mon}${bp}`) })),
    { k: 'Dot plot median, end-2026', m: metric('fed.dots') },
    { k: 'Core CPI MoM', m: metric('fed.corecpi'), monthly: true },
    { k: 'CPI MoM', m: metric('fed.cpi'), monthly: true },
  ];
  return (
    <dl className="rt-policy">
      {meeting && <div><dt>Next FOMC decision</dt><dd><a href={hrefFor('verify')}>{shortDate(meeting)}</a></dd></div>}
      {rows.map(({ k, m, monthly }) => {
        const p = m?.history.at(-1);
        if (!m || !p) return null;
        return (
          <div key={k} title={`${asOfLabel(p.asOf)} · ${p.text}${p.note ? ` · ${p.note}` : ''}`}>
            <dt>{k}{monthly && `, ${asOfLabel(p.asOf)}`}</dt>
            <dd>{monthly && chartable(m) && <MiniBars values={numericPoints(m).map((q) => q.value)} />}<span>{mainText(p.text)}</span></dd>
          </div>
        );
      })}
    </dl>
  );
}

// ---- 信用：每一项一条真实时间轴上的读数，两条线写在右边 ----
interface CreditCell { key: string; who: string; what: string; unit: string; pts: { asOf: string; v: number; text: string; src?: string }[]; test?: Test; href: string; line?: boolean }
const toT = (asOf: string) => {
  const [y, m = '6', d = '15'] = asOf.split('-');
  return Date.UTC(Number(y), Number(m.replace(/\D/g, '') || 6) - 1, Number(d) || 15);
};

/** 原文里的“低于 / 超过 / 约”要跟着数字走 */
const about = (t: string) => (/^(低于|不足)/.test(t) ? 'Below ' : /^(超过|高于)/.test(t) ? 'Above ' : /^(约|近)/.test(t) ? 'Approx. ' : '');

function CreditChart({ c, snap }: { c: CreditCell; snap: Snapshot }) {
  const [hover, setHover] = useState<number | null>(null);
  const [ref, W] = useWidth<HTMLDivElement>(560);
  const n = c.pts.length;
  const i = Math.min(hover ?? n - 1, n - 1);
  const p = c.pts[i];
  const g = c.test?.r.gauge;
  const text = (v: number) => (g && c.line ? gaugeText(g, v, c.unit) : `${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}${c.unit}`);
  const H = 190;
  const base = H - 26;
  const R = g ? 146 : 10;
  const vs = [...c.pts.map((q) => q.v), ...(g ? [g.confirms, g.breaks] : [])];
  // 指标从 0 起画，走势按自己的区间画
  const lo = c.line ? Math.min(...vs) : 0;
  const hi = Math.max(...vs);
  const y = (v: number) => 12 + (1 - (v - lo) / (hi - lo || 1)) * (base - 12 - (c.line ? 8 : 0));
  const t0 = toT(c.pts[0].asOf), t1 = toT(c.pts[n - 1].asOf);
  const x = (k: number) => 6 + (n < 2 ? 1 : (toT(c.pts[k].asOf) - t0) / (t1 - t0 || 1)) * (W - R - 12);
  // 横轴日期：先放两头，中间的放得下才放；走势按年份
  const labels: { k: number; text: string; from: number; to: number; anchor: 'start' | 'middle' | 'end' }[] = [];
  for (const k of [n - 1, 0, ...c.pts.map((_, q) => q).slice(1, -1).filter((q) => !c.line || c.pts[q].asOf.endsWith('-01'))]) {
    const s = c.line && k !== n - 1 && k !== 0 ? c.pts[k].asOf.slice(0, 4) : asOfLabel(c.pts[k].asOf);
    const w = s.length * 6.8;
    const anchor = k === 0 && n > 1 ? 'start' : k === n - 1 ? 'end' : 'middle';
    const from = x(k) - (anchor === 'start' ? 0 : anchor === 'end' ? w : w / 2);
    if (!labels.some((l) => from < l.to + 14 && l.from < from + w + 14)) labels.push({ k, text: s, from, to: from + w, anchor });
  }
  const near = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    for (let k = 1; k < n; k++) if (Math.abs(x(k) - px) < Math.abs(x(best) - px)) best = k;
    setHover(best);
  };
  const onKey = (e: KeyboardEvent) => {
    const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (!d) return;
    e.preventDefault();
    setHover(Math.max(0, Math.min(n - 1, i + d)));
  };
  // 和上个月（或上一期）比；只说“低于 / 超过”的读数没有准数，不算差
  const j = monthPrior(c.pts, i);
  const d = j >= 0 && !/Below|Above/.test(about(p.text) + about(c.pts[j].text)) ? Number((p.v - c.pts[j].v).toFixed(1)) : null;
  const step = d === null ? null : `${d === 0 ? 'Unchanged' : `${signed(d, Number.isInteger(d) ? 0 : 1)}${c.unit === '%' ? 'pp' : c.unit}`} since ${asOfLabel(c.pts[j].asOf)}`;
  return (
    <article className="rt-cell">
      <h3><a href={c.href}>{c.who}</a> <span>{c.what}</span></h3>
      <p className="rt-val">
        <b className="num" title={c.line ? undefined : p.text}>{about(p.text) && <small>{about(p.text)}</small>}{text(p.v)}</b>
        <span className="num muted">{asOfLabel(p.asOf)}</span>
        {step && <span className="num">{step}</span>}
      </p>
      <div ref={ref} className="rt-cellplot">
          <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} tabIndex={0} role="img" aria-label={`${c.who} ${c.what}, ${n} readings, latest ${text(c.pts[n - 1].v)}${g ? `. ${lineText(g, 'confirms', c.unit)}, ${lineText(g, 'breaks', c.unit)}` : ''}`}
            onPointerMove={near} onPointerDown={near} onPointerLeave={() => setHover(null)} onKeyDown={onKey} onBlur={() => setHover(null)}>
            <line className="rt-zero" x1="0" x2={W - R} y1={base} y2={base} />
            {g && LINES.map((k) => <line key={k} className={`rt-cut-${k}`} x1="0" x2={W - R + 4} y1={y(g[k])} y2={y(g[k])} />)}
            {!c.line && c.pts.map((q, k) => <line key={k} className="rt-stem" x1={x(k)} x2={x(k)} y1={y(q.v)} y2={base} />)}
            <polyline className="rt-line" points={c.pts.map((q, k) => `${x(k).toFixed(1)},${y(q.v).toFixed(1)}`).join(' ')} />
            {!c.line && c.pts.map((q, k) => <circle key={k} className="rt-pt" cx={x(k)} cy={y(q.v)} r="3" />)}
            <circle className="rt-dot" cx={x(i)} cy={y(p.v)} r="5" />
            {g && LINES.map((k) => <text key={k} className={`rt-cut-t is-${k}`} x={W - R + 10} y={y(g[k])} dy=".34em">{LINE_NAME[k]} {levelText(g, k, c.unit)}<title>{lineText(g, k, c.unit)}</title></text>)}
            {labels.map((l) => <text key={l.k} className="rt-axis" x={x(l.k)} y={base + 19} textAnchor={l.anchor}>{l.text}</text>)}
          </svg>
      </div>
      {p.src && <SourceChip source={snap.sources[p.src]} />}
    </article>
  );
}

const CREDIT: { id: string; what: string }[] = [
  { id: 'orcl.cds', what: '5Y CDS spread' },
  { id: 'crwv.bond', what: '2032 notes, yield' },
  { id: 'credit.cover', what: 'order-book coverage ratio, bonds' },
  { id: 'crwv.cds', what: '5Y CDS spread' },
  { id: 'credit.concession', what: 'median new-issue concession' },
];
const CREDIT_LIST = ['credit.hyper', 'credit.ai', 'orcl.debt', 'meta.outlook', 'anthropic.rating'];

function creditCells(snap: Snapshot): CreditCell[] {
  const out: CreditCell[] = CREDIT.flatMap(({ id, what }) => {
    const m = snap.metrics.find((x) => x.id === id);
    const pts = m ? numericPoints(m) : [];
    if (!m || !pts.length) return [];
    return [{
      key: id, who: m.entity === 'credit' ? 'Hyperscalers' : snap.entities.find((x) => x.id === m.entity)?.name ?? m.entity, what, unit: m.unit ?? '',
      pts: pts.map((p) => ({ asOf: p.asOf, v: p.value, text: p.text, src: p.src })),
      href: hrefFor('rates', m.entity),
      test: testsOn(snap, (g) => g.metric === id && (g.measure ?? 'value') === 'value')[0],
    }];
  });
  for (const test of testsOn(snap, (g) => g.series === 'HYG')) {
    if (test.r.history.length > 1) out.push({ key: test.r.gauge.id, who: 'HYG', what: test.r.gauge.label.replace(/^HYG /, ''), unit: test.r.unit, pts: test.r.history.map((h) => ({ asOf: h.asOf, v: h.value, text: '' })), line: true, test, href: hrefFor('rates', 'credit') });
  }
  return out;
}

/** 有线的按它检验的观点放在一起，没有线的放在后面 */
function Credit({ snap }: { snap: Snapshot }) {
  const cells = creditCells(snap);
  const rest = cells.filter((c) => !c.test);
  return (
    <>
      {snap.theses.map((t) => {
        const own = cells.filter((c) => c.test?.thesis.id === t.id);
        return own.length > 0 && (
          <section key={t.id} className="rt-group">
            <h3 className="rt-tests">Related conviction <a href={hrefForThesis(t.id)}>{t.title}</a></h3>
            <div className="rt-cells">{own.map((c) => <CreditChart key={c.key} c={c} snap={snap} />)}</div>
          </section>
        );
      })}
      {rest.length > 0 && <section className="rt-group"><h3 className="rt-tests">Other credit indicators</h3><div className="rt-cells">{rest.map((c) => <CreditChart key={c.key} c={c} snap={snap} />)}</div></section>}
    </>
  );
}

export function RatesView({ snap }: { snap: Snapshot }) {
  const months = useMemo(() => alignMonths(snap.rates.monthly), [snap.rates.monthly]);
  const hyg = snap.entities.find((e) => e.id === 'credit')?.stats;
  const range = snap.metrics.find((m) => m.id === 'fed.range');
  const now = range?.history.at(-1);
  const rangeText = now ? /[\d.]+–[\d.]+%/.exec(now.text)?.[0] ?? mainText(now.text) : null;
  // 联邦基金利率：和上个月比，写基点
  const pts = range ? numericPoints(range) : [];
  const prior = monthPrior(pts, pts.length - 1);
  const move = prior >= 0 ? Math.round((pts.at(-1)!.value - pts[prior].value) * 100) : null;
  const moved = pts.at(-1)?.asOf.startsWith(snap.clock.month) ? move : 0;
  const meeting = nextMeeting(snap);
  const rows = CREDIT_LIST.map((id) => snap.metrics.find((m) => m.id === id)).filter((m): m is Metric => Boolean(m));
  const yieldFig = (k: TenorKey, label: string) => {
    const b = months[k].at(-1);
    if (!b) return null;
    return <Fig k={label} v={<U v={b.close.toFixed(2)} u="%" />} s={b.chgBp !== undefined ? `${fmtBp(b.chgBp)} month to date` : null} />;
  };

  return (
    <>
      <Plate title="Rates" className="rt-plate" art={months.y10.length > 0 && <RateArches m={months} />}>
        <div className="plate-figs">
          {yieldFig('y10', 'UST 10Y')}
          {yieldFig('y30', 'UST 30Y')}
          {rangeText && <Fig k="Fed funds" v={<U v={rangeText.replace('%', '')} u="%" />} s={moved !== null ? (moved === 0 ? 'Unchanged month to date' : `${fmtBp(moved)} month to date`) : null} />}
          {hyg && <Fig k="HYG" v={`$${price(hyg.last)}`} s={`${fmtPct(hyg.month.mtd, 1)} month to date`} />}
        </div>
      </Plate>

      {months.y10.length > 1 && (
        <Sec id="rt-ust" title="Treasuries"><YieldStage snap={snap} m={months} /></Sec>
      )}

      <Sec id="rt-fed" title="Fed">
        <div className="rt-fed"><Policy snap={snap} meeting={meeting} /><Committee snap={snap} meeting={meeting} /></div>
      </Sec>

      <Sec id="rt-credit" title="Credit">
        <Credit snap={snap} />
        <div className="rows rt-rows">
          {rows.map((m) => <MetricRow key={m.id} m={m} snap={snap} owner={m.entity === 'credit' ? undefined : snap.entities.find((e) => e.id === m.entity)?.name} />)}
        </div>
      </Sec>
    </>
  );
}
