// 手写的原生 SVG 图表：月 K 蜡烛图（亮实体 = 收高 / 暗实体 = 收低）。零第三方图表依赖。
import { useEffect, useMemo, useRef, useState } from 'react';
import { addMonths } from '../shared/market.ts';
import type { EarlyBars, MonthlyBar } from '../shared/types.ts';
import { asOfLabel, fmtBp, fmtMonth, intToIso, MONTH_EN, pct, shortDate } from './lib.ts';

export interface MonthlyEvent {
  /** YYYY-MM */
  month: string;
  count: number;
  titles: string[];
  /** 逐条的日期，画日 K、周 K 时用来对到具体一根 */
  dated?: { date: string; title: string }[];
}

export interface MonthlyKChartProps {
  bars: MonthlyBar[];
  /** 上市不满一年：改画日 K 或周 K */
  early?: EarlyBars;
  /** 读数行最前面的标的名，画的不是主体自己的行情时才写（如美联储用 10 年期美债） */
  name?: string;
  /** 单位：股票留空，利率传 '%' */
  unit?: string;
  /** 每月的事件 */
  events?: MonthlyEvent[];
  height?: number;
  /** 对数刻度：跨度几倍的股价用它，同样的高度代表同样的涨跌幅 */
  log?: boolean;
  /** 加一条 10 个月均线，用全部历史算 */
  average?: boolean;
  selectedMonth?: string | null;
  onSelectMonth?: (month: string) => void;
  ariaLabel?: string;
}

const DEFAULT_W = 720;

function niceTicks(lo: number, hi: number, count = 4) {
  const span = hi - lo || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Number(v.toFixed(6)));
  return out;
}

