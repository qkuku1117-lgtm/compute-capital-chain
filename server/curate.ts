// 内容更新的服务端入口：选模型、跑一轮、移除自动收录的条目。
// 两个模型通道：本机的 Claude 订阅，和 Gemini API（只用 gemini-4-hydrogen）。选中的那个没答完，同一轮里换另一个接着答。
// 时效靠这里的四件事保证，和用哪个模型无关：
//   一、逐篇核对去向：每篇报道都要有一个对得上的去向，对不上的不算读过，下一轮重读；
//   二、自动收录：看板开着就每 10 分钟读一轮资讯，周末也读；通过本地校验的条目直接写进账本，不用人点，事后可以移除；
//   三、全局刷新：页面右上角的按钮，点一下把报价、日 K、5 分钟线重取一遍，再读一轮资讯；
//   四、断档检查：报道不少却一周没有新条目的主体，把它的报道重读一遍。
// 状态存在 .local/curate.json，密钥存在 .local/gemini-key，两者都不进仓库。
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import type { CurateRun, CurateState, DraftEngine, ReadItem, StaleEntity } from '../shared/types.ts';
import {
  askClaude, askGemini, buildDrafts, buildPrompt, duplicateOf, EngineError, enterDraft, flagged, GEMINI_MODEL, KEY_FILE, probeClaude, readGeminiKey,
  removeEntry, selectCandidates, toCandidate, type Candidate, type ClaudeProbe, type Entered, type StoredDraft,
} from './curate-core.ts';
import { bumpTick, liveConnected, refreshBars, refreshQuotes, searchNews } from './live.ts';
import { loadLedger, ROOT, type Ledger } from './store.ts';
import { eastern, isoOf } from './time.ts';

const STATE_FILE = path.join(ROOT, '.local', 'curate.json');
const LOG_FILE = path.join(ROOT, '.local', 'curate-log.json');
const DROPPED_FILE = path.join(ROOT, '.local', 'curate-dropped.json');
const DAY = 864e5;
const AUTO_EVERY = 10 * 60_000; // 距上一次满 10 分钟就再读一轮资讯；没有新报道的那一轮不调用模型
const AUTO_AFTER_ERROR = 30 * 60_000; // 上一轮出错（额度用完、通道不通）时隔久一点再试
const ENTERED_DAYS = 14; // 自动收录的条目在这些天里可以移除
const MAX_TRIES = 3; // 一篇报道连续几轮得不到去向就不再送
const STALE_DAYS = 7; // 最近一条比这更早，并且……
const STALE_REPORTS = 5; // ……这 7 天的报道不少于这个数，算断档
const ENGINE_NAME: Record<DraftEngine, string> = { claude: 'Claude', gemini: 'Gemini' };
// 搜资讯用的关键词：默认是主体的英文名。报道里更常用另一个叫法的，在这里补上，两个词都搜。
// 实测只搜 Alphabet，谷歌 7 天只有 2 篇。
const KEYWORDS: Record<string, string[]> = { fed: ['Federal Reserve', 'FOMC'], googl: ['Alphabet', 'Google'] };

interface Store {
  engine: DraftEngine;
  /** 已经有去向的报道 → 读的时刻 */
  seen: Record<string, number>;
  /** 模型刚写出、还没写进账本的条目。每一轮结束时都会写进去或丢掉，平时是空的 */
  drafts: StoredDraft[];
  lastRun: CurateRun | null;
  /** 定时那一路的开关。页面上没有这个开关，默认开着 */
  auto: boolean;
  /** 选的通道没答完时，同一轮里换另一个接着答。页面上没有这个开关，默认开着；关掉就只用选中的那一个 */
  backup?: boolean;
  /** 上一次开始读资讯的时刻，成功与否都算 */
  lastAttempt: number;
  /** 还没有去向的报道 → 已经送过几轮 */
  tries: Record<string, number>;
  /** 最近 7 天读过的每一篇和它的去向 */
  read: ReadItem[];
  /** 每个主体这 7 天有几篇报道（上一次取资讯时数的） */
  heard: Record<string, number>;
  /** 断档的主体 → 上一次重读它的时刻 */
  restudied: Record<string, number>;
  /** 移除过的条目 → 时刻。重读时不再把它写出来 */
  gone: Record<string, number>;
  /** 自动收录的条目：各自往账本里加了什么，移除时照这个删 */
  entered: Entered[];
}
const empty = (): Store => ({ engine: 'claude', seen: {}, drafts: [], lastRun: null, auto: true, lastAttempt: 0, tries: {}, read: [], heard: {}, restudied: {}, gone: {}, entered: [] });
const readStore = (): Store => {
  try { return { ...empty(), ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) }; }
  catch { return empty(); }
};
const writeStore = (s: Store) => {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2), { mode: 0o600 });
};
/** 读、改、写一气呵成。一轮要跑一两分钟，这期间别处（移除、切模型）也在改同一个文件，所以不能拿着旧的一份写回去。 */
const commit = (fn: (s: Store) => void) => { const s = readStore(); fn(s); writeStore(s); return s; };

