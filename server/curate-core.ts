// 起草条目的核心：候选报道 → 提示词 → 模型 → 本地校验 → 草稿 → 收下时写进账本。
// 模型只负责"挑哪几条、怎么写"。日期、时段、信源链接由这里按实际抓到的报道填；市场反应照旧由 compute.ts 计算。
// 这个文件不碰实时通道，所以可以单独拿来测试。
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CalendarItem, Change, DraftEngine, Ipo, Metric, Novelty, Official, Relation, RelationKind, Session, Source, SourceType, StaleEntity, Verdict } from '../shared/types.ts';
import { DATA, LEDGER_DIR, loadLedger, ROOT, type Ledger } from './store.ts';
import { eastern, isoOf } from './time.ts';

/** Gemini 只允许这一个型号。写死在这里，不读环境变量，也没有别的入口能改。 */
export const GEMINI_MODEL = 'gemini-4-hydrogen';
const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
export const KEY_FILE = path.join(ROOT, '.local', 'gemini-key');
const RULES_FILE = path.join(DATA, 'curation-rules.md');

const TEXT_CAP = 900; // 每篇报道送给模型的正文上限（字符）
// 一个主体出大事的那几天，最新几篇往往是同一件事的不同转述；留得太少，后续报道会被挤掉。
const PER_ENTITY = 8; // 每个主体最多送几篇
const TOTAL_CAP = 96; // 一次最多送几篇

// ---------- 候选报道 ----------

export type RawNews = Record<string, unknown>;

export interface Candidate {
  n: number;
  newsId: string;
  /** 是按哪个主体的名字搜到的 */
  hint: string;
  title: string;
  pub: string;
  url?: string;
  time: number;
  date: string;
  session: Session;
  text: string;
}

const firstOf = (o: RawNews, keys: string[]) => { for (const k of keys) if (o[k]) return o[k]; return undefined; };
const plain = (html: string) => html
  .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/\s+/g, ' ').trim();

// 标题一眼就是行情复述的，不送给模型，省额度。只放几种确定无疑的；其余交给规则判断。
const NOISE = new RegExp([
  '期[权權]聚焦', '期[权權][异異][动動]', 'options? (spot-on|whale|volume|activity)', // 期权成交
  '成交[额額]\\s*TOP', 'stocks to watch', 'bulls and bears', // 行情盘点
  '目[标標][价價]', 'price target', '(维持|維持|重申).{0,30}[评評][级級]', '(maintains|reiterates) .{0,60}rating', 'analyst calls', // 分析师观点（评级机构的信用评级变动不在此列）
  '持股[变變][动動][声聲]明', '[拟擬][议議]出售[证證]券', 'statement of changes in beneficial', 'insider (sold|bought|trades)', // 高管持股申报
].join('|'), 'i');

export function toCandidate(it: RawNews, hint: string): Omit<Candidate, 'n'> | null {
  const title = String(it.title ?? '').trim();
  if (!title || NOISE.test(title)) return null;
  const raw = Number(firstOf(it, ['publish_time', 'time', 'create_time', 'timestamp']) ?? 0);
  if (!raw) return null;
  const time = raw < 1e12 ? raw * 1000 : raw;
  const et = eastern(time);
  const url = firstOf(it, ['url', 'detail_url', 'share_url', 'link']) as string | undefined;
  const rawId = String(it.news_id ?? '');
  const newsId = /^[\w-]{1,40}$/.test(rawId) ? rawId : crypto.createHash('sha1').update(url ?? title).digest('hex').slice(0, 12);
  const body = plain(String(it.content ?? '')) || String(it.abstract ?? '').trim();
  return {
    newsId, hint, title, url, time,
    pub: String(firstOf(it, ['source', 'source_name', 'media', 'author']) ?? 'moomoo 资讯'),
    date: isoOf(et.dateInt),
    // 报道发出的时刻相对常规时段的位置；周末发的算下一个交易日开盘前
    session: et.weekend || et.minutes < 570 ? 'pre' : et.minutes < 960 ? 'intra' : 'post',
    text: body.slice(0, TEXT_CAP),
  };
}

/**
 * 去掉太旧的、送过的、重复的；每个主体留最新几篇；整体按时间倒序编号。
 * first：上一轮没有得到去向的报道。它们排在最前面，不占每个主体的名额，免得被更新的报道挤掉。
 */
export function selectCandidates(all: Omit<Candidate, 'n'>[], seen: Record<string, number>, since: number, first = new Set<string>()): Candidate[] {
  const ids = new Set<string>();
  const titles = new Set<string>();
  const perHint = new Map<string, number>();
  const out: Omit<Candidate, 'n'>[] = [];
  const owed = (c: { newsId: string }) => (first.has(c.newsId) ? 0 : 1);
  for (const c of [...all].sort((a, b) => owed(a) - owed(b) || b.time - a.time)) {
    if (c.time < since || seen[c.newsId] || ids.has(c.newsId) || titles.has(c.title)) continue;
    if (owed(c)) {
      const used = perHint.get(c.hint) ?? 0;
      if (used >= PER_ENTITY) continue;
      perHint.set(c.hint, used + 1);
    }
    ids.add(c.newsId);
    titles.add(c.title);
    out.push(c);
  }
  return out.slice(0, TOTAL_CAP).map((c, i) => ({ ...c, n: i + 1 }));
}

// ---------- 提示词 ----------

const SESSION_ZH: Record<Session, string> = { pre: '盘前', intra: '盘中', post: '盘后' };

export interface PromptExtra {
  /** 等确认的草稿：和已入账的条目一样算“记过” */
  pending?: StoredDraft[];
  stale?: StaleEntity[];
}

