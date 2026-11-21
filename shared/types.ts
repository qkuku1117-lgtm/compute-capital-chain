// 账本的数据结构。data/ledger/*.json 按这里的形状写，服务端和前端共用。

export type Layer = 'capital' | 'model' | 'cloud' | 'neocloud' | 'hardware' | 'chain';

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
  role: string;
}

/** 钱的流向：from 付钱 / 出资 / 担保，to 收钱 / 被投 / 被担保。 */
export type RelationKind = 'order' | 'equity' | 'credit' | 'rate';

export interface Relation {
  id: string;
  from: string;
  to: string;
  kind: RelationKind;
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
  history: MetricPoint[];
}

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

export interface Stats {
  last: number;
  lastDate: number;
  d1: number;
  d5: number;
  d20: number;
  ytd: number;
  /** 今年才上市：ytd 是从第一个交易日收盘算起的 */
  fromListing: boolean;
  /** 距 250 日最高收盘的回撤 */
  drawdown: number;
  /** 对 QQQ 的 250 日 beta */
  beta: number | null;
  spark: number[];
}

export type ReactionLevel = 'strong' | 'mild' | 'none' | 'pending';

export interface Reaction {
  asset: string;
  assetName: string;
  kind: 'equity' | 'rate';
  day: number | null;
  /** 股票：当日涨跌 %；利率：当日变动 bp */
  move: number | null;
  /** 股票：扣除 beta×QQQ 后的超额 % */
  excess: number | null;
  /** 超额（或 bp 变动）除以此前 60 日的日波动 */
  z: number | null;
  level: ReactionLevel;
  /** 用盘中实时价暂计，收盘后会被正式收盘价替换 */
  provisional?: boolean;
}

export interface ChangeView extends Change {
  reactions: Reaction[];
  /** 归因提示：同日同标的有其他事件，或全市场异常波动 */
  attribution: string[];
  /** 自动收录的条目：还在可以移除的期限里 */
  auto?: boolean;
}

export interface EntityView extends Entity {
  stats?: Stats;
  changeCount7d: number;
}

export interface RatePoint { date: number; y5: number; y10: number; y30: number }

export type MarketPhase = 'pre' | 'regular' | 'post' | 'overnight' | 'closed';

/** 实时报价。股票的 chg 是相对上一收盘的 %，收益率的 chg 是 bp。 */
export interface LiveQuote { price: number; chg: number; unit: '%' | 'bp'; phase: MarketPhase; at: number }

// ---- 内容更新：模型读资讯、筛选、撰写，通过本地校验的条目直接收录 ----

/** 由谁来筛选和撰写：本机的 Claude 订阅，或 Gemini API。 */
export type DraftEngine = 'claude' | 'gemini';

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
  engine: DraftEngine;
  claude: { available: boolean; reason?: string };
  gemini: { hasKey: boolean; model: string };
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
  changes: ChangeView[];
  officials: Official[];
  calendar: CalendarItem[];
  sources: Record<string, Source>;
  rates: { daily: RatePoint[]; intraday: { t: number; y5: number; y10: number; y30: number }[] };
}