let running = false;

// ---- Claude 订阅是否可用：隔一阵查一次；一旦调用时被拒，立刻记为不可用 ----
let claude: (ClaudeProbe & { at: number }) | null = null;
let probing: Promise<void> | null = null;
function refreshClaude() {
  probing ??= probeClaude().then((p) => { claude = { ...p, at: Date.now() }; }).finally(() => { probing = null; });
  return probing;
}
async function claudeStatus(): Promise<ClaudeProbe> {
  if (!claude) await refreshClaude();
  else if (Date.now() - claude.at > 10 * 60_000) void refreshClaude();
  return { available: claude!.available, ...(claude!.reason ? { reason: claude!.reason } : {}) };
}

/** 实际使用的通道：选的是 Claude 但它不可用，就落到 Gemini。 */
const effective = (chosen: DraftEngine, c: ClaudeProbe, backup = true): DraftEngine => (chosen === 'claude' && !c.available && backup ? 'gemini' : chosen);

/** 断档的主体：这 7 天报道不少，最近一条（含被关联到的条目）却在一周以前。 */
function staleOf(s: Store, L: Ledger, now = Date.now()): StaleEntity[] {
  const today = Date.parse(isoOf(eastern(now).dateInt));
  const last = new Map<string, string>();
  const note = (id: string, date: string) => { if (date > (last.get(id) ?? '')) last.set(id, date); };
  for (const c of [...L.changes, ...s.drafts.map((d) => d.change)]) { note(c.entity, c.date); for (const r of c.related ?? []) note(r, c.date); }
  return L.entities.flatMap((e) => {
    const reports = s.heard[e.id] ?? 0;
    const d = last.get(e.id) ?? null;
    const days = d ? Math.round((today - Date.parse(d)) / DAY) : null;
    return reports >= STALE_REPORTS && (days === null || days > STALE_DAYS) ? [{ entity: e.id, last: d, days, reports }] : [];
  }).sort((a, b) => (b.days ?? 999) - (a.days ?? 999));
}

/** 没能写进账本的条目不再留在页面上等人看，丢掉之前在本机记一笔：哪一条、为什么。只留最近 50 条。 */
function noteDropped(items: { at: string; title: string; why: string }[]) {
  let prev: unknown[] = [];
  try { prev = JSON.parse(fs.readFileSync(DROPPED_FILE, 'utf8')); } catch { /* 第一次 */ }
  fs.mkdirSync(path.dirname(DROPPED_FILE), { recursive: true });
  fs.writeFileSync(DROPPED_FILE, JSON.stringify([...items, ...prev].slice(0, 50), null, 2), { mode: 0o600 });
}

/**
 * 自动收录：模型写出的条目逐条写进账本。
 * 和账本里某一条确定无疑重复的不写；写不进去的丢掉并记一笔，对应的报道下一次重读时还会再写。
 */