export function buildPrompt(L: Ledger, cands: Candidate[], today: string, extra: PromptExtra = {}) {
  const system = fs.readFileSync(RULES_FILE, 'utf8');
  const entities = L.entities.map((e) => `${e.id}｜${e.zh}｜${e.name}｜${e.layer}｜${e.ticker ?? e.ipo?.ticker ?? '未上市'}`);
  const metrics = L.metrics.map((m) => `${m.id}｜${m.entity}｜${m.name}${m.unit ? `（${m.unit}）` : ''}｜${m.history.at(-1)?.text ?? ''}`);
  const calendar = L.calendar.filter((c) => c.date === '' || c.date >= today).map((c) => `${c.id}｜${c.date || c.dateNote || '未定'}｜${c.entity}｜${c.title}`);
  // 文件里的先后不等于日期先后（补录的旧事也插在最前面），所以按日期取最近的。
  const recent = [
    ...(extra.pending ?? []).map((d) => `${d.id}｜${d.change.date}｜${d.change.entity}｜${d.change.title}｜${d.change.to ?? ''}`),
    ...[...L.changes].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 40).map((c) => `${c.id}｜${c.date}｜${c.entity}｜${c.title}｜${c.to ?? ''}`),
  ];
  const stale = (extra.stale ?? []).map((x) => `${x.entity}｜${x.last ?? '没有条目'}｜${x.reports}`);
  const flows = L.relations.filter((r) => r.kind !== 'rate').map((r) => `${r.id}｜${r.from} → ${r.to}｜${r.kind}｜${r.label}`);
  const officials = L.officials.map((o) => `${o.name}｜${o.zh}｜${o.role}`);
  const ipos = L.entities.filter((e) => e.ipo && !e.ticker).map((e) => `${e.id}｜${e.ipo!.ticker}｜${e.ipo!.range}｜${e.ipo!.steps.map((x) => `${x.label} ${x.date} ${x.expected ? '预计' : '已发生'}`).join('；')}`);
  const examples = L.changes.slice(0, 6).map((c) => JSON.stringify({
    entity: c.entity, related: c.related ?? [], metric: c.metric ?? null, title: c.title, from: c.from ?? null, to: c.to ?? '', detail: c.detail,
    origPub: L.sources[c.src]?.pub ?? null, sourceType: L.sources[c.src]?.type ?? 'media', novelty: c.novelty, noveltyNote: c.noveltyNote ?? null, caveat: c.caveat ?? null,
  }));
  const reports = cands.map((c) => `[${c.n}] 搜索词对应主体：${c.hint}｜${c.date} ${SESSION_ZH[c.session]}｜${c.pub}\n标题：${c.title}\n正文：${c.text}`);
  const input = [
    `今天是 ${today}（美东）。`,
    `## 主体（id｜中文名｜英文名｜层｜代码）\n${entities.join('\n')}`,
    `## 指标（id｜主体｜名称｜最新读数）\n${metrics.join('\n')}`,
    `## 验证点（id｜日期｜主体｜标题）\n${calendar.join('\n')}`,
    `## 资金关系（id｜出钱方 → 收钱方｜类别｜说明）\n${flows.join('\n')}`,
    `## 美联储官员（英文名｜中文名｜职务）\n${officials.join('\n')}`,
    ...(ipos.length ? [`## 上市进度（主体｜代码｜发行价区间｜步骤 日期 状态）\n${ipos.join('\n')}`] : []),
    `## 近期条目（id｜日期｜主体｜标题｜现值）\n${recent.join('\n')}`,
    ...(stale.length ? [`## 断档的主体（id｜最近一条的日期｜这 7 天的报道篇数）\n这些主体报道不少，却超过一周没有新条目。它们的报道逐篇看仔细，确认没有漏掉乙类的大事。\n${stale.join('\n')}`] : []),
    `## 范例：已经入账的条目，照这个写法\n${examples.join('\n')}`,
    `## 待筛选的报道（共 ${cands.length} 篇）\n${reports.join('\n\n')}`,
    `按规则筛选并输出。先逐篇表态：decisions 里 ${cands.length} 篇报道每篇一行，编号不重不漏；去向是 keep 的，再在 drafts 里写成条目。没有该留的，drafts 为空，decisions 照样写全。`,
  ].join('\n\n');
  return { system, input };
}

const SOURCE_TYPES: SourceType[] = ['filing', 'data', 'media', 'anon', 'research', 'aggregate'];
const NOVELTIES: Novelty[] = ['new', 'expected', 'repeat'];
const CAL_KINDS: CalendarItem['kind'][] = ['data', 'earnings', 'fed', 'deal', 'other'];
const nullable = (type: string) => ({ type: [type, 'null'] });
/** 模型能给出的去向。open 不在其中：那是本地核对不上时判的。 */
export const VERDICTS = ['keep', 'same', 'logged', 'recap', 'opinion', 'routine', 'offlist'] as const satisfies readonly Verdict[];

/** 模型输出的结构。两个通道用同一份。 */
export const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    // 每一篇报道的去向，写在草稿前面：先把整批过一遍，再动笔
    decisions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { cand: { type: 'integer' }, verdict: { type: 'string', enum: VERDICTS }, ref: nullable('string') },
        required: ['cand', 'verdict', 'ref'],
      },
    },
    drafts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          cand: { type: 'integer' },
          entity: { type: 'string' },
          related: { type: 'array', items: { type: 'string' } },
          metric: nullable('string'),
          metricValue: nullable('number'),
          title: { type: 'string' },
          from: nullable('string'),
          to: { type: 'string' },
          detail: { type: 'string' },
          origPub: nullable('string'),
          sourceType: { type: 'string', enum: SOURCE_TYPES },
          novelty: { type: 'string', enum: NOVELTIES },
          noveltyNote: nullable('string'),
          verify: nullable('string'),
          verifyTitle: nullable('string'),
          verifyDate: nullable('string'),
          verifyDateNote: nullable('string'),
          verifyKind: nullable('string'),
          caveat: nullable('string'),
          // 这件事改动了两家之间的一笔钱时：总览图上的连线跟着改
          flowId: nullable('string'),
          flowFrom: nullable('string'),
          flowTo: nullable('string'),
          flowKind: nullable('string'),
          flowLabel: nullable('string'),
          flowAmountBn: nullable('number'),
          // 这件事是一位美联储官员的表态时：利率页上他的卡片跟着改
          speaker: nullable('string'),
          speakerZh: nullable('string'),
          speakerRole: nullable('string'),
          venue: nullable('string'),
          // 这件事推进或改动了「上市进度」里某一步时：那家公司的 IPO 进度条跟着改
          ipoSteps: {
            type: 'array',
            items: { type: 'object', properties: { step: { type: 'string' }, date: { type: 'string' }, done: { type: 'boolean' } }, required: ['step', 'date', 'done'] },
          },
          ipoRange: nullable('string'),
        },
        required: ['cand', 'entity', 'related', 'metric', 'metricValue', 'title', 'from', 'to', 'detail', 'origPub', 'sourceType', 'novelty', 'noveltyNote', 'verify', 'verifyTitle', 'verifyDate', 'verifyDateNote', 'verifyKind', 'caveat', 'flowId', 'flowFrom', 'flowTo', 'flowKind', 'flowLabel', 'flowAmountBn', 'speaker', 'speakerZh', 'speakerRole', 'venue', 'ipoSteps', 'ipoRange'],
      },
    },
  },
  required: ['decisions', 'drafts'],
} as const;

// ---------- 本地校验：模型写的东西过了这一关才成为草稿 ----------

