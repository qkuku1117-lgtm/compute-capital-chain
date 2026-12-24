// Events：一个月一期。先看改变了资金关系和核心数字的几条，再看市场事后才定价的，其余按公司收起。
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { ChangeView, EntityView, Reaction, Relation, Snapshot } from '../../shared/types.ts';
import { addMonths } from '../../shared/market.ts';
import { ChangeDetail, ChangeRow, EchoBadge, SourceChip } from '../components.tsx';
import { Fig, Plate, Sec } from '../deco.tsx';
import { bn, hrefFor, KIND_LABEL, MONTH_EN, MONTH_FULL, shortDate, signed, stepText, useWidth } from '../lib.ts';
import { LOGOS } from '../logos.ts';
import { byDateDesc, threadsOf, type Reading, type Thread } from '../threads.ts';

const monthName = (ym: string) => `${MONTH_FULL[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}`;
const involves = (c: ChangeView, id: string) => c.entity === id || (c.related ?? []).includes(id);

/** 公司：有图形标志的是标志加名字，官方只有字标的用字标代替名字。 */
function Company({ e }: { e: EntityView | undefined }) {
  if (!e) return null;
  const logo = LOGOS[e.id];
  const svg = logo && (
    <svg viewBox={logo.vb.join(' ')} style={logo.mark ? undefined : { aspectRatio: `${logo.vb[2]} / ${logo.vb[3]}` }} aria-hidden="true">
      {logo.paths.map((p) => <path key={p.d} d={p.d} fillRule={p.evenodd ? 'evenodd' : undefined} opacity={p.soft ? 0.42 : undefined} />)}
    </svg>
  );
  return (
    <span className={`ev-co${logo ? (logo.mark ? ' has-mark' : ' has-word') : ''}`}>
      {svg}
      <span className={logo && !logo.mark ? 'sr-only' : undefined}>{e.name}</span>
    </span>
  );
}

