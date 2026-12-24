// 地图的几何：一列一层，从左到右是出资方与终端客户、前沿模型、云、芯片、代工与存储；手机上转九十度，一行一层。
// 一笔钱是一条带子，宽度就是金额，从付钱的一头淡入，到收钱的一头收成尖。跨层的带子从牌子之间的空隙穿过去。
import type { EntityView, Layer, Relation } from '../../../shared/types.ts';

export type P = [number, number];
/** 金额的刻度（十亿美元）。手机上只画不小于一格的往来 */
export const UNIT = 10;
/** 桌面上每一格金额的带宽 */
export const BAND = 1.15;
export const threads = (r: Relation) => (r.amountBn === undefined ? 1 : Math.max(1, Math.round(r.amountBn / UNIT)));

const TIER: Partial<Record<Layer, number>> = { capital: 0, demand: 0, model: 1, cloud: 2, neocloud: 2, hardware: 3, fab: 4 };
/** Google 既是云厂商也是前沿模型开发商（Gemini），图上和 OpenAI、Anthropic 并列；它收的订单、出的资金照画 */
const tierOf = (e: EntityView) => (e.id === 'googl' ? 1 : TIER[e.layer]);
const HEADS = ['Capital providers', 'Frontier models', 'Cloud', 'Semiconductors', 'Foundry and memory'];
/** 利率源头固定排在最前，按传导的先后 */
const RATES = ['fed', 'ust', 'credit', 'pcredit'];

export interface Spot { e: EntityView; /** 前沿模型三家，画成大牌 */ lab: boolean; /** 第几列（手机上第几行） */ row: number; x: number; y: number; /** 矩形的半宽、半高 */ hw: number; hh: number; /** 高亮时金额写在牌子上方、下方，还是代替牌子里的读数 */ sums: 'above' | 'below' | 'inside' }
export interface Strand { r: Relation; n: number; /** 带宽 */ w: number; d: string; mid: string; /** 只有尖，点线用 */ tip: string; /** 付钱、收钱两头，渐变用 */ ends: [P, P]; pts: P[] }
export interface Head { text: string; x: number; y: number; w: number }
export interface Fan { W: number; H: number; compact: boolean; /** 牌子是横的（标志在左）还是竖的（标志在上） */ wide: boolean; spots: Spot[]; strands: Strand[]; heads: Head[] }

const dist = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const f = (n: number) => n.toFixed(1);
const sum = (l: number[]) => l.reduce((s, v) => s + v, 0);

// 以下坐标都是 [m, c]：m 沿着资金走的方向，c 沿着同一层排开的方向。桌面 m 是横轴，手机 m 是纵轴。
interface Slot { row: number; m: number; c: number; hm: number; hc: number }
interface Plan { H: number; slots: Map<string, Slot[]>; heads: Head[]; /** 每一层可以站人、过线的范围 */ span: [number, number] }

/** 可以互相换位的一组。利率源头不换；出资方和客户各自成组 */
function poolsOf(entities: EntityView[], linked: Set<string>) {
  const pools = new Map<string, EntityView[]>();
  for (const e of [...entities].sort((a, b) => a.order - b.order)) {
    const t = tierOf(e);
    if (t === undefined || !linked.has(e.id)) continue;
    const k = RATES.includes(e.id) ? 'rates' : t === 0 ? e.layer : `t${t}`;
    pools.set(k, [...(pools.get(k) ?? []), e]);
  }
  pools.get('rates')?.sort((a, b) => RATES.indexOf(a.id) - RATES.indexOf(b.id));
  return pools;
}

function planWide(W: number, size: (k: string) => number): Plan {
  const wide = W >= 1040;
  const [hw, hh] = wide ? [77, 27] : [47, 39];
  const [lw, lh] = wide ? [77, 68] : [54, 70];
  const top = 62;
  const gap = wide ? 15 : 12;
  const split = 58;
  // 模型到云这一段往来最多，列距给得最宽
  const free = W - hw * 10;
  const x = (t: number) => hw + t * hw * 2 + free * [0, 0.21, 0.57, 0.8, 1][t];
  const slots = new Map<string, Slot[]>();
  // 第一列最长，由它定高度
  let c = top;
  const stack = (k: string) => { slots.set(k, Array.from({ length: size(k) }, () => { const s = { row: 0, m: x(0), c: c + hh, hm: hw, hc: hh }; c += hh * 2 + gap; return s; })); };
  stack('rates');
  stack('capital');
  const cut = c - gap + split;
  c = cut;
  stack('demand');
  const H = c - gap + 6;
  const room = H - 6 - top;
  const column = (t: number, most: number, lift: number) => {
    const n = size(`t${t}`);
    const [hm, hc] = t === 1 ? [lw, lh] : [hw, hh];
    const g = Math.min(most, (room - n * hc * 2) / Math.max(1, n - 1));
    const all = n * hc * 2 + (n - 1) * g;
    const from = top + (room - all) * lift + hc;
    slots.set(`t${t}`, Array.from({ length: n }, (_, i) => ({ row: t, m: x(t), c: from + i * (hc * 2 + g), hm, hc })));
  };
  column(1, 104, 0.5);
  column(2, 76, 0.5);
  // 右下角留给所选公司的缩样图
  column(3, 84, 0.3);
  column(4, 72, 0.24);
  const heads = HEADS.map((text, t) => ({ text, x: x(t), y: 14, w: hw * 2 }));
  if (size('demand')) heads.push({ text: 'Customers', x: x(0), y: cut - 14, w: hw * 2 });
  return { H, slots, heads, span: [top - 8, H] };
}

