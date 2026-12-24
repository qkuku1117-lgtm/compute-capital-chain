import type { ChangeView, Metric, Relation, Snapshot } from '../shared/types.ts';
import { priorIndex } from '../shared/gauges.ts';
import { asOfLabel, bn, daysBetween, mainText, stepOf, withUnit } from './lib.ts';
import { numericPoints } from './viz.tsx';

export const byDateDesc = (a: ChangeView, b: ChangeView) => b.date.localeCompare(a.date);

// ---- 同一个数字的几次读数、同一件事的几条报道归成一条 ----
export interface Reading {
  text: string;
  unit: string;
  src: string;
  step: { dir: number; text: string } | null;
  bars: { key: string; value: number; label: string; now: boolean }[];
}
export interface Thread {
  id: string;
  entity: string;
  metric?: Metric;
  /** 新的在前 */
  items: ChangeView[];
  reading: Reading | null;
  flows: Relation[];
  /** 单独一笔、金额已披露。几笔凑在一起的不相加：加起来未必等于报道的总数 */
  amount: { bn: number; text: string } | null;
  /** 本月没有新增量：维持指引、与预期一致 */
  quiet: boolean;
}

/** 指标在这个月的读数：最新值、相对上月末的变化、历次读数。对不上口径的不算差。 */
function readingOf(m: Metric, items: ChangeView[], ym: string): Reading | null {
  const pts = numericPoints(m);
  if (!pts.length) return null;
  const marks = new Set<number>();
  // 只写到月份的是数据所属的月份，不是公布的日子，要靠信源对上
  pts.forEach((p, i) => { if (p.asOf.length === 10 && p.asOf.startsWith(ym)) marks.add(i); });
  for (const c of items) {
    const exact = pts.findIndex((p) => p.src === c.src && p.asOf === c.date);
    const same = exact >= 0 ? exact : pts.findLastIndex((p) => p.src === c.src);
    const i = same >= 0 ? same : pts.findLastIndex((p) => (c.to ?? '').includes(mainText(p.text).trim()));
    if (i >= 0) marks.add(i);
  }
  if (!marks.size) return null;
  const last = Math.max(...marks);
  const first = Math.min(...marks);
  const p = pts[last];
  const raw = mainText(p.text).trim();
  const shown = /^[\x20-\x7E−–]+$/.test(raw) && raw.length <= 11 && /\d/.test(raw) ? raw : withUnit(p.value, m.unit);
  const [, text, unit] = /^(.*?)\s*(bp|GW)?$/.exec(shown)!;

  let base = -1;
  if (m.kind !== 'estimates') {
    const said = items.map((c) => c.from ?? '').join(' ');
    for (let i = first - 1; i >= 0 && base < 0; i--) if (said.includes(mainText(pts[i].text).trim())) base = i;
    if (base < 0) base = priorIndex(pts, last, first);
  }
  let step: Reading['step'] = null;
  if (base >= 0) {
    // 利率区间没有单位：按基点算
    step = !m.unit && p.text.includes('%') ? stepOf(pts[base].value * 100, p.value * 100, 'bp') : stepOf(pts[base].value, p.value, m.unit);
  }
  return {
    text, unit: unit ?? '', src: p.src, step,
    bars: pts.slice(0, last + 1).slice(-8).map((x, i, a) => ({
      key: `${x.asOf}${x.text}`, value: x.value, label: asOfLabel(mainText(x.asOf)), now: i === a.length - 1,
    })),
  };
}

export function threadsOf(snap: Snapshot, list: ChangeView[], ym: string): Thread[] {
  const groups = new Map<string, ChangeView[]>();
  for (const c of list) {
    const key = c.metric ?? c.id;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return [...groups.entries()].map(([id, raw]) => {
    const items = [...raw].sort(byDateDesc);
    const metric = snap.metrics.find((m) => m.id === items[0].metric);
    // 这条信源改动了哪几笔资金关系；只认同一时间记下的，旧关系引用同一来源的不算
    const flows = snap.relations.filter((r) => items.some((c) => c.weight === 'money' && r.src === c.src && (r.from === c.entity || r.to === c.entity)
      && r.asOf.length === 10 && Math.abs(daysBetween(r.asOf, c.date)) <= 5));
    const one = flows.length === 1 && flows[0].amountBn ? flows[0] : null;
    const amount = one ? { bn: one.amountBn!, text: /\$[\d.]+–[\d.]+[BT]/.exec(one.label)?.[0] ?? bn(one.amountBn!) } : null;
    const reading = metric && !amount ? readingOf(metric, items, ym) : null;
    // 大数字取自哪一条，标题就用哪一条
    const head = reading ? items.findIndex((c) => c.src === reading.src) : 0;
    if (head > 0) items.unshift(...items.splice(head, 1));
    return { id, entity: items[0].entity, metric, items, reading, flows: reading ? [] : flows, amount, quiet: items.every((c) => c.novelty !== 'new') };
  });
}
