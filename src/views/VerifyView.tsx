// 日历页：未来哪些日子会检验观点，以及事件前相关指标的读数。依次为：与观点相关的催化事件、其他已排期事件、日期待定事项、历史事件。
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { CalendarItem, Gauge, Snapshot, Thesis } from '../../shared/types.ts';
import { readGauge, type GaugeReading } from '../../shared/gauges.ts';
import { addMonths, isSession } from '../../shared/market.ts';
import { testsOf, whenOf, type Test } from '../agenda.ts';
import { EntityLink, SourceChip, VerifyItem } from '../components.tsx';
import { Fig, Plate, Sec } from '../deco.tsx';
import { gaugeText } from '../gaugeviz.tsx';
import { boardToday, daysBetween, hrefForThesis, MONTH_EN, parseIso, shortDate, useNarrow, useWidth } from '../lib.ts';

const PER_MONTH = 4;
const dayAt = (iso: string, k: number) => {
  const d = parseIso(iso);
  d.setDate(d.getDate() + k);
  return d.toLocaleDateString('sv');
};
const monthName = (ym: string, today: string) => `${MONTH_EN[Number(ym.slice(5, 7)) - 1]}${ym.slice(0, 4) === today.slice(0, 4) ? '' : ` ${ym.slice(0, 4)}`}`;
/** 日期未公布的只给估计天数 */
const daysTo = (t: Test, today: string) => {
  const d = daysBetween(today, t.when.date);
  if (t.when.exact && d < 2) return d === 0 ? 'Today' : 'Tomorrow';
  return `${t.when.exact ? 'In' : 'In approx.'} ${d} days`;
};

// ---- 事件会影响哪几条读数 ----
/** 读数的归属：指标归所属公司，股价归对应公司，国债归联储，高收益债归信用市场 */
function ownerOf(snap: Snapshot, g: Gauge): string | undefined {
  if (g.metric) return snap.metrics.find((m) => m.id === g.metric)?.entity;
  if (g.series && /^US\d+Y$/.test(g.series)) return 'fed';
  if (g.series === 'HYG') return 'credit';
  return snap.entities.find((e) => e.ticker === g.series)?.id;
}
/** 事件标题中的主题，对应读数名称中的关键词 */
const TOPICS: [RegExp, RegExp][] = [
  [/营收|收入/, /revenue/i],
  [/资本开支|capex|产能|扩产/i, /capex|free cash flow/i],
  [/DRAM|内存|存储/, /DRAM/],
  [/CDS|票据/, /CDS|yield/i],
  [/融资|担保|承诺/, /guarantee|commitment/i],
];
/** 三星、SK 海力士的业绩首先影响 DRAM 价格 */
const DRAM_PEERS = ['samsung', 'skhynix'];
/** 主题匹配的优先，财报另加该公司股价；均无匹配时取该公司的全部读数。最多两条 */
function movedBy(snap: Snapshot, item: CalendarItem, theses: Thesis[]): GaugeReading[] {
  const who = item.entity === 'ust' ? 'fed' : item.entity;
  const own = theses.flatMap((t) => t.gauges).filter((g) => ownerOf(snap, g) === who || (DRAM_PEERS.includes(who) && /DRAM/.test(g.label)));
  const topics = TOPICS.filter(([said]) => said.test(item.title));
  const named = own.filter((g) => topics.some(([, name]) => name.test(g.label)));
  const picked = named.length ? [...named, ...(item.kind === 'earnings' ? own.filter((g) => g.series) : [])] : own;
  return [...new Map(picked.map((g) => [g.metric ?? `${g.series}${g.measure}`, g])).values()].slice(0, 2).map((g) => readGauge(snap, g)).filter((r) => r.value !== null);
}

/** 读数相对两条阈值的位置：左为失效阈值，右为支持阈值，方向与观点页一致 */
function Going({ r }: { r: GaugeReading }) {
  const say = (v: number) => gaugeText(r.gauge, v, r.unit);
  return (
    <div className="cal-read">
      <p><span>{r.gauge.label}</span><b className="num">{say(r.value!)}</b></p>
          <i className="cal-rail" aria-hidden="true"><b style={{ left: `${Math.max(3, Math.min(97, 30 + r.p! * 40))}%` }} /></i>
          <p className="cal-ends num"><span title="Invalidation threshold">Invalidation {say(r.gauge.breaks)}</span><span title="Supporting threshold">Supporting {say(r.gauge.confirms)}</span></p>
    </div>
  );
}

