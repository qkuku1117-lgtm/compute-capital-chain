// Deco 版画的共用零件。版画 = 每页顶上那块深色刊头：线刻图案 + 金属字标题 + 本页最要紧的几个读数。
import type { CSSProperties, ReactNode } from 'react';

/** 通栏刊头。title 同时是切换视图后的焦点落点。art 铺满整块，画在文字下面。 */
export function Plate({ title, art, className, style, children }: { title: ReactNode; art?: ReactNode; className?: string; style?: CSSProperties; children?: ReactNode }) {
  return (
    <header className={`plate${className ? ` ${className}` : ''}`} style={style}>
      {art && <div className="plate-art" aria-hidden="true">{art}</div>}
      <div className="plate-in">
        <h1 id="view-heading" tabIndex={-1} className="plate-title">{title}</h1>
        {children}
      </div>
    </header>
  );
}

/** 一个读数：小标签 + 大数字 + 一行补充 */
export function Fig({ k, v, s, href, title }: { k: ReactNode; v: ReactNode; s?: ReactNode; href?: string; title?: string }) {
  const body = (
    <>
      <span className="fig-k">{k}</span>
      <span className="fig-v">{v}</span>
      {s !== undefined && s !== null && <span className="fig-s">{s}</span>}
    </>
  );
  return href ? <a className="fig" href={href} title={title}>{body}</a> : <div className="fig" title={title}>{body}</div>;
}

/** 资料区的一个栏目：Oxford 双线 + 几何大写标题 + 右侧控件 */
export function Sec({ id, title, count, aside, className, children }: { id: string; title: ReactNode; count?: ReactNode; aside?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={`sec${className ? ` ${className}` : ''}`} aria-labelledby={id}>
      <div className="sec-head">
        <h2 id={id} className="title">{title}{count !== undefined && <span className="count">{count}</span>}</h2>
        {aside && <div className="sec-aside">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

/** 极坐标取点：角度 0° 朝上，顺时针 */
export const polar = (cx: number, cy: number, r: number, deg: number): [number, number] => {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
};

/** 标记：一根长蜡烛升过三道弧。弧是靶环，也是地平线上的日出 */
export function Mark({ size = 30 }: { size?: number }) {
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs><linearGradient id="mark-g" gradientUnits="userSpaceOnUse" x1="0" y1="4" x2="0" y2="58"><stop offset="0" stopColor="#FBE8BC" /><stop offset=".5" stopColor="#E9C583" /><stop offset="1" stopColor="#C99650" /></linearGradient></defs>
      <path fill="url(#mark-g)" d="M4.50,52A27.5,27.5 0 0 1 23.80,25.75V30.08A23.4,23.4 0 0 0 8.60,52ZM59.50,52A27.5,27.5 0 0 0 40.20,25.75V30.08A23.4,23.4 0 0 1 55.40,52ZM11.80,52A20.2,20.2 0 0 1 23.80,33.54V37.11A17,17 0 0 0 15.00,52ZM52.20,52A20.2,20.2 0 0 0 40.20,33.54V37.11A17,17 0 0 1 49.00,52ZM18.20,52A13.8,13.8 0 0 1 23.80,40.90V43.80A11.6,11.6 0 0 0 20.40,52ZM45.80,52A13.8,13.8 0 0 0 40.20,40.90V43.80A11.6,11.6 0 0 1 43.60,52ZM30.5,4h3v48h-3ZM26.8,12.5h10.4v30h-10.4ZM3,54.5h58v2.6h-58Z" />
    </svg>
  );
}
