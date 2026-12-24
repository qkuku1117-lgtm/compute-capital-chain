// 账本里所有"算出来"的东西都在这里：月 K 聚合、多周期涨跌、beta、多周期市场回响、回路、宏观气候。
// 原则：这里只做算术，不做判断。纯 EOD 收盘落盘驱动，不引入盘中临时噪声。
import type {
  Change, ChangeView, EchoPattern, Entity, EntityView, LiveQuote, MarketPhase, EarlyBars, MonthlyBar, MonthStats,
  RateStats, Reaction, ReactionLevel, RegimeSummary, Relation, Snapshot, Stats,
} from '../shared/types.ts';
import { addMonths, sessionsOf, MARKET } from '../shared/market.ts';
import { readFeeds } from './feeds.ts';
import { loadFundamentals } from './filings.ts';
import { loadLedger, loadMonthly, loadSeries, type Bar, type Ledger, type MonthBar } from './store.ts';

const BENCH = 'QQQ';
const RATE_NAMES: Record<string, string> = { US5Y: 'UST 5Y', US10Y: 'UST 10Y', US30Y: 'UST 30Y' };
const HIGH_FREQ_METRICS = new Set(['fed.dec25', 'fed.dec50', 'ust.2y']);

/** 页面只用近五年，公告只列近 20 份 */
const fundamentalsOf = (id: string) => { const f = loadFundamentals(id); return f && { ...f, quarters: f.quarters.slice(-21), filings: f.filings.slice(0, 20) }; };

const dateInt = (iso: string) => Number(iso.replaceAll('-', '').slice(0, 8));
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const std = (xs: number[]) => {
  if (xs.length < 2) return NaN;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
};
const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
const safeRound = (x: number | null, d = 2): number | null => (x !== null && Number.isFinite(x) ? round(x, d) : null);

/** 按自然月聚合日线为月 K 线，保留最近 limit 个月。 */
export function aggregateMonthly(bars: Bar[], limit = 24, isYield = false): MonthlyBar[] {
  if (!bars.length) return [];
  const groups: { ym: number; items: Bar[] }[] = [];
  for (const b of bars) {
    const ym = Math.floor(b[0] / 100);
    const last = groups[groups.length - 1];
    if (last && last.ym === ym) last.items.push(b);
    else groups.push({ ym, items: [b] });
  }
  const out: MonthlyBar[] = [];
  for (let idx = 0; idx < groups.length; idx++) {
    const { ym, items } = groups[idx];
    const first = items[0];
    const last = items[items.length - 1];
    const open = first[1] > 0 ? first[1] : first[4];
    const close = last[4];
    let high = -Infinity;
    let low = Infinity;
    for (const b of items) {
      const o = b[1] > 0 ? b[1] : b[4];
      const h = b[2] > 0 ? b[2] : b[4];
      const l = b[3] > 0 ? b[3] : b[4];
      high = Math.max(high, o, h, b[4]);
      low = Math.min(low, o, l, b[4]);
    }
    const prevClose = idx > 0 ? groups[idx - 1].items[groups[idx - 1].items.length - 1][4] : open;
    const pct = prevClose > 0 && Number.isFinite(close / prevClose) ? round((close / prevClose - 1) * 100, 2) : 0;
    const month = `${Math.floor(ym / 100)}-${String(ym % 100).padStart(2, '0')}`;
    const bar: MonthlyBar = {
      month,
      open: round(open, 4),
      high: round(high, 4),
      low: round(low, 4),
      close: round(close, 4),
      pct,
      startDate: first[0],
      endDate: last[0],
      tradingDays: items.length,
    };
    if (isYield) bar.chgBp = round((close - prevClose) * 100, 1);
    out.push(bar);
  }
  return out.slice(-limit);
}

const ymText = (ym: number) => `${Math.floor(ym / 100)}-${String(ym % 100).padStart(2, '0')}`;

/**
 * 长周期月 K：走完的月份用月线文件，没有月线的月份（主要是当月）由日线聚合。
 * 结果月份连续：中间缺月时只保留最近的连续一段，不把隔了几个月的两根画在一起。
 * 月线文件一个月才取一次，日线天天按最新的拆股、派息复权：两边都有的最近一个月拿来对价，
 * 整份月线乘上这个比例，免得拆股或除息之后当月涨跌算错。收益率没有复权，不用对。
 */
