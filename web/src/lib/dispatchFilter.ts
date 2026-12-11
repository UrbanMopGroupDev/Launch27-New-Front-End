import { NO_CREW_RULE, shortBy, shortWhy, type CrewRule, type Short } from './crew';
import { isProjected, type DispatchBooking } from './dispatch';

// The Dispatch board's booking filter and the team / solo marker on each booking.
//
// The filter never takes a booking off the board: the ones that don't match are faded, so a cleaner
// never looks free when they are not. Cleaners with a matching booking are listed first.

export type BookingShow = 'all' | 'unassigned' | 'short' | 'recurring' | 'new';

export const BOOKING_SHOWS: [BookingShow, string][] = [
  ['all', 'All bookings'],
  ['unassigned', 'Unassigned'],
  ['short', 'Short a cleaner'],
  ['recurring', 'Recurring'],
  ['new', 'New customer'],
];

export const isBookingShow = (v: unknown): v is BookingShow => BOOKING_SHOWS.some(([k]) => k === v);

/** Part of a repeating series: a projected visit, or a frequency other than one-time (the planner's rule). */
export function isRecurring(b: DispatchBooking): boolean {
  if (isProjected(b)) return true;
  const n = String(b.frequency?.name || '').toLowerCase();
  if (!n || /one\s*-?\s*time/.test(n)) return false;
  return /weekly|month/.test(n);
}

/**
 * Short a cleaner, for the board: the booking calls for more cleaners than it has (crew.ts) and has not ended
 * yet. A visit that is over is left alone: nothing can be added to it now.
 */
export function shortOn(b: DispatchBooking, rule: CrewRule = NO_CREW_RULE, now = Date.now()): Short | null {
  const end = new Date(b.service_date).getTime() + (Number(b.duration) || 0) * 60_000;
  return Number.isFinite(end) && end < now ? null : shortBy(b, rule);
}

/** rule: the lengths from which a booking calls for two or three cleaners (crew.ts); only 'short' reads it. */
export function showsBooking(b: DispatchBooking, show: BookingShow, rule: CrewRule = NO_CREW_RULE, now = Date.now()): boolean {
  if (show === 'unassigned') return !(b.teams || []).length;
  if (show === 'short') return !!shortOn(b, rule, now);
  if (show === 'recurring') return isRecurring(b);
  if (show === 'new') return !!b.user?.is_new_customer;
  return true;
}

/**
 * "Solo" or "Team of 2" for a booking with cleaners; nothing for one that still needs a cleaner. A booking that
 * calls for more cleaners than it has says so: "Solo · needs 2", "Team of 2 · needs 3".
 */
export function teamLabel(b: DispatchBooking, rule: CrewRule = NO_CREW_RULE, now = Date.now()): string | null {
  const n = (b.teams || []).length;
  if (n === 0) return null;
  const short = shortOn(b, rule, now);
  return `${n === 1 ? 'Solo' : `Team of ${n}`}${short ? ` · needs ${short.needed}` : ''}`;
}

/** For the tooltip on one cleaner's row: who else is on the booking. */
export function teamNote(b: DispatchBooking, teamId: number, name: (title?: string) => string, rule: CrewRule = NO_CREW_RULE, now = Date.now()): string {
  const others = (b.teams || []).filter((t) => t.id !== teamId).map((t) => name(t.title) || `Cleaner #${t.id}`);
  const short = shortOn(b, rule, now);
  const note = others.length ? `Team of ${others.length + 1}: with ${others.join(', ')}` : 'Solo';
  return short ? `${note}. Short a cleaner: ${short.have} of ${short.needed} (${shortWhy(short).toLowerCase()})` : note;
}

/** Rows with a matching booking first, otherwise in the order given. Nothing is removed. */
export function matchedFirst<R extends { blocks: { booking: DispatchBooking }[] }>(rows: R[], show: BookingShow, rule: CrewRule = NO_CREW_RULE): R[] {
  if (show === 'all') return rows;
  const hit = (r: R) => r.blocks.some((bl) => showsBooking(bl.booking, show, rule));
  return [...rows.filter(hit), ...rows.filter((r) => !hit(r))];
}
