// 日历：只看接下来的事。今天在最上面，往下是未来，日期待定的放最后；已经过去的不在这里列，动态和侧页里照样能看到。
import type { CalendarItem, Snapshot } from '../../shared/types.ts';
import { VerifyItem } from '../components.tsx';
import { boardToday, daysBetween, shortDate } from '../lib.ts';

export function VerifyView({ snap }: { snap: Snapshot }) {
  const today = boardToday(snap);
  const dated = snap.calendar.filter((c) => c.date && c.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  const groups: { id: string; title: string; items: CalendarItem[] }[] = [
    { id: 'today', title: `今天 · ${shortDate(today)}`, items: dated.filter((c) => c.date === today) },
    { id: 'week', title: '未来 7 天', items: dated.filter((c) => c.date > today && daysBetween(today, c.date) <= 7) },
    { id: 'later', title: '7 天之后', items: dated.filter((c) => daysBetween(today, c.date) > 7) },
    { id: 'tbd', title: '日期待定', items: snap.calendar.filter((c) => !c.date) },
  ].filter((g) => g.id === 'today' || g.items.length > 0);

  return (
    <>
      {groups.map((g) => (
        <section key={g.id} className="group" aria-labelledby={`vp-${g.id}`}>
          <div className="group-head">
            <h2 id={`vp-${g.id}`} className="title">{g.title}</h2>
            <span className="count">{g.items.length}</span>
          </div>
          <div className="card list rows">
            {g.items.length
              ? g.items.map((c) => <VerifyItem key={c.id} c={c} snap={snap} view="verify" />)
              : <p className="rows-empty">没有安排</p>}
          </div>
        </section>
      ))}
    </>
  );
}