export function monthlyOf(daily: Bar[], monthly: MonthBar[] | undefined, limit = 60, isYield = false): MonthlyBar[] {
  const map = new Map<string, MonthlyBar>(aggregateMonthly(daily, 999, isYield).map((b) => [b.month, b]));
  const anchor = isYield ? undefined : monthly?.findLast(([ym]) => map.has(ymText(ym)));
  const k = anchor && anchor[4] > 0 ? map.get(ymText(anchor[0]))!.close / anchor[4] : 1;
  const adj = (v: number) => (k === 1 ? v : round(v * k, 4));
  for (const [ym, open, high, low, close] of monthly ?? []) {
    const month = ymText(ym);
    const d = map.get(month);
    map.set(month, { month, open: adj(open), high: adj(high), low: adj(low), close: adj(close), pct: 0, startDate: d?.startDate ?? ym * 100 + 1, endDate: d?.endDate ?? ym * 100 + 28, tradingDays: d?.tradingDays ?? sessionsOf(month).length });
  }
  const all = [...map.values()].sort((a, b) => a.month.localeCompare(b.month));
  let from = all.length - 1;
  while (from > 0 && addMonths(all[from].month, -1) === all[from - 1].month) from--;
  const run = all.slice(Math.max(0, from));
  return run.map((b, i) => {
    const prev = i > 0 ? run[i - 1].close : b.open;
    const out = { ...b, pct: prev > 0 ? round((b.close / prev - 1) * 100, 2) : 0 };
    if (isYield) out.chgBp = round((b.close - prev) * 100, 1);
    return out;
  }).slice(-limit);
}

/** 上市不满一年：三个月内按日，之后按周（周一为界） */
function earlyOf(bars: Bar[], monthly: MonthlyBar[]): EarlyBars | undefined {
  // 日线必须从上市那个月开始，否则只是日线存得短，不是新上市
  if (bars.length < 2 || monthly.length > 12 || ymText(Math.floor(bars[0][0] / 100)) !== monthly[0].month) return undefined;
  const unit = bars.length <= 66 ? 'day' : 'week';
  const groups = new Map<number, Bar[]>();
  for (const b of bars) {
    const day = Date.UTC(Math.floor(b[0] / 1e4), (Math.floor(b[0] / 100) % 100) - 1, b[0] % 100) / 864e5;
    const key = unit === 'day' ? day : Math.floor((day + 3) / 7); // 1970-01-01 是星期四
    groups.set(key, [...(groups.get(key) ?? []), b]);
  }
  let prev = bars[0][1];
  const out = [...groups.values()].map((g): MonthlyBar => {
    const last = g[g.length - 1];
    const bar = {
      month: ymText(Math.floor(last[0] / 100)), open: g[0][1], high: Math.max(...g.map((b) => b[2])), low: Math.min(...g.map((b) => b[3])), close: last[4],
      pct: prev > 0 ? round((last[4] / prev - 1) * 100, 2) : 0, startDate: g[0][0], endDate: last[0], tradingDays: g.length,
    };
    prev = last[4];
    return bar;
  });
  return { unit, bars: out, since: round((bars[bars.length - 1][4] / bars[0][4] - 1) * 100, 1) };
}

function monthStatsOf(bars: MonthlyBar[], bench: MonthlyBar[]): MonthStats {
  const n = bars.length;
  const last = bars[n - 1];
  const back = (list: MonthlyBar[], k: number) => (list.length > k ? round((list[list.length - 1].close / list[list.length - 1 - k].close - 1) * 100, 1) : null);
  let streak = 0;
  for (let i = n - 1; i > 0; i--) {
    const dir = Math.sign(bars[i].close - bars[i - 1].close);
    if (!dir || (streak && Math.sign(streak) !== dir)) break;
    streak += dir;
  }
  const hi = bars.reduce((a, b) => (b.high > a.high ? b : a));
  const lo = bars.reduce((a, b) => (b.low < a.low ? b : a));
  const m12 = back(bars, 12);
  const b12 = back(bench, 12);
  return {
    mtd: n > 1 ? last.pct : null,
    m3: back(bars, 3), m12, m36: back(bars, 36),
    streak,
    vsAvg10: n >= 10 ? round((last.close / mean(bars.slice(-10).map((b) => b.close)) - 1) * 100, 1) : null,
    high: { value: hi.high, month: hi.month },
    low: { value: lo.low, month: lo.month },
    offHigh: round((last.close / hi.high - 1) * 100, 1),
    pos: hi.high > lo.low ? round(((last.close - lo.low) / (hi.high - lo.low)) * 100, 0) : 50,
    rel12: m12 !== null && b12 !== null ? round(m12 - b12, 1) : null,
    months: n,
  };
}