export interface StoredDraft {
  id: string;
  engine: DraftEngine;
  model: string;
  createdAt: number;
  newsId: string;
  headline: string;
  check?: string;
  change: Omit<Change, 'id' | 'src'>;
  source: Source;
  metricValue?: number;
  verifyNew?: Omit<CalendarItem, 'id' | 'src'>;
  flow?: Flow;
  speaker?: Speaker;
  ipo?: IpoUpdate;
}
/** IPO 进度的改动：哪几步换了日期、是否已经发生；range 是新的发行价区间或最终发行价。 */
export interface IpoUpdate { entity: string; steps: { label: string; date: string; done: boolean }[]; range?: string }
/** 一笔钱的新状态。id 有值是改已有的那条连线，没有是新连一条。 */
export interface Flow { id?: string; from: string; to: string; kind: RelationKind; label: string; amountBn?: number }
/** 一位美联储官员的表态。名单里已有的人只有 name；新出现的人带中文名和职务。 */
export interface Speaker { name: string; zh?: string; role?: string; venue?: string }
const FLOW_KINDS: RelationKind[] = ['order', 'equity', 'credit'];

// 判断用语：出现就整条拦下。看板不下结论，也不给多空判断。
const JUDGEMENT = ['利好', '利空', '看多', '看空', '抄底', '值得关注', '值得买', '建议买入', '建议卖出', '令人担忧', '前景光明'];
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
/** 条目里出现的数（两位以上或带小数），日期和年份不算。 */
const numbersIn = (s: string) => [...new Set((s.replace(/,/g, '').replace(/\d{4}\s*年|\d{1,2}\s*月|\d{1,2}\s*日|20\d{2}/g, ' ').match(/\d+(?:\.\d+)?/g) ?? []).filter((x) => x.length >= 2))];

/** 中文和数字、英文之间留一个空格，和账本里已有条目的写法一致。只动间距，不动内容。 */
export const spaced = (s: string) => s
  .replace(/([\u3400-\u9fff])([+\-−](?=[\d$])|[A-Za-z0-9$])/g, '$1 $2')
  .replace(/([A-Za-z0-9%])([\u3400-\u9fff])/g, '$1 $2')
  .replace(/([A-Za-z])([+−](?=\d))/g, '$1 $2'); // PPI+0.3% → PPI +0.3%；连字符不动（GPT-4）

/**
 * 逐篇核对去向。模型说什么不算数，能对上才算：
 * keep 要有一条过了校验的草稿；same 要指向这一批里留下（或已记过）的另一篇；logged 要指得出账本里或草稿里的那一条。
 * 对不上的、没表态的，一律是 open：不算读过，下一轮重读。
 */
export function settle(decisions: unknown, cands: Candidate[], drafted: Set<string>, known: Set<string>) {
  const said = new Map<number, { verdict: string; ref: string }>();
  for (const d of (Array.isArray(decisions) ? decisions : []) as Record<string, unknown>[]) {
    const n = Number(d?.cand);
    if (!said.has(n)) said.set(n, { verdict: str(d?.verdict), ref: String(d?.ref ?? '').trim() });
  }
  const verdicts = new Map<number, Verdict>();
  const open: { n: number; title: string; reason: string }[] = [];
  const later: Candidate[] = [];
  const fail = (c: Candidate, reason: string) => { verdicts.set(c.n, 'open'); open.push({ n: c.n, title: c.title, reason }); };
  for (const c of cands) {
    if (drafted.has(c.newsId)) { verdicts.set(c.n, 'keep'); continue; }
    const d = said.get(c.n);
    if (!d) fail(c, '没有表态');
    else if (d.verdict === 'keep') fail(c, '说要留，却没有写出合格的草稿');
    else if (d.verdict === 'same') later.push(c);
    else if (d.verdict === 'logged') { if (known.has(d.ref)) verdicts.set(c.n, 'logged'); else fail(c, '说已经记过，却指不出是哪一条'); }
    else if ((VERDICTS as readonly string[]).includes(d.verdict)) verdicts.set(c.n, d.verdict as Verdict);
    else fail(c, '去向取值不对');
  }
  for (const c of later) {
    const target = Number(said.get(c.n)!.ref.match(/\d+/)?.[0]);
    const v = target !== c.n ? verdicts.get(target) : undefined;
    if (v === 'keep' || v === 'logged') verdicts.set(c.n, 'same'); else fail(c, '说和另一篇是同一件事，但那一篇没有留下');
  }
  return { verdicts, open };
}

