// 公开数据源的共同部分：读写指标、记录每个来源最近一次成功的时间。全部免密钥、只读。
import fs from 'node:fs';
import path from 'node:path';
import type { FeedStatus, Metric, MetricPoint } from '../shared/types.ts';
import { DATA, LEDGER_DIR } from './store.ts';

const STATUS = path.join(DATA, 'feeds.json');
export const UA = { 'User-Agent': 'research-dashboard/1.0' };
export const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const signed = (n: number, d = 1) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(d)}`;

export function writeJson(file: string, data: unknown, indent = 2) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(data, null, indent)}\n`);
  fs.renameSync(`${file}.tmp`, file);
}
export const readFeeds = (): FeedStatus[] => { try { return JSON.parse(fs.readFileSync(STATUS, 'utf8')) as FeedStatus[]; } catch { return []; } };
/** 成功就更新时间；失败保留上次成功的时间，只记下出错 */
export function noteFeed(id: string, name: string, covers: string, url: string, error?: string) {
  const all = readFeeds();
  const prev = all.find((f) => f.id === id);
  const next: FeedStatus = { id, name, covers, url, at: error ? prev?.at ?? null : Date.now(), ...(error ? { error } : {}) };
  writeJson(STATUS, prev ? all.map((f) => (f.id === id ? next : f)) : [...all, next]);
}

export type NewPoint = Omit<MetricPoint, 'src'> & { src?: string };
/** 只补比账本更新的读数，旧读数不动。本月未走完的那条（日期带到日、同一个月）用最新一天替换。返回补了几条 */
export function appendPoints(batch: Record<string, NewPoint[]>): number {
  const file = path.join(LEDGER_DIR, 'metrics.json');
  const metrics = JSON.parse(fs.readFileSync(file, 'utf8')) as Metric[];
  let n = 0;
  for (const [id, points] of Object.entries(batch)) {
    const m = metrics.find((x) => x.id === id);
    const end = m?.history.at(-1);
    if (!m || !end) continue;
    for (const p of points.filter((x) => x.asOf > end.asOf)) {
      const tail = m.history.at(-1)!;
      if (tail.asOf.length === 10 && p.asOf.length === 10 && m.monthEnd && tail.asOf.slice(0, 7) === p.asOf.slice(0, 7)) m.history.pop();
      m.history.push({ ...p, src: p.src ?? end.src });
      n++;
    }
  }
  if (n) writeJson(file, metrics);
  return n;
}
