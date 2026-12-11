import { isProjected, type DispatchBooking } from './dispatch';

// The Dispatch board's booking filter and the team / solo marker on each booking.
//
// The filter never takes a booking off the board: the ones that don't match are faded, so a cleaner
// never looks free when they are not. Cleaners with a matching booking are listed first.

export type BookingShow = 'all' | 'unassigned' | 'recurring' | 'new';

export const BOOKING_SHOWS: [BookingShow, string][] = [
  ['all', 'All bookings'],
  ['unassigned', 'Unassigned'],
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

export function showsBooking(b: DispatchBooking, show: BookingShow): boolean {
  if (show === 'unassigned') return !(b.teams || []).length;
  if (show === 'recurring') return isRecurring(b);
  if (show === 'new') return !!b.user?.is_new_customer;
  return true;
}

/** "Solo" or "Team of 2" for a booking with cleaners; nothing for one that still needs a cleaner. */
export function teamLabel(b: DispatchBooking): string | null {
  const n = (b.teams || []).length;
  return n === 0 ? null : n === 1 ? 'Solo' : `Team of ${n}`;
}

/** For the tooltip on one cleaner's row: who else is on the booking. */
export function teamNote(b: DispatchBooking, teamId: number, name: (title?: string) => string): string {
  const others = (b.teams || []).filter((t) => t.id !== teamId).map((t) => name(t.title) || `Cleaner #${t.id}`);
  return others.length ? `Team of ${others.length + 1}: with ${others.join(', ')}` : 'Solo';
}

/** Rows with a matching booking first, otherwise in the order given. Nothing is removed. */
export function matchedFirst<R extends { blocks: { booking: DispatchBooking }[] }>(rows: R[], show: BookingShow): R[] {
  if (show === 'all') return rows;
  const hit = (r: R) => r.blocks.some((bl) => showsBooking(bl.booking, show));
  return [...rows.filter(hit), ...rows.filter((r) => !hit(r))];
}