// ---- 版画：一条记录一道刻线，一天一组拱管；改变了资金或数字的那几条是金色，高出其余 ----
function Pipes({ ym, list }: { ym: string; list: ChangeView[] }) {
  const [ref, W] = useWidth<HTMLDivElement>(1440);
  const small = W < 760;
  const H = small ? 230 : 430;
  // 刻度占掉最下面一条，拱管立在它上面
  const F = H - 26;
  const [y, m] = ym.split('-').map(Number);
  const days = Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => `${ym}-${String(i + 1).padStart(2, '0')}`);
  const count = days.map((d) => list.filter((c) => c.date === d));
  const total = Math.max(1, list.length);
  const most = Math.max(1, ...count.map((l) => l.length));
  const pitch = Math.min(26, (W * 0.66) / total);
  const slot = (W - pitch * list.length) / days.length;
  // 太密时几条并成一道线，线距不小于 4px
  const every = Math.max(1, Math.ceil(4 / pitch));
  // 记录少的月份整体矮下去；金线最高也到不了标题那一行
  const top = (small ? 130 : 262) * Math.min(1, 0.4 + most / 10);
  // 记录最多的一天向外荡开的涟漪，铺满整块
  const peak = count.findIndex((l) => l.length === most);
  const px = count.slice(0, peak).reduce((n, l) => n + slot + l.length * pitch, 0) + slot / 2 + (most * pitch) / 2;
  const above = 180;
  const reach = Math.hypot(Math.max(px, W - px), H + above);
  const step = small ? 15 : 22;
  const r0 = (most * pitch) / 2 + step;
  let x = 0;
  return (
    <div ref={ref} className="ev-pipes">
      <svg key={ym} viewBox={`0 0 ${W} ${H}`} width={W} height={H}>
        <defs>
          <linearGradient id="ev-body" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#8FE0C4" stopOpacity=".17" /><stop offset="1" stopColor="#8FE0C4" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="ev-gold" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2={H}>
            <stop offset="0" stopColor="#FBE8BC" /><stop offset=".55" stopColor="#E4BB77" /><stop offset="1" stopColor="#8F5B2A" />
          </linearGradient>
          <linearGradient id="ev-fade" x1="0" x2="0" y1="0" y2="1">
            <stop offset=".08" stopColor="#fff" stopOpacity="0" /><stop offset=".6" stopColor="#fff" />
          </linearGradient>
          <mask id="ev-veil" maskUnits="userSpaceOnUse" x="0" y={-above} width={W} height={H + above}>
            <rect x="0" y={-above} width={W} height={H + above} fill="url(#ev-fade)" stroke="none" />
          </mask>
        </defs>
        <g className="ev-ripple" mask="url(#ev-veil)">
          {Array.from({ length: Math.ceil((reach - r0) / step) }, (_, i) => <circle key={i} cx={px} cy={F - Math.max(0, top - (most * pitch) / 2)} r={r0 + i * step} />)}
        </g>
        {count.map((l, i) => {
          const n = l.length;
          const w = n * pitch;
          const x0 = x + slot / 2;
          x += slot + w;
          const cx = x0 + w / 2;
          const h = Math.max(w / 2 + 6, (n / most) * top);
          const arches: string[] = [];
          for (let k = 0; k < n / 2; k += every) {
            const inset = k * pitch;
            const r = w / 2 - inset;
            if (r < 1) break;
            arches.push(`M${(x0 + inset).toFixed(1)} ${F}V${(F - h + w / 2).toFixed(1)}A${r.toFixed(1)} ${r.toFixed(1)} 0 0 1 ${(x0 + w - inset).toFixed(1)} ${(F - h + w / 2).toFixed(1)}V${F}`);
          }
          const gold = l.filter((c) => c.weight).length;
          const gap = Math.min(7, Math.max(4, w / Math.max(1, gold)));
          const drop = Math.min(16, 64 / Math.max(1, gold / 2));
          return (
            <g key={days[i]}>
              {((i + 1) % 5 === 0 || i === 0) && <text className="ev-day-n" x={cx} y={H - 8} textAnchor="middle">{i + 1}</text>}
              {n === 0 && <line x1={cx} x2={cx} y1={F} y2={F - 7} />}
              {arches[0] && <path d={arches[0]} fill="var(--plate)" stroke="none" />}
              {arches[0] && <path d={arches[0]} fill="url(#ev-body)" stroke="none" />}
              {arches.map((d) => <path key={d} d={d} />)}
              {Array.from({ length: gold }, (_, j) => {
                const off = j - (gold - 1) / 2;
                const gx = cx + off * gap;
                return <line key={j} className="ev-spire" x1={gx} x2={gx} y1={F} y2={F - Math.min(F - 2, h + (small ? 44 : 84) - Math.abs(off) * drop)} />;
              })}
            </g>
          );
        })}
        <line className="ev-floor" x1="0" x2={W} y1={F} y2={F} />
      </svg>
    </div>
  );
}

/** 月份轨：左右方向键可切换 */
function MonthRail({ months, ym, onPick }: { months: { ym: string; weighted: number; total: number }[]; ym: string; onPick: (ym: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current;
    const el = box?.querySelector<HTMLElement>('[aria-current]');
    if (box && el) box.scrollLeft = el.offsetLeft - (box.clientWidth - el.offsetWidth) / 2;
  }, [ym]);
  const onKey = (e: KeyboardEvent) => {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    let i = months.findIndex((m) => m.ym === ym) + dir;
    while (months[i] && !months[i].total) i += dir;
    if (!months[i]) return;
    onPick(months[i].ym);
    ref.current?.querySelector<HTMLElement>(`[data-ym="${months[i].ym}"]`)?.focus();
  };
  return (
    <div ref={ref} className="ev-rail" role="group" aria-label="Month" onKeyDown={onKey}>
      {months.map((m, i) => (
        <button key={m.ym} type="button" data-ym={m.ym} disabled={!m.total} tabIndex={m.ym === ym ? 0 : -1} aria-current={m.ym === ym ? 'date' : undefined}
          aria-label={`${monthName(m.ym)}: ${m.weighted} of ${m.total}`} onClick={() => onPick(m.ym)}>
          <span className="ev-rail-m">{MONTH_EN[Number(m.ym.slice(5)) - 1]}{(i === 0 || m.ym.endsWith('-01')) && <i>{m.ym.slice(0, 4)}</i>}</span>
          <span className="ev-rail-n num">{m.total ? <><b>{m.weighted}</b>/{m.total}</> : '—'}</span>
        </button>
      ))}
    </div>
  );
}

