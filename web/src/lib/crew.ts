// How many cleaners a booking calls for (docs/short-a-cleaner.md). Launch27 has no field for it, so:
//   1. an hourly service says it ("2 Cleaners x 3.00 Hours": hourly.quantity), and that is final;
//   2. otherwise its length decides: rule.three hours or longer calls for three, rule.two hours or longer for two
//      (the Residential team's rule: 5 hours and above needs two, 9 hours and above needs three).
// The server's copy of this rule is server/src/schedule/crew.js; keep the two the same.

export interface CrewBooking {
  duration?: number | null; // minutes
  services?: { hourly?: { quantity?: number | null } | null }[] | null;
  teams?: unknown[] | null;
}
/** The lengths (hours) the server sets: two cleaners from `two` hours, three from `three`. 0 turns a step off. */
export interface CrewRule { two: number; three: number }
export const NO_CREW_RULE: CrewRule = { two: 0, three: 0 };
/** hours: the length that decided it (long only). */
export interface Short { needed: number; have: number; why: 'hourly' | 'long'; hours: number | null }

/** The cleaners an hourly service line asks for, or null when the booking has no hourly service. */
export function hourlyCleaners(services: CrewBooking['services'] = []): number | null {
  const n = (services || []).map((s) => Number(s?.hourly?.quantity)).filter((q) => Number.isFinite(q) && q > 0);
  return n.length ? Math.max(...n) : null;
}

/** The cleaners the booking calls for when that is more than one, else null. */
export function cleanersNeeded(b: CrewBooking, rule: CrewRule = NO_CREW_RULE): Omit<Short, 'have'> | null {
  const hourly = hourlyCleaners(b.services);
  if (hourly != null) return hourly > 1 ? { needed: hourly, why: 'hourly', hours: null } : null;
  const minutes = Number(b.duration);
  if (rule.three > 0 && minutes >= rule.three * 60) return { needed: 3, why: 'long', hours: rule.three };
  if (rule.two > 0 && minutes >= rule.two * 60) return { needed: 2, why: 'long', hours: rule.two };
  return null;
}

/** Set when the booking has a cleaner but fewer than it calls for (none at all is "Needs a cleaner"). */
export function shortBy(b: CrewBooking, rule: CrewRule = NO_CREW_RULE): Short | null {
  const have = (b.teams || []).length;
  const crew = have ? cleanersNeeded(b, rule) : null;
  return crew && have < crew.needed ? { ...crew, have } : null;
}

/** Why, in a few words: "Booked for 2 cleaners", "5 hours or longer", "9 hours or longer". */
export function shortWhy(s: Short): string {
  if (s.why === 'hourly') return `Booked for ${s.needed} cleaners`;
  return `${s.hours} hours or longer`;
}
