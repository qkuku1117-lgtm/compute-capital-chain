#!/usr/bin/env python3
"""Longshot Deco 字体生成器（原创，参数化）。

用法：python3 scripts/font/build_deco.py [输出目录]
默认输出 src/fonts/longshot-deco-{light,medium}.woff2

思路：每个字母由「等宽笔画」拼成（直线 + 椭圆弧），再做一次真正的布尔合并，
得到没有重叠的干净轮廓。字距按左右留白自动计算，再生成 kern。
依赖：fontTools、numpy、brotli。
"""
import math
import os
import sys

import numpy as np
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

UPM, CAP = 1000, 700
ASC, DESC = 850, -150  # 上下对称于大写字母中线（350），行内天然垂直居中
FAR = 5000

# ───────────────────────── 几何内核 ─────────────────────────
# 线段用 (p0,p1)，曲线用二次贝塞尔 (p0,c,p1)，都存成 numpy 数组


def V2(x, y):
    return np.array([float(x), float(y)])


def seg_pts(seg, t):
    t = np.asarray(t)[..., None]
    if len(seg) == 2:
        return seg[0] * (1 - t) + seg[1] * t
    return seg[0] * (1 - t) ** 2 + 2 * seg[1] * t * (1 - t) + seg[2] * t * t


def seg_der(seg, t):
    if len(seg) == 2:
        return seg[1] - seg[0]
    return 2 * (seg[1] - seg[0]) * (1 - t) + 2 * (seg[2] - seg[1]) * t


def seg_cut(seg, a, b):
    """取曲线 [a,b] 一段"""
    pa, pb = seg_pts(seg, a), seg_pts(seg, b)
    if len(seg) == 2:
        return np.array([pa, pb])
    c = (1 - a) * ((1 - b) * seg[0] + b * seg[1]) + a * ((1 - b) * seg[1] + b * seg[2])
    return np.array([pa, c, pb])


def cross(a, b):
    return a[0] * b[1] - a[1] * b[0]


def meet(p, u, q, v):
    """两条直线的交点"""
    d = cross(u, v)
    if abs(d) < 1e-9:
        return (p + q) / 2
    return p + u * (cross(q - p, v) / d)


class Shape:
    """一个封闭轮廓（非零环绕填充）"""

    def __init__(self, segs):
        self.segs = [np.array(s) for s in segs if np.hypot(*(s[-1] - s[0])) > 1e-6]
        pts = [seg_pts(s, np.arange(1 if len(s) == 2 else 48) / (1 if len(s) == 2 else 48)) for s in self.segs]
        self.poly = np.vstack(pts)

    def leaves(self):
        return [self]

    def has(self, p):
        a, b = self.poly, np.roll(self.poly, -1, 0)
        side = (b[:, 0] - a[:, 0]) * (p[1] - a[:, 1]) - (p[0] - a[:, 0]) * (b[:, 1] - a[:, 1])
        up = (a[:, 1] <= p[1]) & (b[:, 1] > p[1]) & (side > 0)
        dn = (a[:, 1] > p[1]) & (b[:, 1] <= p[1]) & (side < 0)
        return int(up.sum()) - int(dn.sum()) != 0


class Op:
    def __init__(self, kind, *kids):
        self.kind, self.kids = kind, kids

    def leaves(self):
        return [x for k in self.kids for x in k.leaves()]

    def has(self, p):
        if self.kind == "or":
            return any(k.has(p) for k in self.kids)
        if self.kind == "and":
            return all(k.has(p) for k in self.kids)
        return self.kids[0].has(p) and not any(k.has(p) for k in self.kids[1:])  # sub


def union(*k):
    return Op("or", *k)


def clip(*k):
    return Op("and", *k)


def minus(*k):
    return Op("sub", *k)


def crossings(s, r):
    """两段的交点参数 [(t,u)]"""
    if len(s) == 2 and len(r) == 2:
        u, v = s[1] - s[0], r[1] - r[0]
        d = cross(u, v)
        if abs(d) < 1e-9:
            return []
        w = r[0] - s[0]
        t, k = cross(w, v) / d, cross(w, u) / d
        return [(t, k)] if -1e-9 <= t <= 1 + 1e-9 and -1e-9 <= k <= 1 + 1e-9 else []
    n, m = (1 if len(s) == 2 else 24), (1 if len(r) == 2 else 24)
    A, B = seg_pts(s, np.linspace(0, 1, n + 1)), seg_pts(r, np.linspace(0, 1, m + 1))
    out = []
    for i in range(n):
        for j in range(m):
            u, v = A[i + 1] - A[i], B[j + 1] - B[j]
            d = cross(u, v)
            if abs(d) < 1e-12:
                continue
            w = B[j] - A[i]
            t, k = cross(w, v) / d, cross(w, u) / d
            if not (-0.02 <= t <= 1.02 and -0.02 <= k <= 1.02):
                continue
            t, k = (i + t) / n, (j + k) / m
            for _ in range(8):  # 牛顿迭代到精确交点
                f = seg_pts(s, t) - seg_pts(r, k)
                a, b = seg_der(s, t), -seg_der(r, k)
                det = cross(a, b)
                if abs(det) < 1e-9:
                    break
                t, k = t - cross(f, b) / det, k - cross(a, f) / det
            if -1e-6 <= t <= 1 + 1e-6 and -1e-6 <= k <= 1 + 1e-6:
                if np.hypot(*(seg_pts(s, t) - seg_pts(r, k))) < 1e-3:
                    out.append((t, k))
    return out


