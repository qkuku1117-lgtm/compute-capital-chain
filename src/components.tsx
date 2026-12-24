// 反复出现的小部件。原则：折叠时只给事实标题、迷你走势与回响形态；展开后呈现 T+0 vs T+20 vs T+60 完整对照。
import { useState } from 'react';
import type {
  CalendarItem,
  ChangeView,
  EntityView,
  Metric,
  Reaction,
  Relation,
  Snapshot,
  Source,
  Thesis,
} from '../shared/types.ts';
import {
  bn,
  boardToday,
  countdown,
  hrefFor,
  hrefForThesis,
  KIND_LABEL,
  longDate,
  mainText,
  NOVELTY_LABEL,
  SESSION_LABEL,
  shortDate,
  signed,
  SOURCE_LABEL,
  STATIC,
  withUnit,
  type ViewId,
} from './lib.ts';
import { monthPrior } from '../shared/gauges.ts';
import {
  chartable,
  EchoBadge,
  EchoTrack,
  HistoryBars,
  MiniBars,
  numericPoints,
  StepChip,
} from './viz.tsx';

export { Delta, EchoBadge, EchoTrack } from './viz.tsx';

/** 来源：哪一类 + 谁发的。只标注，不评价。 */
export function SourceChip({ source }: { source: Source | undefined }) {
  if (!source) return null;
  return (
    <span className="src">
      <span className={`tag${source.type === 'filing' ? ' tag-solid' : ''}`}>{SOURCE_LABEL[source.type]}</span>
      {source.url
        ? <a href={source.url} target="_blank" rel="noreferrer noopener">{source.pub}</a>
        : <span>{source.pub}</span>}
      {source.via && <span className="muted">via {source.via}</span>}
    </span>
  );
}

/** 现值在前，前值在后、淡一档。不写成箭头。 */
export function Diff({ from, to }: { from?: string; to?: string }) {
  if (!from && !to) return null;
  return (
    <span className="diff">
      {to && <span className="diff-to">{to}</span>}
      {from && <span className="diff-from" title="Previous"><span className="sr-only">Previous: </span>{from}</span>}
    </span>
  );
}

function primaryReactionOf(change: ChangeView): Reaction | null {
  if (!change.reactions.length || change.noReaction) return null;
  const done = change.reactions.filter((r) => r.level !== 'pending' && r.z !== null);
  if (!done.length) return change.reactions[0] ?? null;
  return done.reduce((a, b) => (Math.abs(b.z ?? 0) > Math.abs(a.z ?? 0) ? b : a));
}

/** 一个标的的回响：名字 + 形态 + 三个时点的轨道。 */
function ReactionRow({ r }: { r: Reaction }) {
  const pending = r.level === 'pending' || r.move === null;
  return (
    <div className="ev-rx">
      <div className="ev-rx-head">
        <b title={r.assetName}>{r.asset}</b>
        {pending ? <span className="muted">Awaiting close</span> : <EchoBadge pattern={r.pattern} compact />}
      </div>
      {!pending && <EchoTrack reaction={r} />}
    </div>
  );
}

export function Reactions({ change }: { change: ChangeView }) {
  if (change.noReaction) return <p className="muted">Not computed · {change.noReaction}</p>;
  if (!change.reactions.length) return null;
  return (
    <div className="ev-rx-list">
      {change.reactions.map((r) => <ReactionRow key={r.asset} r={r} />)}
      {change.attribution.map((a) => <p key={a} className="ev-note">† {a}</p>)}
    </div>
  );
}

/** 折叠行上的摘要：满一个月才有数，写此后一个月的涨跌。没满就空着；形态和当日反应在展开里看。 */
export function RxBadge({ change }: { change: ChangeView }) {
  const r = primaryReactionOf(change);
  const move = r?.post20Move ?? null;
  if (!r || move === null) return null;
  return (
    <span className="rxb num" title={`${r.asset}, next 20 trading days`}>
      <span className="rxb-asset">{r.asset}</span>{signed(move, 1)}{r.kind === 'rate' ? 'bp' : '%'}
    </span>
  );
}

