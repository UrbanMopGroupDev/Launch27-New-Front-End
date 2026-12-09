// Service areas: a cleaner is only offered for visits in a Launch27 location they work in
// (Ottawa cleaners for Ottawa visits, Cornwall cleaners for Cornwall visits). Nobody is left out
// silently: a search says who was left out and why.
export const NO_AREA = 'No service area set in Launch27';

const ids = (list) => [...new Set((list || []).map(Number).filter(Boolean))];

/**
 * The Launch27 location(s) a search is for, in order: the booking being moved; the customer's
 * upcoming visits (else their latest past visit); the business the page is showing (only when
 * nothing is known about the visit). source: 'booking' | 'customer' | 'view' | null.
 *   booking: the visit being moved ({ location_id }), customer: { future: [visit], past: [visit] }
 */
export function searchArea({ booking = null, customer = null, locations = null } = {}) {
  if (booking?.location_id) return { location_ids: [Number(booking.location_id)], source: 'booking' };
  const upcoming = ids((customer?.future || []).map((v) => v.location_id));
  if (upcoming.length) return { location_ids: upcoming, source: 'customer' };
  const last = [...(customer?.past || [])].filter((v) => v.location_id).sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
  if (last) return { location_ids: [Number(last.location_id)], source: 'customer' };
  if (Array.isArray(locations) && ids(locations).length) return { location_ids: ids(locations), source: 'view' };
  return { location_ids: null, source: null };
}

/** Does this cleaner work in one of these locations? No locations asked for: everyone does. */
export function worksIn(cleaner, locationIds) {
  if (!locationIds?.length) return true;
  const set = new Set(locationIds.map(Number));
  return (cleaner.location_ids || []).some((id) => set.has(Number(id)));
}

/**
 * Split cleaners for a search in these locations:
 *   pool: work there; no_area: no location on their Launch27 profile (can't be placed anywhere);
 *   elsewhere: work in other locations only.
 */
export function splitByArea(cleaners, locationIds) {
  const out = { pool: [], no_area: [], elsewhere: [] };
  for (const c of cleaners) {
    if (!locationIds?.length) out.pool.push(c);
    else if (!(c.location_ids || []).length) out.no_area.push(c);
    else if (worksIn(c, locationIds)) out.pool.push(c);
    else out.elsewhere.push(c);
  }
  return out;
}
