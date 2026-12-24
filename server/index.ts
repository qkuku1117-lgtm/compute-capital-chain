// 账本 API。用 Hono 写，本地跑在 Node 上；路由本身不依赖 Node，之后可以搬到 Workers。
import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { MEASURES } from '../shared/gauges.ts';
import type { Gauge, GaugeMeasure, Thesis, ThesisNote } from '../shared/types.ts';
import { buildSnapshot, seriesFor } from './compute.ts';
import { curateRoutes, enteredIds, startAuto } from './curate.ts';
import { bumpTick, liveOverlay, liveRoutes } from './live.ts';
import { loadLedger, loadSeries, loadTheses, ROOT, saveTheses } from './store.ts';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const THESIS_ID = /^[a-z0-9][a-z0-9-_]{1,63}$/;

const todayIso = () => new Date().toISOString().slice(0, 10);

function isLocalOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname);
  } catch {
    return false;
  }
}

function dedupeStrings(arr: unknown, field: string): string[] {
  if (arr === undefined) return [];
  if (!Array.isArray(arr) || arr.some((x) => typeof x !== 'string')) {
    throw new Error(`${field} 必须为字符串数组`);
  }
  return [...new Set(arr.map((x) => x.trim()).filter(Boolean))];
}

function validateNotes(raw: unknown): ThesisNote[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('notes 必须为数组');
  return raw.map((n, idx) => {
    if (!n || typeof n !== 'object') throw new Error(`notes[${idx}] 格式无效`);
    const { date, text } = n as { date?: unknown; text?: unknown };
    const d = typeof date === 'string' && ISO_DATE.test(date.trim()) ? date.trim() : todayIso();
    const t = typeof text === 'string' ? text.trim() : '';
    if (!t) throw new Error(`notes[${idx}].text 不能为空`);
    return { date: d, text: t };
  });
}

const app = new Hono();

app.get('/api/snapshot', (c) => {
  try {
    const snap = buildSnapshot(liveOverlay());
    // 自动收录的条目带一个标记：页面上据此给出“移除”
    const auto = enteredIds();
    if (auto.size) snap.changes = snap.changes.map((x) => (auto.has(x.id) ? { ...x, auto: true } : x));
    return c.json(snap);
  } catch (err) {
    console.error(err);
    return c.json({ error: String(err) }, 500);
  }
});

app.get('/api/series/:symbol', (c) => {
  const s = seriesFor(c.req.param('symbol').toUpperCase(), Number(c.req.query('n') ?? 250));
  return s ? c.json(s) : c.json({ error: 'unknown symbol' }, 404);
});

// ---- 慢周期核心假设（Theses）读写接口 ----
const thesesRoutes = new Hono();

function validateGauges(raw: unknown, metricIds: Set<string>): Gauge[] {
  if (!Array.isArray(raw)) throw new Error('gauges 必须是数组');
  const symbols = loadSeries();
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  return raw.map((x: Record<string, unknown>, i) => {
    const label = str(x?.label);
    if (!label) throw new Error(`第 ${i + 1} 条指标缺少名称`);
    const series = str(x.series);
    const metric = str(x.metric);
    const sum = Array.isArray(x.sum) ? x.sum.map(str).filter(Boolean) : [];
    if ([Boolean(series), Boolean(metric), sum.length > 0].filter(Boolean).length !== 1) throw new Error(`${label}：行情、指标、加总必须三选一`);
    if (series && !symbols.has(series)) throw new Error(`${label}：没有这个行情序列 ${series}`);
    for (const m of metric ? [metric] : sum) if (!metricIds.has(m)) throw new Error(`${label}：指标不存在 ${m}`);
    const measure = (str(x.measure) || (series ? 'close' : 'value')) as GaugeMeasure;
    if (!(measure in MEASURES) || MEASURES[measure].from !== (series ? 'series' : 'metric')) throw new Error(`${label}：算法 ${measure} 用不到这种读数上`);
    const vs = str(x.vs);
    if (vs && !symbols.has(vs)) throw new Error(`${label}：没有这个对照 ${vs}`);
    const { confirms, breaks } = x;
    if (typeof confirms !== 'number' || typeof breaks !== 'number' || !Number.isFinite(confirms) || !Number.isFinite(breaks) || confirms === breaks) throw new Error(`${label}：两条线都要填数字，而且不能相等`);
    return { id: str(x.id) || `g${i + 1}`, label, ...(series ? { series } : metric ? { metric } : { sum }), measure, ...(vs ? { vs } : {}), confirms, breaks, ...(str(x.unit) ? { unit: str(x.unit) } : {}), why: str(x.why), ...(str(x.basis) ? { basis: str(x.basis) } : {}), ...(typeof x.maxAge === 'number' && x.maxAge > 0 ? { maxAge: x.maxAge } : {}), ...(x.decisive === true ? { decisive: true } : {}) };
  });
}

thesesRoutes.use('*', async (c, next) => {
  if (c.req.method !== 'GET' && !isLocalOrigin(c.req.header('origin'))) {
    return c.json({ error: '仅接受来自本机页面的写请求' }, 403);
  }
  await next();
});

thesesRoutes.get('/', (c) => c.json(loadTheses()));