function enterAll(s: Store, now = Date.now()) {
  const problems: { at: string; title: string; why: string }[] = [];
  let entered = 0;
  for (const d of s.drafts) {
    try {
      if (duplicateOf(loadLedger(), d)) { s.gone[d.id] = now; continue; }
      const a = enterDraft(flagged(d));
      s.entered.push({
        draft: d.id, change: a.change.id, ref: a.srcId,
        ...(a.source ? { src: a.srcId } : {}), ...(a.cal ? { cal: a.cal.id } : {}),
        ...(a.rel ? { rel: a.rel } : {}), ...(a.official ? { official: a.official } : {}), ...(a.ipo ? { ipo: a.ipo } : {}),
        at: now, model: d.model,
      });
      entered++;
    } catch (err) {
      problems.push({ at: new Date(now).toISOString(), title: d.change.title, why: String(err instanceof Error ? err.message : err) });
    }
  }
  s.drafts = [];
  s.entered = s.entered.filter((e) => now - e.at < ENTERED_DAYS * DAY);
  for (const [k, at] of Object.entries(s.gone)) if (now - at > 21 * DAY) delete s.gone[k];
  if (problems.length) {
    noteDropped(problems);
    console.error('[curate] 没写进账本：', problems.map((p) => `${p.title}：${p.why}`).join('；'));
  }
  return { entered, dropped: problems.length };
}

/** 给账面用：哪些条目是自动收录、还能移除的。 */
export const enteredIds = () => new Set(readStore().entered.map((e) => e.change));

async function state(): Promise<CurateState> {
  const s = readStore();
  const c = await claudeStatus();
  return {
    engine: effective(s.engine, c, s.backup !== false),
    claude: c,
    gemini: { hasKey: Boolean(readGeminiKey()), model: GEMINI_MODEL },
    connected: liveConnected(),
    running,
    lastRun: s.lastRun,
  };
}

// ---- 取候选报道：逐个主体搜，中间停一下，不并发 ----
async function collect(s: Store, reread = false) {
  const L = loadLedger();
  const now = Date.now();
  const week = now - 7 * DAY;
  // 从上一次成功读完之后看起；第一次从账本里最新一条的那天看起。最短看 3 天，最长看 7 天。
  const latest = L.changes.reduce((m, c) => (c.date > m ? c.date : m), '');
  const base = s.lastRun && !s.lastRun.error ? s.lastRun.at : new Date(`${latest}T00:00:00-05:00`).getTime();
  const since = Math.max(week, Math.min(now - 3 * DAY, Number.isFinite(base) ? base : now));
  const all: Omit<Candidate, 'n'>[] = [];
  const heard: Record<string, number> = {};
  for (const e of L.entities.filter((x) => x.layer !== 'chain' && x.id !== 'ust' && x.id !== 'credit')) {
    const ids = new Set<string>();
    for (const keyword of KEYWORDS[e.id] ?? [e.name]) {
      try {
        for (const it of await searchNews(keyword, 30)) {
          const c = toCandidate(it, e.id);
          if (!c) continue;
          all.push(c);
          if (c.time >= week) ids.add(c.newsId);
        }
        heard[e.id] = ids.size;
      } catch (err) {
        if (!liveConnected()) throw err; // 通道断了就不用继续了；单个关键词搜不到不影响其他
      }
      await new Promise((r) => setTimeout(r, 1200));
    }
  }
  // 断档的主体：把它这 7 天的报道重读一遍，一天最多一次
  const stale = staleOf({ ...s, heard: { ...s.heard, ...heard } }, L, now);
  const restudy = new Set(stale.filter((x) => now - (s.restudied[x.entity] ?? 0) > DAY).map((x) => x.entity));
  // 上一轮没有去向的：这一轮排在最前面再送一次；送满几轮还没有结果的不再送
  const owed = new Set(Object.keys(s.tries).filter((id) => s.tries[id] < MAX_TRIES));
  const skip: Record<string, number> = reread ? {} : { ...s.seen };
  if (!reread) for (const [id, n] of Object.entries(s.tries)) if (n >= MAX_TRIES) skip[id] = 1;
  const pool = all.filter((c) => c.time >= (owed.has(c.newsId) || restudy.has(c.hint) ? week : since));
  for (const c of pool) if (restudy.has(c.hint) && !((s.tries[c.newsId] ?? 0) >= MAX_TRIES)) delete skip[c.newsId];
  return { cands: selectCandidates(pool, skip, week, owed), heard, restudy: [...restudy], stale };
}

