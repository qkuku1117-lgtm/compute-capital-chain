// moomoo 实时通道。
// 本地服务自己作为一个 MCP 客户端连 moomoo：第一次需要你在浏览器里点授权，
// 之后令牌存在本机 .local/moomoo-auth.json（已 gitignore），不进仓库，也不发给任何第三方。
// 连上之后：每隔几秒取一次全部标的的快照 → 更新叠加层 → 通过 SSE 通知页面重取账面。
// 日 K 和 5 分钟线在连上时、收盘时、每一轮内容更新时重取；资讯由 curate.ts 按关键词来取。
// 这里只调用只读的行情和资讯工具，不碰账户和交易。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { MarketPhase } from '../shared/types.ts';
import type { LiveOverlay } from './compute.ts';
import { loadLedger, loadSeries, mergeIntraday, mergeSeries, ROOT, type Bar } from './store.ts';
import { eastern } from './time.ts';

const MCP_URL = new URL(process.env.MOOMOO_MCP_URL ?? 'https://mcp.moomoo.com/mcp');
const API_ORIGIN = `http://127.0.0.1:${process.env.API_PORT ?? 8790}`;
// 授权完成后跳回页面：开发时页面在 5173，自用模式下页面和数据同在 8790。
const WEB_ORIGIN = process.env.WEB_ORIGIN ?? (process.env.NODE_ENV === 'production' ? `http://localhost:${process.env.API_PORT ?? 8790}` : 'http://localhost:5173');
const AUTH_FILE = path.join(ROOT, '.local', 'moomoo-auth.json');
const QUOTE_MS = Number(process.env.LIVE_QUOTE_MS ?? 10_000); // 交易时段的行情间隔
const IDLE_MS = 60_000; // 休市时的间隔
const DAILY_EVERY = 60 * 60_000; // 定时那一路：日 K 距上一次重取满一小时才再取
const INTRADAY_KEEP = 390; // 5 分钟线留最近 5 个交易日
// 只申请"读行情"。moomoo 默认会给包含交易在内的全部权限，这个看板用不到，也不应该拿。
const SCOPE = process.env.MOOMOO_SCOPE ?? 'quote:read';
// 这个服务只允许调用下面三个只读工具；即使将来改代码时写错了名字，也不会碰到账户或下单。
const ALLOWED_TOOLS = new Set(['quote_market_snapshot', 'quote_history_kline', 'news_search']);

// 账本代码 ↔ moomoo 代码
const YIELD_CODES: Record<string, string> = { US5Y: 'US..FVX', US10Y: 'US..TNX', US30Y: 'US..TYX' };
const isYield = (sym: string) => sym in YIELD_CODES;
const moomooCode = (sym: string) => YIELD_CODES[sym] ?? (sym === 'VIX' ? 'US..VIX' : `US.${sym}`);

