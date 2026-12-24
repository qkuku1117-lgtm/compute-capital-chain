// 内容更新：右上角的刷新按钮，后台固定由本机 Antigravity 的 Neon 模型读资讯并自动收录。
// 新动态由模型读资讯后自动收录，页面上不再有等人确认或切模型的栏位。只在本机版出现；线上快照版没有这一块。
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CurateState } from '../shared/types.ts';
import { clock, STATIC, type LiveState } from './lib.ts';

export interface Curate {
  state: CurateState | null;
  error: string | null;
  /** 正在处理的请求：'run' */
  busy: string | null;
  /** 手动刷新结束时的一句结果，几秒后自己消失 */
  note: string | null;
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
  if (!res.ok) throw new Error(j.error ?? `Server returned ${res.status}`);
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
    setNote(!last ? null : last.error ? 'Update failed' : last.entered ? `${last.entered} new` : 'Up to date');
    const t = setTimeout(() => setNote(null), 6000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  return {
    state, error, busy, note,
    refresh: () => { asked.current = true; setNote(null); void act('run', '/run?all=1', 'POST'); },
  };
}

/** 右上角的全局刷新：收盘价、月线和资讯一起重查，资讯读完自动收录。后台每 10 分钟也会自己跑一轮。 */
export function RefreshButton({ curate, live }: { curate: Curate; live: LiveState }) {
  if (STATIC) return null;
  const s = curate.state;
  const last = s?.lastRun;
  const running = Boolean(s?.running) || curate.busy === 'run' || live.busy;
  const failed = !running && Boolean(last?.error || last?.barsFailed);
  const tip = running ? 'Updating…'
    : last?.error ? `Last update failed: ${last.error}`
    : last?.barsFailed ? `Last update missed ${last.barsFailed} price series`
    : last ? `Refresh · last ${clock(last.at).slice(0, 5)}`
    : 'Refresh';
  // 行情没连上时先连行情（需要的话会给出授权链接）；连着时一轮刷新里已经包含收盘价
  const refresh = () => { if (!live.connected) live.connect(); if (s?.connected) curate.refresh(); else if (live.connected) live.syncEod(); };
  return (
    <span className="refresh">
      <span className="refresh-note" role="status">{curate.note ?? live.syncNote}</span>
      <button type="button" className={`icon-btn${running ? ' is-busy' : ''}${failed ? ' is-warn' : ''}`} onClick={refresh}
        disabled={running} aria-label={running ? 'Updating' : 'Refresh'} title={tip}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" fill="none" stroke="currentColor" strokeWidth="1.3" />
          <path d="M12.4 1.4v3.1H9.3" fill="none" stroke="currentColor" strokeWidth="1.3" />
        </svg>
      </button>
    </span>
  );
}
