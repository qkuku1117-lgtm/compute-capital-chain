import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, useLayoutEffect } from 'react';
import { flushSync } from 'react-dom';
import type {
  EchoPattern,
  Ipo,
  Entity,
  Novelty,
  RelationKind,
  Session,
  Snapshot,
  SourceType,
  Thesis,
  ThesisNote,
  Gauge,
  Buys,
} from '../shared/types.ts';

export const clock = (ms: number) => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false });

// ---- 文案 ----
/** 地图节点和公司档案上显示的代码：利率与信用用基准读数，上市公司用股票代码，其余用所在地或 Private */
export const entityCode = (e: Pick<Entity, 'id' | 'ticker' | 'listing' | 'ipo'>) => {
  if (e.id === 'fed') return 'Fed funds';
  if (e.id === 'ust') return 'US10Y';
  if (e.id === 'credit') return 'HYG';
  return e.ticker ?? e.listing ?? e.ipo?.ticker ?? 'Private';
};
export const SOURCE_LABEL: Record<SourceType, string> = {
  filing: 'Filing', media: 'Press', anon: 'Sources', research: 'Research', data: 'Market data', aggregate: 'Roundup', personal: 'Social',
};
export const NOVELTY_LABEL: Record<Novelty, string> = { new: 'New', expected: 'In line', repeat: 'Repeat' };
export const SESSION_LABEL: Record<Session, string> = { pre: 'Pre-market', intra: 'Intraday', post: 'After-hours' };
export const BUYS_LABEL: Record<Buys, string> = {
  models: 'Models & tokens',
  cloud: 'Compute capacity',
  chips: 'Chips & systems',
  fab: 'Foundry & memory',
};

export const KIND_LABEL: Record<RelationKind, string> = { order: 'Order', equity: 'Equity', credit: 'Credit', rate: 'Rate' };

export const ECHO_LABEL: Record<EchoPattern, string> = {
  drift: 'Delayed reaction',
  reverted: 'Reversal',
  confirmed: 'Follow-through',
  muted: 'Within range',
  unfolding: 'Pending',
};

export const ECHO_DESC: Record<EchoPattern, string> = {
  drift: 'Day 1 within the normal range; significant excess move at one or three months',
  reverted: 'Significant day 1 move, reversed within one month',
  confirmed: 'Significant day 1 move, extended in the same direction at one month',
  muted: 'Within the trailing volatility range on day 1 and at one month',
  unfolding: 'Fewer than 20 trading days since the event',
};