export function buildDrafts(output: unknown, cands: Candidate[], L: Ledger, engine: DraftEngine, model: string, now = Date.now(), pending: string[] = []) {
  const list = (output as { drafts?: unknown })?.drafts;
  if (!Array.isArray(list)) throw new Error('模型返回的内容格式不正确');
  const entityIds = new Set(L.entities.map((e) => e.id));
  const metricIds = new Set(L.metrics.map((m) => m.id));
  const calIds = new Set(L.calendar.map((c) => c.id));
  const flowEnds = new Set(L.entities.filter((e) => e.layer !== 'chain' && e.id !== 'fed' && e.id !== 'ust').map((e) => e.id));
  const money = L.relations.filter((r) => r.kind !== 'rate');
  const byN = new Map(cands.map((c) => [c.n, c]));
  const drafts: StoredDraft[] = [];
  const rejected: { title: string; reason: string }[] = [];
  const perNews = new Map<string, number>();

  for (const raw of list as Record<string, unknown>[]) {
    const title = spaced(str(raw.title));
    const reject = (reason: string) => { rejected.push({ title: title || '（无标题）', reason }); };
    const c = byN.get(Number(raw.cand));
    if (!c) { reject('引用的报道编号不在这一批里'); continue; }
    const entity = str(raw.entity);
    if (!entityIds.has(entity)) { reject(`主体 ${entity || '（空）'} 不在看板里`); continue; }
    const to = spaced(str(raw.to));
    const detail = spaced(str(raw.detail));
    if (!title || !to || !detail) { reject('标题、现值或说明是空的'); continue; }
    const novelty = str(raw.novelty) as Novelty;
    const sourceType = str(raw.sourceType) as SourceType;
    if (!NOVELTIES.includes(novelty) || !SOURCE_TYPES.includes(sourceType)) { reject('新增量或信源类型取值不对'); continue; }
    const from = spaced(str(raw.from));
    const noveltyNote = spaced(str(raw.noveltyNote));
    const caveat = spaced(str(raw.caveat));
    const hit = JUDGEMENT.find((w) => [title, to, detail, noveltyNote, caveat].some((s) => s.includes(w)));
    if (hit) { reject(`含判断用语「${hit}」`); continue; }

    const related = [...new Set((Array.isArray(raw.related) ? raw.related : []).map(str))].filter((id) => entityIds.has(id) && id !== entity).slice(0, 2);
    const metric = metricIds.has(str(raw.metric)) ? str(raw.metric) : '';
    const verify = calIds.has(str(raw.verify)) ? str(raw.verify) : '';
    let verifyNew: StoredDraft['verifyNew'];
    if (!verify && str(raw.verifyTitle)) {
      const date = isDate(str(raw.verifyDate)) ? str(raw.verifyDate) : '';
      const dateNote = spaced(str(raw.verifyDateNote));
      const kind = CAL_KINDS.includes(str(raw.verifyKind) as CalendarItem['kind']) ? (str(raw.verifyKind) as CalendarItem['kind']) : 'other';
      if (date || dateNote) verifyNew = { date, ...(dateNote && !date ? { dateNote } : {}), entity, kind, title: spaced(str(raw.verifyTitle)) };
    }

    // 信源：链接、时间、转载方都来自实际抓到的报道。模型只能指认"最初是谁发的"，而且这个名字必须在报道里找得到。
    const hay = `${c.title} ${c.text}`;
    const orig = str(raw.origPub);
    const named = orig && orig.toLowerCase() !== c.pub.toLowerCase() && hay.toLowerCase().includes(orig.toLowerCase());
    const source: Source = { pub: named ? orig : c.pub, type: sourceType, ...(named ? { via: c.pub } : {}), ...(c.url ? { url: c.url } : {}), date: c.date };

    // 数字：标题和现值里的数，在送给模型的原文里找不到的，标出来让人核对（单位换算、口径改写都会触发）。
    const inSource = new Set((hay.replace(/,/g, '').match(/\d+(?:\.\d+)?/g) ?? []).map(Number));
    const missing = numbersIn(`${title} ${to}`).filter((x) => !inSource.has(Number(x)));

    // 资金关系：报道给出两家之间一笔钱的新数目或新关系时，总览图上的连线跟着改。
    // 说明里的数字和金额必须在原文里找得到；找不到、指向不明，就不动连线，条目照留。
    let flow: Flow | undefined;
    const flowLabel = spaced(str(raw.flowLabel));
    if (flowLabel && flowLabel.length <= 60 && !JUDGEMENT.some((w) => flowLabel.includes(w))) {
      const amount = typeof raw.flowAmountBn === 'number' && Number.isFinite(raw.flowAmountBn) && raw.flowAmountBn > 0 ? raw.flowAmountBn : undefined;
      const found = (v: number) => [...inSource].some((x) => Math.abs(x - v) < 1e-6 * Math.max(1, v));
      const numbersOk = numbersIn(flowLabel).every((x) => inSource.has(Number(x))) && (amount === undefined || [amount, amount * 1000, amount / 1000].some(found));
      const byId = money.find((r) => r.id === str(raw.flowId));
      const from = byId?.from ?? str(raw.flowFrom);
      const to = byId?.to ?? str(raw.flowTo);
      const kind = (byId?.kind ?? str(raw.flowKind)) as RelationKind;
      if (numbersOk && flowEnds.has(from) && flowEnds.has(to) && from !== to && FLOW_KINDS.includes(kind)) {
        const same = money.filter((r) => r.from === from && r.to === to && r.kind === kind);
        const target = byId ?? (same.length === 1 ? same[0] : undefined);
        // 已有的连线带金额、这次却没给金额：不改，免得说明和粗细对不上
        if (target ? !(target.amountBn !== undefined && amount === undefined) : same.length === 0) {
          flow = { ...(target ? { id: target.id } : {}), from, to, kind, label: flowLabel, ...(amount !== undefined ? { amountBn: amount } : {}) };
        }
      }
    }

    // 美联储官员的表态：名字必须出现在报道里。名单里已有的人直接接上；新出现的人要有中文名和职务。
    let speaker: Speaker | undefined;
    const speakerName = str(raw.speaker);
    if (entity === 'fed' && /^[A-Za-z][A-Za-z .'-]{3,40}$/.test(speakerName)) {
      const surname = speakerName.split(' ').at(-1)!.toLowerCase();
      const known = L.officials.find((o) => o.name.split(' ').at(-1)!.toLowerCase() === surname);
      const zh = str(raw.speakerZh).slice(0, 12);
      const role = spaced(str(raw.speakerRole)).slice(0, 24);
      const venue = spaced(str(raw.venue)).slice(0, 40);
      if (surname.length >= 3 && hay.toLowerCase().includes(surname) && (known || (zh && role))) {
        speaker = { name: known?.name ?? speakerName, ...(known ? {} : { zh, role }), ...(venue ? { venue } : {}) };
      }
    }

    // IPO 进度：只认清单里那家公司、清单里那几步。已发生的日子要落在报道日期之前一周内，预计的日子不能早于报道日期；
    // 改完之后各步还得按日期先后排。发行价里的数字必须在原文里。哪一项对不上，就不动进度条，条目照留。
    let ipo: IpoUpdate | undefined;
    const ipoOwner = [entity, ...related].map((id) => L.entities.find((e) => e.id === id)).find((e) => e?.ipo && !e.ticker);
    if (ipoOwner?.ipo) {
      const cur = ipoOwner.ipo.steps;
      const asked = (Array.isArray(raw.ipoSteps) ? raw.ipoSteps : []) as Record<string, unknown>[];
      const steps = asked.map((x) => ({ label: str(x?.step), date: str(x?.date), done: x?.done === true }));
      const weekAgo = new Date(Date.parse(`${c.date}T12:00:00Z`) - 7 * 864e5).toISOString().slice(0, 10);
      const stepsOk = new Set(steps.map((x) => x.label)).size === steps.length && steps.every((x) => {
        const s = cur.find((y) => y.label === x.label);
        if (!s || !isDate(x.date)) return false;
        if (!s.expected) return x.done && x.date === s.date; // 已经发生的一步不再改
        return x.done ? x.date <= c.date && x.date >= weekAgo : x.date >= c.date;
      });
      const merged = cur.map((s) => steps.find((x) => x.label === s.label)?.date ?? s.date);
      const ordered = merged.every((d, i) => i === 0 || d >= merged[i - 1]);
      const m = /^\$(\d+(?:\.\d+)?)(?:\s*[–—-]\s*\$?(\d+(?:\.\d+)?))?$/.exec(str(raw.ipoRange));
      const range = m && [m[1], m[2]].filter(Boolean).every((x) => inSource.has(Number(x))) ? `$${m[1]}${m[2] ? `–${m[2]}` : ''}` : undefined;
      const newRange = range && range !== ipoOwner.ipo.range ? range : undefined;
      const changed = steps.filter((x) => { const s = cur.find((y) => y.label === x.label); return s && (s.date !== x.date || Boolean(s.expected) === x.done); });
      if (stepsOk && ordered && (changed.length || newRange)) ipo = { entity: ipoOwner.id, steps: changed, ...(newRange ? { range: newRange } : {}) };
    }

    const k = perNews.get(c.newsId) ?? 0;
    perNews.set(c.newsId, k + 1);
    const metricValue = metric && typeof raw.metricValue === 'number' && Number.isFinite(raw.metricValue) ? raw.metricValue : undefined;
    drafts.push({
      id: `g-${c.newsId}${k ? `-${k + 1}` : ''}`,
      engine, model, createdAt: now, newsId: c.newsId, headline: c.title,
      ...(missing.length ? { check: `原文里没找到：${missing.join('、')}` } : {}),
      change: {
        date: c.date, session: c.session, entity,
        ...(related.length ? { related } : {}),
        ...(metric ? { metric } : {}),
        title,
        ...(from ? { from } : {}),
        to, detail, novelty,
        ...(noveltyNote ? { noveltyNote } : {}),
        ...(caveat ? { caveat } : {}),
        ...(verify ? { verify } : {}),
      },
      source,
      ...(metricValue !== undefined ? { metricValue } : {}),
      ...(verifyNew ? { verifyNew } : {}),
      ...(flow ? { flow } : {}),
      ...(speaker ? { speaker } : {}),
      ...(ipo ? { ipo } : {}),
    });
  }
  const known = new Set([...L.changes.map((c) => c.id), ...pending]);
  return { drafts, rejected, ...settle((output as { decisions?: unknown }).decisions, cands, new Set(drafts.map((d) => d.newsId)), known) };
}

// ---------- 收下：把一条草稿并进账本 ----------

export interface Applied {
  change: Change; srcId: string; source?: Source; cal?: CalendarItem; metric?: Metric;
  /** 改动或新连的那条资金关系；prev 是改动之前的样子 */
  rel?: { id: string; prev?: Relation };
  /** 接上表态的那位官员；created 表示这位是这次新加的 */
  official?: { id: string; created?: boolean };
  /** 改过进度的那家公司；prev 是改之前的 IPO 进度 */
  ipo?: { entity: string; prev: Ipo };
}

/** 在内存里的账本上并入一条草稿。预览和真正收下走的是同一段，所以看到的和写进去的一致。 */
export function applyDraft(L: Ledger, d: StoredDraft): Applied {
  // 一条草稿一个信源：同一篇报道写出的两条，最初的发布方可能不同
  const srcId = d.id;
  const newSource = !L.sources[srcId];
  if (newSource) L.sources[srcId] = d.source;

  let verify = d.change.verify;
  let cal: CalendarItem | undefined;
  if (!verify && d.verifyNew) {
    const calId = `c-${d.id}`;
    if (!L.calendar.some((c) => c.id === calId)) {
      cal = { id: calId, ...d.verifyNew, src: srcId };
      L.calendar.push(cal);
    }
    verify = calId;
  }

  let id = `ch-${d.id}`;
  for (let k = 2; L.changes.some((c) => c.id === id); k++) id = `ch-${d.id}-${k}`;
  const change = d.change;
  // 字段顺序照账本里的习惯：…detail, src, novelty…
  const ordered: Change = {
    id, date: change.date, session: change.session, entity: change.entity,
    ...(change.related ? { related: change.related } : {}),
    ...(change.metric ? { metric: change.metric } : {}),
    title: change.title,
    ...(change.from ? { from: change.from } : {}),
    to: change.to, detail: change.detail, src: srcId, novelty: change.novelty,
    ...(change.noveltyNote ? { noveltyNote: change.noveltyNote } : {}),
    ...(change.caveat ? { caveat: change.caveat } : {}),
    ...(verify ? { verify } : {}),
  };
  L.changes.unshift(ordered);

  // 指标读数：只往后接，不改已有的记录
  let metric: Metric | undefined;
  const m = d.change.metric ? L.metrics.find((x) => x.id === d.change.metric) : undefined;
  const last = m?.history.at(-1);
  if (m && last && last.asOf < ordered.date) {
    m.history.push({ asOf: ordered.date, text: ordered.to ?? '', ...(d.metricValue !== undefined ? { value: d.metricValue } : {}), src: srcId });
    metric = m;
  }

  // 资金关系：改已有的那条，或新连一条。字段顺序照账本里的习惯。
  let rel: Applied['rel'];
  if (d.flow) {
    const f = d.flow;
    const i = f.id ? L.relations.findIndex((r) => r.id === f.id) : -1;
    const prev = i >= 0 ? L.relations[i] : undefined;
    const amountBn = f.amountBn ?? prev?.amountBn;
    let relId = prev?.id ?? `r-${d.id}`;
    for (let k = 2; !prev && L.relations.some((r) => r.id === relId); k++) relId = `r-${d.id}-${k}`;
    const next: Relation = {
      id: relId, from: f.from, to: f.to, kind: f.kind, label: f.label,
      ...(amountBn !== undefined ? { amountBn } : {}),
      asOf: ordered.date, src: srcId,
      ...(prev?.note ? { note: prev.note } : {}),
    };
    if (prev) L.relations[i] = next; else L.relations.push(next);
    rel = { id: relId, ...(prev ? { prev } : {}) };
  }

  // 官员表态：接在那位官员的记录后面；名单里没有的人新加一位。
  let official: Applied['official'];
  if (d.speaker) {
    const s = d.speaker;
    const surname = s.name.split(' ').at(-1)!.toLowerCase();
    const statement = { date: ordered.date, venue: s.venue ?? '', text: ordered.to ?? ordered.title, src: srcId };
    const known = L.officials.find((o) => o.name.split(' ').at(-1)!.toLowerCase() === surname);
    if (known) {
      if (!known.statements.some((x) => x.src === srcId)) {
        known.statements.push(statement);
        known.statements.sort((a, b) => a.date.localeCompare(b.date));
        official = { id: known.id };
      }
    } else if (s.zh && s.role) {
      let oid = surname.replace(/[^a-z]/g, '') || `o-${d.id}`;
      for (let k = 2; L.officials.some((o) => o.id === oid); k++) oid = `${surname}-${k}`;
      // 是不是当年票委，模型说不准：新加的人先不标，要标由人来改
      L.officials.push({ id: oid, name: s.name, zh: s.zh, role: s.role, voter2026: false, statements: [statement] });
      official = { id: oid, created: true };
    }
  }
  // IPO 进度：改日期、标成已发生，并把这一步的信源换成这篇报道；新的发行价连同信源一起换。
  let ipo: Applied['ipo'];
  const owner = d.ipo ? L.entities.find((e) => e.id === d.ipo!.entity) : undefined;
  if (d.ipo && owner?.ipo && !owner.ticker) {
    const u = d.ipo;
    const prev: Ipo = JSON.parse(JSON.stringify(owner.ipo));
    // 字段顺序照账本里的习惯：ticker, exchange, range, src, steps
    owner.ipo = {
      ticker: prev.ticker, exchange: prev.exchange,
      range: u.range ?? prev.range, src: u.range ? srcId : prev.src,
      steps: prev.steps.map((s) => {
        const x = u.steps.find((y) => y.label === s.label);
        return x ? { label: s.label, date: x.date, ...(x.done ? {} : { expected: true }), src: srcId } : s;
      }),
    };
    ipo = { entity: owner.id, prev };
  }
  return {
    change: ordered, srcId,
    ...(newSource ? { source: d.source } : {}), ...(cal ? { cal } : {}), ...(metric ? { metric } : {}),
    ...(rel ? { rel } : {}), ...(official ? { official } : {}), ...(ipo ? { ipo } : {}),
  };
}

/** 资金关系文件：一项一行，括号里不留空。照这个写法重写整份，没动的行一字不差。 */
const tight = (v: unknown): string => (Array.isArray(v) ? `[${v.map(tight).join(', ')}]`
  : v && typeof v === 'object' ? `{${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `${JSON.stringify(k)}: ${tight(x)}`).join(', ')}}`
  : JSON.stringify(v));
export const relationsText = (list: Relation[]) => `[\n${list.map((r) => `  ${tight(r)}`).join(',\n')}\n]\n`;
/** 主体文件：写法和资金关系一样，一项一行。 */
export const entitiesText = (list: Ledger['entities']) => `[\n${list.map((e) => `  ${tight(e)}`).join(',\n')}\n]\n`;
/** 官员文件：一位一段，每次表态一行。 */
export const officialsText = (list: Official[]) => `[\n${list.map(({ statements, ...head }) => `  ${oneLine(head).slice(0, -2)}, "statements": [\n${statements.map((s) => `    ${oneLine(s)}`).join(',\n')}\n  ] }`).join(',\n')}\n]\n`;

