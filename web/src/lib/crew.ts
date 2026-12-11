// How many cleaners a booking calls for (docs/short-a-cleaner.md). Launch27 has no field for it, so:
//   1. an hourly service says it ("2 Cleaners x 3.00 Hours": hourly.quantity), and that is final;
//   2. otherwise a long booking (longHours or more) calls for two.
// The server's copy of this rule is server/src/schedule/crew.js; keep the two the same.

export interface CrewBooking {
  duration?: number | null; // minutes
  services?: { hourly?: { quantity?: number | null } | null }[] | null;
  teams?: unknown[] | null;
}
export interface Short { needed: number; have: number; why: 'hourly' | 'long' }

/** The cleaners an hourly service line asks for, or null when the booking has no hourly service. */
export function hourlyCleaners(services: CrewBooking['services'] = []): number | null {
  const n = (services || []).map((s) => Number(s?.hourly?.quantity)).filter((q) => Number.isFinite(q) && q > 0);
  return n.length ? Math.max(...n) : null;
}

/** The cleaners the booking calls for when that is more than one, else null. longHours 0 turns the length rule off. */
export function cleanersNeeded(b: CrewBooking, longHours = 0): { needed: number; why: Short['why'] } | null {
  const hourly = hourlyCleaners(b.services);
  if (hourly != null) return hourly > 1 ? { needed: hourly, why: 'hourly' } : null;
  if (longHours > 0 && Number(b.duration) >= longHours * 60) return { needed: 2, why: 'long' };
  return null;
}

/** Set when the booking has a cleaner but fewer than it calls for (none at all is "Needs a cleaner"). */
export function shortBy(b: CrewBooking, longHours = 0): Short | null {
  const have = (b.teams || []).length;
  const crew = have ? cleanersNeeded(b, longHours) : null;
  return crew && have < crew.needed ? { ...crew, have } : null;
}

/** Why, in a few words: "Booked for 2 cleaners" or "5 hours or longer". */
export function shortWhy(s: Short, longHours = 0): string {
  return s.why === 'hourly' ? `Booked for ${s.needed} cleaners` : `${longHours} hours or longer`;
}