// ---- 格式 ----
const MINUS = '−';
export const signed = (x: number, digits = 2) => `${x > 0 ? '+' : x < 0 ? MINUS : ''}${Math.abs(x).toFixed(digits)}`;
export const pct = (x: number, digits = 2) => `${signed(x, digits)}%`;
export const fmtPct = (x: number | null | undefined, digits = 1) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : pct(x, digits));
export const fmtBp = (x: number | null | undefined, digits = 0) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : `${signed(x, digits)}bp`);
export const fmtMonth = (ym: string) => {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  return m ? `${MONTH_EN[Number(m[2]) - 1]} ${m[1]}` : ym;
};
/** 变化一律写成 +57.9bp / −3.5%，不用箭头 */
export const stepText = (s: { dir: number; text: string }) => `${s.dir > 0 ? '+' : s.dir < 0 ? '−' : ''}${s.text}`;
const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTH_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTH_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const parseIso = (iso: string) => new Date(`${iso}T00:00:00`);
export const longDate = (iso: string) => {
  const d = parseIso(iso);
  return `${WEEK[d.getDay()]} ${MONTH_EN[d.getMonth()]} ${d.getDate()}`;
};
export const shortDate = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${MONTH_EN[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}` : iso);
export const intToIso = (d: number) => `${String(d).slice(0, 4)}-${String(d).slice(4, 6)}-${String(d).slice(6, 8)}`;
export const daysBetween = (fromIso: string, toIso: string) => Math.round((parseIso(toIso).getTime() - parseIso(fromIso).getTime()) / 864e5);
export const price = (x: number) => (x >= 1000 ? x.toFixed(0) : x >= 100 ? x.toFixed(1) : x.toFixed(2));
/** 十亿美元 → $40B / $1.2T */
export const bn = (x: number) => (x >= 1000 ? `$${Number((x / 1000).toFixed(2))}T` : `$${Number(x.toFixed(x < 1 ? 2 : 1))}B`);
const trim = (x: number) => String(Number(x.toFixed(x >= 100 ? 0 : x >= 10 ? 1 : 2)));
/** 带单位的数值：$B 自动进到 $T，英文词单位（days、yrs）前留空格，其余直接拼上 */
export const withUnit = (v: number, unit?: string) => {
  const a = Math.abs(v);
  const sign = v < 0 ? MINUS : '';
  if (unit === '$B') return `${sign}${a >= 1000 ? `$${Number((a / 1000).toFixed(2))}T` : `$${trim(a)}B`}`;
  if (unit === 'NT$B') return `${sign}NT$${trim(a)}B`;
  return `${sign}${trim(a)}${unit && /^[a-z]{3,}$/.test(unit) ? `\u00a0${unit}` : unit ?? ''}`;
};
/** 两次读数之间差了多少，只做算术：百分比和基点给差值，其余给百分比，跨过零的给差值。 */
export function stepOf(prev: number, cur: number, unit?: string): { dir: number; text: string } {
  const diff = cur - prev;
  if (diff === 0) return { dir: 0, text: 'flat' };
  const a = Math.abs(diff);
  if (unit === '%') return { dir: diff, text: `${Number(a.toFixed(1))}pp` };
  if (unit === 'bp') return { dir: diff, text: `${Number(a.toFixed(1))}bp` };
  if (prev > 0 && cur > 0) {
    const p = Math.abs(cur / prev - 1) * 100;
    return { dir: diff, text: `${p >= 10 ? p.toFixed(0) : p.toFixed(1)}%` };
  }
  return { dir: diff, text: withUnit(a, unit) };
}
/** 数据原文里括号前面的那一段 */
export const mainText = (t: string) => t.split('（')[0];
/** 记录的时点：今年的不带年份 */
export const asOfLabel = (asOf: string) => {
  const thisYear = String(new Date().getFullYear());
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asOf);
  if (day) return `${shortDate(asOf)}${day[1] === thisYear ? '' : `, ${day[1]}`}`;
  const month = /^(\d{4})-(\d{2})$/.exec(asOf);
  if (month) return month[1] === thisYear ? MONTH_EN[Number(month[2]) - 1] : `${MONTH_EN[Number(month[2]) - 1]} ${month[1]}`;
  const quarter = /^(\d{4})-(Q\d)$/.exec(asOf);
  if (quarter) return quarter[1] === thisYear ? quarter[2] : `${quarter[1]} ${quarter[2]}`;
  return asOf;
};
export const todayIso = () => new Date().toLocaleDateString('sv');
/** 页面上的“今天”：本机版是当天；在线快照停在数据截止日，进度不会走到快照里没有的事。 */
export { isPricedMetric } from '../shared/gauges.ts';
export const boardToday = (snap: Snapshot) => (STATIC ? snap.meta.asOf : todayIso());
/** IPO 走到第几步：日子已到、而且不再是“预计”的才算走过。 */
export const ipoAt = (ipo: Ipo, today: string) => ipo.steps.reduce((n, s, i) => (s.date <= today && !s.expected ? i : n), -1);
const IPO_STAGE: Record<string, string> = { 招股书: 'IPO filed', 路演: 'IPO roadshow', 定价: 'IPO priced', 交易: 'Listed' };
export const ipoStage = (ipo: Ipo, today: string) => {
  const s = ipo.steps[ipoAt(ipo, today)];
  return s ? (IPO_STAGE[s.label] ?? `IPO ${s.label}`) : 'IPO';
};
export const countdown = (iso: string, today = todayIso()) => {
  const d = daysBetween(today, iso);
  return d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : d > 0 ? `in ${d}d` : `${-d}d ago`;
};

// ---- 路由：#/视图?e=主体&t=假设 ----
export type ViewId = 'map' | 'flows' | 'thesis' | 'ledger' | 'rates' | 'verify';
export interface Route { view: ViewId; entity: string | null; thesis: string | null }
const VIEWS: ViewId[] = ['flows', 'thesis', 'map', 'rates', 'ledger', 'verify'];

export function parseHash(hash: string): Route {
  const [pathPart, query = ''] = hash.replace(/^#\/?/, '').split('?');
  const view = (VIEWS as string[]).includes(pathPart) ? (pathPart as ViewId) : 'flows';
  const params = new URLSearchParams(query);
  return { view, entity: params.get('e'), thesis: params.get('t') };
}
export function hrefFor(view: ViewId, entity?: string | null, thesis?: string | null) {
  const qs = new URLSearchParams();
  if (entity) qs.set('e', entity);
  if (thesis) qs.set('t', thesis);
  const tail = qs.toString();
  return `#/${view}${tail ? `?${tail}` : ''}`;
}
export const hrefForThesis = (thesisId: string) => hrefFor('thesis', null, thesisId);