// ---- 一条条目的零件 ----
function Bars({ r, name }: { r: Reading; name: string }) {
  if (r.bars.length < 2) return null;
  const hi = Math.max(0, ...r.bars.map((b) => b.value));
  const span = hi - Math.min(0, ...r.bars.map((b) => b.value)) || 1;
  return (
    <div className="ev-bars" style={{ '--n': r.bars.length, '--zero': `${(hi / span) * 100}%` } as CSSProperties} role="img" aria-label={`${name}: ${r.bars.map((b) => `${b.label} ${b.value}`).join(', ')}`}>
      <div className="ev-bars-plot">
        {r.bars.map((b) => (
          <i key={b.key} className={b.now ? 'on' : undefined} title={`${b.label} · ${b.value}`}>
            <b style={{ top: `${((hi - Math.max(0, b.value)) / span) * 100}%`, height: `${Math.max(1.5, (Math.abs(b.value) / span) * 100)}%` }} />
          </i>
        ))}
      </div>
      <p className="num"><span>{r.bars[0].label}</span><span>{r.bars.at(-1)!.label}</span></p>
    </div>
  );
}

function Step({ r }: { r: Reading }) {
  if (!r.step?.dir) return null;
  return (
    <span className="ev-step num" title="Change from the last reading before this month">
      {stepText(r.step)}
    </span>
  );
}

const Figure = ({ text, unit }: { text: string; unit?: string }) => <span className={`ev-fig${text.length > 6 ? ' is-long' : ''}`}>{text}{unit && <small>{unit}</small>}</span>;

/** 一笔钱的走向：付钱的一方、关系、收钱的一方。线型和资金图一致。 */
function Flow({ r, snap, amount }: { r: Relation; snap: Snapshot; amount: boolean }) {
  const name = (id: string) => snap.entities.find((e) => e.id === id);
  return (
    <span className={`ev-flow ev-flow-${r.kind}`} title={r.label}>
      <Company e={name(r.from)} />
      <span className="ev-wire"><i aria-hidden="true" /><span>{KIND_LABEL[r.kind]}</span><i aria-hidden="true" /></span>
      <Company e={name(r.to)} />
      {amount && r.amountBn !== undefined && <b className="num">{bn(r.amountBn)}</b>}
    </span>
  );
}

/** 标题是开关；同一条线上更早的几条列在下面 */
function Headline({ t, open, onToggle, panelId, max }: { t: Thread; open: boolean; onToggle: () => void; panelId: string; max: number }) {
  const rest = t.items.slice(1);
  return (
    <>
      <button type="button" className="ev-head" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={onToggle}>{t.items[0].title}</button>
      {rest.length > 0 && (
        <ul className="ev-earlier">
          {rest.slice(0, max).map((c) => <li key={c.id}><span className="num">{shortDate(c.date)}</span><span>{c.title}</span></li>)}
          {rest.length > max && <li><button type="button" className="link num" onClick={onToggle} aria-expanded={open}>+{rest.length - max}</button></li>}
        </ul>
      )}
    </>
  );
}

function Panel({ t, id, snap }: { t: Thread; id: string; snap: Snapshot }) {
  return (
    <div className="ev-panel" id={id}>
      {t.items.length === 1
        ? <ChangeDetail change={t.items[0]} snap={snap} view="ledger" />
        : t.items.map((c, i) => <ChangeRow key={c.id} change={c} snap={snap} view="ledger" by="date" open={i === 0} />)}
    </div>
  );
}

const By = ({ c, snap }: { c: ChangeView; snap: Snapshot }) => (
  <div className="ev-by"><span className="num">{shortDate(c.date)}</span><SourceChip source={snap.sources[c.src]} /></div>
);

interface ListProps { threads: Thread[]; snap: Snapshot; open: string | null; onOpen: (id: string) => void }

