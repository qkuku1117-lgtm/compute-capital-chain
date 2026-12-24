// 资金地图：一列一层。平时只亮最大的几笔，其余是暗纹；指到一家公司，只亮它的钱。
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import type { EntityView, MonthlyBar, Relation, Source } from '../../../shared/types.ts';
import { asOfLabel, bn, hrefFor, KIND_LABEL, useWidth } from '../../lib.ts';
import { buildFan, placeTags, type Fan, type Spot } from './layout.ts';
import { Glyph } from './Glyph.tsx';

const sum = (l: Relation[]) => l.reduce((n, r) => n + (r.amountBn ?? 0), 0);
/** 一家公司在当前视图里提供、收到多少。有未披露的部分时写 ≥。担保和持股也在内，所以不写“支付” */
const sayMoney = (word: string, l: Relation[]) => (l.length === 0 ? '' : sum(l) > 0 ? `${word} ${l.some((r) => r.amountBn === undefined) ? '≥' : ''}${bn(sum(l))}` : `${word} (undisclosed)`);

/** 每一列是哪一层 */
const Heads = memo(function Heads({ fan }: { fan: Fan }) {
  return (
    <g className="fl-heads">
      {fan.heads.map((h) => <g key={h.text}><text x={fan.wide || h.x < fan.W * 0.8 ? h.x - h.w / 2 : h.x + h.w / 2} y={h.y} textAnchor={fan.wide || h.x < fan.W * 0.8 ? 'start' : 'end'}>{h.text}</text></g>)}
    </g>
  );
});

function Node({ s, fan, dim, lines, notes, onOver, onPick, label, isNew }: { isNew: boolean; notes: string[]; s: Spot; fan: Fan; dim: boolean; lines: string[]; label: string; onOver: (id: string | null) => void; onPick: (id: string, touch: boolean) => boolean }) {
  const touch = useRef(false);
  const { x, y, hw, hh } = s;
  const { lab } = s;
  // 横牌：标志一格、文字一格，中间一道细线；竖牌：标志在上，两行字在下
  const row = fan.wide && !lab;
  const cell = 45;
  const logo = lab ? (fan.compact ? 26 : 48) : row ? 22 : 18;
  const gx = row ? x - hw + cell / 2 : x;
  const gy = row ? y : y - hh + (lab ? (fan.compact ? 20 : 48) : 17);
  const tx = row ? x - hw + cell + 9 : x;
  const n = notes.length;
  const big = lab && !fan.compact;
  // 横牌的几行字整体居中；竖牌从底边往上排
  const noteY = (i: number) => (row ? y + (n > 1 ? 6 : 13) + i * 14.5 : y + hh - (big ? 12 : 8) - (n - 1 - i) * (big ? 16 : 14));
  const nameY = row ? y + (n > 1 ? -9.5 : n ? -3 : 5) : n ? noteY(0) - (big ? 18 : 14) : y + hh - 14;
  const anchor = row ? 'start' : 'middle';
  // 第一列排得密，金额写在牌子里读数的位置
  const inside = s.sums === 'inside' && lines.length > 0;
  const lineY = (i: number) => (s.sums === 'below' ? y + hh + 17 + i * 16 : y - hh - 9 - (lines.length - 1 - i) * 16);
  return (
    <a
      className={`fl-node${dim ? ' is-dim' : ''}${lab ? ' is-lab' : ''}`}
      href={hrefFor('flows', s.e.id)}
      aria-label={label}
      onPointerDown={(ev) => { touch.current = ev.pointerType !== 'mouse'; }}
      onClick={(ev) => { if (!onPick(s.e.id, touch.current)) ev.preventDefault(); touch.current = false; }}
      onPointerEnter={(ev) => { if (ev.pointerType === 'mouse') onOver(s.e.id); }}
      onPointerLeave={(ev) => { if (ev.pointerType === 'mouse') onOver(null); }}
      onFocus={(ev) => { if (ev.currentTarget.matches(':focus-visible')) onOver(s.e.id); }}
      onBlur={() => onOver(null)}
    >
      <rect className="fl-disc" x={x - hw} y={y - hh} width={hw * 2} height={hh * 2} />
      <Glyph id={s.e.id} x={gx} y={gy} size={logo} />
      {isNew && <rect className="fl-new" x={x + hw - 4.5} y={y - hh - 4.5} width="9" height="9" />}
      <text className="fl-name" x={tx} y={nameY} textAnchor={anchor}>{s.e.name}</text>
      {(inside && !n ? [''] : notes).map((t, i) => <text key={i} className={`fl-note${inside && !i ? ' is-sum' : ''}`} x={tx} y={noteY(i)} textAnchor={anchor}>{inside && !i ? lines[0].replace(/^(Provides|Receives) /, '').replace('Amount undisclosed', 'Undisclosed') : t}</text>)}
      {!inside && lines.map((t, i) => <text key={t} className={`fl-sum${t.includes('undisclosed') ? ' is-none' : ''}`} x={x} y={lineY(i)} textAnchor="middle">{t}</text>)}
    </a>
  );
}