/** 写成账本里"一项一行"的样子。 */
const oneLine = (o: object) => `{ ${Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(', ')} }`;

/** 在文件最后一个收尾括号前面加一行，其余内容原样不动。 */
function appendLine(file: string, line: string, closer: '}' | ']') {
  const text = fs.readFileSync(file, 'utf8');
  const head = text.slice(0, text.lastIndexOf(closer)).trimEnd();
  const comma = head.endsWith('{') || head.endsWith('[') ? '' : ',';
  const next = `${head}${comma}\n  ${line}\n${closer}\n`;
  JSON.parse(next);
  fs.writeFileSync(file, next);
}

/** 结构和引用自检，和 scripts/check.ts 查的是同一类东西。 */
export function integrity(L: Ledger) {
  const entityIds = new Set(L.entities.map((e) => e.id));
  const srcIds = new Set(Object.keys(L.sources));
  const calIds = new Set(L.calendar.map((c) => c.id));
  const metricIds = new Set(L.metrics.map((m) => m.id));
  const seen = new Set<string>();
  for (const c of L.changes) {
    if (seen.has(c.id)) throw new Error(`变动 id 重复：${c.id}`);
    seen.add(c.id);
    if (!isDate(c.date) || !entityIds.has(c.entity) || !srcIds.has(c.src)) throw new Error(`变动 ${c.id}：日期、主体或信源不对`);
    if (c.metric && !metricIds.has(c.metric)) throw new Error(`变动 ${c.id}：指标不存在`);
    if (c.verify && !calIds.has(c.verify)) throw new Error(`变动 ${c.id}：验证点不存在`);
    for (const r of c.related ?? []) if (!entityIds.has(r)) throw new Error(`变动 ${c.id}：关联主体不存在`);
  }
  if (calIds.size !== L.calendar.length) throw new Error('验证点 id 重复');
  for (const c of L.calendar) if (!entityIds.has(c.entity) || (c.src && !srcIds.has(c.src))) throw new Error(`验证点 ${c.id}：主体或信源不对`);
  for (const m of L.metrics) for (const h of m.history) if (!srcIds.has(h.src)) throw new Error(`指标 ${m.id}：信源不存在`);
  for (const r of L.relations) if (!entityIds.has(r.from) || !entityIds.has(r.to) || !srcIds.has(r.src) || (r.refs ?? []).some((x) => !srcIds.has(x))) throw new Error(`资金关系 ${r.id}：两端或信源不对`);
  if (new Set(L.relations.map((r) => r.id)).size !== L.relations.length) throw new Error('资金关系 id 重复');
  for (const o of L.officials) for (const s of o.statements) if (!srcIds.has(s.src)) throw new Error(`官员 ${o.id}：信源不存在`);
  for (const e of L.entities) {
    if (!e.ipo) continue;
    const st = e.ipo.steps;
    if (!srcIds.has(e.ipo.src) || st.some((s) => (s.src && !srcIds.has(s.src)) || !isDate(s.date))) throw new Error(`主体 ${e.id}：IPO 进度的日期或信源不对`);
    if (st.some((s, i) => i > 0 && s.date < st[i - 1].date)) throw new Error(`主体 ${e.id}：IPO 进度没有按日期先后排`);
  }
}

