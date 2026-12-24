// 观测指标：一条读数，两条线。一头越过去算印证，另一头越过去算推翻，中间是还没定。
// 观点页、总览的周期盘、日历都用这一套。只做算术，不加权、不打分。
import { addMonths } from './market.ts';
import type { Gauge, GaugeMeasure, Metric, MonthlyBar, Snapshot, Thesis } from './types.ts';

export const MEASURES: Record<GaugeMeasure, { label: string; unit: string; from: 'series' | 'metric' }> = {
  value: { label: 'Latest', unit: '', from: 'metric' },
  growth: { label: 'Change vs prior period', unit: '%', from: 'metric' },
  yoy: { label: 'Year on year', unit: '%', from: 'metric' },
  yoy3: { label: '3-month rolling, year on year', unit: '%', from: 'metric' },
  close: { label: 'Month close', unit: '', from: 'series' },
  vsAvg10: { label: 'vs 10-month average', unit: '%', from: 'series' },
  m12: { label: '12-month return', unit: '%', from: 'series' },
  rel3: { label: '3-month return vs benchmark', unit: 'pp', from: 'series' },
  rel12: { label: '12-month return vs benchmark', unit: 'pp', from: 'series' },
};
/** 指标里属于市场报价的：隐藏价格时和行情一样遮住 */
export const isPricedMetric = (id?: string) => Boolean(id && ['ust.2y', 'crwv.bond', 'orcl.cds', 'crwv.cds', 'credit.baachg', 'credit.hyoas'].includes(id) || id?.endsWith('.pop'));

const mainOf = (t: string) => t.split('（')[0];
/** 读数的口径：“FQ1 FY27 指引” → 期间 FQ1 FY27、后缀 指引、季度序号 */
function basisOf(asOf: string) {
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(asOf)) return { date: true, period: asOf, rest: '', shape: 'date', q: null };
  const main = mainOf(asOf).trim();
  const [, period, rest] = /^((?:FQ\d )?FY\d+|\d{4}(?:-Q\d)?)\s*(.*)$/.exec(main) ?? [main, main, ''];
  const fq = /^FQ(\d) FY(\d+)$/.exec(period);
  const cq = /^(\d{4})-Q(\d)$/.exec(period);
  return { date: false, period, rest, shape: main.replace(/\d+/g, ''), q: fq ? Number(fq[2]) * 4 + Number(fq[1]) : cq ? Number(cq[1]) * 4 + Number(cq[2]) : null };
}
/** 两次读数能不能直接相减：口径相同且季度相邻，或是同一期的前后两版展望。实际值和指引不比，隔了几个季度的也不比 */
export function comparable(a: string, b: string): boolean {
  const x = basisOf(a);
  const y = basisOf(b);
  if (x.date || y.date) return x.date && y.date;
  if (x.period === y.period) return Boolean(x.rest) === Boolean(y.rest);
  if (x.shape !== y.shape) return false;
  return x.q === null || y.q === null || Math.abs(x.q - y.q) === 1;
}
/** 第 i 次读数该和哪一次比：往前找最近一次口径相同的，没有就是 -1 */
export function priorIndex(pts: { asOf: string }[], i: number, before = i): number {
  for (let j = before - 1; j >= 0; j--) if (comparable(pts[j].asOf, pts[i].asOf)) return j;
  return -1;
}
/** 月尺度上的“上一次”：这次读数所在月份之前的最后一次。同一个月里连着更新几次，都和月初之前比 */
export function monthPrior(pts: { asOf: string }[], i: number): number {
  const ym = /^\d{4}-\d{2}/.exec(pts[i]?.asOf ?? '')?.[0];
  let first = i;
  while (ym && first > 0 && pts[first - 1].asOf.startsWith(ym)) first--;
  return priorIndex(pts, i, first);
}

/** 读数落在哪个月。季度算季末月；财季各家不同，用信源日期（公布的那个月） */
export function monthOf(asOf: string, srcDate?: string): string | null {
  const d = /^(\d{4}-\d{2})/.exec(asOf)?.[1];
  if (d && !/^\d{4}-Q/.test(asOf)) return d;
  const q = /^(\d{4})-Q(\d)/.exec(asOf);
  if (q && !asOf.includes('指引')) return `${q[1]}-${String(Number(q[2]) * 3).padStart(2, '0')}`;
  if (srcDate) return srcDate.slice(0, 7);
  return q ? addMonths(`${q[1]}-01`, (Number(q[2]) - 1) * 3 - 1) : /^\d{4}$/.test(asOf) ? `${asOf}-12` : null;
}

