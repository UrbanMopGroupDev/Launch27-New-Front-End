// How many cleaners a booking calls for (docs/short-a-cleaner.md). Launch27 has no field for it, so:
//   1. an hourly service says it ("2 Cleaners x 3.00 Hours": hourly.quantity), and that is final;
//   2. otherwise a long booking (longHours or more) calls for two.
// The web copy of this rule is web/src/lib/crew.ts; keep the two the same.

/** The cleaners an hourly service line asks for, or null when the booking has no hourly service. */
export function hourlyCleaners(services = []) {
  const n = (services || []).map((s) => Number(s?.hourly?.quantity)).filter((q) => Number.isFinite(q) && q > 0);
  return n.length ? Math.max(...n) : null;
}

/**
 * { needed, why: 'hourly' | 'long' } for a visit that calls for more than one cleaner, else null.
 * visit: { hourly_cleaners, duration (minutes) }. longHours 0 (or less) turns the long-booking rule off.
 */
export function cleanersNeeded(visit, longHours = 0) {
  const hourly = Number(visit?.hourly_cleaners);
  if (Number.isFinite(hourly) && hourly > 0) return hourly > 1 ? { needed: hourly, why: 'hourly' } : null;
  const long = Number(longHours);
  if (long > 0 && Number(visit?.duration) >= long * 60) return { needed: 2, why: 'long' };
  return null;
}

/** The same, only when the visit has a cleaner but fewer than it calls for (no cleaner at all is "Needs a cleaner"). */
export function shortBy(visit, longHours = 0) {
  const have = (visit?.team_ids || []).length;
  const crew = have ? cleanersNeeded(visit, longHours) : null;
  return crew && have < crew.needed ? { ...crew, have } : null;
}