function planTall(W: number, size: (k: string) => number): Plan {
  const [hm, hc] = [37, 42];
  const lab: P = [43, 44];
  const slots = new Map<string, Slot[]>();
  const pitch = 128;
  let m = 41;
  let row = 0;
  const line = (n: number, half: P, reach: number) => {
    const edge = W / 2 - half[1];
    const l = Array.from({ length: n }, (_, i) => ({ row, m, c: W / 2 + (n === 1 ? 0 : (i / (n - 1) - 0.5) * 2 * Math.min(edge, reach)), hm: half[0], hc: half[1] }));
    row += 1;
    m += pitch;
    return l;
  };
  const rates = size('rates');
  const funds = size('capital') + size('demand');
  // 美联储、美债一行；两类信贷和其余出资方一行
  const first = line(Math.min(2, rates), [hm, hc], 68);
  const second = line(Math.max(0, rates - 2) + funds, [hm, hc], W);
  // 私募信贷站在美联储下方、信贷站在美债下方，两条传导线不交叉
  slots.set('rates', [...first, ...second.slice(0, Math.max(0, rates - 2)).reverse()]);
  slots.set('capital', second.slice(Math.max(0, rates - 2)).slice(0, size('capital')));
  slots.set('demand', second.slice(Math.max(0, rates - 2) + size('capital')));
  slots.set('t1', line(size('t1'), lab, W));
  // 云厂商两家、三家交替成行，跨层的线才有空隙可走
  const cloud: Slot[] = [];
  for (let left = size('t2'), i = 0; left > 0; i++) { const n = Math.min(left, i % 2 ? 3 : 2); cloud.push(...line(n, [hm, hc], n === 2 ? 84 : W)); left -= n; }
  slots.set('t2', cloud);
  for (const k of ['t3', 't4']) {
    const l: Slot[] = [];
    for (let left = size(k); left > 0; left -= 3) l.push(...line(Math.min(3, left), [hm, hc], left === 2 ? 84 : W));
    slots.set(k, l);
  }
  return { H: m - pitch + hm + 24, slots, heads: [], span: [-10, W + 10] };
}

/** 换位搜索：让有往来的公司靠得近，金额越大越要近；同一列里不相邻的往来要绕路，尽量避免 */
function arrange(pools: Map<string, EntityView[]>, slots: Map<string, Slot[]>, relations: Relation[]) {
  const at = new Map<string, Slot>();
  const put = () => pools.forEach((l, k) => l.forEach((e, i) => at.set(e.id, slots.get(k)![i])));
  put();
  const links = relations.filter((r) => at.has(r.from) && at.has(r.to));
  const cost = () => sum(links.map((r) => {
    const a = at.get(r.from)!;
    const b = at.get(r.to)!;
    const dc = Math.abs(a.c - b.c);
    const detour = a.row === b.row ? Math.max(0, dc - (a.hc + b.hc) * 1.6) * 1.5 : Math.abs(a.m - b.m) * 0.6;
    return (0.6 + Math.sqrt(threads(r)) * (r.amountBn ? 1 : 0.6)) * (dc + detour);
  }));
  const free = [...pools].filter(([k]) => k !== 'rates').map(([, l]) => l);
  const settle = () => {
    put();
    let best = cost();
    for (let pass = 0; pass < 8; pass++) {
      let moved = false;
      for (const l of free) for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) {
        [l[i], l[j]] = [l[j], l[i]];
        put();
        const c = cost();
        if (c < best - 0.01) { best = c; moved = true; } else { [l[i], l[j]] = [l[j], l[i]]; put(); }
      }
      if (!moved) break;
    }
    return best;
  };
  // 只从一种起点出发容易停在不够好的排法上，固定换几种起点再取最好的
  let best = settle();
  let keep = free.map((l) => [...l]);
  for (let t = 1; t <= 6; t++) {
    free.forEach((l) => { l.push(...l.splice(0, (t * 3) % l.length)); if (t % 2) l.reverse(); });
    const c = settle();
    if (c < best - 0.01) { best = c; keep = free.map((l) => [...l]); }
  }
  free.forEach((l, i) => l.splice(0, l.length, ...keep[i]));
  put();
  return at;
}

