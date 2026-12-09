// Dispatch board logic: lays a day's bookings out on cleaner rows, finds double-bookings and
// visits outside a cleaner's hours, and ranks cleaners for a booking (free → working → nearest).

import { TIMEZONE } from '../format';
import { overTravelLimit, parseTravelLimits } from './travelLimits';
import { cleanerAvoids, homeClash, homeFacts, petsAnswer } from './cleanerPrefs';
import { noArea } from './dispatchArea';

type BookedItem = { id?: number; name?: string; quantity?: number };

export interface DispatchBooking {
  // Projected visits of a recurring series (future dates) have no id yet, only this.
  id?: number;
  forecasted_from_booking?: { id: number; service_date: string } | null;
  service_date: string;
  arrival_window?: number | string;
  duration?: number; // minutes
  active?: boolean;
  user?: { id?: number; name?: string; email?: string; is_new_customer?: boolean; tags_info?: { id: number; name: string }[] | null };
  phone?: string;
  address?: { full_address?: string; street?: string; city?: string; latitude?: number | null; longitude?: number | null };
  location?: { id?: number; name?: string };
  services?: { id: number; name: string; extras?: BookedItem[]; pricing_parameters?: BookedItem[] }[];
  custom_fields?: { title?: string; values?: { label?: string; name?: string; value?: string; other?: string | null }[] }[];
  frequency?: { name?: string };
  teams?: { id: number; title?: string; hours?: number; share?: number; bg_color?: string }[];
  time_tracking?: { team?: { id: number }; enroute_started_at?: string | null; checkin_at?: string | null; checkout_at?: string | null }[];
  staff_notes?: string | null;
  customer_notes?: string | null;
  summary?: { total?: number };
}

export interface DispatchTeam {
  id: number;
  title: string;
  phone?: string;
  bg_color?: string;
  latitude?: number | null;
  longitude?: number | null;
  share?: number;
  locations?: { id: number; name: string }[];
  tags_info?: { id?: number; name: string }[] | null;
}

export interface AvailabilityRow {
  date: string | null;
  weekday: number;
  start_time: string | null;
  end_time: string | null;
  dayoff: boolean;
}

export type BlockStatus = 'scheduled' | 'enroute' | 'onsite' | 'done' | 'late' | 'unassigned';

export interface Block {
  booking: DispatchBooking;
  teamId: number | null;
  start: number; // minutes from local midnight
  end: number;
  status: BlockStatus;
  conflict: boolean; // overlaps another block in the same row
  outside: boolean; // outside the cleaner's hours (or their day off)
}

/** Minutes since local midnight (in TIMEZONE) for an ISO timestamp. */
export function localMinutes(iso: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(iso));
  const h = Number(parts.find((p) => p.type === 'hour')?.value) % 24;
  const m = Number(parts.find((p) => p.type === 'minute')?.value);
  return h * 60 + m;
}

export const hhmmToMinutes = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return h * 60 + (m || 0);
};