export interface GaugePoint { asOf: string; month: string | null; value: number; /** 指标读数的信源 id */ src?: string }
export interface GaugeReading {
  gauge: Gauge;
  value: number | null;
  asOf: string | null;
  unit: string;
  /** 新的在后 */
  history: GaugePoint[];
  /** 0 = 推翻线，1 = 印证线；可以小于 0 或大于 1 */
  p: number | null;
  side: 'confirms' | 'between' | 'breaks' | 'none';
  /** 和上个月（或上一期）比，p 走了多少。正数 = 往印证那头走；null = 没有可比的上一次 */
  drift: number | null;
  /** 上一次可比的读数 */
  prev: number | null;
  /** 市场报价：隐藏价格时要遮 */
  priced: boolean;
  /** 读数已过时限：照常显示，不计入结论 */
  stale: boolean;
}

/** 读数的时限：行情 45 天，其余 150 天（够等到下一次季报），单条指标可以另设 maxAge */
const ageOf = (snap: Snapshot, p: GaugePoint) => {
  const end = /^\d{4}-\d{2}-\d{2}$/.test(p.asOf) ? Date.parse(p.asOf) : p.month ? Date.UTC(Number(p.month.slice(0, 4)), Number(p.month.slice(5, 7)), 0) : NaN;
  return (Date.parse(snap.meta.asOf) - end) / 864e5;
};

export function barsOf(snap: Snapshot, symbol: string): MonthlyBar[] {
  const rate = Object.values(snap.rates.stats).find((r) => r?.symbol === symbol);
  return rate?.monthlyBars ?? snap.market.find((m) => m.symbol === symbol)?.stats.monthlyBars
    ?? snap.entities.find((e) => e.ticker === symbol)?.stats?.monthlyBars ?? [];
}
const r1 = (x: number) => Math.round(x * 10) / 10;

function seriesHistory(snap: Snapshot, g: Gauge): GaugePoint[] {
  const bars = barsOf(snap, g.series!);
  const how = g.measure ?? 'close';
  const point = (b: MonthlyBar, value: number): GaugePoint => ({ asOf: b.month, month: b.month, value });
  if (how === 'close') return bars.map((b) => point(b, b.close));
  if (how === 'vsAvg10') return bars.flatMap((b, i) => (i < 9 ? [] : [point(b, r1((b.close / (bars.slice(i - 9, i + 1).reduce((n, x) => n + x.close, 0) / 10) - 1) * 100))]));
  const k = how === 'rel3' ? 3 : 12;
  const vs = new Map(barsOf(snap, g.vs ?? 'QQQ').map((b) => [b.month, b.close]));
  return bars.flatMap((b, i) => {
    if (i < k) return [];
    const own = (b.close / bars[i - k].close - 1) * 100;
    if (how === 'm12') return [point(b, r1(own))];
    const a = vs.get(b.month);
    const z = vs.get(bars[i - k].month);
    return a && z ? [point(b, r1(own - (a / z - 1) * 100))] : [];
  });
}

function metricHistory(snap: Snapshot, g: Gauge): GaugePoint[] {
  const of = (id: string) => snap.metrics.find((m) => m.id === id);
  // 有已公布的实际值时，公司指引不当作读数
  const actual = (h: Metric['history']) => { const a = h.filter((p) => !/指引|预期/.test(p.asOf)); return a.length ? a : h; };
  const num = (m: Metric | undefined): GaugePoint[] => actual(m?.history ?? []).flatMap((p) => (typeof p.value === 'number' ? [{ asOf: p.asOf, month: monthOf(p.asOf, snap.sources[p.src]?.date), value: p.value, src: p.src }] : []));
  if (g.sum) {
    // 几家加总：每有一家更新就记一次，其余沿用各自最近的读数
    const parts = g.sum.map((id) => num(of(id)));
    if (parts.some((p) => !p.length)) return [];
    const days = [...new Set(parts.flat().map((p) => p.asOf))].sort();
    return days.flatMap((d) => {
      const at = parts.map((p) => p.findLast((x) => x.asOf <= d));
      return at.every(Boolean) ? [{ asOf: d, month: d.slice(0, 7), value: r1(at.reduce((n, x) => n + x!.value, 0)) }] : [];
    });
  }
  const pts = num(of(g.metric!));
  if (g.measure === 'yoy') {
    // 公布时写了同比就用公布的，没写就拿十二个月前那次读数算
    const said = new Map(of(g.metric!)?.history.flatMap((h) => { const t = /同比\s*([+\-−]?[\d.]+)%/.exec(h.text)?.[1]; return t ? [[h.asOf, Number(t.replace('−', '-'))] as const] : []; }));
    return pts.flatMap((p) => {
      const y = said.get(p.asOf);
      if (y !== undefined) return [{ ...p, value: y }];
      const last = p.month && pts.find((x) => x.month === addMonths(p.month!, -12));
      return last ? [{ ...p, value: r1((p.value / last.value - 1) * 100) }] : [];
    });
  }
  if (g.measure === 'yoy3') {
    // 最近三个月合计对上年同期三个月合计，缺任何一个月就不算
    const at = new Map(pts.map((p) => [p.month, p.value]));
    return pts.flatMap((p) => {
      if (!p.month) return [];
      const sum = (from: number) => [0, 1, 2].reduce<number>((n, k) => n + (at.get(addMonths(p.month!, from - k)) ?? NaN), 0);
      const y = (sum(0) / sum(-12) - 1) * 100;
      return Number.isFinite(y) ? [{ ...p, value: r1(y) }] : [];
    });
  }
  if (g.measure !== 'growth') return pts;
  return pts.flatMap((p, i) => {
    const j = monthPrior(pts, i);
    return j >= 0 && pts[j].value > 0 ? [{ ...p, value: r1((p.value / pts[j].value - 1) * 100) }] : [];
  });
}