/** 读一轮资讯：取报道 → 模型筛选撰写 → 本地校验 → 写进账本。barsFailed 是这一轮前面没取到 K 线的标的数，一并记在结果里。 */
async function readNews(opts: { reread?: boolean; auto?: boolean }, barsFailed = 0) {
  const startedAt = Date.now();
  const s0 = commit((s) => { s.lastAttempt = startedAt; });
  const apply: ((s: Store) => void)[] = [];
  let result: Omit<CurateRun, 'at'>;
  let first: DraftEngine = s0.engine;
  let added: number | undefined; // 真正新写出的条数：移除过的、已经在账本里的不算
  try {
    if (!liveConnected()) throw new Error('实时行情未连接，无法获取资讯');
    const c = await claudeStatus();
    first = effective(s0.engine, c, s0.backup !== false);
    const usable = (e: DraftEngine) => (e === 'claude' ? c.available : Boolean(readGeminiKey()));
    const order = (s0.backup === false ? [first] : [first, first === 'claude' ? 'gemini' : 'claude'] as DraftEngine[]).filter(usable);
    if (!order.length) throw new Error(first === 'gemini' ? '尚未保存 Gemini API 密钥' : 'Claude 订阅不可用');

    const got = await collect(s0, opts.reread);
    const { cands } = got;
    apply.push((s) => { s.heard = { ...s.heard, ...got.heard }; for (const id of got.restudy) s.restudied[id] = startedAt; });
    if (!cands.length) {
      result = { engine: order[0], model: null, candidates: 0, drafted: 0, rejected: 0 };
    } else {
      const L = loadLedger();
      const { system, input } = buildPrompt(L, cands, isoOf(eastern().dateInt), { pending: s0.drafts, stale: got.stale });
      const pendingIds = s0.drafts.map((d) => d.id);
      type Built = ReturnType<typeof buildDrafts> & { engine: DraftEngine; model: string };
      let best: Built | undefined;
      const problems: string[] = [];
      for (const engine of order) {
        try {
          const { output, model } = engine === 'claude' ? await askClaude(system, input) : await askGemini(system, input);
          const built = buildDrafts(output, cands, L, engine, model, Date.now(), pendingIds);
          if (!best || built.open.length < best.open.length) best = { ...built, engine, model };
          if (built.open.length * 2 <= cands.length) break; // 过半报道没有去向，等于没答完：换另一个通道
          problems.push(`${ENGINE_NAME[engine]} 有 ${built.open.length} 篇报道未处理完`);
        } catch (err) {
          if (err instanceof EngineError && err.auth && engine === 'claude') claude = { available: false, reason: '请求被拒绝，订阅可能已到期', at: Date.now() };
          problems.push(`${ENGINE_NAME[engine]}：${String(err instanceof Error ? err.message : err)}`);
        }
      }
      if (!best) throw new Error(problems.join('；'));
      const b = best;
      const now = Date.now();
      apply.push((s) => {
        const inLedger = new Set(loadLedger().changes.map((x) => x.id));
        const have = new Set(s.drafts.map((d) => d.id));
        const fresh = b.drafts.filter((d) => !have.has(d.id) && !s.gone[d.id] && !inLedger.has(`ch-${d.id}`));
        s.drafts.push(...fresh);
        added = fresh.length;
        const entityOf = new Map(b.drafts.map((d) => [d.newsId, d.change.entity]));
        const waiting = new Set(s.drafts.map((d) => d.newsId));
        const booked = new Set(b.drafts.filter((d) => inLedger.has(`ch-${d.id}`)).map((d) => d.newsId));
        const read = new Map(s.read.map((r) => [r.id, r]));
        for (const x of cands) {
          let verdict = b.verdicts.get(x.n) ?? 'open';
          if (verdict === 'keep' && !waiting.has(x.newsId) && booked.has(x.newsId)) verdict = 'logged'; // 重读时又写了一遍已经收录的那条
          if (verdict === 'open') s.tries[x.newsId] = (s.tries[x.newsId] ?? 0) + 1;
          else { s.seen[x.newsId] = now; delete s.tries[x.newsId]; }
          read.set(x.newsId, { id: x.newsId, at: now, entity: entityOf.get(x.newsId) ?? x.hint, title: x.title, pub: x.pub, ...(x.url ? { url: x.url } : {}), date: x.date, verdict });
        }
        s.read = [...read.values()].filter((r) => now - r.at < 7 * DAY).sort((p, q) => q.at - p.at || q.date.localeCompare(p.date));
        const kept = new Set(s.read.map((r) => r.id));
        for (const id of Object.keys(s.tries)) if (!kept.has(id)) delete s.tries[id];
        for (const [id, at] of Object.entries(s.seen)) if (now - at > 21 * DAY) delete s.seen[id];
      });
      result = {
        engine: b.engine, model: b.model, candidates: cands.length, drafted: b.drafts.length, rejected: b.rejected.length,
        ...(b.open.length ? { open: b.open.length } : {}),
        ...(b.engine !== order[0] ? { fallback: true } : {}),
      };
      // 这一轮的明细留一份在本机：每篇报道的去向、哪些被拦下、为什么。
      fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
      fs.writeFileSync(LOG_FILE, JSON.stringify({
        at: new Date(now).toISOString(), engine: b.engine, model: b.model, problems,
        sent: cands.map((x) => ({ n: x.n, hint: x.hint, date: x.date, pub: x.pub, title: x.title, verdict: b.verdicts.get(x.n) ?? 'open' })),
        kept: b.drafts.map((d) => d.change.title), rejected: b.rejected, open: b.open,
      }, null, 2), { mode: 0o600 });
    }
  } catch (err) {
    result = { engine: first, model: null, candidates: 0, drafted: 0, rejected: 0, error: String(err instanceof Error ? err.message : err).slice(0, 300) };
  }
  commit((s) => {
    for (const f of apply) f(s);
    s.lastRun = {
      at: Date.now(), ...(opts.auto ? { auto: true } : {}), ...result,
      ...(added !== undefined ? { drafted: added } : {}), ...(barsFailed ? { barsFailed } : {}),
    };
    // 这一轮写出的条目直接进账本，没有等人确认这一步
    if (!s.lastRun.error) {
      const r = s.drafts.length ? enterAll(s) : { entered: 0, dropped: 0 };
      s.lastRun = { ...s.lastRun, entered: r.entered, ...(r.dropped ? { dropped: r.dropped } : {}) };
    }
  });
}