/** 自动收录的条目可以移除。点两下：第一下变成“确认移除”，第二下才从账本里删掉。 */
function Undo({ id }: { id: string }) {
  const [step, setStep] = useState<'idle' | 'armed' | 'busy' | 'failed'>('idle');
  const go = async () => {
    if (step !== 'armed') { setStep('armed'); return; }
    setStep('busy');
    const res = await fetch(`/api/curate/entries/${encodeURIComponent(id)}/undo`, { method: 'POST' }).catch(() => null);
    if (!res?.ok) setStep('failed');
  };
  return (
    <button type="button" className="link" onClick={() => void go()} onBlur={() => { if (step === 'armed') setStep('idle'); }} disabled={step === 'busy'}>
      {step === 'armed' ? 'Confirm' : step === 'failed' ? 'Failed · retry' : 'Remove'}
    </button>
  );
}

/** 这条变动对应指标历史里的哪一根柱子。 */
function markOf(change: ChangeView, m: Metric | undefined, snap: Snapshot) {
  if (!m || !chartable(m)) return -1;
  const i = m.history.findIndex((p) => p.asOf === change.date);
  if (i >= 0) return i;
  return snap.changes.find((c) => c.metric === m.id)?.id === change.id ? m.history.length - 1 : -1;
}

export interface ChangeRowProps {
  change: ChangeView;
  snap: Snapshot;
  view: ViewId;
  open?: boolean;
  /** 'entity'（主体名）/ 'date'（月/日）/ 'month'（月/日 + 主体名，适合月度分组账本） */
  by?: 'entity' | 'date' | 'month';
}

/** 一条变动的全文：左边是事实，右边是市场回响、信源和下一个验证点。窄容器里自动叠成一列。 */
export function ChangeDetail({ change, snap, view }: { change: ChangeView; snap: Snapshot; view: ViewId }) {
  const ent = snap.entities.find((e) => e.id === change.entity);
  const verify = snap.calendar.find((c) => c.id === change.verify);
  const metric = change.metric ? snap.metrics.find((m) => m.id === change.metric) : undefined;
  const mark = markOf(change, metric, snap);
  const charted = metric !== undefined && mark >= 0;
  return (
    <div className="ev-detail"><div className="ev-detail-in">
      <div className="ev-detail-main">
        <p className="ev-detail-text">{change.detail}</p>
        {!charted && <Diff from={change.from} to={change.to} />}
        {charted && (
          <div className="entry-chart">
            <p className="ev-k">{metric.name}</p>
            <HistoryBars m={metric} mark={mark} />
          </div>
        )}
        {change.caveat && <p className="ev-note">{change.caveat}</p>}
      </div>
      <div className="ev-detail-side">
        <Reactions change={change} />
        <dl className="ev-facts">
          <div><dt>Source</dt><dd><SourceChip source={snap.sources[change.src]} /></dd></div>
          {(change.novelty !== 'new' || change.noveltyNote) && (
            <div><dt>{NOVELTY_LABEL[change.novelty]}</dt><dd>{change.noveltyNote ?? '—'}</dd></div>
          )}
          {verify && (
            <div><dt>Next</dt><dd><a href={hrefFor('verify')}><span className="num">{verify.date ? shortDate(verify.date) : verify.dateNote ?? 'TBD'}</span> {verify.title}</a></dd></div>
          )}
        </dl>
      </div>
      <p className="ev-detail-foot">
        <EntityLink entity={ent} view={view} />
        {change.related?.map((id) => <EntityLink key={id} entity={snap.entities.find((e) => e.id === id)} view={view} />)}
        <span className="muted">{longDate(change.date)} · {SESSION_LABEL[change.session]}{change.auto ? ' · Auto' : ''}</span>
        {change.auto && !STATIC && <Undo id={change.id} />}
      </p>
    </div></div>
  );
}

