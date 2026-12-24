// 把数字的变化画出来。全部用中性墨色：最新（或当前这条）的一根最深，方向靠位置和符号表示，不用红绿。
// 柱子一律从零线起画；折线只用在连续的行情上。
import { monthPrior } from '../shared/gauges.ts';
import { useState, type CSSProperties } from 'react';
import type { EchoPattern, Ipo, Metric, MetricPoint, Reaction } from '../shared/types.ts';
import {
  stepText, asOfLabel,
  daysBetween,
  ECHO_DESC,
  ECHO_LABEL,
  ipoAt,
  mainText,
  pct,
  shortDate,
  signed,
  stepOf,
  withUnit,
} from './lib.ts';

type NumPoint = MetricPoint & { value: number };
export const numericPoints = (m: Metric) => m.history.filter((p): p is NumPoint => typeof p.value === 'number');
/** 能画成柱子：至少两条记录，而且每一条都有数值。 */
export const chartable = (m: Metric) => m.history.length >= 2 && numericPoints(m).length === m.history.length;

/** 涨跌：同一种墨色，靠方向符号区分，不用红绿。 */
export function Delta({ value, digits = 2, unit = '%' }: { value: number; digits?: number; unit?: string }) {
  return (
    <span className="delta num">
      {unit === '%' ? pct(value, digits) : `${signed(value, digits)}${unit}`}
    </span>
  );
}

/** 和上个月相比差了多少。 */
export function StepChip({ prev, cur, unit }: { prev: number; cur: number; unit?: string }) {
  const s = stepOf(prev, cur, unit);
  return (
    <span className="chg num">
      {stepText(s)}
    </span>
  );
}

