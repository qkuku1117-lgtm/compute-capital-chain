// 总览：版画（本月的日晷）→ 周期走到哪 → 我的观点还站不站得住 → 各组谁领先谁落后 → 本月变了什么 → 接下来哪天见分晓。一分钟看完。
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { meanPlace, readGauge, readThesis, type GaugeReading } from '../../shared/gauges.ts';
import type { ChangeView, CycleDial, MonthClock, Snapshot, Thesis } from '../../shared/types.ts';
import { Phrase } from '../components.tsx';
import { Fig, Plate, polar, Sec } from '../deco.tsx';
import { boardToday, daysBetween, fmtBp, fmtPct, hrefFor, hrefForThesis, parseIso, shortDate, signed, withUnit } from '../lib.ts';
import { Standings } from './Standings.tsx';
import { testsOf } from '../agenda.ts';
import { threadsOf, type Thread } from '../threads.ts';

// ---------- 版画：本月的日晷 ----------

interface Stage { w: number; h: number; horizon: number; cx: number; reach: number; top: number; disc: number }

/** 太阳落在哪，由版画里实际排好的字决定：宽屏在标题右边，手机在标题下面 */
function useStage() {
  const ref = useRef<SVGSVGElement>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  useLayoutEffect(() => {
    const plate = ref.current?.closest<HTMLElement>('.plate');
    const title = plate?.querySelector<HTMLElement>('.plate-title');
    const band = plate?.querySelector<HTMLElement>('.ov-band');
    if (!plate || !title || !band) return;
    const measure = () => {
      const p = plate.getBoundingClientRect();
      const t = title.getBoundingClientRect();
      const horizon = Math.round(band.getBoundingClientRect().top - p.top) + 0.5;
      const narrow = p.width <= 760;
      const right = t.right - p.left;
      const cx = narrow ? p.width / 2 : (right + p.width) / 2;
      const reach = narrow ? Math.min(p.width / 2 + 24, horizon - (t.bottom - p.top) - 8) : Math.min(horizon - 48, cx - right - 12);
      setStage({ w: p.width, h: p.height, horizon, cx, reach, top: Math.max(reach, Math.min(reach * 1.3, horizon - (narrow ? t.bottom - p.top + 4 : 40))), disc: Math.max(76, reach * 0.37) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(plate);
    ro.observe(title);
    return () => ro.disconnect();
  }, []);
  return [ref, stage] as const;
}

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pt = (p: [number, number]) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;

/** 一天一道光：角度按日历走，周末和假日自然空出来。收盘的是金，今天最亮，剩下的只有轮廓 */
function MonthDial({ clock }: { clock: MonthClock }) {
  const [ref, s] = useStage();
  const [hover, setHover] = useState<number | null>(null);
  const [y, m] = clock.month.split('-').map(Number);
  const days = new Date(y, m, 0).getDate();
  const angle = (iso: string) => -90 + (180 * (Number(iso.slice(8)) - 0.5)) / days;
  const day = hover === null ? null : clock.sessions[hover];

  const fine = useMemo(() => {
    if (!s) return '';
    const far = Math.hypot(s.w, s.h);
    const n = days * 4;
    return Array.from({ length: n + 1 }, (_, i) => {
      const a = -90 + (180 * i) / n;
      return `M${pt(polar(s.cx, s.horizon, s.disc + 9, a))}L${pt(polar(s.cx, s.horizon, far, a))}`;
    }).join('');
  }, [s, days]);

  return (
    <svg ref={ref} className="ov-dial" onPointerLeave={() => setHover(null)}>
      {s && (
        <>
          <defs>
            <radialGradient id="ov-gold" gradientUnits="userSpaceOnUse" cx={s.cx} cy={s.horizon} r={s.top}>
              <stop offset=".34" className="ov-stop-1" /><stop offset=".62" className="ov-stop-2" /><stop offset="1" className="ov-stop-3" />
            </radialGradient>
            <radialGradient id="ov-gold-dark" gradientUnits="userSpaceOnUse" cx={s.cx} cy={s.horizon} r={s.top}>
              <stop offset=".34" className="ov-stop-2" /><stop offset=".62" className="ov-stop-4" /><stop offset="1" className="ov-stop-5" />
            </radialGradient>
            <radialGradient id="ov-corona" gradientUnits="userSpaceOnUse" cx={s.cx} cy={s.horizon} r={s.reach * 1.5}>
              <stop offset=".24" className="ov-glow-1" /><stop offset=".4" className="ov-glow-2" /><stop offset=".68" className="ov-glow-3" /><stop offset="1" className="ov-glow-4" />
            </radialGradient>
            <linearGradient id="ov-metal" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" className="ov-stop-1" /><stop offset="1" className="ov-stop-2" />
            </linearGradient>
            <clipPath id="ov-sky"><rect width={s.w} height={s.horizon} /></clipPath>
          </defs>
          <g clipPath="url(#ov-sky)">
            <circle cx={s.cx} cy={s.horizon} r={s.reach * 1.5} fill="url(#ov-corona)" stroke="none" />
            <path d={fine} className="ov-fine" />
            {clock.sessions.map((iso, i) => {
              const a = angle(iso);
              const now = i === clock.done;
              const r0 = s.disc + 9;
              // 越靠近正上方越长，像扇面
              const fan = s.reach + (s.top - s.reach) * Math.cos((a * Math.PI) / 180) ** 2;
              const r1 = now ? fan * 1.08 : fan;
              const half = (Math.atan((s.disc * 0.042) / r0) * 180) / Math.PI;
              const [tip, mid, l, r] = [polar(s.cx, s.horizon, r1, a), polar(s.cx, s.horizon, r0, a), polar(s.cx, s.horizon, r0, a - half), polar(s.cx, s.horizon, r0, a + half)].map(pt);
              const gap = 90 / days;
              const far = Math.hypot(s.w, s.h);
              return (
                <g key={iso} className={`ov-ray ${i < clock.done ? 'is-done' : now ? 'is-now' : 'is-left'}${hover === i ? ' is-hover' : ''}`}>
                  <g style={{ transformOrigin: `${s.cx}px ${s.horizon}px`, animationDelay: `${120 + i * 22}ms` }}>
                    {now && <polygon className="ov-beam" points={[mid, pt(polar(s.cx, s.horizon, far, a - gap)), pt(polar(s.cx, s.horizon, far, a + gap))].join(' ')} />}
                    <polygon className="ov-facet-a" points={`${l} ${tip} ${mid}`} />
                    <polygon className="ov-facet-b" points={`${mid} ${tip} ${r}`} />
                  </g>
                  <polygon
                    className="ov-hit"
                    onPointerEnter={() => setHover(i)}
                    points={[-1, 1].map((k) => polar(s.cx, s.horizon, s.disc, a + gap * k)).concat([1, -1].map((k) => polar(s.cx, s.horizon, s.top * 1.08, a + gap * k))).map(pt).join(' ')}
                  />
                </g>
              );
            })}
            <circle className="ov-disc" cx={s.cx} cy={s.horizon} r={s.disc} />
            <circle className="ov-disc-in" cx={s.cx} cy={s.horizon} r={s.disc - 6} />
          </g>
          <rect className="ov-ground" y={s.horizon} width={s.w} height={Math.max(0, s.h - s.horizon)} />
          <path className="ov-horizon" d={[0, 4].map((d) => `M0,${s.horizon + d}H${s.w}`).join('')} />
          <text className="ov-left" x={s.cx} y={s.horizon - s.disc * 0.38} textAnchor="middle" fontSize={s.disc * 0.68}>
            {day ? Number(day.slice(8)) : clock.sessions.length - clock.done}
          </text>
          <text className="ov-left-k" x={s.cx} y={s.horizon - s.disc * 0.14} textAnchor="middle">
            {day ? WEEKDAY[parseIso(day).getDay()] : 'Sessions left'}
          </text>
        </>
      )}
    </svg>
  );
}

function OverviewPlate({ snap }: { snap: Snapshot }) {
  const y10 = snap.rates.stats.y10;
  const market = (symbol: string, name = symbol) => {
    const mtd = snap.market.find((m) => m.symbol === symbol)?.stats.month.mtd;
    return <Fig k={name} v={fmtPct(mtd, 1)} s="MTD" />;
  };
  return (
    <Plate
      className="ov-plate"
      title={<><span>Think</span> <span className="ov-in">in</span> <span>months</span></>}
      art={<MonthDial clock={snap.clock} />}
    >
      <p className="sr-only">{snap.clock.done} of {snap.clock.sessions.length} sessions closed this month, {snap.clock.sessions.length - snap.clock.done} left</p>
      <div className="ov-band">
        {market('SOXX')}
        {market('IGV')}
        {market('QQQ', 'Nasdaq 100')}
        <Fig
          k="UST 10Y"
          v={y10 ? `${y10.last.toFixed(2)}%` : '—'}
          s={`${fmtBp(y10?.monthlyBars.at(-1)?.chgBp, 0)} MTD`}
          href={hrefFor('rates')}
        />
      </div>
    </Plate>
  );
}

// ---------- 周期：五个问题，每个问题一把扇子 ----------

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
/** 读数的写法：带正负号的是变化率，其余按指标自己的单位 */
const say = (r: GaugeReading, v = r.value) =>
  v === null ? '—' : v === 0 ? '0' : r.unit === 'pp' || (r.unit === '%' && r.gauge.measure !== 'close' && r.gauge.measure !== 'value') ? `${signed(v, 1)}${r.unit}` : withUnit(v, r.unit);
const prevPlace = (r: GaugeReading) => (r.p === null ? null : clamp01(r.drift === null ? r.p : r.p - r.drift));

/** 扇面：左右两头各是一个结论，金线是现在，灰线是上一次读数 */
function Fan({ now, prev }: { now: number | null; prev: number | null }) {
  const N = 30;
  const at = (p: number, r: number) => pt(polar(100, 100, r, -90 + 180 * p));
  return (
    <svg className="ov-fan" viewBox="0 0 200 104" aria-hidden="true">
      <path className="ov-fan-rays" d={Array.from({ length: N + 1 }, (_, i) => `M${at(i / N, 40)}L${at(i / N, i % 5 ? 84 : 92)}`).join('')} />
      {now !== null && <path className="ov-fan-fill" d={Array.from({ length: N + 1 }, (_, i) => i / N).filter((p) => p <= now).map((p) => `M${at(p, 40)}L${at(p, 84)}`).join('')} />}
      {prev !== null && now !== null && Math.abs(prev - now) > 0.02 && <path className="ov-fan-prev" d={`M${at(prev, 40)}L${at(prev, 92)}`} />}
      {now !== null && <path className="ov-fan-now" d={`M${at(now, 32)}L${at(now, 98)}`} />}
      <path className="ov-fan-base" d="M2,101H198" />
    </svg>
  );
}

function Dial({ snap, dial }: { snap: Snapshot; dial: CycleDial }) {
  const rs = dial.gauges.map((g) => readGauge(snap, g));
  const now = meanPlace(rs);
  const before = rs.flatMap((r) => prevPlace(r) ?? []);
  const prev = before.length ? before.reduce((a, b) => a + b, 0) / before.length : null;
  const word = now === null ? 'No data' : now >= 0.67 ? dial.ends[1] : now <= 0.33 ? dial.ends[0] : 'Neutral';
  return (
    <article className="ov-dialbox">
      <h3 className="ov-dial-k">{dial.label}</h3>
      <Fan now={now} prev={prev} />
      <p className="ov-ends"><span>{dial.ends[0]}</span><span>{dial.ends[1]}</span></p>
      <p className="ov-word">{word}</p>
      <p className="ov-q">{dial.question}</p>
      <ul className="ov-reads">
        {rs.map((r) => (
          <li key={r.gauge.id} title={[r.gauge.why, r.gauge.basis].filter(Boolean).join('\n')}>
            <span className="ov-read-k">{r.gauge.label}{r.stale && <em>Stale</em>}</span>
            <span className="ov-read-v num">{say(r)}</span>
            {r.p !== null && <i className="ov-track" aria-hidden="true"><b style={{ left: `${clamp01(r.p) * 100}%` }} /></i>}
          </li>
        ))}
      </ul>
    </article>
  );
}

// ---------- 观点 ----------

/** 离任何一条线最近的那条指标：下个月最可能改变结论的就是它 */
const closest = (rs: GaugeReading[]) =>
  rs.filter((r) => r.p !== null).sort((a, b) => Math.min(Math.abs(a.p!), Math.abs(a.p! - 1)) - Math.min(Math.abs(b.p!), Math.abs(b.p! - 1)))[0];

function ConvictionRow({ snap, thesis }: { snap: Snapshot; thesis: Thesis }) {
  const { readings, tally, state } = readThesis(snap, thesis);
  const near = closest(readings);
  const line = near && (Math.abs(near.p!) < Math.abs(near.p! - 1) ? near.gauge.breaks : near.gauge.confirms);
  const order = { confirms: 0, between: 1, breaks: 2, none: 3 };
  return (
    <a className="ov-cv" href={hrefForThesis(thesis.id)} data-state={state}>
      <span className="ov-cv-t"><Phrase text={thesis.title} /></span>
      <span className="ov-cv-state">{state}</span>
      <span className="ov-cv-tally">
        <span className="ov-pips" aria-hidden="true">{[...readings].sort((a, b) => order[a.side] - order[b.side]).map((r) => <i key={r.gauge.id} data-side={r.side} />)}</span>
        <span className="num">{[[tally.confirms, 'supporting'], [tally.between, 'neutral'], [tally.breaks, 'contradicting'], [readings.filter((r) => r.stale).length, 'stale']].filter(([n]) => n).map(([n, w]) => `${n} ${w}`).join(', ')}</span>
      </span>
      <span className="ov-cv-near">
        {near && <><span className="ov-cv-k">Nearest threshold</span><span>{near.gauge.label} <b className="num">{say(near)}</b>, threshold <span className="num">{say(near, line)}</span></span></>}
      </span>
    </a>
  );
}

// ---------- 本月 ----------

const SHOWN = 5;

function MonthColumn({ snap, title, threads }: { snap: Snapshot; title: string; threads: Thread[] }) {
  const name = (id: string) => snap.entities.find((e) => e.id === id)?.name ?? id;
  const more = threads.length - SHOWN;
  return (
    <div className="ov-col">
      <h3 className="ov-col-k">{title}</h3>
      <ol>
        {threads.slice(0, SHOWN).map((t) => (
          <li key={t.id}>
            <a href={hrefFor('map', t.entity)}>
              <span className="ov-amt">{t.amount ? t.amount.text : t.reading ? <>{t.reading.text}{t.reading.unit && <small>{t.reading.unit}</small>}</> : ''}</span>
              <span className="ov-what"><span className="ov-who">{name(t.entity)}<span className="num">{shortDate(t.items[0].date)}</span></span>{t.items[0].title}</span>
            </a>
          </li>
        ))}
      </ol>
      {more > 0 && <a className="ov-more" href={hrefFor('ledger')}>{more} more</a>}
    </div>
  );
}

function ThisMonth({ snap }: { snap: Snapshot }) {
  const { money, numbers } = useMemo(() => {
    // 新的一月还没有收盘价时，已经发生的事先归到新的一月
    const now = boardToday(snap).slice(0, 7);
    const ym = now > snap.clock.month && snap.changes.some((c) => c.weight && c.date.startsWith(now)) ? now : snap.clock.month;
    const pick = (w: ChangeView['weight']) => threadsOf(snap, snap.changes.filter((c) => c.weight === w && c.date.startsWith(ym)), ym).filter((t) => !t.quiet);
    const late = (a: Thread, b: Thread) => b.items[0].date.localeCompare(a.items[0].date);
    return {
      money: pick('money').sort((a, b) => (b.amount?.bn ?? 0) - (a.amount?.bn ?? 0) || late(a, b)),
      numbers: pick('number').sort((a, b) => Number(Boolean(b.reading)) - Number(Boolean(a.reading)) || late(a, b)),
    };
  }, [snap]);
  if (!money.length && !numbers.length) return null;
  return (
    <Sec id="ov-month" title="This month" className="ov-month">
      <div className="ov-cols">
        <MonthColumn snap={snap} title="Capital flows" threads={money} />
        <MonthColumn snap={snap} title="Key metrics" threads={numbers} />
      </div>
    </Sec>
  );
}

// ---------- 接下来：能检验观点的日子 ----------

/** 每条观点只写最近的一次检验 */
function NextTests({ snap }: { snap: Snapshot }) {
  const today = boardToday(snap);
  const all = testsOf(snap);
  const rows = snap.theses.flatMap((t) => { const x = all.find((y) => y.theses.includes(t)); return x ? [{ t, x }] : []; })
    .sort((a, b) => a.x.when.date.localeCompare(b.x.when.date));
  if (!rows.length) return null;
  return (
    <Sec id="ov-next" title="Upcoming catalysts" className="ov-next">
      <ol>
        {rows.map(({ t, x }) => {
          const days = daysBetween(today, x.when.date);
          return (
            <li key={t.id}>
              <span className="ov-next-in">{x.when.exact ? <>{days}<small>{days === 1 ? 'day' : 'days'}</small></> : x.when.label}</span>
              <span className="ov-next-t">{x.item.title}{x.when.exact && <span className="num">{x.when.label}</span>}</span>
              <a className="ov-next-by" href={hrefForThesis(t.id)}>{t.title}</a>
            </li>
          );
        })}
      </ol>
      <a className="ov-more" href={hrefFor('verify')}>Calendar</a>
    </Sec>
  );
}

export function MapView({ snap }: { snap: Snapshot }) {
  return (
    <>
      <OverviewPlate snap={snap} />
      <Sec id="ov-cycle" title="Cycle indicators" className="ov-cycle" aside={<p className="ov-legend"><i className="is-now" />Latest<i />Previous</p>}>
        <div className="ov-dials">{snap.cycle.map((d) => <Dial key={d.id} snap={snap} dial={d} />)}</div>
      </Sec>
      <Sec id="ov-convictions" title="Convictions" className="ov-convictions">
        {snap.theses.map((t) => <ConvictionRow key={t.id} snap={snap} thesis={t} />)}
      </Sec>
      <Standings snap={snap} />
      <ThisMonth snap={snap} />
      <NextTests snap={snap} />
    </>
  );
}