/** 按日期对齐后的日收益（%）。 */
function alignedReturns(a: Bar[], b: Bar[], bIdx: Map<number, number>, endDate: number, n: number) {
  const out: { ra: number; rb: number }[] = [];
  for (let i = a.length - 1; i > 0 && out.length < n; i--) {
    if (a[i][0] >= endDate) continue; // 只用事件日之前的数据
    const j = bIdx.get(a[i][0]);
    if (j === undefined || j === 0 || b[j - 1][0] !== a[i - 1][0]) continue;
    if (a[i - 1][4] <= 0 || b[j - 1][4] <= 0) continue;
    out.push({ ra: (a[i][4] / a[i - 1][4] - 1) * 100, rb: (b[j][4] / b[j - 1][4] - 1) * 100 });
  }
  return out;
}

function betaOf(a: Bar[], bench: Bar[], bIdx: Map<number, number>, endDate: number, n = 250): number | null {
  const rs = alignedReturns(a, bench, bIdx, endDate, n);
  if (rs.length < 60) return null;
  const ma = mean(rs.map((r) => r.ra));
  const mb = mean(rs.map((r) => r.rb));
  let cov = 0;
  let varb = 0;
  for (const r of rs) { cov += (r.ra - ma) * (r.rb - mb); varb += (r.rb - mb) ** 2; }
  if (!varb || !Number.isFinite(cov / varb)) return null;
  return cov / varb;
}

function percentile250(closes: number[]): number {
  const win = closes.slice(-250);
  if (!win.length) return 50;
  const hi = Math.max(...win);
  const lo = Math.min(...win);
  if (hi <= lo) return 50;
  const pct = ((win[win.length - 1] - lo) / (hi - lo)) * 100;
  return round(Math.max(0, Math.min(100, pct)), 1);
}

function statsOf(bars: Bar[], bench: Bar[] | undefined, bIdx: Map<number, number>, symbol: string, monthly: MonthBar[] | undefined, benchMonthly: MonthlyBar[]): Stats {
  const monthlyBars = monthlyOf(bars, monthly);
  const c = bars.map((b) => b[4]);
  const n = c.length;
  const chg = (k: number) => (n > k && c[n - 1 - k] > 0 ? round((c[n - 1] / c[n - 1 - k] - 1) * 100) : null);
  const year = Math.floor(bars[n - 1][0] / 10000);
  let ytdBase = c[0];
  let fromListing = true;
  for (let i = n - 1; i >= 0; i--) {
    if (Math.floor(bars[i][0] / 10000) < year) { ytdBase = c[i]; fromListing = false; break; }
  }
  const hi = Math.max(...c.slice(-250));
  const rawBeta = bench && symbol !== BENCH ? betaOf(bars, bench, bIdx, Infinity) : null;
  return {
    last: c[n - 1],
    lastDate: bars[n - 1][0],
    d1: chg(1) ?? 0,
    d5: chg(5),
    d20: chg(20),
    m1: chg(20),
    m3: chg(60),
    m6: chg(120),
    y1: chg(250),
    pos250: percentile250(c),
    monthlyBars,
    month: monthStatsOf(monthlyBars, benchMonthly),
    early: earlyOf(bars, monthlyBars),
    ytd: ytdBase > 0 ? round((c[n - 1] / ytdBase - 1) * 100) : 0,
    fromListing,
    drawdown: hi > 0 ? round((c[n - 1] / hi - 1) * 100) : 0,
    beta: safeRound(rawBeta, 2),
    spark: c.slice(-60),
  };
}

function rateStatsOf(symbol: 'US5Y' | 'US10Y' | 'US30Y', bars: Bar[] | undefined, monthly: MonthBar[] | undefined): RateStats | null {
  if (!bars?.length) return null;
  const c = bars.map((b) => b[4]);
  const n = c.length;
  const monthlyBars = monthlyOf(bars, monthly, 60, true);
  const ago = monthlyBars.at(-13);
  // 美债日线的来源有断档：窗口的日历跨度对不上时不按“第几根”去数
  const spanOk = (k: number, days: number) => {
    const t = (d: number) => Date.UTC(Math.floor(d / 1e4), Math.floor(d / 100) % 100 - 1, d % 100);
    return n > k && t(bars[n - 1][0]) - t(bars[n - 1 - k][0]) <= days * 864e5;
  };
  const bp = (k: number, days: number) => (spanOk(k, days) ? round((c[n - 1] - c[n - 1 - k]) * 100, 1) : null);
  // 一年位置：日线完整就用日收盘，否则用近 12 个月月 K 的高低点
  const year = monthlyBars.slice(-12);
  const hi = Math.max(...year.map((b) => b.high));
  const lo = Math.min(...year.map((b) => b.low));
  const pos250 = spanOk(249, 380) || year.length < 12 || hi <= lo ? percentile250(c) : round(((c[n - 1] - lo) / (hi - lo)) * 100, 1);
  return {
    symbol,
    name: RATE_NAMES[symbol] ?? symbol,
    last: c[n - 1],
    lastDate: bars[n - 1][0],
    chg20bp: bp(20, 40),
    chg60bp: bp(60, 100),
    chg120bp: bp(120, 190),
    chg250bp: bp(250, 380) ?? (ago ? round((c[n - 1] - ago.close) * 100, 1) : null),
    pos250,
    monthlyBars,
  };
}