/** 近两年月 K，上市不满一年的画日 K 或周 K，和档案里的一样：亮的收涨，暗的收跌 */
function Candles({ bars }: { bars: MonthlyBar[] }) {
  const W = 208;
  const H = 72;
  const hi = Math.max(...bars.map((b) => b.high));
  const lo = Math.min(...bars.map((b) => b.low));
  const y = (v: number) => 1 + ((hi - v) / (hi - lo || 1)) * (H - 2);
  const step = Math.min(13, W / bars.length);
  const half = step >= 7 ? 2.5 : 1.5;
  return (
    <svg className="fl-candles" width={W} height={H} aria-hidden="true">
      {bars.map((b, i) => {
        const x = Math.round((i + 0.5) * step) + 0.5;
        const top = y(Math.max(b.open, b.close));
        const bot = Math.max(top + 1, y(Math.min(b.open, b.close)));
        return <g key={b.endDate} className={b.close >= b.open ? 'is-up' : undefined}><path d={`M${x} ${y(b.high)}V${top}M${x} ${bot}V${y(b.low)}`} /><rect x={x - half} y={top} width={half * 2} height={bot - top} /></g>;
      })}
    </svg>
  );
}

/** 选中的公司：月 K 缩样，点进去是完整档案 */
function Card({ e, onOver }: { e: EntityView; onOver: (id: string | null) => void }) {
  const bars = e.stats?.early?.bars.slice(-41) ?? e.stats?.monthlyBars.slice(-24) ?? [];
  return (
    <a className="fl-card" href={hrefFor('flows', e.id)} tabIndex={-1} onPointerEnter={(ev) => { if (ev.pointerType === 'mouse') onOver(e.id); }} onPointerLeave={() => onOver(null)}>
      <b>{e.name}</b>
      {bars.length > 1 && <Candles bars={bars} />}
      <span className="fl-card-go">{e.stats ? 'View chart' : 'View profile'}</span>
    </a>
  );
}

/** 一条带子，颜色从付钱的一头淡入。只有亮暗变了才重画；先后次序固定，悬停时不挪动图形 */
const Strand = memo(function Strand({ s, on, onFlow, onLeave }: { s: Fan['strands'][number]; on: boolean; onFlow: (r: Relation, x: number, y: number) => void; onLeave: () => void }) {
  const track = (ev: PointerEvent<SVGPathElement>) => {
    if (ev.pointerType !== 'mouse') return;
    const b = ev.currentTarget.ownerSVGElement!.getBoundingClientRect();
    onFlow(s.r, ev.clientX - b.left, ev.clientY - b.top);
  };
  return (
    <g className={`fl-strand k-${s.r.kind}${on ? ' is-on' : ''}${s.r.amountBn ? '' : ' is-quiet'}`}>
      {s.r.kind === 'rate' ? <><path className="fl-dots" d={s.mid} /><path className="fl-tip-end" d={s.tip} /></> : (
        <>
          <linearGradient id={`fl-g-${s.r.id}`} gradientUnits="userSpaceOnUse" x1={s.ends[0][0]} y1={s.ends[0][1]} x2={s.ends[1][0]} y2={s.ends[1][1]}><stop className="fl-g0" /><stop className="fl-g1" offset="1" /></linearGradient>
          <path className="fl-band" d={s.d} fill={`url(#fl-g-${s.r.id})`} />
        </>
      )}
      <path className="fl-grab" d={s.mid} strokeWidth={Math.max(9, s.w)} onPointerEnter={track} onPointerMove={track} onPointerLeave={onLeave} />
    </g>
  );
});

