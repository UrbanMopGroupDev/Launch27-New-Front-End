// Time off in days (Reliability card): how many of a cleaner's working days in a period they
// had off. Pure functions; the hours come from the planner's copy of Launch27 (weekly hours and
// one-day changes) and the days marked unavailable in this app.
//
// A date counts when it is one of their usual working days and:
//  - it is a day off in Launch27 or marked unavailable here: 1 day;
//  - its hours were cut to under half the usual hours: ½ day.
// A shorter day with half the usual hours or more is not time off. A day the business was closed
// isn't theirs. A day off on a day they don't usually work isn't time off either.
import { addDays, openMinutes, workingWindow } from '../schedule/rules.js';

const hours = (w) => Math.round(openMinutes(w) / 6) / 10;

/**
 * availability: Launch27 rows (weekly: no date; one-day changes: dated). unavailable: Set of dates
 * marked in this app. closed: Set of dates the business was closed. knownFrom: the first date the
 * planner keeps one-day changes for; earlier dates are left out and the answer says so.
 */
export function timeOff({ availability = [], unavailable = null, closed = null, from, to, knownFrom = null }) {
  const start = knownFrom && knownFrom > from ? knownFrom : from;
  const weekly = availability.filter((r) => !r.date);
  const dates = [];
  for (let d = start; d <= to; d = addDays(d, 1)) {
    if (closed?.has(d)) continue;
    const usual = workingWindow(weekly, d, null);
    if (!usual) continue;
    const w = workingWindow(availability, d, unavailable);
    if (!w) {
      dates.push({ date: d, part: 1, usual_hours: hours(usual), hours: 0 });
      continue;
    }
    const worked = openMinutes(w);
    if (worked < openMinutes(usual) / 2) dates.push({ date: d, part: 0.5, usual_hours: hours(usual), hours: hours(w) });
  }
  return {
    known: start <= to,
    covers_from: start <= to ? start : null,
    partial: start > from,
    days: dates.reduce((n, x) => n + x.part, 0),
    full_days: dates.filter((x) => x.part === 1).length,
    half_days: dates.filter((x) => x.part === 0.5).length,
    dates: dates.sort((a, b) => (a.date < b.date ? 1 : -1)),
  };
}

/** Nothing known: the planner isn't running, or it has no hours for this cleaner. */
export const timeOffUnknown = () => ({ known: false, covers_from: null, partial: false, days: null, full_days: null, half_days: null, dates: [] });
