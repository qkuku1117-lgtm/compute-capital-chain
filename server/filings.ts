// SEC 公开接口：公告目录与 XBRL 季度财务。免密钥、只读；有新的 10-Q / 10-K 才重取财务，每次请求之间停顿。
import fs from 'node:fs';
import path from 'node:path';
import type { Filing, Fundamentals, Quarter } from '../shared/types.ts';
import { appendPoints, noteFeed, pause, signed, UA, writeJson, type NewPoint } from './feeds.ts';
import { DATA } from './store.ts';

const DIR = path.join(DATA, 'fundamentals');
const EVERY = 3 * 3600_000;
/** 主体 id → SEC 编号。后四家只用来算收入增速对比，不是图上的主体；外国发行人（TSMC、Nebius）只有公告目录 */
const CIK: Record<string, number> = {
  anthropic: 2130357, spacex: 1181412, msft: 789019, googl: 1652044, amzn: 1018724, meta: 1326801, orcl: 1341439, crwv: 1769628, nbis: 1513845,
  nvda: 1045810, avgo: 1730168, amd: 2488, mrvl: 1835632, intc: 50863, mu: 723125, tsm: 1046179, aapl: 320193, crm: 1108524, shop: 1594805, pltr: 1321655,
  snow: 1640147, ddog: 1561550, now: 1373715, wday: 1327811,
};
const KEEP = /^(10-[QK]|8-K|6-K|20-F|S-1|S-3ASR|S-3|424B[1-5]|10-[QK]\/A|SCHEDULE 13[DG]|DEF 14A|13F-HR)$/;
const REPORT = /^10-[QK]$/;
const ITEMS: Record<string, string> = {
  '1.01': 'Material agreement', '1.02': 'Agreement terminated', '1.05': 'Cybersecurity incident', '2.01': 'Acquisition or disposal completed', '2.02': 'Results', '2.03': 'New debt obligation',
  '2.04': 'Debt acceleration', '2.05': 'Restructuring', '2.06': 'Impairment', '3.02': 'Unregistered equity sale', '3.03': 'Holder rights modified', '4.01': 'Auditor change', '4.02': 'Restatement',
  '5.01': 'Change of control', '5.02': 'Directors and officers', '5.03': 'Charter or bylaws', '5.07': 'Shareholder vote', '7.01': 'Regulation FD', '8.01': 'Other events',
};
const FORMS: Record<string, string> = { '10-Q': 'Quarterly report', '10-K': 'Annual report', '20-F': 'Annual report', '6-K': 'Foreign issuer report', 'S-1': 'Registration', 'S-3': 'Registration', 'S-3ASR': 'Shelf registration', 'DEF 14A': 'Proxy statement', '13F-HR': 'Holdings report' };

type Unit = { start?: string; end: string; val: number; accn: string; filed: string };
type Facts = { facts: Record<string, Record<string, { units: Record<string, Unit[]> }>> };
type Flow = 'rev' | 'gross' | 'op' | 'ni' | 'cfo' | 'capex' | 'cost';
type Stock = 'ar' | 'inv' | 'cash';
const FLOW: Record<Flow, string[]> = {
  rev: ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueNet'],
  gross: ['GrossProfit'],
  op: ['OperatingIncomeLoss'],
  ni: ['NetIncomeLoss', 'ProfitLoss'],
  cfo: ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'],
  capex: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets', 'PaymentsToAcquireOtherProductiveAssets'],
  cost: ['CostOfRevenue', 'CostOfGoodsAndServicesSold'],
};
const STOCK: Record<Stock, string[]> = { ar: ['AccountsReceivableNetCurrent', 'ReceivablesNetCurrent'], inv: ['InventoryNet'], cash: ['CashAndCashEquivalentsAtCarryingValue'] };
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400_000;

/** 单季值：直接披露的优先，否则用同一起点的累计数相减（第四季度只能这样得到） */
function single(list: Unit[]): Map<string, number> {
  const by = new Map<string, Unit>();
  for (const u of list) if (u.start) { const k = `${u.start}|${u.end}`; const p = by.get(k); if (!p || u.filed >= p.filed) by.set(k, u); }
  const all = [...by.values()];
  const out = new Map<string, number>();
  for (const u of all) if (days(u.start!, u.end) < 105 && days(u.start!, u.end) > 75) out.set(u.end, u.val);
  for (const u of all) {
    if (out.has(u.end) || days(u.start!, u.end) < 150) continue;
    const before = all.find((p) => p.start === u.start && days(p.end, u.end) > 75 && days(p.end, u.end) < 105);
    if (before) out.set(u.end, u.val - before.val);
  }
  return out;
}