/** 离开后留这么久再收起：从一家滑到另一家时，中间不闪回默认状态 */
const LINGER = 80;

export function FanMap({ notes, entities, relations, bright, filtered, sources, unseen }: { /** 名字下的读数，一行或两行，见 FlowsView */ notes: (e: EntityView, compact: boolean) => string[]; unseen: Set<string>; entities: EntityView[]; relations: Relation[]; bright: Relation[]; filtered: Set<string> | null; sources: Record<string, Source> }) {
  const [box, W] = useWidth<HTMLDivElement>(1240);
  // 位置按全部关系排好，筛选只决定亮哪些线，公司不跳
  const fan = useMemo(() => buildFan(entities, relations, W), [entities, relations, W]);
  const shown = useMemo(() => fan.strands.filter((s) => !filtered || filtered.has(s.r.id)), [fan, filtered]);
  // 合计按全部资金流算，包括手机上没画出来的公司
  const ledger = useMemo(() => relations.filter((r) => !filtered || filtered.has(r.id)), [relations, filtered]);
  const top = useMemo(() => new Set(bright.slice(0, fan.compact ? 5 : 12)), [bright, fan.compact]);
  const tags = useMemo(() => placeTags(fan, bright.slice(0, fan.compact ? 5 : 12).filter((r) => r.amountBn)), [fan, bright]);
  const [over, setOver] = useState<string | null>(null);
  const [held, setHeld] = useState<string | null>(null);
  const [flow, setFlow] = useState<{ r: Relation; x: number; y: number } | null>(null);
  const active = over ?? held;
  // 鼠标移开后高亮收起，入口留在原处，够得着
  const [last, setLast] = useState<string | null>(null);
  const timer = useRef(0);
  const leave = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { setOver(null); setFlow(null); }, LINGER);
  }, []);
  const hover = useCallback((id: string | null) => {
    if (!id) return leave();
    clearTimeout(timer.current);
    setFlow(null); setOver(id); setLast(id);
  }, [leave]);
  // 说明框跟着鼠标走，直接改位置，不重画整张图
  const tip = useRef<HTMLDivElement>(null);
  const seat = useCallback((x: number, y: number) => ({ left: `${x}px`, top: `${y}px`, transform: `translate(${x > W * 0.74 ? 'calc(-100% - 16px)' : '16px'}, ${y > fan.H * 0.7 ? 'calc(-100% - 16px)' : '16px'})` }), [W, fan.H]);
  const onFlow = useCallback((r: Relation, x: number, y: number) => {
    clearTimeout(timer.current);
    setOver(null);
    setFlow((f) => (f?.r === r ? f : { r, x, y }));
    if (tip.current) Object.assign(tip.current.style, seat(x, y));
  }, [seat]);
  const card = entities.find((e) => e.id === (active ?? (fan.compact ? null : last)));
  const own = useMemo(() => (active ? ledger.filter((r) => r.from === active || r.to === active) : []), [active, ledger]);
  const near = new Set(own.flatMap((r) => [r.from, r.to]));
  const name = (id: string) => entities.find((e) => e.id === id)?.name ?? id;
  const moneyOf = (id: string, all: Relation[], l = all.filter((r) => r.kind !== 'rate')) => [sayMoney('Provides', l.filter((r) => r.from === id)), sayMoney('Receives', l.filter((r) => r.to === id))].filter(Boolean);
  /** 图上写的：全都没披露就只写一次；手机上地方窄，只写有金额的一边，另一边看箭头和清单 */
  const linesOf = (id: string, l: Relation[]) => {
    const m = moneyOf(id, l);
    const known = m.filter((t) => !t.includes('undisclosed'));
    return m.length && !known.length ? ['Amount undisclosed'] : fan.compact ? known : m;
  };
  const listed = useMemo(() => (filtered ? new Set(shown.flatMap((s) => [s.r.from, s.r.to])) : null), [filtered, shown]);
  // 触屏：点一下亮出它的钱，再点一下打开档案
  const pick = (id: string, touch: boolean) => { if (!touch || held === id) return true; setHeld(id); return false; };
  const on = (r: Relation) => (flow ? flow.r === r : active ? r.from === active || r.to === active : top.has(r) || r.kind === 'rate');
  // 平时亮的几笔排在上层；悬停不改次序
  const ordered = useMemo(() => {
    const lit = (r: Relation) => Number(top.has(r) || r.kind === 'rate');
    return [...shown].sort((a, b) => lit(a.r) - lit(b.r) || b.n - a.n);
  }, [shown, top]);

  return (
    <div className={`fl-map${fan.compact ? ' is-compact' : ''}`} ref={box} onPointerDown={(ev) => { if (!(ev.target as Element).closest('a')) setHeld(null); }}>
      <svg width={W} height={fan.H} viewBox={`0 0 ${W} ${fan.H}`} role="group" aria-label="Capital flows between companies">
        <Heads fan={fan} />
        <g className={`fl-strands${active || flow ? ' is-picked' : ''}`} aria-hidden="true">
          {ordered.map((s) => (
            <Strand key={s.r.id} s={s} on={on(s.r)} onFlow={onFlow} onLeave={leave} />
          ))}
        </g>
        {!active && !flow && <g className="fl-tags" aria-hidden="true">{tags.map((t) => <text key={t.r.id} className={`fl-tag k-${t.r.kind}`} x={t.x} y={t.y} dy=".35em" textAnchor="middle">{bn(t.r.amountBn!)}</text>)}</g>}
        {fan.spots.map((s) => (
          <Node
            key={s.e.id}
            s={s}
            fan={fan}
            dim={flow ? s.e.id !== flow.r.from && s.e.id !== flow.r.to : active ? s.e.id !== active && !near.has(s.e.id) : Boolean(listed && !listed.has(s.e.id))}
            lines={active && (near.has(s.e.id) || s.e.id === active) ? linesOf(s.e.id, own) : []}
            notes={notes(s.e, !fan.wide && !(s.lab && !fan.compact)).filter(Boolean)}
            isNew={unseen.has(s.e.id)}
            label={[s.e.name, ...notes(s.e, false), ...(unseen.has(s.e.id) ? ['new information'] : []), ...moneyOf(s.e.id, ledger)].filter(Boolean).join(', ')}
            onOver={hover}
            onPick={pick}
          />
        ))}
      </svg>
      {card && <Card e={card} onOver={hover} />}
      {flow && (
        <div className="tip fl-tip" ref={tip} style={seat(flow.x, flow.y)}>
          <p className="tip-title">{name(flow.r.from)} to {name(flow.r.to)}</p>
          <p className="fl-tip-amt">{flow.r.kind !== 'rate' && (flow.r.amountBn === undefined ? 'Undisclosed' : bn(flow.r.amountBn))}<span>{KIND_LABEL[flow.r.kind]}</span></p>
          <p>{flow.r.label}</p>
          <p className="muted">{sources[flow.r.src]?.pub}, as of {asOfLabel(flow.r.asOf)}</p>
        </div>
      )}
    </div>
  );
}