const levelOf = (z: number | null): ReactionLevel => (z === null ? 'pending' : Math.abs(z) >= 2 ? 'strong' : Math.abs(z) >= 1 ? 'mild' : 'none');

function echoPatternOf(daysSince: number, z: number | null, z20: number | null, z60: number | null): EchoPattern {
  if (daysSince < 20 || z === null || !Number.isFinite(z)) return 'unfolding';
  const az = Math.abs(z);
  const az20 = z20 !== null && Number.isFinite(z20) ? Math.abs(z20) : null;
  const az60 = z60 !== null && Number.isFinite(z60) ? Math.abs(z60) : null;
  if (az >= 1.5 && (z20 === null || z * z20 < 0 || (az20 !== null && az20 < 0.7))) return 'reverted';
  if (az < 1.2 && ((az20 !== null && az20 >= 1.5) || (az60 !== null && az60 >= 1.5))) return 'drift';
  if (az >= 1.2 && z20 !== null && z * z20 > 0 && az20 !== null && az20 >= 1.2) return 'confirmed';
  return 'muted';
}

/** 通道状态叠加层（纯 EOD 收盘同步模式，不再叠加盘中临时日线或跳动报价）。 */
export interface LiveOverlay {
  connected: boolean;
  phase: MarketPhase;
  at: number | null;
  quotes: Map<string, LiveQuote>;
  bars: Map<string, Bar>;
}

