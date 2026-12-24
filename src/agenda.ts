// 日历上的日子：定了的用日期，没定但写明了大致月份的用“Late Jan”。哪一天检验哪条观点，也在这里算。
import { addMonths } from '../shared/market.ts';
import type { CalendarItem, Snapshot, Thesis } from '../shared/types.ts';
import { boardToday, MONTH_EN, shortDate } from './lib.ts';

export interface When { /** 排序用；没定的取大致位置 */ date: string; label: string; exact: boolean }
type Part = 'Early' | 'Mid' | 'Late' | '';
const DAY: Record<Part, number> = { Early: 5, Mid: 15, '': 15, Late: 25 };
const partOf = (t: string): Part => (/^初|^上旬/.test(t) ? 'Early' : /^中/.test(t) ? 'Mid' : /^下旬|^底/.test(t) ? 'Late' : '');
/** 备注里只认往后这么多个月，免得把去年的月份当成明年的 */
const AHEAD = 7;

export function whenOf(c: CalendarItem, today: string): When | null {
  if (c.date) return { date: c.date, label: shortDate(c.date), exact: true };
  const note = c.dateNote ?? '';
  const from = today.slice(0, 7);
  const guess = (month: string, part: Part, day?: number): When | null => {
    const date = `${month}-${String(day ?? DAY[part]).padStart(2, '0')}`;
    if (month < from || month > addMonths(from, 18)) return null;
    const mon = MONTH_EN[Number(month.slice(5)) - 1];
    return { date: date < today ? today : date, label: day ? `Approx. ${mon} ${day}` : part ? `${part} ${mon}` : mon, exact: false };
  };
  const full = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(初|上旬|上中旬|中旬|下旬|底)?/.exec(note);
  if (full) return guess(`${full[1]}-${full[2].padStart(2, '0')}`, partOf(full[3] ?? ''));
  const near = /(\d{1,2})\s*月\s*(初|上旬|中旬|下旬|底|(\d{1,2})\s*日前后)/.exec(note);
  if (!near) return null;
  for (let k = 0; k < AHEAD; k++) {
    const m = addMonths(from, k);
    if (Number(m.slice(5)) === Number(near[1])) return guess(m, partOf(near[2]), near[3] ? Number(near[3]) : undefined);
  }
  return null;
}

export interface Test { item: CalendarItem; when: When; theses: Thesis[] }
/** 今天以后、能检验某条观点的日子，近的在前；同一家同一天只留一条 */
export function testsOf(snap: Snapshot): Test[] {
  const today = boardToday(snap);
  const out: Test[] = [];
  for (const item of snap.calendar) {
    const theses = snap.theses.filter((t) => t.calendar.includes(item.id));
    const when = theses.length ? whenOf(item, today) : null;
    if (!when || when.date < today) continue;
    const same = out.find((x) => x.when.date === when.date && x.item.entity === item.entity);
    if (same) same.theses = [...new Set([...same.theses, ...theses])];
    else out.push({ item, when, theses });
  }
  return out.sort((a, b) => a.when.date.localeCompare(b.when.date));
}
