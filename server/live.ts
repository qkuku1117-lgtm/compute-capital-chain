// EOD 收盘数据同步通道（经 moomoo MCP 只读工具拉取正式收盘日 K 与资讯）。
// 设计原则：彻底剥离日内跳动报价和 5 分钟线轮询，只在收盘后低频同步正式日线；
// 仍保留 /api/live/* 路由与 curate.ts 所需的导出函数，确保旧脚本与前端优雅降级。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { auth, UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { MarketPhase } from '../shared/types.ts';
import type { LiveOverlay } from './compute.ts';
import { loadLedger, loadMonthly, loadSeries, mergeSeries, ROOT, saveMonthly, type Bar, type MonthBar } from './store.ts';
import { refreshFilings } from './filings.ts';
import { refreshOfficial } from './official.ts';
import { eastern, isoOf } from './time.ts';
import { isSession, MARKET } from '../shared/market.ts';

const MCP_URL = new URL(process.env.MOOMOO_MCP_URL ?? 'https://mcp.moomoo.com/mcp');
const API_ORIGIN = `http://127.0.0.1:${process.env.API_PORT ?? 8790}`;
const WEB_ORIGIN = process.env.WEB_ORIGIN ?? (process.env.NODE_ENV === 'production' ? `http://localhost:${process.env.API_PORT ?? 8790}` : 'http://localhost:5173');
const AUTH_FILE = path.join(ROOT, '.local', 'moomoo-auth.json');
const EOD_CHECK_MS = Number(process.env.EOD_CHECK_MS ?? 30 * 60_000); // 低频 EOD 检查间隔（30 分钟）
const DAILY_EVERY = 60 * 60_000; // 距上一次正式日线同步满一小时才允许自动重取
const SCOPE = process.env.MOOMOO_SCOPE ?? 'quote:read';
// 只允许只读工具：历史正式日线、资讯搜索（以及握手校验用的一次快照）。
const ALLOWED_TOOLS = new Set(['quote_market_snapshot', 'quote_history_kline', 'news_search']);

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
let eodTimer: NodeJS.Timeout | null = null;
let lastPhase: MarketPhase = 'closed';

// 纯 EOD 叠加层：quotes 和 bars 始终为空，不向前端推送盘中价格。
const overlay: LiveOverlay = { connected: false, phase: 'closed', at: null, quotes: new Map(), bars: new Map() };
export const liveOverlay = () => overlay;