def on_param(seg, p):
    """点落在线段上时返回参数"""
    if len(seg) == 2:
        d = seg[1] - seg[0]
        t = float(np.dot(p - seg[0], d) / np.dot(d, d))
    else:
        ts = np.linspace(0, 1, 65)
        t = ts[np.argmin(((seg_pts(seg, ts) - p) ** 2).sum(1))]
        for _ in range(6):
            d = seg_der(seg, t)
            t = float(np.clip(t + np.dot(p - seg_pts(seg, t), d) / np.dot(d, d), 0, 1))
    if 0 < t < 1 and np.hypot(*(seg_pts(seg, t) - p)) < 0.01:
        return t
    return None


def resolve(node, name="?"):
    """布尔合并：只保留内外交界处的边，再首尾相接成轮廓"""
    segs = [s for lf in node.leaves() for s in lf.segs]
    cuts = [[0.0, 1.0] for _ in segs]
    box = [(s.min(0) - 0.5, s.max(0) + 0.5) for s in segs]
    for i in range(len(segs)):
        for j in range(i + 1, len(segs)):
            if (box[i][0] > box[j][1]).any() or (box[j][0] > box[i][1]).any():
                continue
            for t, k in crossings(segs[i], segs[j]):
                cuts[i].append(t)
                cuts[j].append(k)
            for a, b in ((i, j), (j, i)):
                for p in (segs[b][0], segs[b][-1]):
                    t = on_param(segs[a], p)
                    if t is not None:
                        cuts[a].append(t)
    keep, seen = [], set()
    for s, c in zip(segs, cuts):
        c = sorted(min(1.0, max(0.0, x)) for x in c)
        for a, b in zip(c, c[1:]):
            q = seg_cut(s, a, b)
            if np.hypot(*(q[-1] - q[0])) < 2e-2:
                continue
            m, d = seg_pts(q, 0.5), seg_der(q, 0.5)
            nrm = np.array([-d[1], d[0]]) / np.hypot(*d) * 0.04
            left, right = node.has(m + nrm), node.has(m - nrm)
            if left == right:
                continue
            if left:  # TrueType：填充在行进方向右侧
                q = q[::-1]
            key = (round(m[0] * 5), round(m[1] * 5))
            if any((key[0] + dx, key[1] + dy) in seen for dx in (-1, 0, 1) for dy in (-1, 0, 1)):
                continue
            seen.add(key)
            keep.append(q)
    loops = []
    while keep:
        cur = [keep.pop(0)]
        while np.hypot(*(cur[-1][-1] - cur[0][0])) > 0.2:
            end, d0 = cur[-1][-1], cur[-1][-1] - cur[-1][-2]
            cand = [(k, q) for k, q in enumerate(keep) if np.hypot(*(q[0] - end)) < 0.2]
            if not cand:
                raise SystemExit(f"{name}: 轮廓未闭合，断点 {end}")
            # 多选一时取最靠右的转向
            k = min(cand, key=lambda c: math.atan2(cross(d0, c[1][1] - c[1][0]), np.dot(d0, c[1][1] - c[1][0])))[0]
            cur.append(keep.pop(k))
        loops.append(tidy(cur))
    return [l for l in loops if l]


def tidy(loop):
    """合并共线的直线段"""
    changed = True
    while changed and len(loop) > 2:
        changed = False
        for i in range(len(loop)):
            a, b = loop[i], loop[(i + 1) % len(loop)]
            if len(a) == 2 and len(b) == 2:
                u, v = a[1] - a[0], b[1] - b[0]
                if abs(cross(u, v)) / (np.hypot(*u) * np.hypot(*v)) < 1e-4 and np.dot(u, v) > 0:
                    j = (i + 1) % len(loop)
                    loop[i] = np.array([a[0], b[1]])
                    loop.pop(j)
                    changed = True
                    break
    return loop


# ───────────────────────── 笔画 ─────────────────────────


