// Client for the scheduling planner (/api/schedule on our own server).
import { ApiError, describeErrors } from '../api';
import type { PairsReport } from '../lib/pairs';

export type Tone = 'good' | 'neutral' | 'warn';
export interface Reason { text: string; tone: Tone }
export type CleanerStatus = 'active' | 'new' | 'not_ready' | 'off_schedule' | 'on_hold' | 'no_code';

export interface Cleaner {
  id: number;
  location_ids?: number[];
  name: string;
  status: CleanerStatus;
  status_label: string;
  assignable: boolean;
  is_new: boolean;
  gender: 'F' | 'M' | null;
  hours_type: 'FT' | 'PT' | null;
  color: string;
  area: string;
  phone: string | null;
  weekly_hours: number;
  tags: string[];
  rules: { transit: boolean; lastMinute: boolean; noShort: boolean; confirmFirst: boolean };
}

export interface Visit {
  key: string;
  id: number | null;
  location_id?: number | null;
  partner?: string | null;
  date: string;
  start: number;
  duration: number;
  time: string;
  customer_id: number | null;
  customer: string;
  area: string | null;
  freq: string;
  kind: 'weekly' | 'bi' | 'monthly' | 'tri' | 'one';
  prepaid: boolean;
  weeks: string;
  projected: boolean;
  cleaners: { id: number; name: string }[];
}

export interface Candidate {
  cleaner_id: number;
  name: string;
  color: string;
  status: CleanerStatus;
  score: number;
  fits: number;
  total: number;
  travel: number | null;
  reasons: Reason[];
}

export interface CleanerProfileData {
  taken_at: string;
  today_date: string;
  cleaner: Cleaner & { title: string };
  hours: { days: string; label: string }[];
  days_off: string[];
  changed_days: { date: string; hours: string; usual: string | null }[];
  week: { days: { date: string; day: string; past: boolean; working: boolean; unavailable: boolean; capacity_h: number; booked_h: number }[]; booked_h: number; capacity_h: number };
  today: (Visit & { end: string; services: string[]; drive_before: number | null; issues: string[]; note: string | null })[];
  today_drive_min: number;
  next14: { cleans: number; hours: number };
  rules: string[];
}

export interface Status { taken_at: string | null; full_at: string | null; running: boolean; last_error: string | null; refresh_minutes: number; full_minutes: number }

export interface Overview {
  taken_at: string;
  today: string;
  weeks: { from: string; to: string; cycle: string }[];
  rows: (Cleaner & { weeks: { booked: number; capacity: number; days_off: number }[] })[];
  unassigned: number[];
  areas: string[];
  counts: { cleaners: number; assignable: number; by_status: Record<CleanerStatus, number>; unassigned_visits: number; future_visits: number; open_changes: number };
}

export interface PlanCell { date: string; past: boolean; off: boolean; unavailable: boolean; hours: string | null; visits: Visit[]; gaps: { start: number; end: number; label: string; hours: number }[] }
export interface Plan {
  cleaner: Cleaner;
  days: string[];
  weeks: { cycle: string; from: string; to: string; booked: number; capacity: number; cells: PlanCell[] }[];
  avg_booked: number;
  home_clients: number;
  clients: number;
  hint: string;
}

export interface GapOptions {
  cleaner: Cleaner;
  date: string;
  gap: { start: number; end: number; label: string };
  options: { type: 'unassigned' | 'move'; visit: Visit; title: string; detail: string; distance_km?: number | null; action: 'assign' | 'contact'; exact: boolean }[];
}

export interface Series {
  key: string;
  customer_id: number;
  customer: string;
  freq: string;
  kind: Visit['kind'];
  prepaid: boolean;
  when: string;
  duration: number;
  area: string | null;
  first_date: string;
  visits: Visit[];
  projected: number;
  why: string | null;
  candidates: Candidate[];
}

export interface Continuity {
  clients: number;
  always: number;
  three_plus: number;
  visit_share: number | null;
  upcoming_count: number;
  upcoming: { visit: Visit; main: { id: number; name: string }; history: number; main_free: boolean; why: string }[];
  without_main: number;
}