/** 换视图时用 View Transition 过渡，结束后把焦点交给新视图的标题；只开关档案时不做过渡。 */
export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseHash(location.hash));
  useEffect(() => {
    let current = parseHash(location.hash).view;
    const focusHeading = () => document.getElementById('view-heading')?.focus({ preventScroll: true });
    const on = () => {
      const next = parseHash(location.hash);
      const viewChanged = next.view !== current;
      current = next.view;
      if (!viewChanged) { setRoute(next); return; }
      const swap = () => { flushSync(() => setRoute(next)); window.scrollTo(0, 0); };
      if (!document.startViewTransition) {
        swap();
        focusHeading();
        return;
      }
      const transition = document.startViewTransition(swap);
      transition.ready.catch(() => {});
      transition.finished.then(focusHeading, focusHeading);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

// ---- 公司上的新内容标记：近 7 天的动态、资金关系、指标、假设，以及 7 天内要到的日历 ----
export const NEWS_WINDOW_DAYS = 7;
const isDay = (s: string | undefined): s is string => Boolean(s && /^\d{4}-\d{2}-\d{2}$/.test(s));

/** 每家公司在窗口内的新内容，各自带一个稳定的键，用来判断是否已看过。 */
export function entityNews(snap: Snapshot): Map<string, string[]> {
  const today = boardToday(snap);
  const out = new Map<string, string[]>();
  const add = (id: string, key: string) => {
    const list = out.get(id) ?? [];
    if (!list.includes(key)) list.push(key);
    out.set(id, list);
  };
  const recent = (d: string | undefined) => {
    if (!isDay(d)) return false;
    const n = daysBetween(d, today);
    return n >= 0 && n <= NEWS_WINDOW_DAYS;
  };
  for (const c of snap.changes) if (recent(c.date)) for (const id of [c.entity, ...(c.related ?? [])]) add(id, `c:${c.id}`);
  for (const r of snap.relations) if (recent(r.asOf)) { add(r.from, `r:${r.id}@${r.asOf}`); add(r.to, `r:${r.id}@${r.asOf}`); }
  for (const m of snap.metrics) {
    const last = m.history.at(-1);
    if (last && recent(last.asOf)) add(m.entity, `m:${m.id}@${last.asOf}`);
  }
  for (const t of snap.theses ?? []) {
    const d = t.updatedAt?.slice(0, 10);
    if (recent(d)) for (const id of t.entities) add(id, `t:${t.id}@${t.updatedAt}`);
  }
  for (const k of snap.calendar) {
    if (!isDay(k.date)) continue;
    const n = daysBetween(today, k.date);
    if (n >= 0 && n <= NEWS_WINDOW_DAYS) add(k.entity, `k:${k.id}@${k.date}`);
  }
  return out;
}

const SEEN_KEY = 'news-seen-v1';
let seenState: Record<string, string[]> = (() => {
  try { return JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}') as Record<string, string[]>; } catch { return {}; }
})();
const seenListeners = new Set<() => void>();
const emitSeen = () => { for (const cb of seenListeners) cb(); };

export type NewsKind = 'events' | 'flows' | 'metrics' | 'theses' | 'calendar';
const NEWS_PREFIX: Record<string, NewsKind> = { c: 'events', r: 'flows', m: 'metrics', t: 'theses', k: 'calendar' };
/** 这家公司还没看过的新内容，分在哪几个小节 */
export function unseenNewsKinds(snap: Snapshot, id: string): NewsKind[] {
  const seen = seenState[id] ?? [];
  const kinds = new Set<NewsKind>();
  for (const k of entityNews(snap).get(id) ?? []) if (!seen.includes(k)) kinds.add(NEWS_PREFIX[k.split(':')[0]]);
  return [...kinds];
}

/** 打开一家公司的档案，就把它当前的新内容记为已看过。 */
export function markNewsSeen(id: string, keys: string[]) {
  const prev = seenState[id] ?? [];
  if (keys.every((k) => prev.includes(k))) return;
  seenState = { ...seenState, [id]: keys };
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(seenState)); } catch { /* ignore */ }
  emitSeen();
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== SEEN_KEY) return;
    try { seenState = JSON.parse(e.newValue ?? '{}'); } catch { seenState = {}; }
    emitSeen();
  });
}

