// 公司标志：图形标志按面积取一样的分量；官方只有字标的（美光、英特尔、三星、MGX）放完整字标，撑满圆的宽度。不用首字母代替。
import { LOGOS } from '../../logos.ts';

export function Glyph({ id, x, y, size }: { id: string; x: number; y: number; size: number }) {
  const logo = LOGOS[id];
  if (!logo) return null; // 新主体要先在 logos.ts 补标志，npm run check 会提示
  const [, , w, h] = logo.vb;
  const s = logo.mark ? size * (Math.min(1.35, Math.sqrt(w / h)) || 1) * (logo.size ?? 1) : size * 1.6;
  return (
    <svg className="fl-logo" x={x - s / 2} y={y - s / 2} width={s} height={s} viewBox={logo.vb.join(' ')} aria-hidden="true">
      {logo.paths.map((p, i) => <path key={i} d={p.d} fillRule={p.evenodd ? 'evenodd' : undefined} opacity={p.soft ? 0.42 : undefined} />)}
    </svg>
  );
}