export type ChangeKind = 'moved' | 'cancelled' | 'cleaner_changed' | 'availability' | 'unassigned' | 'outside_hours' | 'double_booked' | 'different_cleaner' | 'cleaner_unavailable' | 'short_team';
export interface ClientInfo {
  id: number;
  name: string;
  phone: string | null;
  recurring: boolean;
  main: { id: number; name: string; visits: number; of: number; available: boolean } | null;
  prefs: { female_only: boolean; prefers_female: boolean; prefers_male: boolean; consistent: boolean; prefers: string[]; avoid: string[] };
  notes: string[];
}
export interface Change {
  id: number;
  kind: ChangeKind;
  title: string;
  due: string | null;
  urgent: boolean;
  days_away: number | null;
  detail: Record<string, unknown> & { why?: string; hours?: string; with?: string[]; from_label?: string; to_label?: string; when_label?: string; duration?: number; from_names?: string[]; to_names?: string[]; main?: string; booked?: string[]; affected_visits?: Visit[]; needed?: number; have?: number; visit_hours?: number; long_hours?: number | null; repeats?: string | null };
  created_at: string;
  visit: (Visit & { end: string; services: string[] }) | null;
  cleaner: { id: number; location_ids?: number[]; name: string; status: string; hours: string | null; working: boolean } | null;
  client: ClientInfo | null;
  suggestions: Candidate[];
  series: { count: number; when: string; first: string; last: string; visit_keys: string[]; projected: number } | null;
  // Cleaner taken off the visit: the reason picked for each (null = still needed).
  drops?: { cleaner_id: number; reason: string | null }[];
}