/** 哪些公司有还没看过的新内容 */
export function useUnseen(snap: Snapshot): Set<string> {
  const seen = useSyncExternalStore(
    (cb) => { seenListeners.add(cb); return () => { seenListeners.delete(cb); }; },
    () => seenState,
    () => seenState,
  );
  return useMemo(() => new Set([...entityNews(snap)].filter(([id, keys]) => keys.some((k) => !seen[id]?.includes(k))).map(([id]) => id)), [snap, seen]);
}

// ---- 数据 ----
/** 云端只读版（npm run build:cloud）：没有本机服务，数据是打包时算好的静态文件，也没有实时通道。 */
export const STATIC = import.meta.env.VITE_STATIC === '1';
const snapshotUrl = STATIC ? '/api/snapshot.json' : '/api/snapshot';

export function useSnapshot() {
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const res = await fetch(snapshotUrl);
      if (!res.ok) throw new Error(`Server returned ${res.status}`);
      setData(await res.json());
      setError(null);
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => { void reload(); }, 3000);
    return () => clearTimeout(t);
  }, [error, reload]);
  return { data, error, reload };
}

// ---- 核心假设（Theses）持久化：本机走 /api/theses，静态模式自动回退 localStorage 覆写层 ----
const THESES_STORAGE_KEY = 'compute-ledger-theses-v1';

export interface ThesisInput {
  id?: string;
  title: string;
  horizon: string;
  statement: string;
  wrong: string;
  gauges: Gauge[];
  breakAt: number;
  entities: string[];
  metrics: string[];
  changes: string[];
  calendar: string[];
  notes?: ThesisNote[];
}

function readLocalTheses(): Thesis[] | null {
  try {
    const raw = localStorage.getItem(THESES_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Thesis[]) : null;
  } catch {
    return null;
  }
}

function writeLocalTheses(list: Thesis[] | null) {
  try {
    if (list === null) localStorage.removeItem(THESES_STORAGE_KEY);
    else localStorage.setItem(THESES_STORAGE_KEY, JSON.stringify(list));
  } catch { /* ignore */ }
}

/** 只读版里在浏览器改过的假设：放在组件外面，各页看到的是同一份 */
let localTheses: Thesis[] | null = STATIC ? readLocalTheses() : null;
const localSubs = new Set<() => void>();
const setLocalOverride = (next: Thesis[] | null) => { localTheses = next; localSubs.forEach((f) => f()); };
const NARROW = '(max-width: 760px)';
/** 手机宽度 */
export const useNarrow = () => useSyncExternalStore(
  (cb) => { const q = matchMedia(NARROW); q.addEventListener('change', cb); return () => q.removeEventListener('change', cb); },
  () => matchMedia(NARROW).matches,
  () => false,
);

export const useLocalTheses = () => useSyncExternalStore((f) => { localSubs.add(f); return () => { localSubs.delete(f); }; }, () => localTheses);