type Stored = { client?: unknown; tokens?: unknown; verifier?: string; state?: string };
const readStore = (): Stored => { try { return JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')); } catch { return {}; } };
const writeStore = (patch: Stored) => {
  fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
  fs.writeFileSync(AUTH_FILE, JSON.stringify({ ...readStore(), ...patch }, null, 2), { mode: 0o600 });
};

let pendingAuthUrl: string | null = null;
let transport: StreamableHTTPClientTransport | null = null;
let client: Client | null = null;
let lastError: string | null = null;
let lastPersist: { at: string; symbols: number; asOf: number } | null = null;
let tick = 0;
let loopTimer: NodeJS.Timeout | null = null;
let lastPhase: MarketPhase = 'closed';

const overlay: LiveOverlay = { connected: false, phase: 'closed', at: null, quotes: new Map(), bars: new Map() };
export const liveOverlay = () => overlay;

const provider: OAuthClientProvider = {
  get redirectUrl() { return `${API_ORIGIN}/api/live/callback`; },
  get clientMetadata() {
    return {
      client_name: 'Compute Ledger (local)',
      redirect_uris: [`${API_ORIGIN}/api/live/callback`],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  },
  clientInformation: () => readStore().client as never,
  saveClientInformation: (info) => writeStore({ client: info }),
  tokens: () => readStore().tokens as never,
  saveTokens: (tokens) => writeStore({ tokens }),
  redirectToAuthorization: (url) => {
    const narrowed = new URL(url);
    narrowed.searchParams.set('scope', SCOPE);
    pendingAuthUrl = narrowed.toString();
  },
  // moomoo 的授权页要求带 state；回调时再核对一遍，确认回来的就是这一次发起的授权。
  state: () => {
    const state = crypto.randomBytes(16).toString('hex');
    writeStore({ state });
    return state;
  },
  saveCodeVerifier: (verifier) => writeStore({ verifier }),
  codeVerifier: () => readStore().verifier ?? '',
};

// ---- 交易时段（美东时间见 time.ts） ----
function marketPhase(): MarketPhase {
  const { minutes, weekend } = eastern();
  if (weekend) return 'closed';
  if (minutes >= 240 && minutes < 570) return 'pre';
  if (minutes >= 570 && minutes < 960) return 'regular';
  if (minutes >= 960 && minutes < 1200) return 'post';
  return 'overnight';
}

// ---- 调用 moomoo 工具 ----
async function callJson(name: string, args: Record<string, unknown>) {
  if (!ALLOWED_TOOLS.has(name)) throw new Error(`不允许调用 ${name}`);
  const res = await client!.callTool({ name, arguments: args });
  const text = (res.content as { type: string; text?: string }[]).find((p) => p.type === 'text')?.text ?? '';
  return JSON.parse(text);
}

function trackedSymbols() {
  const symbols = new Set<string>(['QQQ', 'SOXX', 'HYG']);
  for (const e of loadLedger().entities) {
    if (e.ticker) symbols.add(e.ticker);
    // IPO 中的代码也一起问：开始交易之前快照是空的，开始交易那一刻报价就自己出现了
    if (e.ipo) symbols.add(e.ipo.ticker);
    for (const r of e.rates ?? []) symbols.add(r);
  }
  return [...symbols];
}

interface Snap {
  code: string; last_price: number; prev_close_price: number; open_price: number; high_price: number; low_price: number; volume: number; update_time: number;
  pre_price?: number; pre_change_rate?: number; after_price?: number; after_change_rate?: number; overnight_price?: number; overnight_change_rate?: number; overnight_change_val?: number; pre_change_val?: number; after_change_val?: number;
}

const round = (x: number, digits: number) => Number(x.toFixed(digits));

/**
 * 盘前、盘后、夜盘的数据是不是这一段的：moomoo 在新的一段开始前，这些字段还停在上一段（相对于更早的收盘算的涨跌）。
 * 只有涨跌额对得上“这一段的价 − 最新收盘价”，才算这一段的。周末没有夜盘，一律不用。
 */
const fresh = (price: number | undefined, val: number | undefined, q: Snap): price is number =>
  Boolean(price && q.last_price && val !== undefined && Math.abs(price - q.last_price - val) <= Math.max(0.01, q.last_price * 0.0005));

function applySnapshot(list: Snap[], phase: MarketPhase) {
  const series = loadSeries();
  const today = eastern().dateInt;
  const byCode = new Map(trackedSymbols().map((s) => [moomooCode(s), s]));
  for (const q of list) {
    const sym = byCode.get(q.code);
    if (!sym || !q.last_price) continue;
    if (isYield(sym)) {
      overlay.quotes.set(sym, { price: round(q.last_price / 10, 3), chg: round((q.last_price - q.prev_close_price) * 10, 1), unit: 'bp', phase, at: q.update_time });
    } else {
      // 上市第一天没有"昨收"
      const regular = { price: q.last_price, chg: q.prev_close_price ? (q.last_price / q.prev_close_price - 1) * 100 : 0 };
      const ext =
        phase === 'pre' && fresh(q.pre_price, q.pre_change_val, q) ? { price: q.pre_price, chg: q.pre_change_rate ?? 0 }
        : phase === 'post' && fresh(q.after_price, q.after_change_val, q) ? { price: q.after_price, chg: q.after_change_rate ?? 0 }
        : phase === 'overnight' && fresh(q.overnight_price, q.overnight_change_val, q) ? { price: q.overnight_price, chg: q.overnight_change_rate ?? 0 }
        : regular; // 周末和夜盘还没开始时：常规时段收盘价
      overlay.quotes.set(sym, { price: ext.price, chg: round(ext.chg, 3), unit: '%', phase, at: q.update_time });
    }
    // 盘中的临时日线：常规时段已经开始、而且快照里的"昨收"对得上账本里最后一根收盘，才接上去。
    const bars = series.get(sym)?.bars;
    const lastBar = bars?.[bars.length - 1];
    const k = isYield(sym) ? 0.1 : 1;
    const started = (phase === 'regular' || phase === 'post') && eastern(q.update_time).dateInt === today;
    if (lastBar && started && today > lastBar[0] && Math.abs(q.prev_close_price * k - lastBar[4]) / lastBar[4] < 0.002) {
      overlay.bars.set(sym, [today, q.open_price * k, q.high_price * k, q.low_price * k, q.last_price * k, q.volume]);
    } else {
      overlay.bars.delete(sym);
    }
  }
}

async function pollQuotes() {
  if (!client) return;
  const phase = marketPhase();
  overlay.phase = phase;
  const symbols = trackedSymbols();
  try {
    const eq = await callJson('quote_market_snapshot', { code_list: symbols.filter((s) => !isYield(s)).map(moomooCode) });
    applySnapshot(eq.data?.snapshot_list ?? [], phase);
    try {
      const ys = await callJson('quote_market_snapshot', { code_list: symbols.filter(isYield).map(moomooCode) });
      applySnapshot(ys.data?.snapshot_list ?? [], phase);
    } catch { /* 收益率指数取不到快照时，只影响利率的实时显示 */ }
    overlay.at = Date.now();
    lastError = null;
    tick++;
    // 常规时段一结束就把正式日线落盘，盘中的临时数字随之被替换。
    // 不只认“常规 → 盘后”：电脑睡过了收盘那一刻，醒来时已经是别的时段，也要补上。
    if (lastPhase === 'regular' && phase !== 'regular') void persistDaily();
    lastPhase = phase;
  } catch (err) {
    lastError = String(err);
    if (err instanceof UnauthorizedError) { client = null; overlay.connected = false; stopLoops(); }
  }
}

// ---- 资讯：按关键词搜，从返回里找出那一列条目 ----
function pickList(node: unknown): Record<string, unknown>[] {
  if (Array.isArray(node)) return node.length && typeof node[0] === 'object' && node[0] && 'title' in (node[0] as object) ? (node as Record<string, unknown>[]) : [];
  if (node && typeof node === 'object') for (const v of Object.values(node)) { const found = pickList(v); if (found.length) return found; }
  return [];
}
// ---- 给内容更新（curate.ts）用的出口 ----
export const liveConnected = () => client !== null;
/** 账本文件被改动之后调用：让页面重取一次。 */
export const bumpTick = () => { tick++; };
/** 按关键词取最新资讯的原始条目：标题、摘要、正文、发布方、时间、链接。 */
export async function searchNews(keyword: string, pageSize: number): Promise<Record<string, unknown>[]> {
  if (!client) throw new Error('实时行情未连接，无法获取资讯');
  return pickList(await callJson('news_search', { keyword, page_size: pageSize, sort_type: 'TIME', lang: 'en' }));
}

function startLoops() {
  stopLoops();
  const loop = async () => {
    await pollQuotes();
    if (client) loopTimer = setTimeout(loop, overlay.phase === 'closed' || overlay.phase === 'overnight' ? IDLE_MS : QUOTE_MS);
  };
  void loop();
}
function stopLoops() {
  if (loopTimer) clearTimeout(loopTimer);
  loopTimer = null;
}

async function connect(): Promise<'connected' | 'needs-auth'> {
  transport = new StreamableHTTPClientTransport(MCP_URL, { authProvider: provider });
  const c = new Client({ name: 'compute-ledger', version: '0.1.0' });
  try {
    await c.connect(transport);
    client = c;
    overlay.connected = true;
    lastError = null;
    startLoops();
    void refreshBars(true); // 补上离线期间缺的日线和 5 分钟线
    return 'connected';
  } catch (err) {
    client = null;
    overlay.connected = false;
    if (err instanceof UnauthorizedError && pendingAuthUrl) return 'needs-auth';
    lastError = String(err);
    throw err;
  }
}

/** 拉最近 40 根正式日线合并进 data/series；本地还没有或很短的新标的，第一次拉满一年。逐个标的拉，中间停一下，不并发。 */
let persisting: ReturnType<typeof pullDaily> | null = null;
function persistDaily() {
  persisting ??= pullDaily().finally(() => { persisting = null; });
  return persisting;
}
async function pullDaily() {
  if (!client) return null;
  const end = new Date().toISOString().slice(0, 10);
  const failed: string[] = [];
  let asOf = 0;
  const symbols = trackedSymbols();
  const local = loadSeries();
  // 还没收盘时，接口返回的"今天"这一根是没走完的，不能当正式日线落盘；盘中的数字由临时日线那一路负责。
  const phase = marketPhase();
  const today = eastern().dateInt;
  const unfinished = (date: number) => (phase === 'pre' || phase === 'regular') && date >= today;
  for (const sym of symbols) {
    try {
      const j = await callJson('quote_history_kline', { symbol: moomooCode(sym), end, num: (local.get(sym)?.bars.length ?? 0) < 60 ? 370 : 40 });
      const all = (j.data?.kline_list ?? []) as { date: number; open: number; high: number; low: number; close: number; volume: number; name: string; sc_name: string }[];
      const list = all.filter((b) => !unfinished(b.date));
      const k = isYield(sym) ? 0.1 : 1;
      const r = (x: number) => Math.round(x * k * 10000) / 10000;
      if (list.length) {
        mergeSeries(sym, list[0].name, list[0].sc_name, isYield(sym) ? 'yield' : 'price', list.map((b) => [b.date, r(b.open), r(b.high), r(b.low), r(b.close), b.volume] as Bar));
        asOf = Math.max(asOf, list[list.length - 1].date);
      }
    } catch (err) {
      failed.push(`${sym}: ${String(err).slice(0, 80)}`);
    }
    await new Promise((res) => setTimeout(res, 400));
  }
  lastPersist = { at: new Date().toISOString(), symbols: symbols.length - failed.length, asOf };
  tick++;
  return { ...lastPersist, failed };
}

/** 重取三条美债收益率的 5 分钟线，合并进 data/intraday。返回没取到的那几条。 */
async function persistIntraday() {
  const failed: string[] = [];
  if (!client) return failed;
  const end = new Date().toISOString().slice(0, 10);
  for (const sym of Object.keys(YIELD_CODES)) {
    try {
      const j = await callJson('quote_history_kline', { symbol: moomooCode(sym), end, ktype: 6, num: 370 });
      const list = (j.data?.kline_list ?? []) as { time_key: number | string; close: number; name: string; sc_name: string }[];
      const rows = list.flatMap((b): [number, number][] => {
        const t = Number(b.time_key);
        return Number.isFinite(t) && t > 0 && b.close ? [[t < 1e12 ? t * 1000 : t, Math.round(b.close * 0.1 * 10000) / 10000]] : [];
      });
      if (rows.length) mergeIntraday(sym, list[0].name, list[0].sc_name, rows, INTRADAY_KEEP);
      else failed.push(`${sym} 5 分钟线：没有数据`);
    } catch (err) {
      failed.push(`${sym} 5 分钟线：${String(err).slice(0, 80)}`);
    }
    await new Promise((res) => setTimeout(res, 400));
  }
  tick++;
  return failed;
}

/** 立刻重取一次全部报价，不等下一个间隔。 */
export const refreshQuotes = () => pollQuotes();
/** 重取 K 线。all：日 K 和 5 分钟线都取；否则 5 分钟线照取，日 K 距上一次满一小时才取。 */
export async function refreshBars(all: boolean) {
  const failed: string[] = [];
  if (!client) return { failed };
  if (all || !lastPersist || Date.now() - Date.parse(lastPersist.at) > DAILY_EVERY) failed.push(...((await persistDaily())?.failed ?? []));
  failed.push(...(await persistIntraday()));
  return { failed };
}

export const liveStatus = () => ({
  connected: client !== null,
  hasTokens: Boolean(readStore().tokens),
  phase: overlay.phase,
  at: overlay.at,
  quoteIntervalMs: QUOTE_MS,
  lastPersist,
  error: lastError,
});

export const liveRoutes = new Hono();

liveRoutes.get('/status', (c) => c.json(liveStatus()));

liveRoutes.post('/connect', async (c) => {
  try {
    const state = await connect();
    return c.json(state === 'connected' ? { connected: true } : { connected: false, authUrl: pendingAuthUrl });
  } catch (err) {
    return c.json({ connected: false, error: String(err) }, 502);
  }
});

// moomoo 授权完成后，浏览器会带着 code 回到这里。
liveRoutes.get('/callback', async (c) => {
  const code = c.req.query('code');
  if (!code) return c.text(`授权未完成：${c.req.query('error_description') ?? c.req.query('error') ?? '缺少授权码'}`, 400);
  const expected = readStore().state;
  if (!expected || c.req.query('state') !== expected) return c.text('授权回调与本次请求不匹配，请回到看板重新点击“开启实时”。', 400);
  try {
    if (!transport) transport = new StreamableHTTPClientTransport(MCP_URL, { authProvider: provider });
    await transport.finishAuth(code);
    pendingAuthUrl = null;
    await connect();
    return c.redirect(`${WEB_ORIGIN}/#/map`);
  } catch (err) {
    lastError = String(err);
    return c.text(`授权未完成：${String(err)}`, 502);
  }
});

// 页面订阅这个流；每次叠加层有更新就发一个 tick，页面收到后重取账面。
liveRoutes.get('/stream', (c) => streamSSE(c, async (stream) => {
  let alive = true;
  stream.onAbort(() => { alive = false; });
  let seen = -1;
  while (alive) {
    if (tick !== seen) {
      seen = tick;
      await stream.writeSSE({ event: 'tick', data: JSON.stringify({ tick, at: overlay.at, phase: overlay.phase, connected: overlay.connected }) });
    } else {
      await stream.writeSSE({ event: 'ping', data: '' });
    }
    await stream.sleep(1000);
  }
}));

liveRoutes.post('/persist', async (c) => {
  if (!client) return c.json({ error: 'not-connected' }, 409);
  return c.json({ ...(await persistDaily()), intraday: await persistIntraday() });
});

liveRoutes.post('/disconnect', async (c) => {
  stopLoops();
  try { await client?.close(); } catch { /* 已断开 */ }
  client = null;
  transport = null;
  overlay.connected = false;
  overlay.quotes.clear();
  overlay.bars.clear();
  try { fs.rmSync(AUTH_FILE); } catch { /* 本来就没有 */ }
  tick++;
  return c.json({ connected: false });
});

// 本机已经授权过的话，服务一启动就自动连上。
if (readStore().tokens) connect().catch(() => { /* 令牌失效时等用户重新点连接 */ });