/** 入账的记录：这条草稿往账本里加了哪几样东西。撤回时照这个删。 */
/** src 只在这条带来了新信源时才有；ref 是它引用的信源，不管新旧。 */
export interface Entered { draft: string; change: string; ref?: string; src?: string; cal?: string; rel?: { id: string; prev?: Relation }; official?: { id: string; created?: boolean }; ipo?: { entity: string; prev: Ipo }; at: number; model: string }
const LEDGER_FILES = ['changes', 'sources', 'calendar', 'metrics', 'relations', 'officials', 'entities'];

/** 把一条草稿写进账本文件。任何一步不对就把动过的文件恢复原样。 */
export function enterDraft(d: StoredDraft, dir = LEDGER_DIR): Applied {
  const files = LEDGER_FILES.map((n) => path.join(dir, `${n}.json`));
  const backup = files.map((f) => fs.readFileSync(f, 'utf8'));
  const [changesFile, sourcesFile, calendarFile, metricsFile, relationsFile, officialsFile, entitiesFile] = files;
  try {
    const L = loadLedger(dir);
    const a = applyDraft(L, d);
    if (a.source) appendLine(sourcesFile, `${JSON.stringify(a.srcId)}: ${oneLine(a.source)}`, '}');
    if (a.cal) appendLine(calendarFile, oneLine(a.cal), ']');
    if (a.metric) fs.writeFileSync(metricsFile, `${JSON.stringify(L.metrics, null, 2)}\n`);
    if (a.rel) fs.writeFileSync(relationsFile, relationsText(L.relations));
    if (a.official) fs.writeFileSync(officialsFile, officialsText(L.officials));
    if (a.ipo) fs.writeFileSync(entitiesFile, entitiesText(L.entities));
    const block = JSON.stringify(a.change, null, 2).split('\n').map((l) => `  ${l}`).join('\n');
    const text = backup[0];
    const open = text.indexOf('[');
    const next = `${text.slice(0, open + 1)}\n${block},${text.slice(open + 1)}`;
    JSON.parse(next);
    fs.writeFileSync(changesFile, next);
    integrity(loadLedger(dir));
    return a;
  } catch (err) {
    files.forEach((f, i) => fs.writeFileSync(f, backup[i]));
    throw err;
  }
}
export const acceptDraft = (d: StoredDraft, dir = LEDGER_DIR): Change => enterDraft(d, dir).change;