/** 资金：有数额的一笔一行，按大小排，最大的一笔是头条；没有披露数额的排成三列。 */
function MoneyList({ threads, snap, open, onOpen }: ListProps) {
  const sized = threads.filter((t) => t.amount || t.reading);
  const plain = threads.filter((t) => !sized.includes(t));
  const flows = (t: Thread) => (
    <div className="ev-flows">
      {t.flows.length > 0
        ? t.flows.map((r) => <Flow key={r.id} r={r} snap={snap} amount={t.flows.length > 1} />)
        : <Company e={snap.entities.find((e) => e.id === t.entity)} />}
    </div>
  );
  return (
    <>
      {sized.map((t, i) => {
        const pid = `ev-p-${t.id}`;
        return (
          <article key={t.id} className={`ev-deal${i === 0 && t.amount ? ' is-lead' : ''}`}>
            <div className="ev-deal-fig">
              {t.amount ? <Figure text={t.amount.text} /> : t.reading && <><Figure text={t.reading.text} unit={t.reading.unit} /><Step r={t.reading} /></>}
              {t.metric && t.reading && <span className="ev-name">{t.metric.name}</span>}
            </div>
            <div className="ev-deal-main">
              <Headline t={t} open={open === t.id} onToggle={() => onOpen(t.id)} panelId={pid} max={2} />
              {flows(t)}
            </div>
            <By c={t.items[0]} snap={snap} />
            {open === t.id && <Panel t={t} id={pid} snap={snap} />}
          </article>
        );
      })}
      {plain.length > 0 && (
        <div className="ev-grid">
          {plain.map((t) => {
            const pid = `ev-p-${t.id}`;
            return [
              <article key={t.id} className="ev-cell">
                {flows(t)}
                <Headline t={t} open={open === t.id} onToggle={() => onOpen(t.id)} panelId={pid} max={2} />
                <By c={t.items[0]} snap={snap} />
              </article>,
              open === t.id && <Panel key={`${t.id}-p`} t={t} id={pid} snap={snap} />,
            ];
          })}
        </div>
      )}
    </>
  );
}

/** 数字：一个指标一格，本月读数最多的排头条，占两格。 */
function NumberGrid({ threads, snap, open, onOpen }: ListProps) {
  return (
    <div className="ev-grid">
      {threads.map((t, i) => {
        const pid = `ev-p-${t.id}`;
        return [
          <article key={t.id} className={`ev-cell${t.reading ? (i === 0 ? ' is-lead' : '') : ' is-text'}`}>
            <p className="ev-cell-top"><Company e={snap.entities.find((e) => e.id === t.entity)} /><span className="ev-name">{t.metric?.name}</span></p>
            {t.reading && (
              <div className="ev-cell-read">
                <p><Figure text={t.reading.text} unit={t.reading.unit} /><Step r={t.reading} /></p>
                <Bars r={t.reading} name={t.metric?.name ?? ''} />
              </div>
            )}
            <Headline t={t} open={open === t.id} onToggle={() => onOpen(t.id)} panelId={pid} max={i === 0 ? 4 : 2} />
            <By c={t.items[0]} snap={snap} />
          </article>,
          open === t.id && <Panel key={`${t.id}-p`} t={t} id={pid} snap={snap} />,
        ];
      })}
    </div>
  );
}

// ---- 一个月以后：当时那些事，市场后来怎么走。同一标的同一天只有一次反应，只列一次 ----
interface Later { c: ChangeView; r: Reaction; more: number }
function laterOf(list: ChangeView[]): Later[] {
  const seen = new Map<string, Later>();
  for (const c of [...list].sort((a, b) => Number(Boolean(b.weight)) - Number(Boolean(a.weight)))) {
    if (!c.weight || c.noReaction) continue;
    const r = c.reactions.find((x) => x.asset === 'US10Y') ?? c.reactions[0];
    if (!r || r.day === null || (r.kind === 'rate' ? r.move20 : r.excess20) === null || r.pattern === 'unfolding') continue;
    const key = `${r.asset} ${r.day}`;
    const had = seen.get(key);
    if (had) had.more++;
    else seen.set(key, { c, r, more: 0 });
  }
  return [...seen.values()].sort((a, b) => Math.abs(b.r.z20 ?? 0) - Math.abs(a.r.z20 ?? 0));
}