/** 某个读数在两条线之间的位置：0 = 推翻线，1 = 印证线 */
export const placeOf = (g: Pick<Gauge, 'confirms' | 'breaks'>, value: number) => (value - g.breaks) / (g.confirms - g.breaks);

export function readGauge(snap: Snapshot, g: Gauge): GaugeReading {
  const history = g.series ? seriesHistory(snap, g) : metricHistory(snap, g);
  const last = history.at(-1) ?? null;
  const unit = g.unit ?? (g.measure ? MEASURES[g.measure].unit : '');
  const priced = Boolean(g.series) || isPricedMetric(g.metric);
  if (!last) return { gauge: g, value: null, asOf: null, unit, history, p: null, side: 'none', drift: null, prev: null, priced, stale: false };
  if (ageOf(snap, last) > (g.maxAge ?? (g.series ? 45 : 150))) return { gauge: g, value: last.value, asOf: last.asOf, unit, history, p: null, side: 'none', drift: null, prev: null, priced, stale: true };
  const p = placeOf(g, last.value);
  const j = monthPrior(history, history.length - 1);
  const prev = j >= 0 ? history[j].value : null;
  return {
    gauge: g, value: last.value, asOf: last.asOf, unit, history, p,
    side: p >= 1 ? 'confirms' : p <= 0 ? 'breaks' : 'between',
    drift: prev === null ? null : p - placeOf(g, prev), prev, priced, stale: false,
  };
}

export type ConvictionState = 'Supported' | 'Inconclusive' | 'Invalidated' | 'No data';
export interface Tally { confirms: number; between: number; breaks: number; none: number; total: number; toward: number; against: number }
export function tallyOf(rs: GaugeReading[]): Tally {
  const n = (f: (r: GaugeReading) => boolean) => rs.filter(f).length;
  return {
    confirms: n((r) => r.side === 'confirms'), between: n((r) => r.side === 'between'), breaks: n((r) => r.side === 'breaks'), none: n((r) => r.side === 'none'),
    total: rs.length, toward: n((r) => (r.drift ?? 0) > 0.02), against: n((r) => (r.drift ?? 0) < -0.02),
  };
}
/**
 * 一条观点现在的状态，由读数推出来，不用人填：
 * 推翻的条数到了 breakAt，或任何一条 decisive 指标越过推翻线，就是 Invalidated；三分之二以上印证、而且没有一条推翻，才是 Supported；其余都是 Inconclusive。
 */
export function stateOf(t: Pick<Thesis, 'breakAt'>, rs: GaugeReading[]): ConvictionState {
  const { confirms, breaks, total, none } = tallyOf(rs);
  if (total === none) return 'No data';
  if (breaks >= t.breakAt || rs.some((r) => r.gauge.decisive && r.side === 'breaks')) return 'Invalidated';
  return breaks === 0 && confirms * 3 >= (total - none) * 2 ? 'Supported' : 'Inconclusive';
}
export const readThesis = (snap: Snapshot, t: Thesis) => {
  const readings = t.gauges.map((g) => readGauge(snap, g));
  return { readings, tally: tallyOf(readings), state: stateOf(t, readings) };
};
/** 一组指标的平均位置（0–1，超出的按两端算），没有读数时为 null */
export function meanPlace(rs: GaugeReading[]): number | null {
  const v = rs.flatMap((r) => (r.p === null ? [] : [Math.max(0, Math.min(1, r.p))]));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}
/** 某个月底时这条指标的位置，用来画走过的路 */
export function placeAt(r: GaugeReading, month: string): number | null {
  const pt = r.history.findLast((h) => h.month !== null && h.month <= month);
  return pt ? Math.max(0, Math.min(1, placeOf(r.gauge, pt.value))) : null;
}