/** 草稿里有数字在原文里没找到时，入账前把这一点写进条目的提醒里：没有人再点“收下”把关了。 */
export function flagged(d: StoredDraft): StoredDraft {
  if (!d.check) return d;
  const caveat = [d.change.caveat, `标题或数据中的数字未在${d.check.replace('原文里没找到：', '原文中找到：')}，请以原文为准。`].filter(Boolean).join(' ');
  return { ...d, change: { ...d.change, caveat } };
}

const squeezed = (x: string) => x.replace(/[\s，。；：、,.;:·“”"'（）()]/g, '');
/** 账本里是不是已经有同一条：同一个主体、一周之内，标题一字不差，或带数字的现值一字不差。只拦确定无疑的重复。 */
export function duplicateOf(L: Ledger, d: StoredDraft): Change | undefined {
  const c = d.change;
  const near = (date: string) => Math.abs(Date.parse(date) - Date.parse(c.date)) <= 7 * 864e5;
  const to = squeezed(c.to ?? '');
  return L.changes.find((x) => x.entity === c.entity && near(x.date)
    && (squeezed(x.title) === squeezed(c.title) || (to.length >= 6 && /\d/.test(to) && squeezed(x.to ?? '') === to)));
}

/** 从 start 处的左花括号找到配对的右花括号之后的位置；字符串里的括号不算。 */
function braceEnd(text: string, start: number) {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '\\') i++; else if (ch === '"') quoted = false; }
    else if (ch === '"') quoted = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i + 1;
  }
  throw new Error('文件里的括号对不上');
}
/** 删掉 [start, end) 这一项和它的逗号，其余内容原样不动。 */
function cut(text: string, start: number, end: number) {
  const head = text.slice(0, start).trimEnd();
  const tail = text.slice(end);
  const next = /^\s*,/.test(tail) ? head + tail.replace(/^\s*,/, '') : head.replace(/,$/, '') + tail;
  JSON.parse(next);
  return next;
}
/** 数组文件里 id 对得上的那个对象。 */
function cutObject(text: string, id: string) {
  const at = text.indexOf(`"id": ${JSON.stringify(id)}`);
  if (at < 0) throw new Error(`文件里没找到 ${id}`);
  const start = text.lastIndexOf('{', at);
  return cut(text, start, braceEnd(text, start));
}
/** 对象文件里的一个键和它的值。 */
function cutKey(text: string, key: string) {
  const start = text.indexOf(`${JSON.stringify(key)}: {`);
  if (start < 0) throw new Error(`文件里没找到 ${key}`);
  return cut(text, start, braceEnd(text, text.indexOf('{', start)));
}

/**
 * 移除一条自动收录的条目：删掉它，以及它带来、别处又没在用的信源、验证点和指标读数；它改过的资金关系改回去，它接上的官员表态拿掉。
 * 和收录一样，任何一步不对就把动过的文件恢复原样。
 */
export function removeEntry(e: Entered, dir = LEDGER_DIR) {
  const files = LEDGER_FILES.map((n) => path.join(dir, `${n}.json`));
  const backup = files.map((f) => fs.readFileSync(f, 'utf8'));
  const [changesFile, sourcesFile, calendarFile, metricsFile, relationsFile, officialsFile, entitiesFile] = files;
  try {
    const L = loadLedger(dir);
    if (!L.changes.some((c) => c.id === e.change)) throw new Error('该条目已不存在');
    fs.writeFileSync(changesFile, cutObject(backup[0], e.change));
    const rest = L.changes.filter((c) => c.id !== e.change);
    if (e.src) {
      // 这条带来的指标读数
      let touched = false;
      for (const m of L.metrics) {
        const n = m.history.length;
        m.history = m.history.filter((h) => h.src !== e.src);
        touched ||= m.history.length !== n;
      }
      if (touched) fs.writeFileSync(metricsFile, `${JSON.stringify(L.metrics, null, 2)}\n`);
    }
    const ref = e.ref ?? e.src;
    // 它改过或新连的资金关系：之后没有别的条目再改过，才改回去或删掉
    if (e.rel) {
      const i = L.relations.findIndex((r) => r.id === e.rel!.id);
      if (i >= 0 && L.relations[i].src === ref) {
        if (e.rel.prev) L.relations[i] = e.rel.prev; else L.relations.splice(i, 1);
        fs.writeFileSync(relationsFile, relationsText(L.relations));
      }
    }
    // 它接上的官员表态；这位官员要是它新加的、又没有别的表态，一并拿掉
    if (e.official && ref) {
      const o = L.officials.find((x) => x.id === e.official!.id);
      if (o) {
        o.statements = o.statements.filter((s) => s.src !== ref);
        if (e.official.created && !o.statements.length) L.officials = L.officials.filter((x) => x !== o);
        fs.writeFileSync(officialsFile, officialsText(L.officials));
      }
    }
    // 它改过的 IPO 进度：哪一步的信源还是它，就把那一步改回去；发行价同理。之后别的条目改过的不动。
    if (e.ipo && ref) {
      const owner = L.entities.find((x) => x.id === e.ipo!.entity);
      if (owner?.ipo) {
        const prev = e.ipo.prev;
        const steps = owner.ipo.steps.map((s) => (s.src === ref ? prev.steps.find((p) => p.label === s.label) ?? s : s));
        owner.ipo = owner.ipo.src === ref ? { ...owner.ipo, range: prev.range, src: prev.src, steps } : { ...owner.ipo, steps };
        fs.writeFileSync(entitiesFile, entitiesText(L.entities));
      }
    }
    // 它新建的验证点：别的条目没在用才删
    const calGone = Boolean(e.cal) && !rest.some((c) => c.verify === e.cal) && L.calendar.some((c) => c.id === e.cal);
    if (calGone) fs.writeFileSync(calendarFile, cutObject(backup[2], e.cal!));
    // 它的信源：别处没在引用才删
    if (e.src && L.sources[e.src]) {
      const used = rest.some((c) => c.src === e.src) || L.calendar.some((c) => c.src === e.src && !(calGone && c.id === e.cal)) || L.metrics.some((m) => m.history.some((h) => h.src === e.src))
        || L.relations.some((r) => r.src === e.src || r.refs?.includes(e.src!)) || L.officials.some((o) => o.statements.some((s) => s.src === e.src))
        || L.entities.some((x) => x.ipo && (x.ipo.src === e.src || x.ipo.steps.some((s) => s.src === e.src)));
      if (!used) fs.writeFileSync(sourcesFile, cutKey(backup[1], e.src));
    }
    integrity(loadLedger(dir));
  } catch (err) {
    files.forEach((f, i) => fs.writeFileSync(f, backup[i]));
    throw err;
  }
}