/** 一条事实变动。折叠时一行：日期 / 主体、标题、一个月后的回响形态；展开是全文。按自身宽度排版，放在哪都行。 */
export function ChangeRow({ change, snap, view, open = false, by = 'entity' }: ChangeRowProps) {
  const ent = snap.entities.find((e) => e.id === change.entity);
  // 收起的行不渲染全文：一个月可以有几百条
  const [shown, setShown] = useState(open);
  return (
    <div className="ev-row-box">
      <details className={`entry ev-row ev-row-${by}`} open={open} onToggle={(e) => { if (e.currentTarget.open) setShown(true); }}>
        <summary onClick={() => setShown(true)}>
          {by !== 'entity' && <span className="ev-row-day num">{shortDate(change.date)}</span>}
          {by !== 'date' && <span className="ev-row-who">{ent?.name}</span>}
          <span className="ev-row-title">{change.title}</span>
          <span className="ev-row-rx">
            {change.novelty !== 'new' && <span className="tag">{NOVELTY_LABEL[change.novelty]}</span>}
            <RxBadge change={change} />
          </span>
        </summary>
        {shown && <ChangeDetail change={change} snap={snap} view={view} />}
      </details>
    </div>
  );
}

/** 主体名字：点了打开它的档案。 */
export function EntityLink({ entity, view }: { entity: EntityView | undefined; view: ViewId }) {
  if (!entity) return null;
  return <a className="pill" href={hrefFor(view, entity.id)}>{entity.name} ›</a>;
}

/** 一个数字。有数值的：折叠时是历次读数的小柱子、最新值和这一次的变化，展开是放大的柱子，逐根可看原文和信源。 */
export function MetricRow({ m, snap, owner }: { m: Metric; snap: Snapshot; owner?: string }) {
  const now = m.history.at(-1)!;
  const older = m.history.slice(0, -1).reverse();
  const nums = numericPoints(m).map((p) => p.value);
  const bars = chartable(m);
  const estimates = m.kind === 'estimates';
  const prior = monthPrior(numericPoints(m), nums.length - 1);
  return (
    <details className="row row-metric">
      <summary>
        <span className="row-name">{owner && <b>{owner} </b>}{m.name}</span>
        {bars && <span className="row-viz"><MiniBars values={nums} flat={estimates} /></span>}
        {bars && estimates && (
          <span className="row-now"><b className="num">{withUnit(Math.min(...nums), m.unit)} – {withUnit(Math.max(...nums), m.unit)}</b><span className="chg">{nums.length} estimates</span></span>
        )}
        {bars && !estimates && (
          <span className="row-now"><b className="num">{mainText(now.text)}</b>{prior >= 0 && <StepChip prev={nums[prior]} cur={nums.at(-1)!} unit={m.unit} />}</span>
        )}
        {!bars && <span className="row-now">{now.text}</span>}
      </summary>
      <div className="row-body">
        {bars ? <HistoryBars m={m} foot={(p) => <SourceChip source={snap.sources[p.src]} />} /> : (
          <>
            <p className="meta"><span className="num muted">{shortDate(now.asOf)}</span><SourceChip source={snap.sources[now.src]} /></p>
            {now.note && <p>{now.note}</p>}
            {older.length > 0 && (
              <ul className="older">
                {older.map((p) => <li key={p.asOf + p.text}><span className="num muted">{shortDate(p.asOf)}</span>{p.text}</li>)}
              </ul>
            )}
          </>
        )}
      </div>
    </details>
  );
}

/** 一笔钱：折叠时是方向、对方和金额，金额前面的短条是它在这一组里的相对大小；展开是这笔钱的说明和信源。 */
export function FlowRow({ r, dir, snap, view, max }: { r: Relation; dir: 'out' | 'in'; snap: Snapshot; view: ViewId; max?: number }) {
  const other = snap.entities.find((e) => e.id === (dir === 'out' ? r.to : r.from));
  return (
    <details className="row">
      <summary>
        <span className="kind"><i className={`sw sw-${r.kind}`} />{KIND_LABEL[r.kind]}</span>
        <span className="row-name"><span className="sr-only">{dir === 'out' ? 'to' : 'from'} </span>{other?.name}</span>
        {r.amountBn !== undefined && max ? <span className="row-bar" aria-hidden="true"><i className={`bar-${r.kind}`} style={{ width: `${(r.amountBn / max) * 100}%` }} /></span> : null}
        {r.amountBn !== undefined && <span className="row-end num">{bn(r.amountBn)}</span>}
      </summary>
      <div className="row-body">
        <p>{r.label}</p>
        {r.note && <p>{r.note}</p>}
        <p className="meta"><span className="num muted">{r.asOf}</span><SourceChip source={snap.sources[r.src]} />{r.refs?.map((x) => <SourceChip key={x} source={snap.sources[x]} />)}<EntityLink entity={other} view={view} /></p>
      </div>
    </details>
  );
}