/**
 * 一轮更新。
 * all（人点了刷新）：报价、日 K、5 分钟线全部重取，再读一轮资讯；资金关系、官员表态、指标、日程随新收录的条目一起更新。
 * 定时那一路：5 分钟线每轮都取，日 K 隔一小时补一次，然后读资讯。
 */
async function run(opts: { reread?: boolean; auto?: boolean; all?: boolean } = {}) {
  if (running) return;
  running = true;
  bumpTick();
  try {
    let barsFailed = 0;
    if (liveConnected()) {
      if (opts.all) await refreshQuotes();
      const bars = await refreshBars(Boolean(opts.all));
      barsFailed = bars.failed.length;
      if (barsFailed) console.error('[curate] K 线没取到：', bars.failed.join('；'));
    }
    await readNews(opts, barsFailed);
  } catch (err) {
    console.error('[curate]', err);
  } finally {
    running = false;
    bumpTick();
  }
}

/** 看板开着就定时读资讯、收录，周末也一样。只读没读过的报道；没有新报道时不调用模型。 */
export function startAuto() {
  const due = () => {
    if (running) return;
    const s = readStore();
    if (!s.auto) return;
    // 上一次没来得及写进账本的（比如中途关了服务）：先写
    if (s.drafts.length) { commit((x) => { enterAll(x); }); bumpTick(); }
    if (!liveConnected()) return;
    if (Date.now() - s.lastAttempt >= (s.lastRun?.error ? AUTO_AFTER_ERROR : AUTO_EVERY)) void run({ auto: true });
  };
  setTimeout(due, 90_000).unref();
  setInterval(due, 60_000).unref();
}

export const curateRoutes = new Hono();

// 这些接口会改本机文件、花模型额度：只接受从本机页面发来的请求。
curateRoutes.use('*', async (c, next) => {
  if (c.req.method !== 'GET') {
    const origin = c.req.header('origin');
    let local = !origin;
    if (origin) { try { local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname); } catch { local = false; } }
    if (!local) return c.json({ error: '仅接受来自本机页面的请求' }, 403);
  }
  await next();
});

curateRoutes.get('/state', async (c) => c.json(await state()));

curateRoutes.post('/engine', async (c) => {
  const { engine } = await c.req.json<{ engine?: string }>().catch(() => ({ engine: undefined }));
  if (engine !== 'claude' && engine !== 'gemini') return c.json({ error: '不支持的模型' }, 400);
  if (engine === 'claude') {
    await refreshClaude(); // 切回 Claude 时当场重查一次
    if (!claude?.available) return c.json({ error: `Claude 订阅不可用：${claude?.reason ?? '原因不明'}` }, 409);
  }
  commit((s) => { s.engine = engine; });
  return c.json(await state());
});