export interface Slot {
  date: string;
  day: string;
  start: number;
  time: string;
  end: string;
  cycle: string;
  weeks: string;
  repeats: number;
  cleaner: { id: number; name: string; color: string; is_new: boolean };
  score: number;
  reasons: Reason[];
  travel: number | null;
}
// unmatched: names on tags that match no cleaner; ambiguous: a "prefers" name several cleaners share (nobody is boosted).
export interface ClientPrefs { female_only: boolean; prefers_female: boolean; prefers_male: boolean; consistent: boolean; prefers: string[]; avoid: string[]; unmatched?: string[]; ambiguous?: { name: string; cleaners: string[] }[] }
// source: 'profile' = read from the Launch27 profile just now; 'synced' = from the last sync.
export interface ClientWishes { prefs: ClientPrefs | null; source: 'profile' | 'synced' | null; blocked: { id: number; name: string; reason: string }[]; asked_for: number[] }
export interface SlotQuery { customer_id?: number; duration: number; kind: Visit['kind']; from?: string; days?: number; weekdays?: number[]; earliest?: number; latest?: number; cleaner?: 'same' | 'any'; booking_id?: number; locations?: number[] }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/schedule${path}`, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) window.dispatchEvent(new Event('l27:logged-out'));
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, describeErrors(data) || `${res.status} ${res.statusText}`, data);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

export const scheduleApi = {
  status: () => call<Status>('GET', '/status'),
  pairs: () => call<PairsReport>('GET', '/pairs'),
  overview: (locations?: number[] | null) => call<Overview>('GET', `/overview${locations ? `?locations=${locations.join(',')}` : ''}`),
  plan: (id: number) => call<Plan>('GET', `/plan/${id}`),
  cleanerProfile: (id: number) => call<CleanerProfileData>('GET', `/cleaner/${id}/profile`),
  gap: (cleaner: number, date: string, start: number, end: number) => call<GapOptions>('GET', `/gap?cleaner=${cleaner}&date=${date}&start=${start}&end=${end}`),
  unassigned: () => call<{ total_series: number; total_visits: number; series: Series[] }>('GET', '/unassigned'),
  continuity: (locations?: number[] | null) => call<Continuity>('GET', `/continuity${locations ? `?locations=${locations.join(',')}` : ''}`),
  changes: () => call<{ items: Change[]; today: string }>('GET', '/changes'),
  resolve: (id: number, resolution: 'fixed' | 'dismissed') => call<void>('POST', `/changes/${id}/resolve`, { resolution }),
  findSlots: (q: SlotQuery) => call<{ place_known: boolean; kind: Visit['kind']; frequency: string; duration: number; customer: { id: number; name: string; main: string | null } | null; asked_for: string[]; cleaner: 'same' | 'any'; no_usual: boolean; any_count: number | null; area?: { location_ids: number[] | null; source: 'booking' | 'customer' | 'view' | null }; left_out?: { id: number; name: string; reason: string }[]; other_area?: number; wishes: { prefs: ClientPrefs; source: 'profile' | 'synced' } | null; slots: Slot[] }>('POST', '/find-slots', q),
  clientWishes: (customerId: number) => call<ClientWishes>('GET', `/client/${customerId}/wishes`),
  assign: (visit_keys: string[], cleaner_id: number, recommended = false, override = false) => call<{ assigned: number; projected: number; cleaner: string; confirm_first: boolean }>('POST', '/assign', { visit_keys, cleaner_id, recommended, override }),
  unavailable: (cleaner_id: number, day: string, unavailable = true) => call<{ cleaner: string; day: string; unavailable: boolean; affected: number }>('PUT', '/unavailable', { cleaner_id, day, unavailable }),
  refresh: () => call<{ running: boolean }>('POST', '/refresh'),
  teamAvailability: (from?: string, days = 14) => call<TeamAvailability>('GET', `/team-availability?days=${days}${from ? `&from=${from}` : ''}`),
  availability: (id: number, from: string, to: string) => call<AvailabilityMonth>('GET', `/cleaner/${id}/availability?from=${from}&to=${to}`),
  availabilityHistory: (id: number) => call<{ changes: AvailabilityHistoryRow[] }>('GET', `/cleaner/${id}/availability/history`),
};

// ---------- a cleaner's availability: read from Launch27 now, and changed there (days off, hours on a date) ----------
export interface DayVisit extends Visit { end: string; outside: boolean }
export interface AvailabilityDay {
  date: string;
  usual: string | null;
  hours: string | null;
  kind: 'usual' | 'changed' | 'day_off' | 'off';
  change: { date: string; dayoff: boolean; start_time: string | null; end_time: string | null } | null;
  portal_off: boolean;
  notes: string[];
  booked_h: number;
  visits: DayVisit[];
}
export interface WeeklyRow { weekday: number; dayoff: boolean; start_time: string | null; end_time: string | null }
export interface AvailabilityMonth { cleaner: { id: number; name: string }; editable: boolean; today: string; weekly: WeeklyRow[]; days: AvailabilityDay[]; excluded: boolean; can: { weekly: boolean; exclude: boolean } }
export type WeekDayInput = { weekday: number; dayoff: true } | { weekday: number; blocks: { start_time: string; end_time: string }[] };
export type AvailabilityChange = { date: string; dayoff: true } | { date: string; start_time: string; end_time: string } | { date: string; usual: true };
export interface AffectedVisit { date: string; time: string; end: string; customer: string; booking_id: number | null }
export interface AvailabilityHistoryRow { id: number; date: string; before: { hours?: string | null; kind?: string; excluded?: boolean } | null; after: { dayoff?: boolean; start_time?: string; end_time?: string; weekly?: WeeklyRow[]; excluded?: boolean }; outcome: 'saved' | 'failed'; error: string | null; note: string | null; source: string; by_name: string | null; at: string }

/** Save: { saved } done; { needs_confirm, affected } when visits would be left outside their hours (send again with confirm). */
export async function saveAvailability(id: number, body: { changes?: AvailabilityChange[]; from?: string; to?: string; confirm?: boolean; note?: string }): Promise<{ saved?: unknown[]; affected: AffectedVisit[]; needs_confirm?: boolean }> {
  try {
    return await call('POST', `/cleaner/${id}/availability`, body);
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && err.fields?.code === 'visits') return { needs_confirm: true, affected: (err.fields.affected as AffectedVisit[]) || [] };
    throw err;
  }
}

// Assign from the planner. When the client's tags rule the cleaner out ("do not assign…",
// female only), the server refuses; ask, and assign anyway only on a clear yes.
export async function assignAsking(visit_keys: string[], cleaner_id: number, recommended = false) {
  try {
    return await scheduleApi.assign(visit_keys, cleaner_id, recommended);
  } catch (err) {
    if (err instanceof ApiError && err.fields?.code === 'client_wishes' && window.confirm(`${err.message}\n\nAssign anyway?`)) return scheduleApi.assign(visit_keys, cleaner_id, recommended, true);
    throw err;
  }
}

// ---------- the whole team, day by day (Contacts › Cleaners) ----------
export interface TeamDay { date: string; state: 'work' | 'changed' | 'off' | 'none'; hours: string | null; usual: string | null; capacity_h: number; booked_h: number }
export interface TeamCleaner { id: number; name: string; status: string; status_label: string; assignable: boolean; excluded: boolean; phone: string | null; color: string; area: string | null; week: { booked_h: number; capacity_h: number; days_off: number }; days: TeamDay[] }
export interface TeamAvailability { today: string; taken_at: string | null; dates: string[]; cleaners: TeamCleaner[] }

/** Usual weekly hours: { weekly } saved; { needs_confirm, affected } when visits would be left outside (send again with confirm). */
export async function saveWeekly(id: number, week: WeekDayInput[], confirm = false): Promise<{ affected: AffectedVisit[]; needs_confirm?: boolean }> {
  try {
    return await call('POST', `/cleaner/${id}/weekly`, { week, confirm });
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && err.fields?.code === 'visits') return { needs_confirm: true, affected: (err.fields.affected as AffectedVisit[]) || [] };
    throw err;
  }
}
export const setExcluded = (id: number, excluded: boolean) => call<{ excluded: boolean }>('PUT', `/cleaner/${id}/excluded`, { excluded });

// ---------- a cleaner's tags: read from Launch27 now, and changed there (docs/cleaner-tags.md) ----------
export interface CleanerTag { id: number; name: string }
export interface CleanerTags { tags: CleanerTag[]; all: CleanerTag[]; writes: boolean; l27_url: string }
export const cleanerTags = (id: number) => call<CleanerTags>('GET', `/cleaner/${id}/tags`);
export const saveCleanerTags = (id: number, change: { add: number[]; remove: number[] }) => call<{ tags: CleanerTag[] }>('PUT', `/cleaner/${id}/tags`, change);
