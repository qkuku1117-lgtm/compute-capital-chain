// 循环融资：以一家公司为花心，和它互有往来的每一方是一片花瓣，钱从一边出去、从另一边回来；三方的圈另画成环。
import { useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Loop, Relation, Snapshot } from '../../../shared/types.ts';
import { SourceChip } from '../../components.tsx';
import { polar, Sec } from '../../deco.tsx';
import { asOfLabel, bn, hrefFor, KIND_LABEL } from '../../lib.ts';
import { Glyph } from './Glyph.tsx';

interface Leg { from: string; to: string; flows: Relation[] }
interface Row { id: string; nodes: string[]; legs: Leg[]; total: number }
type Name = (id: string) => string;
interface Pick { active: string; onPick: (id: string) => void; onHover: (id: string | null) => void }

const sum = (flows: Relation[]) => flows.reduce((n, r) => n + (r.amountBn ?? 0), 0);
const pt = (p: [number, number]) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
const amount = (n: number) => (n ? bn(n) : 'Undisclosed');
/** 鼠标移上去先看，点一下固定；触屏只有点 */
const bind = (id: string, p: Pick) => ({
  onClick: () => p.onPick(id),
  onPointerEnter: (ev: PointerEvent) => { if (ev.pointerType === 'mouse') p.onHover(id); },
  onPointerLeave: () => p.onHover(null),
});

const Arrows = () => (
  <svg className="fl-defs" width="0" height="0" aria-hidden="true">
    <defs>
      {(['order', 'equity', 'credit'] as const).map((k) => (
        <marker key={k} id={`fl-arrow-${k}`} className={`k-${k}`} viewBox="0 0 8 8" refX="6.4" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 .8 7 4 0 7.2Z" fill="var(--k)" /></marker>
      ))}
    </defs>
  </svg>
);

function Rosette({ hub, rows, name, pick }: { hub: string; rows: Row[]; name: Name; pick: Pick }) {
  const S = 420;
  const H = 400;
  const c: [number, number] = [S / 2, H / 2];
  const n = rows.length;
  const R = 134;
  const r0 = 37;
  const w = Math.min(34, 146 / n);
  // 转一个角度，让花瓣避开正左正右，名字才有地方写
  const flat = (off: number) => Math.min(...rows.map((_, i) => Math.abs(Math.cos((((360 / n) * i + off) * Math.PI) / 180))));
  const turn = flat(180 / n) > flat(0) + 0.01 ? 180 / n : 0;
  return (
    <svg className="fl-rosette" viewBox={`0 0 ${S} ${H}`} role="group" aria-label={`Circular structures centred on ${name(hub)}`}>
      <circle className="fl-guide" cx={c[0]} cy={c[1]} r={R} />
      {rows.map((l, i) => {
        const a = (360 / n) * i + turn;
        const other = l.nodes.find((x) => x !== hub)!;
        const tip = polar(...c, R, a);
        /** 流向花心走一边，从花心流出走另一边；同一边有两笔就画成套着的两道 */
        const side = (inward: boolean, k: number) => {
          const g = inward ? -1 : 1;
          const p = [polar(...c, r0, a + g * (24 - k * 8)), polar(...c, r0 + 52, a + g * (w * 1.5 - k * 9)), polar(...c, R - 4, a + g * (w * 1.12 - k * 7)), polar(...tip, 25, a + 180 - g * (62 - k * 22))];
          if (inward) p.reverse();
          return `M${pt(p[0])}C${pt(p[1])} ${pt(p[2])} ${pt(p[3])}`;
        };
        const above = tip[1] < c[1];
        const ly = tip[1] + (above ? -46 : 40);
        return (
          <g
            key={l.id}
            className={`fl-petal${pick.active === l.id ? ' is-on' : ''}`}
            role="button"
            tabIndex={0}
            aria-pressed={pick.active === l.id}
            aria-label={`${name(hub)} and ${name(other)}, ${amount(l.total)}`}
            onKeyDown={(ev: KeyboardEvent) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick.onPick(l.id); } }}
            {...bind(l.id, pick)}
          >
            <path className="fl-petal-fill" d={`${side(true, 0)}L${side(false, 0).slice(1)}Z`} />
            {l.legs.flatMap((leg) => leg.flows.map((r, k) => <path key={r.id} className={`fl-edge k-${r.kind}`} d={side(leg.to === hub, k)} markerEnd={`url(#fl-arrow-${r.kind})`} />))}
            <circle className="fl-disc" cx={tip[0]} cy={tip[1]} r="22" />
            <Glyph id={other} x={tip[0]} y={tip[1]} size={22} />
            <text className="fl-name" x={tip[0]} y={ly} textAnchor="middle">{name(other)}</text>
            <text className="fl-petal-amt" x={tip[0]} y={ly + 16} textAnchor="middle">{amount(l.total)}</text>
          </g>
        );
      })}
      <circle className="fl-disc" cx={c[0]} cy={c[1]} r="34" />
      <circle className="fl-disc-in" cx={c[0]} cy={c[1]} r="30.5" />
      <Glyph id={hub} x={c[0]} y={c[1]} size={32} />
    </svg>
  );
}