export function useTheses(snap: Snapshot) {
  const localOverride = useLocalTheses();
  const [serverList, setServerList] = useState<Thesis[]>(snap.theses ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setServerList(snap.theses ?? []);
  }, [snap.theses]);

  const theses = STATIC && localOverride !== null ? localOverride : serverList;
  const isLocalOverride = STATIC && localOverride !== null;

  const commitLocal = useCallback((next: Thesis[]) => {
    writeLocalTheses(next);
    setLocalOverride(next);
  }, []);

  const saveThesis = useCallback(async (input: ThesisInput): Promise<Thesis | null> => {
    setError(null);
    if (STATIC) {
      const id = input.id?.trim() || `th-${Date.now().toString(36)}`;
      const existing = localOverride ?? serverList;
      const prev = existing.find((t) => t.id === id);
      const thesis: Thesis = {
        id,
        title: input.title.trim(),
        horizon: input.horizon.trim(),
        statement: input.statement.trim(),
        wrong: input.wrong.trim(),
        gauges: input.gauges,
        breakAt: input.breakAt,
        entities: [...new Set(input.entities)],
        metrics: [...new Set(input.metrics)],
        changes: [...new Set(input.changes)],
        calendar: [...new Set(input.calendar)],
        updatedAt: todayIso(),
        notes: input.notes ?? prev?.notes ?? [],
        ...(prev?.evidence ? { evidence: prev.evidence } : {}),
        ...(prev?.tests ? { tests: prev.tests } : {}),
      };
      const next = prev ? existing.map((t) => (t.id === id ? thesis : t)) : [thesis, ...existing];
      commitLocal(next);
      return thesis;
    }

    setBusy(true);
    try {
      const res = await fetch('/api/theses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? `Save failed (${res.status})`);
      if (Array.isArray(j.theses)) setServerList(j.theses);
      return (j.thesis as Thesis) ?? null;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setBusy(false);
    }
  }, [commitLocal, localOverride, serverList]);

  const addNote = useCallback(async (id: string, text: string, date?: string): Promise<Thesis | null> => {
    const trimmed = text.trim();
    if (!trimmed) { setError('Review note is empty'); return null; }
    setError(null);
    const note: ThesisNote = { date: date?.trim() || todayIso(), text: trimmed };

    if (STATIC) {
      const existing = localOverride ?? serverList;
      let updated: Thesis | null = null;
      const next = existing.map((t) => {
        if (t.id !== id) return t;
        updated = { ...t, updatedAt: todayIso(), notes: [...t.notes, note] };
        return updated;
      });
      if (updated) commitLocal(next);
      return updated;
    }

    setBusy(true);
    try {
      const res = await fetch(`/api/theses/${encodeURIComponent(id)}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(note),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? `Could not add note (${res.status})`);
      if (Array.isArray(j.theses)) setServerList(j.theses);
      return (j.thesis as Thesis) ?? null;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setBusy(false);
    }
  }, [commitLocal, localOverride, serverList]);

  const deleteThesis = useCallback(async (id: string): Promise<boolean> => {
    setError(null);
    if (STATIC) {
      const existing = localOverride ?? serverList;
      commitLocal(existing.filter((t) => t.id !== id));
      return true;
    }

    setBusy(true);
    try {
      const res = await fetch(`/api/theses/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? `Delete failed (${res.status})`);
      if (Array.isArray(j.theses)) setServerList(j.theses);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  }, [commitLocal, localOverride, serverList]);

  const resetLocal = useCallback(() => {
    writeLocalTheses(null);
    setLocalOverride(null);
    setError(null);
  }, []);

  const exportJson = useCallback(() => {
    const blob = new Blob([`${JSON.stringify(theses, null, 2)}\n`], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `theses-${todayIso()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [theses]);

  return {
    theses,
    busy,
    error,
    isLocalOverride,
    clearError: () => setError(null),
    saveThesis,
    addNote,
    deleteThesis,
    resetLocal,
    exportJson,
  };
}

// ---- EOD 低频收盘同步通道（无盘中跳动、无 5 分钟线） ----
export interface LiveState {
  connected: boolean;
  authUrl: string | null;
  busy: boolean;
  error: string | null;
  syncNote: string | null;
  connect: () => void;
  disconnect: () => void;
  syncEod: () => void;
}

/** 订阅服务端的低频变更流：仅在账本/假设写入或 EOD 收盘日线同步落盘时重取快照。 */
export function useLive(reload: () => void): LiveState {
  const [connected, setConnected] = useState(false);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  const flashNote = useCallback((msg: string) => {
    setSyncNote(msg);
    setTimeout(() => { setSyncNote((cur) => (cur === msg ? null : cur)); }, 5000);
  }, []);

  useEffect(() => {
    if (STATIC) {
      const onVisible = () => { if (!document.hidden) reloadRef.current(); };
      document.addEventListener('visibilitychange', onVisible);
      return () => document.removeEventListener('visibilitychange', onVisible);
    }
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let first = true;
    let lastSeen = Date.now();
    const open = () => {
      clearTimeout(retry);
      es?.close();
      lastSeen = Date.now();
      const stream = new EventSource('/api/live/stream');
      es = stream;
      stream.addEventListener('ping', () => { lastSeen = Date.now(); });
      stream.addEventListener('tick', (ev) => {
        lastSeen = Date.now();
        try {
          const msg = JSON.parse((ev as MessageEvent).data);
          setConnected(Boolean(msg.connected));
          if (msg.connected) setAuthUrl(null);
        } catch { /* 忽略坏包 */ }
        if (!first) reloadRef.current();
        first = false;
      });
      stream.addEventListener('error', () => {
        if (stream.readyState !== EventSource.CLOSED) return;
        setConnected(false);
        retry = setTimeout(open, 5000);
      });
    };
    // 切到后台就断开推送：浏览器对同一地址最多开约 6 条连接，标签页开多了会互相卡住。回来时重取一次再接上
    const close = () => { clearTimeout(retry); es?.close(); es = null; };
    const onVisible = () => { if (document.hidden) close(); else { reloadRef.current(); first = true; open(); } };
    document.addEventListener('visibilitychange', onVisible);
    if (!document.hidden) open();
    // 服务端 EOD 流每 15 秒发一次心跳，35 秒无响应才重连
    const watchdog = setInterval(() => { if (!document.hidden && Date.now() - lastSeen > 35_000) open(); }, 15_000);
    return () => { clearInterval(watchdog); document.removeEventListener('visibilitychange', onVisible); close(); };
  }, []);

  const connect = useCallback(() => {
    setBusy(true);
    setError(null);
    fetch('/api/live/connect', { method: 'POST' }).then((r) => r.json()).then((j) => {
      if (j.connected) { setConnected(true); setAuthUrl(null); reloadRef.current(); flashNote('Connected'); }
      else if (j.authUrl) setAuthUrl(j.authUrl);
      else setError(j.error ?? 'Connection failed');
    }).catch((err) => setError(String(err))).finally(() => setBusy(false));
  }, [flashNote]);

  const syncEod = useCallback(() => {
    setBusy(true);
    setError(null);
    const run = async () => {
      if (!connected) {
        const res = await fetch('/api/live/connect', { method: 'POST' });
        const j = await res.json().catch(() => ({}));
        if (j.connected) {
          setConnected(true);
          setAuthUrl(null);
          reloadRef.current();
          flashNote('Synced');
        } else if (j.authUrl) {
          setAuthUrl(j.authUrl);
        } else {
          setError(j.error ?? 'Sync failed');
        }
        return;
      }
      const res = await fetch('/api/live/persist', { method: 'POST' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? `Sync failed (${res.status})`);
      reloadRef.current();
      const failedCount = Array.isArray(j.failed) ? j.failed.length : 0;
      flashNote(failedCount > 0 ? `Synced (${failedCount} skipped)` : 'Synced');
    };
    run().catch((err) => setError(err instanceof Error ? err.message : String(err))).finally(() => setBusy(false));
  }, [connected, flashNote]);

  const disconnect = useCallback(() => {
    fetch('/api/live/disconnect', { method: 'POST' }).then(() => { setConnected(false); reloadRef.current(); }).catch(() => {});
  }, []);

  return { connected, authUrl, busy, error, syncNote, connect, disconnect, syncEod };
}

// ---- 量宽度：图按容器的实际像素画，字号不跟着缩放 ----
export function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // 首帧就按真实宽度画，不先按默认宽度闪一下
    const cs = getComputedStyle(el);
    const w = Math.round(el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
    if (w > 0) setWidth(w);
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

// ---- 关掉档案抽屉：能用 CSS 做退场动画的浏览器直接关；不能的先打标记、等动画播完再关 ----
let displayTransition: boolean | undefined;
function canTransitionDisplay() {
  if (displayTransition !== undefined) return displayTransition;
  if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) return false;
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  void getComputedStyle(probe).display;
  probe.style.display = 'none';
  displayTransition = getComputedStyle(probe).display === 'block';
  probe.remove();
  return displayTransition;
}
const supportsTopLayerExit = () => Boolean(window.CSS?.supports?.('overlay', 'auto')) && canTransitionDisplay();

export async function closeTopLayer(el: HTMLDialogElement) {
  if (!el.open) return;
  if (!supportsTopLayerExit()) {
    el.setAttribute('data-closing', '');
    const animations = el.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 2000)),
      ]);
    }
    if (!el.hasAttribute('data-closing')) return;
    el.removeAttribute('data-closing');
  }
  el.close();
}

// ---- 明暗切换：只存"和系统不一样"的那一次选择 ----
export function toggleScheme() {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (!meta) return;
  const system = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  const rendered = meta.content === 'light' || meta.content === 'dark' ? meta.content : system;
  const target = rendered === 'dark' ? 'light' : 'dark';
  try {
    if (target !== system) localStorage.setItem('color-scheme', target);
    else localStorage.removeItem('color-scheme');
  } catch { /* 存不了也照样切换 */ }
  meta.content = target !== system ? target : 'light dark';
}

export function useSchemeSync() {
  useEffect(() => {
    const on = (e: StorageEvent) => {
      if (e.key !== 'color-scheme') return;
      const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
      if (meta) meta.content = e.newValue ?? 'light dark';
    };
    window.addEventListener('storage', on);
    return () => window.removeEventListener('storage', on);
  }, []);
}

