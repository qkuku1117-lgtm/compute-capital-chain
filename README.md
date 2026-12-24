# 算力资金链 · Compute Capital Chain

**用月 K 的尺度看清算力这条资金链：钱从哪来、流向谁、我的判断还站不站得住。**

一块给个人投资者自己用的看板。跟量化拼速度没有胜算，个人的优势是**交易周期**和**交易自由度**，所以这里没有跳动的报价，只有收盘价、月线、资金关系，和一组写明依据与失效条件的长期观点。

- **在线只读快照**：https://compute-capital-chain.qkuku1117.workers.dev
- **技术栈**：TypeScript · React 18 · Vite 6 · Hono 4 · 零依赖手写 SVG · 自有字体 Longshot Deco · MCP (`@modelcontextprotocol/sdk`) · Cloudflare Workers

![算力资金链总览](docs/preview.png)

---

## 四条原则

1. **单位是月**。行情只用收盘价和月 K；总览只写这个月还剩几个交易日。
2. **判断要挂着读数**。每条观点有四到八条指标，每条指标有支持与失效两个阈值，并写明阈值依据。状态由读数推出，不手填；事实逐条列来源，涉及领先滞后或因果的说法附历史检验，不支持的结果照样列出。
3. **等一个月再看**。每件大事都会记下首日相对基准的表现和一个月后的表现，看它是走远了还是消退了。
4. **可以先不看价格**。顶栏一键遮住全站的价格、涨跌和收益率，先读事实再看市场。

---

## 六个栏目与公司详情

除 Map 与 Convictions 外，每页顶上一块深色版画，图案由当页数据画出来；下面是安静好读的资料区。设计规范见 [docs/DESIGN.md](docs/DESIGN.md)。

| 栏目 | 要回答的问题 | 内容 |
| --- | --- | --- |
| **Map** | 钱从谁流向谁？ | 资金地图、最大的几笔、循环融资 |
| **Convictions** | 观点是什么，依据是什么，什么数据会使其失效？ | 六条长期观点：论述、关键指标、失效条件、证据来源、历史检验、催化日程、复盘记录 |
| **Overview** | 周期处于什么位置？各条观点是否获得数据支持？ | 五个周期指标（Capex / End demand / Supply tightness / Financing conditions / Market trend）、观点的现状、各组领先与落后、本月资金与数字、下一次检验 |
| **Rates** | 资金的价格在往哪走？ | 美债月 K、曲线与利差、联储官员立场、算力链信用指标 |
| **Events** | 这个月真正改变了什么？ | 按月翻阅；资金与数字在前，上月大事一个月后的走势，其余按公司收起 |
| **Calendar** | 哪些日期会检验现有观点？ | 检验日与当前读数、按月日程、未定日期的收起 |
| **公司详情** | 公司的收入模式与当前位置？ | 在任何一页点公司名打开：公司介绍、大幅月 K（2 年 / 5 年）、资金关系、相关观点、事件、指标 |

行情按组看：Semis（SOXX）、Hardware、Power、Cloud、Neocloud、Frontier、Software（IGV）、Credit（HYG），以 Nasdaq 100 为参照。

### 资金地图：谁能上图

- **一家公司一个节点，不按业务拆分，也不贴身份标签。**
- **上图门槛**（满足其一）：在所处位置上是头部的出钱方或收钱方；或与图上已有节点之间有已披露的 ≥ $10 亿资金往来。
- **当前取舍**：存储与代工收录三星、SK 海力士、美光、台积电，英特尔保留；主权资本收录 MGX，与软银同组；不设电力 / 数据中心一栏。
- **名称**：界面上的公司名一律用英文；公司介绍用中文，数字都带来源链接。

---

## 算法与工程

- **两线指标（`shared/gauges.ts`）**：读数来自行情、一个指标或几个指标加总，可取最新值、环比、同比、与十个月均线的距离、相对基准的回报。三分之二以上支持且没有相反读数是 Supported，相反条数到门槛或决定性指标失效是 Invalidated，其余是 Inconclusive；过期读数标为 Stale，不参与判断。
- **公开数据（`server/filings.ts`、`official.ts`、`newsroom.ts`）**：SEC 公告与季度财务、FRED、台湾证交所月营收、公司与美联储新闻稿。免密钥、只读；取不到就保留原数，过期由有效期标出。清单见 `docs/DESIGN.md`。
- **事件之后（`server/compute.ts`）**：
  - **首日**：股票按事件发生时段（盘前 / 盘中 / 盘后）对齐首个反应交易日，扣除 `250D beta × QQQ` 后除以此前 60 日残差标准差得 `z`；利率按基点变动除以 60 日日波动率。
  - **一个月与三个月**：以 `N = 20 / 60` 交易日累积超额收益（或利率累积 bp 变动）除以 `√N × 60D 日标准差` 得到 `z20 / z60`。
  - **五种形态**：
    - `unfolding`（Too early）：距事件不足 20 个交易日；
    - `reverted`（Faded）：`|z| ≥ 1.5` 但 `z20` 反向或回落至 `|z20| < 0.7`；
    - `drift`（Moved later）：`|z| < 1.2` 但 `|z20| ≥ 1.5` 或 `|z60| ≥ 1.5`；
    - `confirmed`（Kept going）：`|z| ≥ 1.2` 且 `z20` 同向且 `|z20| ≥ 1.2`；
    - `muted`（Normal range）：满月后各窗口均未达显著偏离阈值。