/** 凑不成花的圈（多为三方）：各方排在一个圆上，钱顺着圆走 */
function Ring({ row, name, pick }: { row: Row; name: Name; pick: Pick }) {
  const c: [number, number] = [84, 78];
  const R = 50;
  const n = row.nodes.length;
  const at = (i: number) => (360 / n) * i + (n === 2 ? -90 : 0);
  return (
    <button type="button" className={`fl-ring${pick.active === row.id ? ' is-on' : ''}`} aria-pressed={pick.active === row.id} {...bind(row.id, pick)}>
      <svg viewBox="0 0 168 152" aria-hidden="true">
        {row.legs.map((leg, i) => leg.flows.map((r, k) => {
          const q = R - k * 6;
          return <path key={r.id} className={`fl-edge k-${r.kind}`} markerEnd={`url(#fl-arrow-${r.kind})`} d={`M${pt(polar(...c, q, at(i) + 27))}A${q} ${q} 0 0 1 ${pt(polar(...c, q, at(i + 1) - 27))}`} />;
        }))}
        {row.nodes.map((id, i) => { const [x, y] = polar(...c, R, at(i)); return <g key={id}><circle className="fl-disc" cx={x} cy={y} r="19" /><Glyph id={id} x={x} y={y} size={19} /></g>; })}
      </svg>
      <span>{row.nodes.map(name).join(', ')}</span>
      <span className="num muted">{amount(row.total)}</span>
    </button>
  );
}

export function Loops({ snap }: { snap: Snapshot }) {
  const { rows, roses, rest, orders } = useMemo(() => {
    const byId = new Map(snap.relations.map((r) => [r.id, r]));
    const legsOf = (l: Loop): Leg[] => l.legs.map((ids, i) => ({ from: l.nodes[i], to: l.nodes[(i + 1) % l.nodes.length], flows: ids.map((x) => byId.get(x)).filter((r): r is Relation => Boolean(r)) }));
    const rows: Row[] = snap.loops.map((l) => { const legs = legsOf(l); return { id: l.id, nodes: l.nodes, legs, total: sum(legs.flatMap((x) => x.flows)) }; }).sort((a, b) => b.total - a.total);
    // 谁参与的双边循环最多，谁就是下一朵花的花心；凑不满三片的留给圆环
    let two = rows.filter((l) => l.nodes.length === 2);
    const roses: { hub: string; rows: Row[] }[] = [];
    while (two.length) {
      const count = new Map<string, number>();
      for (const l of two) for (const x of l.nodes) count.set(x, (count.get(x) ?? 0) + 1);
      const [hub, n] = [...count].sort((a, b) => b[1] - a[1])[0];
      if (n < 3) break;
      roses.push({ hub, rows: two.filter((l) => l.nodes.includes(hub)) });
      two = two.filter((l) => !l.nodes.includes(hub));
    }
    const inLoops = new Set(snap.loops.flatMap((l) => l.relations));
    return { rows, roses, rest: [...two, ...rows.filter((l) => l.nodes.length > 2)], orders: sum(snap.relations.filter((r) => r.kind === 'order' && inLoops.has(r.id))) };
  }, [snap.loops, snap.relations]);
  const [picked, setPicked] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const cur = rows.find((r) => r.id === (hover ?? picked)) ?? rows[0];
  if (!cur) return null;
  const name: Name = (id) => snap.entities.find((e) => e.id === id)?.name ?? id;
  const pick: Pick = { active: cur.id, onPick: setPicked, onHover: setHover };
  return (
    <Sec id="fl-loops" title="Circular financing" count={rows.length} className="fl-loops" aside={<p className="fl-loops-sum"><span>Order value within circular structures</span><b>{bn(orders)}</b></p>}>
      <Arrows />
      <div className="fl-roses">{roses.map((x) => <Rosette key={x.hub} hub={x.hub} rows={x.rows} name={name} pick={pick} />)}</div>
      {rest.length > 0 && <div className="fl-rings">{rest.map((l) => <Ring key={l.id} row={l} name={name} pick={pick} />)}</div>}
      <ol className="fl-legs" aria-live="polite">
        {cur.legs.flatMap((leg) => leg.flows.map((r) => (
          <li key={r.id}>
            <h3><a href={hrefFor('flows', leg.from)}>{name(leg.from)}</a> to <a href={hrefFor('flows', leg.to)}>{name(leg.to)}</a></h3>
            <p className="fl-leg-k">{r.amountBn !== undefined && <b>{bn(r.amountBn)}</b>}<span className="kind"><i className={`sw sw-${r.kind}`} />{KIND_LABEL[r.kind]}</span></p>
            <p className="fl-leg-t">{r.label}</p>
            <p className="fl-c-src"><SourceChip source={snap.sources[r.src]} /><span className="num muted">As of {asOfLabel(r.asOf)}</span></p>
          </li>
        )))}
      </ol>
    </Sec>
  );
}
