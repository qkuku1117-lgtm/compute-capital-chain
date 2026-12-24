// 账本自检：每次改完 data/ledger 之后跑 `npm run check`。
// 检查的是结构和引用，不检查事实对不对。
import { MEASURES } from '../shared/gauges.ts';
import type { Gauge } from '../shared/types.ts';
import { loadLedger, loadSeries } from '../server/store.ts';
import { LOGOS } from '../src/logos.ts';

const L = loadLedger();
const S = loadSeries();
const errors: string[] = [];
const warn: string[] = [];
const need = (ok: unknown, msg: string) => { if (!ok) errors.push(msg); };

const entityIds = new Set(L.entities.map((e) => e.id));
const metricIds = new Set(L.metrics.map((m) => m.id));
const changeIds = new Set(L.changes.map((c) => c.id));
const calIds = new Set(L.calendar.map((c) => c.id));
const srcIds = new Set(Object.keys(L.sources));
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const unique = (ids: string[], what: string) => {
  const seen = new Set<string>();
  for (const id of ids) { need(!seen.has(id), `${what} id 重复：${id}`); seen.add(id); }
};

unique(L.entities.map((e) => e.id), '主体');
for (const e of L.entities) if (e.layer !== 'chain') need(LOGOS[e.id], `主体 ${e.id}：src/logos.ts 里没有标志，地图上会是空圆`);
unique(L.relations.map((r) => r.id), '关系');
unique(L.metrics.map((m) => m.id), '指标');
unique(L.changes.map((c) => c.id), '变动');
unique(L.calendar.map((c) => c.id), '验证点');
unique(L.theses.map((t) => t.id), '假设');