function TestRow({ t, also, snap, today }: { t: Test; also: CalendarItem[]; snap: Snapshot; today: string }) {
  const reads = movedBy(snap, t.item, t.theses);
  return (
    <li className="cal-test">
      <p className="cal-when"><b className="num">{t.when.label}</b><span className="num">{daysTo(t, today)}</span></p>
      <div className="cal-what">
        <h3>{t.item.title}</h3>
        {t.theses.map((x) => <p key={x.id} className="cal-by"><a href={hrefForThesis(x.id)}>{x.title}</a></p>)}
        <details>
          <summary>Details</summary>
          {[t.item, ...also].map((c) => (
            <div key={c.id}>
              {c !== t.item && <p className="cal-also">{c.title}</p>}
              {c.detail && <p>{c.detail}</p>}
              {c.dateNote && <p>{c.dateNote}</p>}
              <p className="meta">{c.src && <SourceChip source={snap.sources[c.src]} />}{c === t.item && <EntityLink entity={snap.entities.find((e) => e.id === c.entity)} view="verify" />}</p>
            </div>
          ))}
        </details>
      </div>
      {reads.length > 0 && <div className="cal-reads">{reads.map((r) => <Going key={r.gauge.id} r={r} />)}</div>}
    </li>
  );
}

/** 折叠的其余条目，展开前不渲染 */
function More({ n, label = `${n} more`, className = '', children }: { n: number; label?: ReactNode; className?: string; children: () => ReactNode }) {
  const [shown, setShown] = useState(false);
  if (n <= 0) return null;
  return (
    <details className={`cal-fold ${className}`} onToggle={(e) => { if (e.currentTarget.open) setShown(true); }}>
      <summary onClick={() => setShown(true)}>{label}</summary>
      {shown && children()}
    </details>
  );
}

