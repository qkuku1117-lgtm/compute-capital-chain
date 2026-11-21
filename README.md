# 算力资金链 · Compute Capital Chain

**只记事实变化，不下多空结论。**

一个追踪 **AI 算力资金链** 的全栈金融研究看板——聚焦谁出钱、谁下单、谁担保，以及资金的利率底价。区别于高频新闻流，一条信息只有改变了关键数字、资金关系或链上核心主体的重大事实，才会被收录为「动态」。

- **在线只读快照**：https://compute-capital-chain.qkuku1117.workers.dev
- **技术栈**：TypeScript · React 18 · Vite 6 · Hono 4 · 手写 SVG 可视化 · MCP (`@modelcontextprotocol/sdk`) · Cloudflare Workers

![算力资金链总览](docs/preview.png)

---

## 核心功能

| 视图 | 内容与设计 |
| --- | --- |
| **总览** | 四列资金流向图（资金成本 / AI Lab / 云巨头与 Neocloud / 硬件）、19 个主体（含 15 家单色矢量 Logo）与三种资金连线（订单 / 股权 / 信贷）；支持**循环交易**（两方与三方成圈）筛选与主体联动高亮。 |
| **动态** | 按日期倒序，单行折叠展示历次读数微型柱与市场反应强度；展开显示**来源 / 信息增量 / 市场反应 / 后续看点**四个结构化字段。 |
| **利率** | 政策利率、5/10/30 年期美债（日线与 5 分钟线）、信用利差（HYG）及美联储官员表态卡片。 |
| **日历** | 面向未来的关键催化日程，按「今天 / 未来 7 天 / 7 天之后 / 日期待定」分组。 |
| **主体档案** | 点击任意主体滑出右侧抽屉，聚合走势、相关动态、关键指标、资金往来与相关日程。 |

---

## 工程与设计亮点

- **量化市场反应模型（`server/compute.ts`）**：股票按事件发生时段（盘前 / 盘中 / 盘后）对齐交易日，扣除 `250 日 beta × QQQ` 后的超额收益再除以过去 60 日残差标准差得到 `z-score`；利率按基点变动除以 60 日波动率；自动识别同日多事件与大盘 2σ 异常并标注归因提示。
- **LLM 自动收录 + 确定性校验管线（`server/curate.ts` / `curate-core.ts`）**：定时抓取资讯并由大模型按规则筛选、结构化抽取，同时联动更新资金连线、官员表态与 IPO 进度；所有输出必须经过本地确定性校验（禁用多空主观用语、数字与信源原文核验、去重与 14 天一键还原），配套 **24 篇回归评测样例**（`npm run cases`）。
- **零依赖手写 SVG 可视化（`src/viz.tsx` / `charts.tsx` / `ChainMap.tsx`）**：历次读数柱、±3σ 波动尺、区间涨跌条、资金比例条与折线图均为原生 SVG；坚持中性黑白灰与四级字号（12 / 14 / 17 / 28），不用红绿色表示涨跌。
- **本机实时 + 云端静态双模式**：本机通过只读 OAuth（`quote:read`）接入 moomoo MCP，SSE 实时推送行情、盘中临时反应计算与收盘自动落盘；云端版通过 `export-static` 预计算快照并部署至 Cloudflare Workers，零服务端成本且完全隔离本机私有凭证。

---

## 架构概览

```text
moomoo MCP (只读三接口: snapshot / kline / news_search)
   │
   ▼
server/live.ts ──► 报价轮询、SSE 推送、日线与 5 分钟线落盘 (data/series, data/intraday)
   │
   ▼
server/curate.ts ─► 定时/全局刷新 ─► LLM 抽取 ─► 本地确定性校验 ─► data/ledger/*.json
   │
   ▼
server/compute.ts ─► 区间统计、250D Beta、残差 z-score、循环交易图谱
   │
   ├── 本机模式：Hono (127.0.0.1:8790) 托管 API + SSE + React SPA
   └── 云端模式：scripts/export-static.ts 生成静态 JSON ─► Cloudflare Workers (dist-cloud/)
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
| `npm run check` | 校验账本 JSON 的数据结构、日期格式与交叉引用 |
| `npm run typecheck` | TypeScript 全局类型检查 |
| `npm run build` | 打包本机版前端产物 |
| `npm run build:cloud && npm run preview:cloud` | 导出静态快照并在 `http://localhost:8791` 本地预览云端版 |
| `npm run deploy` | 自检、构建云端快照并部署到 Cloudflare Workers |

---

## 目录结构

```text
shared/types.ts       前后端共享数据结构定义
server/               Hono 服务端：数据读写、量化统计、实时通道、自动收录与校验
src/                  React 前端：总览图谱、四视图、主体档案、手写 SVG 组件与矢量 Logo
scripts/              开发启动、自检脚本、回归评测、静态导出、本地服务管理
data/ledger/          JSON 数据层（主体 / 关系 / 指标 / 动态 / 官员 / 日历 / 信源）
data/series/          23 个标的日线；data/intraday/ 美债 5 分钟线
public/               静态站配置（_headers、robots.txt）
docs/                 数据录入规程（INGEST.md）与界面预览图
```

> 说明：本机实时行情与自动收录依赖用户个人的只读授权，凭证仅保存在本地 `.local/`（已 gitignore，不入库、不上传）。线上版仅包含静态收盘快照，不转发实时行情；项目内容仅供信息整理，不构成投资建议。