for (const e of L.entities) {
  if (e.ticker) need(S.has(e.ticker), `主体 ${e.id}：data/series 里没有 ${e.ticker}`);
  for (const p of [...(e.proxies ?? []), ...(e.rates ?? [])]) need(S.has(p), `主体 ${e.id}：data/series 里没有 ${p}`);
  if (e.listed) need(isDate(e.listed), `主体 ${e.id}：上市日格式应为 YYYY-MM-DD`);
  if (e.ipo) {
    need(!e.ticker, `主体 ${e.id}：已经有 ticker 了，就不该再写 ipo`);
    need(e.ipo.ticker && e.ipo.range && e.ipo.steps.length > 0, `主体 ${e.id}：ipo 缺代码、区间或进度`);
    need(srcIds.has(e.ipo.src), `主体 ${e.id}：ipo 信源 ${e.ipo.src} 不存在`);
    let prev = '';
    for (const s of e.ipo.steps) {
      need(isDate(s.date), `主体 ${e.id}：ipo 进度"${s.label}"的日期格式不对`);
      need(s.date >= prev, `主体 ${e.id}：ipo 进度要按日期先后排`);
      if (s.src) need(srcIds.has(s.src), `主体 ${e.id}：ipo 进度信源 ${s.src} 不存在`);
      prev = s.date;
    }
    if (S.has(e.ipo.ticker)) warn.push(`主体 ${e.id}：${e.ipo.ticker} 已经有日线了，可以把 ipo 改成 ticker + listed`);
  }
}
for (const [id, s] of Object.entries(L.sources)) {
  need(s.pub && s.type, `信源 ${id}：缺发布方或类型`);
  if (!s.url && s.type !== 'data') warn.push(`信源 ${id}：没有链接`);
}
for (const r of L.relations) {
  need(entityIds.has(r.from) && entityIds.has(r.to), `关系 ${r.id}：主体不存在`);
  need(srcIds.has(r.src), `关系 ${r.id}：信源 ${r.src} 不存在`);
  for (const x of r.refs ?? []) need(srcIds.has(x), `关系 ${r.id}：信源 ${x} 不存在`);
}
for (const m of L.metrics) {
  need(entityIds.has(m.entity), `指标 ${m.id}：主体不存在`);
  need(m.history.length > 0, `指标 ${m.id}：没有历史`);
  for (const h of m.history) need(srcIds.has(h.src), `指标 ${m.id}：信源 ${h.src} 不存在`);
}
for (const c of L.changes) {
  need(isDate(c.date), `变动 ${c.id}：日期格式应为 YYYY-MM-DD`);
  need(entityIds.has(c.entity), `变动 ${c.id}：主体不存在`);
  need(srcIds.has(c.src), `变动 ${c.id}：信源 ${c.src} 不存在`);
  need(['new', 'expected', 'repeat'].includes(c.novelty), `变动 ${c.id}：新增量取值不对`);
  need(['pre', 'intra', 'post'].includes(c.session), `变动 ${c.id}：时段取值不对`);
  need((c.related ?? []).length <= 2, `变动 ${c.id}：关联主体最多 2 个`);
  for (const r of c.related ?? []) need(entityIds.has(r), `变动 ${c.id}：关联主体 ${r} 不存在`);
  if (c.metric) need(metricIds.has(c.metric), `变动 ${c.id}：指标 ${c.metric} 不存在`);
  if (c.verify) need(calIds.has(c.verify), `变动 ${c.id}：验证点 ${c.verify} 不存在`);
  if (!c.verify) warn.push(`变动 ${c.id}：没有下一个验证点`);
}
for (const o of L.officials) for (const s of o.statements) {
  need(isDate(s.date), `官员 ${o.id}：发言日期格式不对`);
  need(srcIds.has(s.src), `官员 ${o.id}：信源 ${s.src} 不存在`);
}
for (const c of L.calendar) {
  need(c.date === '' || isDate(c.date), `验证点 ${c.id}：日期格式不对`);
  need(c.date !== '' || c.dateNote, `验证点 ${c.id}：没有日期时要写 dateNote`);
  need(entityIds.has(c.entity), `验证点 ${c.id}：主体不存在`);
  if (c.src) need(srcIds.has(c.src), `验证点 ${c.id}：信源 ${c.src} 不存在`);
}
const checkGauges = (who: string, gauges: Gauge[]) => {
  unique(gauges.map((g) => g.id), `${who} 的指标`);
  for (const g of gauges) {
    const at = `${who}：指标「${g.label}」`;
    need([g.series, g.metric, g.sum?.length].filter(Boolean).length === 1, `${at}的行情、指标、加总必须三选一`);
    for (const s of [g.series, g.vs]) if (s) need(S.has(s), `${at}的序列 ${s} 不存在`);
    for (const m of g.metric ? [g.metric] : g.sum ?? []) need(metricIds.has(m), `${at}的指标 ${m} 不存在`);
    if (g.measure) need(MEASURES[g.measure]?.from === (g.series ? 'series' : 'metric'), `${at}的算法 ${g.measure} 不适用`);
    need(Number.isFinite(g.confirms) && Number.isFinite(g.breaks) && g.confirms !== g.breaks, `${at}的两条线不完整`);
    if (!g.basis?.trim()) warn.push(`${at}没有写阈值依据`);
    need(g.maxAge === undefined || g.maxAge > 0, `${at}的时限不对`);
  }
};
unique(L.cycle.map((d) => d.id), '周期盘');
for (const d of L.cycle) checkGauges(`周期盘 ${d.id}`, d.gauges);
for (const [id, p] of Object.entries(L.profiles)) {
  need(entityIds.has(id), `公司介绍 ${id}：主体不存在`);
  need(p.what?.trim() && p.money?.trim() && p.chain?.trim() && p.watch?.length > 0, `公司介绍 ${id}：内容不全`);
}
for (const t of L.theses) {
  need(t.id && t.title?.trim() && t.horizon?.trim(), `假设 ${t.id || '(空)'}：缺 id、标题或观察周期`);
  need(t.statement?.trim() && t.wrong?.trim(), `观点 ${t.id}：缺论述，或没写什么说明它错了`);
  need(isDate(t.updatedAt), `假设 ${t.id}：updatedAt 格式应为 YYYY-MM-DD`);
  need(Array.isArray(t.entities) && t.entities.length > 0, `假设 ${t.id}：至少应关联一个主体`);
  for (const id of t.entities ?? []) need(entityIds.has(id), `假设 ${t.id}：关联主体 ${id} 不存在`);
  for (const id of t.metrics ?? []) need(metricIds.has(id), `假设 ${t.id}：关联指标 ${id} 不存在`);
  for (const id of t.changes ?? []) need(changeIds.has(id), `假设 ${t.id}：关联变动 ${id} 不存在`);
  for (const id of t.calendar ?? []) need(calIds.has(id), `假设 ${t.id}：关联验证点 ${id} 不存在`);
  need(t.breakAt >= 1 && t.breakAt <= Math.max(1, t.gauges.length), `观点 ${t.id}：breakAt 超出指标条数`);
  checkGauges(`观点 ${t.id}`, t.gauges);
  if (!t.evidence?.length) warn.push(`观点 ${t.id}：没有列出证据`);
  for (const [i, e] of (t.evidence ?? []).entries()) {
    need(e.claim?.trim() && e.figure?.trim() && e.asOf?.trim() && e.publisher?.trim() && /^https?:\/\//.test(e.url ?? ''), `观点 ${t.id}：第 ${i + 1} 条证据不完整`);
    need(['filing', 'official', 'market', 'research', 'media'].includes(e.tier), `观点 ${t.id}：第 ${i + 1} 条证据的来源类别不对`);
  }
  for (const [i, x] of (t.tests ?? []).entries()) need(x.question?.trim() && x.method?.trim() && x.sample?.trim() && x.result?.trim() && x.limits?.trim() && ['supports', 'mixed', 'rejects'].includes(x.verdict), `观点 ${t.id}：第 ${i + 1} 项历史检验不完整`);
  need(Array.isArray(t.notes), `假设 ${t.id}：notes 必须为数组`);
  for (const [idx, n] of (t.notes ?? []).entries()) {
    need(isDate(n.date), `假设 ${t.id}：notes[${idx}] 日期格式应为 YYYY-MM-DD`);
    need(Boolean(n.text?.trim()), `假设 ${t.id}：notes[${idx}] 复盘内容不能为空`);
  }
}
const used = new Set<string>([
  ...L.relations.flatMap((r) => [r.src, ...(r.refs ?? [])]), ...L.changes.map((c) => c.src), ...L.calendar.map((c) => c.src ?? ''),
  ...L.metrics.flatMap((m) => m.history.map((h) => h.src)), ...L.officials.flatMap((o) => o.statements.map((s) => s.src)),
  ...L.entities.flatMap((e) => (e.ipo ? [e.ipo.src, ...e.ipo.steps.map((s) => s.src ?? '')] : [])),
]);
for (const id of srcIds) if (!used.has(id)) warn.push(`信源 ${id}：没有被引用`);

console.log(`主体 ${L.entities.length} · 关系 ${L.relations.length} · 指标 ${L.metrics.length} · 变动 ${L.changes.length} · 验证点 ${L.calendar.length} · 假设 ${L.theses.length} · 信源 ${srcIds.size} · 行情序列 ${S.size}`);
for (const w of warn) console.log(`  提示  ${w}`);
if (errors.length) {
  for (const e of errors) console.error(`  错误  ${e}`);
  process.exit(1);
}
console.log('数据结构检查通过。');