/** 线束接在牌子的一条边上。side：'+' '-' 是资金方向上的两边，'^' 'v' 是排列方向上的两边 */
type Side = '+' | '-' | '^' | 'v';
interface Port { side: Side; key: number; i: number; w: number; off: number; k: number }
interface Pass { row: number; c: number; /** 穿过这一层时牌子有多厚 */ hm: number; m: number }
interface Way { r: Relation; n: number; w: number; a: Slot; b: Slot; pass: Pass[]; pa: Port; pb: Port; i: number }

export function buildFan(entities: EntityView[], relations: Relation[], W: number): Fan {
  const compact = W < 700;
  // 手机上只画至少有一根实线（$10B）的公司，其余在下面的清单里
  const linked = new Set(relations.filter((r) => !compact || r.kind === 'rate' || (r.amountBn ?? 0) >= UNIT).flatMap((r) => [r.from, r.to]));
  const pools = poolsOf(entities, linked);
  const size = (k: string) => pools.get(k)?.length ?? 0;
  const plan = compact ? planTall(W, size) : planWide(W, size);
  const at = arrange(pools, plan.slots, relations);
  const T = (m: number, c: number): P => (compact ? [c, m] : [m, c]);

  const rows = new Map<number, Slot[]>();
  for (const s of at.values()) rows.set(s.row, [...(rows.get(s.row) ?? []), s]);
  rows.forEach((l) => l.sort((a, b) => a.c - b.c));

  const bandOf = (r: Relation) => Math.max(1.3, ((r.amountBn ?? 0) / UNIT) * (compact ? 0.75 : BAND));
  const wayW = (w: number) => w + (compact ? 4 : 7);

  // 每一层的空隙：牌子之间，以及头尾之外
  const gaps = new Map<number, { c: number; room: number; used: number }[]>();
  rows.forEach((l, k) => {
    const edges = [plan.span[0], ...l.flatMap((s) => [s.c - s.hc, s.c + s.hc]), plan.span[1]];
    const g = [];
    for (let i = 0; i < edges.length; i += 2) if (edges[i + 1] - edges[i] > 12) g.push({ c: (edges[i] + edges[i + 1]) / 2, room: edges[i + 1] - edges[i] - 8, used: 0 });
    gaps.set(k, g);
  });

  const index = new Map(relations.map((r, i) => [r, i]));
  const ways: Way[] = [];
  // 大的先挑空隙，挤满了后来的就换一处
  for (const r of [...relations].sort((a, b) => threads(b) - threads(a))) {
    const a = at.get(r.from);
    const b = at.get(r.to);
    if (!a || !b) continue;
    const n = threads(r);
    const w = bandOf(r);
    const i = index.get(r)!;
    const dir = Math.sign(b.row - a.row);
    const pass: Pass[] = [];
    for (let k = a.row + dir; dir && k !== b.row; k += dir) {
      const g = gaps.get(k);
      if (!g?.length) continue;
      const from = pass.at(-1)?.c ?? a.c;
      const price = (x: (typeof g)[number]) => Math.abs(x.c - from) + Math.abs(x.c - b.c) + Math.max(0, x.used + wayW(w) - x.room) * 8;
      const pick = g.reduce((m, x) => (price(x) < price(m) ? x : m));
      pick.used += wayW(w);
      const s = rows.get(k)![0];
      pass.push({ row: k, c: pick.c, hm: s.hm, m: s.m });
    }
    const port = (side: Side, key: number): Port => ({ side, key, i, w: w + (compact ? 3 : 5), off: 0, k: 1 });
    let pa: Port;
    let pb: Port;
    if (dir) {
      pa = port(dir > 0 ? '+' : '-', pass[0]?.c ?? b.c);
      pb = port(dir > 0 ? '-' : '+', pass.at(-1)?.c ?? a.c);
    } else {
      const l = rows.get(a.row)!;
      const down = b.c > a.c;
      if (Math.abs(l.indexOf(a) - l.indexOf(b)) === 1) { pa = port(down ? 'v' : '^', 0); pb = port(down ? '^' : 'v', 0); }
      else { const side = a.row === 0 || a.row === 4 ? '-' : '+'; pa = port(side, b.c); pb = port(side, a.c); }
    }
    ways.push({ r, n, w, a, b, pass, pa, pb, i });
  }

  // 同一条边上的线束按去向排开，居中；太宽就一起压窄
  const sides = new Map<string, { s: Slot; l: Port[] }>();
  const ids = new Map([...at.values()].map((s, i) => [s, i]));
  for (const w of ways) for (const [s, p] of [[w.a, w.pa], [w.b, w.pb]] as [Slot, Port][]) {
    const key = `${ids.get(s)}${p.side}`;
    if (!sides.has(key)) sides.set(key, { s, l: [] });
    sides.get(key)!.l.push(p);
  }
  sides.forEach(({ s, l }) => {
    const room = (l[0].side === '+' || l[0].side === '-' ? s.hc : s.hm) * 2 - 8;
    const k = Math.min(1, room / sum(l.map((p) => p.w)));
    l.sort((a, b) => a.key - b.key || a.i - b.i);
    let o = -(sum(l.map((p) => p.w)) * k) / 2;
    for (const p of l) { p.k = k; p.off = o + (p.w * k) / 2; o += p.w * k; }
  });
  // 同一处空隙里的线束并排走，先后按两头的高低
  const lanes = new Map<string, { w: Way; p: Pass }[]>();
  for (const w of ways) for (const p of w.pass) { const key = `${p.row}:${p.c}`; lanes.set(key, [...(lanes.get(key) ?? []), { w, p }]); }
  lanes.forEach((l) => {
    const rank = ({ w }: { w: Way }) => w.a.c + w.pa.off + w.b.c + w.pb.off;
    l.sort((p, q) => rank(p) - rank(q) || p.w.i - q.w.i);
    const g = gaps.get(l[0].p.row)!.find((x) => x.c === l[0].p.c)!;
    const widths = l.map(({ w }) => wayW(w.w));
    const k = Math.min(1, g.room / sum(widths));
    let o = -(sum(widths) * k) / 2;
    l.forEach(({ p }, j) => { p.c += o + (widths[j] * k) / 2; o += widths[j] * k; });
  });

  type Seg = [P, P, P, P];
  const strands: Strand[] = ways.map(({ r, n, w, a, b, pass, pa, pb }) => {
    const wb = w * pb.k;
    // 收钱的一头收成尖：带子越宽尖越长，细线另给一个小箭头的宽度
    const tipL = 5 + Math.max(wb, 4) * 0.5;
    /** 边上的一点：离边 out，顺着边偏 o */
    const on = (s: Slot, p: Port, out: number, o: number): P => {
      if (p.side === '+' || p.side === '-') { const d = p.side === '+' ? 1 : -1; return [s.m + d * (s.hm + out), s.c + p.off + o]; }
      const d = p.side === 'v' ? 1 : -1;
      return [s.m + p.off + o, s.c + d * (s.hc + out)];
    };
    /** 离中线 o（带宽的几分之几）的一条边 */
    const one = (o: number): Seg[] => {
      const start = on(a, pa, 0, o * w * pa.k);
      const end = on(b, pb, tipL, o * wb);
      if (a.row === b.row) {
        if (pa.side === '^' || pa.side === 'v') { const c = (start[1] + end[1]) / 2; return [[start, [start[0], c], [end[0], c], end]]; }
        const d = pa.side === '+' ? 1 : -1;
        const h = d * (22 + Math.min(W < 1040 ? 12 : 34, Math.abs(end[1] - start[1]) * 0.12) + Math.abs(pa.off) * 0.4);
        const m = (d > 0 ? Math.max(start[0], end[0]) : Math.min(start[0], end[0])) + h;
        return [[start, [m, start[1]], [m, end[1]], end]];
      }
      const dir = Math.sign(b.row - a.row);
      // 穿过一层时只在正中定一个点，两边一路弯过去，不走直线再拐弯
      const pts: { p: P; hm: number }[] = [{ p: start, hm: 0 }, ...pass.map((p) => ({ p: [p.m, p.c + o * w] as P, hm: p.hm })), { p: end, hm: 0 }];
      return pts.slice(1).map((q, i): Seg => {
        const p = pts[i];
        const dc = q.p[1] - p.p[1];
        const free = Math.abs(q.p[0] - p.p[0]) - p.hm - q.hm;
        // 陡的一段里，靠外的边晚一点转弯，带子才不会变细
        const off = (i === 0 ? pa.off * 0.6 : i === pts.length - 2 ? -pb.off * 0.3 : 0) + o * w;
        const lean = Math.min(1, Math.abs(dc) / (free * 1.5 || 1)) * Math.sign(dc);
        const shift = dir * Math.max(-free * 0.36, Math.min(free * 0.36, off * lean));
        const reach = (hm: number) => hm * 0.92 + free * (p.hm || q.hm ? 0.56 : 0.5);
        return [p.p, [p.p[0] + dir * reach(p.hm) - shift, p.p[1]], [q.p[0] - dir * reach(q.hm) - shift, q.p[1]], q.p];
      });
    };
    const at2 = ([m, v]: P) => { const [x, y] = T(m, v); return `${f(x)} ${f(y)}`; };
    const run = (segs: Seg[]) => segs.map(([, c, d, q]) => `C${at2(c)} ${at2(d)} ${at2(q)}`).join('');
    const path = (segs: Seg[]) => `M${at2(segs[0][0])}${run(segs)}`;
    const back = (segs: Seg[]) => [...segs].reverse().map(([p, c, d, q]): Seg => [q, d, c, p]);
    const wing = Math.max(0, 3 - wb / 2);
    const near = one(-0.5);
    const far = back(one(0.5));
    const tip = `${at2(on(b, pb, tipL, -wb / 2 - wing))}L${at2(on(b, pb, 1, 0))}L${at2(on(b, pb, tipL, wb / 2 + wing))}`;
    const band = `${path(near)}L${tip}L${at2(far[0][0])}${run(far)}Z`;
    const centre = one(0);
    const pts: P[] = centre.flatMap(([p, c, d, q]) => Array.from({ length: 12 }, (_, i): P => {
      const t = (i + 0.5) / 12;
      const u = 1 - t;
      const v = [0, 1].map((k) => u * u * u * p[k] + 3 * u * u * t * c[k] + 3 * u * t * t * d[k] + t * t * t * q[k]);
      return T(v[0], v[1]);
    }));
    return { r, n, w, pts, d: band, mid: path(centre), tip: `M${tip}Z`, ends: [T(...on(a, pa, 0, 0)), T(...on(b, pb, 0, 0))] };
  });

  const spots: Spot[] = [...pools].flatMap(([k, l]) => l.map((e): Spot => {
    const s = at.get(e.id)!;
    const [x, y] = T(s.m, s.c);
    const [hw, hh] = T(s.hm, s.hc);
    const lab = k === 't1';
    return { e, lab, row: s.row, x, y, hw, hh, sums: !compact && s.row === 0 ? 'inside' : lab || (!compact && y - hh < 58) || (compact && s.row === 0) ? 'below' : 'above' };
  })).sort((a, b) => a.y - b.y || a.x - b.x);

  return { W, H: plan.H, compact, wide: !compact && W >= 1040, spots, strands, heads: plan.heads };
}

