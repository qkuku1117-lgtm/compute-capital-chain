// 观测指标的画法：一根横向刻度，两条线。左边越过去是推翻，右边越过去是印证，所有指标都朝同一个方向读。
// 刻度上方是过去 12 个月走过的路（从上往下 = 从早到晚），金点是现在，空心点是上一次。
import { useState } from 'react';
import type { Gauge, Snapshot } from '../shared/types.ts';
import { comparable, monthOf, monthPrior, placeOf, type GaugeReading } from '../shared/gauges.ts';
import { asOfLabel, fmtMonth, MONTH_EN, useWidth, withUnit } from './lib.ts';

/** 带正负号的口径：变化、相对均线、相对对照。0 不带号 */
const isDelta = (g: Gauge) => g.measure !== undefined && g.measure !== 'value' && g.measure !== 'close';
export const gaugeText = (g: Gauge, v: number, unit = '') => v === 0 && unit === '$B' ? '$0' : `${isDelta(g) && v > 0 ? '+' : ''}${withUnit(v, unit)}`;
export const SIDE_LABEL: Record<GaugeReading['side'], string> = { confirms: 'Supporting', between: 'Neutral', breaks: 'Contradicting', none: 'No data' };
/** 过期的读数照常显示，但不计入结论 */
export const sideLabel = (r: GaugeReading) => (r.stale ? 'Stale' : SIDE_LABEL[r.side]);
/** 读数时点：财季的“指引”写成 guide，其余照数据 */
export const gaugeAsOf = (asOf: string) => asOfLabel(asOf).replace(/\s*指引/, ' guide');
/** 写全年份的时点 */
export const asOfFull = (asOf: string) => {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asOf);
  if (day) return `${MONTH_EN[Number(day[2]) - 1]} ${Number(day[3])}, ${day[1]}`;
  const quarter = /^(\d{4})-(Q\d)$/.exec(asOf);
  return quarter ? `${quarter[2]} ${quarter[1]}` : /^\d{4}-\d{2}$/.test(asOf) ? fmtMonth(asOf) : gaugeAsOf(asOf);
};

const monthNo = (ym: string) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7));
/** 离本月底几个月：月收盘和季度算月底，带日期的按当天 */
function ageOf(asOf: string, month: string | null, now: string): number | null {
  const day = /^\d{4}-\d{2}-(\d{2})$/.exec(asOf)?.[1];
  const ym = day ? asOf.slice(0, 7) : month ?? monthOf(asOf);
  return ym ? Math.min(0, monthNo(ym) - monthNo(now) + (day ? Number(day) / 31 - 1 : 0)) : null;
}

/** 大读数：数字用几何字，单位换无衬线 */
export function GaugeValue({ reading: r }: { reading: GaugeReading }) {
  if (r.value === null) return <>—</>;
  const [, head, tail] = /^(.*\d)(\D*)$/.exec(gaugeText(r.gauge, r.value, r.unit)) ?? ['', '—', ''];
  return <>{head}{tail && <span className="gv-unit">{tail}</span>}</>;
}

interface LineProps { snap: Snapshot; reading: GaugeReading; compact?: boolean; tall?: boolean }
export function GaugeLine(props: LineProps) {
  const { value, stale, gauge } = props.reading;
  const p = props.reading.p ?? (stale && value !== null ? placeOf(gauge, value) : null);
  return value === null || p === null ? null : <Line {...props} value={value} p={p} />;
}