/** 折叠行上的小柱子：最近几次读数，最后一根最深。flat 表示几根是并列的口径，不分先后。 */
export function MiniBars({ values, flat = false }: { values: number[]; flat?: boolean }) {
  const v = values.slice(-6);
  const hi = Math.max(0, ...v);
  const span = hi - Math.min(0, ...v) || 1;
  const H = 18;
  const BW = 5;
  const GAP = 2;
  const W = v.length * BW + (v.length - 1) * GAP;
  const zero = (hi / span) * H;
  return (
    <svg className="minibars" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${flat ? 'Estimates' : `Last ${v.length} readings`}: ${v.join(', ')}`}>
      {v.map((x, i) => {
        const h = Math.max(1.5, (Math.abs(x) / span) * H);
        return <rect key={i} className={!flat && i === v.length - 1 ? 'on' : undefined} x={i * (BW + GAP)} y={x >= 0 ? zero - h : zero} width={BW} height={h} />;
      })}
    </svg>
  );
}

/** 一个数字的历次读数：一根柱子一次披露。悬停或聚焦某一根，下面那一行换成它的原文、和上一次的差、以及 foot 给出的附注（信源）。 */
export function HistoryBars({ m, mark, foot }: { m: Metric; mark?: number; foot?: (p: MetricPoint) => React.ReactNode }) {
  const [hover, setHover] = useState<number | null>(null);
  const all = numericPoints(m);
  const pts = all.slice(-8);
  const estimates = m.kind === 'estimates';
  const on = (mark ?? all.length - 1) - (all.length - pts.length);
  const hi = Math.max(0, ...pts.map((p) => p.value));
  const span = hi - Math.min(0, ...pts.map((p) => p.value)) || 1;
  const zero = (hi / span) * 100;
  const sel = Math.max(0, Math.min(pts.length - 1, hover ?? on));
  const p = pts[sel];
  const prev = all[monthPrior(all, sel + all.length - pts.length)];
  return (
    <div className="hbars" style={{ '--zero': `${zero}%` } as React.CSSProperties}>
      <ol aria-label={`${m.name} ${estimates ? 'estimates' : 'history'}`}>
        {pts.map((pt, i) => {
          const h = (Math.abs(pt.value) / span) * 100;
          const short = mainText(pt.text);
          return (
            <li key={pt.asOf + pt.text} className={!estimates && i === on ? 'on' : undefined} tabIndex={0} aria-current={i === sel ? 'true' : undefined}
              onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}>
              <span className="hbar-val num">{short.length <= 10 ? short : withUnit(pt.value, m.unit)}</span>
              <span className="hbar-plot" aria-hidden="true">
                <i className={pt.value < 0 ? 'neg' : undefined} style={pt.value >= 0 ? { bottom: `${100 - zero}%`, height: `${h}%` } : { top: `${zero}%`, height: `${h}%` }} />
              </span>
              <span className="hbar-date num">{asOfLabel(pt.asOf)}</span>
            </li>
          );
        })}
      </ol>
      <div className="hbar-read">
        <p className="meta">
          <span className="num muted">{asOfLabel(p.asOf)}</span>
          <b>{p.text}</b>
          {!estimates && prev && <StepChip prev={prev.value} cur={p.value} unit={m.unit} />}
        </p>
        {foot && <p className="meta">{foot(p)}</p>}
        {p.note && <p>{p.note}</p>}
      </div>
    </div>
  );
}

// ---- 事件之后市场怎么走：一句大白话 ----
export interface EchoBadgeProps {
  pattern: EchoPattern;
  compact?: boolean;
  className?: string;
}

export function EchoBadge({ pattern, compact = false, className }: EchoBadgeProps) {
  return (
    <span
      className={`echo-badge echo-badge-${pattern}${compact ? ' echo-badge-compact' : ''}${className ? ` ${className}` : ''}`}
      title={ECHO_DESC[pattern]}
    >
      {ECHO_LABEL[pattern]}
    </span>
  );
}

// ---- 回响轨道：事件当日、一个月后、三个月后，各偏离日常波动多少 ----
export interface EchoTrackProps {
  reaction: Pick<Reaction, 'z' | 'z20' | 'z60' | 'pattern' | 'asset' | 'assetName' | 'kind' | 'daysSince'>
    & Partial<Pick<Reaction, 'move' | 'excess' | 'post20Move' | 'move60' | 'overlap20' | 'benchmark'>>;
  compact?: boolean;
}

const clampZ = (z: number) => Math.max(-3.2, Math.min(3.2, z));
const STRONG = 1.5;

/** 三个时点一条线，灰带是 ±1.5σ 的日常范围：走出灰带才算数。完整版每个时点标出实际涨跌和 σ。 */
export function EchoTrack({ reaction: r, compact = false }: EchoTrackProps) {
  const unit = r.kind === 'rate' ? 'bp' : '%';
  const text = (v: number | null | undefined) => (v === null || v === undefined ? null : `${signed(v, 1)}${unit}`);
  const bench = r.benchmark ?? (r.kind === 'rate' ? 'UST' : 'QQQ');
  const rate = r.kind === 'rate';
  const hint = (what: string, z: number | null) => (z === null ? what : `${what} · ${signed(z, 1)}σ${rate ? '' : ` vs ${bench}`}`);
  const pts = [
    { key: 'Day 1', z: r.z, move: text(rate ? r.move : r.excess ?? r.move), wait: 0, hint: hint(rate ? 'Day move' : `Excess vs ${bench}`, r.z) },
    { key: '1 month', z: r.z20, move: text(r.post20Move), wait: 20, hint: hint(`Next 20 trading days${r.overlap20 ? ` · ${r.overlap20} other events in window` : ''}`, r.z20) },
    { key: '3 months', z: r.z60, move: text(r.move60), wait: 60, hint: hint('Next 60 trading days', r.z60) },
  ];
  const W = compact ? 64 : 300;
  const H = compact ? 20 : 56;
  const xs = compact ? [10, 32, 54] : [50, 150, 250];
  const mid = H / 2;
  const scale = (mid - (compact ? 2.5 : 5)) / 3.2;
  const yOf = (z: number) => mid - clampZ(z) * scale;
  const label = `${r.assetName} post-event (${ECHO_LABEL[r.pattern]}): ${pts.map((p) => `${p.key} ${p.z === null ? 'pending' : `${signed(p.z, 1)}σ`}`).join(', ')}`;
  const path = pts.flatMap((p, i) => (p.z === null ? [] : [`${xs[i]},${yOf(p.z).toFixed(1)}`])).join(' ');
  const plot = (
    <svg viewBox={`0 0 ${W} ${H}`} width={compact ? W : undefined} height={compact ? H : undefined} aria-hidden="true">
      <rect className="echo-band" x="0" y={mid - STRONG * scale} width={W} height={STRONG * 2 * scale} />
      <line className="echo-zero" x1="0" x2={W} y1={mid} y2={mid} />
      {path && <polyline className="echo-path" points={path} />}
      {pts.map((p, i) => (p.z === null
        ? <circle key={p.key} className="echo-dot-pending" cx={xs[i]} cy={mid} r={compact ? 1.8 : 3} />
        : <circle key={p.key} className={`echo-dot${Math.abs(p.z) >= STRONG ? ' echo-dot-strong' : ''}`} cx={xs[i]} cy={yOf(p.z)} r={compact ? 2.4 : 4} />))}
    </svg>
  );
  if (compact) return <span className="echo-track echo-track-compact" role="img" aria-label={label} title={label}>{plot}</span>;
  return (
    <div className="echo-track" role="group" aria-label={label}>
      {plot}
      <dl>
        {pts.map((p) => (
          <div key={p.key} title={p.hint}>
            <dt>{p.key}</dt>
            <dd className="num">
              {p.z === null ? <span className="echo-wait">{p.wait ? `in ${Math.max(1, p.wait - r.daysSince)}D` : '—'}</span>
                : <b>{p.move ?? `${signed(p.z, 1)}σ`}</b>}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * IPO 走到哪一步：走过的是实心块，当前这一步是金色；当前这一段线按日子画到“今天”，
 * 下一步底下倒数还有几天。预计的日子过了还没确认，就写“待确认”，不替它往前走。
 */
const IPO_STEP_EN: Record<string, string> = { 招股书: 'Filing', 路演: 'Roadshow', 定价: 'Pricing', 交易: 'Trading' };

export function IpoSteps({ ipo, today }: { ipo: Ipo; today: string }) {
  const now = ipoAt(ipo, today);
  const cur = ipo.steps[now];
  const next = ipo.steps[now + 1];
  const fill = cur && next ? Math.min(1, Math.max(0, daysBetween(cur.date, today) / Math.max(1, daysBetween(cur.date, next.date)))) : undefined;
  const left = next ? daysBetween(today, next.date) : 0;
  return (
    <ol className="steps" aria-label={`${ipo.ticker} IPO progress`}>
      {ipo.steps.map((s, i) => (
        <li key={s.label} className={i < now ? 'done' : i === now ? 'now' : undefined} aria-current={i === now ? 'step' : undefined}>
          <i aria-hidden="true" />
          {i === now && fill !== undefined && (
            <b className="steps-today" style={{ '--fill': fill } as CSSProperties} role="img" aria-label={`Today ${shortDate(today)}`} />
          )}
          <span className="steps-label">{IPO_STEP_EN[s.label] ?? s.label}</span>
          <span className="steps-date num">
            {s.expected && i > now ? 'Est. ' : ''}{shortDate(s.date)}{i === now && next && s.date < today ? ' →' : ''}
          </span>
          {i === now + 1 && <span className="steps-left">{left > 1 ? `in ${left}d` : left === 1 ? 'Tomorrow' : left === 0 ? 'Today' : 'TBC'}</span>}
        </li>
      ))}
    </ol>
  );
}