export function quartersOf(f: Facts): Quarter[] {
  const gaap = f.facts['us-gaap'] ?? {};
  const usd = (tag: string) => gaap[tag]?.units.USD ?? [];
  const flows = Object.fromEntries((Object.keys(FLOW) as Flow[]).map((k) => {
    const merged = new Map<string, number>();
    for (const tag of FLOW[k]) for (const [end, v] of single(usd(tag))) {
      // 收入：几个科目并存时，总收入不会小于其中的合同收入；其余科目按先后取第一个有值的
      if (!merged.has(end) || (k === 'rev' && v > merged.get(end)!)) merged.set(end, v);
    }
    return [k, merged];
  })) as Record<Flow, Map<string, number>>;
  const stocks = Object.fromEntries((Object.keys(STOCK) as Stock[]).map((k) => {
    const merged = new Map<string, number>();
    for (const tag of STOCK[k]) { const latest = new Map<string, Unit>(); for (const u of usd(tag)) if (!latest.has(u.end) || u.filed >= latest.get(u.end)!.filed) latest.set(u.end, u); for (const [end, u] of latest) if (!merged.has(end)) merged.set(end, u.val); }
    return [k, merged];
  })) as Record<Stock, Map<string, number>>;
  const bn = (n: number | undefined) => (n === undefined ? undefined : Math.round(n / 1e6) / 1e3);
  return [...flows.rev.keys()].filter((e) => e >= '2016-01-01').sort().map((end) => {
    const gross = flows.gross.get(end) ?? (flows.cost.has(end) ? flows.rev.get(end)! - flows.cost.get(end)! : undefined);
    const q: Quarter = {
      end, rev: bn(flows.rev.get(end)), gross: bn(gross), op: bn(flows.op.get(end)), ni: bn(flows.ni.get(end)), cfo: bn(flows.cfo.get(end)), capex: bn(flows.capex.get(end)),
      ar: bn(stocks.ar.get(end)), inv: bn(stocks.inv.get(end)), cash: bn(stocks.cash.get(end)),
    };
    return JSON.parse(JSON.stringify(q)) as Quarter;
  });
}

type Recent = Record<'accessionNumber' | 'filingDate' | 'reportDate' | 'form' | 'items' | 'primaryDocument', string[]>;
function filingsOf(cik: number, r: Recent): Filing[] {
  const out: Filing[] = [];
  for (let i = 0; i < r.form.length && out.length < 40; i++) {
    if (!KEEP.test(r.form[i])) continue;
    const items = (r.items[i] ?? '').split(',').map((x) => ITEMS[x.trim()]).filter(Boolean);
    out.push({
      form: r.form[i], date: r.filingDate[i], what: items.join(', ') || FORMS[r.form[i]] || (r.form[i].startsWith('424B') ? 'Prospectus' : r.form[i].startsWith('SCHEDULE') ? 'Beneficial ownership' : r.form[i].endsWith('/A') ? 'Amendment' : 'Exhibits'),
      url: `https://www.sec.gov/Archives/edgar/data/${cik}/${r.accessionNumber[i].replaceAll('-', '')}/${r.primaryDocument[i]}`,
    });
  }
  return out;
}

const fileOf = (id: string) => path.join(DIR, `${id}.json`);
export function loadFundamentals(id: string): Fundamentals | undefined {
  try { return JSON.parse(fs.readFileSync(fileOf(id), 'utf8')) as Fundamentals; } catch { return undefined; }
}
async function get<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`SEC：${res.status}`);
  return (await res.json()) as T;
}

