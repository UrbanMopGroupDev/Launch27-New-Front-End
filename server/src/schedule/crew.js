// How many cleaners a booking calls for (docs/short-a-cleaner.md). Launch27 has no field for it, so:
//   1. an hourly service says it ("2 Cleaners x 3.00 Hours": hourly.quantity), and that is final;
//   2. otherwise its length decides: rule.three hours or longer calls for three, rule.two hours or longer for two
//      (the Residential team's rule: 5 hours and above needs two, 9 hours and above needs three).
// rule: { two, three } in hours (config.crewHours); 0 turns that step off.
// The web copy of this rule is web/src/lib/crew.ts; keep the two the same.

/** The cleaners an hourly service line asks for, or null when the booking has no hourly service. */
export function hourlyCleaners(services = []) {
  const n = (services || []).map((s) => Number(s?.hourly?.quantity)).filter((q) => Number.isFinite(q) && q > 0);
  return n.length ? Math.max(...n) : null;
}

/**
 * { needed, why: 'hourly' | 'long', hours } for a visit that calls for more than one cleaner, else null.
 * visit: { hourly_cleaners, duration (minutes) }. hours: the length that decided it (long only).
 */
export function cleanersNeeded(visit, rule = {}) {
  const hourly = Number(visit?.hourly_cleaners);
  if (Number.isFinite(hourly) && hourly > 0) return hourly > 1 ? { needed: hourly, why: 'hourly', hours: null } : null;
  const minutes = Number(visit?.duration);
  const two = Number(rule?.two) || 0;
  const three = Number(rule?.three) || 0;
  if (three > 0 && minutes >= three * 60) return { needed: 3, why: 'long', hours: three };
  if (two > 0 && minutes >= two * 60) return { needed: 2, why: 'long', hours: two };
  return null;
}

/** The same, only when the visit has a cleaner but fewer than it calls for (no cleaner at all is "Needs a cleaner"). */
export function shortBy(visit, rule = {}) {
  const have = (visit?.team_ids || []).length;
  const crew = have ? cleanersNeeded(visit, rule) : null;
  return crew && have < crew.needed ? { ...crew, have } : null;
}
