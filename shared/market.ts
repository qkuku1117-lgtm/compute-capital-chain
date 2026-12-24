// 美股交易日历：按纽交所规则推算，前后端共用。只处理全天休市，提前收盘的日子照常算一个交易日。
const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const nth = (y: number, m: number, weekday: number, n: number) => {
  const first = utc(y, m, 1).getUTCDay();
  return utc(y, m, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7);
};
const lastMonday = (y: number, m: number) => {
  const end = new Date(Date.UTC(y, m, 0));
  return utc(y, m, end.getUTCDate() - ((end.getUTCDay() + 6) % 7));
};
/** 复活节（公历）前的星期五 */
const goodFriday = (y: number) => {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const k = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * k + 114) / 31);
  const day = ((h + l - 7 * k + 114) % 31) + 1;
  return new Date(utc(y, month, day).getTime() - 2 * 864e5);
};
/** 固定日期的假日：周六提前到周五，周日顺延到周一 */
const observed = (y: number, m: number, d: number, saturdayMoves = true) => {
  const x = utc(y, m, d);
  if (x.getUTCDay() === 6) return saturdayMoves ? new Date(x.getTime() - 864e5) : null;
  if (x.getUTCDay() === 0) return new Date(x.getTime() + 864e5);
  return x;
};
const cache = new Map<number, Set<string>>();
export function holidays(year: number): Set<string> {
  let s = cache.get(year);
  if (!s) {
    s = new Set([
      observed(year, 1, 1, false), nth(year, 1, 1, 3), nth(year, 2, 1, 3), goodFriday(year), lastMonday(year, 5),
      observed(year, 6, 19), observed(year, 7, 4), nth(year, 9, 1, 1), nth(year, 11, 4, 4), observed(year, 12, 25),
    ].filter((d): d is Date => d !== null).map(iso));
    cache.set(year, s);
  }
  return s;
}
export const isSession = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  const w = d.getUTCDay();
  return w !== 0 && w !== 6 && !holidays(d.getUTCFullYear()).has(day);
};
/** 某个月（YYYY-MM）的全部交易日 */
export function sessionsOf(month: string): string[] {
  const [y, m] = month.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`).filter(isSession);
}
export const addMonths = (month: string, k: number) => {
  const [y, m] = month.split('-').map(Number);
  const t = y * 12 + (m - 1) + k;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};

// ---- 行情分组：半导体就是半导体，软件就是软件，各看各的 ETF ----
export type GroupId = 'index' | 'semis' | 'hardware' | 'power' | 'cloud' | 'neocloud' | 'frontier' | 'software' | 'credit';
export const GROUPS: { id: GroupId; name: string; etf?: string }[] = [
  { id: 'index', name: 'Index', etf: 'QQQ' },
  { id: 'semis', name: 'Semis', etf: 'SOXX' },
  { id: 'hardware', name: 'Hardware' },
  { id: 'power', name: 'Power' },
  { id: 'cloud', name: 'Cloud' },
  { id: 'neocloud', name: 'Neocloud' },
  { id: 'frontier', name: 'Frontier' },
  { id: 'software', name: 'Software', etf: 'IGV' },
  { id: 'credit', name: 'Credit', etf: 'HYG' },
];
/** 只看行情、没有档案的标的：各组的 ETF，和图上没有单列的服务器、网络、电力设备公司 */
export const MARKET: { symbol: string; name: string; group: GroupId }[] = [
  { symbol: 'QQQ', name: 'Nasdaq 100', group: 'index' },
  { symbol: 'SOXX', name: 'SOXX', group: 'semis' },
  { symbol: 'ASML', name: 'ASML', group: 'semis' },
  { symbol: 'DELL', name: 'Dell', group: 'hardware' },
  { symbol: 'ANET', name: 'Arista', group: 'hardware' },
  { symbol: 'VRT', name: 'Vertiv', group: 'power' },
  { symbol: 'GEV', name: 'GE Vernova', group: 'power' },
  { symbol: 'CEG', name: 'Constellation', group: 'power' },
  { symbol: 'IGV', name: 'IGV', group: 'software' },
  { symbol: 'SNOW', name: 'Snowflake', group: 'software' },
];