/** 财季对应的自然季度：财季末往前推一个月再归季，Nvidia 的 10 月底、Snowflake 的 10 月底都落在第三季度 */
export const calendarQuarter = (end: string) => { const d = new Date(`${end}T00:00:00Z`); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`; };
const ttm = (qs: Quarter[], i: number, k: 'cfo' | 'capex' | 'op' | 'rev') => { const w = qs.slice(i - 3, i + 1); return i >= 3 && w.every((q) => q[k] !== undefined) && days(w[0].end, w[3].end) < 290 ? w.reduce((n, q) => n + q[k]!, 0) : null; };
const mean = (l: number[]) => l.reduce((a, b) => a + b, 0) / l.length;

/** 由财务数据算出的指标。公式与账本里的历史读数一致（脚本已逐期核对） */
export function derived(load: (id: string) => Fundamentals | undefined = loadFundamentals): Record<string, NewPoint[]> {
  const out: Record<string, NewPoint[]> = {};
  for (const id of ['googl', 'meta']) {
    out[`${id}.fcf`] = (load(id)?.quarters ?? []).filter((q) => q.cfo !== undefined && q.capex !== undefined).map((q) => {
      const v = Math.round((q.cfo! - q.capex!) * 100) / 100;
      return { asOf: calendarQuarter(q.end), value: v, text: `${v.toFixed(2)}（经营现金流 ${q.cfo!.toFixed(2)}，购建固定资产 ${q.capex!.toFixed(2)}）` };
    });
  }
  const orcl = load('orcl')?.quarters ?? [];
  out['orcl.capexcfo'] = orcl.flatMap((q, i) => {
    const [a, b] = [ttm(orcl, i, 'capex'), ttm(orcl, i, 'cfo')];
    return a === null || !b ? [] : [{ asOf: q.end, value: Math.round((a / b) * 1000) / 10, text: `${((a / b) * 100).toFixed(1)}%（资本开支 $${a.toFixed(1)}B，经营现金流 $${b.toFixed(1)}B）` }];
  });
  const four = ['msft', 'googl', 'amzn', 'meta'].map((id) => new Map((load(id)?.quarters ?? []).map((q, i, all) => [calendarQuarter(q.end), { capex: ttm(all, i, 'capex'), cfo: ttm(all, i, 'cfo') }])));
  const whole = [...four[0].keys()].flatMap((k) => {
    const l = four.map((m) => m.get(k));
    if (!l.every((x) => x && x.capex !== null && x.cfo !== null)) return [];
    return [{ k, capex: l.reduce((n, x) => n + x!.capex!, 0), cfo: l.reduce((n, x) => n + x!.cfo!, 0) }];
  });
  out['credit.capexcfo'] = whole.map(({ k, capex, cfo }) => ({ asOf: k, value: Math.round((capex / cfo) * 1000) / 10, text: `${((capex / cfo) * 100).toFixed(1)}%（资本开支 $${capex.toFixed(1)}B，经营现金流 $${cfo.toFixed(1)}B，自由现金流 $${(cfo - capex).toFixed(1)}B）` }));
  out['chain.capexyoy'] = whole.flatMap(({ k, capex }) => {
    const ago = whole.find((x) => x.k === `${Number(k.slice(0, 4)) - 1}${k.slice(4)}`);
    return ago ? [{ asOf: k, value: Math.round((capex / ago.capex - 1) * 1000) / 10, text: `${signed((capex / ago.capex - 1) * 100)}%（$${capex.toFixed(1)}B 对 $${ago.capex.toFixed(1)}B）` }] : [];
  });
  const growth = (id: string) => new Map((load(id)?.quarters ?? []).flatMap((q, i, all) => { const p = all.find((x) => Math.abs(days(x.end, q.end) - 365) < 12); return p?.rev && q.rev ? [[calendarQuarter(q.end), (q.rev / p.rev - 1) * 100] as const] : []; }));
  const usage = ['snow', 'ddog', 'shop'].map(growth);
  const seats = ['crm', 'now', 'wday'].map(growth);
  out['chain.usagegap'] = [...usage[0].keys()].flatMap((k) => {
    if (![...usage, ...seats].every((m) => m.has(k))) return [];
    const [a, b] = [mean(usage.map((m) => m.get(k)!)), mean(seats.map((m) => m.get(k)!))];
    return [{ asOf: k, value: Math.round((a - b) * 10) / 10, text: `${signed(a - b)} 个百分点（${a.toFixed(1)}% 对 ${b.toFixed(1)}%）` }];
  });
  return out;
}

let last = 0;
let running: Promise<string[]> | null = null;
export function refreshFilings(force = false): Promise<string[]> {
  if (running) return running;
  if (!force && Date.now() - last < EVERY) return Promise.resolve([]);
  last = Date.now();
  running = (async () => {
    const failed: string[] = [];
    for (const [id, cik] of Object.entries(CIK)) {
      try {
        const key = String(cik).padStart(10, '0');
        const prev = loadFundamentals(id);
        const recent = (await get<{ filings: { recent: Recent } }>(`https://data.sec.gov/submissions/CIK${key}.json`)).filings.recent;
        await pause(250);
        const next: Fundamentals = { cik, report: prev?.report ?? null, quarters: prev?.quarters ?? [], filings: filingsOf(cik, recent) };
        const at = recent.form.findIndex((f) => REPORT.test(f));
        const newest = at < 0 ? null : recent.accessionNumber[at];
        if (newest && newest !== prev?.report) {
          const raw = await get<Facts>(`https://data.sec.gov/api/xbrl/companyfacts/CIK${key}.json`);
          await pause(250);
          const quarters = quartersOf(raw);
          if (quarters.length) next.quarters = quarters;
          // 公告先到、财务数据后到：里面还没有这份报告就下次再取
          if (JSON.stringify(raw).includes(newest)) next.report = newest;
        }
        if (JSON.stringify(next) !== JSON.stringify(prev)) writeJson(fileOf(id), next, 0);
      } catch { failed.push(id); }
    }
    appendPoints(derived());
    noteFeed('sec', 'SEC EDGAR', '20 家公司的公告目录与 10-Q、10-K 季度财务', 'https://www.sec.gov/edgar', failed.length ? `未取到 ${failed.join('、')}` : undefined);
    if (failed.length) last = Date.now() - EVERY + 1800_000;
    return failed.map((x) => `SEC ${x}`);
  })().finally(() => { running = null; });
  return running;
}
