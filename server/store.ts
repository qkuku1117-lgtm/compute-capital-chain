// 读账本文件。账本就是 data/ 下的 JSON，没有数据库。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CalendarItem, Change, CycleDial, Entity, Metric, Official, Profile, Relation, Source, Thesis } from '../shared/types.ts';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA = path.join(ROOT, 'data');

/** 日线：[date(yyyymmdd), open, high, low, close, volume] */
export type Bar = [number, number, number, number, number, number];

const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8')) as T;

const readJsonOptional = <T>(file: string, fallback: T): T => {
  if (!fs.existsSync(file)) return fallback;
  return readJson<T>(file);
};

/** 原子写入 JSON：先写同目录临时文件再 rename，避免写入中断导致账本损坏。 */
function writeJsonAtomic(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

export interface Ledger {
  entities: Entity[];
  relations: Relation[];
  metrics: Metric[];
  changes: Change[];
  officials: Official[];
  calendar: CalendarItem[];
  sources: Record<string, Source>;
  theses: Thesis[];
  cycle: CycleDial[];
  profiles: Record<string, Profile>;
}

export const LEDGER_DIR = path.join(DATA, 'ledger');

export function loadTheses(dir = LEDGER_DIR): Thesis[] {
  return readJsonOptional<Thesis[]>(path.join(dir, 'theses.json'), []);
}

export function saveTheses(theses: Thesis[], dir = LEDGER_DIR): void {
  writeJsonAtomic(path.join(dir, 'theses.json'), theses);
}

export function loadLedger(dir = LEDGER_DIR): Ledger {
  return {
    entities: readJson(path.join(dir, 'entities.json')),
    relations: readJson(path.join(dir, 'relations.json')),
    metrics: readJson(path.join(dir, 'metrics.json')),
    changes: readJson(path.join(dir, 'changes.json')),
    officials: readJson(path.join(dir, 'officials.json')),
    calendar: readJson(path.join(dir, 'calendar.json')),
    sources: readJson(path.join(dir, 'sources.json')),
    theses: loadTheses(dir),
    cycle: readJsonOptional(path.join(dir, 'cycle.json'), []),
    profiles: readJsonOptional(path.join(dir, 'profiles.json'), {}),
  };
}

export function loadSeries(): Map<string, { name: string; zh: string; bars: Bar[] }> {
  const out = new Map<string, { name: string; zh: string; bars: Bar[] }>();
  const dir = path.join(DATA, 'series');
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const s = readJson<{ symbol: string; name: string; zh: string; bars: Bar[] }>(path.join(dir, f));
    out.set(s.symbol, { name: s.name, zh: s.zh, bars: s.bars });
  }
  return out;
}

/** 合并写入一条正式收盘日线序列（EOD 同步用）。 */
export function mergeSeries(symbol: string, name: string, zh: string, kind: 'price' | 'yield', bars: Bar[]) {
  const file = path.join(DATA, 'series', `${symbol}.json`);
  let prev: Bar[] = [];
  try { prev = readJson<{ bars: Bar[] }>(file).bars; } catch { /* 新标的 */ }
  // 拆股、分红后新取的一段已按新价复权：拿重叠的第一天对价，更早的旧日线一起换算
  const seen = new Map(prev.map((b) => [b[0], b]));
  const first = kind === 'price' ? bars.find((b) => seen.has(b[0])) : undefined;
  const k = first ? first[4] / seen.get(first[0])![4] : 1;
  if (Number.isFinite(k) && k > 0 && Math.abs(k - 1) > 5e-4) {
    const r = (x: number) => Math.round(x * k * 1e4) / 1e4;
    prev = prev.map((b) => (b[0] < first![0] ? [b[0], r(b[1]), r(b[2]), r(b[3]), r(b[4]), b[5]] : b));
  }
  const merged = new Map<number, Bar>(prev.map((b) => [b[0], b]));
  for (const b of bars) merged.set(b[0], b);
  const all = [...merged.values()].sort((a, b) => a[0] - b[0]);
  writeJsonAtomic(file, { symbol, name, zh, kind, columns: ['date', 'open', 'high', 'low', 'close', 'volume'], bars: all });
  return all.length;
}

/** 月线：[yyyymm, open, high, low, close]。只存已经走完的月份，当月由日线聚合。 */
export type MonthBar = [number, number, number, number, number];
const MONTHLY_DIR = path.join(DATA, 'monthly');

export function loadMonthly(): Map<string, MonthBar[]> {
  const out = new Map<string, MonthBar[]>();
  if (!fs.existsSync(MONTHLY_DIR)) return out;
  for (const f of fs.readdirSync(MONTHLY_DIR)) {
    if (f.endsWith('.json')) out.set(f.slice(0, -5), readJson<{ bars: MonthBar[] }>(path.join(MONTHLY_DIR, f)).bars);
  }
  // 美债收益率在 moomoo 那边有断档，缺的月份用财政部官方数据补（见 data/fills/yields.json）
  const fills = readJsonOptional<{ bars: Record<string, MonthBar[]> }>(path.join(DATA, 'fills', 'yields.json'), { bars: {} });
  for (const [symbol, bars] of Object.entries(fills.bars)) {
    const m = new Map((out.get(symbol) ?? []).map((b) => [b[0], b]));
    for (const b of bars) m.set(b[0], b);
    out.set(symbol, [...m.values()].sort((a, b) => a[0] - b[0]));
  }
  return out;
}

/** 整段覆盖：前复权价会随分红拆股重算，新旧月份不能混用。 */
export function saveMonthly(symbol: string, bars: MonthBar[]) {
  fs.mkdirSync(MONTHLY_DIR, { recursive: true });
  const file = path.join(MONTHLY_DIR, `${symbol}.json`);
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify({ symbol, columns: ['month', 'open', 'high', 'low', 'close'], bars })}\n`);
  fs.renameSync(tmp, file);
}