class Path:
    """中心线：直线与椭圆弧；stroke() 向两侧平移成等宽笔画，折角做尖角斜接"""

    def __init__(self, x=None, y=None):
        self.p, self.parts = None if x is None else V2(x, y), []

    def to(self, x, y):
        q = V2(x, y)
        if np.hypot(*(q - self.p)) > 1e-6:
            u = (q - self.p) / np.hypot(*(q - self.p))
            self.parts.append(("L", [(self.p, u), (q, u)]))
            self.p = q
        return self

    def arc(self, cx, cy, rx, ry, a0, a1):
        """角度制，a1<a0 为顺时针；与上一段不相接时自动补直线"""
        sg = 1 if a1 > a0 else -1
        marks = {a0, a1}
        k = math.ceil(min(a0, a1) / 90) * 90
        while k < max(a0, a1):
            marks.add(k)
            k += 90
        marks = sorted(marks, reverse=sg < 0)
        ang = [marks[0]]
        for a, b in zip(marks, marks[1:]):
            n = max(1, math.ceil(abs(b - a) / 19))
            ang += [a + (b - a) * i / n for i in range(1, n + 1)]
        pts = []
        for a in ang:
            c, s = math.cos(math.radians(a)), math.sin(math.radians(a))
            tv = V2(-rx * s * sg, ry * c * sg)
            pts.append((V2(cx + rx * c, cy + ry * s), tv / np.hypot(*tv)))
        if self.p is not None:
            self.to(*pts[0][0])
        self.parts.append(("C", pts))
        self.p = pts[-1][0]
        return self

    def stroke(self, w, start="b", end="b"):
        """端头：b 垂直于笔画，h 水平切，v 垂直切"""
        sides = []
        for sg in (1, -1):
            segs = []
            for kind, pts in self.parts:
                off = [(p + V2(-t[1], t[0]) * sg * w / 2, t) for p, t in pts]
                part = []
                for (p, t), (q, u) in zip(off, off[1:]):
                    part.append([p, q] if kind == "L" else [p, meet(p, t, q, u), q])
                if segs and np.hypot(*(segs[-1][-1] - part[0][0])) > 1e-4:
                    a, b = segs[-1], part[0]
                    m = meet(a[-1], a[-1] - a[-2], b[0], b[1] - b[0])
                    if len(a) == 2 and len(b) == 2:
                        a[-1], b[0] = m, m
                    else:
                        segs += [[a[-1], m], [m, b[0]]]
                segs += part
            for cut, idx, pt in ((start, 0, self.parts[0][1][0]), (end, -1, self.parts[-1][1][-1])):
                if cut == "b":
                    continue
                ax, (p, t) = (1 if cut == "h" else 0), pt
                e = segs[idx][0 if idx == 0 else -1]
                e = e + t * ((p[ax] - e[ax]) / t[ax])
                segs[idx][0 if idx == 0 else -1] = e
            sides.append(segs)
        L, R = sides
        loop = L + [[L[-1][-1], R[-1][-1]]] + [s[::-1] for s in R[::-1]] + [[R[0][0], L[0][0]]]
        return Shape([np.array(s) for s in loop])


def poly(*pts):
    pts = [V2(*p) for p in pts]
    return Shape([np.array([a, b]) for a, b in zip(pts, pts[1:] + pts[:1])])


def rect(x0, y0, x1, y1):
    return poly((x0, y0), (x0, y1), (x1, y1), (x1, y0))


def ellipse(cx, cy, rx, ry):
    pts = Path().arc(cx, cy, rx, ry, 0, 360).parts[0][1]
    return Shape([np.array([p, meet(p, t, q, u), q]) for (p, t), (q, u) in zip(pts, pts[1:])])


def ring(cx, cy, rx, ry, w):
    """外径给定的环"""
    return minus(ellipse(cx, cy, rx, ry), ellipse(cx, cy, rx - w, ry - w))


def diag(x0, y0, x1, y1, w):
    """上下水平切口的斜笔；x0/x1 为切口中点"""
    return Path(x0, y0).to(x1, y1).stroke(w, "h", "h")


def hspan(dx, dy, w):
    """斜笔的水平切口宽度"""
    return w * math.hypot(dx, dy) / abs(dy)


def fit_diag(xl0, y0, xr1, y1, w, a=0, b=1):
    """斜笔，使底部切口左缘=xl0、顶部切口右缘=xr1（a/b 取反可换边）"""
    t = w
    for _ in range(40):
        c0 = xl0 + (t / 2 if a == 0 else -t / 2)
        c1 = xr1 + (-t / 2 if b == 1 else t / 2)
        t = hspan(c1 - c0, y1 - y0, w)
    return diag(c0, y0, c1, y1, w)


def zigzag(xs, w, tops, H=CAP, p=9):
    """V/W/A/M 的折线：xs 首尾为笔画外缘、中间为折点中心；tops[i] 为真表示该折点在上。
    首尾为水平切口，中间折点做尖角，尖端略微越线 p。"""
    n = len(xs)
    ys = [float(H) if t else 0.0 for t in tops]
    x0, x1 = xs[0], xs[-1]
    xs = list(xs)
    for _ in range(60):
        xs[0] = x0 + hspan(xs[1] - xs[0], ys[1] - ys[0], w) / 2
        xs[-1] = x1 - hspan(xs[-2] - xs[-1], ys[-2] - ys[-1], w) / 2
        for i in range(1, n - 1):
            a = V2(xs[i - 1] - xs[i], ys[i - 1] - ys[i])
            b = V2(xs[i + 1] - xs[i], ys[i + 1] - ys[i])
            a, b = a / np.hypot(*a), b / np.hypot(*b)
            half = math.acos(np.clip(np.dot(a, b), -1, 1)) / 2
            reach = w / 2 / math.sin(half)
            ys[i] = H + p - reach if tops[i] else -p + reach
    path = Path(xs[0], ys[0])
    for x, y in zip(xs[1:], ys[1:]):
        path.to(x, y)
    return path.stroke(w, "h", "h"), ys


# ───────────────────────── 字形 ─────────────────────────