curateRoutes.post('/key', async (c) => {
  const { key } = await c.req.json<{ key?: string }>().catch(() => ({ key: undefined }));
  const k = String(key ?? '').trim();
  if (k.length < 20 || k.length > 200 || /\s/.test(k)) return c.json({ error: 'API 密钥格式不正确' }, 400);
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
  fs.writeFileSync(KEY_FILE, `${k}\n`, { mode: 0o600 });
  fs.chmodSync(KEY_FILE, 0o600);
  return c.json(await state());
});

curateRoutes.delete('/key', async (c) => {
  try { fs.rmSync(KEY_FILE); } catch { /* 本来就没有 */ }
  return c.json(await state());
});

// 定时那一路的开关。页面上没有入口，留给需要临时停掉后台更新的时候用。
curateRoutes.post('/auto', async (c) => {
  const { on } = await c.req.json<{ on?: unknown }>().catch(() => ({ on: undefined }));
  if (typeof on !== 'boolean') return c.json({ error: '缺少参数 on' }, 400);
  commit((s) => { s.auto = on; });
  return c.json({ auto: on });
});

// 备用通道的开关：{"on":false} 之后只用选中的那一个，没答完就等下一轮。
curateRoutes.post('/backup', async (c) => {
  const { on } = await c.req.json<{ on?: unknown }>().catch(() => ({ on: undefined }));
  if (typeof on !== 'boolean') return c.json({ error: '缺少参数 on' }, 400);
  commit((s) => { s.backup = on; });
  return c.json({ backup: on });
});

// ?all=1：全局刷新，报价和 K 线也重取。页面右上角的刷新按钮走这里。
// ?reread=1：连已经读过的报道也重读一遍。改了筛选规则、或想换个模型再看同一批报道时用。
curateRoutes.post('/run', async (c) => {
  if (!running) void run({ reread: c.req.query('reread') === '1', all: c.req.query('all') === '1' });
  await new Promise((r) => setTimeout(r, 50));
  return c.json(await state());
});

/**
 * 只取候选、不调用模型：看一眼这一轮会把哪些报道送出去。
 * ?reread=1 连已经读过的也算上，?full=1 带上正文——对比两个模型时用，不改任何状态。
 */
curateRoutes.get('/preview', async (c) => {
  if (!liveConnected()) return c.json({ error: '实时行情未连接，无法获取资讯' }, 409);
  const { cands, heard, stale } = await collect(readStore(), c.req.query('reread') === '1');
  if (c.req.query('full') === '1') return c.json({ count: cands.length, items: cands });
  return c.json({ count: cands.length, heard, stale, chars: cands.reduce((n, x) => n + x.title.length + x.text.length, 0), items: cands.map((x) => ({ n: x.n, hint: x.hint, date: x.date, session: x.session, pub: x.pub, title: x.title })) });
});

// 移除一条自动收录的条目。移除之后，重读同一篇报道也不会再把它写出来。
curateRoutes.post('/entries/:id/undo', async (c) => {
  const e = readStore().entered.find((x) => x.change === c.req.param('id'));
  if (!e) return c.json({ error: '该条目不是自动收录的，或已超过可移除的期限' }, 404);
  try {
    removeEntry(e);
  } catch (err) {
    return c.json({ error: `移除失败：${String(err instanceof Error ? err.message : err)}` }, 500);
  }
  const now = Date.now();
  commit((s) => {
    s.entered = s.entered.filter((x) => x.change !== e.change);
    s.gone[e.draft] = now;
    // 同一条资金关系后来又被别的条目改过：那一条记着的“改之前的样子”是刚移除的这一版，往前接一格
    const ref = e.ref ?? e.src;
    if (e.rel) for (const x of s.entered) {
      if (x.rel?.id !== e.rel.id || x.rel.prev?.src !== ref) continue;
      if (e.rel.prev) x.rel = { id: x.rel.id, prev: e.rel.prev }; else x.rel = { id: x.rel.id };
    }
  });
  bumpTick();
  return c.json(await state());
});