// ---- 版画：逐层后退的门廊，每层为一个交易日，金色为与观点相关的催化事件 ----
const STEPS: [number, number][] = [[1, 0.42], [0.84, 0.42], [0.84, 0.68], [0.62, 0.68], [0.62, 0.87], [0.34, 0.87], [0.34, 1], [0, 1]];
function Portals({ today, tests }: { today: string; tests: Test[] }) {
  const [ref, W] = useWidth<HTMLDivElement>(1440);
  const [H, setH] = useState(520);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setH(Math.round(e.contentRect.height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  const small = W < 760;
  const cx = W * (small ? 0.5 : 0.755);
  const cy = small ? H - 74 : H * 0.7;
  const A = small ? W * 0.5 : W * 0.25;
  const B = small ? 190 : H * 0.62;
  const C = H - cy;
  const s = (d: number) => 1 / (1 + d / 52);
  const pt = (k: number, x: number, y: number) => `${(cx + x * A * k).toFixed(1)},${(cy - y * B * k).toFixed(1)}`;
  const foot = -C / B;
  const frame = (d: number) => {
    const k = s(d);
    const right = STEPS.map(([x, y]) => pt(k, x, y));
    const left = [...STEPS].reverse().slice(1).map(([x, y]) => pt(k, -x, y));
    return `M${pt(k, 1, foot)}L${right.join('L')}L${left.join('L')}L${pt(k, -1, foot)}Z`;
  };
  const N = 182;
  const days = Array.from({ length: N + 30 }, (_, i) => i - 30).map((d) => ({ d, iso: dayAt(today, d) }));
  const far = s(N);
  const near = s(-30);
  const corners: [number, number][] = [...STEPS.slice(0, -1), [1, foot]];
  const rays = corners.flatMap(([x, y]) => [1, -1].map((q) => `M${pt(far, x * q, y)}L${pt(near, x * q, y)}`)).join('');
  // 地面：自消失点展开的线
  const floor = Array.from({ length: 11 }, (_, i) => -1 + i * 0.2).map((x) => `M${pt(far, x, foot)}L${pt(near, x, foot)}`).join('');
  const lines = (hit: (x: { d: number; iso: string }) => boolean) => days.filter(hit).map((x) => frame(x.d)).join('');
  const gold = (exact: boolean) => [...new Set(tests.filter((t) => t.when.exact === exact).map((t) => daysBetween(today, t.when.date)))].filter((d) => d < N).map(frame).join('');
  return (
    <div ref={ref} className={`cal-art${small ? ' is-small' : ''}`}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        <defs>
          <radialGradient id="cal-light" gradientUnits="userSpaceOnUse" cx={cx} cy={cy} r={A * 0.9}>
            <stop offset="0" stopColor="#8E8A45" stopOpacity=".6" /><stop offset="1" stopColor="#8E8A45" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect x="0" y="0" width={W} height={H} fill="url(#cal-light)" stroke="none" />
        <path className="cal-l1" d={rays + floor} />
        <path className="cal-l1" d={lines((x) => isSession(x.iso) && !x.iso.endsWith('-01'))} />
        <path className="cal-l2" d={lines((x) => x.iso.endsWith('-01'))} />
        <path className="cal-l3 is-about" d={gold(false)} />
        <path className="cal-l3" d={gold(true)} />
      </svg>
    </div>
  );
}

interface Slot { c: CalendarItem; label: string; date: string; exact: boolean; also: CalendarItem[] }

export function VerifyView({ snap }: { snap: Snapshot }) {
  const today = boardToday(snap);
  const narrow = useNarrow();
  const lead = narrow ? 6 : 8;
  const { tests, also, months, later, open, rest, past } = useMemo(() => {
    const testList = testsOf(snap);
    const tied = new Set(snap.theses.flatMap((t) => t.calendar));
    const shown = new Set(testList.map((t) => t.item.id));
    // 同一主体同一天的事项并入该催化事件，不单列
    const extra = new Map<string, CalendarItem[]>();
    const slots: Slot[] = [];
    const undated: CalendarItem[] = [];
    for (const c of snap.calendar) {
      if (shown.has(c.id) || (c.date && c.date < today)) continue;
      const when = whenOf(c, today);
      if (!when) { undated.push(c); continue; }
      const host = testList.find((t) => t.when.date === when.date && t.item.entity === c.entity);
      if (host) { extra.set(host.item.id, [...(extra.get(host.item.id) ?? []), c]); continue; }
      const same = when.exact && slots.find((x) => x.exact && x.date === when.date && x.c.entity === c.entity && x.c.kind === c.kind);
      if (same) same.also.push(c);
      else slots.push({ c, label: when.label, date: when.date, exact: when.exact, also: [] });
    }
    // 近四个月各成一栏，更远的合并
    const near = addMonths(today.slice(0, 7), 3);
    const cols = new Map<string, Slot[]>();
    for (const x of slots.sort((a, b) => a.date.localeCompare(b.date))) {
      const k = x.date.slice(0, 7) <= near ? x.date.slice(0, 7) : 'Later';
      cols.set(k, [...(cols.get(k) ?? []), x]);
    }
    const later = cols.get('Later') ?? [];
    cols.delete('Later');
    return {
      tests: testList,
      also: extra,
      months: [...cols],
      later,
      open: undated.filter((c) => tied.has(c.id)),
      rest: undated.filter((c) => !tied.has(c.id)),
      past: snap.calendar.filter((c) => c.date && c.date < today).sort((a, b) => b.date.localeCompare(a.date)),
    };
  }, [snap, today]);

  const next = tests[0];
  const soon = tests.filter((t) => daysBetween(today, t.when.date) <= 90).length;
  const row = (t: Test) => <TestRow key={t.item.id} t={t} also={also.get(t.item.id) ?? []} snap={snap} today={today} />;
  const item = (c: CalendarItem, day: ReactNode, more: CalendarItem[] = []) => <VerifyItem key={c.id} c={c} also={more} snap={snap} view="verify" who day={day} />;
  const slot = (x: Slot) => item(x.c, x.label, x.also);

  return (
    <>
      <Plate title="Calendar" className="cal-plate" art={<Portals today={today} tests={tests} />}>
        {next && (
          <div className="cal-next">
            <Fig k="Next catalyst" v={next.when.label} s={next.item.title} />
            <div className="plate-figs">
              <Fig k={next.when.exact ? 'Days remaining' : 'Days remaining, approx.'} v={daysBetween(today, next.when.date)} />
              <Fig k="Catalysts within 90 days" v={soon} />
            </div>
          </div>
        )}
      </Plate>

      {tests.length > 0 && (
        <Sec id="cal-tests" title="Upcoming catalysts" count={tests.length}>
          <p className="cal-cols" aria-hidden="true"><span>Date</span><span>Event and related conviction</span><span>Latest reading</span></p>
          <ol className="cal-tests">{tests.slice(0, lead).map(row)}</ol>
          <More n={tests.length - lead}>{() => <ol className="cal-tests">{tests.slice(lead).map(row)}</ol>}</More>
        </Sec>
      )}

      {months.length + later.length > 0 && (
        <Sec id="cal-dates" title="Other scheduled events">
          <div className="cal-months">
            {months.map(([ym, list], i) => (narrow && i > 0 ? (
              // 窄屏只展开最近一个月
              <More key={ym} n={list.length} className="is-month" label={<>{monthName(ym, today)}<span className="count">{list.length}</span></>}>{() => list.map(slot)}</More>
            ) : (
              <section key={ym}>
                <h3>{monthName(ym, today)}</h3>
                {list.slice(0, PER_MONTH).map(slot)}
                <More n={list.length - PER_MONTH}>{() => list.slice(PER_MONTH).map(slot)}</More>
              </section>
            )))}
          </div>
          <More n={later.length} className="is-plain is-later" label={<>Later<span className="count">{later.length}</span></>}>{() => later.map((x) => item(x.c, monthName(x.date.slice(0, 7), ''), x.also))}</More>
        </Sec>
      )}

      {open.length + rest.length + past.length > 0 && (
        <Sec id="cal-open" title="Date to be confirmed">
          <div className="cal-open">
            {snap.theses.map((t) => {
              const list = open.filter((c) => t.calendar.includes(c.id));
              return <More key={t.id} n={list.length} className="is-thesis" label={<>{t.title}<span className="count">{list.length}</span></>}>{() => list.map((c) => item(c, ''))}</More>;
            })}
          </div>
          <More n={rest.length} className="is-plain" label={<>Not linked to a conviction<span className="count">{rest.length}</span></>}>{() => rest.map((c) => item(c, ''))}</More>
          <More n={past.length} className="is-plain" label={<>Past events<span className="count">{past.length}</span></>}>{() => past.map((c) => item(c, shortDate(c.date)))}</More>
        </Sec>
      )}
    </>
  );
}
