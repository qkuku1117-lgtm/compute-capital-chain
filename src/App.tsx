import { Component, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Snapshot } from '../shared/types.ts';
import { RefreshButton, useCurate } from './curate.tsx';
import {
  asOfLabel,
  closeTopLayer,
  hrefFor,
  entityNews,
  intToIso,
  markNewsSeen,
  unseenNewsKinds,
  parseHash,
  shortDate,
  STATIC,
  toggleScheme,
  useLive,
  useLocalTheses,
  useRoute,
  useSchemeSync,
  useSnapshot,
  type NewsKind,
  type ViewId,
} from './lib.ts';
import { Dossier } from './views/Dossier.tsx';
import { Mark } from './deco.tsx';
import { FlowsView } from './views/FlowsView.tsx';
import { LedgerView } from './views/LedgerView.tsx';
import { MapView } from './views/MapView.tsx';
import { RatesView } from './views/RatesView.tsx';
import { ThesisView } from './views/ThesisView.tsx';
import { VerifyView } from './views/VerifyView.tsx';

const VIEWS: { id: ViewId; label: string }[] = [
  { id: 'flows', label: 'Map' },
  { id: 'thesis', label: 'Convictions' },
  { id: 'map', label: 'Overview' },
  { id: 'rates', label: 'Rates' },
  { id: 'ledger', label: 'Events' },
  { id: 'verify', label: 'Calendar' },
];

/** 数据截至哪天收盘。只认收盘，不显示跳动的盘中价。 */
function EodBadge({ snap }: { snap: Snapshot }) {
  const iso = intToIso(snap.meta.asOfDate);
  return <span className="eod" title={`Data as of ${iso} close`}><span className="num">{shortDate(iso)}</span>close</span>;
}

/** 第三层：详情页，从右边滑进来。Esc、点外面、关闭按钮、浏览器后退都走同一条带动画的关闭路径。 */
function DossierSheet({ snap, id, view }: { snap: Snapshot; id: string | null; view: ViewId }) {
  const ref = useRef<HTMLDialogElement>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const [shown, setShown] = useState(id);
  if (id && id !== shown) setShown(id);
  // 打开时先记下哪些小节有没看过的新内容，再标记为已看过
  const [openId, setOpenId] = useState<string | null>(null);
  const [fresh, setFresh] = useState<NewsKind[]>([]);
  if (id !== openId) {
    setOpenId(id);
    if (id) setFresh(unseenNewsKinds(snap, id));
  }

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (!id) { void closeTopLayer(d); return; }
    d.removeAttribute('data-closing');
    if (!d.open) d.showModal();
    markNewsSeen(id, entityNews(snap).get(id) ?? []);
    d.scrollTop = 0;
  }, [id]);

  const clearEntity = () => {
    const cur = parseHash(location.hash);
    if (cur.entity) location.hash = hrefFor(viewRef.current, null, cur.thesis);
  };
  const dismiss = async () => {
    const d = ref.current;
    if (!d) return;
    await closeTopLayer(d);
    if (!d.open) clearEntity();
  };
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const onClose = () => { if (!d.open) clearEntity(); };
    const onCancel = (e: Event) => { e.preventDefault(); void dismissRef.current(); };
    d.addEventListener('close', onClose);
    d.addEventListener('cancel', onCancel);
    const off = () => { d.removeEventListener('close', onClose); d.removeEventListener('cancel', onCancel); };
    if ('closedBy' in HTMLDialogElement.prototype) return off;
    const outside = (e: PointerEvent) => {
      const r = d.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const down = (e: PointerEvent) => { pressedOutside = outside(e); };
    const up = (e: PointerEvent) => { if (pressedOutside && outside(e)) void dismissRef.current(); };
    d.addEventListener('pointerdown', down);
    d.addEventListener('pointerup', up);
    return () => { off(); d.removeEventListener('pointerdown', down); d.removeEventListener('pointerup', up); };
  }, []);

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="dossier-title" {...({ closedby: 'any' } as object)}>
      <div className="sheet-close">
        <button type="button" className="icon-btn" aria-label="Close" onClick={() => void dismiss()}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M1.5 1.5l9 9M10.5 1.5l-9 9" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
        </button>
      </div>
      {shown && <Dossier key={shown} snap={snap} id={shown} view={view} fresh={fresh} />}
    </dialog>
  );
}

/** 一页出错只影响这一页，导航和其他页照常能用。来了新数据再试一次；没出错时只更新内容，不重建页面，悬停和展开的状态都留着 */
class Guard extends Component<{ stamp: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidUpdate(prev: { stamp: string }) { if (this.state.failed && prev.stamp !== this.props.stamp) this.setState({ failed: false }); }
  render() { return this.state.failed ? <p className="empty" role="alert">This page hit an error. The other pages still work.</p> : this.props.children; }
}

