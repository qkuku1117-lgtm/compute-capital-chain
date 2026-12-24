// 账本的数据结构。data/ledger/*.json 按这里的形状写，服务端和前端共用。

import type { GroupId } from './market.ts';

/** 只决定在资金链图上的左右位置（资金上下游），不在界面上作为身份标签展示 */
export type Layer = 'capital' | 'demand' | 'model' | 'cloud' | 'neocloud' | 'hardware' | 'fab' | 'chain';

/** 信源类型：只说明"谁发的、是哪一类"，不评价真假。 */
export type SourceType = 'filing' | 'media' | 'anon' | 'research' | 'data' | 'aggregate' | 'personal';

export interface Source {
  /** 原始发布方（不是转载方） */
  pub: string;
  type: SourceType;
  url?: string;
  /** 经由谁转述 / 转载 */
  via?: string;
  date?: string;
}

/** IPO 进度上的一步。expected 表示日期是预计的。 */
export interface IpoStep { label: string; date: string; expected?: boolean; src?: string }

/** 已经递交上市申请、代码已定、还没开始交易。 */
export interface Ipo {
  ticker: string;
  exchange: string;
  /** 发行价区间，展示用原文 */
  range: string;
  src: string;
  steps: IpoStep[];
}

export interface Entity {
  id: string;
  name: string;
  zh: string;
  layer: Layer;
  order: number;
  /** 行情分组，见 shared/market.ts 的 GROUPS */
  group?: GroupId;
  /** data/series 下的代码，未上市则没有 */
  ticker?: string;
  /** 上市日（近一年内上市的才写），用来把"年初至今"换成"上市以来" */
  listed?: string;
  /** IPO 进行中。它的代码一有日线，服务端就自动按已上市处理 */
  ipo?: Ipo;
  /** 还没有自己的股价时：提到它就关联哪些上市公司的股票 */
  proxies?: string[];
  /** 资金成本层：关联的利率序列 */
  rates?: string[];
  mcapBn?: number;
  /** 没有行情序列时图上显示的代码或所在地，如 9984.T、005930.KS */
  listing?: string;
  role: string;
}

/** 钱的流向：from 付钱 / 出资 / 担保，to 收钱 / 被投 / 被担保。 */
export type RelationKind = 'order' | 'equity' | 'credit' | 'rate';

/** 订单买的是什么：模型与 token、算力租用、芯片与整机、代工与存储 */
export type Buys = 'models' | 'cloud' | 'chips' | 'fab';

export interface Relation {
  id: string;
  from: string;
  to: string;
  kind: RelationKind;
  /** 仅 order：这笔钱买的是什么 */
  buys?: Buys;
  label: string;
  /** 十亿美元；没有披露金额就不填 */
  amountBn?: number;
  asOf: string;
  src: string;
  note?: string;
  /** 说明里用到的其他信源 */
  refs?: string[];
}

/** 一圈循环交易：钱从 nodes[0] 出发，依次经过各方，再回到 nodes[0]。 */
export interface Loop {
  id: string;
  nodes: string[];
  /** legs[i]：nodes[i] 付给下一方的各笔关系 */
  legs: string[][];
  relations: string[];
}

export interface MetricPoint {
  asOf: string;
  /** 用于画图的数值，可缺省 */
  value?: number;
  /** 展示用原文，如 "$70–78" */
  text: string;
  src: string;
  note?: string;
}

export interface Metric {
  id: string;
  entity: string;
  name: string;
  unit?: string;
  /** estimates：几条记录是同一件事的不同口径，不是先后变化，不能算涨跌幅 */
  kind?: 'estimates';
  /** 由官方统计或财报数据计算得出，不由新闻收录更新 */
  computed?: boolean;
  /** 日度数据按月末记：当月那条随最新一天更新 */
  monthEnd?: boolean;
  history: MetricPoint[];
}

/** 一个财季的单季数，$B；没有披露的科目缺省 */
export interface Quarter { end: string; rev?: number; gross?: number; op?: number; ni?: number; cfo?: number; capex?: number; ar?: number; inv?: number; cash?: number }
export interface Filing { form: string; date: string; what: string; url: string }
/** SEC 公告目录与 XBRL 季度财务。report 是财务数据对应的最近一份 10-Q / 10-K */
export interface Fundamentals { cik: number; report: string | null; quarters: Quarter[]; filings: Filing[] }
/** 一个数据来源最近一次成功取数的时间 */
export interface FeedStatus { id: string; name: string; covers: string; url: string; at: number | null; error?: string }