thesesRoutes.post('/', async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: '请求体必须为 JSON 对象' }, 400);

  const reqStr = (key: string, label: string) => {
    const v = typeof body[key] === 'string' ? (body[key] as string).trim() : '';
    if (!v) throw new Error(`${label}（${key}）不能为空`);
    return v;
  };

  try {
    const L = loadLedger();
    const entityIds = new Set(L.entities.map((e) => e.id));
    const metricIds = new Set(L.metrics.map((m) => m.id));
    const changeIds = new Set(L.changes.map((x) => x.id));
    const calIds = new Set(L.calendar.map((x) => x.id));

    const existing = loadTheses();
    const rawId = typeof body.id === 'string' ? body.id.trim() : '';
    const id = rawId || `th-${Date.now().toString(36)}`;
    if (!THESIS_ID.test(id)) throw new Error('id 仅允许小写字母、数字、连字符和下划线（2–64 字符）');

    const prev = existing.find((t) => t.id === id);
    const title = reqStr('title', '标题');
    const horizon = reqStr('horizon', '观察周期');
    const statement = reqStr('statement', '核心命题');
    const wrong = reqStr('wrong', '失效条件');

    // 假设连着的条目可能已被移除：旧引用悄悄去掉，新填的才报错
    const alive = (list: string[], ids: Set<string>, old?: string[]) => list.filter((x) => ids.has(x) || !old?.includes(x));
    const entities = dedupeStrings(body.entities ?? prev?.entities, 'entities');
    const metrics = dedupeStrings(body.metrics ?? prev?.metrics, 'metrics');
    const changes = alive(dedupeStrings(body.changes ?? prev?.changes, 'changes'), changeIds, prev?.changes);
    const calendar = alive(dedupeStrings(body.calendar ?? prev?.calendar, 'calendar'), calIds, prev?.calendar);

    for (const x of entities) if (!entityIds.has(x)) throw new Error(`主体不存在：${x}`);
    for (const x of metrics) if (!metricIds.has(x)) throw new Error(`指标不存在：${x}`);
    for (const x of changes) if (!changeIds.has(x)) throw new Error(`变动条目不存在：${x}`);
    for (const x of calendar) if (!calIds.has(x)) throw new Error(`日历验证点不存在：${x}`);

    const gauges = validateGauges(body.gauges ?? prev?.gauges ?? [], metricIds);
    const breakAt = Math.max(1, Math.min(gauges.length || 1, Math.round(Number(body.breakAt ?? prev?.breakAt) || Math.ceil(gauges.length / 2) || 1)));
    const notes = body.notes !== undefined ? validateNotes(body.notes) : (prev?.notes ?? []);
    const thesis: Thesis = {
      id,
      title,
      horizon,
      statement,
      wrong,
      gauges,
      breakAt,
      entities,
      metrics,
      changes,
      calendar,
      updatedAt: todayIso(),
      notes,
      ...(prev?.evidence ? { evidence: prev.evidence } : {}),
      ...(prev?.tests ? { tests: prev.tests } : {}),
    };

    const next = prev ? existing.map((t) => (t.id === id ? thesis : t)) : [thesis, ...existing];
    saveTheses(next);
    bumpTick();
    return c.json({ thesis, theses: next }, prev ? 200 : 201);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }
});

thesesRoutes.post('/:id/notes', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<{ date?: unknown; text?: unknown }>().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: '请求体必须为 JSON 对象' }, 400);

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) return c.json({ error: '复盘笔记内容不能为空' }, 400);

  const rawDate = typeof body.date === 'string' ? body.date.trim() : '';
  if (rawDate && !ISO_DATE.test(rawDate)) return c.json({ error: '日期格式应为 YYYY-MM-DD' }, 400);
  const note: ThesisNote = { date: rawDate || todayIso(), text };

  const existing = loadTheses();
  const idx = existing.findIndex((t) => t.id === id);
  if (idx < 0) return c.json({ error: `未找到假设：${id}` }, 404);

  const updated: Thesis = {
    ...existing[idx],
    updatedAt: todayIso(),
    notes: [...existing[idx].notes, note],
  };
  const next = existing.map((t, i) => (i === idx ? updated : t));
  saveTheses(next);
  bumpTick();
  return c.json({ thesis: updated, note, theses: next }, 201);
});

thesesRoutes.delete('/:id', (c) => {
  const id = c.req.param('id');
  const existing = loadTheses();
  if (!existing.some((t) => t.id === id)) return c.json({ error: `未找到假设：${id}` }, 404);
  const next = existing.filter((t) => t.id !== id);
  saveTheses(next);
  bumpTick();
  return c.json({ deleted: id, theses: next });
});

app.route('/api/theses', thesesRoutes);
app.route('/api/live', liveRoutes);
app.route('/api/curate', curateRoutes);

// 生产模式下顺带托管打包后的前端。
if (process.env.NODE_ENV === 'production' && fs.existsSync(path.join(ROOT, 'dist'))) {
  app.use('/*', serveStatic({ root: path.relative(process.cwd(), path.join(ROOT, 'dist')) }));
}

const port = Number(process.env.API_PORT ?? 8790);
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => {
  console.log(`[ledger] API on http://127.0.0.1:${port}`);
  startAuto();
});
