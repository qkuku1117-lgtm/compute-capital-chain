// 内容更新：右上角的刷新按钮和模型选择，以及选用 Gemini 时填密钥的那一行。
// 新动态由模型读资讯后自动收录，页面上不再有等人确认的栏位。只在本机版出现；线上快照版没有这一块。
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CurateState, DraftEngine } from '../shared/types.ts';
import { clock, STATIC } from './lib.ts';

export interface Curate {
  state: CurateState | null;
  error: string | null;
  /** 正在处理的请求：'run' / 'key' / 'engine' */
  busy: string | null;
  /** 手动刷新结束时的一句结果，几秒后自己消失 */
  note: string | null;
  setEngine: (engine: DraftEngine) => void;
  saveKey: (key: string) => Promise<boolean>;
  clearKey: () => void;
  /** 全局刷新：报价、K 线、资讯全部重查一轮 */
  refresh: () => void;
}

async function call(path: string, method = 'GET', body?: unknown): Promise<CurateState> {
  const res = await fetch(`/api/curate${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? `服务返回 ${res.status}`);
  return j as CurateState;
}

/** stamp：数据每重取一次就变一次，这里跟着重取状态。 */
export function useCurate(stamp: string | undefined): Curate {
  const [state, setState] = useState<CurateState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const act = useCallback(async (tag: string, path: string, method: string, body?: unknown) => {
    setBusy(tag);
    setError(null);
    try {
      setState(await call(path, method, body));
      return true;
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
      return false;
    } finally {
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    if (STATIC) return;
    call('/state').then(setState).catch(() => { /* 服务还没起来时，等下一次数据更新再取 */ });
  }, [stamp]);

  // 一轮更新要几十秒到一两分钟：这段时间隔几秒问一次，不依赖推送
  const running = state?.running ?? false;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => { call('/state').then(setState).catch(() => {}); }, 3000);
    return () => clearInterval(t);
  }, [running]);

  // 只有人点的那一次刷新，结束时才说一句结果；后台自己跑的不打扰
  const asked = useRef(false);
  const wasRunning = useRef(false);
  const last = state?.lastRun;
  useEffect(() => {
    if (running) { wasRunning.current = true; return; }
    if (!wasRunning.current) return;
    wasRunning.current = false;
    if (!asked.current) return;
    asked.current = false;
    setNote(!last ? null : last.error ? '更新失败' : last.entered ? `新增 ${last.entered} 条动态` : '已是最新');
    const t = setTimeout(() => setNote(null), 6000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  return {
    state, error, busy, note,
    setEngine: (engine) => { void act('engine', '/engine', 'POST', { engine }); },
    saveKey: (key) => act('key', '/key', 'POST', { key }),
    clearKey: () => { void act('key', '/key', 'DELETE'); },
    refresh: () => { asked.current = true; setNote(null); void act('run', '/run?all=1', 'POST'); },
  };
}

/** 右上角：内容更新用哪个模型。Claude 订阅不可用时那一项是灰的。 */
export function EnginePicker({ curate }: { curate: Curate }) {
  const s = curate.state;
  if (!s) return null;
  return (
    <label className="engine" title={s.claude.available ? undefined : `Claude 订阅不可用：${s.claude.reason ?? '原因不明'}`}>
      <span className="sr-only">内容更新所用模型</span>
      <select value={s.engine} disabled={curate.busy === 'engine' || s.running} onChange={(e) => curate.setEngine(e.target.value as DraftEngine)}>
        <option value="claude" disabled={!s.claude.available}>Claude 订阅</option>
        <option value="gemini">Gemini API</option>
      </select>
    </label>
  );
}

/** 右上角的全局刷新：点一下，报价、日 K、5 分钟线重取，再读一轮资讯并收录新动态；连线、官员表态、指标、日程随新动态更新。后台每 10 分钟也会自己跑一轮。 */
export function RefreshButton({ curate }: { curate: Curate }) {
  const s = curate.state;
  if (!s || !s.connected) return null;
  const last = s.lastRun;
  const failed = !s.running && Boolean(last?.error || last?.barsFailed);
  const tip = s.running ? '正在更新…'
    : last?.error ? `上次更新失败：${last.error}`
    : last?.barsFailed ? `上次更新有 ${last.barsFailed} 项行情未取到`
    : last ? `刷新 · 上次更新 ${clock(last.at).slice(0, 5)}`
    : '刷新';
  return (
    <span className="refresh">
      <span className="refresh-note" role="status">{curate.note}</span>
      <button type="button" className={`icon-btn${s.running ? ' is-busy' : ''}${failed ? ' is-warn' : ''}`} onClick={curate.refresh}
        disabled={s.running || curate.busy === 'run'} aria-label={s.running ? '正在更新' : '刷新'} title={tip}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <path d="M12.4 1.4v3.1H9.3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </span>
  );
}

/** 选了 Gemini 还没有密钥时，页面顶部出现的一行。密钥只存在本机，页面读不回来。 */
export function KeyBanner({ curate }: { curate: Curate }) {
  const [key, setKey] = useState('');
  const s = curate.state;
  if (!s || s.engine !== 'gemini' || s.gemini.hasKey) return null;
  return (
    <form className="banner key-form" onSubmit={(e) => { e.preventDefault(); void curate.saveKey(key).then((ok) => { if (ok) setKey(''); }); }}>
      <label htmlFor="gemini-key">使用 Gemini 更新内容前，请先保存 API 密钥</label>
      <input
        id="gemini-key" type="password" name="gemini-key" value={key} onChange={(e) => setKey(e.target.value)}
        placeholder="Gemini API 密钥" autoComplete="off" spellCheck={false} required
      />
      <button type="submit" className="btn btn-small" disabled={curate.busy === 'key' || !key.trim()}>保存</button>
    </form>
  );
}