export const fmtClock = (min: number) => {
  const h = Math.floor(min / 60) % 24;
  const m = Math.round(min % 60);
  const ampm = h >= 12 ? 'pm' : 'am';
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${ampm}`;
};

/** A cleaner's working window on a date (date-specific row wins over the weekly one). */
// A day can have several blocks (8–1 and 2:15–6): the window runs from the first start to the
// last end, with the closed stretches in between as `breaks`.
export interface WorkingWindow { start: number; end: number; breaks?: [number, number][] }
export const breakHit = (win: WorkingWindow, start: number, end: number) => (win.breaks || []).find(([a, b]) => start < b && end > a) || null;
export const fmtWindow = (win: WorkingWindow) => {
  const edges = [win.start, ...(win.breaks || []).flat(), win.end];
  return edges.reduce<string[]>((out, x, i) => (i % 2 ? [...out, `${fmtClock(edges[i - 1])}–${fmtClock(x)}`] : out), []).join(', ');
};
export function workingWindow(rows: AvailabilityRow[] | undefined, date: string): WorkingWindow | 'off' | null {
  if (!rows) return null;
  const dow = new Date(`${date}T12:00:00`).getDay();
  // A date row only overrides the weekly hours when it says something: a day off, or its own times
  // (Launch27 can return a row for a date with neither; that is not a day off).
  const says = (r: AvailabilityRow) => r.dayoff || (r.start_time && r.end_time);
  const dated = rows.filter((r) => r.date && r.date.slice(0, 10) === date && says(r));
  const day = dated.length ? dated : rows.filter((r) => !r.date && r.weekday === dow);
  if (!day.length) return null;
  const open = day
    .filter((r) => !r.dayoff && r.start_time && r.end_time)
    .map((r): [number, number] => [hhmmToMinutes(r.start_time!), hhmmToMinutes(r.end_time!)])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  if (!open.length) return 'off';
  const blocks: [number, number][] = [];
  for (const [a, b] of open) {
    const last = blocks[blocks.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else blocks.push([a, b]);
  }
  const win: WorkingWindow = { start: blocks[0][0], end: blocks[blocks.length - 1][1] };
  if (blocks.length > 1) win.breaks = blocks.slice(1).map((b, i): [number, number] => [blocks[i][1], b[0]]);
  return win;
}

/** Length of one cleaner's part of a booking, in minutes. */
export function blockMinutes(b: DispatchBooking, teamId: number | null): number {
  const team = teamId !== null ? b.teams?.find((t) => t.id === teamId) : undefined;
  if (team?.hours && team.hours > 0) return team.hours * 60;
  const n = Math.max(1, b.teams?.length || 1);
  if (b.duration && b.duration > 0) return b.duration / n;
  return 120;
}

export function statusOf(b: DispatchBooking, teamId: number | null, now = Date.now()): BlockStatus {
  if (teamId === null) return 'unassigned';
  const tt = b.time_tracking?.find((t) => t.team?.id === teamId) || (b.teams?.length === 1 ? b.time_tracking?.[0] : undefined);
  if (tt?.checkout_at) return 'done';
  if (tt?.checkin_at) return 'onsite';
  if (tt?.enroute_started_at) return 'enroute';
  const windowEnd = new Date(b.service_date).getTime() + (Number(b.arrival_window) || 0) * 60_000;
  return now > windowEnd ? 'late' : 'scheduled';
}

/** True for a projected (not yet created) visit of a recurring series. */
export const isProjected = (b: DispatchBooking) => !b.id && !!b.forecasted_from_booking;

/** Stable key for any booking, including projected ones. */
export const bookingKey = (b: DispatchBooking) => (b.id ? String(b.id) : `p${b.forecasted_from_booking?.id}-${b.service_date}`);

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;

/** Lay out bookings into blocks per cleaner row (key null = unassigned). */
export function buildBoard(bookings: DispatchBooking[], availability: Map<number, AvailabilityRow[]>, date: string, now = Date.now()) {
  const rows = new Map<number | null, Block[]>();
  for (const b of bookings) {
    if (b.active === false) continue;
    const start = localMinutes(b.service_date);
    const teamIds = b.teams?.length ? b.teams.map((t) => t.id) : [null];
    for (const teamId of teamIds) {
      const block: Block = { booking: b, teamId, start, end: start + blockMinutes(b, teamId), status: statusOf(b, teamId, now), conflict: false, outside: false };
      rows.set(teamId, [...(rows.get(teamId) || []), block]);
    }
  }
  for (const [teamId, blocks] of rows) {
    blocks.sort((a, b) => a.start - b.start);
    if (teamId === null) continue;
    const win = workingWindow(availability.get(teamId), date);
    for (let i = 0; i < blocks.length; i++) {
      for (let j = i + 1; j < blocks.length; j++) {
        if (overlaps(blocks[i], blocks[j])) blocks[i].conflict = blocks[j].conflict = true;
      }
      if (win === 'off' || (win && (blocks[i].start < win.start || blocks[i].end > win.end || breakHit(win, blocks[i].start, blocks[i].end)))) blocks[i].outside = true;
    }
  }
  return rows;
}

/** Great-circle distance in km. */
export function distanceKm(a: { latitude?: number | null; longitude?: number | null }, b: { latitude?: number | null; longitude?: number | null }): number | null {
  if (a.latitude == null || a.longitude == null || b.latitude == null || b.longitude == null) return null;
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export interface Candidate {
  team: DispatchTeam;
  // tight: free, but the drive from the job before (or to the job after) is longer than the gap.
  fit: 'free' | 'tight' | 'busy' | 'outside' | 'off' | 'unknown';
  note: string;
  // Straight-line km to the booking from where they will be: the job before it that day, else home.
  km: number | null;
  origin: Origin;
  travelMin: number | null;
  bookedMin: number;
  // "Over Ada's 10 km limit": the trip is further than their Launch27 tags say they will go. They
  // stay on the list (below the cleaners within their limit) with this as a red chip.
  overLimit: string | null;
  /** Their own pet or smoking rule against what this home is known to have ("Pet allergy: the home has a dog"). */
  homeClash: string | null;
}

/** Where a cleaner comes from for a booking: the nearest job before it that day, else home. */
export type Origin = { from: 'home' } | { from: 'previous'; customer: string; start: number; end: number };

/** "from previous job (Smith, 9am–1pm)" or "from home": the same words wherever a distance is shown. */
export const originText = (o: Origin) => (o.from === 'home' ? 'from home' : `from previous job (${o.customer}, ${fmtClock(o.start)}–${fmtClock(o.end)})`);

// Rough city drive (or transit) minutes; unknown distance counts as 20 minutes. The planner's
// formula (server/src/schedule/rules.js travelMinutes), so both pages agree on what fits.
export function travelMinutes(km: number | null, transit = false): number {
  if (km == null) return 20;
  return Math.round(transit ? 10 + km * 4 : 6 + km * 2);
}
/** Takes public transit (their Launch27 tags), as the planner reads it. */
export function usesTransit(team: Pick<DispatchTeam, 'tags_info'>): boolean {
  const tags = (team.tags_info || []).map((t) => String(t?.name || '').trim().toLowerCase());
  return tags.some((t) => /public\s*trans/.test(t)) && !tags.some((t) => /^vehicle$|company vehicle/.test(t));
}

/**
 * Rank cleaners for a booking: free and working at that time first, then the shortest trip
 * from where they will be (the job before it that day, else their home), then least busy that
 * day. Cleaners already on the booking are excluded.
 */
export function rankCandidates(
  booking: DispatchBooking,
  teams: DispatchTeam[],
  board: Map<number | null, Block[]>,
  availability: Map<number, AvailabilityRow[]>,
  date: string,
): Candidate[] {
  const start = localMinutes(booking.service_date);
  const span = { start, end: start + blockMinutes(booking, null) };
  const already = new Set((booking.teams || []).map((t) => t.id));
  const order = { free: 0, tight: 1, outside: 2, unknown: 3, busy: 4, off: 5 } as const;
  // Free but over their own travel limit: after everyone free or tight, before those not working then.
  // The same place for a cleaner whose own pet or smoking rule clashes with this home.
  // Flagged and not free: after the others in the same group.
  const rank = (c: Candidate) => (c.overLimit || c.homeClash ? (order[c.fit] < 2 ? 1.5 : order[c.fit] + 0.5) : order[c.fit]);
  const home = homeFacts(petsAnswer(booking.custom_fields), booking.user?.tags_info || []);
  const cleanTitle = (title = '') => title.replace(/^(\s*(\([^)]*\)|ON HOLD))+\s*/i, '') || title;
  return teams
    .filter((t) => !already.has(t.id))
    .filter((t) => !booking.location?.id || !t.locations?.length || t.locations.some((l) => l.id === booking.location!.id))
    .map((team) => {
      const blocks = (board.get(team.id) || []).filter((b) => bookingKey(b.booking) !== bookingKey(booking));
      const clash = blocks.find((b) => !isProjected(b.booking) && overlaps(b, span));
      const win = workingWindow(availability.get(team.id), date);
      const bookedMin = blocks.reduce((s, b) => s + (b.end - b.start), 0);
      // They come from the job before this one, not from home, when they have one that day.
      const here = booking.address || {};
      const before = blocks.filter((b) => b.end <= span.start).sort((a, b) => b.end - a.end)[0];
      const after = blocks.filter((b) => b.start >= span.end).sort((a, b) => a.start - b.start)[0];
      const origin: Origin = before ? { from: 'previous', customer: before.booking.user?.name || `#${before.booking.id ?? ''}`, start: before.start, end: before.end } : { from: 'home' };
      const km = before ? distanceKm(before.booking.address || {}, here) : distanceKm(team, here);
      const transit = usesTransit(team);
      const travelMin = before ? travelMinutes(km, transit) : km == null ? null : travelMinutes(km, transit);
      const driveOn = after ? travelMinutes(distanceKm(here, after.booking.address || {}), transit) : null;
      let fit: Candidate['fit'];
      let note: string;
      if (win === 'off') {
        fit = 'off';
        note = 'Day off';
      } else if (clash) {
        fit = 'busy';
        note = `Busy ${fmtClock(clash.start)}–${fmtClock(clash.end)}`;
      } else if (win && (span.start < win.start || span.end > win.end || breakHit(win, span.start, span.end))) {
        fit = 'outside';
        note = `Works ${fmtWindow(win)}`;
      } else if (!win) {
        fit = 'unknown';
        note = 'No hours set';
      } else if (before && travelMin != null && span.start - before.end < travelMin) {
        fit = 'tight';
        note = `~${travelMin} min ${transit ? 'by transit' : 'drive'}, only ${Math.round(span.start - before.end)} min gap`;
      } else if (after && driveOn != null && after.start - span.end < driveOn) {
        fit = 'tight';
        note = `~${driveOn} min ${transit ? 'by transit' : 'drive'} to the next job, only ${Math.round(after.start - span.end)} min gap`;
      } else {
        fit = 'free';
        note = blocks.length ? `Free · ${blocks.length} other job${blocks.length > 1 ? 's' : ''} today` : 'Free all day';
      }
      // How far they will go, from their tags, measured over the same trip as the distance shown.
      const limits = parseTravelLimits((team.tags_info || []).map((t) => t?.name));
      const overLimit = overTravelLimit({ name: cleanTitle(team.title), limits, transit }, km);
      return { team, fit, note, km, origin, travelMin, bookedMin, overLimit, homeClash: homeClash(cleanerAvoids(team.tags_info || []), home) };
    })
    .sort((a, b) => rank(a) - rank(b) || Number(noArea(a.team)) - Number(noArea(b.team)) || (a.km ?? 999) - (b.km ?? 999) || a.bookedMin - b.bookedMin);
}
