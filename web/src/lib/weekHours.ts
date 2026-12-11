// The usual weekly hours form (Default availability): one entry per weekday, Monday first, each a
// day off or one or more blocks of hours (a split day has two: 8:00–1:00 and 2:15–6:00).
export interface HoursBlock { start_time: string; end_time: string }
export interface DayHours { weekday: number; off: boolean; blocks: HoursBlock[] }
export type WeekForm = DayHours[];
/** Launch27's weekly rows, as the planner reads them. */
export interface WeeklyRowLike { weekday: number; dayoff: boolean; start_time: string | null; end_time: string | null }
/** What the save takes: every weekday, a day off or its blocks. */
export type WeekDayInput = { weekday: number; dayoff: true } | { weekday: number; blocks: HoursBlock[] };

export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
export const MON_FRI = [1, 2, 3, 4, 5];
const DEFAULT_BLOCK: HoursBlock = { start_time: '09:00', end_time: '17:00' };
const hhmm = (t: string) => t.slice(0, 5);

/** The form, from Launch27's weekly rows. A day with no hours is a day off (with 9–5 ready if "Works" is ticked). */
export function weekFormOf(weekly: WeeklyRowLike[]): WeekForm {
  return WEEK_ORDER.map((wd) => {
    const blocks = weekly
      .filter((r) => r.weekday === wd && !r.dayoff && r.start_time && r.end_time)
      .map((r) => ({ start_time: hhmm(r.start_time!), end_time: hhmm(r.end_time!) }))
      .sort((a, b) => a.start_time.localeCompare(b.start_time));
    return { weekday: wd, off: !blocks.length, blocks: blocks.length ? blocks : [{ ...DEFAULT_BLOCK }] };
  });
}

/** What is sent to save the form. */
export const weekInputOf = (week: WeekForm): WeekDayInput[] =>
  week.map((d) => (d.off ? { weekday: d.weekday, dayoff: true } : { weekday: d.weekday, blocks: d.blocks.map((b) => ({ ...b })) }));

/**
 * Copy one day's hours (day off, or every block of a split day) onto other weekdays. The day copied
 * from is left as it is; the other days not named are untouched.
 */
export function copyDay(week: WeekForm, from: number, to: number[]): WeekForm {
  const src = week.find((d) => d.weekday === from);
  if (!src) return week;
  const targets = new Set(to);
  return week.map((d) => (d.weekday !== from && targets.has(d.weekday) ? { weekday: d.weekday, off: src.off, blocks: src.blocks.map((b) => ({ ...b })) } : d));
}

/** "8:00–13:00 and 14:15–18:00", or "Day off": what will be copied, in words. */
export const dayText = (d: DayHours | undefined) => (!d ? '' : d.off ? 'Day off' : d.blocks.map((b) => `${b.start_time}–${b.end_time}`).join(' and '));