/** 新增量：new 首次出现；expected 与此前指引 / 共识一致；repeat 已披露信息的重复。 */
export type Novelty = 'new' | 'expected' | 'repeat';

/** 事件相对美股常规时段的位置，决定市场反应从哪根 K 线算起。 */
export type Session = 'pre' | 'intra' | 'post';

export interface Change {
  id: string;
  date: string;
  session: Session;
  entity: string;
  /** 直接受影响的其他主体，最多 2 个 */
  related?: string[];
  metric?: string;
  title: string;
  from?: string;
  to?: string;
  detail: string;
  src: string;
  novelty: Novelty;
  noveltyNote?: string;
  /** 指向 calendar.json 的验证点 */
  verify?: string;
  caveat?: string;
  /** 不计算市场反应的原因（如日期未核实） */
  noReaction?: string;
}

export interface Statement {
  date: string;
  venue: string;
  /** 转述 */
  text: string;
  /** 原话（短引），可缺省 */
  quote?: string;
  src: string;
}

export interface Official {
  id: string;
  name: string;
  zh: string;
  role: string;
  voter2026: boolean;
  statements: Statement[];
}

export interface CalendarItem {
  id: string;
  date: string;
  dateNote?: string;
  entity: string;
  kind: 'data' | 'earnings' | 'fed' | 'deal' | 'other';
  title: string;
  detail?: string;
  src?: string;
}

// ---- 服务端算出来的部分 ----

/** 按自然月从日线聚合的月 K 线。 */
export interface MonthlyBar {
  /** YYYY-MM */
  month: string;
  open: number;
  high: number;
  low: number;
  close: number;
  /** 本月相对上月收盘（首月相对本月开盘）涨跌幅 % */
  pct: number;
  /** 仅收益率序列提供：本月相对上月收盘（首月相对本月开盘）变动 bp */
  chgBp?: number;
  /** 当月首个交易日 YYYYMMDD */
  startDate: number;
  /** 当月最后交易日 YYYYMMDD */
  endDate: number;
  /** 当月交易日数 */
  tradingDays: number;
}

/** 上市不满一年的公司，月 K 只有几根：三个月内给日 K，之后给周 K，从第一个交易日起 */
export interface EarlyBars {
  unit: 'day' | 'week';
  /** 形状同月 K，每根是一天或一周；month 是这根最后一个交易日所在的月份 */
  bars: MonthlyBar[];
  /** 最新收盘相对首日收盘 % */
  since: number;
}

export interface Stats {
  last: number;
  lastDate: number;
  d1: number;
  /** 上市不足 5 / 20 个交易日时为 null */
  d5: number | null;
  d20: number | null;
  /** 月级多周期涨跌幅 %：20D(1M) / 60D(3M) / 120D(6M) / 250D(1Y)，交易日不足为 null */
  m1: number | null;
  m3: number | null;
  m6: number | null;
  y1: number | null;
  /** 最新收盘在近 250 个交易日收盘区间内的百分位（0–100） */
  pos250: number;
  /** 近 60 个月的月 K 线，月份连续；中间缺月时只保留最近的连续一段 */
  monthlyBars: MonthlyBar[];
  month: MonthStats;
  /** 上市满一年后没有这一项 */
  early?: EarlyBars;
  ytd: number;
  /** 今年才上市：ytd 是从第一个交易日收盘算起的 */
  fromListing: boolean;
  /** 距 250 日最高收盘的回撤 */
  drawdown: number;
  /** 对 QQQ 的 250 日 beta */
  beta: number | null;
  spark: number[];
}

/** 月线尺度上的位置。全部用月收盘算，不含判断。 */
export interface MonthStats {
  /** 本月至今：最新收盘相对上月收盘 % */
  mtd: number | null;
  /** 3 / 12 / 36 个月前的月收盘至今 % */
  m3: number | null;
  m12: number | null;
  m36: number | null;
  /** 连续收涨（正）或收跌（负）的月数，含本月至今 */
  streak: number;
  /** 最新收盘相对近 10 个月月收盘均值的偏离 % */
  vsAvg10: number | null;
  /** 近 60 个月（不足则为全部）的最高、最低价及所在月份 */
  high: { value: number; month: string };
  low: { value: number; month: string };
  /** 距上述最高价 % */
  offHigh: number;
  /** 在上述最高、最低之间的位置 0–100 */
  pos: number;
  /** 近 12 个月相对纳指 100 的超额 %（百分点） */
  rel12: number | null;
  /** 有多少个月的历史（最多 60） */
  months: number;
}