const provider: OAuthClientProvider = {
  get redirectUrl() { return `${API_ORIGIN}/api/live/callback`; },
  get clientMetadata() {
    return {
      client_name: 'Compute Ledger (local EOD)',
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
  state: () => {
    const state = crypto.randomBytes(16).toString('hex');
    writeStore({ state });
    return state;
  },
  saveCodeVerifier: (verifier) => writeStore({ verifier }),
  codeVerifier: () => readStore().verifier ?? '',
  invalidateCredentials: (scope) => {
    if (scope === 'all') writeStore({ client: undefined, tokens: undefined, verifier: undefined });
    else if (scope === 'tokens') writeStore({ tokens: undefined });
    else if (scope === 'verifier') writeStore({ verifier: undefined });
  },
};

const isAuthError = (err: unknown) => err instanceof UnauthorizedError || (err instanceof StreamableHTTPError && err.code === 401);

async function restartAuth(): Promise<boolean> {
  writeStore({ tokens: undefined });
  pendingAuthUrl = null;
  const result = await auth(provider, { serverUrl: MCP_URL, scope: SCOPE });
  return result === 'REDIRECT' && pendingAuthUrl !== null;
}

function marketPhase(): MarketPhase {
  const { minutes, dateInt } = eastern();
  if (!isSession(isoOf(dateInt))) return 'closed'; // 周末和假日
  if (minutes >= 240 && minutes < 570) return 'pre';
  if (minutes >= 570 && minutes < 960) return 'regular';
  if (minutes >= 960 && minutes < 1200) return 'post';
  return 'overnight';
}

let renewing: Promise<void> | null = null;
function renewSession() {
  renewing ??= (async () => {
    transport = new StreamableHTTPClientTransport(MCP_URL, { authProvider: provider });
    const c = new Client({ name: 'compute-ledger-eod', version: '0.2.0' });
    await c.connect(transport);
    client = c;
  })().finally(() => { renewing = null; });
  return renewing;
}

async function callJson(name: string, args: Record<string, unknown>) {
  if (!ALLOWED_TOOLS.has(name)) throw new Error(`不允许调用 ${name}`);
  if (!client) throw new Error('行情通道未连接');
  let res;
  try {
    res = await client.callTool({ name, arguments: args });
  } catch (err) {
    // 服务端会回收闲置会话：换一个新会话再试一次，令牌不变
    if (!/session/i.test(String(err)) || isAuthError(err)) throw err;
    await renewSession();
    res = await client.callTool({ name, arguments: args });
  }
  const text = (res.content as { type: string; text?: string }[]).find((p) => p.type === 'text')?.text ?? '';
  return JSON.parse(text);
}

function trackedSymbols() {
  const symbols = new Set<string>(['HYG', ...MARKET.map((m) => m.symbol)]);
  for (const e of loadLedger().entities) {
    if (e.ticker) symbols.add(e.ticker);
    if (e.ipo) symbols.add(e.ipo.ticker);
    for (const r of [...(e.rates ?? []), ...(e.proxies ?? [])]) symbols.add(r);
  }
  return [...symbols];
}

function pickList(node: unknown): Record<string, unknown>[] {
  if (Array.isArray(node)) return node.length && typeof node[0] === 'object' && node[0] && 'title' in (node[0] as object) ? (node as Record<string, unknown>[]) : [];
  if (node && typeof node === 'object') for (const v of Object.values(node)) { const found = pickList(v); if (found.length) return found; }
  return [];
}

// ---- 给内容更新（curate.ts）与路由用的出口 ----
export const liveConnected = () => client !== null;
/** 账本文件或收盘日线被改动之后调用：让页面重取一次静态快照。 */
export const bumpTick = () => { tick++; };

export async function searchNews(keyword: string, pageSize: number, sort: 'TIME' | 'PV' = 'TIME'): Promise<Record<string, unknown>[]> {
  if (!client) throw new Error('EOD 数据通道未连接，无法获取资讯');
  return pickList(await callJson('news_search', { keyword, page_size: pageSize, sort_type: sort, lang: 'en' }));
}

function startEodLoop() {
  stopEodLoop();
  const check = async () => {
    if (!client) return;
    const phase = marketPhase();
    overlay.phase = phase;
    // 仅当常规时段结束、或距上次同步已超过 6 小时且不在盘中时，低频补齐正式收盘日线。
    const stale = !lastPersist || Date.now() - Date.parse(lastPersist.at) > 6 * DAILY_EVERY;
    if ((lastPhase === 'regular' && phase !== 'regular') || (stale && phase !== 'regular')) {
      try {
        await persistDaily();
      } catch (err) {
        lastError = String(err);
        if (isAuthError(err)) { client = null; overlay.connected = false; stopEodLoop(); return; }
      }
    }
    lastPhase = phase;
    if (client) eodTimer = setTimeout(check, EOD_CHECK_MS);
  };
  eodTimer = setTimeout(check, EOD_CHECK_MS);
}

function stopEodLoop() {
  if (eodTimer) clearTimeout(eodTimer);
  eodTimer = null;
}

async function connect(): Promise<'connected' | 'needs-auth'> {
  transport = new StreamableHTTPClientTransport(MCP_URL, { authProvider: provider });
  const c = new Client({ name: 'compute-ledger-eod', version: '0.2.0' });
  try {
    await c.connect(transport);
    try {
      await c.callTool({ name: 'quote_market_snapshot', arguments: { code_list: ['US.QQQ'] } });
    } catch (err) {
      if (isAuthError(err)) {
        await c.close().catch(() => {});
        transport = null;
        if (await restartAuth()) return 'needs-auth';
        throw err;
      }
    }
    client = c;
    overlay.connected = true;
    overlay.phase = marketPhase();
    lastPhase = overlay.phase;
    lastError = null;
    startEodLoop();
    void refreshBars(false); // 连上后按需补齐缺失的正式收盘日线
    return 'connected';
  } catch (err) {
    client = null;
    overlay.connected = false;
    if (isAuthError(err) && pendingAuthUrl) return 'needs-auth';
    lastError = String(err);
    throw err;
  }
}

/** 拉取正式收盘日线合并进 data/series；未收盘当日的未完成 K 线一律过滤掉。 */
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
      if (isAuthError(err)) throw err;
      failed.push(`${sym}: ${String(err).slice(0, 80)}`);
    }
    await new Promise((res) => setTimeout(res, 400));
  }
  await pullMonthly(symbols, failed);
  const nowIso = new Date().toISOString();
  lastPersist = { at: nowIso, symbols: symbols.length - failed.length, asOf };
  overlay.at = Date.now();
  overlay.phase = marketPhase();
  lastError = failed.length ? `${failed.length} of ${symbols.length} symbols failed: ${failed[0]}` : null;
  tick++;
  return { ...lastPersist, failed };
}