function useContainerWidth(defaultW = DEFAULT_W) {
  const [W, setW] = useState(defaultW);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setW(Math.max(300, Math.round(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [wrap, W] as const;
}

function formatBarVal(v: number, unit: string | undefined, digits: number) {
  if (unit === '%') return `${v.toFixed(2)}%`;
  if (unit === 'bp') return `${v.toFixed(0)}bp`;
  return `${v.toFixed(digits)}${unit ?? ''}`;
}

/** 近 k 个月收盘价的均值，每个月一个；历史不够的月份为 null。口径与 stats.month.vsAvg10 相同，含当月 */
export const averageOf = (bars: MonthlyBar[], k = 10): (number | null)[] =>
  bars.map((_, i) => (i < k - 1 ? null : bars.slice(i - k + 1, i + 1).reduce((n, b) => n + b.close, 0) / k));

/**
 * 一串月 K：亮实体 = 收高，暗实体 = 收低，本月金色。实体都是填满的，靠明暗分，不靠空心。
 * 实体与影线对齐到整像素：细影线配奇数宽，粗影线配偶数宽，影线总在正中。
 */
export function CandleMarks({ bars, x, y, slot, average }: { bars: MonthlyBar[]; x: (i: number) => number; y: (v: number) => number; slot: number; average?: (number | null)[] }) {
  const thick = slot >= 20 ? 2 : 1;
  let w = Math.max(1, Math.min(26, Math.round(slot * 0.7)));
  if (w % 2 !== thick % 2) w -= 1;
  w = Math.max(thick, w);
  const d = { wickUp: '', wickDown: '', up: '', down: '', nowWick: '', now: '' };
  const last = bars.length - 1;
  bars.forEach((b, i) => {
    const cx = Math.round(x(i)) + (thick === 1 ? 0.5 : 0);
    const up = b.close >= b.open;
    const top = Math.round(y(Math.max(b.open, b.close)));
    const bottom = Math.max(top + 2, Math.round(y(Math.min(b.open, b.close))));
    const wick = `M${cx} ${y(b.high).toFixed(1)}V${top}M${cx} ${bottom}V${y(b.low).toFixed(1)}`;
    // 描边画在实体里面，不撑宽
    const body = w < 3 ? `M${cx - w / 2} ${top}h${w}V${bottom}h${-w}Z` : `M${cx - w / 2 + 0.5} ${top + 0.5}h${w - 1}V${bottom - 0.5}h${1 - w}Z`;
    if (i === last) { d.nowWick = wick; d.now = body; return; }
    d[up ? 'wickUp' : 'wickDown'] += wick;
    d[up ? 'up' : 'down'] += body;
  });
  const line = average?.reduce((s, v, i) => (v === null ? s : `${s}${s ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`), '');
  const fell = last >= 0 && bars[last].close < bars[last].open;
  return (
    <g className="k" strokeWidth={1}>
      <path className="k-wick is-down" d={d.wickDown} strokeWidth={thick} />
      <path className="k-wick" d={d.wickUp} strokeWidth={thick} />
      <path className="k-down" d={d.down} />
      <path className="k-up" d={d.up} />
      <path className="k-wick is-now" d={d.nowWick} strokeWidth={thick} />
      <path className={`k-now${fell ? ' is-down' : ''}`} d={d.now} />
      {line && <path className="k-avg" d={line} />}
    </g>
  );
}

/**
 * 月 K 大图。底部小柱是当月事件的条数。
 * 悬停或左右键逐月读数，读数写在图上方固定的一行里；点击或回车选中月份。
 */
export function MonthlyKChart({ bars: monthly, early, name, unit, events = [], height = 320, log = false, average = false, selectedMonth = null, onSelectMonth, ariaLabel }: MonthlyKChartProps) {
  const [hover, setHover] = useState<number | null>(null);
  const [wrap, W] = useContainerWidth(DEFAULT_W);

  const all = early?.bars ?? monthly;
  /** 每根对应的事件：月 K 按月，日 K、周 K 按日期落到当天或之后最近的一根，上市前的不画 */
  const marks = useMemo(() => {
    const out = new Map<number, { count: number; titles: string[] }>();
    if (!early) for (const ev of events) { if (ev.count > 0) { const b = all.find((x) => x.month === ev.month); if (b) out.set(b.endDate, ev); } }
    else for (const d of events.flatMap((ev) => ev.dated ?? [])) {
      const day = Number(d.date.replaceAll('-', ''));
      const b = day >= all[0].startDate ? all.find((x) => x.endDate >= day) ?? all.at(-1)! : undefined;
      if (!b) continue;
      const had = out.get(b.endDate);
      out.set(b.endDate, { count: (had?.count ?? 0) + 1, titles: [...(had?.titles ?? []), d.title] });
    }
    return out;
  }, [events, early, all]);
  // 时间窗最长两年或五年；历史不够长的从第一根画起，不留空白
  const [months, setMonths] = useState<24 | 60>(24);
  const bars = useMemo(() => (early ? all : all.slice(-months)), [all, months, early]);
  const avg = useMemo(() => (average && !early ? averageOf(all).slice(-bars.length) : undefined), [all, bars, average, early]);
  const n = bars.length;
  const narrow = W < 560;
  const rail = marks.size > 0 ? 26 : 0;
  const M = { top: 10, right: narrow ? 46 : 62, bottom: 24 + rail, left: 0 };
  const plotW = Math.max(120, W - M.left - M.right);
  const plotH = height - M.top - M.bottom;
  // 刚上市头几天只有几根，留出位置，免得一根占满半张图
  const slots = Math.max(n, 12);
  const slotW = plotW / slots;
  const x = (i: number) => M.left + (i + 0.5) * slotW;
  const base = M.top + plotH;

  const geo = useMemo(() => {
    if (!n) return null;
    const line = (avg ?? []).filter((v): v is number => v !== null);
    const rawHi = Math.max(...bars.map((b) => b.high), ...line);
    const rawLo = Math.min(...bars.map((b) => b.low), ...line);
    const digits = unit === '%' ? 2 : rawHi >= 200 ? 0 : rawHi >= 20 ? 1 : 2;
    const useLog = log && rawLo > 0;
    const f = (v: number) => (useLog ? Math.log(v) : v);
    const pad = (f(rawHi) - f(rawLo)) * 0.05 || 0.05;
    const lo = f(rawLo) - pad;
    const hi = f(rawHi) + pad;
    const y = (v: number) => M.top + ((hi - f(v)) / (hi - lo)) * plotH;
    // 对数刻度取 1-2-5 的整数格，太密就隔着取
    let ticks = useLog
      ? [-2, -1, 0, 1, 2, 3, 4].flatMap((e) => [1, 2, 5].map((m) => m * 10 ** e)).filter((v) => v >= rawLo && v <= rawHi)
      : niceTicks(rawLo, rawHi, 4);
    if (ticks.length < 3) ticks = niceTicks(rawLo, rawHi, 4);
    const kept: number[] = [];
    for (const t of ticks) if (!kept.length || y(kept.at(-1)!) - y(t) >= 26) kept.push(t);
    return { digits, y, ticks: kept };
  }, [bars, avg, W, height, log, unit, n, rail]);

  if (!n) return <div className="chart kchart" ref={wrap}><p className="chart-wait">No monthly data</p></div>;

  const at = hover ?? n - 1;
  const bar = bars[at];
  const ev = marks.get(bar.endDate);
  const most = Math.max(1, ...[...marks.values()].map((e) => e.count));
  const isRate = unit === '%';
  const val = (v: number) => formatBarVal(v, unit, geo?.digits ?? 2);
  const lastY = geo ? Math.round(geo.y(bars[n - 1].close)) + 0.5 : 0;
  // 时间刻度：每年一月写年份；窗口在三年以内时，再写四、七、十月
  const end = bars[n - 1].month;
  const monthLabels = () => Array.from({ length: n }, (_, k) => {
    const month = addMonths(end, k - n + 1);
    const m = Number(month.slice(5));
    const year = m === 1;
    const text = year ? (narrow && slots > 36 ? `’${month.slice(2, 4)}` : month.slice(0, 4)) : MONTH_EN[m - 1];
    return { i: k, month, year, text, show: year || k === 0 || (n <= 36 && m % 3 === 1) };
  }).filter((l) => l.show);
  // 日 K 标每周第一天，周 K 标每月第一周；第一根写上市日
  const earlyLabels = () => bars.flatMap((b, i) => {
    const iso = intToIso(b.startDate);
    const first = i === 0 || (early!.unit === 'day' ? new Date(`${iso}T00:00:00Z`).getUTCDay() < new Date(`${intToIso(bars[i - 1].startDate)}T00:00:00Z`).getUTCDay() : b.month !== bars[i - 1].month);
    const year = i > 0 && b.month.slice(0, 4) !== bars[i - 1].month.slice(0, 4);
    return first || year ? [{ i, month: String(b.endDate), year, text: year ? b.month.slice(0, 4) : i === 0 || early!.unit === 'day' ? shortDate(iso) : MONTH_EN[Number(b.month.slice(5)) - 1] }] : [];
  });
  // 挨得太近的，年份优先，其余让先出现的
  const labels = (early ? earlyLabels() : monthLabels()).reduce<{ i: number; month: string; year: boolean; text: string }[]>((out, l) => {
    const near = out.at(-1);
    if (!near || (l.i - near.i) * slotW >= Math.max(30, near.text.length * 7 + 12)) out.push(l);
    else if (l.year && !near.year) out[out.length - 1] = l;
    return out;
  }, []);
  const when = !early ? fmtMonth(bar.month) : early.unit === 'day' ? asOfLabel(intToIso(bar.endDate)) : `Week of ${asOfLabel(intToIso(bar.startDate))}`;
  const pick = (clientX: number, box: DOMRect) => {
    const i = Math.floor(((clientX - box.left) / box.width) * slots);
    return Math.max(0, Math.min(n - 1, i));
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      setHover(Math.max(0, Math.min(n - 1, at + (e.key === 'ArrowLeft' ? -1 : 1))));
    } else if ((e.key === 'Enter' || e.key === ' ') && onSelectMonth) {
      e.preventDefault();
      onSelectMonth(bar.month);
    }
  };
  const column = (i: number, cls: string, k = 1) => <rect className={cls} x={x(i) - slotW / 2} y={M.top} width={slotW * k} height={plotH + rail} />;
  // 选中的是月份：日 K、周 K 时盖住那个月的每一根
  const selected = selectedMonth ? bars.findIndex((b) => b.month === selectedMonth) : -1;
  const selectedN = selected < 0 ? 0 : bars.filter((b) => b.month === selectedMonth).length;
  const within = (i: number) => i >= selected && i < selected + selectedN;

  return (
    <div className="chart kchart" ref={wrap}>
      <div className="kchart-read num" aria-live={hover === null ? undefined : 'polite'}>
        <b className="kchart-month">{name && <span>{name}</span>}{when}</b>
            <b>{isRate && bar.chgBp !== undefined ? fmtBp(bar.chgBp, 0) : pct(bar.pct, 1)}</b>
            <span className="kchart-ohlc">
              {([['O', bar.open], ['H', bar.high], ['L', bar.low], ['C', bar.close]] as const).map(([k, v]) => <span key={k}><i>{k}</i>{val(v)}</span>)}
            </span>
            {avg && avg[at] !== null && <span className="kchart-avg"><i aria-hidden="true" />10-month average<b>{val(avg[at]!)}</b></span>}
        {!early && all.length > 24 && (
          <span className="seg kchart-span" role="group" aria-label="Range">
            {([24, 60] as const).map((k) => <button key={k} type="button" aria-pressed={months === k} onClick={() => { setMonths(k); setHover(null); }}>{k > all.length ? 'All' : `${k / 12}Y`}</button>)}
          </span>
        )}
      </div>
      <div className="kchart-stage" tabIndex={0} role="group" aria-label={ariaLabel ?? `${early ? (early.unit === 'day' ? 'Daily' : 'Weekly') : 'Monthly'} candles, last ${n} ${early ? `${early.unit}s` : 'months'}`} onKeyDown={onKey} onBlur={() => setHover(null)}>
        <svg className="kchart-svg" viewBox={`0 0 ${W} ${height}`} aria-hidden="true">
          {labels.map(({ i, month, year, text }) => (
            <g key={month}>
              {year && <path className="grid" d={`M${Math.round(x(i) - slotW / 2) + 0.5} ${M.top}V${base + rail}`} />}
              {!year && <path className="grid" d={`M${Math.round(x(i) - slotW / 2) + 0.5} ${base + rail}v5`} />}
              <text className={`axis${year ? ' is-year' : ''}`} x={x(i) - slotW / 2 + 5} y={height - 6}>{text}</text>
            </g>
          ))}
          {geo?.ticks.map((t) => (
            <g key={t}>
              <path className="grid" d={`M${M.left} ${Math.round(geo.y(t)) + 0.5}H${W - M.right}`} />
              {Math.abs(geo.y(t) - lastY) > 14 && <text className="axis" x={W - M.right + 8} y={geo.y(t)} dy="0.35em">{unit === '%' ? val(t) : Number(t.toFixed(2))}</text>}
            </g>
          ))}
          {selected >= 0 && column(selected, 'kchart-col-selected', selectedN)}
          {hover !== null && !within(hover) && column(hover, 'kchart-col-hover')}
          {geo ? (
            <>
              <path className="kchart-last-line" d={`M${x(n - 1)} ${lastY}H${W - M.right + 4}`} />
              <CandleMarks bars={bars} x={x} y={geo.y} slot={slotW} average={avg} />
              <text className="kchart-last" x={W - M.right + 8} y={lastY} dy="0.35em">{val(bars[n - 1].close)}</text>
            </>
          ) : null}
          {rail > 0 && (
            <>
              <path className="grid" d={`M${M.left} ${base + rail - 0.5}H${W - M.right}`} />
              {bars.map((b, i) => {
                const e = marks.get(b.endDate);
                if (!e) return null;
                const h = 4 + (e.count / most) * (rail - 9);
                const half = Math.max(1, Math.min(10, Math.floor(slotW * 0.31)));
                return <rect key={b.endDate} className={`kchart-event${within(i) || hover === i ? ' is-on' : ''}`} x={x(i) - half} y={base + rail - h} width={half * 2 + 1} height={h} />;
              })}
            </>
          )}
          <rect
            x={M.left} y={M.top} width={plotW} height={plotH + rail} fill="transparent"
            style={{ cursor: onSelectMonth ? 'pointer' : 'crosshair' }}
            onPointerMove={(e) => setHover(pick(e.clientX, e.currentTarget.getBoundingClientRect()))}
            onPointerLeave={() => setHover(null)}
            onClick={(e) => onSelectMonth?.(bars[pick(e.clientX, e.currentTarget.getBoundingClientRect())].month)}
          />
        </svg>
      </div>
      {marks.size > 0 && (
        <p className="kchart-news">
          {ev && <><span className="num">{ev.count}</span><span className="kchart-news-t">{ev.titles[0]}</span></>}
        </p>
      )}
    </div>
  );
}