/** ledger：不传就读盘上的账本；测试时可以传一份内存里的账本进来，用同一套算法算反应。 */
export function buildSnapshot(live?: LiveOverlay, ledger?: Ledger): Snapshot {
  const L = ledger ?? loadLedger();
  const S = loadSeries();
  const MB = loadMonthly();
  const bench = S.get(BENCH)?.bars;
  const benchMonthly = bench ? monthlyOf(bench, MB.get(BENCH)) : [];
  const benchByDate = new Map((bench ?? []).map((b, idx) => [b[0], idx]));
  const soxx = S.get('SOXX')?.bars;
  const soxxByDate = new Map((soxx ?? []).map((b, idx) => [b[0], idx]));
  const hardwareTickers = new Set(L.entities.filter((e) => (e.layer === 'hardware' || e.layer === 'fab') && e.ticker).map((e) => e.ticker!));

  // IPO 中的主体：它的代码一有日线（第一个交易日收盘之后），就按已上市处理，不用再改数据。
  const all: Entity[] = L.entities.map((e) => (!e.ticker && e.ipo && S.has(e.ipo.ticker) ? { ...e, ticker: e.ipo.ticker } : e));
  const entityById = new Map(all.map((e) => [e.id, e]));
  const asOfDate = bench?.length ? bench[bench.length - 1][0] : 0;
  const asOf = asOfDate ? `${String(asOfDate).slice(0, 4)}-${String(asOfDate).slice(4, 6)}-${String(asOfDate).slice(6, 8)}` : '';

  // 事件的反应日：盘前 / 盘中事件算当天，盘后事件算下一个交易日。
  const reactionIndex = (bars: Bar[], c: Change) => {
    const d = dateInt(c.date);
    const i = bars.findIndex((b) => (c.session === 'post' ? b[0] > d : b[0] >= d));
    return i > 0 ? i : -1;
  };

  const assetsOf = (c: Change): { symbol: string; kind: 'equity' | 'rate' }[] => {
    const e = entityById.get(c.entity)!;
    const out: { symbol: string; kind: 'equity' | 'rate' }[] = [];
    if (e.rates) for (const r of e.rates) out.push({ symbol: r, kind: 'rate' });
    else if (e.ticker) out.push({ symbol: e.ticker, kind: 'equity' });
    for (const id of c.related ?? []) {
      const r = entityById.get(id);
      if (r?.ticker && !out.some((o) => o.symbol === r.ticker)) out.push({ symbol: r.ticker, kind: 'equity' });
    }
    if (!out.length && e.proxies) for (const p of e.proxies) out.push({ symbol: p, kind: 'equity' });
    return out.slice(0, 3);
  };

  // 按主体索引事件日期，用于计算 T+1..T+20 窗口内的同主体撞车事件数（overlap20）
  const entityEventDates = new Map<string, number[]>();
  for (const ch of L.changes) {
    const dt = dateInt(ch.date);
    const list = entityEventDates.get(ch.entity);
    if (list) list.push(dt);
    else entityEventDates.set(ch.entity, [dt]);
  }
  const countOverlap = (entityId: string, startDay: number, endDay: number) => {
    const list = entityEventDates.get(entityId);
    if (!list) return 0;
    let cnt = 0;
    for (const d of list) if (d > startDay && d <= endDay) cnt++;
    return cnt;
  };

  const reactionOf = (c: Change, symbol: string, kind: 'equity' | 'rate'): Reaction => {
    const s = S.get(symbol);
    const assetName = kind === 'rate' ? RATE_NAMES[symbol] ?? symbol : s?.name || symbol;
    const useSoxx = kind === 'equity' && hardwareTickers.has(symbol) && Boolean(soxx?.length) && symbol !== 'SOXX';
    const bBars = useSoxx ? soxx : bench;
    const bIdxMap = useSoxx ? soxxByDate : benchByDate;
    const benchSym = kind === 'rate' ? 'UST' : useSoxx ? 'SOXX' : BENCH;
    const pending: Reaction = {
      asset: symbol, assetName, kind, day: null, move: null, excess: null, benchmark: benchSym, z: null, level: 'pending',
      daysSince: 0, post20Move: null, overlap20: 0, move20: null, excess20: null, z20: null, move60: null, excess60: null, z60: null,
      pattern: 'unfolding',
    };
    if (!s) return pending;
    const bars = s.bars;
    const i = reactionIndex(bars, c);
    if (i < 0) return pending;
    const day = bars[i][0];
    const daysSince = Math.max(0, bars.length - 1 - i);
    const hasPost20 = daysSince >= 20 && i + 20 < bars.length;
    const overlap20 = hasPost20 ? countOverlap(c.entity, day, bars[i + 20][0]) : 0;

    if (kind === 'rate') {
      const bp = (bars[i][4] - bars[i - 1][4]) * 100;
      const post20Move = hasPost20 ? safeRound((bars[i + 20][4] - bars[i][4]) * 100, 1) : null;
      const hist: number[] = [];
      for (let k = i - 1; k > 0 && hist.length < 60; k--) hist.push((bars[k][4] - bars[k - 1][4]) * 100);
      const sd = std(hist);
      const sdOk = Number.isFinite(sd) && sd > 1e-9;
      const z = safeRound(sdOk ? bp / sd : null, 1);

      const rateHorizon = (h: number) => {
        if (daysSince < h || i + h >= bars.length) return { move: null, z: null };
        const bpH = (bars[i + h][4] - bars[i - 1][4]) * 100;
        return {
          move: safeRound(bpH, 1),
          z: safeRound(sdOk ? bpH / (Math.sqrt(h) * sd) : null, 1),
        };
      };
      const h20 = rateHorizon(20);
      const h60 = rateHorizon(60);
      const pattern = echoPatternOf(daysSince, z, h20.z, h60.z);
      return {
        asset: symbol, assetName, kind, day,
        move: safeRound(bp, 1), excess: null, benchmark: 'UST', z, level: levelOf(z),
        daysSince, post20Move, overlap20,
        move20: h20.move, excess20: null, z20: h20.z,
        move60: h60.move, excess60: null, z60: h60.z,
        pattern,
      };
    }

    const base = bars[i - 1][4];
    const t0Close = bars[i][4];
    const move = base > 0 ? (t0Close / base - 1) * 100 : 0;
    const post20Move = hasPost20 && t0Close > 0 ? safeRound((bars[i + 20][4] / t0Close - 1) * 100, 2) : null;
    let excess = move;
    let sd: number;
    const bj = bIdxMap.get(day) ?? -1;
    const beta = bBars && symbol !== benchSym ? betaOf(bars, bBars, bIdxMap, day) : null;
    if (bBars && beta !== null && bj > 0 && bBars[bj - 1][4] > 0) {
      const m = (bBars[bj][4] / bBars[bj - 1][4] - 1) * 100;
      excess = move - beta * m;
      sd = std(alignedReturns(bars, bBars, bIdxMap, day, 60).map((r) => r.ra - beta * r.rb));
    } else {
      const hist: number[] = [];
      for (let k = i - 1; k > 0 && hist.length < 60; k--) {
        if (bars[k - 1][4] > 0) hist.push((bars[k][4] / bars[k - 1][4] - 1) * 100);
      }
      sd = std(hist);
    }
    const sdOk = Number.isFinite(sd) && sd > 1e-9;
    const z = safeRound(sdOk ? excess / sd : null, 1);

    const eqHorizon = (h: number) => {
      if (daysSince < h || i + h >= bars.length || base <= 0) return { move: null, excess: null, z: null };
      const moveH = (bars[i + h][4] / base - 1) * 100;
      let excessH = moveH;
      const bStart = bIdxMap.get(bars[i - 1][0]);
      const bEnd = bIdxMap.get(bars[i + h][0]);
      if (bBars && beta !== null && bStart !== undefined && bEnd !== undefined && bBars[bStart][4] > 0) {
        const mH = (bBars[bEnd][4] / bBars[bStart][4] - 1) * 100;
        excessH = moveH - beta * mH;
      }
      return {
        move: safeRound(moveH, 2),
        excess: safeRound(excessH, 2),
        z: safeRound(sdOk ? excessH / (Math.sqrt(h) * sd) : null, 1),
      };
    };
    const h20 = eqHorizon(20);
    const h60 = eqHorizon(60);
    const pattern = echoPatternOf(daysSince, z, h20.z, h60.z);

    return {
      asset: symbol, assetName, kind, day,
      move: safeRound(move, 2), excess: safeRound(excess, 2), benchmark: benchSym, z, level: levelOf(z),
      daysSince, post20Move, overlap20,
      move20: h20.move, excess20: h20.excess, z20: h20.z,
      move60: h60.move, excess60: h60.excess, z60: h60.z,
      pattern,
    };
  };

  // 当日大盘是否异常：纳指 100 当日涨跌相当于此前 60 日波动的几倍。
  const benchZ = (day: number) => {
    if (!bench) return null;
    const j = benchByDate.get(day);
    if (j === undefined || j < 61 || bench[j - 1][4] <= 0) return null;
    const m = (bench[j][4] / bench[j - 1][4] - 1) * 100;
    const hist: number[] = [];
    for (let k = j - 1; k > j - 61; k--) if (bench[k - 1][4] > 0) hist.push((bench[k][4] / bench[k - 1][4] - 1) * 100);
    const sd = std(hist);
    if (!Number.isFinite(sd) || sd <= 1e-9) return null;
    return { move: m, z: m / sd };
  };

  const relSrcs = new Set(L.relations.map((r) => r.src));
  const weightOf = (c: Change): ChangeView['weight'] =>
    relSrcs.has(c.src) ? 'money' : c.metric && c.novelty !== 'repeat' && !HIGH_FREQ_METRICS.has(c.metric) ? 'number' : undefined;
  const views: ChangeView[] = L.changes.map((c) => {
    const weight = weightOf(c);
    const reactions = c.noReaction ? [] : assetsOf(c).map((a) => reactionOf(c, a.symbol, a.kind));
    const primary = reactions.find((r) => r.asset === 'US10Y') ?? reactions[0];
    return {
      ...c,
      reactions,
      ...(primary ? { echoPattern: primary.pattern } : {}),
      ...(weight ? { weight } : {}),
      attribution: [],
    };
  });

  // 同日同标的索引，避免 O(N^2) 扫描
  const byAssetDay = new Map<string, number>();
  for (const v of views) {
    for (const r of v.reactions) {
      if (r.day === null) continue;
      const key = `${r.asset}:${r.day}`;
      byAssetDay.set(key, (byAssetDay.get(key) ?? 0) + 1);
    }
  }
  for (const v of views) {
    const seen = new Set<string>();
    for (const r of v.reactions) {
      if (r.day === null) continue;
      const sameCount = (byAssetDay.get(`${r.asset}:${r.day}`) ?? 1) - 1;
      if (sameCount > 0 && !seen.has('same')) {
        seen.add('same');
        v.attribution.push(`${sameCount} other ${sameCount > 1 ? 'events' : 'event'} on the same asset and day; the move can't be attributed to this one alone.`);
      }
      if (r.kind === 'equity' && !seen.has('mkt')) {
        const bz = benchZ(r.day);
        if (bz && Math.abs(bz.z) >= 2) {
          seen.add('mkt');
          v.attribution.push(`Nasdaq-100 ${bz.move > 0 ? '+' : '−'}${Math.abs(bz.move).toFixed(1)}% that day, about ${Math.abs(bz.z).toFixed(1)}× a normal day: a market-wide move.`);
        }
      }
    }
  }
  views.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  const asOfMs = asOf ? new Date(`${asOf}T00:00:00Z`).getTime() : Date.now();
  const weekAgo = asOfMs - 7 * 864e5;
  const monthAgo = asOfMs - 30 * 864e5;
  const entities: EntityView[] = all.map((e: Entity) => {
    const s = e.ticker ? S.get(e.ticker) : undefined;
    let c7 = 0;
    let c30 = 0;
    for (const c of L.changes) {
      if (c.entity !== e.id && !c.related?.includes(e.id)) continue;
      const t = new Date(`${c.date}T00:00:00Z`).getTime();
      if (t > weekAgo) c7++;
      if (t > monthAgo) c30++;
    }
    return {
      ...e,
      profile: L.profiles[e.id],
      fundamentals: fundamentalsOf(e.id),
      stats: s ? statsOf(s.bars, bench, benchByDate, e.ticker!, MB.get(e.ticker!), benchMonthly) : undefined,
      changeCount7d: c7,
      changeCount30d: c30,
    };
  });

  // 循环交易：钱从一方出发，经一方或两方，又以另一笔关系回到出发的一方。
  const real = L.relations.filter((r: Relation) => r.kind !== 'rate');
  const pay = new Map<string, Relation[]>();
  for (const r of real) pay.set(`${r.from}>${r.to}`, [...(pay.get(`${r.from}>${r.to}`) ?? []), r]);
  const legOf = (a: string, b: string) => pay.get(`${a}>${b}`) ?? [];
  const rank = new Map(L.entities.map((e, i) => [e.id, i]));
  const funding = (leg: Relation[]) => leg.some((r) => r.kind !== 'order');
  const loops: Snapshot['loops'] = [];
  const add = (nodes: string[]) => {
    const turns = nodes.map((_, i) => [...nodes.slice(i), ...nodes.slice(0, i)]);
    const score = (t: string[]) => (funding(legOf(t[0], t[1])) ? 0 : 1) * 1000 + (rank.get(t[0]) ?? 0);
    const order = turns.sort((x, y) => score(x) - score(y))[0];
    const legs = order.map((n, i) => legOf(n, order[(i + 1) % order.length]));
    loops.push({ id: order.join('-'), nodes: order, legs: legs.map((l) => l.map((r) => r.id)), relations: legs.flat().map((r) => r.id) });
  };
  const ids = [...new Set(real.flatMap((r) => [r.from, r.to]))].sort((x, y) => (rank.get(x) ?? 0) - (rank.get(y) ?? 0));
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      if (legOf(ids[i], ids[j]).length && legOf(ids[j], ids[i]).length) add([ids[i], ids[j]]);
    }
  }
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      for (let k = i + 1; k < ids.length; k++) {
        if (k === j) continue;
        const [a, b, c] = [ids[i], ids[j], ids[k]];
        if (!legOf(a, b).length || !legOf(b, c).length || !legOf(c, a).length) continue;
        if (![legOf(a, b), legOf(b, c), legOf(c, a)].some(funding)) continue;
        add([a, b, c]);
      }
    }
  }
  const size = (l: Snapshot['loops'][number]) => l.relations.reduce((a, id) => a + (real.find((r) => r.id === id)?.amountBn ?? 0), 0);
  loops.sort((x, y) => x.nodes.length - y.nodes.length || size(y) - size(x));
  const triples = new Set<string>();
  for (let i = 0; i < loops.length; i++) {
    if (loops[i].nodes.length < 3) continue;
    const key = [...loops[i].nodes].sort().join('|');
    if (triples.has(key)) loops.splice(i--, 1); else triples.add(key);
  }

  // 收益率：纯收盘日线（250D）与月 K，彻底移除 5 分钟盘中线。
  const y5Bars = S.get('US5Y')?.bars ?? [];
  const y10Bars = S.get('US10Y')?.bars ?? [];
  const y30Bars = S.get('US30Y')?.bars ?? [];
  const m5 = new Map(y5Bars.map((b) => [b[0], b[4]]));
  const m30 = new Map(y30Bars.map((b) => [b[0], b[4]]));
  const daily = y10Bars.filter((b) => m5.has(b[0]) && m30.has(b[0])).slice(-250)
    .map((b) => ({ date: b[0], y5: m5.get(b[0])!, y10: b[4], y30: m30.get(b[0])! }));

  const y5Stats = rateStatsOf('US5Y', y5Bars, MB.get('US5Y'));
  const y10Stats = rateStatsOf('US10Y', y10Bars, MB.get('US10Y'));
  const y30Stats = rateStatsOf('US30Y', y30Bars, MB.get('US30Y'));
  const hygBars = S.get('HYG')?.bars;
  const hygStats = hygBars?.length ? statsOf(hygBars, bench, benchByDate, 'HYG', MB.get('HYG'), benchMonthly) : null;

  // 周期宏观气候与静默模式统计
  const isStructural = (c: Change) =>
    (Boolean(c.metric) && c.novelty === 'new' && !HIGH_FREQ_METRICS.has(c.metric!)) || relSrcs.has(c.src);
  const withinDays = (c: Change, d: number) => {
    const diff = asOfMs - new Date(`${c.date}T00:00:00Z`).getTime();
    return diff >= 0 && diff <= d * 864e5;
  };
  const recentChanges7d = L.changes.filter((c) => withinDays(c, 7)).length;
  const recentChanges30d = L.changes.filter((c) => withinDays(c, 30)).length;
  const structuralChanges7d = L.changes.filter((c) => withinDays(c, 7) && isStructural(c)).length;
  const structuralChanges14d = L.changes.filter((c) => withinDays(c, 14) && isStructural(c)).length;
  const quietMode = structuralChanges7d === 0 || structuralChanges14d <= 1;
  const quietReason = structuralChanges7d === 0
    ? '近 7 日资金链核心指标与资金关系无新结构变动'
    : structuralChanges14d <= 1
      ? `近 14 日仅录得 ${structuralChanges14d} 项核心结构变动`
      : `近 14 日录得 ${structuralChanges14d} 项核心指标或资金关系变动（近 7 日共 ${recentChanges7d} 条事实记录）`;

  const echoStats = { total: 0, reverted: 0, drift: 0, confirmed: 0, muted: 0, unfolding: 0 };
  for (const v of views) {
    if (!v.echoPattern) continue;
    echoStats.total++;
    echoStats[v.echoPattern]++;
  }

  const recent30Views = views.filter((v) => withinDays(v, 30));
  const ledger30d = {
    total: recent30Views.length,
    recent7d: recentChanges7d,
    shocks: recent30Views.filter((v) => v.reactions.some((r) => r.z !== null && Math.abs(r.z) >= 2)).length,
    flowCount: recent30Views.filter((v) => relSrcs.has(v.src)).length,
    metricCount: recent30Views.filter((v) => Boolean(v.metric)).length,
    majorCount: recent30Views.filter((v) => !v.metric && !relSrcs.has(v.src)).length,
  };

  const regime: RegimeSummary = {
    asOfMonth: asOf.slice(0, 7),
    rate10y: {
      value: y10Stats?.last ?? null,
      pos250: y10Stats?.pos250 ?? null,
      change60bp: y10Stats?.chg60bp ?? null,
    },
    creditHyg: {
      value: hygStats?.last ?? null,
      pos250: hygStats?.pos250 ?? null,
      drawdown: hygStats?.drawdown ?? null,
    },
    loopSummary: {
      loopCount: loops.length,
      relationCount: L.relations.length,
      disclosedBn: round(L.relations.reduce((a, r) => a + (r.amountBn ?? 0), 0), 1),
    },
    recentChanges30d,
    recentChanges7d,
    structuralChanges14d,
    quietMode,
    quietReason,
    ledger30d,
    echoStats,
  };

  const sessions = asOf ? sessionsOf(asOf.slice(0, 7)) : [];
  return {
    meta: {
      asOf,
      asOfDate,
      generatedAt: new Date().toISOString(),
      live: Boolean(live?.connected),
      liveAt: live?.at ?? null,
      phase: live?.phase ?? 'closed',
      provisional: false,
    },
    quotes: {},
    entities,
    relations: L.relations,
    loops,
    metrics: L.metrics,
    changes: views,
    feeds: readFeeds(),
    officials: L.officials,
    calendar: L.calendar,
    sources: L.sources,
    regime,
    clock: { month: asOf.slice(0, 7), sessions, done: sessions.filter((d) => d <= asOf).length },
    bench: benchMonthly,
    market: MARKET.flatMap((m) => {
      const s = S.get(m.symbol);
      return s?.bars.length ? [{ ...m, stats: statsOf(s.bars, bench, benchByDate, m.symbol, MB.get(m.symbol), benchMonthly) }] : [];
    }),
    cycle: L.cycle,
    theses: L.theses,
    rates: {
      daily,
      monthly: {
        y5: y5Stats?.monthlyBars ?? [],
        y10: y10Stats?.monthlyBars ?? [],
        y30: y30Stats?.monthlyBars ?? [],
      },
      stats: { y5: y5Stats, y10: y10Stats, y30: y30Stats },
    },
  };
}

export function seriesFor(symbol: string, n = 250) {
  const s = loadSeries().get(symbol);
  if (!s) return null;
  return {
    symbol,
    name: s.name,
    zh: s.zh,
    bars: s.bars.slice(-n).map((b) => [b[0], b[4]] as [number, number]),
    monthlyBars: monthlyOf(s.bars, loadMonthly().get(symbol), 120, symbol in RATE_NAMES),
  };
}