export type ReactionLevel = 'strong' | 'mild' | 'none' | 'pending';

/** 多周期市场回响窗口：T+0 算法瞬时 / T+20 月度消化 / T+60 季度验证。 */
export type EchoHorizon = 't0' | 't20' | 't60';

/**
 * 多周期市场回响形态（纯统计分类，不含主观多空判断）：
 * - unfolding：距事件反应日不足 20 个交易日（或尚无有效反应）
 * - reverted：|z| >= 1.5 且 (z20 为 null 或与 z 反向或 |z20| < 0.7) —— 量化瞬时脉冲后回吐
 * - drift：|z| < 1.2 且 (|z20| >= 1.5 或 |z60| >= 1.5) —— 首日平淡但慢变量月级漂移
 * - confirmed：|z| >= 1.2 且 z20 与 z 同向且 |z20| >= 1.2 —— 首日与月度共振延续
 * - muted：满月后 T+0 与 T+20/T+60 均未达到上述显著偏离阈值
 */
export type EchoPattern = 'reverted' | 'drift' | 'confirmed' | 'muted' | 'unfolding';

export interface Reaction {
  asset: string;
  assetName: string;
  kind: 'equity' | 'rate';
  day: number | null;
  /** 股票：当日涨跌 %；利率：当日变动 bp */
  move: number | null;
  /** 股票：扣除 beta×Bench（硬件 SOXX / 云 QQQ）后的 T+0 超额 % */
  excess: number | null;
  /** 事件日对标基准：SOXX / QQQ / UST */
  benchmark?: string;
  /** 超额（或 bp 变动）除以此前 60 日的日波动 */
  z: number | null;
  level: ReactionLevel;
  /** 距事件反应日已经过的交易日数（尚未到反应日则为 0） */
  daysSince: number;
  /** 方案 A 客观后续上下文：严格 T+1..T+20 区间原始变动（不含 T+0，不做单事件因果归因） */
  post20Move?: number | null;
  /** T+1..T+20 窗口内同主体的其他账本事件数（显性提示归因重叠） */
  overlap20?: number;
  /** T+20 交易日累积变动（历史兼容字段） */
  move20: number | null;
  /** T+20 交易日扣除 beta×QQQ 后的累积超额 %（利率为 null） */
  excess20: number | null;
  /** T+20 标准化 z 值：累积超额（或 bp 变动）除以 sqrt(20) × 60 日残差标准差 */
  z20: number | null;
  /** T+60 交易日累积变动（股票 % / 利率 bp），交易日不足为 null */
  move60: number | null;
  /** T+60 交易日扣除 beta×QQQ 后的累积超额 %（利率为 null） */
  excess60: number | null;
  /** T+60 标准化 z 值：累积超额（或 bp 变动）除以 sqrt(60) × 60 日残差标准差 */
  z60: number | null;
  /** 多周期回响形态 */
  pattern: EchoPattern;
  /** 历史兼容字段（纯 EOD 收盘模式下始终为 undefined） */
  provisional?: boolean;
}

export interface ChangeView extends Change {
  reactions: Reaction[];
  /** 主标的的多周期回响形态（无反应标的时省略） */
  echoPattern?: EchoPattern;
  /** 归因提示：同日同标的有其他事件，或全市场异常波动 */
  attribution: string[];
  /** 自动收录的条目：还在可以移除的期限里 */
  auto?: boolean;
  /** 改变了什么：money 资金关系，number 核心数字，其余为空。月度摘要只看有值的 */
  weight?: 'money' | 'number';
}

export interface EntityView extends Entity {
  profile?: Profile;
  fundamentals?: Fundamentals;
  stats?: Stats;
  changeCount7d: number;
  changeCount30d: number;
}

export interface RatePoint { date: number; y5: number; y10: number; y30: number }

export interface RateStats {
  symbol: 'US5Y' | 'US10Y' | 'US30Y';
  name: string;
  last: number;
  lastDate: number;
  /** 近 20D / 60D / 120D / 250D 收益率变动（bp） */
  chg20bp: number | null;
  chg60bp: number | null;
  chg120bp: number | null;
  chg250bp: number | null;
  /** 最新收盘在近 250 个交易日高低区间内的百分位（0–100） */
  pos250: number;
  monthlyBars: MonthlyBar[];
}

