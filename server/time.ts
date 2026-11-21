// 美东时间：交易时段和条目日期都按它算。

export function eastern(ms = Date.now()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return {
    dateInt: Number(`${parts.year}${parts.month}${parts.day}`),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    weekend: parts.weekday === 'Sat' || parts.weekday === 'Sun',
  };
}

export const isoOf = (dateInt: number) => `${String(dateInt).slice(0, 4)}-${String(dateInt).slice(4, 6)}-${String(dateInt).slice(6, 8)}`;