def draw(s, waist, k, ov):
    """s 笔画粗细；waist 低腰线（横画中心，占大写高的比例）；k 窄字的放宽系数；ov 圆形越线"""
    H, h = CAP, s / 2
    W = round(H * waist)
    G = {}
    d = s * 0.97  # 斜笔略细，避免交汇处发黑
    X = lambda v: v * k  # 窄字宽度

    # 上大下小的两个碗：几乎所有窄字母共用
    ru, rl = (H - h - W) / 2, (W - h) / 2
    yu, yl = (H - h + W) / 2, (W + h) / 2

    # —— 圆形字母：同一个正圆
    R = H / 2 + ov
    c = R
    rc = R - h
    G["O"] = ring(c, 350, R, R, s)
    G["Q"] = union(ring(c, 350, R, R, s), Path(c + R * 0.30, 350 - R * 0.42).to(c + R * 0.98, 350 - R * 1.10).stroke(s))
    G["C"] = Path().arc(c, 350, rc, rc, 44, 316).stroke(s)
    G["G"] = union(
        minus(Path().arc(c, 350, rc, rc, 44, 372).stroke(s), rect(c + 60, W + h, FAR, 350 + rc * 0.45)),
        rect(c + 10, W - h, c + rc * 0.965, W + h),
    )
    wd = 610
    rd = H / 2 - h
    G["D"] = union(rect(0, 0, s, H), Path(h, H - h).to(wd - H / 2, H - h).arc(wd - H / 2, 350, rd, rd, 90, -90).to(h, h).stroke(s))

    # —— 直线窄字母
    we = X(330)
    G["E"] = union(rect(0, 0, s, H), rect(0, H - s, we, H), rect(0, 0, we, s), rect(0, W - h, we * 0.86, W + h))
    G["F"] = union(rect(0, 0, s, H), rect(0, H - s, we, H), rect(0, W - h, we * 0.86, W + h))
    G["L"] = union(rect(0, 0, s, H), rect(0, 0, X(315), s))
    wt = X(410)
    G["T"] = union(rect(0, H - s, wt, H), rect(wt / 2 - h, 0, wt / 2 + h, H))
    wh = 500 + (k - 1) * 300
    G["H"] = union(rect(0, 0, s, H), rect(wh - s, 0, wh, H), rect(0, W - h, wh, W + h))
    G["I"] = rect(0, 0, s, H)
    rj = X(270) / 2 - h
    G["J"] = Path(2 * rj + h, H).to(2 * rj + h, rj + h - ov).arc(rj + h, rj + h - ov, rj, rj, 0, -165).stroke(s)
    wu = wh
    ru_ = wu / 2 - h
    G["U"] = Path(h, H).to(h, ru_ + h - ov).arc(wu / 2, ru_ + h - ov, ru_, ru_, 180, 360).to(wu - h, H).stroke(s)

    # —— 碗形字母：上碗大、下碗小，腰线相接
    wp = X(375)
    xb = wp - h - ru  # 上碗圆心
    bowl = Path(h, H - h).to(xb, H - h).arc(xb, yu, ru, ru, 90, -90).to(h, W).stroke(s)
    G["P"] = union(rect(0, 0, s, H), bowl)
    G["R"] = union(rect(0, 0, s, H), bowl, diag(xb - s * 0.2, W, wp + X(12) - hspan(200, W, d) / 2, 0, d))
    xl = wp + X(22) - h - rl
    G["B"] = union(rect(0, 0, s, H), bowl, Path(h, W).to(xl, W).arc(xl, yl, rl, rl, 90, -90).to(h, h).stroke(s))
    # S：左上大半圆 + 右下小半圆，在腰线水平相切
    xs = h + ru
    lx = rl * 1.22
    ry = rl + ov / 2
    G["S"] = Path().arc(xs, yu + ov / 2, ru, ru + ov / 2, 42, 270).arc(
        xs, yl - ov / 2, lx, ry, 90, -90).arc(xs, yl - ov / 2, ru * 0.95, ry, -90, -146).stroke(s)

    # —— 斜线字母
    def vee(w, tops):
        return zigzag([0, w / 2, w], d, tops)

    wa = 560 + (k - 1) * 350
    body, ys = vee(wa, [0, 1, 0])
    f = W / ys[1]
    G["A"] = union(body, rect(wa / 2 * f, W - h, wa - wa / 2 * f, W + h))
    G["V"] = vee(wa - 10, [1, 0, 1])[0]
    ww = 900 + (k - 1) * 700
    G["W"] = zigzag([0, ww * 0.262, ww / 2, ww * 0.738, ww], d, [1, 0, 1, 0, 1])[0]
    wm = 680 + (k - 1) * 500
    G["M"] = union(rect(0, 0, s, H), rect(wm - s, 0, wm, H), zigzag([0, wm / 2, wm], d, [1, 0, 1])[0])
    wn = 540 + (k - 1) * 350
    G["N"] = union(rect(0, 0, s, H), rect(wn - s, 0, wn, H), fit_diag(wn, 0, 0, H, d, 1, 0))
    wk = X(390)
    j = s * 1.1
    tk = hspan(wk - j, W, d)
    G["K"] = union(rect(0, 0, s, H), clip(Path(wk - 34, H + 0).to(j, W).to(wk - tk / 2 + 12, 0).stroke(d, "h", "h"), rect(h, -FAR, FAR, FAR)))
    wx = 480 + (k - 1) * 350
    G["X"] = union(fit_diag(0, 0, wx - 14, H, d), fit_diag(wx, 0, 14, H, d, 1, 0))
    wy = 520 + (k - 1) * 350
    ty = hspan(wy / 2, H - W, d)
    G["Y"] = union(Path(ty / 2, H).to(wy / 2, W).to(wy - ty / 2, H).stroke(d, "h", "h"), rect(wy / 2 - h, 0, wy / 2 + h, W))
    wz = X(430)
    G["Z"] = union(rect(8, H - s, wz - 8, H), rect(0, 0, wz, s), fit_diag(0, s, wz - 8, H - s, d))

    # —— 数字
    digits(G, s, h, H, W, d, ov, k)
    marks(G, s, h, H, W, d, ov, k)
    return G