export function App() {
  const route = useRoute();
  const { data, error, reload } = useSnapshot();
  const edited = useLocalTheses();
  const snap = useMemo(() => (data && edited ? { ...data, theses: edited } : data), [data, edited]);
  const live = useLive(reload);
  const curate = useCurate(snap?.meta.generatedAt);
  useSchemeSync();
  // 版画换色跟着视图走：写在根元素上，顶栏和版画一起变；在切换过渡截取新画面之前就要生效
  useLayoutEffect(() => {
    document.documentElement.dataset.view = route.view;
    document.querySelector('.nav [aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [route.view]);

  // 顶栏往下滚时收起、往上滚时回来。支持 scroll-state 查询的浏览器由 CSS 完成，这里只给其他浏览器补上。
  useEffect(() => {
    if (CSS.supports('container-type', 'scroll-state')) return;
    const bar = document.querySelector('.bar');
    let lastY = scrollY;
    const onScroll = () => {
      const y = Math.max(0, Math.min(scrollY, document.documentElement.scrollHeight - innerHeight));
      if (y === lastY) return;
      bar?.classList.toggle('is-hidden', y > lastY && y > (bar as HTMLElement).offsetHeight);
      lastY = y;
    };
    addEventListener('scroll', onScroll, { passive: true });
    return () => removeEventListener('scroll', onScroll);
  }, []);

  return (
    <>
      <header className="bar">
        <div className="bar-in">
          <a className="brand" href={hrefFor('flows')} aria-label="Long Shot">
            <Mark size={32} />
            <span className="brand-word">Long Shot</span>
          </a>
          <nav className="nav" aria-label="Views">
            {VIEWS.map((v) => (
              <a key={v.id} href={hrefFor(v.id)} aria-current={route.view === v.id ? 'page' : undefined}>
                {v.label}
              </a>
            ))}
          </nav>
          <div className="bar-end">
            {snap && <EodBadge snap={snap} />}
            <RefreshButton curate={curate} live={live} />
            <button type="button" className="icon-btn theme-toggle" onClick={toggleScheme}>
              <span className="to-dark">
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.6 9.7A6 6 0 0 1 6.3 2.4a6 6 0 1 0 7.3 7.3z" fill="currentColor" /></svg>
                <span className="sr-only">Dark mode</span>
              </span>
              <span className="to-light">
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                  <circle cx="8" cy="8" r="3.2" fill="currentColor" />
                  <path d="M8 1v1.6M8 13.4V15M1 8h1.6M13.4 8H15M3 3l1.2 1.2M11.8 11.8L13 13M3 13l1.2-1.2M11.8 4.2L13 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
                <span className="sr-only">Light mode</span>
              </span>
            </button>
          </div>
        </div>
      </header>

      <div className="shell">
        {live.authUrl && !live.connected && (
          <p className="banner" role="status">
            Closing-price sync needs a one-time read-only moomoo authorization
            <a className="btn btn-small" href={live.authUrl} target="_blank" rel="noreferrer noopener">Authorize ↗</a>
          </p>
        )}
        {live.error && <p className="banner" role="alert">Sync failed: {live.error}</p>}
        {curate.error && <p className="banner" role="alert">{curate.error}</p>}

      </div>
      <main className="shell">
          {!snap && !error && <p className="empty">Loading…</p>}
          {!snap && error && (STATIC
            ? <p className="empty">Could not load data ({error}). Retrying.</p>
            : <p className="empty">Local service unreachable ({error}). The page recovers once it is back.</p>)}
          {snap && (
            <Guard key={route.view} stamp={snap.meta.generatedAt}>
              {route.view === 'map' && <MapView snap={snap} />}
              {route.view === 'flows' && <FlowsView snap={snap} />}
              {route.view === 'thesis' && <ThesisView snap={snap} />}
              {route.view === 'ledger' && <LedgerView snap={snap} />}
              {route.view === 'rates' && <RatesView snap={snap} />}
              {route.view === 'verify' && <VerifyView snap={snap} />}
            </Guard>
          )}
      </main>
      <div className="shell">
        <footer className="foot">
          <details>
            <summary>Methodology</summary>
            <div className="foot-body">
              <p>Convictions: each indicator carries a supporting and an invalidation threshold, both set by judgement. A conviction is Supported when at least two thirds of its indicators have passed the supporting threshold and none has passed the invalidation threshold; Invalidated when the number past the invalidation threshold reaches the stated limit; Inconclusive otherwise. Cycle indicators: unweighted mean of each component’s position between the two reference levels.</p>
              <p>Monthly figures use closing prices adjusted for splits and dividends. The 10-month average is the mean of the last ten month-end closes, the current month included.</p>
              <p>Post-event performance: day 1 = return less β(250D) × benchmark (SOXX for semiconductors, QQQ for cloud and model companies; basis points for Treasuries). One month = cumulative excess return over 20 trading days. Significant = above 1.5× trailing 60-day volatility. Returns are not attributed to a single event. † = concurrent events or a market-wide move.</p>
              {snap && snap.feeds?.length > 0 && (
                <ul className="foot-feeds">
                  {snap.feeds.map((f) => <li key={f.id}><a href={f.url} target="_blank" rel="noreferrer noopener">{f.name}</a><span>{f.covers}</span><span className="num">{f.at ? `Retrieved ${asOfLabel(new Date(f.at).toLocaleDateString('en-CA'))}` : 'Not yet retrieved'}{f.error ? '; last attempt failed' : ''}</span></li>)}
                </ul>
              )}
            </div>
          </details>
          <p className="foot-line">
            <span className="foot-brand">Long Shot</span>
            <span>Not investment advice</span>
            {live.connected && !STATIC && <button type="button" className="link" onClick={live.disconnect}>Disconnect moomoo</button>}
          </p>
        </footer>
      </div>

      {snap && <DossierSheet snap={snap} id={route.entity} view={route.view} />}
    </>
  );
}