/** 本月走到第几个交易日。只数已经收盘的。 */
export interface MonthClock {
  /** YYYY-MM */
  month: string;
  /** 本月全部交易日 YYYY-MM-DD */
  sessions: string[];
  /** 已收盘的交易日数 */
  done: number;
}

export interface RegimeSummary {
  /** YYYY-MM */
  asOfMonth: string;
  rate10y: {
    value: number | null;
    pos250: number | null;
    change60bp: number | null;
  };
  creditHyg: {
    value: number | null;
    pos250: number | null;
    drawdown: number | null;
  };
  loopSummary: {
    loopCount: number;
    relationCount: number;
    disclosedBn: number;
  };
  recentChanges30d: number;
  recentChanges7d: number;
  /** 近 14 天内改变核心指标或资金关系的结构变动条数 */
  structuralChanges14d: number;
  /** 近 7 天无新结构变化，或近 14 天结构变化 <= 1 */
  quietMode: boolean;
  /** 中性客观说明 */
  quietReason: string;
  /** 近 30 日客观账本结构汇总（方案 A：纯事实频度与 T+0 冲击统计，无伪独立归因） */
  ledger30d: {
    total: number;
    recent7d: number;
    shocks: number;
    flowCount: number;
    metricCount: number;
    majorCount: number;
  };
  /** 按每条有反应动态的主标的统计的回响分布（保留兼容） */
  echoStats: {
    total: number;
    reverted: number;
    drift: number;
    confirmed: number;
    muted: number;
    unfolding: number;
  };
}

export interface ThesisNote {
  /** YYYY-MM-DD */
  date: string;
  text: string;
}

export type GaugeMeasure = 'value' | 'growth' | 'yoy' | 'yoy3' | 'close' | 'vsAvg10' | 'm12' | 'rel3' | 'rel12';
/** 观测指标：越过 confirms 算印证，越过 breaks 算推翻。方向由两条线的大小决定。算法在 shared/gauges.ts */
export interface Gauge {
  id: string;
  /** 英文短名，如 Oracle 5Y CDS */
  label: string;
  /** 读数来自行情（US10Y、SOXX、CRWV…）、一个指标，或几个指标加总，三选一 */
  series?: string;
  metric?: string;
  sum?: string[];
  measure?: GaugeMeasure;
  /** rel3 / rel12 的对照，不写就是 QQQ */
  vs?: string;
  confirms: number;
  breaks: number;
  unit?: string;
  /** 为什么看它，一句话 */
  why: string;
  /** 两条阈值的依据：历史分布、公司口径或契约条款 */
  basis?: string;
  /** 单独一条越过推翻线就否定整个观点 */
  decisive?: boolean;
  /** 读数超过多少天算过期。过期的读数照常显示，但不计入结论 */
  maxAge?: number;
}

/** 论述里每个事实的出处，优先一手来源 */
export interface Evidence {
  /** 被支撑的事实，一句话，含口径 */
  claim: string;
  /** 数值，如 $390B */
  figure: string;
  /** 数据所属期间或日期 */
  asOf: string;
  publisher: string;
  url: string;
  /** filing 公司文件；official 官方统计或监管；market 行情计算；research 研究机构；media 具名媒体 */
  tier: 'filing' | 'official' | 'market' | 'research' | 'media';
  /** 口径差异、限制 */
  note?: string;
}
/** 用历史数据检验论述里的一个因果或领先关系 */
export interface HistoricalTest {
  question: string;
  method: string;
  /** 样本区间与次数 */
  sample: string;
  result: string;
  /** supports 支持；mixed 不充分；rejects 不支持 */
  verdict: 'supports' | 'mixed' | 'rejects';
  /** 局限 */
  limits: string;
  sources: { name: string; url: string }[];
}

/** 一条长期观点。状态不用人填，由 gauges 的读数推出来。 */
export interface Thesis {
  id: string;
  title: string;
  horizon: string;
  /** 论述，段落之间空一行 */
  statement: string;
  /** 什么情况说明我错了 */
  wrong: string;
  gauges: Gauge[];
  /** 几条指标越过推翻线，就算这个观点不成立 */
  breakAt: number;
  entities: string[];
  metrics: string[];
  changes: string[];
  calendar: string[];
  updatedAt: string;
  notes: ThesisNote[];
  evidence?: Evidence[];
  tests?: HistoricalTest[];
}

/** 周期盘的一格：一个月线尺度的问题，和回答它的几条指标 */
export interface CycleDial { id: string; label: string; question: string; /** 两头各叫什么：[推翻线那头, 印证线那头] */ ends: [string, string]; gauges: Gauge[] }