function LaterTable({ list, snap }: { list: Later[]; snap: Snapshot }) {
  const [all, setAll] = useState(false);
  const shown = all || list.length <= 9 ? list : list.slice(0, 7);
  const say = (r: Reaction, v: number | null | undefined) => (v === null || v === undefined ? '—' : `${signed(v, 1)}${r.kind === 'rate' ? 'bp' : '%'}`);
  return (
    <div className="ev-later">
      <table>
        <thead><tr><th scope="col">Event</th><th scope="col">Asset</th><th scope="col">Day 1</th><th scope="col">1 month</th><th scope="col">Pattern</th></tr></thead>
        <tbody>
          {shown.map(({ c, r, more }) => (
            <tr key={c.id}>
              <th scope="row">
                <a href={hrefFor('ledger', c.entity)}>{c.title}</a>
                <span className="num">{snap.entities.find((e) => e.id === c.entity)?.name}, {shortDate(c.date)}{more > 0 && `, ${more} more that day`}</span>
              </th>
              <td data-k="Asset">{r.kind === 'rate' ? r.assetName : <>{r.asset}<span> vs {r.benchmark ?? 'QQQ'}</span></>}</td>
              <td data-k="Day 1" className="num">{say(r, r.kind === 'rate' ? r.move : r.excess)}</td>
              <td data-k="1 month" className="num"><b>{say(r, r.kind === 'rate' ? r.move20 : r.excess20)}</b></td>
              <td data-k="Pattern"><EchoBadge pattern={r.pattern} compact /></td>
            </tr>
          ))}
        </tbody>
      </table>
      {shown.length < list.length && <button type="button" className="ev-more" onClick={() => setAll(true)}>{list.length - shown.length} more</button>}
    </div>
  );
}

// ---- 其余：按公司收起 ----
function Rows({ items, snap, cap }: { items: ChangeView[]; snap: Snapshot; cap: number }) {
  const [all, setAll] = useState(false);
  const shown = all || items.length <= cap + 2 ? items : items.slice(0, cap);
  return (
    <div className="ev-rows">
      {shown.map((c) => <ChangeRow key={c.id} change={c} snap={snap} view="ledger" by="date" />)}
      {shown.length < items.length && <button type="button" className="ev-more" onClick={() => setAll(true)}><span className="num">+{items.length - shown.length}</span></button>}
    </div>
  );
}

function RestGrid({ list, snap, ym, open, onOpen }: { list: ChangeView[]; snap: Snapshot; ym: string; open: string | null; onOpen: (id: string) => void }) {
  const [y, m] = ym.split('-').map(Number);
  const D = new Date(y, m, 0).getDate();
  const groups = useMemo(() => {
    const by = new Map<string, ChangeView[]>();
    for (const c of list) by.set(c.entity, [...(by.get(c.entity) ?? []), c]);
    return [...by.entries()].map(([id, items]) => {
      const days = new Array<number>(D).fill(0);
      for (const c of items) days[Number(c.date.slice(8)) - 1]++;
      return { id, items: [...items].sort(byDateDesc), days };
    }).sort((a, b) => b.items.length - a.items.length);
  }, [list, D]);
  const peak = Math.max(...groups.flatMap((g) => g.days));
  return (
    <div className="ev-rest">
      {groups.map((g) => {
        const id = `rest-${g.id}`;
        return [
          <button key={g.id} type="button" className="ev-rest-row" aria-expanded={open === id} onClick={() => onOpen(id)}>
            <Company e={snap.entities.find((e) => e.id === g.id)} />
            <svg viewBox={`0 0 ${D} 20`} preserveAspectRatio="none" aria-hidden="true">
              {g.days.map((n, i) => n > 0 && <rect key={i} x={i + 0.32} width=".36" y={20 - Math.max(2, 20 * Math.sqrt(n / peak))} height={Math.max(2, 20 * Math.sqrt(n / peak))} />)}
            </svg>
            <span className="num">{g.items.length}</span>
          </button>,
          open === id && <div key={`${g.id}-p`} className="ev-panel"><Rows items={g.items} snap={snap} cap={20} /></div>,
        ];
      })}
    </div>
  );
}