// ---------- 通道一：本机的 Claude 订阅 ----------

// 筛报道、照规则填表，用不着最高档的思考。不指定时沿用命令行的默认档位，实测同样一批报道从 85 秒到 501 秒不等。
const CLAUDE_EFFORT = 'medium';

// 起一个不带工具的 claude 命令行进程：只做文字进、结构化文字出，读不了文件，也上不了网。
// 环境里凡是 CLAUDE / ANTHROPIC 开头的变量都去掉，让它用命令行自己的登录状态，而不是别的会话的。
function claudeEnv() {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(CLAUDE|ANTHROPIC)/i.test(k)) env[k] = v;
  env.PATH = [...new Set(['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin'), ...(process.env.PATH ?? '').split(':')])].filter(Boolean).join(':');
  return env;
}

function runClaude(args: string[], stdin: string, timeoutMs: number) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    const cwd = path.join(os.tmpdir(), 'compute-ledger-claude');
    fs.mkdirSync(cwd, { recursive: true });
    const p = spawn('claude', args, { cwd, env: claudeEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { p.kill('SIGTERM'); reject(new Error('Claude 超过时限没有答完')); }, timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
    p.stdin.end(stdin);
  });
}

export interface ClaudeProbe { available: boolean; reason?: string }

/** 这台机器上的 Claude 订阅现在能不能用。只取"是否登录、是否有订阅"，账号信息读完就丢，不记录也不外传。 */
export async function probeClaude(): Promise<ClaudeProbe> {
  try {
    const { out } = await runClaude(['auth', 'status', '--json'], '', 20_000);
    const j = JSON.parse(out) as { loggedIn?: boolean; authMethod?: string; subscriptionType?: string | null };
    if (!j.loggedIn) return { available: false, reason: '没有登录' };
    if (j.authMethod !== 'claude.ai' || !j.subscriptionType || j.subscriptionType === 'free') return { available: false, reason: '没有有效订阅' };
    return { available: true };
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException)?.code === 'ENOENT';
    return { available: false, reason: missing ? '这台机器上没有 claude 命令' : '查不到订阅状态' };
  }
}

export class EngineError extends Error {
  /** 订阅或授权层面的失败：之后这个通道应当显示为不可用 */
  constructor(message: string, readonly auth = false) { super(message); }
}

export async function askClaude(system: string, input: string, effort = CLAUDE_EFFORT): Promise<{ output: unknown; model: string }> {
  const args = ['-p', '--effort', effort, '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', '--system-prompt', system, '--json-schema', JSON.stringify(OUTPUT_SCHEMA)];
  let res: { code: number | null; out: string; err: string };
  try {
    res = await runClaude(args, input, 15 * 60_000);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') throw new EngineError('本机未安装 Claude Code', true);
    throw err;
  }
  let j: { is_error?: boolean; subtype?: string; result?: string; structured_output?: unknown; api_error_status?: number | null; modelUsage?: Record<string, unknown> };
  try { j = JSON.parse(res.out); } catch { throw new EngineError(`Claude 返回异常：${(res.err || res.out).trim().slice(0, 200) || `退出码 ${res.code}`}`); }
  if (j.is_error || j.subtype !== 'success') {
    const msg = String(j.result ?? j.subtype ?? '').slice(0, 200);
    const auth = [401, 402, 403].includes(Number(j.api_error_status)) || /log ?in|logged|unauthori|subscription|credit|billing/i.test(msg);
    throw new EngineError(`Claude 未完成作答：${msg}`, auth);
  }
  const output = j.structured_output ?? JSON.parse(String(j.result ?? ''));
  return { output, model: Object.keys(j.modelUsage ?? {}).join(' + ') || 'claude' };
}

// ---------- 通道二：Gemini API，只用 gemini-4-hydrogen ----------

export const readGeminiKey = () => { try { return fs.readFileSync(KEY_FILE, 'utf8').trim(); } catch { return ''; } };

export async function askGemini(system: string, input: string, key = readGeminiKey()): Promise<{ output: unknown; model: string }> {
  if (!key) throw new EngineError('尚未保存 Gemini API 密钥', true);
  const res = await fetch(GEMINI_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' },
    body: JSON.stringify({
      model: GEMINI_MODEL,
      system_instruction: system,
      input,
      store: false, // 不让 Google 那边留存这次往来
      response_format: { type: 'text', mime_type: 'application/json', schema: OUTPUT_SCHEMA },
    }),
    signal: AbortSignal.timeout(15 * 60_000),
  });
  type GeminiBody = {
    model?: string; status?: string; error?: { message?: string; status?: string };
    steps?: { type?: string; content?: { type?: string; text?: string }[] }[];
  };
  const raw = await res.json().catch(() => null) as GeminiBody | GeminiBody[] | null;
  // 出错时 Google 有时把内容包在一层数组里（实测：密钥无效时就是这样）
  const body = Array.isArray(raw) ? raw[0] ?? null : raw;
  if (!res.ok) {
    // 型号不存在、额度用完、地区不支持，都照 Google 的原话报出来；不会改用别的型号重试。
    const msg = String(body?.error?.message ?? '没有说明').slice(0, 200);
    const badKey = res.status === 401 || res.status === 403 || /api key/i.test(msg);
    throw new EngineError(`Gemini 返回 ${res.status}：${msg}`, badKey);
  }
  const model = String(body?.model ?? '').replace(/^models\//, '');
  if (model !== GEMINI_MODEL && !model.startsWith(`${GEMINI_MODEL}-`)) {
    throw new EngineError(`实际作答的模型是「${model || '未返回'}」，不是 ${GEMINI_MODEL}，结果已丢弃`);
  }
  if (body?.status !== 'completed') throw new EngineError(`Gemini 未完成作答（${body?.status ?? '状态未知'}）`);
  const text = (body.steps ?? []).filter((s) => s.type === 'model_output').flatMap((s) => s.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('');
  try { return { output: JSON.parse(text), model }; } catch { throw new EngineError('Gemini 返回的内容格式不正确'); }
}