export interface Tag { r: Relation; x: number; y: number }
/** 给大额资金流找一处写金额的空地：不压公司、不压别的金额 */
export function placeTags(fan: Fan, picked: Relation[]): Tag[] {
  const boxes: [number, number, number, number][] = fan.spots.map((s) => [s.x - s.hw - 6, s.y - s.hh - 6, s.hw * 2 + 12, s.hh * 2 + 12]);
  const hit = (a: number[], b: number[]) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  const W = fan.compact ? 60 : 62;
  const H = fan.compact ? 20 : 24;
  return picked.flatMap((r) => {
    const s = fan.strands.find((x) => x.r === r);
    if (!s) return [];
    let best = s.pts[Math.floor(s.pts.length / 2)];
    let score = Infinity;
    s.pts.forEach((at, i) => {
      const p: P = [Math.min(fan.W - W / 2, Math.max(W / 2, at[0])), at[1]];
      const box = [p[0] - W / 2, p[1] - H / 2, W, H];
      // 也别写在别的大线束上，否则分不清是谁的
      const others = picked.reduce((n, q) => (q === r ? n : n + fan.strands.filter((x) => x.r === q).reduce((m, x) => m + x.pts.filter((o) => dist(o, p) < 20 + x.n * 0.4).length, 0)), 0);
      const c = boxes.reduce((n, b) => n + hit(box, b), 0) + others * 60 + Math.abs((i + 0.5) / s.pts.length - 0.52) * 260;
      if (c < score) { score = c; best = p; }
    });
    // 太短的线束写不下就不写，清单里有
    if (boxes.reduce((n, b) => n + hit([best[0] - W / 2, best[1] - H / 2, W, H], b), 0) > W * H * 0.15) return [];
    boxes.push([best[0] - W / 2, best[1] - H / 2, W, H]);
    return [{ r, x: best[0], y: best[1] }];
  });
}