def tangent(px, py, cx, cy, r, side):
    """点到圆的切点；side=±1 选边，返回切点角度"""
    dx, dy = px - cx, py - cy
    L = math.hypot(dx, dy)
    return math.degrees(math.atan2(dy, dx) + side * math.acos(r / L))


def digits(G, s, h, H, W, d, ov, k):
    X = lambda v: v * k
    ru, rl = (H - h - W) / 2, (W - h) / 2
    yu, yl = (H - h + W) / 2, (W + h) / 2
    # 0：比 O 窄得多的椭圆
    G["0"] = ring(X(225), 350, X(225), 350 + ov, s)
    # 1：竖画加短旗
    f, m = X(118), 0.62
    yf = H - h * math.hypot(1, m)  # 旗的上缘正好落在竖画左上角
    G["1"] = union(rect(f, 0, f + s, H), clip(Path(f + h, yf + h * m).to(-FAR, yf - (FAR + f) * m).stroke(s), rect(0, -FAR, f + h, H)))
    # 2：上碗接切线斜笔
    r = ru - 4
    cx, cy = r + h + 6, H - h - r + ov
    wb = X(415)
    t = s
    for _ in range(30):  # 斜笔左缘对齐底横左端
        a = tangent(t / 2, s, cx, cy, r, 1)
        t = hspan(cx + r * math.cos(math.radians(a)) - t / 2, cy + r * math.sin(math.radians(a)) - s, s)
    G["2"] = union(Path().arc(cx, cy, r, r, 172, a).to(t / 2, s).stroke(s, "b", "h"), rect(0, 0, wb, s))
    # 3：两个碗，无竖画
    cx = ru + h - 26
    G["3"] = union(
        Path().arc(cx, yu + ov / 2, ru, ru + ov / 2, 146, -90).to(cx - 70, W).stroke(s),
        Path(cx - 70, W).to(cx, W).arc(cx, yl - ov / 2, rl * 1.5, rl + ov / 2, 90, -90).arc(
            cx, yl - ov / 2, ru * 0.95, rl + ov / 2, -90, -146).stroke(s),
    )
    # 4：闭口，横画落在腰线下方
    w4, y4 = X(440), W * 0.72
    xs = w4 - X(78) - s
    G["4"] = union(rect(xs, 0, xs + s, H), rect(0, y4 - h, w4, y4 + h), fit_diag(0, y4 + h, xs + s, H, d))
    # 5
    r5, x5 = ru, X(206) - h
    cx, cy = x5 + h, r5 + h - ov
    xl = cx - x5 * math.cos(math.radians(50)) - h  # 竖画左缘
    yin = cy + (r5 - h) * math.sqrt(1 - ((cx - xl - s) / (x5 - h)) ** 2)  # 竖画右缘与碗内缘的交点
    G["5"] = union(
        rect(xl, H - s, X(394), H),
        rect(xl, yin, xl + s, H),
        minus(Path().arc(cx, cy, x5, r5, 165, -148).stroke(s), rect(-FAR, cy, xl + s, yin), rect(-FAR, cy, xl, FAR)),
    )
    # 6 / 9：正圆碗 + 切线直笔，互为旋转
    r6 = ru
    cx, cy = r6 + h, r6 + h - ov
    tx = X(350)
    a = tangent(tx, H, cx, cy, r6, 1)
    p = (cx + r6 * math.cos(math.radians(a)), cy + r6 * math.sin(math.radians(a)))
    G["6"] = union(ring(cx, cy, r6 + h, r6 + h, s), Path(*p).to(tx, H).stroke(s, "b", "h"))
    G["9"] = union(ring(cx, H - cy, r6 + h, r6 + h, s), Path(2 * cx - p[0], H - p[1]).to(2 * cx - tx, 0).stroke(s, "b", "h"))
    w7 = X(400)
    G["7"] = union(rect(0, H - s, w7, H), fit_diag(X(82), 0, w7, H - s, d))
    # 8
    c8 = X(212)
    G["8"] = union(ring(c8, yu + ov / 2, c8 - 8, ru + h + ov / 2, s), ring(c8, yl - ov / 2, c8, rl + h + ov / 2, s))