/** 一个验证点：日子、公司、标题、它检验的假设；展开是细节、同一天的其他事项和信源。样式在 calendar.css。 */
export function VerifyItem({
  c,
  snap,
  view,
  theses = [],
  also = [],
  day,
  who = false,
  lead = false,
  extra,
}: {
  c: CalendarItem;
  snap: Snapshot;
  view: ViewId;
  theses?: Thesis[];
  /** 同一天、同一家、同一类的其他事项，收在里面 */
  also?: CalendarItem[];
  /** 日期栏的写法；不传就是“月/日” */
  day?: React.ReactNode;
  /** 显示公司名（日历页） */
  who?: boolean;
  /** 大一号：检验假设的，以及联储、财报、交易 */
  lead?: boolean;
  extra?: React.ReactNode;
}) {
  const linked = snap.changes.filter((x) => x.verify === c.id);
  const entity = snap.entities.find((e) => e.id === c.entity);
  return (
    <details className={`cal-item${lead ? ' is-lead' : ''}${theses.length > 0 ? ' is-test' : ''}${who ? ' has-who' : ''}`} id={who ? `cal-${c.id}` : undefined}>
      <summary>
        <span className="cal-day num">{day ?? (c.date ? shortDate(c.date) : 'TBC')}</span>
        {who && <span className="cal-who">{entity?.name}</span>}
        <span className="cal-main">
          <span className="cal-title">{c.title}{also.length > 0 && <span className="cal-more num">+{also.length}</span>}</span>
          {theses.map((t) => <a key={t.id} className="cal-thesis" href={hrefForThesis(t.id)}>{t.title}</a>)}
          {extra}
        </span>
        <span className="cal-end num">{c.date ? countdown(c.date, boardToday(snap)) : ''}</span>
      </summary>
      <div className="cal-body">
        {[c, ...also].map((x) => (
          <div key={x.id}>
            {x !== c && <p className="cal-also">{x.title}</p>}
            {x.detail && <p>{x.detail}</p>}
            {x.dateNote && <p className="muted">{x.dateNote}</p>}
            {x.src && <p className="meta"><SourceChip source={snap.sources[x.src]} /></p>}
          </div>
        ))}
        {linked.length > 0 && (
          <ul>{linked.map((x) => <li key={x.id}><span className="num muted">{shortDate(x.date)}</span>{x.title}</li>)}</ul>
        )}
        {who && <p className="meta"><EntityLink entity={entity} view={view} /></p>}
      </div>
    </details>
  );
}

/** 档案里的一节：标题一行，内容点开才出现。 */
export function Section({ title, count, open = false, isNew = false, children }: { title: string; count?: number; open?: boolean; isNew?: boolean; children: React.ReactNode }) {
  return (
    <details className="section" open={open || isNew}>
      <summary>
        <span className="title">{title}</span>
        {isNew && <i className="news-mark" role="img" aria-label="New" />}
        {count !== undefined && <span className="count">{count}</span>}
      </summary>
      <div className="section-body">{children}</div>
    </details>
  );
}

/** 大字标题按词换行，不把一个词拆到两行；标点跟着前一个词 */
const SEGMENTER = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : null;
export function Phrase({ text }: { text: string }) {
  if (!SEGMENTER) return <>{text}</>;
  const words: string[] = [];
  for (const { segment } of SEGMENTER.segment(text)) {
    if (words.length && /^[，。、；：）》”]/.test(segment)) words[words.length - 1] += segment;
    else words.push(segment);
  }
  return <>{words.map((w, i) => (/^\s+$/.test(w) ? w : <span key={i} className="ph-w">{w}</span>))}</>;
}