export function LedgerView({ snap }: { snap: Snapshot }) {
  const [entity, setEntity] = useState('all');
  const [open, setOpen] = useState<string | null>(null);
  const list = useMemo(() => (entity === 'all' ? snap.changes : snap.changes.filter((c) => involves(c, entity))), [snap.changes, entity]);

  const months = useMemo(() => {
    const all = snap.changes.map((c) => c.date.slice(0, 7)).sort();
    const out: { ym: string; weighted: number; total: number }[] = [];
    if (!all.length) return out;
    for (let ym = all[0]; ym <= all[all.length - 1]; ym = addMonths(ym, 1)) {
      const mine = list.filter((c) => c.date.startsWith(ym));
      out.push({ ym, total: mine.length, weighted: mine.filter((c) => c.weight).length });
    }
    return out;
  }, [snap.changes, list]);
  const [picked, setPicked] = useState<string | null>(null);
  // 选了公司而这个月没有它的记录时，退到最近有记录的一个月
  const ym = picked && months.some((m) => m.ym === picked && m.total) ? picked : months.findLast((m) => m.total)?.ym ?? snap.clock.month;

  const month = useMemo(() => {
    const mine = list.filter((c) => c.date.startsWith(ym));
    const money = threadsOf(snap, mine.filter((c) => c.weight === 'money'), ym);
    const number = threadsOf(snap, mine.filter((c) => c.weight === 'number'), ym);
    const size = (t: Thread) => Number(Boolean(t.reading));
    // 本月的事件还没走满一个月时，看上个月的事件现在怎么样了
    let from = ym;
    let later = laterOf(mine);
    if (!later.length) { from = addMonths(ym, -1); later = laterOf(list.filter((c) => c.date.startsWith(from))); }
    return {
      mine, later, from,
      money: money.filter((t) => !t.quiet).sort((a, b) => (b.amount?.bn ?? 0) - (a.amount?.bn ?? 0) || size(b) - size(a) || byDateDesc(a.items[0], b.items[0])),
      number: number.filter((t) => !t.quiet).sort((a, b) => size(b) - size(a) || b.items.length - a.items.length || byDateDesc(a.items[0], b.items[0])),
      quiet: [...money, ...number].filter((t) => t.quiet).flatMap((t) => t.items).sort(byDateDesc),
      rest: mine.filter((c) => !c.weight),
      nMoney: mine.filter((c) => c.weight === 'money').length,
      nNumber: mine.filter((c) => c.weight === 'number').length,
    };
  }, [snap, list, ym]);

  const toggle = (id: string) => setOpen((v) => (v === id ? null : id));
  const go = (next: string) => { setPicked(next); setOpen(null); };
  const shared = { snap, open, onOpen: toggle };
  const signal = month.nMoney + month.nNumber;

  return (
    <>
      <Plate title="Events" className="ev-plate" art={<Pipes ym={ym} list={month.mine} />}>
        <div className="plate-figs">
          <Fig k="Signal" v={<><span className="ev-signal">{signal}</span><span className="ev-of">/{month.mine.length}</span></>} title={`${monthName(ym)}: entries that changed a money relation or a core number, out of all logged`} />
          <Fig k="Capital flows" v={month.nMoney} />
          <Fig k="Key metrics" v={month.nNumber} />
        </div>
        <div className="ev-nav">
          <MonthRail months={months} ym={ym} onPick={go} />
          <select className="select" aria-label="Company" value={entity} onChange={(e) => { setEntity(e.target.value); setOpen(null); }}>
            <option value="all">All companies</option>
            {snap.entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
        </div>
      </Plate>

      {month.mine.length === 0 && <p className="empty">No matches</p>}
      {month.money.length > 0 && <Sec id="ev-money" title="Capital flows"><MoneyList threads={month.money} {...shared} /></Sec>}
      {month.number.length > 0 && <Sec id="ev-numbers" title="Key metrics"><NumberGrid threads={month.number} {...shared} /></Sec>}
      {month.quiet.length > 0 && <Sec id="ev-quiet" title="No change in reading"><Rows items={month.quiet} snap={snap} cap={8} /></Sec>}
      {month.later.length > 0 && (
        <Sec id="ev-later" title={month.from === ym ? 'Post-event performance' : `Post-event performance, ${MONTH_FULL[Number(month.from.slice(5)) - 1]}`}>
          <LaterTable key={month.from} list={month.later} snap={snap} />
        </Sec>
      )}
      {month.rest.length > 0 && <Sec id="ev-rest" title="Other developments" count={month.rest.length}><RestGrid key={ym} list={month.rest} ym={ym} {...shared} /></Sec>}
    </>
  );
}