- **零依赖原生 SVG 可视化（`src/charts.tsx` / `src/viz.tsx` / `src/views/flows/`）**：手写 `MonthlyKChart`（对数坐标、十个月均线、按月读数）、`EchoTrack`（首日、一个月、三个月）、历次读数柱、资金链图与各页版画；明暗双主题，绝不用红绿表示涨跌。
- **LLM 自动收录 + 确定性校验管线（`server/curate.ts` / `curate-core.ts`）**：定时抓取资讯并按慢周期筛选规则结构化抽取，仅收录真正改变关键数字、资金关系或核心主体重大事实的信息；所有输出经本地确定性校验（禁用主观多空词、原文核验、去重与 14 天一键撤销），配套 **24 篇回归评测样例**（`npm run cases`）。
- **本机 EOD 持久化 + 云端静态双模式**：本机通过只读 OAuth（`quote:read`）接入 moomoo MCP，仅做低频 EOD 收盘日线落盘，观点增删改与复盘笔记通过 `/api/theses` 原子写入 `data/ledger/theses.json`；云端静态版通过 `export-static` 预计算完整月 K、回响、Regime 与观点部署至 Cloudflare Workers，并在浏览器端通过 `localStorage` 覆写层支持本地编辑与 JSON 导出。

---

## 去实时化架构概览

```text
moomoo MCP (只读三接口: kline / news_search / EOD 收盘同步)
   │
   ▼
server/live.ts ──► 收盘日线 (data/series/*.json) + 每月补一次的十年月线 (data/monthly/*.json)
   │
   ▼
server/curate.ts ─► 定时/手动刷新 ─► LLM 慢变量抽取 ─► 本地确定性校验 ─► data/ledger/*.json
   │
   ▼
server/compute.ts ─► 近 60 个月月 K、月线位置、T+0/T+20/T+60 回响、动态分级 (money / number)、Regime 汇总
   │
   ├── 本机模式：Hono (127.0.0.1:8790) 托管 /api/snapshot、/api/theses CRUD + 低频变更流 + React SPA
   └── 云端模式：scripts/export-static.ts 预计算静态 JSON ─► Cloudflare Workers (dist-cloud/)
```

---

## 快速开始

```bash
npm install
npm run dev        # 开发模式：前端 http://localhost:5173 + API http://localhost:8790
```

常用命令：

| 命令 | 作用 |
| --- | --- |
| `npm run check` | 校验全部账本 JSON（含 `theses.json`）的结构、日期格式与交叉引用 |
| `npm run typecheck` | TypeScript 全局类型检查 |
| `npm run build` | 打包本机版前端产物 |
| `npm run build:cloud && npm run preview:cloud` | 导出含月 K / 观点的静态快照并在 `http://localhost:8791` 本地预览云端版 |
| `npm run deploy` | 自检、构建云端快照并部署到 Cloudflare Workers |

---

## 目录结构

```text
shared/               共享数据结构、两线指标与行情分组（MonthlyBar / EchoPattern / Gauge / Thesis / Profile 等）
server/               Hono 服务端：原子读写、月 K 与多周期回响引擎、EOD 同步通道、自动收录与校验
src/                  React 前端：六个栏目、公司档案、观点 Hook、原生 SVG 图；styles/ 每页一份样式，fonts/ 自有字体
scripts/              开发启动、全量校验脚本、回归评测、静态导出、本地服务管理、字体生成（font/build_deco.py）
data/ledger/          JSON 事实与决策层（entities / relations / metrics / changes / officials / calendar / sources / theses / cycle / profiles）
data/series/          各标的正式收盘日线
data/monthly/         各标的月线（最多十年，只存走完的月份）
data/fills/           moomoo 缺失的美债收益率月份，用美国财政部官方数据补上
public/               静态站配置（_headers、robots.txt）
docs/                 设计规范（DESIGN.md）、数据录入规程（INGEST.md）与界面预览图
```

> 说明：本机收盘行情同步与自动收录依赖用户个人的只读授权，凭证仅保存在本地 `.local/`（已 gitignore，不入库、不上传）。线上版仅包含静态收盘快照，不转发实时行情；项目内容仅供客观事实整理与个人复盘，不构成投资建议。