def marks(G, s, h, H, W, d, ov, k):
    X = lambda v: v * k
    dot = round(s * 1.35)
    y0 = 310  # 运算符与连字符的中线
    sq = lambda x, y, z=dot: rect(x, y, x + z, y + z)
    G["period"] = sq(0, 0)
    comma = lambda x, y: poly((x, y), (x, y + dot), (x + dot, y + dot), (x + dot, y), (x + dot * 0.42, y - dot * 1.15), (x - dot * 0.02, y - dot * 1.15), (x + dot * 0.42, y))
    G["comma"] = comma(0, 0)
    mid = 400
    G["colon"] = union(sq(0, 0), sq(0, mid))
    G["semicolon"] = union(comma(0, 0), sq(0, mid))
    q = lambda x: poly((x, H), (x + dot, H), (x + dot * 0.75, H - 190), (x + dot * 0.25, H - 190))
    G["quotesingle"] = q(0)
    G["quotedbl"] = union(q(0), q(dot * 2))
    qr = lambda x: comma(x, H - dot)
    ql = lambda x: Op("or", rot(comma(0, 0), x, H))
    G["quoteright"], G["quoteleft"] = qr(0), ql(0)
    G["quotedblright"], G["quotedblleft"] = union(qr(0), qr(dot * 1.9)), union(ql(0), ql(dot * 1.9))
    G["hyphen"] = rect(0, y0 - h, 190, y0 + h)
    G["endash"] = rect(0, y0 - h, 340, y0 + h)
    G["emdash"] = rect(0, y0 - h, 620, y0 + h)
    m = 190
    G["minus"] = rect(0, y0 - h, 2 * m, y0 + h)
    G["plus"] = union(rect(0, y0 - h, 2 * m, y0 + h), rect(m - h, y0 - m, m + h, y0 + m))
    g = m * 0.76
    G["multiply"] = union(Path(m - g, y0 - g).to(m + g, y0 + g).stroke(s), Path(m - g, y0 + g).to(m + g, y0 - g).stroke(s))
    e = 40 + s
    G["equal"] = union(rect(0, y0 + e - s, 2 * m, y0 + e), rect(0, y0 - e, 2 * m, y0 - e + s))
    G["less"] = Path(2 * m, y0 + 185).to(s * 0.8, y0).to(2 * m, y0 - 185).stroke(d, "v", "v")
    G["greater"] = Path(0, y0 + 185).to(2 * m - s * 0.8, y0).to(0, y0 - 185).stroke(d, "v", "v")
    A = 100
    G["asciitilde"] = Path().arc(A, y0 - 40, A, A * 0.9, 160, 48).to(
        A + A * math.cos(math.radians(48)) + 85, y0 + 40 - A * 0.9 * math.sin(math.radians(48))
    ).arc(A + 2 * A * math.cos(math.radians(48)) + 85, y0 + 40, A, A * 0.9, 228, 340).stroke(s)
    rp = 100 + s * 0.75
    wp = 640 + (k - 1) * 500
    G["percent"] = union(ring(rp, H - rp + 4, rp, rp, s), ring(wp - rp, rp - 4, rp, rp, s), fit_diag(wp * 0.17, 0, wp * 0.83, H, d))
    xs = h + (H - h - W) / 2
    G["dollar"] = union(G["S"], rect(xs - h, H - h, xs + h, H + 88), rect(xs - h, -88, xs + h, h))
    # &：上小圆、下碗，一笔绕成
    r1, c1 = 118, (236, H - h - 118 + ov)
    r2, c2 = (W + 30) / 2, (h + (W + 30) / 2, h + (W + 30) / 2 - ov)
    foot = (X(500) - s * 0.6, 0)
    a1 = tangent(foot[0], foot[1], c1[0], c1[1], r1, -1)
    D = math.hypot(c2[0] - c1[0], c2[1] - c1[1])
    base = math.degrees(math.atan2(c2[1] - c1[1], c2[0] - c1[0]))
    b = math.degrees(math.acos((r1 + r2) / D))
    aa = base + b
    G["ampersand"] = Path(*foot).arc(c1[0], c1[1], r1, r1, a1 + 360, aa).arc(
        c2[0], c2[1], r2, r2, aa + 180, 315).to(X(455), c2[1] - c2[0] + X(455) - r2 * math.sqrt(2)).stroke(s, "h", "b")
    G["slash"] = fit_diag(0, -60, 330, H + 60, d)
    pr = 520
    G["parenleft"] = Path().arc(pr, 350, pr - h, 560, 138, 222).stroke(s)
    G["parenright"] = Path().arc(0, 350, pr - h, 560, 42, -42).stroke(s)
    # ?：上碗收到竖笔
    r = 165
    cx, cy = r + h, H - h - r + ov
    G["question"] = union(Path().arc(cx, cy, r, r, 168, -90).stroke(s), rect(cx - h, 190, cx + h, cy - r + h), sq(cx - dot / 2, 0))
    G["exclam"] = union(rect(dot / 2 - h, 190, dot / 2 + h, H), sq(0, 0))
    G["periodcentered"] = sq(0, y0 - dot / 2)
    rb = 95 + s * 0.2
    G["bullet"] = ellipse(rb, y0, rb, rb)
    wn = 520
    bar = lambda x: diag(x, 0, x + 110, H, d)
    G["numbersign"] = union(bar(120), bar(300), rect(30, 470 - h, wn + 10, 470 + h), rect(0, 230 - h, wn - 20, 230 + h))
    ro = 105 + s * 0.4
    G["degree"] = ring(ro, H - ro + 4, ro, ro, s * 0.95)
    G["triagup"] = poly((0, 40), (240, 500), (480, 40))
    G["triagdn"] = poly((0, 500), (480, 500), (240, 40))
    # 箭头：等宽线 + 直角尖
    L, a = 560, 170
    tip = s / math.sqrt(2)
    G["arrowright"] = union(rect(0, y0 - h, L - tip, y0 + h), Path(L - tip - a, y0 + a).to(L - tip, y0).to(L - tip - a, y0 - a).stroke(s))
    G["arrowleft"] = union(rect(tip, y0 - h, L, y0 + h), Path(tip + a, y0 + a).to(tip, y0).to(tip + a, y0 - a).stroke(s))
    x = a + tip / 2 + 4
    yt, yb = y0 + L / 2, y0 - L / 2
    G["arrowup"] = union(rect(x - h, yb, x + h, yt - tip), Path(x - a, yt - tip - a).to(x, yt - tip).to(x + a, yt - tip - a).stroke(s))
    G["arrowdown"] = union(rect(x - h, yb + tip, x + h, yt), Path(x - a, yb + tip + a).to(x, yb + tip).to(x + a, yb + tip + a).stroke(s))


