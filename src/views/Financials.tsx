// 季度财务与公告：全部来自 SEC 公开接口，每行一个科目，柱子是近五年各季，右边是最新值和一年前。
import type { Fundamentals, Quarter } from '../../shared/types.ts';
import { asOfLabel, bn } from '../lib.ts';

const dayGap = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400_000;
const neg = (s: string) => s.replace('-', '−');
const money = (v: number) => (v < 0 ? `−${bn(-v)}` : bn(v));
const has = (...l: (number | undefined)[]) => l.every((x) => x !== undefined);

interface Line { k: string; title: string; of: (q: Quarter) => number | null; show: (v: number) => string; /** 与一年前比：增速、百分点或绝对值 */ by: 'pct' | 'pp' | 'abs' }
const LINES: Line[] = [
  { k: 'Revenue', title: 'Quarterly revenue', of: (q) => q.rev ?? null, show: money, by: 'pct' },
  { k: 'Gross margin', title: 'Gross profit / revenue', of: (q) => (has(q.gross, q.rev) && q.rev ? (q.gross! / q.rev!) * 100 : null), show: (v) => neg(`${v.toFixed(1)}%`), by: 'pp' },
  { k: 'Operating margin', title: 'Operating income / revenue', of: (q) => (has(q.op, q.rev) && q.rev ? (q.op! / q.rev!) * 100 : null), show: (v) => neg(`${v.toFixed(1)}%`), by: 'pp' },
  { k: 'Operating cash flow', title: 'Net cash from operating activities', of: (q) => q.cfo ?? null, show: money, by: 'abs' },
  { k: 'Capital expenditure', title: 'Cash paid for property and equipment; finance leases excluded', of: (q) => q.capex ?? null, show: money, by: 'pct' },
  { k: 'Free cash flow', title: 'Operating cash flow less capital expenditure', of: (q) => (has(q.cfo, q.capex) ? q.cfo! - q.capex! : null), show: money, by: 'abs' },
  { k: 'Days sales outstanding', title: 'Receivables / quarterly revenue × 91', of: (q) => (has(q.ar, q.rev) && q.rev ? (q.ar! / q.rev!) * 91 : null), show: (v) => `${v.toFixed(0)} days`, by: 'abs' },
  { k: 'Days inventory', title: 'Inventory / quarterly cost of revenue × 91', of: (q) => (has(q.inv, q.rev, q.gross) && q.rev! > q.gross! ? (q.inv! / (q.rev! - q.gross!)) * 91 : null), show: (v) => `${v.toFixed(0)} days`, by: 'abs' },
];

function Bars({ values }: { values: (number | null)[] }) {
  const W = 252;
  const H = 40;
  const hi = Math.max(0, ...values.map((v) => v ?? 0));
  const lo = Math.min(0, ...values.map((v) => v ?? 0));
  const y = (v: number) => ((hi - v) / (hi - lo || 1)) * H;
  const step = W / values.length;
  return (
    <svg className="fin-bars" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      {values.map((v, i) => v !== null && <rect key={i} className={i === values.length - 1 ? 'is-now' : undefined} x={i * step + 1.5} width={step - 3} y={Math.min(y(v), y(0))} height={Math.max(0.8, Math.abs(y(v) - y(0)))} />)}
      <path d={`M0 ${y(0)}H${W}`} />
    </svg>
  );
}

export function Financials({ f }: { f: Fundamentals }) {
  const qs = f.quarters;
  const last = qs[qs.length - 1];
  const ago = qs.find((q) => Math.abs(dayGap(q.end, last.end) - 365) < 14);
  const lines = LINES.map((l) => ({ l, now: l.of(last), then: ago ? l.of(ago) : null, values: qs.map(l.of) })).filter((x) => x.now !== null);
  const change = (l: Line, now: number, then: number | null) => {
    if (then === null) return '—';
    if (l.by === 'pct') return then > 0 ? `${neg(`${now >= then ? '+' : ''}${((now / then - 1) * 100).toFixed(1)}`)}%` : '—';
    if (l.by === 'pp') return `${neg(`${now >= then ? '+' : ''}${(now - then).toFixed(1)}`)} pp`;
    return `${l.show(then)} a year ago`;
  };
  const recent = qs.slice(-6);
  return (
    <>
      <p className="meta">Quarter ended {asOfLabel(last.end)}. Change is year on year.</p>
      <dl className="fin">
        {lines.map(({ l, now, then, values }) => (
          <div key={l.k}>
            <dt title={l.title}>{l.k}</dt>
            <dd className="fin-chart"><Bars values={values} /></dd>
            <dd className="fin-now">{l.show(now!)}</dd>
            <dd className="fin-chg">{change(l, now!, then)}</dd>
          </div>
        ))}
      </dl>
      <details className="ds-sub">
        <summary>Quarterly figures</summary>
        <div className="fin-scroll">
          <table className="fin-table">
            <thead><tr><th scope="col">Quarter ended</th>{recent.map((q) => <th key={q.end} scope="col">{asOfLabel(q.end)}</th>)}</tr></thead>
            <tbody>{lines.map(({ l }) => <tr key={l.k}><th scope="row">{l.k}</th>{recent.map((q) => { const v = l.of(q); return <td key={q.end}>{v === null ? '—' : l.show(v)}</td>; })}</tr>)}</tbody>
          </table>
        </div>
      </details>
    </>
  );
}

export function Filings({ f }: { f: Fundamentals }) {
  return (
    <ul className="fil">
      {f.filings.map((x) => (
        <li key={x.url}><a href={x.url} target="_blank" rel="noreferrer noopener"><time dateTime={x.date}>{asOfLabel(x.date)}</time><b>{x.form}</b><span>{x.what}</span></a></li>
      ))}
    </ul>
  );
}
