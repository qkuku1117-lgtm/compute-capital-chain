// 官方统计：FRED（利差、实际利率、金融条件、贷款标准、自台湾进口）与台湾证交所月营收。公开、免密钥，只读。
import fs from 'node:fs';
import path from 'node:path';
import type { Metric } from '../shared/types.ts';
import { appendPoints, noteFeed, pause, signed, type NewPoint } from './feeds.ts';
import { LEDGER_DIR } from './store.ts';

const EVERY = 12 * 3600_000;
const FRED = (id: string) => `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=2015-01-01`;
type Row = [day: string, value: number];
const minus = (s: string) => s.replace('-', '−');

/** 每个月只留最后一个交易日 */
const monthEnds = (rows: Row[]) => [...new Map(rows.map((r) => [r[0].slice(0, 7), r])).values()];
const daily = (d = 2, unit = '%') => (rows: Row[]): NewPoint[] => monthEnds(rows).map(([day, v]) => ({ asOf: day, value: v, text: minus(`${v.toFixed(d)}${unit}`) }));
const SERIES: { metric: string; id: string; points: (rows: Row[]) => NewPoint[] }[] = [
  { metric: 'credit.hyoas', id: 'BAMLH0A0HYM2', points: daily() },
  { metric: 'credit.bbboas', id: 'BAMLC0A4CBBB', points: daily() },
  { metric: 'credit.nfci', id: 'NFCI', points: daily(2, '') },
  { metric: 'ust.real10', id: 'DFII10', points: daily() },
  { metric: 'fed.sofr', id: 'SOFR', points: daily() },
  {
    metric: 'credit.baachg', id: 'BAA10YM',
    points: (rows) => rows.slice(12).map(([d, v], i) => { const x = Math.round((v - rows[i][1]) * 100) / 100; return { asOf: d.slice(0, 7), value: x, text: `${signed(x, 2)} 个百分点` }; }),
  },
  { metric: 'credit.sloos', id: 'DRTSCILM', points: (rows) => rows.map(([d, v]) => ({ asOf: d.slice(0, 7), value: v, text: minus(`${v}%`) })) },
  {
    metric: 'chain.twimports', id: 'IMP5830',
    points: (rows) => rows.slice(12).map(([d, v], i) => ({ asOf: d.slice(0, 7), value: Math.round(v / 10) / 100, text: `$${(v / 1000).toFixed(1)}B（同比 ${signed((v / rows[i][1] - 1) * 100)}%）` })),
  },
];

async function pull(id: string): Promise<Row[]> {
  const res = await fetch(FRED(id), { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`FRED ${id}：${res.status}`);
  return (await res.text()).trim().split('\n').slice(1).flatMap((l) => {
    const [d, v] = l.trim().split(',');
    return /^\d{4}-\d{2}-\d{2}$/.test(d) && v && v !== '.' && Number.isFinite(Number(v)) ? [[d, Number(v)] as Row] : [];
  });
}

/** 服务器代工四家。Wiwynn 由 Wistron 并表，另加会重复计算 */
const SERVER = ['2317', '2382', '3231', '2356'];
/** 证交所每月 10 日前后更新全部上市公司的上月营收，单位新台币千元 */
async function twse(): Promise<Record<string, NewPoint[]>> {
  const res = await fetch('https://openapi.twse.com.tw/v1/opendata/t187ap05_L', { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`TWSE：${res.status}`);
  const rows = (await res.json()) as Record<string, string>[];
  const of = (code: string) => {
    const r = rows.find((x) => x['公司代號'] === code);
    const ym = r?.['資料年月'] ?? '';
    const now = Number(r?.['營業收入-當月營收']);
    const ago = Number(r?.['營業收入-去年當月營收']);
    return /^\d{5}$/.test(ym) && now > 0 && ago > 0 ? { month: `${Number(ym.slice(0, 3)) + 1911}-${ym.slice(3)}`, now: now / 1e6, ago: ago / 1e6 } : null;
  };
  const point = (l: NonNullable<ReturnType<typeof of>>[], d: number): NewPoint => {
    const now = l.reduce((n, x) => n + x.now, 0);
    const ago = l.reduce((n, x) => n + x.ago, 0);
    return { asOf: l[0].month, value: Math.round(now * 100) / 100, text: `NT$${now.toFixed(d)}B（同比 ${signed((now / ago - 1) * 100)}%）`, src: 'twse-revenue' };
  };
  const out: Record<string, NewPoint[]> = {};
  const tsm = of('2330');
  if (tsm) out['tsm.monthly'] = [point([tsm], 2)];
  // 四家都报了同一个月才合计
  const four = SERVER.map(of).filter((x) => x !== null);
  if (four.length === SERVER.length && new Set(four.map((x) => x.month)).size === 1) out['chain.twserver'] = [point(four, 0)];
  return out;
}

let last = 0;
/** 取不到就保留原数，过期由 maxAge 标出 */
export async function refreshOfficial(force = false): Promise<string[]> {
  if (!force && Date.now() - last < EVERY) return [];
  last = Date.now();
  const have = new Set((JSON.parse(fs.readFileSync(path.join(LEDGER_DIR, 'metrics.json'), 'utf8')) as Metric[]).map((m) => m.id));
  const failed: string[] = [];
  const got: Record<string, NewPoint[]> = {};
  for (const s of SERIES.filter((x) => have.has(x.metric))) {
    try { got[s.metric] = s.points(await pull(s.id)); } catch { failed.push(s.id); }
    await pause(300);
  }
  noteFeed('fred', 'FRED', '信用利差、实际利率、SOFR、金融条件指数、贷款标准、自台湾进口', 'https://fred.stlouisfed.org/', failed.length ? `未取到 ${failed.join('、')}` : undefined);
  try {
    Object.assign(got, await twse());
    noteFeed('twse', 'Taiwan Stock Exchange', 'TSMC 与四家服务器代工厂的月营收', 'https://openapi.twse.com.tw/');
  } catch (err) {
    failed.push('TWSE');
    noteFeed('twse', 'Taiwan Stock Exchange', 'TSMC 与四家服务器代工厂的月营收', 'https://openapi.twse.com.tw/', String(err).slice(0, 80));
  }
  appendPoints(got);
  if (failed.length) last = Date.now() - EVERY + 3600_000; // 一小时后再试
  return failed;
}
