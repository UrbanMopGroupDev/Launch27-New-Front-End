import type { DispatchBooking, DispatchTeam } from './dispatch';

// Service areas on the Dispatch board. A cleaner is offered for a booking only when they work in
// the booking's Launch27 location. One with no location on their profile is still listed (we
// can't tell where they work), with a warning, after the cleaners we know work there.
export const NO_AREA = 'No service area set in Launch27';

type Located = Pick<DispatchTeam, 'locations'>;

export const noArea = (team: Located) => !team.locations?.length;

/** Works somewhere, but not where this booking is. */
export function worksElsewhere(team: Located, booking: Pick<DispatchBooking, 'location'>): boolean {
  const loc = booking.location?.id;
  if (!loc || noArea(team)) return false;
  return !team.locations!.some((l) => l.id === loc);
}

/** "2 cleaners aren't listed: they work in another service area (Cornwall)." Null when nobody is left out. */
export function elsewhereNote(booking: Pick<DispatchBooking, 'location'>, teams: Located[]): string | null {
  const out = teams.filter((t) => worksElsewhere(t, booking));
  if (!out.length) return null;
  const areas = [...new Set(out.flatMap((t) => (t.locations || []).map((l) => l.name)).filter(Boolean))].sort();
  return `${out.length} cleaner${out.length === 1 ? " isn't" : "s aren't"} listed: they work in another service area${areas.length ? ` (${areas.join(', ')})` : ''}.`;
}