function Line({ snap, reading: r, value, p: place, compact = false, tall = false }: LineProps & { value: number; p: number }) {
  const [ref, box] = useWidth<HTMLDivElement>(560);
  const W = Math.max(200, box);
  const [at, setAt] = useState<number | null>(null);
  const { gauge: g, unit, history } = r;
  const now = snap.clock.month;
  const text = (v: number) => gaugeText(g, v, unit);
  const last = history.length - 1;
  const before = monthPrior(history, last);
  const prior = before >= 0 && !r.stale ? history[before] : null;
  const pts = history.flatMap((h, i) => {
    const age = ageOf(h.asOf, h.month, now);
    return age !== null && age > -12.01 ? [{ ...h, i, age, p: placeOf(g, h.value) }] : [];
  });
  // 同一天公布的实际值和指引不算走过的路
  const strip = !compact && pts.length > 1 && pts.at(-1)!.age - pts[0].age > 0.1;

  // 两条线的位置固定，几条指标上下对齐；两条线之外按各自走过的最远处定比例，不截断
  const G = compact ? 0 : 44;
  const x0 = G;
  const span = W - G;
  const edge = span < 400 ? 0.36 : 0.3;
  const xb = x0 + span * edge;
  const xc = x0 + span * (1 - edge);
  const seen = [place, ...(prior ? [placeOf(g, prior.value)] : []), ...(strip ? pts.map((q) => q.p) : [])];
  const lo = Math.min(-0.7, ...seen);
  const hi = Math.max(1.7, ...seen);
  const [roomL, roomR] = [xb - x0 - 14, W - xc - 14];
  const x = (p: number) => (p < 0 ? xb - (p / lo) * roomL : p > 1 ? xc + ((p - 1) / (hi - 1)) * roomR : xb + p * (xc - xb));

  const top = 24;
  const base = top + (strip ? (tall ? 148 : 92) : compact ? 12 : 26);
  const y = (age: number) => base + (age / 12) * (base - top - 6);
  const xn = x(place);
  const xp = prior ? x(placeOf(g, prior.value)) : null;
  const nowText = compact ? `${gaugeAsOf(r.asOf!)} ${text(value)}` : gaugeAsOf(r.asOf!);
  const priorText = prior ? `${gaugeAsOf(prior.asOf)} ${text(prior.value)}` : '';

  // 刻度下面的两个标签：各往外侧让，仍然挤就把上一次的放到第二行
  const wide = (s: string) => s.length * 6.9 + 4;
  const fit = (left: number, w: number) => Math.max(x0, Math.min(W - w, left));
  const [wn, wp] = [wide(nowText), wide(priorText)];
  let ln = fit(xn - wn / 2, wn);
  let lp = xp === null ? 0 : fit(xp - wp / 2, wp);
  const hits = () => xp !== null && ln < lp + wp + 8 && lp < ln + wn + 8;
  if (xp !== null && hits()) {
    if (xp < xn) { lp = fit(xp + 6 - wp, wp); ln = fit(Math.max(xn - 6, lp + wp + 10), wn); } else { ln = fit(xn + 6 - wn, wn); lp = fit(Math.max(xp - 6, ln + wn + 10), wp); }
  }
  const second = hits();
  if (second) lp = fit(xp! - wp / 2, wp);
  const H = base + (second && !compact ? 44 : 28);

  const pick = at === null ? null : pts[Math.min(at, pts.length - 1)];
  const pickText = pick ? `${asOfFull(pick.asOf)}  ${text(pick.value)}` : '';
  const tail = pts.at(-1);
  // 读数之间只用直线连，不画没有发生过的数值；口径不同的两次不连
  const route = pts.map((q, i) => `${!i || !comparable(pts[i - 1].asOf, q.asOf) ? 'M' : 'L'}${x(q.p).toFixed(1)} ${y(q.age).toFixed(1)}`).join('');
  const start = new Date(Number(now.slice(0, 4)) - 1, Number(now.slice(5, 7)) - 1, 1);
  const label = `${g.label} ${text(value)}, ${gaugeAsOf(r.asOf!)}. ${sideLabel(r)}. Invalidation threshold ${text(g.breaks)}, supporting threshold ${text(g.confirms)}.${prior ? ` Previous ${priorText}.` : ''}`;
  const id = `gv-${g.id.replace(/[^\w-]/g, '')}${compact ? '-c' : ''}`;

  return (
    <div ref={ref} className={`gv${compact ? ' gv-compact' : ''}${r.stale ? ' is-stale' : ''}`}>
      <svg
        width={W}
        height={H}
        role="img"
        aria-label={label}
        tabIndex={strip ? 0 : undefined}
        onPointerMove={strip ? (e) => {
          const py = e.clientY - e.currentTarget.getBoundingClientRect().top;
          setAt(pts.reduce((b, q, i) => (Math.abs(y(q.age) - py) < Math.abs(y(pts[b].age) - py) ? i : b), 0));
        } : undefined}
        onPointerLeave={() => setAt(null)}
        onBlur={() => setAt(null)}
        onKeyDown={strip ? (e) => {
          const step = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : 0;
          if (!step) return;
          e.preventDefault();
          setAt(Math.max(0, Math.min(pts.length - 1, (at ?? pts.length - 1) + step)));
        } : undefined}
      >
        <defs>
          <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line className="gv-hatch" x1="0" y1="0" x2="0" y2="6" /></pattern>
          {/* 越早越淡 */}
          <linearGradient id={`${id}-t`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={top} y2={base}><stop className="gv-old" offset="0" /><stop className="gv-new" offset=".8" /></linearGradient>
        </defs>
        <rect x={x0} y={top} width={xb - x0} height={base - top} fill={`url(#${id})`} />
        <rect className="gv-good" x={xc} y={top} width={W - xc} height={base - top} />
        <line className="gv-breaks" x1={xb} x2={xb} y1={6} y2={base} />
        <line className="gv-confirms" x1={xc} x2={xc} y1={6} y2={base} />
        <text className="gv-t gv-t-breaks" x={xb - 7} y={16} textAnchor="end">Invalidation {text(g.breaks)}</text>
        <text className="gv-t gv-t-confirms" x={xc + 7} y={16}>Supporting {text(g.confirms)}</text>
        {strip && (
          <>
            <text className="gv-t gv-t-q" x={0} y={top + 12}>{MONTH_EN[start.getMonth()]}</text>
            <text className="gv-t gv-t-q" x={0} y={top + 27}>{start.getFullYear()}</text>
            <text className="gv-t gv-t-q" x={0} y={base + 4}>{MONTH_EN[start.getMonth()]}</text>
            <path className="gv-path" d={route} stroke={`url(#${id}-t)`} />
            {/* 最后一次读数之后还没有新的：虚线垂到现在 */}
            {tail && tail.age < -0.05 && <line className="gv-hold" x1={x(tail.p)} x2={x(tail.p)} y1={y(tail.age)} y2={base} />}
            {pts.map((q) => <circle key={q.i} className="gv-pt" cx={x(q.p)} cy={y(q.age)} r="2.4" />)}
          </>
        )}
        <line className="gv-base" x1={x0} x2={W} y1={base} y2={base} />
        {xp !== null && (
          <>
            <line className="gv-move" x1={xp} x2={xn} y1={base} y2={base} />
            <circle className="gv-prev" cx={xp} cy={base} r="4" />
          </>
        )}
        <circle className="gv-now" cx={xn} cy={base} r={tall ? 8 : 6.5} />
        <text className="gv-t gv-t-now" x={ln} y={base + 24}>{nowText}</text>
        {prior && !(compact && second) && <text className="gv-t gv-t-q" x={lp} y={base + (second ? 40 : 24)}>{priorText}</text>}
        {pick && strip && (
          <g className="gv-pick">
            <circle cx={x(pick.p)} cy={y(pick.age)} r="4.5" />
            <text className="gv-t" x={x(pick.p) + (x(pick.p) > x0 + span / 2 ? -11 : 11)} y={Math.max(top + 12, Math.min(base - 8, y(pick.age) + 4))} textAnchor={x(pick.p) > x0 + span / 2 ? 'end' : 'start'}>{pickText}</text>
          </g>
        )}
      </svg>
      <span className="sr-only" aria-live="polite">{pickText}</span>
    </div>
  );
}