def rot(shape, x, top):
    """逗号旋转 180° 得到左引号；左上角对齐 (x, top)"""
    p = -shape.poly
    p = p - np.array([p[:, 0].min() - x, p[:, 1].max() - top])
    return poly(*p)


CMAP = {
    "period": ".", "comma": ",", "colon": ":", "semicolon": ";", "quotesingle": "'", "quotedbl": '"',
    "quoteright": "’", "quoteleft": "‘", "quotedblleft": "“", "quotedblright": "”", "hyphen": "-‐‑",
    "endash": "–", "emdash": "—", "minus": "−", "plus": "+", "multiply": "×", "equal": "=", "asciitilde": "~",
    "less": "<", "greater": ">", "percent": "%", "dollar": "$", "ampersand": "&", "slash": "/", "parenleft": "(",
    "parenright": ")", "question": "?", "exclam": "!", "periodcentered": "·", "bullet": "•", "numbersign": "#",
    "degree": "°", "triagup": "▲", "triagdn": "▼", "arrowright": "→", "arrowleft": "←", "arrowup": "↑", "arrowdown": "↓",
}
DIG = dict(zip("0123456789", "zero one two three four five six seven eight nine".split()))

# ───────────────────────── 字距 ─────────────────────────
ROWS = np.arange(5, CAP, 10)


def profile(loops):
    """每一行最左 / 最右的墨迹位置，无墨为 nan；上下各取一点邻域，避免贴角"""
    ys = np.arange(-155, 860, 5)
    lo, hi = np.full(len(ys), np.inf), np.full(len(ys), -np.inf)
    for loop in loops:
        for s in loop:
            p = seg_pts(s, np.linspace(0, 1, 2 if len(s) == 2 else 24))
            for a, b in zip(p, p[1:]):
                y0, y1 = sorted((a[1], b[1]))
                m = (ys >= y0 - 1e-6) & (ys <= y1 + 1e-6)
                if not m.any():
                    continue
                if y1 - y0 < 1e-6:
                    lo[m], hi[m] = np.minimum(lo[m], min(a[0], b[0])), np.maximum(hi[m], max(a[0], b[0]))
                else:
                    x = a[0] + (b[0] - a[0]) * (ys[m] - a[1]) / (b[1] - a[1])
                    lo[m], hi[m] = np.minimum(lo[m], x), np.maximum(hi[m], x)
    L, Rr = [], []
    for y in ROWS:
        m = np.abs(ys - y) <= 55
        L.append(lo[m].min())
        Rr.append(hi[m].max())
    return np.array(L), np.array(Rr)


def force(gap, soft, p):
    gap = np.maximum(gap, 0)
    return np.where(np.isfinite(gap), (gap + soft) ** -p, 0).mean()


def solve(fn, target, lo, hi):
    """单调递减函数求根"""
    for _ in range(40):
        m = (lo + hi) / 2
        lo, hi = (m, hi) if fn(m) > target else (lo, m)
    return (lo + hi) / 2


def build(name, weight, s, waist, k, ov, stem_gap, out):
    raw = draw(s, waist, k, ov)
    G = {DIG.get(n, n): resolve(g, n) for n, g in raw.items()}
    soft, pw = 30, 2.0
    target = force(np.full(len(ROWS), float(stem_gap)), soft, pw)
    prof, adv, shift = {}, {}, {}
    for n, loops in G.items():
        xs = np.vstack([q for l in loops for q in l])[:, 0]
        x0, x1 = xs.min(), xs.max()
        L, R = profile(loops)
        half = stem_gap / 2
        if L.min() == np.inf:
            L, R = np.full(len(ROWS), x0), np.full(len(ROWS), x1)
        # 与「竖墙」相邻时达到同样的疏密 → 得到两侧留白
        lsb = solve(lambda b: force(b + half + (L - x0), soft, pw), target, -half, half)
        rsb = solve(lambda b: force(b + half + (x1 - R), soft, pw), target, -half, half)
        if n in FIXED_SB or not n.isalpha() or len(n) > 1 and n not in DIG.values():
            lsb = rsb = max(FIXED_SB.get(n, 0.62) * half, 0)
        lsb, rsb = max(lsb, 6), max(rsb, 6)
        shift[n] = round(lsb) - x0
        adv[n] = round(lsb + (x1 - x0) + rsb)
        prof[n] = (L + shift[n], R + shift[n])
    # 等宽数字
    tn = [DIG[c] for c in "0123456789"]
    tw = max(adv[n] for n in tn)
    # kern：按同一疏密模型求每一对的修正
    kern = {}
    caps = [chr(65 + i) for i in range(26)]
    punct = ["period", "comma", "hyphen", "endash", "quoteright", "quotesingle", "slash", "percent", "dollar", "minus", "plus", "colon", "ampersand"]
    pool = caps + tn + punct
    for a in pool:
        for b in pool:
            if a in punct and b in punct:
                continue
            dots = ("period", "comma", "colon")
            if (a in dots and b not in "TVWYU") or (b in dots and a not in ("P", "F", "T", "V", "W", "Y", "seven")):
                continue  # 小数点两侧保持固定留白，读数不粘连
            ga = adv[a] - prof[a][1]
            gb = prof[b][0]
            gap = ga + gb
            if not np.isfinite(gap).any():
                v = -60 if (a in punct) != (b in punct) else 0
            else:
                v = solve(lambda x: force(gap + x, soft, pw), target, -220, 80)
                near = gap[np.isfinite(gap)].min()
                v = max(v, stem_gap * 0.64 - near)  # 最近距离下限
            v = max(-150, min(40, v)) * KERN_STRENGTH
            if a in punct or b in punct or a in tn and b in tn:
                v = min(v, 0) if a in punct or b in punct else max(-60, v)
            if a == "seven" and b in dots:
                v = -38  # 7. 只略收，给后面的数字留位置
            elif {a, b} & {"minus", "plus", "endash", "hyphen"} and {a, b} & set(tn):
                v = max(v, -14)  # 正负号、区间号与数字保持清楚
            if abs(v) >= 7:
                kern[a, b] = round(v)
    write_font(name, weight, s, G, shift, adv, kern, tw, tn, stem_gap, out)
    return G, adv, kern


