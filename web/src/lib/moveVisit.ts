// Moving one visit of a recurring series: Ottawa (Ontario) statutory holidays, the nearest
// working day, and what the next visits look like for "this visit only" or "this and all
// future visits". Dates are plain YYYY-MM-DD strings (the visit's local day).

const DAY = 86_400_000;
const at = (d: string) => Date.parse(`${d}T12:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => iso(at(d) + n * DAY);
export const weekdayOf = (d: string) => new Date(at(d)).getUTCDay(); // 0 = Sunday
const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

// The nth given weekday of a month (n = 1..4), or the last one before a day (Victoria Day).
function nthWeekday(y: number, m: number, wd: number, n: number) {
  const first = ymd(y, m, 1);
  return addDays(first, ((wd - weekdayOf(first) + 7) % 7) + (n - 1) * 7);
}
function lastWeekdayOnOrBefore(d: string, wd: number) {
  return addDays(d, -((weekdayOf(d) - wd + 7) % 7));
}
// Easter Sunday (anonymous Gregorian algorithm).
function easter(y: number) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return ymd(y, month, ((h + l - 7 * m + 114) % 31) + 1);
}

/** Ontario's statutory holidays for a year (the ones that apply in Ottawa), date → name. */
export function statHolidays(year: number): Map<string, string> {
  return new Map([
    [ymd(year, 1, 1), "New Year's Day"],
    [nthWeekday(year, 2, 1, 3), 'Family Day'],
    [addDays(easter(year), -2), 'Good Friday'],
    [lastWeekdayOnOrBefore(ymd(year, 5, 24), 1), 'Victoria Day'],
    [ymd(year, 7, 1), 'Canada Day'],
    [nthWeekday(year, 9, 1, 1), 'Labour Day'],
    [nthWeekday(year, 10, 1, 2), 'Thanksgiving'],
    [ymd(year, 12, 25), 'Christmas Day'],
    [ymd(year, 12, 26), 'Boxing Day'],
  ]);
}

const cache = new Map<number, Map<string, string>>();
/** The stat holiday on this date, if any. */
export function holidayOn(d: string): string | null {
  const y = Number(d.slice(0, 4));
  if (!cache.has(y)) cache.set(y, statHolidays(y));
  return cache.get(y)!.get(d) || null;
}

/**
 * The nearest working day (Monday to Friday, not a stat holiday) to a date, looking one day
 * either side, then two, and so on; the earlier day wins a tie so the visit stays in its week.
 */
export function nearestWorkingDay(d: string): string {
  const ok = (x: string) => weekdayOf(x) >= 1 && weekdayOf(x) <= 5 && !holidayOn(x);
  if (ok(d)) return d;
  for (let n = 1; n <= 7; n++) {
    if (ok(addDays(d, -n))) return addDays(d, -n);
    if (ok(addDays(d, n))) return addDays(d, n);
  }
  return d;
}

export type Rhythm = 'weekly' | 'bi' | 'tri' | 'monthly' | 'one';
export const RHYTHM_DAYS: Record<Rhythm, number> = { weekly: 7, bi: 14, tri: 21, monthly: 28, one: 0 };
export const RHYTHM_LABEL: Record<Rhythm, string> = { weekly: 'every week', bi: 'every 2 weeks', tri: 'every 3 weeks', monthly: 'every 4 weeks', one: 'one time' };

/** A Launch27 frequency name as a rhythm ("Monthly" in Launch27 is every 4 weeks). */
export function rhythmOf(name?: string | null): Rhythm {
  const n = name || '';
  if (/one\s*-?\s*time/i.test(n)) return 'one';
  if (/bi\s*-?\s*weekly|every\s*(2|two)\s*weeks/i.test(n)) return 'bi';
  if (/every\s*(3|three)\s*weeks|tri/i.test(n)) return 'tri';
  if (/month|every\s*(4|four)\s*weeks/i.test(n)) return 'monthly';
  if (/weekly/i.test(n)) return 'weekly';
  return 'one';
}

export interface SeriesDate { date: string; holiday: string | null; nearest: string | null }
const mark = (date: string): SeriesDate => {
  const holiday = holidayOn(date);
  return { date, holiday, nearest: holiday ? nearestWorkingDay(date) : null };
};

/**
 * The next visits after a move, for both choices:
 * - only: just this visit moves; the series keeps its dates (the ones Launch27 has, else the
 *   old date plus the rhythm).
 * - future: this and all future visits move; the rhythm restarts from the new date.
 */
export function seriesAfterMove({ from, to, rhythm, upcoming = [], count = 3 }: { from: string; to: string; rhythm: Rhythm; upcoming?: string[]; count?: number }) {
  const step = RHYTHM_DAYS[rhythm];
  if (!step) return { moved: mark(to), gap: null, only: [], future: [] };
  const known = [...new Set(upcoming)].filter((d) => d > from).sort();
  // Launch27's own next dates first; past those, the rhythm carries on from the last one.
  const only = known.slice(0, count);
  while (only.length < count) only.push(addDays(only[only.length - 1] || from, step));
  const future = Array.from({ length: count }, (_, i) => addDays(to, step * (i + 1)));
  // Days between the moved visit and the next one when only this visit moves (e.g. 3 weeks, not 4).
  const gap = only[0] ? Math.round((at(only[0]) - at(to)) / DAY) : null;
  return { moved: mark(to), gap, only: only.map(mark), future: future.map(mark) };
}

/** "3 weeks" / "10 days". */
export function gapLabel(days: number) {
  if (days % 7 === 0) return `${days / 7} week${days === 7 ? '' : 's'}`;
  return `${days} day${days === 1 ? '' : 's'}`;
}
