export type RangeKey = 'today' | 'yesterday' | 'day' | 'week' | 'month' | 'lastMonth' | 'custom';

/** Today in the Philippines (UTC+8, no daylight saving) as YYYY-MM-DD. */
export const manilaToday = (at = new Date()) => new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
export const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);

export function rangeOf(key: RangeKey, custom: { from: string; to: string }, today = manilaToday()): { from: string; to: string } {
  const first = `${today.slice(0, 8)}01`;
  switch (key) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: addDays(today, -1), to: addDays(today, -1) };
    case 'day':
      return { from: custom.from, to: custom.from };
    case 'week':
      return { from: addDays(today, -6), to: today };
    case 'month':
      return { from: first, to: today };
    case 'lastMonth':
      return { from: `${addDays(first, -1).slice(0, 8)}01`, to: addDays(first, -1) };
    case 'custom':
      return custom;
  }
}

/** "24 Dec 2026" */
export const dayLabel = (day: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(day));
/** 0 → "12 AM", 13 → "1 PM" */
export const hourLabel = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