FIXED_SB = {"period": 0.62, "comma": 0.62, "colon": 0.7, "semicolon": 0.7, "slash": 0.25, "emdash": 0.5}
KERN_STRENGTH = 0.85


def pen_glyph(loops, dx):
    pen = TTGlyphPen(None)
    for loop in loops:
        r = lambda p: (int(round(p[0] + dx)), int(round(p[1])))
        ops, last = [], r(loop[0][0])
        first = last
        for q in loop:
            e = r(q[-1])
            if e == last:
                continue
            ops.append((r(q[1]), e) if len(q) == 3 else (e,))
            last = e
        if ops and len(ops[-1]) == 1 and ops[-1][0] == first:
            ops.pop()
        pen.moveTo(first)
        for o in ops:
            pen.qCurveTo(*o) if len(o) == 2 else pen.lineTo(o[0])
        pen.closePath()
    return pen.glyph()


def write_font(style, weight, s, G, shift, adv, kern, tw, tn, gap, out):
    names = [".notdef", "space"] + list(G) + [n + ".tnum" for n in tn]
    glyphs = {".notdef": pen_glyph(resolve(minus(rect(0, 0, 400, 700), rect(s, s, 400 - s, 700 - s))), 50), "space": TTGlyphPen(None).glyph()}
    metrics = {".notdef": 500, "space": round(gap * 2.05)}
    for n, loops in G.items():
        glyphs[n], metrics[n] = pen_glyph(loops, shift[n]), adv[n]
    for n in tn:
        glyphs[n + ".tnum"], metrics[n + ".tnum"] = pen_glyph(G[n], shift[n] + (tw - adv[n]) / 2), tw
    cmap = {0x20: "space", 0xA0: "space"}
    for i in range(26):
        cmap[65 + i] = cmap[97 + i] = chr(65 + i)
    for c, n in DIG.items():
        cmap[ord(c)] = n
    for n, cs in CMAP.items():
        for ch in cs:
            cmap[ord(ch)] = n
    fb = FontBuilder(UPM, isTTF=True)
    fb.setupGlyphOrder(names)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    gt = fb.font["glyf"]
    fb.setupHorizontalMetrics({n: (metrics[n], getattr(gt[n], "xMin", 0) if gt[n].numberOfContours else 0) for n in names})
    fb.setupHorizontalHeader(ascent=ASC, descent=DESC, lineGap=0)
    fam = "Longshot Deco"
    fb.setupNameTable({
        "familyName": f"{fam} {style}", "styleName": "Regular", "typographicFamily": fam, "typographicSubfamily": style,
        "uniqueFontIdentifier": f"LongshotDeco-{style};1.0", "fullName": f"{fam} {style}", "psName": f"LongshotDeco-{style}", "version": "Version 1.000",
    })
    fb.setupOS2(
        version=4, usWeightClass=weight, fsSelection=0x40 | 0x80, sTypoAscender=ASC, sTypoDescender=DESC, sTypoLineGap=0,
        usWinAscent=ASC, usWinDescent=-DESC, sCapHeight=CAP, sxHeight=CAP, achVendID="LSHT", fsType=0,
    )
    fb.setupPost(underlinePosition=-80, underlineThickness=s, keepGlyphNames=False)
    fea = ["languagesystem DFLT dflt;", "languagesystem latn dflt;", "feature tnum {"]
    fea += [f"  sub {n} by {n}.tnum;" for n in tn] + ["} tnum;", "feature kern {"]
    fea += [f"  pos {a} {b} {v};" for (a, b), v in sorted(kern.items())] + ["} kern;"]
    addOpenTypeFeaturesFromString(fb.font, "\n".join(fea))
    fb.font["head"].fontRevision = 1.0
    fb.font["head"].created = fb.font["head"].modified = 3880000000  # 固定时间戳，产物可复现
    fb.font.recalcTimestamp = False
    fb.font.flavor = "woff2"
    path = os.path.join(out, f"longshot-deco-{style.lower()}.woff2")
    fb.save(path)
    print(f"{path}  {os.path.getsize(path) / 1024:.1f} KB  字形 {len(names)}  kern {len(kern)}  tnum {tw}")


# ───────────────────────── 两个字重 ─────────────────────────
WEIGHTS = {
    "Light": dict(weight=300, s=42, waist=0.38, k=1.0, ov=9, stem_gap=146),
    "Medium": dict(weight=500, s=74, waist=0.39, k=1.09, ov=8, stem_gap=150),
}

if __name__ == "__main__":
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, "src", "fonts")
    os.makedirs(out, exist_ok=True)
    for style, p in WEIGHTS.items():
        build(style, out=out, **p)
