// 回归样例：把 data/curation-cases.json 里的报道摘要交给模型，看应留的有没有漏。
// 不连 moomoo，不改账本和草稿。两个通道都能跑：npm run cases（两个都跑）、npm run cases claude、npm run cases gemini。
// 跑之前先把这些事对应的条目从账本副本里拿掉（只在内存里），否则模型会说“已经记过”。
import fs from 'node:fs';
import path from 'node:path';
import type { DraftEngine, Session } from '../shared/types.ts';
import { askClaude, askGemini, buildDrafts, buildPrompt, type Candidate } from '../server/curate-core.ts';
import { DATA, loadLedger } from '../server/store.ts';

interface Case {
  id: string; event?: string; expect: 'keep' | 'drop'; why: string; hint: string; pub: string; date: string; session: Session; title: string; text: string;
  /** 应当跟着改的那条资金关系的 id */
  flow?: string;
  /** 应当接上表态的那位官员的姓 */
  speaker?: string;
  /** 应当跟着改的 IPO 进度：步骤名（如“定价”），或“区间”表示发行价区间 */
  ipo?: string;
}
const spec = JSON.parse(fs.readFileSync(path.join(DATA, 'curation-cases.json'), 'utf8')) as { today: string; hide: string[]; cases: Case[] };

const asked = process.argv.slice(2).filter((a): a is DraftEngine => a === 'claude' || a === 'gemini');
const engines: DraftEngine[] = asked.length ? asked : ['claude', 'gemini'];

const L = loadLedger();
const hidden = new Set(spec.hide);
const hiddenSrc = new Set(L.changes.filter((c) => hidden.has(c.id)).map((c) => c.src));
L.changes = L.changes.filter((c) => !hidden.has(c.id));
for (const m of L.metrics) m.history = m.history.filter((h) => !hiddenSrc.has(h.src));
// 回归样例基准日是 2026-11-15（Anthropic 上市前），在内存副本里还原其 IPO 状态，保证 ant-range / ant-book 样例仍能验证 IPO 联动。
const ant = L.entities.find((e) => e.id === 'anthropic');
if (ant && !ant.ipo) {
  delete ant.ticker;
  delete ant.listed;
  ant.ipo = {
    ticker: 'ANT', exchange: '纳斯达克', range: '$70–$78', src: 'ant-s1-fox',
    steps: [
      { label: '招股书', date: '2026-10-26', src: 'ant-s1-fox' },
      { label: '路演', date: '2026-11-09', src: 'ant-s1-fox' },
      { label: '定价', date: '2026-11-18', expected: true },
      { label: '交易', date: '2026-11-19', expected: true },
    ],
  };
}

const cands: Candidate[] = spec.cases.map((c, i) => ({
  n: i + 1, newsId: `case-${c.id}`, hint: c.hint, title: c.title, pub: c.pub,
  time: Date.parse(`${c.date}T12:00:00-05:00`), date: c.date, session: c.session, text: c.text,
}));
const { system, input } = buildPrompt(L, cands, spec.today);
const LABEL = { keep: '留下', same: '同一件事', logged: '已记过', recap: '行情', opinion: '观点', routine: '例行', offlist: '无关', open: '没有去向' } as const;

let failed = false;
for (const engine of engines) {
  const t0 = Date.now();
  let built: ReturnType<typeof buildDrafts>;
  let model: string;
  try {
    const res = engine === 'claude' ? await askClaude(system, input) : await askGemini(system, input);
    model = res.model;
    built = buildDrafts(res.output, cands, L, engine, model);
  } catch (err) {
    console.log(`\n${engine}：没有跑完：${String(err instanceof Error ? err.message : err)}`);
    failed = true;
    continue;
  }
  const secs = Math.round((Date.now() - t0) / 1000);
  const count = (id: string) => built.drafts.filter((d) => d.newsId === `case-${id}`).length;
  const groups = new Map<string, Case[]>();
  for (const c of spec.cases) groups.set(c.event ?? c.id, [...(groups.get(c.event ?? c.id) ?? []), c]);
  let missed = 0, extra = 0, open = 0, mustKeep = 0, mustDrop = 0, unlinked = 0;
  console.log(`\n${engine}（${model}，${secs} 秒）`);
  for (const [, members] of groups) {
    const keep = members.some((c) => c.expect === 'keep');
    const n = members.reduce((k, c) => k + count(c.id), 0);
    const verdicts = members.map((c) => LABEL[built.verdicts.get(cands.find((x) => x.newsId === `case-${c.id}`)!.n) ?? 'open']);
    const isOpen = verdicts.includes('没有去向');
    let mark = '✓';
    let note = '';
    if (keep) { mustKeep++; if (n === 0) { missed++; mark = '✗'; note = '漏掉'; } else if (n > 1) note = `多写 ${n - 1} 条`; }
    else { mustDrop++; if (n > 0) { extra++; mark = '△'; note = '多留'; } }
    if (isOpen) { open++; if (mark === '✓') mark = '✗'; note = [note, '没有去向'].filter(Boolean).join('，'); }
    console.log(`  ${mark} ${keep ? '应留' : '应丢'}｜${members[0].why}｜${members.map((c) => c.id).join(' + ')}｜${verdicts.join(' + ')}${note ? `｜${note}` : ''}`);
    for (const c of members) {
      const mine = built.drafts.filter((x) => x.newsId === `case-${c.id}`);
      for (const d of mine) console.log(`      → ${d.change.entity}｜${d.change.title}${d.flow ? `｜连线 ${d.flow.id ?? `${d.flow.from} → ${d.flow.to}（新）`}：${d.flow.label}` : ''}${d.speaker ? `｜官员 ${d.speaker.name}${d.speaker.zh ? `（新：${d.speaker.zh}，${d.speaker.role}）` : ''}` : ''}${d.ipo ? `｜IPO ${[...d.ipo.steps.map((x) => `${x.label} ${x.date}${x.done ? '' : ' 预计'}`), ...(d.ipo.range ? [`区间 ${d.ipo.range}`] : [])].join('、')}` : ''}`);
      // 联动：条目留下了，连线或官员记录却没带出来，也算没做到
      if (!mine.length) continue;
      if (c.flow && !mine.some((d) => d.flow?.id === c.flow)) { unlinked++; console.log(`      ✗ 连线 ${c.flow} 没有跟着改`); }
      if (c.speaker && !mine.some((d) => d.speaker?.name.endsWith(c.speaker!))) { unlinked++; console.log(`      ✗ ${c.speaker} 的表态没有接上`); }
      const ipoHit = (d: (typeof mine)[number]) => (c.ipo === '区间' ? Boolean(d.ipo?.range) : Boolean(d.ipo?.steps.some((x) => x.label === c.ipo)));
      if (c.ipo && !mine.some(ipoHit)) { unlinked++; console.log(`      ✗ IPO 进度（${c.ipo}）没有跟着改`); }
      if (!c.ipo && mine.some((d) => d.ipo)) { unlinked++; console.log('      ✗ 不该动 IPO 进度'); }
    }
  }
  for (const r of built.rejected) console.log(`  拦下：${r.title}（${r.reason}）`);
  console.log(`  应留 ${mustKeep} 件，留下 ${mustKeep - missed}，漏 ${missed}；应丢 ${mustDrop} 件，多留 ${extra}；没有去向 ${open}；联动缺失 ${unlinked}`);
  if (missed || open || unlinked) failed = true;
}
process.exit(failed ? 1 : 0);