/** 公司介绍，写在 data/ledger/profiles.json */
export interface Profile {
  /** 做什么，两三句 */
  what: string;
  /** 钱从哪来：收入结构与付钱的人 */
  money: string;
  /** 在算力资金链上的位置：向谁付钱、从谁收钱、被谁卡住 */
  chain: string;
  /** 月线尺度上值得看的两三件事 */
  watch: string[];
  /** 核对过的几个事实 */
  facts: { k: string; v: string; asOf: string; url: string }[];
  updatedAt: string;
}

export interface MarketView { symbol: string; name: string; group: GroupId; stats: Stats }

export type MarketPhase = 'pre' | 'regular' | 'post' | 'overnight' | 'closed';

/** 实时报价（去实时化后保留类型兼容；EOD 模式下 Snapshot.quotes 为空对象）。 */
export interface LiveQuote { price: number; chg: number; unit: '%' | 'bp'; phase: MarketPhase; at: number }

// ---- 内容更新：模型读资讯、筛选、撰写，通过本地校验的条目直接收录 ----

/** 由谁来筛选和撰写：固定由本机 Antigravity 的 Neon 模型负责（保留旧值以兼容历史记录）。 */
export type DraftEngine = 'antigravity' | 'claude' | 'gemini';

/**
 * 一篇报道的去向。前七种由模型填，本地逐篇核对；open 是本地判的：
 * 模型没有表态，或表态核对不上（说留却没写出草稿、说记过却指不出是哪一条）。open 的报道下一轮重读。
 */
export type Verdict = 'keep' | 'same' | 'logged' | 'recap' | 'opinion' | 'routine' | 'offlist' | 'open';

/** 读过的一篇报道和它的去向。只留标题和链接，不留正文。 */
export interface ReadItem { id: string; at: number; entity: string; title: string; pub: string; url?: string; date: string; verdict: Verdict }

/** 断档：这几天报道不少，却超过一周没有新条目的主体。 */
export interface StaleEntity { entity: string; last: string | null; days: number | null; reports: number }

export interface CurateRun {
  at: number;
  /** 实际作答的通道 */
  engine: DraftEngine;
  model: string | null;
  /** 送去筛选的报道篇数 */
  candidates: number;
  drafted: number;
  /** 模型写了、但被本地规则拦下的条数 */
  rejected: number;
  /** 没有得到可核对去向的篇数：下一轮重读 */
  open?: number;
  /** 定时自动跑的 */
  auto?: boolean;
  /** 选中的通道没答完，由另一个通道完成 */
  fallback?: boolean;
  /** 这一轮收录的条数 */
  entered?: number;
  /** 没能写进账本、已丢弃的条数（本机留有记录） */
  dropped?: number;
  /** 这一轮没取到 K 线的标的数 */
  barsFailed?: number;
  error?: string;
}

export interface CurateState {
  engine: 'antigravity';
  model: string;
  antigravity: { available: boolean; reason?: string };
  /** 实时行情是否已连接：资讯和 K 线都从这里取 */
  connected: boolean;
  /** 一轮更新正在进行 */
  running: boolean;
  lastRun: CurateRun | null;
}

export interface Snapshot {
  meta: { asOf: string; asOfDate: number; generatedAt: string; live: boolean; liveAt: number | null; phase: MarketPhase; provisional: boolean };
  quotes: Record<string, LiveQuote>;
  entities: EntityView[];
  relations: Relation[];
  loops: Loop[];
  metrics: Metric[];
  feeds: FeedStatus[];
  changes: ChangeView[];
  officials: Official[];
  calendar: CalendarItem[];
  sources: Record<string, Source>;
  regime: RegimeSummary;
  clock: MonthClock;
  /** 纳指 100 的月 K，用作对照 */
  bench: MonthlyBar[];
  /** 只看行情的标的：各组 ETF、服务器与电力设备公司 */
  market: MarketView[];
  cycle: CycleDial[];
  theses: Thesis[];
  rates: {
    daily: RatePoint[];
    monthly: { y5: MonthlyBar[]; y10: MonthlyBar[]; y30: MonthlyBar[] };
    stats: { y5: RateStats | null; y10: RateStats | null; y30: RateStats | null };
    /** 已停用 5 分钟线；保留可选类型以兼容旧调用方 */
    intraday?: { t: number; y5: number; y10: number; y30: number }[];
  };
}