/** 十年月线：每个标的每月只取一次（上个月走完之后）。没有上个月的数据就说明该补了。 */
async function pullMonthly(symbols: string[], failed: string[]) {
  const have = loadMonthly();
  const nowMonth = Math.floor(eastern().dateInt / 100);
  const prevMonth = nowMonth % 100 === 1 ? nowMonth - 89 : nowMonth - 1;
  const daily = loadSeries();
  for (const sym of symbols) {
    if ((have.get(sym)?.at(-1)?.[0] ?? 0) >= prevMonth) continue;
    // 本月才上市的还没有走完的月份
    if (Math.floor((daily.get(sym)?.bars[0]?.[0] ?? 0) / 100) >= nowMonth) continue;
    try {
      const j = await callJson('quote_history_kline', { symbol: moomooCode(sym), end: new Date().toISOString().slice(0, 10), num: 121, ktype: 4 });
      const k = isYield(sym) ? 0.1 : 1;
      const r = (x: number) => Math.round(x * k * 10000) / 10000;
      const bars = ((j.data?.kline_list ?? []) as { date: number; open: number; high: number; low: number; close: number }[])
        .map((b) => [Math.floor(b.date / 100), r(b.open), r(b.high), r(b.low), r(b.close)] as MonthBar)
        .filter((b) => b[0] < nowMonth && b[4] > 0);
      if (bars.length) saveMonthly(sym, bars);
    } catch (err) {
      if (isAuthError(err)) throw err;
      failed.push(`${sym} monthly: ${String(err).slice(0, 80)}`);
    }
    await new Promise((res) => setTimeout(res, 400));
  }
}

/** 兼容 curate.ts：EOD 模式下不再拉盘中跳动报价，只刷新交易时段状态。 */
export async function refreshQuotes() {
  overlay.phase = marketPhase();
}

/** 仅同步正式收盘日线（彻底移除 5 分钟线）。 */
export async function refreshBars(all: boolean) {
  const failed: string[] = (await Promise.all([refreshOfficial(all), refreshFilings(all)])).flat();
  if (!client) return { failed };
  if (all || !lastPersist || Date.now() - Date.parse(lastPersist.at) > DAILY_EVERY) {
    failed.push(...((await persistDaily())?.failed ?? []));
  }
  return { failed };
}

export const liveStatus = () => ({
  mode: 'eod' as const,
  connected: client !== null,
  hasTokens: Boolean(readStore().tokens),
  phase: overlay.phase,
  at: overlay.at,
  quoteIntervalMs: null,
  lastPersist,
  error: lastError,
});

export const liveRoutes = new Hono();

liveRoutes.get('/status', (c) => c.json(liveStatus()));

liveRoutes.post('/connect', async (c) => {
  try {
    const state = await connect();
    return c.json(state === 'connected' ? { connected: true, mode: 'eod' } : { connected: false, mode: 'eod', authUrl: pendingAuthUrl });
  } catch (err) {
    return c.json({ connected: false, mode: 'eod', error: String(err) }, 502);
  }
});

liveRoutes.get('/callback', async (c) => {
  const code = c.req.query('code');
  if (!code) return c.text(`授权未完成：${c.req.query('error_description') ?? c.req.query('error') ?? '缺少授权码'}`, 400);
  const expected = readStore().state;
  if (!expected || c.req.query('state') !== expected) return c.text('授权回调与本次请求不匹配，请回到看板重新发起 EOD 同步授权。', 400);
  try {
    if (!transport) transport = new StreamableHTTPClientTransport(MCP_URL, { authProvider: provider });
    await transport.finishAuth(code);
    pendingAuthUrl = null;
    await connect();
    return c.redirect(`${WEB_ORIGIN}/#/flows`);
  } catch (err) {
    lastError = String(err);
    return c.text(`授权未完成：${String(err)}`, 502);
  }
});

// 低频变更通知流：仅在账本/假设修改或 EOD 收盘日线落盘时推送 tick，不推送盘中跳动。
liveRoutes.get('/stream', (c) => streamSSE(c, async (stream) => {
  let alive = true;
  stream.onAbort(() => { alive = false; });
  let seen = -1;
  let idleLoops = 0;
  while (alive) {
    if (tick !== seen) {
      seen = tick;
      idleLoops = 0;
      await stream.writeSSE({
        event: 'tick',
        data: JSON.stringify({ tick, at: overlay.at, phase: overlay.phase, connected: overlay.connected, mode: 'eod' }),
      });
    } else if (++idleLoops >= 5) {
      idleLoops = 0;
      await stream.writeSSE({ event: 'ping', data: '' });
    }
    await stream.sleep(3000);
  }
}));

liveRoutes.post('/persist', async (c) => {
  if (!client) return c.json({ error: 'not-connected', mode: 'eod' }, 409);
  return c.json({ mode: 'eod', ...(await persistDaily()) });
});

liveRoutes.post('/disconnect', async (c) => {
  stopEodLoop();
  try { await client?.close(); } catch { /* 已断开 */ }
  client = null;
  transport = null;
  overlay.connected = false;
  overlay.quotes.clear();
  overlay.bars.clear();
  try { fs.rmSync(AUTH_FILE); } catch { /* 本来就没有 */ }
  tick++;
  return c.json({ connected: false, mode: 'eod' });
});

// 启动时没连上（断网、刚从睡眠醒来）就每分钟再试；令牌失效会被清掉，那时等用户重新授权
let trying = false;
const tryConnect = async () => {
  if (client || trying || pendingAuthUrl || !readStore().tokens) return;
  trying = true;
  try { await connect(); } catch { /* 下一分钟再试 */ } finally { trying = false; }
};
void tryConnect();
setInterval(() => void tryConnect(), 60_000).unref();
