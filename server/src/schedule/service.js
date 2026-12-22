// Scheduling planner: sync from Launch27 (read-only), detect changes, answer the screens.
// Writes (assigning a cleaner) go to Launch27 with the signed-in user's own login.
import { SAMPLE_VERSION } from '../mock/launch27.js';
import { VERIFIED, excludeRequest, weeklyRequest } from './availability.js';
import { torontoInstant } from '../reports/raise.js';
import { avoidsList, homeClash, homeFacts, petsAnswer } from './home-prefs.js';
import { UTILIZATION } from '../reports/utilization-config.js';
import { clientId, clientLabel, harmonizePartners, noteHints, partnerOf } from '../commercial/partners.js';
import { NO_AREA, searchArea, splitByArea, worksIn } from './area.js';
import {
  FREQ_LABEL, STATUS_LABEL, addDays, areaOf, customerPrefs, cycleWeek, cycleWeeks, daysBetween, fitsDay, frequencyKind,
  isPrepaid, km, localDate, localMinutes, mainCleaner, mondayOf, openGaps, openMinutes, capacityMinutes, breakHit, windowBlocks, resolvePrefs, rulesOut, parseCleaner, rankCleaners, seriesDates,
  weekday, weeklyHours, workingWindow, travelMinutes,
} from './rules.js';
import { clashes, pairsOut, resolvePairs } from './pairs.js';
import { applyTagChange, sameTags, tagList, tagRequests } from './cleaner-tags.js';
import { hourlyCleaners, shortBy } from './crew.js';

const PAST_DAYS = 91;
const AHEAD_DAYS = 56;
// How cleaners' hours are read. Bump when that changes: the next look at the planner then re-reads
// everyone's hours instead of waiting for the hourly refresh.
const HOURS_VERSION = 5; // 3: one-day changes kept HISTORY_DAYS back; 4: 13 weeks back; 5: booking exclusions
// How far back cleaners' one-day changes, closed dates and days marked unavailable are kept, so
// Utilization can look at past weeks (visits go back PAST_DAYS).
export const HISTORY_DAYS = 91;
// How far back Launch27's booking exclusions (Daily spots) are read; older days use the daily record.
const EXCLUDED_BACK_DAYS = 14;
const exclusionMap = (list = []) => {
  const m = new Map();
  for (const x of list) {
    if (!m.has(x.cleaner_id)) m.set(x.cleaner_id, new Set());
    m.get(x.cleaner_id).add(x.date);
  }
  return m;
};
const AVAIL_CHUNK = 28; // days per availability request (Launch27's calendar asks for 42)
const NEAR_DAYS = 14; // problems are raised for this many days ahead
const NEAR_EVERY_MS = 3 * 60_000; // next 14 days of bookings
const FULL_EVERY_MS = 60 * 60_000; // cleaners' hours and status, the whole window
const CHANGE_DELAY_MS = 20_000; // after a booking change made in this app
const PROBLEM_KINDS = ['unassigned', 'outside_hours', 'double_booked', 'different_cleaner', 'cleaner_unavailable', 'short_team'];
const DAYNAME = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n) => String(n).padStart(2, '0');
const dateStr = (v) => (v == null ? null : typeof v === 'string' ? v.slice(0, 10) : `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`);
const nice = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
// A day's hours, every block: "8am–1pm, 2:15pm–6pm".
const hoursText = (w) => windowBlocks(w).map(([a, b]) => `${clock(a)}–${clock(b)}`).join(', ');
const clock = (min) => {
  const h = Math.floor(min / 60) % 24;
  const m = min % 60;
  return `${h % 12 || 12}${m ? `:${pad(m)}` : ''}${h >= 12 ? 'pm' : 'am'}`;
};

// Launch27's forecast of a visit it hasn't created yet can come without the service, notes or
// frequency of the booking it repeats; fill those in from that booking (or, failing that, the
// latest real booking for the same account and address) so it shows as the same client.
export function fillForecasts(visits) {
  const real = new Map(visits.filter((v) => v.id).map((v) => [Number(v.id), v]));
  const latestAt = new Map();
  for (const v of visits) {
    if (!v.id || v.account_id == null) continue;
    const k = `${v.account_id}|${String(v.addr || '').toLowerCase()}`;
    const cur = latestAt.get(k);
    if (!cur || v.date > cur.date) latestAt.set(k, v);
  }
  return visits.map((v) => {
    if (v.id) return v;
    const src = (v.series_id && real.get(Number(v.series_id))) || latestAt.get(`${v.account_id}|${String(v.addr || '').toLowerCase()}`);
    if (!src) return v;
    const kind = v.kind === 'one' && src.kind !== 'one' && !v.freq ? src.kind : v.kind;
    return {
      ...v,
      customer_id: src.customer_id, customer: src.customer, partner: v.partner || src.partner, partner_name: v.partner_name || src.partner_name, partner_kind: v.partner_kind || src.partner_kind, program: v.program || src.program,
      kind, freq: v.freq || src.freq, weeks: cycleWeeks(kind, v.date), prepaid: v.prepaid || src.prepaid,
      services: v.services?.length ? v.services : src.services, tags: v.tags?.length ? v.tags : src.tags,
      hourly_cleaners: v.hourly_cleaners ?? src.hourly_cleaners ?? null,
      phone: v.phone || src.phone, area: v.area || src.area, lat: v.lat ?? src.lat, lng: v.lng ?? src.lng,
    };
  });
}

// Launch27 booking -> the fields the planner needs.
export function slimVisit(b) {
  const u = b.user || {};
  const services = (b.services || []).map((x) => x.name).filter(Boolean);
  // Partners (Carefor, OWCS, hospital programs) book every client from one account:
  // each address is its own client, named from the first line of the staff notes.
  const partner = partnerOf(services, u.company_name);
  const perAddress = partner && (partner.kind === 'homemaking' || partner.kind === 'program');
  const street = b.address?.street || b.address?.full_address || '';
  const key = b.id ? String(b.id) : `f${b.forecasted_from_booking?.id || 'x'}-${String(b.service_date).slice(0, 10)}`;
  const start = localMinutes(b.service_date);
  const duration = Number(b.duration) || Math.round((b.teams?.[0]?.hours || 3) * 60);
  const kind = frequencyKind(b.frequency?.name);
  const date = localDate(b.service_date);
  return {
    key,
    id: b.id || null,
    series_id: b.forecasted_from_booking?.id || null,
    location_id: Number(b.location?.id ?? b.location_id) || null,
    date,
    start,
    duration,
    end: start + duration,
    customer_id: perAddress && u.id != null ? clientId(u.id, street) : u.id ?? null,
    account_id: u.id ?? null,
    // The Launch27 account's own name (partners book many clients from one account).
    account_name: perAddress || partner ? [u.company_name, u.name || [u.first_name, u.last_name].filter(Boolean).join(' ')].filter(Boolean).join(' · ') || null : null,
    customer: perAddress ? clientLabel(b.staff_notes, street) : u.name || [u.first_name, u.last_name].filter(Boolean).join(' ') || u.company_name || 'Customer',
    partner: partner?.key || null,
    partner_name: partner?.name || null,
    partner_kind: partner?.kind || null,
    program: partner?.program || null,
    addr: street || null,
    phone: b.phone || null,
    lat: b.address?.latitude ?? null,
    lng: b.address?.longitude ?? null,
    area: b.address?.city || null,
    freq: b.frequency?.name || null,
    kind,
    prepaid: isPrepaid(b.frequency?.name),
    weeks: cycleWeeks(kind, date),
    services,
    // "2 Cleaners x 3.00 Hours" on an hourly service: the cleaners the booking calls for (crew.js).
    hourly_cleaners: hourlyCleaners(b.services),
    team_ids: (b.teams || []).map((t) => Number(t.id)),
    team_hours: Object.fromEntries((b.teams || []).map((t) => [t.id, t.hours || 0])),
    // Customer tags plus cleaner wishes typed in the staff notes ("prefers…", "do not assign…").
    tags: [...(u.tags_info || []).map((t) => t.name).filter(Boolean), ...noteHints(b.staff_notes)],
    // The note wishes on their own, so profile tags read live can replace the synced ones.
    note_tags: noteHints(b.staff_notes),
    // The booking form's "Any Pets?" answer ("Yes - Dog"), for cleaners who can't work around pets.
    pets: petsAnswer(b.custom_fields),
    // The tip on the booking (Launch27's summary.tip, dollars), so a tip added in Launch27 (a
    // client tipping online) is noticed and listed on the booking's Changes tab (tipChanges).
    tip: tipOf(b),
  };
}

/** A booking's tip in dollars as Launch27 shows it (summary.tip); null when the row doesn't say. */
export function tipOf(b) {
  const t = b?.summary?.tip;
  if (t === null || t === undefined || t === '' || !Number.isFinite(Number(t))) return null;
  return Math.round(Number(t) * 100) / 100;
}

/**
 * Tips that changed between two reads of Launch27, on every booking both reads have: past visits
 * too, since a client usually tips after the visit. A read that did not carry the tip (a snapshot
 * from before tips were kept) is no comparison, so nothing is reported for it. Who changed it
 * is not known; the booking's Changes tab says so.
 */
export function tipChanges(prev, next) {
  const before = new Map((prev?.visits || []).filter((v) => v.id && v.tip != null).map((v) => [v.key, v]));
  const out = [];
  for (const a of next?.visits || []) {
    if (!a.id || a.tip == null) continue;
    const b = before.get(a.key);
    if (!b || Math.round(b.tip * 100) === Math.round(a.tip * 100)) continue;
    out.push({ booking_id: Number(a.id), from: b.tip, to: a.tip, visit_date: a.date || null, prev_read_at: prev.taken_at || null });
  }
  return out;
}
// What a client's home is known to have: pets from their next visit's "Any Pets?" answer (else
// their latest past one) and their tags; smoking from their tags only (Launch27 has no question).
export function homeOf(cu, tags = cu?.tags || []) {
  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const answered = (list) => list.filter((v) => v.pets);
  const next = answered(cu?.future || []).sort(byDate)[0];
  const last = answered(cu?.past || []).sort(byDate).at(-1);
  return homeFacts((next || last)?.pets || null, tags);
}

// dataTag (dev/QA): names the data underneath (sample version or QA copy) so a switch is noticed.
export function createSchedule({ db, config, fetchImpl = fetch, log = { info() {}, warn() {}, error() {} }, now = () => Date.now(), dataTag = () => SAMPLE_VERSION, writes = null, retryDelayMs = 2000 }) {
  let snap = null; // latest snapshot (in memory)
  let unavailable = new Map(); // cleanerId -> Set(dates)
  let running = null;
  let lastRun;
  let warnedNoCreds = false;

  const today = () => localDate(now());
  const get = async (bearer, path, query = {}) => {
    const u = new URL(config.l27BaseUrl + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    const res = await fetchImpl(u.toString(), { headers: { authorization: `Bearer ${bearer}`, accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw Object.assign(new Error(`Launch27 ${path} returned ${res.status}`), { l27Status: res.status });
    return res.json();
  };
  const pullAll = async (bearer, path, query, maxPages = 400) => {
    const out = [];
    for (let page = 0; page < maxPages; page++) {
      const rows = await get(bearer, path, { ...query, limit: 100, offset: page * 100 });
      if (!Array.isArray(rows) || !rows.length) break;
      out.push(...rows);
      if (rows.length < 100) break;
    }
    return out;
  };
  const pullRange = async (bearer, from, to) => {
    const seen = new Map();
    for (let a = from; a <= to; a = addDays(a, 30)) {
      const b = addDays(a, 29) < to ? addDays(a, 29) : to;
      for (const row of await pullAll(bearer, '/v1/staff/bookings', { from: a, to: b })) {
        const v = slimVisit(row);
        seen.set(v.key, v);
      }
    }
    return [...seen.values()];
  };
  async function syncBearer() {
    const creds = config.l27Mode === 'mock' ? { email: 'schedule-sync@example.com', password: config.mockPassword || 'demo' } : config.l27SyncEmail && config.l27SyncPassword ? { email: config.l27SyncEmail, password: config.l27SyncPassword } : null;
    if (!creds) return null;
    const res = await fetchImpl(`${config.l27BaseUrl}/latest/login`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(creds), signal: AbortSignal.timeout(30_000) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.bearer) throw new Error(`Launch27 login for the schedule sync failed (${res.status})`);
    return body.bearer;
  }

  async function loadUnavailable() {
    const rows = (await db.query('SELECT cleaner_id, day FROM schedule_unavailable WHERE day >= $1', [addDays(today(), -HISTORY_DAYS)])).rows;
    unavailable = new Map();
    for (const r of rows) {
      const id = Number(r.cleaner_id);
      if (!unavailable.has(id)) unavailable.set(id, new Set());
      unavailable.get(id).add(dateStr(r.day));
    }
  }
  async function load() {
    if (snap) return snap;
    const row = (await db.query('SELECT data FROM schedule_snapshots ORDER BY id DESC LIMIT 1')).rows[0];
    snap = row ? index(row.data) : null;
    await loadUnavailable();
    return snap;
  }

  // ---------- derived indexes over a snapshot ----------
  function index(raw) {
    // Partner accounts: every booking on them is one of their clients (see harmonizePartners).
    const data = { ...raw, visits: harmonizePartners(fillForecasts(raw.visits)) };
    const cleaners = data.cleaners;
    const byId = new Map(cleaners.map((c) => [c.id, c]));
    const t = data.today;
    const future = data.visits.filter((v) => v.date >= t);
    const past = data.visits.filter((v) => v.date < t);
    const busy = new Map(); // `${id}|${date}` -> visits
    for (const v of data.visits) {
      for (const id of v.team_ids) {
        const k = `${id}|${v.date}`;
        if (!busy.has(k)) busy.set(k, []);
        busy.get(k).push(v);
      }
    }
    // Customers: main cleaner, history, prefs.
    const customers = new Map();
    for (const v of data.visits) {
      if (v.customer_id == null) continue;
      if (!customers.has(v.customer_id)) customers.set(v.customer_id, { id: v.customer_id, name: v.customer, past: [], future: [], tags: v.tags, phone: v.phone });
      const c = customers.get(v.customer_id);
      (v.date < t ? c.past : c.future).push(v);
      if (v.tags?.length) c.tags = v.tags;
      if (v.note_tags) c.noteTags = v.note_tags.length || !c.noteTags ? v.note_tags : c.noteTags;
      if (v.phone) c.phone = v.phone;
    }
    for (const c of customers.values()) {
      const recurring = [...c.past, ...c.future].some((v) => v.kind !== 'one');
      c.recurring = recurring;
      c.main = mainCleaner(c.past.filter((v) => v.kind !== 'one')) || mainCleaner(c.past) || (recurring ? mainCleaner(c.future) : null);
      c.history = new Map();
      for (const v of c.past) for (const id of v.team_ids) c.history.set(id, (c.history.get(id) || 0) + 1);
      c.prefs = resolvePrefs(customerPrefs(c.tags || []), cleaners);
      c.prefs.home = homeOf(c);
    }
    // Cleaners tagged "do not pair with" each other, worked out against the actual cleaners.
    return { ...data, byId, future, past, busy, customers, pairs: resolvePairs(cleaners) };
  }

  const windowFor = (c, d) => workingWindow(c.availability, d, unavailable.get(c.id));
  // A date's one-off change in Launch27, against the usual weekly hours: 'off' (a day off on a usual
  // working day), 'changed' (other hours that day) or null. Days off saved from the portal live there.
  const dateChange = (c, d) => {
    const rows = c.availability || [];
    if (!rows.some((r) => r.date && String(r.date).slice(0, 10) === d)) return null;
    const usual = workingWindow(rows.filter((r) => !r.date), d);
    const w = workingWindow(rows, d);
    if (!w) return usual ? { kind: 'off' } : null;
    return !usual || hoursText(w) !== hoursText(usual) ? { kind: 'changed', hours: hoursText(w), usual: usual ? hoursText(usual) : null } : null;
  };
  // Off that day: marked in the portal (before days off went to Launch27) or a day off in Launch27.
  const dayOff = (c, d) => !!unavailable.get(c.id)?.has(d) || dateChange(c, d)?.kind === 'off';
  const busyFor = (s) => (id, d) => (s.busy.get(`${id}|${d}`) || []).map((v) => ({ start: v.start, end: v.end, lat: v.lat, lng: v.lng, key: v.key }));
  // `days` (a Set of weekdays, 0 = Sunday) limits both to those weekdays; left out, every day counts.
  const OPERATING_DAYS = new Set(UTILIZATION.operatingDays);
  function bookedHours(s, id, from, to, days = null) {
    let min = 0;
    // Each cleaner on a booking is there for its full scheduled Duration (not their share, not time on site).
    for (const v of s.visits) if (v.date >= from && v.date <= to && v.team_ids.includes(id) && (!days || days.has(weekday(v.date)))) min += v.duration;
    return min / 60;
  }
  function capacityHours(c, from, to, days = null) {
    let min = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (days && !days.has(weekday(d))) continue;
      const w = windowFor(c, d);
      if (w) min += capacityMinutes(w);
    }
    return min / 60;
  }
  const ctxFor = (s) => ({
    today: s.today,
    pairs: s.pairs,
    windowFor,
    busyFor: busyFor(s),
    weekLoad: (id, d) => {
      const c = s.byId.get(id);
      const from = mondayOf(d);
      return { booked: bookedHours(s, id, from, addDays(from, 6)), capacity: c ? capacityHours(c, from, addDays(from, 6)) : 0 };
    },
  });

  // ---------- problems & changes ----------
  // Visits without a cleaner, grouped into series (client + rhythm + weekday + time).
  function unassignedSeries(s) {
    const groups = new Map();
    for (const v of s.future.filter((x) => !x.team_ids.length)) {
      const k = `${v.customer_id}|${v.kind}|${weekday(v.date)}|${v.start}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(v);
    }
    for (const list of groups.values()) list.sort((a, b) => a.date.localeCompare(b.date));
    return groups;
  }
  const seriesWhen = (v) => `${DAYNAME[weekday(v.date)]} ${clock(v.start)}${v.kind === 'bi' ? ` · weeks ${v.weeks.split('').join('/')}` : v.kind === 'monthly' ? ` · week ${v.weeks}` : ''}`;

  function problems(s) {
    const out = [];
    for (const [k, list] of unassignedSeries(s)) {
      const v = list[0];
      out.push({ due: v.date, visit_key: v.key, customer_id: v.customer_id, kind: 'unassigned', key: `unassigned:${k}`, title: `No cleaner: ${v.customer} · ${seriesWhen(v)} · ${list.length} visit${list.length === 1 ? '' : 's'}`, detail: { series: k, freq: FREQ_LABEL[v.kind] } });
    }
    const until = addDays(s.today, NEAR_DAYS);
    for (const v of s.future) {
      if (v.date > until) continue;
      const cust = s.customers.get(v.customer_id);
      const base = { due: v.date, visit_key: v.key, customer_id: v.customer_id };
      const when = `${nice(v.date)} ${clock(v.start)}`;
      if (!v.team_ids.length) continue; // whole series, all 8 weeks: added below
      for (const id of v.team_ids) {
        const c = s.byId.get(id);
        if (!c) continue;
        if (!c.assignable || unavailable.get(id)?.has(v.date)) {
          out.push({ ...base, cleaner_id: id, kind: 'cleaner_unavailable', key: `cleaner_unavailable:${v.key}:${id}`, title: `${c.name} can't take ${v.customer} · ${when}`, detail: { why: unavailable.get(id)?.has(v.date) ? 'marked unavailable that day' : STATUS_LABEL[c.status].toLowerCase() } });
          continue;
        }
        const w = windowFor(c, v.date);
        if (!w || v.start < w[0] || v.end > w[1] || breakHit(w, v.start, v.end)) {
          out.push({ ...base, cleaner_id: id, kind: 'outside_hours', key: `outside_hours:${v.key}:${id}`, title: `Outside ${c.name}'s hours: ${v.customer} · ${when}`, detail: { hours: w ? hoursText(w) : 'not working that day' } });
        }
        const same = (s.busy.get(`${id}|${v.date}`) || []).filter((o) => o.key !== v.key && o.start < v.end && v.start < o.end);
        if (same.length && same.every((o) => o.key > v.key)) {
          out.push({ ...base, cleaner_id: id, kind: 'double_booked', key: `double_booked:${v.key}:${id}`, title: `${c.name} is double-booked · ${when}`, detail: { with: same.map((o) => o.customer) } });
        }
      }
      // Booked for more cleaners than are on it (an hourly service's count, or the booking's length).
      const short = shortBy(v, config.crewHours);
      if (short) {
        out.push({ ...base, cleaner_id: v.team_ids[0], kind: 'short_team', key: `short_team:${v.key}:${short.have}of${short.needed}`, title: `Short a cleaner: ${v.customer} · ${when} · ${short.have} of ${short.needed}`, detail: { needed: short.needed, have: short.have, why: short.why, visit_hours: Math.round(v.duration / 6) / 10, long_hours: short.hours, repeats: v.kind !== 'one' ? `${v.customer_id}|${v.kind}|${weekday(v.date)}|${v.start}` : null } });
      }
      if (cust?.main && v.kind !== 'one' && !v.team_ids.includes(cust.main.id)) {
        // Only when the usual cleaner could take it back: that is the one dispatch can act on.
        const main = s.byId.get(cust.main.id);
        const allowed = main && !rulesOut(cust.prefs, main) && !(cust.prefs.femaleOnly && main.gender !== 'F');
        const free = allowed && main?.assignable && fitsDay({ window: windowFor(main, v.date), busy: busyFor(s)(main.id, v.date), start: v.start, duration: v.duration, place: v, transit: main.rules.transit, ignoreKeys: new Set([v.key]) }).ok;
        if (main && free) out.push({ ...base, cleaner_id: cust.main.id, kind: 'different_cleaner', key: `different_cleaner:${v.key}:${v.team_ids.join('-')}`, title: `${main.name} is free to take back ${v.customer} · ${when}`, detail: { main: main.name, booked: v.team_ids.map((id) => s.byId.get(id)?.name || 'Unknown') } });
      }
    }
    return out;
  }

  // Compare two snapshots: what moved, what got cancelled, whose availability changed.
  function diff(prev, next) {
    const out = [];
    const t = next.today;
    const until = addDays(t, AHEAD_DAYS);
    const before = new Map(prev.visits.filter((v) => v.id && v.date >= t).map((v) => [v.key, v]));
    const after = new Map(next.visits.filter((v) => v.id && v.date >= t).map((v) => [v.key, v]));
    const name = (_, id) => next.byId.get(id)?.name || prev.byId?.get(id)?.name || 'Unknown';
    for (const [k, a] of after) {
      const b = before.get(k);
      if (!b) continue;
      if (a.date !== b.date || a.start !== b.start) {
        out.push({ kind: 'moved', key: `moved:${k}:${a.date}:${a.start}`, due: a.date, visit_key: k, customer_id: a.customer_id, cleaner_id: a.team_ids[0] || null, title: `${a.customer} moved from ${nice(b.date)} ${clock(b.start)} to ${nice(a.date)} ${clock(a.start)}`, detail: { from: { date: b.date, start: b.start }, to: { date: a.date, start: a.start } } });
      }
      const was = b.team_ids.join(',');
      const is = a.team_ids.join(',');
      if (was !== is && b.team_ids.length) {
        out.push({ kind: 'cleaner_changed', key: `cleaner_changed:${k}:${is || 'none'}`, due: a.date, visit_key: k, customer_id: a.customer_id, cleaner_id: b.team_ids[0], title: `${a.customer} · ${nice(a.date)}: ${b.team_ids.map((id) => name(next, id)).join(' & ')} → ${a.team_ids.length ? a.team_ids.map((id) => name(next, id)).join(' & ') : 'no cleaner'}`, detail: { from: b.team_ids, to: a.team_ids, date: a.date, start: a.start, booking_id: a.id || null, customer: a.customer } });
      }
    }
    for (const [k, b] of before) {
      if (after.has(k) || b.date > until) continue;
      if (next.visits.some((v) => v.key === k)) continue;
      const who = b.team_ids.map((id) => name(next, id)).join(' & ');
      out.push({ kind: 'cancelled', key: `cancelled:${k}`, due: b.date, visit_key: k, customer_id: b.customer_id, cleaner_id: b.team_ids[0] || null, title: `Cancelled: ${b.customer} · ${nice(b.date)} ${clock(b.start)}${who ? `, ${who} has ${Math.round(b.duration / 6) / 10}h free` : ''}`, detail: { date: b.date, start: b.start, duration: b.duration } });
    }
    for (const c of next.cleaners) {
      const old = prev.byId?.get(c.id);
      if (!old) continue;
      // Only hours that matter from today on: past one-day changes (kept for Utilization's past
      // weeks) coming or going is not a change to handle.
      const sig = (x) => JSON.stringify((x.availability || []).filter((r) => !r.date || String(r.date).slice(0, 10) >= t).map((r) => [r.date, r.weekday, r.dayoff, r.start_time, r.end_time]).sort());
      const statusChanged = old.assignable !== c.assignable;
      if (sig(old) === sig(c) && !statusChanged) continue;
      const affected = next.future.filter((v) => v.team_ids.includes(c.id)).filter((v) => {
        const w = windowFor(c, v.date);
        return !c.assignable || !w || v.start < w[0] || v.end > w[1] || !!breakHit(w, v.start, v.end);
      });
      out.push({ kind: 'availability', key: `availability:${c.id}:${sig(c).length}:${c.status}`, due: affected[0]?.date || t, cleaner_id: c.id, title: statusChanged ? `${c.name} is now ${STATUS_LABEL[c.status].toLowerCase()}: ${affected.length} upcoming visit${affected.length === 1 ? '' : 's'} affected` : `${c.name}'s hours changed: ${affected.length} upcoming visit${affected.length === 1 ? '' : 's'} no longer fit`, detail: { affected: affected.slice(0, 20).map((v) => v.key) } });
    }
    return out;
  }

  async function recordChanges(q, found) {
    // Open problems that are no longer true resolve themselves; past items too.
    const keys = new Set(found.map((f) => f.key));
    const open = (await q.query('SELECT id, key, kind, due FROM schedule_changes WHERE resolved_at IS NULL')).rows;
    for (const r of open) {
      const due = dateStr(r.due);
      if (due && due < today()) await q.query("UPDATE schedule_changes SET resolved_at = now(), resolution = 'past' WHERE id = $1", [r.id]);
      else if (PROBLEM_KINDS.includes(r.kind) && !keys.has(r.key)) await q.query("UPDATE schedule_changes SET resolved_at = now(), resolution = 'gone' WHERE id = $1", [r.id]);
    }
    // "Short a cleaner" is partly a guess (a long booking may be meant for one cleaner), so an answer sticks:
    // once someone marks it handled or dismisses it, that visit is not flagged again. Dismissing a repeating
    // client's visit ("one cleaner is right") covers the later visits of that series too (for six months).
    const answered = new Set((await q.query("SELECT key FROM schedule_changes WHERE kind = 'short_team' AND resolution IN ('fixed', 'dismissed') AND due >= $1", [today()])).rows.map((r) => r.key));
    const answeredSeries = new Set((await q.query("SELECT DISTINCT detail->>'repeats' AS k FROM schedule_changes WHERE kind = 'short_team' AND resolution = 'dismissed' AND detail->>'repeats' IS NOT NULL AND resolved_at > now() - interval '180 days'")).rows.map((r) => r.k));
    let added = 0;
    for (const f of found) {
      if (f.kind === 'short_team' && (answered.has(f.key) || answeredSeries.has(f.detail?.repeats))) continue;
      const res = await q.query(
        `INSERT INTO schedule_changes (key, kind, due, visit_key, customer_id, cleaner_id, title, detail) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
         ON CONFLICT (key) WHERE resolved_at IS NULL DO UPDATE SET title = EXCLUDED.title, detail = EXCLUDED.detail, due = EXCLUDED.due RETURNING id, (xmax = 0) AS inserted`,
        [f.key, f.kind, f.due || null, f.visit_key || null, f.customer_id ?? null, f.cleaner_id ?? null, f.title, JSON.stringify(f.detail || {})],
      );
      if (res.rows[0]?.inserted) added++;
      // A cleaner taken off an assigned visit: log the drop so dispatch can code the reason
      // (raise readiness counts cleaner-initiated ones). Dispatch's own removals are already
      // logged, with the moment they happened, so those rows are left alone.
      if (f.kind === 'cleaner_changed' && res.rows[0]?.id) {
        const removed = (f.detail.from || []).filter((id) => !(f.detail.to || []).includes(id));
        for (const cid of removed) {
          await q.query(
            `INSERT INTO cleaner_drops (cleaner_id, visit_key, booking_id, customer, visit_at, dropped_at, source, change_id) VALUES ($1,$2,$3,$4,$5,now(),'sync',$6)
             ON CONFLICT (visit_key, cleaner_id) DO UPDATE SET change_id = COALESCE(cleaner_drops.change_id, EXCLUDED.change_id)`,
            [cid, f.visit_key, f.detail.booking_id ?? null, f.detail.customer ?? null, new Date(torontoInstant(f.detail.date || f.due, f.detail.start ?? 9 * 60)).toISOString(), res.rows[0].id],
          );
        }
      }
    }
    return added;
  }

  // ---------- sync ----------
  // Two kinds of refresh, both read-only:
  //  - full (hourly): cleaners, their hours and status, 13 weeks back and 8 weeks ahead
  //  - near (every few minutes): just the next 14 days of bookings, merged into the last full
  //    copy. A booking that vanished from those 14 days is looked up on its own, so a visit moved
  //    further out reads as moved, not cancelled.
  let cachedBearer = null; // { bearer, at }
  async function bearerFor(given) {
    if (given) return given;
    if (cachedBearer && now() - cachedBearer.at < 30 * 60_000) return cachedBearer.bearer;
    const b = await syncBearer();
    if (b) cachedBearer = { bearer: b, at: now() };
    return b;
  }

  // A cleaner's hours from Launch27 (Team Availability), asked in two parts so one can never wipe
  // the other:
  //  - weekly hours: a plain request (no dates), as before Nov 9;
  //  - one-day changes (a day off, a short day): dated rows, asked AVAIL_CHUNK days at a time
  //    (Launch27's own calendar asks for 6 weeks at once).
  // A refusal that looks temporary (too many requests, server error, network) is retried once after
  // a pause. One that still fails keeps what the last snapshot had for that part and is recorded on
  // the cleaner (Utilization → Data check) and in the log; it is never read as "no hours".
  async function availabilityFor(bearer, id, t, prevRows) {
    const path = `/v1/staff/teams/${id}/availability`;
    const old = Array.isArray(prevRows) ? prevRows : null;
    const read = async (query) => {
      for (let attempt = 0; ; attempt++) {
        try {
          const rows = await get(bearer, path, query);
          if (!Array.isArray(rows)) return { rows: null, error: 'Launch27 answered with no list of hours' };
          return { rows, error: null };
        } catch (err) {
          const s = err.l27Status;
          const temporary = !s || s === 429 || s >= 500;
          if (temporary && attempt === 0) {
            await new Promise((r) => setTimeout(r, retryDelayMs));
            continue;
          }
          const why = s === 401 || s === 403 ? `not allowed for this login (${s})` : s === 404 ? 'not found (404)' : s === 429 ? 'too many requests (429)' : s ? `error ${s}` : `no answer (${String(err.message).slice(0, 80)})`;
          return { rows: null, error: `Launch27 refused: ${why}` };
        }
      }
    };
    const errors = [];
    const w = await read({});
    if (w.error) errors.push(w.error);
    const weekly = (w.rows || old || []).filter((r) => !r.date);
    const end = addDays(t, AHEAD_DAYS);
    const dated = [];
    for (let from = addDays(t, -HISTORY_DAYS); from <= end; from = addDays(from, AVAIL_CHUNK)) {
      const to = addDays(from, AVAIL_CHUNK - 1) < end ? addDays(from, AVAIL_CHUNK - 1) : end;
      const d = await read({ from, to });
      if (d.error) errors.push(`${d.error} (one-day changes ${from} to ${to})`);
      for (const r of d.rows || old || []) {
        const day = r.date ? String(r.date).slice(0, 10) : null;
        if (day && day >= from && day <= to) dated.push(r);
      }
    }
    return { rows: [...weekly, ...dated], error: errors[0] || null };
  }

  async function fullData(bearer, t, byPerson = false, prev = null) {
    const teams = (await pullAll(bearer, '/v1/staff/teams', {}, 40)).filter((x) => x.active !== false);
    const before = new Map((prev?.cleaners || []).map((c) => [c.id, c.availability]));
    const cleaners = [];
    let refused = 0;
    let firstError = null;
    for (let i = 0; i < teams.length; i += 4) {
      const batch = await Promise.all(teams.slice(i, i + 4).map(async (tm) => {
        const c = parseCleaner(tm);
        const av = await availabilityFor(bearer, tm.id, t, before.get(c.id));
        c.availability = av.rows;
        c.availability_error = av.error;
        if (av.error) {
          refused++;
          firstError ||= av.error;
        }
        c.weekly_hours = weeklyHours(c.availability);
        c.area = areaOf(c);
        c.share = tm.share || null;
        // For cleaner reports: Launch27 star rating and when the provider was created.
        c.stars = tm.stars != null ? Number(tm.stars) : null;
        c.ratings_count = tm.ratings_count != null ? Number(tm.ratings_count) : null;
        c.created_at = tm.created_at || null;
        return c;
      }));
      cleaners.push(...batch);
    }
    const visits = await pullRange(bearer, addDays(t, -PAST_DAYS), addDays(t, AHEAD_DAYS));
    const holidays = await closedDates(bearer, cleaners, t);
    const excluded = await bookingExclusions(bearer, cleaners, t);
    if (refused) log.warn("schedule: Launch27 refused some cleaners' hours; kept the last ones read", { refused, cleaners: teams.length, first_error: firstError });
    // What Launch27 sent, in short, for cleaners who come out with no working hours at all (names
    // and row shapes only), so a wrong reading can be compared with Launch27's Team Availability.
    const noHours = cleaners.filter((c) => !weeklyHours(c.availability) && c.assignable);
    const shape = (r) => [r.date ? String(r.date).slice(0, 10) : `wd${r.weekday}`, r.dayoff ? 'off' : `${r.start_time ?? '-'}/${r.end_time ?? '-'}`].join(' ');
    log.info('schedule: cleaner hours read', {
      cleaners: cleaners.length,
      with_weekly_hours: cleaners.filter((c) => weeklyHours(c.availability) > 0).length,
      no_hours: noHours.length,
      examples: noHours.slice(0, 12).map((c) => ({ id: c.id, name: c.name, weekly_rows: c.availability.filter((r) => !r.date).length, dated_rows: c.availability.filter((r) => r.date).length, first_rows: c.availability.slice(0, 4).map(shape) })),
    });
    const iso = new Date(now()).toISOString();
    // cleaners_by: whose login read the cleaners' hours ("sync login" or a person who opened the planner).
    return { taken_at: iso, full_at: iso, today: t, cycle_anchor: '2026-11-02', cleaners, visits, holidays, excluded, cleaners_by: byPerson ? 'person' : 'sync', hours_v: HOURS_VERSION };
  }

  // Company closed dates (Launch27 "closed dates", per location) in the planner's window.
  // Read-only; if Launch27 refuses, the report simply has none.
  async function closedDates(bearer, cleaners, t) {
    const locs = [...new Set(cleaners.flatMap((c) => c.location_ids || []))];
    const out = [];
    for (const loc of locs) {
      const rows = await pullAll(bearer, '/v1/staff/holidays', { locations: loc }, 20).catch(() => []);
      for (const h of rows) {
        const date = String(h.date || '').slice(0, 10);
        if (date >= addDays(t, -HISTORY_DAYS) && date <= addDays(t, AHEAD_DAYS)) out.push({ date, start_time: h.start_time || null, end_time: h.end_time || null, description: h.description || null, location_id: loc });
      }
    }
    return out;
  }

  // Dates a cleaner is excluded from booking in Launch27's Daily spots (e.g. off the schedule for one
  // day without a day off in their hours): excluded from every spot they appear in that day, in
  // every location. Read-only; if Launch27 refuses, there are none. -> [{ date, cleaner_id }]
  async function bookingExclusions(bearer, cleaners, t) {
    const locs = [...new Set(cleaners.flatMap((c) => c.location_ids || []))];
    const seen = new Map(); // `${date}|${id}` -> { out, in }
    const end = addDays(t, AHEAD_DAYS);
    for (const loc of locs) {
      for (let from = addDays(t, -EXCLUDED_BACK_DAYS); from <= end; from = addDays(from, 7)) {
        const to = addDays(from, 6) < end ? addDays(from, 6) : end;
        const res = await get(bearer, `/v1/staff/locations/${loc}/spots`, { from, to }).catch(() => null);
        for (const day of res?.days || []) {
          const date = String(day.date || '').slice(0, 10);
          if (!date) continue;
          for (const sp of day.spots || []) {
            for (const id of sp.teams?.excluded_ids || []) {
              const k = `${date}|${id}`;
              const x = seen.get(k) || { out: 0, in: 0 };
              x.out++;
              seen.set(k, x);
            }
            for (const id of sp.teams?.available_ids || []) {
              const k = `${date}|${id}`;
              const x = seen.get(k) || { out: 0, in: 0 };
              x.in++;
              seen.set(k, x);
            }
          }
        }
      }
    }
    const known = new Set(cleaners.map((c) => c.id));
    return [...seen].filter(([, x]) => x.out > 0 && x.in === 0).map(([k]) => ({ date: k.split('|')[0], cleaner_id: Number(k.split('|')[1]) })).filter((x) => known.has(x.cleaner_id));
  }

  async function nearData(bearer, prev, t) {
    const until = addDays(t, NEAR_DAYS);
    const fresh = await pullRange(bearer, t, until);
    const freshKeys = new Set(fresh.map((v) => v.key));
    const extra = [];
    const gone = new Set();
    for (const v of prev.visits) {
      if (!v.id || v.date < t || v.date > until || freshKeys.has(v.key)) continue;
      try {
        const b = await get(bearer, `/v1/staff/bookings/${v.id}`);
        if (b && b.active !== false && b.service_date) extra.push(slimVisit(b));
        else gone.add(v.key);
      } catch {
        gone.add(v.key);
      }
    }
    const replaced = new Set([...freshKeys, ...extra.map((v) => v.key), ...gone]);
    const kept = prev.visits.filter((v) => !(v.date >= t && v.date <= until) && !replaced.has(v.key));
    return { taken_at: new Date(now()).toISOString(), full_at: prev.full_at || prev.taken_at, today: t, cycle_anchor: prev.cycle_anchor, cleaners: prev.cleaners, holidays: prev.holidays || [], excluded: prev.excluded || [], cleaners_by: prev.cleaners_by || null, hours_v: prev.hours_v || null, visits: [...kept, ...fresh, ...extra] };
  }

  async function sync({ bearer, trigger = 'manual', kind = 'full' } = {}) {
    const run = (await db.query('INSERT INTO schedule_runs (trigger) VALUES ($1) RETURNING *', [`${trigger}:${kind}`])).rows[0];
    lastRun = run;
    try {
      const byPerson = !!bearer; // a signed-in person's own login, not the sync login
      bearer = await bearerFor(bearer);
      if (!bearer) throw new Error('No Launch27 login for the schedule sync (set L27_SYNC_EMAIL and L27_SYNC_PASSWORD)');
      const t = today();
      const loaded = await load();
      // Sample data (dev/QA only) was regenerated: start over rather than diffing against it.
      const sample = config.l27Mode === 'mock' ? dataTag() : undefined;
      const restart = config.l27Mode === 'mock' && loaded && loaded.sample !== sample;
      const prev = restart ? null : loaded;
      const doNear = kind === 'near' && prev && prev.today === t;
      const data = { ...(doNear ? await nearData(bearer, prev, t) : await fullData(bearer, t, byPerson, prev)), sample };
      await loadUnavailable();
      const next = index(data);
      const found = [...(prev ? diff(prev, next) : []), ...problems(next)];
      const tips = prev ? tipChanges(prev, data) : [];
      let added = 0;
      await db.tx(async (q) => {
        if (restart) await q.query("UPDATE schedule_changes SET resolved_at = now(), resolution = 'gone' WHERE resolved_at IS NULL");
        await q.query('INSERT INTO schedule_snapshots (data) VALUES ($1::jsonb)', [JSON.stringify(data)]);
        await q.query('DELETE FROM schedule_snapshots WHERE id NOT IN (SELECT id FROM schedule_snapshots ORDER BY id DESC LIMIT 2)');
        added = await recordChanges(q, found);
        // A tip changed in Launch27 (e.g. a client tipping online): kept for the booking's Changes tab.
        for (const c of tips) {
          await q.query('INSERT INTO booking_tip_changes (booking_id, tip_from, tip_to, visit_date, prev_read_at, seen_at) VALUES ($1,$2,$3,$4,$5,$6)', [c.booking_id, c.from, c.to, c.visit_date, c.prev_read_at, data.taken_at]);
        }
      });
      snap = next;
      await recordDays(next);
      lastRun = (await db.query("UPDATE schedule_runs SET status = 'done', finished_at = now(), visits = $2, cleaners = $3, changes = $4 WHERE id = $1 RETURNING *", [run.id, data.visits.length, data.cleaners.length, added])).rows[0];
      log.info('schedule updated', { trigger, kind: doNear ? 'near' : 'full', visits: data.visits.length, cleaners: data.cleaners.length, changes: added, tips: tips.length });
      return lastRun;
    } catch (err) {
      if (/returned 401/.test(err.message)) cachedBearer = null;
      lastRun = (await db.query("UPDATE schedule_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1 RETURNING *", [run.id, String(err.message).slice(0, 500)])).rows[0];
      log.error('schedule sync failed', { trigger, error: err.message });
      throw err;
    }
  }
  function start(opts) {
    if (!running) running = sync(opts).catch(() => null).finally(() => (running = null));
    return running;
  }
  // A booking changed in this app: quick refresh shortly after (one for a burst of edits).
  let soonTimer = null;
  function soon(bearer) {
    if (soonTimer) return;
    soonTimer = setTimeout(() => {
      soonTimer = null;
      if (running) running.then(() => start({ bearer, trigger: 'change', kind: 'near' }));
      else start({ bearer, trigger: 'change', kind: 'near' });
    }, CHANGE_DELAY_MS);
    soonTimer.unref?.();
  }
  async function latestRun() {
    if (lastRun === undefined) lastRun = (await db.query('SELECT * FROM schedule_runs ORDER BY id DESC LIMIT 1')).rows[0] || null;
    return lastRun;
  }
  // Called by the background worker, and (with the viewer's own Launch27 login) whenever
  // someone has the planner open, so it stays fresh even without a dedicated sync login.
  // Only reads from Launch27.
  async function maybeRun({ bearer = null } = {}) {
    if (running) return;
    const last = await latestRun();
    const t = now();
    if (last?.status === 'failed' && t - new Date(last.started_at).getTime() < 10 * 60_000) return;
    if (!bearer && config.l27Mode !== 'mock' && !(config.l27SyncEmail && config.l27SyncPassword)) {
      if (!warnedNoCreds) log.warn('schedule: no background refresh until L27_SYNC_EMAIL and L27_SYNC_PASSWORD are set; it refreshes while someone has the planner open');
      warnedNoCreds = true;
      return;
    }
    const s = await load();
    const fullAge = s ? t - new Date(s.full_at || s.taken_at).getTime() : Infinity;
    const anyAge = s ? t - new Date(s.taken_at).getTime() : Infinity;
    const trigger = bearer ? 'viewer' : s ? 'auto' : 'boot';
    if (!s || fullAge >= FULL_EVERY_MS || s.today !== today() || s.hours_v !== HOURS_VERSION) start({ bearer: bearer || undefined, trigger, kind: 'full' });
    else if (anyAge >= NEAR_EVERY_MS) start({ bearer: bearer || undefined, trigger, kind: 'near' });
  }

  // ---------- reads ----------
  const EXCLUDED = 'Excluded from schedule in Launch27';
  async function need() {
    const s = await load();
    if (!s) throw Object.assign(new Error('The schedule has not been loaded yet. It loads automatically within a few minutes, or click "Refresh now".'), { status: 409 });
    return s;
  }
  // Launch27 says where each cleaner works. If it has told us that for nobody (a read that came back
  // without locations), nobody is filtered by area: better every cleaner than an empty list.
  const areasKnown = (s) => s.cleaners.some((c) => (c.location_ids || []).length);
  // Cleaners who can be suggested for this visit: the ones who work in its Launch27 location.
  const cleanersFor = (s, v) => (v?.location_id && areasKnown(s) ? s.cleaners.filter((c) => worksIn(c, [v.location_id])) : s.cleaners);
  const cleanerOut = (c) => ({ id: c.id, location_ids: c.location_ids || [], lat: c.lat, lng: c.lng, name: c.name, status: c.status, status_label: STATUS_LABEL[c.status], assignable: c.assignable, excluded: !!c.excluded, is_new: c.isNew, gender: c.gender, hours_type: c.hoursType, color: c.color, area: c.area, phone: c.phone, weekly_hours: c.weekly_hours, tags: c.tags, rules: c.rules, stars: c.stars ?? null, ratings_count: c.ratings_count ?? null, created_at: c.created_at ?? null, share: c.share ?? null });

  async function status() {
    const last = await latestRun();
    const s = await load();
    return { taken_at: s?.taken_at || null, full_at: s?.full_at || s?.taken_at || null, running: !!running, last_error: last?.status === 'failed' ? last.error : null, refresh_minutes: NEAR_EVERY_MS / 60_000, full_minutes: FULL_EVERY_MS / 60_000 };
  }

  // locations: one brand's Launch27 location ids (brand switcher); null = both brands.
  const inLocs = (locations) => {
    const ids = Array.isArray(locations) && locations.length ? new Set(locations.map(Number)) : null;
    return (v) => !ids || ids.has(Number(v.location_id));
  };
  async function overview({ locations = null } = {}) {
    const s = await need();
    const inLoc = inLocs(locations);
    const weekStart = mondayOf(s.today);
    const weeks = Array.from({ length: 8 }, (_, i) => {
      const from = addDays(weekStart, i * 7);
      return { from, to: addDays(from, 6), cycle: cycleWeek(from) };
    });
    const active = s.cleaners.filter((c) => c.assignable || s.future.some((v) => v.team_ids.includes(c.id)));
    const rows = active.map((c) => ({
      ...cleanerOut(c),
      weeks: weeks.map((w) => {
        const booked = bookedHours(s, c.id, w.from < s.today ? s.today : w.from, w.to);
        const capacity = capacityHours(c, w.from < s.today ? s.today : w.from, w.to);
        const off = [...(unavailable.get(c.id) || [])].filter((d) => d >= w.from && d <= w.to).length;
        // The same on the days the business operates only (Monday to Saturday), for the reports'
        // "Hours filled": a Sunday left open in Launch27 doesn't lower it.
        const start = w.from < s.today ? s.today : w.from;
        const bookedOps = bookedHours(s, c.id, start, w.to, OPERATING_DAYS);
        const capacityOps = capacityHours(c, start, w.to, OPERATING_DAYS);
        return { booked: Math.round(booked * 10) / 10, capacity: Math.round(capacity * 10) / 10, booked_ops: Math.round(bookedOps * 10) / 10, capacity_ops: Math.round(capacityOps * 10) / 10, days_off: off };
      }),
    }));
    const unassigned = weeks.map((w) => Math.round(s.future.filter((v) => inLoc(v) && !v.team_ids.length && v.date >= w.from && v.date <= w.to).reduce((h, v) => h + v.duration / 60, 0) * 10) / 10);
    const open = await db.query('SELECT count(*)::int AS n FROM schedule_changes WHERE resolved_at IS NULL');
    return {
      taken_at: s.taken_at,
      today: s.today,
      weeks,
      rows: rows.sort((a, b) => Number(b.assignable) - Number(a.assignable) || a.name.localeCompare(b.name)),
      unassigned,
      areas: [...new Set(rows.map((r) => r.area))].sort(),
      counts: {
        cleaners: s.cleaners.length,
        assignable: s.cleaners.filter((c) => c.assignable).length,
        by_status: Object.fromEntries(Object.keys(STATUS_LABEL).map((k) => [k, s.cleaners.filter((c) => c.status === k).length])),
        unassigned_visits: s.future.filter((v) => !v.team_ids.length).length,
        future_visits: s.future.length,
        open_changes: open.rows[0].n,
      },
    };
  }

  const visitOut = (s, v) => ({
    key: v.key, id: v.id, location_id: v.location_id ?? null, date: v.date, start: v.start, duration: v.duration, time: clock(v.start), customer_id: v.customer_id, customer: v.customer,
    area: v.area, freq: FREQ_LABEL[v.kind], kind: v.kind, prepaid: v.prepaid, weeks: v.weeks, projected: !v.id,
    // Short partner label for cards ("OWCS", "Carefor", "QCH @ Home"); null for ordinary customers.
    partner: v.program || (v.partner_kind === 'homemaking' ? String(v.partner_name || '').replace(/\s+homemaking$/i, '') : null) || null,
    cleaners: v.team_ids.map((id) => ({ id, name: s.byId.get(id)?.name || 'Unknown' })),
  });

  // One cleaner over the next 4 weeks, laid out as weeks (A-D) by weekday.
  async function plan(cleanerId) {
    const s = await need();
    const c = s.byId.get(Number(cleanerId));
    if (!c) throw Object.assign(new Error('Unknown cleaner'), { status: 404 });
    const start = mondayOf(s.today);
    const days = [1, 2, 3, 4, 5, 6, 0].filter((d) => c.availability.some((r) => !r.date && Number(r.weekday) === d && !r.dayoff) || s.future.some((v) => v.team_ids.includes(c.id) && weekday(v.date) === d));
    const weeks = Array.from({ length: 4 }, (_, i) => {
      const from = addDays(start, i * 7);
      const cells = days.map((wd) => {
        const d = addDays(from, (wd + 6) % 7);
        const visits = (s.busy.get(`${c.id}|${d}`) || []).slice().sort((a, b) => a.start - b.start);
        const w = windowFor(c, d);
        const gaps = d < s.today ? [] : openGaps(w, visits, 120).map(([a, b]) => ({ start: a, end: b, label: `${clock(a)}–${clock(b)}`, hours: Math.round((b - a) / 6) / 10 }));
        return { date: d, past: d < s.today, off: !w, unavailable: dayOff(c, d), hours: w ? `${clock(w[0])}–${clock(w[1])}` : null, visits: visits.map((v) => visitOut(s, v)), gaps };
      });
      const booked = bookedHours(s, c.id, from, addDays(from, 6));
      return { cycle: cycleWeek(from), from, to: addDays(from, 6), booked: Math.round(booked * 10) / 10, capacity: Math.round(capacityHours(c, from, addDays(from, 6)) * 10) / 10, cells };
    });
    // Continuity: of this cleaner's recurring clients, how many have them as main cleaner.
    const theirs = [...s.customers.values()].filter((cu) => cu.recurring && cu.future.some((v) => v.team_ids.includes(c.id)));
    const homeClients = theirs.filter((cu) => cu.main?.id === c.id).length;
    const ac = weeks[0].booked + weeks[2].booked;
    const bd = weeks[1].booked + weeks[3].booked;
    const cap = c.weekly_hours;
    const avg = weeks.reduce((a, w) => a + w.booked, 0) / 4;
    const hint = Math.abs(ac - bd) / 2 >= 3
      ? `Weeks ${ac > bd ? 'A/C' : 'B/D'} carry ${Math.round(Math.abs(ac - bd) / 2)}h more per week than ${ac > bd ? 'B/D' : 'A/C'}. Moving a biweekly client to the other week evens the load (dispatch contacts the customer first).`
      : cap - avg >= 3 ? `About ${Math.round(cap - avg)}h a week is still open. Click an open slot to see who could fill it.` : 'Nearly full and well balanced.';
    return { cleaner: cleanerOut(c), days: days.map((d) => DAYNAME[d]), weeks, avg_booked: Math.round(avg * 10) / 10, home_clients: homeClients, clients: theirs.length, hint };
  }

  // Options to fill one open gap of a cleaner.
  async function gapOptions(cleanerId, date, gapStart, gapEnd) {
    const s = await need();
    const c = s.byId.get(Number(cleanerId));
    if (!c) throw Object.assign(new Error('Unknown cleaner'), { status: 404 });
    const anchor = (s.busy.get(`${c.id}|${date}`) || [])[0] || c;
    const options = [];
    // Unassigned visits that day (or series that include that day) which fit.
    for (const v of s.future.filter((x) => !x.team_ids.length && x.date === date)) {
      const startAt = Math.max(gapStart, Math.min(v.start, gapEnd - v.duration));
      if (startAt + v.duration > gapEnd) continue;
      const f = fitsDay({ window: windowFor(c, date), busy: busyFor(s)(c.id, date), start: v.start, duration: v.duration, place: v, transit: c.rules.transit });
      const dist = km(anchor, v);
      if (!f.ok && !(v.start >= gapStart && v.end <= gapEnd)) continue;
      options.push({ type: 'unassigned', visit: visitOut(s, v), title: `${v.customer} · ${FREQ_LABEL[v.kind]}`, detail: `${clock(v.start)} · ${Math.round(v.duration / 6) / 10}h${v.area ? ` · ${v.area}` : ''} · needs a cleaner`, distance_km: dist == null ? null : Math.round(dist * 10) / 10, action: 'assign', exact: f.ok });
    }
    // A biweekly of this cleaner in the other phase, same weekday, that could move here.
    const opposite = addDays(date, 7);
    const back = addDays(date, -7);
    for (const v of [...(s.busy.get(`${c.id}|${opposite}`) || []), ...(s.busy.get(`${c.id}|${back}`) || [])].filter((x) => x.kind === 'bi')) {
      if (v.start < gapStart || v.start + v.duration > gapEnd) continue;
      options.push({ type: 'move', visit: visitOut(s, v), title: `Move ${v.customer} to this week`, detail: `Biweekly · same cleaner, weekday and time · evens out the weeks`, action: 'contact', exact: true });
    }
    options.sort((a, b) => Number(b.exact) - Number(a.exact) || (a.distance_km ?? 99) - (b.distance_km ?? 99));
    return { cleaner: cleanerOut(c), date, gap: { start: gapStart, end: gapEnd, label: `${clock(gapStart)}–${clock(gapEnd)}` }, options: options.slice(0, 8) };
  }

  // Unassigned visits grouped into series (customer + rhythm), with ranked cleaners.
  async function unassigned({ withCandidates = true, limit = 60 } = {}) {
    const s = await need();
    const ctx = ctxFor(s);
    const groups = new Map();
    for (const v of s.future.filter((x) => !x.team_ids.length)) {
      const k = `${v.customer_id}|${v.kind}|${weekday(v.date)}|${v.start}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(v);
    }
    const out = [];
    for (const [k, list] of groups) {
      list.sort((a, b) => a.date.localeCompare(b.date));
      const v = list[0];
      const cust = s.customers.get(v.customer_id);
      const main = cust?.main ? s.byId.get(cust.main.id) : null;
      let why = null;
      if (main) {
        const w = windowFor(main, v.date);
        why = !main.assignable ? `Usual cleaner ${main.name} is ${STATUS_LABEL[main.status].toLowerCase()}` : !w ? `Usual cleaner ${main.name} isn't working ${DAYNAME[weekday(v.date)]}s` : `Usual cleaner is ${main.name}`;
      } else if (!cust?.past.length) why = 'New client: no usual cleaner yet';
      const job = { dates: list.map((x) => x.date), start: v.start, duration: v.duration, place: { lat: v.lat, lng: v.lng }, customerId: v.customer_id, kind: v.kind, services: v.services, prefs: cust?.prefs, mainCleanerId: cust?.main?.id, history: cust?.history, firstDate: v.date };
      out.push({
        key: k,
        customer_id: v.customer_id,
        customer: v.customer,
        freq: FREQ_LABEL[v.kind],
        kind: v.kind,
        prepaid: v.prepaid,
        when: `${DAYNAME[weekday(v.date)]} ${clock(v.start)}${v.kind === 'bi' ? ` · weeks ${v.weeks.split('').join('/')}` : v.kind === 'monthly' ? ` · week ${v.weeks}` : ''} · from ${nice(v.date)}`,
        duration: v.duration,
        area: v.area,
        first_date: v.date,
        visits: list.map((x) => visitOut(s, x)),
        projected: list.filter((x) => !x.id).length,
        why,
        candidates: withCandidates ? rankCleaners(job, cleanersFor(s, v), ctx, { limit: 4 }) : [],
      });
    }
    out.sort((a, b) => a.first_date.localeCompare(b.first_date));
    return { taken_at: s.taken_at, total_series: out.length, total_visits: s.future.filter((x) => !x.team_ids.length).length, series: out.slice(0, limit) };
  }

  async function continuity({ locations = null } = {}) {
    const s = await need();
    const inLoc = inLocs(locations);
    let clients = 0;
    let always = 0;
    let three = 0;
    let visits = 0;
    let withMain = 0;
    for (const cu of s.customers.values()) {
      const past = cu.past.filter((v) => inLoc(v) && v.kind !== 'one' && v.team_ids.length);
      if (past.length < 3) continue;
      clients++;
      const counts = new Map();
      for (const v of past) for (const id of v.team_ids) counts.set(id, (counts.get(id) || 0) + 1);
      const top = Math.max(...counts.values());
      const topId = [...counts].find(([, n]) => n === top)[0];
      visits += past.length;
      withMain += past.filter((v) => v.team_ids.includes(topId)).length;
      if (counts.size === 1) always++;
      if (counts.size >= 3) three++;
    }
    const until = addDays(s.today, 28);
    const upcoming = [];
    for (const v of s.future) {
      if (v.date > until || v.kind === 'one' || !inLoc(v)) continue;
      const cu = s.customers.get(v.customer_id);
      if (!cu?.main || v.team_ids.includes(cu.main.id)) continue;
      const main = s.byId.get(cu.main.id);
      if (!main) continue;
      const f = main.assignable ? fitsDay({ window: windowFor(main, v.date), busy: busyFor(s)(main.id, v.date), start: v.start, duration: v.duration, place: v, transit: main.rules.transit, ignoreKeys: new Set([v.key]) }) : { ok: false, reason: STATUS_LABEL[main.status].toLowerCase() };
      upcoming.push({ visit: visitOut(s, v), main: { id: main.id, name: main.name }, history: cu.main.visits, main_free: f.ok, why: f.ok ? 'Usual cleaner is free' : `Usual cleaner: ${f.reason}` });
    }
    const noMain = [...s.customers.values()].filter((cu) => cu.recurring && cu.future.some(inLoc) && !cu.main).length;
    return { taken_at: s.taken_at, clients, always, three_plus: three, visit_share: visits ? withMain / visits : null, upcoming_count: upcoming.length, upcoming: upcoming.slice(0, 100), without_main: noMain };
  }

  // What the client wants as of right now. The synced copy can be an hour behind Launch27, and a
  // client with no bookings in the window has none at all, so with a login the profile tags are
  // read live; wishes typed in booking notes still come from the sync. source: 'profile' (live),
  // 'synced' (Launch27 could not be reached) or null (nothing known about this client).
  async function clientWishes(s, customerId, bearer) {
    const id = Number(customerId);
    if (!id) return null;
    const cu = s.customers.get(id) || null;
    // Partner clients (one per address) carry the tags of the Launch27 account that books them.
    const accountId = id > 0 ? id : [...(cu?.future || []), ...(cu?.past || [])].find((v) => v.account_id != null)?.account_id;
    let live = null;
    if (bearer && accountId) {
      try {
        const res = await fetchImpl(`${config.l27BaseUrl}/v1/staff/customers/${accountId}`, { headers: { authorization: `Bearer ${bearer}`, accept: 'application/json' }, signal: AbortSignal.timeout(8_000) });
        if (res.ok) live = ((await res.json())?.tags_info || []).map((t) => t?.name).filter(Boolean);
        else log.warn('schedule: could not read client tags live', { customer: accountId, status: res.status });
      } catch (err) {
        log.warn('schedule: could not read client tags live', { customer: accountId, error: err.message });
      }
    }
    if (!live) return cu ? { prefs: cu.prefs, source: 'synced' } : null;
    // Snapshots from before note wishes were kept apart: keep everything synced, to be safe.
    const tags = [...live, ...(cu ? cu.noteTags ?? cu.tags ?? [] : [])];
    return { prefs: { ...resolvePrefs(customerPrefs(tags), s.cleaners), home: homeOf(cu, tags) }, source: 'profile' };
  }
  // Why this cleaner must not be sent to a client with these wishes (null = fine).
  const blockedWhy = (prefs, c) => (rulesOut(prefs, c) ? 'Client asked never to have them' : prefs?.femaleOnly && c.gender !== 'F' ? 'Client wants a female cleaner only' : homeClash(c.rules.avoids, prefs?.home));
  // For screens that pick a cleaner by hand (the booking form): the wishes, and who they rule in or out.
  async function clientWishesOut(customerId, bearer) {
    const s = await need();
    const w = await clientWishes(s, customerId, bearer);
    if (!w) return { prefs: null, source: null, blocked: [], asked_for: [] };
    return {
      prefs: prefsOut(w.prefs),
      source: w.source,
      blocked: s.cleaners.map((c) => ({ id: c.id, name: c.name, reason: blockedWhy(w.prefs, c) })).filter((x) => x.reason),
      asked_for: [...w.prefs.preferIds],
    };
  }

  // What a client wants, in plain terms, for the cards.
  const titleCase = (x) => String(x || '').replace(/\b\w/g, (c) => c.toUpperCase());
  const PREF_TAG = /prefer|do\s*not\s*assign|female|\bmale\b|consistent|same cleaner/i;
  const prefsOut = (p) => ({
    female_only: p.femaleOnly,
    prefers_female: p.prefersFemale && !p.femaleOnly,
    prefers_male: p.prefersMale,
    consistent: p.consistent,
    prefers: p.prefers.map(titleCase),
    avoid: p.avoid.map(titleCase),
    // Names on tags that point at no cleaner, or at several (then nobody is boosted).
    unmatched: (p.unmatched || []).map(titleCase),
    ambiguous: (p.ambiguous || []).map((a) => ({ name: titleCase(a.name), cleaners: a.cleaners })),
  });
  function clientOut(s, customerId) {
    const cu = customerId != null ? s.customers.get(customerId) : null;
    if (!cu) return null;
    const main = cu.main ? s.byId.get(cu.main.id) : null;
    return {
      id: cu.id,
      name: cu.name,
      phone: cu.phone || null,
      recurring: cu.recurring,
      main: main ? { id: main.id, name: main.name, visits: cu.main.visits, of: cu.main.of, available: main.assignable } : null,
      prefs: prefsOut(cu.prefs),
      notes: (cu.tags || []).filter((t) => !PREF_TAG.test(t)).slice(0, 6),
    };
  }

  async function changes() {
    const s = await need();
    const rows = (await db.query('SELECT * FROM schedule_changes WHERE resolved_at IS NULL ORDER BY due NULLS LAST, id')).rows;
    const ctx = ctxFor(s);
    const items = rows.map((r) => {
      const v = r.visit_key ? s.visits.find((x) => x.key === r.visit_key) : null;
      let suggestions = [];
      const series = r.kind === 'unassigned' && r.detail?.series ? unassignedSeries(s).get(r.detail.series) || (v ? [v] : []) : null;
      if (series?.length) {
        const cu = s.customers.get(v?.customer_id);
        const job = { dates: series.map((x) => x.date), start: series[0].start, duration: series[0].duration, place: { lat: series[0].lat, lng: series[0].lng }, kind: series[0].kind, services: series[0].services, prefs: cu?.prefs, mainCleanerId: cu?.main?.id, history: cu?.history, firstDate: series[0].date };
        suggestions = rankCleaners(job, cleanersFor(s, series[0]), ctx, { limit: 4 });
      } else if (v && ['unassigned', 'outside_hours', 'double_booked', 'different_cleaner', 'cleaner_unavailable', 'moved', 'cleaner_changed', 'short_team'].includes(r.kind) && v.date >= s.today) {
        const cu = s.customers.get(v.customer_id);
        const job = { dates: [v.date], start: v.start, duration: v.duration, place: { lat: v.lat, lng: v.lng }, kind: v.kind, services: v.services, prefs: cu?.prefs, mainCleanerId: cu?.main?.id, history: cu?.history, firstDate: v.date };
        suggestions = rankCleaners(job, cleanersFor(s, v).filter((c) => !v.team_ids.includes(c.id) || r.kind === 'different_cleaner'), ctx, { limit: 4, ignoreKeys: new Set([v.key]) }).filter((x) => !v.team_ids.includes(x.cleaner_id));
        if (r.kind === 'different_cleaner') suggestions = suggestions.filter((x) => x.cleaner_id === cu?.main?.id);
        // A visit two or more cleaners share: nobody tagged "do not pair with" a cleaner who stays on it.
        // Short a cleaner: everyone on it stays, and the suggestions are who could join them.
        const staying = r.kind === 'short_team' ? v.team_ids : v.team_ids.length > 1 ? v.team_ids.filter((id) => id !== Number(r.cleaner_id)) : [];
        if (staying.length) suggestions = suggestions.filter((x) => !clashes(s.pairs, x.cleaner_id, staying).length);
      }
      const c = r.cleaner_id != null ? s.byId.get(Number(r.cleaner_id)) : null;
      const day = v?.date || dateStr(r.due);
      const w = c && day ? windowFor(c, day) : null;
      const cleaner = c ? { id: c.id, location_ids: c.location_ids || [], name: c.name, status: STATUS_LABEL[c.status], hours: w ? hoursText(w) : null, working: !!w } : null;
      const detail = { ...(r.detail || {}) };
      if (r.kind === 'availability' && Array.isArray(detail.affected)) detail.affected_visits = detail.affected.map((k) => s.visits.find((x) => x.key === k)).filter(Boolean).map((x) => visitOut(s, x));
      if (r.kind === 'moved' && detail.from) detail.from_label = `${nice(detail.from.date)} at ${clock(detail.from.start)}`;
      if (r.kind === 'moved' && detail.to) detail.to_label = `${nice(detail.to.date)} at ${clock(detail.to.start)}`;
      if (r.kind === 'cancelled' && detail.date) detail.when_label = `${nice(detail.date)} at ${clock(detail.start)}`;
      if (r.kind === 'cleaner_changed') {
        detail.from_names = (detail.from || []).map((id) => s.byId.get(id)?.name || 'Unknown');
        detail.to_names = (detail.to || []).map((id) => s.byId.get(id)?.name || 'Unknown');
      }
      const urgent = !!r.due && daysBetween(s.today, dateStr(r.due)) <= 2;
      return {
        id: Number(r.id), kind: r.kind, title: r.title, due: dateStr(r.due), urgent, days_away: r.due ? daysBetween(s.today, dateStr(r.due)) : null,
        detail, created_at: r.created_at, visit: v ? { ...visitOut(s, v), end: clock(v.end), services: v.services } : null,
        cleaner, client: clientOut(s, r.customer_id != null ? Number(r.customer_id) : v?.customer_id), suggestions,
        series: series ? { count: series.length, when: seriesWhen(series[0]), first: series[0].date, last: series.at(-1).date, visit_keys: series.map((x) => x.key), projected: series.filter((x) => !x.id).length } : null,
      };
    });
    return { taken_at: s.taken_at, today: s.today, items };
  }

  async function resolveChange(id, resolution, userId) {
    if (!['fixed', 'dismissed'].includes(resolution)) throw Object.assign(new Error('resolution must be fixed or dismissed'), { status: 400 });
    await db.query('UPDATE schedule_changes SET resolved_at = now(), resolution = $2, resolved_by = $3 WHERE id = $1 AND resolved_at IS NULL', [id, resolution, userId || null]);
  }

  // Best slots for a new or rescheduled booking.
  // cleaner: 'any' (default) or 'same' = only the client's usual cleaner (asked when a client
  // reschedules). With 'same' and nothing free, any_count says how many slots other cleaners have.
  // locations: only cleaners working in these Launch27 locations (one brand); null = all.
  // held: slots reserved but not booked yet [{ cleaner_id, date, start, end }]; they count as busy.
  async function findSlots({ customer_id, lat, lng, duration = 180, kind = 'one', from, days = 14, weekdays = null, earliest = 0, latest = 24 * 60, limit = 12, cleaner = 'any', booking_id = null, locations = null, held = [] } = {}, bearer = null, wishes = undefined) {
    const s = await need();
    const ctx = ctxFor(s);
    const cu = customer_id ? s.customers.get(Number(customer_id)) : null;
    // Read once per search; the "any cleaner" count below reuses it.
    if (wishes === undefined) wishes = customer_id ? await clientWishes(s, customer_id, bearer) : null;
    const prefs = wishes?.prefs;
    let place = { lat: lat == null ? null : Number(lat), lng: lng == null ? null : Number(lng) };
    if (place.lat == null && cu) {
      const any = [...cu.future, ...cu.past].find((v) => v.lat != null);
      if (any) place = { lat: any.lat, lng: any.lng };
    }
    const k = ['weekly', 'bi', 'monthly', 'tri', 'one'].includes(kind) ? kind : frequencyKind(kind);
    const start = from && from >= s.today ? from : addDays(s.today, 1);
    const dur = Math.max(30, Math.min(Number(duration) || 180, 12 * 60));
    const horizon = addDays(s.today, AHEAD_DAYS);
    const main = cu?.main ? s.byId.get(cu.main.id) || null : null;
    const wantSame = cleaner === 'same';
    const sameApplies = wantSame && !!main;
    // Rescheduling: the booking being moved (and its projected repeats) doesn't block its own new time.
    const moving = booking_id ? String(booking_id) : null;
    // Only cleaners who work where the visit is: the booking's Launch27 location, else the
    // customer's; the business the page shows only when neither is known. Who that leaves out is
    // sent back with the reason, never dropped silently.
    // A partner's Launch27 account holds several clients (one per address), so it has no single
    // customer record here: its visits still say where the account's work is.
    const acct = !cu && customer_id ? s.visits.filter((v) => Number(v.account_id) === Number(customer_id)) : null;
    const whose = cu || (acct?.length ? { future: acct.filter((v) => v.date >= s.today), past: acct.filter((v) => v.date < s.today) } : null);
    const area = areasKnown(s) ? searchArea({ booking: moving ? [...s.future, ...(cu?.past || [])].find((v) => v.key === moving) : null, customer: whose, locations }) : { location_ids: null, source: null };
    const byArea = splitByArea(sameApplies ? [main] : s.cleaners, area.location_ids);
    const pool = byArea.pool;
    const leftOut = [
      ...byArea.no_area.filter((c) => c.assignable).map((c) => ({ id: c.id, name: c.name, reason: NO_AREA })),
      ...(sameApplies ? byArea.elsewhere.map((c) => ({ id: c.id, name: c.name, reason: 'Works in another service area' })) : []),
    ];
    const ignore = moving ? new Set(s.future.filter((v) => v.key === moving || v.key.startsWith(`f${moving}-`)).map((v) => v.key)) : null;
    const busyAt = withHeld(held, (id, d) => { const b = busyFor(s)(id, d); return ignore ? b.filter((v) => !ignore.has(v.key)) : b; });
    // Cleaners left out by their own pet or smoking rule against this client's home, with the reason.
    const homeOut = new Map();
    const rankCtx = { ...ctx, ...(ignore || held?.length ? { busyFor: busyAt } : {}), onHomeClash: (c, reason) => homeOut.set(c.id, { id: c.id, name: c.name, reason }) };
    const found = [];
    // Moving a visit two or more cleaners share: a cleaner tagged "do not pair with" one of them is
    // not offered to join it. Who that leaves out is sent back with the reason.
    const team = booking_id ? s.future.find((v) => v.key === String(booking_id))?.team_ids || [] : [];
    const joins = (c) => (team.length > 1 && !team.includes(c.id) ? team : null);
    const pairLeftOut = pool.filter((c) => c.assignable && joins(c) && clashes(s.pairs, c.id, team).length)
      .map((c) => ({ id: c.id, name: c.name, reason: `Don't pair with ${clashes(s.pairs, c.id, team).map((id) => s.byId.get(id)?.name || 'a cleaner on this visit').join(' or ')}` }));
    for (let i = 0; i < Math.min(Number(days) || 14, 31); i++) {
      const d = addDays(start, i);
      if (weekdays?.length && !weekdays.includes(weekday(d))) continue;
      for (const c of pool) {
        if (!c.assignable) continue;
        if (c.excluded) continue; // excluded from schedule in Launch27: listed in excluded_out
        const w = windowFor(c, d);
        if (!w) continue;
        const gaps = openGaps(w, busyAt(c.id, d), dur);
        let picked = null;
        for (const [a, b] of gaps) {
          for (let t = Math.max(a, earliest); t + dur <= Math.min(b, latest); t += 30) {
            const f = fitsDay({ window: w, busy: busyAt(c.id, d), start: t, duration: dur, place, transit: c.rules.transit });
            if (f.ok) {
              picked = t;
              break;
            }
          }
          if (picked != null) break;
        }
        if (picked == null) continue;
        const dates = seriesDates(k, d, horizon);
        const job = { dates, start: picked, duration: dur, place, kind: k, prefs, mainCleanerId: cu?.main?.id, history: cu?.history, firstDate: d, withIds: joins(c) };
        const [rank] = rankCleaners(job, [c], rankCtx, { limit: 1, ignoreKeys: ignore });
        if (!rank || rank.fits < dates.length) continue; // recurring: must be free every time
        found.push({ date: d, day: DAYNAME[weekday(d)], start: picked, time: clock(picked), end: clock(picked + dur), cycle: cycleWeek(d), weeks: cycleWeeks(k, d), repeats: dates.length, cleaner: { id: c.id, name: c.name, color: c.color, is_new: c.isNew }, preferred: rank.preferred, score: rank.score - i * 0.004, reasons: rank.reasons, travel: rank.travel });
      }
    }
    found.sort((a, b) => Number(b.preferred) - Number(a.preferred) || b.score - a.score);
    const seen = new Set();
    const slots = [];
    for (const f of found) {
      const key = `${f.cleaner.id}|${f.date}`;
      if (seen.has(key)) continue;
      seen.add(key);
      slots.push(f);
      if (slots.length >= limit) break;
    }
    let anyCount = null;
    if (sameApplies && !slots.length) {
      const other = await findSlots({ customer_id, lat, lng, duration, kind, from, days, weekdays, earliest, latest, limit, cleaner: 'any', booking_id, locations, held }, bearer, wishes);
      anyCount = other.slots.length;
    }
    return {
      place_known: place.lat != null,
      // Cleaners this search could not offer because they are excluded from the schedule in Launch27.
      excluded_out: pool.filter((c) => c.assignable && c.excluded).map((c) => ({ id: c.id, name: c.name, reason: EXCLUDED })),
      kind: k,
      frequency: FREQ_LABEL[k],
      // Cleaners not offered because of their own pet or smoking rule, and what is known about the home.
      home_left_out: [...homeOut.values()],
      home: prefs?.home || null,
      duration: dur,
      customer: cu ? { id: cu.id, name: cu.name, main: main?.name || null } : null,
      // Cleaners not offered because they are tagged "do not pair with" someone on the visit being moved.
      pair_left_out: pairLeftOut,
      // Who the client's tags ask for (ranked ahead of the usual cleaner).
      asked_for: prefs ? s.cleaners.filter((c) => prefs.preferIds.has(c.id)).map((c) => c.name) : [],
      cleaner: sameApplies ? 'same' : 'any',
      no_usual: wantSame && !main,
      any_count: anyCount,
      // Where the search looked, and the cleaners it could not offer because of where they work.
      area: { location_ids: area.location_ids, source: area.source },
      left_out: leftOut,
      other_area: sameApplies ? 0 : byArea.elsewhere.filter((c) => c.assignable).length,
      // The wishes this search applied, so the planner can show them next to the results.
      wishes: wishes ? { prefs: prefsOut(wishes.prefs), source: wishes.source } : null,
      slots,
    };
  }

  // Held slots count as busy for that cleaner and day (a key keeps travel checks happy).
  function withHeld(held, base) {
    if (!held?.length) return base;
    return (id, d) => [...base(id, d), ...held.filter((h) => Number(h.cleaner_id) === Number(id) && h.date === d).map((h, i) => ({ start: h.start, end: h.end, lat: h.lat ?? null, lng: h.lng ?? null, key: `held-${i}` }))];
  }

  // Is this exact slot still free for this cleaner, every date of the series, after the planner's
  // rules? Used before holding and again before booking (Launch27 may have changed since).
  async function checkSlot({ cleaner_id, date, start, duration, kind = 'one', lat = null, lng = null, held = [] }) {
    const s = await need();
    const c = s.byId.get(Number(cleaner_id));
    if (!c || !c.assignable) return { ok: false, reason: 'cleaner not available' };
    if (date <= s.today) return { ok: false, reason: 'in the past' };
    const k = ['weekly', 'bi', 'monthly', 'tri', 'one'].includes(kind) ? kind : frequencyKind(kind);
    const dates = seriesDates(k, date, addDays(s.today, AHEAD_DAYS));
    const place = { lat: lat == null ? null : Number(lat), lng: lng == null ? null : Number(lng) };
    const ctx = { ...ctxFor(s), busyFor: withHeld(held, busyFor(s)) };
    const [rank] = rankCleaners({ dates, start, duration, place, kind: k, firstDate: date }, [c], ctx, { limit: 1 });
    if (!rank) return { ok: false, reason: 'no longer fits' };
    if (rank.fits < dates.length) return { ok: false, reason: `free ${rank.fits} of ${dates.length} dates` };
    return { ok: true, cleaner: { id: c.id, name: c.name }, reasons: rank.reasons };
  }

  // Assign a cleaner in Launch27 (signed-in user's login). Projected visits of a series can't
  // be assigned one by one in Launch27; they are reported back.
  async function assign({ visit_keys = [], cleaner_id, recommended = false, override = false }, bearer, email = null) {
    const s = await need();
    const logWrite = (entry) => (writes ? writes.record({ email, source: 'planner assign', method: 'POST', path: '/v1/staff/bookings/assign/teams', ...entry }) : Promise.resolve());
    if (!config.allowWrites) {
      await logWrite({ outcome: 'blocked', status: 403, body: { visit_keys, cleaner_id } });
      throw Object.assign(new Error('Writes to Launch27 are turned off here'), { status: 403 });
    }
    const c = s.byId.get(Number(cleaner_id));
    if (!c) throw Object.assign(new Error('Unknown cleaner'), { status: 404 });
    if (!c.assignable) throw Object.assign(new Error(`${c.name} is ${STATUS_LABEL[c.status].toLowerCase()} and can't take bookings`), { status: 400 });
    const visits = visit_keys.map((k) => s.visits.find((v) => v.key === String(k))).filter(Boolean);
    // Never hand a client the cleaner their tags rule out, whichever screen the pick came from,
    // unless the office says to assign anyway (override; the caller asks first).
    for (const cid of override ? [] : new Set(visits.map((v) => v.customer_id).filter((x) => x != null))) {
      const why = blockedWhy((await clientWishes(s, cid, bearer))?.prefs, c);
      if (!why) continue;
      const who = s.customers.get(cid)?.name || 'This client';
      const msg = why.startsWith('Client asked') ? `${who} asked never to have ${c.name} ("do not assign" tag). Pick another cleaner, or remove the tag in Launch27 if that has changed.` : why.startsWith('Client wants') ? `${who} wants a female cleaner only, so ${c.name} can't take this.` : `${c.name} can't take ${who}'s visit. ${why} (from ${c.name}'s tags in Launch27).`;
      await logWrite({ outcome: 'blocked', status: 409, body: { visit_keys, cleaner_id }, error: msg });
      throw Object.assign(new Error(msg), { status: 409, code: 'client_wishes' });
    }
    const real = visits.filter((v) => v.id);
    const projected = visits.filter((v) => !v.id);
    for (const v of real) {
      const payload = { booking_ids: [v.id], teams: [{ id: c.id, hours: Math.round((v.duration / 60) * 100) / 100, share: c.share || 0 }] };
      let res;
      try {
        res = await fetchImpl(`${config.l27BaseUrl}/v1/staff/bookings/assign/teams`, {
          method: 'POST',
          headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (err) {
        await logWrite({ outcome: 'failed', body: payload, error: err.message });
        throw err;
      }
      await logWrite({ outcome: res.ok ? 'done' : 'refused', status: res.status, body: payload, error: res.ok ? null : `Launch27 answered ${res.status}` });
      if (!res.ok) throw Object.assign(new Error(`Launch27 refused the assignment for ${v.customer} on ${nice(v.date)} (${res.status})`), { status: 502 });
      // Reflect it right away; the next sync confirms.
      for (const old of v.team_ids) {
        const k = `${old}|${v.date}`;
        s.busy.set(k, (s.busy.get(k) || []).filter((x) => x.key !== v.key));
      }
      v.team_ids = [c.id];
      v.team_hours = { [c.id]: v.duration / 60 };
      const k = `${c.id}|${v.date}`;
      s.busy.set(k, [...(s.busy.get(k) || []), v]);
      // This assignment puts one cleaner on the visit, so it never settles "short a cleaner": that one stays open.
      await db.query("UPDATE schedule_changes SET resolved_at = now(), resolution = $2 WHERE visit_key = $1 AND resolved_at IS NULL AND kind <> 'short_team'", [v.key, recommended ? 'fixed_rec' : 'fixed']);
    }
    return { assigned: real.length, projected: projected.length, cleaner: c.name, confirm_first: c.rules.confirmFirst };
  }

  async function markUnavailable(cleanerId, day, { note, userId, on = true } = {}) {
    const s = await need();
    const c = s.byId.get(Number(cleanerId));
    if (!c) throw Object.assign(new Error('Unknown cleaner'), { status: 404 });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day))) throw Object.assign(new Error('day must be YYYY-MM-DD'), { status: 400 });
    if (on) await db.query('INSERT INTO schedule_unavailable (cleaner_id, day, note, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT (cleaner_id, day) DO UPDATE SET note = EXCLUDED.note', [c.id, day, note || null, userId || null]);
    else await db.query('DELETE FROM schedule_unavailable WHERE cleaner_id = $1 AND day = $2', [c.id, day]);
    await loadUnavailable();
    await db.tx((q) => recordChanges(q, problems(s)));
    const affected = (s.busy.get(`${c.id}|${day}`) || []).length;
    return { cleaner: c.name, day, unavailable: on, affected };
  }

  // ---------- the whole team's availability, day by day (Contacts › Cleaners) ----------
  // From the planner's copy (Launch27's weekly hours and one-off changes, portal marks): per
  // cleaner and day, 'work' (usual hours), 'changed' (other hours that date), 'off' (a day off)
  // or 'none' (not a working day), with the hours booked.
  async function teamAvailability({ from = null, days = 14 } = {}) {
    const s = await need();
    const t = s.today;
    const start = /^\d{4}-\d{2}-\d{2}$/.test(String(from || '')) ? String(from) : t;
    const n = Math.min(Math.max(Number(days) || 14, 1), 28);
    const dates = Array.from({ length: n }, (_, i) => addDays(start, i));
    const cleaners = s.cleaners.map((c) => {
      const out = dates.map((d) => {
        const w = windowFor(c, d);
        const booked = (s.busy.get(`${c.id}|${d}`) || []).reduce((m, v) => m + v.duration / Math.max(v.team_ids.length, 1), 0);
        const ch = dateChange(c, d);
        const state = dayOff(c, d) ? 'off' : w ? (ch?.kind === 'changed' ? 'changed' : 'work') : 'none';
        return { date: d, state, hours: w ? hoursText(w) : null, usual: ch?.usual ?? null, capacity_h: w ? Math.round(openMinutes(w) / 6) / 10 : 0, booked_h: Math.round(booked / 6) / 10 };
      });
      const week = out.slice(0, 7);
      return {
        id: c.id, name: c.name, status: c.status, status_label: STATUS_LABEL[c.status], assignable: c.assignable, excluded: !!c.excluded, phone: c.phone || null, color: c.color, area: c.area || null,
        week: { booked_h: Math.round(week.reduce((m, x) => m + x.booked_h, 0) * 10) / 10, capacity_h: Math.round(week.reduce((m, x) => m + x.capacity_h, 0) * 10) / 10, days_off: week.filter((x) => x.state === 'off').length },
        days: out,
      };
    }).sort((a, b) => Number(b.assignable) - Number(a.assignable) || a.name.localeCompare(b.name));
    return { today: t, taken_at: s.taken_at, dates, cleaners };
  }

  // ---------- one cleaner's availability, read and changed in Launch27 (docs/availability.md) ----------
  const availPath = (id) => `/v1/staff/teams/${Number(id)}/availability`;
  const hm = (t) => (t ? String(t).slice(0, 5) : null);
  const datedRow = (r) => ({ id: r.id ?? null, date: String(r.date).slice(0, 10), dayoff: !!r.dayoff, start_time: hm(r.start_time), end_time: hm(r.end_time), weekday: null });
  const fits = (w, a, b) => windowBlocks(w).some(([x, y]) => a >= x && b <= y);

  /** A cleaner in the planner's active list ({ id, name }), or null. */
  async function cleanerBrief(cleanerId) {
    const c = (await need()).byId.get(Number(cleanerId));
    return c ? { id: c.id, name: c.name } : null;
  }

  /** Launch27's rows for one cleaner, read now: the weekly hours and the one-off changes from..to. */
  async function readAvailability(cleanerId, from, to, bearer) {
    // Time-off notes ("Doctor's appointment") are shown, not required: a refused read leaves them out.
    const [weekly, dated, notes] = await Promise.all([get(bearer, availPath(cleanerId)), get(bearer, availPath(cleanerId), { from, to }), get(bearer, `${availPath(cleanerId)}/notes`, { from, to }).catch(() => [])]);
    const list = (x) => (Array.isArray(x) ? x : []);
    return {
      notes: list(notes).filter((n) => n?.start_date && n?.end_date).map((n) => ({ id: n.id ?? null, start_date: String(n.start_date).slice(0, 10), end_date: String(n.end_date).slice(0, 10), note: String(n.note || '') })),
      weekly: list(weekly).filter((r) => !r.date).map((r) => ({ weekday: Number(r.weekday), dayoff: !!r.dayoff, start_time: hm(r.start_time), end_time: hm(r.end_time) })),
      dated: list(dated).filter((r) => r.date && String(r.date).slice(0, 10) >= from && String(r.date).slice(0, 10) <= to).map(datedRow),
    };
  }

  /** One cleaner's days from..to: their hours, how they came about, and their visits (from the planner's copy). */
  async function availabilityDays(cleanerId, from, to, { weekly, dated, notes = [] }) {
    const s = await need();
    const c = s.byId.get(Number(cleanerId));
    const off = unavailable.get(Number(cleanerId)) || new Set();
    const days = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const dayRows = dated.filter((r) => r.date === d);
      const change = dayRows[0] || null;
      const usualW = workingWindow(weekly, d, null);
      const w = workingWindow([...weekly, ...dayRows], d, null);
      const visits = (c ? s.busy.get(`${c.id}|${d}`) || [] : []).slice().sort((a, b) => a.start - b.start)
        .map((v) => ({ ...visitOut(s, v), end: clock(v.end), outside: !w || !fits(w, v.start, v.end) }));
      const same = !!w && !!usualW && hoursText(w) === hoursText(usualW);
      days.push({
        date: d,
        usual: usualW ? hoursText(usualW) : null,
        hours: w ? hoursText(w) : null,
        // A date saved with the usual hours ("back to usual hours": Launch27 has no delete) reads as usual.
        kind: change && !same ? (w ? 'changed' : 'day_off') : usualW || w ? 'usual' : 'off',
        change,
        portal_off: off.has(d),
        notes: notes.filter((n) => n.start_date <= d && n.end_date >= d).map((n) => n.note).filter(Boolean),
        booked_h: Math.round(visits.reduce((m, v) => m + v.duration / Math.max(v.cleaners.length, 1), 0) / 6) / 10,
        visits,
      });
    }
    return days;
  }

  /**
   * Save one-off changes (days off, hours on a date) in Launch27: the request its own "Specific date"
   * screen sends, a list of dated rows; each replaces that date's change and nothing else is touched.
   * Logged like every write; the planner's copy takes the saved rows at once (the next sync confirms).
   */
  async function saveAvailability(cleanerId, rows, bearer, email = null, source = 'cleaner availability') {
    const body = rows.map((r) => (r.dayoff ? { date: r.date, dayoff: true } : { date: r.date, start_time: r.start_time, end_time: r.end_time, dayoff: false }));
    const path = availPath(cleanerId);
    const logWrite = (entry) => (writes ? writes.record({ email, source, method: 'POST', path, ...entry }) : Promise.resolve());
    if (!config.allowWrites) {
      await logWrite({ outcome: 'blocked', status: 403, body });
      throw Object.assign(new Error('Writes to Launch27 are turned off here'), { status: 403 });
    }
    let res;
    try {
      res = await fetchImpl(`${config.l27BaseUrl}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      await logWrite({ outcome: 'failed', body, error: err.message });
      throw Object.assign(new Error(`Launch27 didn't answer: ${err.message}`), { status: 502 });
    }
    const answer = await res.json().catch(() => null);
    await logWrite({ outcome: res.ok ? 'done' : 'refused', status: res.status, body, error: res.ok ? null : `Launch27 answered ${res.status}${answer?.error ? `: ${answer.error}` : ''}` });
    if (!res.ok) throw Object.assign(new Error(`Launch27 refused the change (${res.status})${answer?.error ? `: ${answer.error}` : ''}`), { status: 502 });
    const saved = (Array.isArray(answer) ? answer : body).filter((r) => r?.date).map(datedRow);
    const s = await load();
    const c = s?.byId.get(Number(cleanerId));
    if (c) {
      const dates = new Set(saved.map((r) => r.date));
      c.availability = [...(c.availability || []).filter((r) => !(r.date && dates.has(String(r.date).slice(0, 10)))), ...saved];
      await db.tx((q) => recordChanges(q, problems(s))).catch(() => {});
    }
    return saved;
  }

  /**
   * One write to Launch27 for the availability screens: refused while writes are off, and against
   * the live Launch27 while the request isn't yet checked against a recording of Launch27's own
   * save (kind: 'weekly' or 'exclude'). Logged like every write.
   */
  async function l27Write({ method, path, body }, bearer, email, source, kind = null) {
    const logWrite = (entry) => (writes ? writes.record({ email, source, method, path, ...entry }) : Promise.resolve());
    if (!config.allowWrites) {
      await logWrite({ outcome: 'blocked', status: 403, body });
      throw Object.assign(new Error('Writes to Launch27 are turned off here'), { status: 403 });
    }
    if (kind && !VERIFIED[kind] && config.l27Mode !== 'mock') {
      await logWrite({ outcome: 'blocked', status: 409, body, error: 'request not yet checked against a recording of Launch27' });
      throw Object.assign(new Error("This save isn't switched on for the live Launch27 yet: it waits for a recording of Launch27's own save. Change it in Launch27 for now."), { status: 409, code: 'needs_recording' });
    }
    let res;
    try {
      res = await fetchImpl(`${config.l27BaseUrl}${path}`, { method, headers: { authorization: `Bearer ${bearer}`, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      await logWrite({ outcome: 'failed', body, error: err.message });
      throw Object.assign(new Error(`Launch27 didn't answer: ${err.message}`), { status: 502 });
    }
    const answer = await res.json().catch(() => null);
    await logWrite({ outcome: res.ok ? 'done' : 'refused', status: res.status, body, error: res.ok ? null : `Launch27 answered ${res.status}${answer?.error ? `: ${answer.error}` : ''}` });
    if (!res.ok) throw Object.assign(new Error(`Launch27 refused the change (${res.status})${answer?.error ? `: ${answer.error}` : ''}`), { status: 502 });
    return answer;
  }

  /** Visits from today on (planner's copy) that new weekly hours would leave outside the cleaner's hours. */
  async function weeklyAffected(cleanerId, weeklyRows) {
    const s = await need();
    const c = s.byId.get(Number(cleanerId));
    if (!c) return [];
    const rows = [...weeklyRows.map((r) => ({ ...r, date: null })), ...(c.availability || []).filter((r) => r.date)];
    const out = [];
    for (let d = s.today; d <= addDays(s.today, AHEAD_DAYS); d = addDays(d, 1)) {
      const w = workingWindow(rows, d, unavailable.get(c.id));
      for (const v of s.busy.get(`${c.id}|${d}`) || []) {
        if (!w || !fits(w, v.start, v.end)) out.push({ date: d, time: clock(v.start), end: clock(v.end), customer: v.customer, booking_id: v.id ?? null });
      }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
  }

  /** Save the usual weekly hours in Launch27 (Default Availability); the planner's copy takes them at once. */
  async function saveWeekly(cleanerId, weeklyRows, bearer, email = null) {
    await l27Write(weeklyRequest(cleanerId, weeklyRows), bearer, email, 'cleaner weekly hours', 'weekly');
    const s = await load();
    const c = s?.byId.get(Number(cleanerId));
    if (c) {
      c.availability = [...weeklyRows.map((r) => ({ id: null, date: null, ...r })), ...(c.availability || []).filter((r) => r.date)];
      c.weekly_hours = weeklyHours(c.availability);
      await db.tx((q) => recordChanges(q, problems(s))).catch(() => {});
    }
    return weeklyRows;
  }

  /** Exclude a cleaner from the schedule (Launch27's booking spots), or put them back. */
  async function setExcluded(cleanerId, excluded, bearer, email = null) {
    await l27Write(excludeRequest(cleanerId, excluded), bearer, email, 'exclude from schedule', 'exclude');
    const s = await load();
    const c = s?.byId.get(Number(cleanerId));
    if (c) c.excluded = !!excluded;
    return { excluded: !!excluded };
  }

  /** Whether a cleaner is excluded from the schedule, as last read from Launch27. */
  async function isExcluded(cleanerId) {
    return !!(await need()).byId.get(Number(cleanerId))?.excluded;
  }

  // ---------- one cleaner's tags, read and changed in Launch27 (docs/cleaner-tags.md) ----------
  const readTags = async (cleanerId, bearer) => {
    const rows = await get(bearer, `/v1/staff/teams/${Number(cleanerId)}/tags`);
    // null is Launch27's empty list; anything else unexpected must not read as "no tags".
    if (rows != null && (!Array.isArray(rows) || rows.some((t) => !t?.id || !t.name))) throw new Error("Launch27's answer couldn't be read");
    return tagList(rows);
  };

  /** The cleaner's tags right now, and every tag Launch27 has for people and bookings. */
  async function cleanerTags(cleanerId, bearer) {
    const [tags, all] = await Promise.all([readTags(cleanerId, bearer), pullAll(bearer, '/v1/staff/tags', { type: 'regular' }, 20)])
      .catch((err) => { throw Object.assign(new Error(`Couldn't read the tags from Launch27${err.l27Status ? ` (${err.l27Status})` : ''}.`), { status: 502 }); });
    return { tags, all: tagList(all).sort((a, b) => a.name.localeCompare(b.name)) };
  }

  /**
   * Add and remove tags on a cleaner in Launch27, one request each, then read them back. Returns what
   * really changed: { tags, before, added, removed, error }; error is set when some of it didn't go
   * through. The planner's copy (rules, do-not-pair) takes what Launch27 holds at once.
   */
  async function saveCleanerTags(cleanerId, change, bearer, email = null) {
    const { tags: before, all } = await cleanerTags(cleanerId, bearer);
    const next = applyTagChange(before, all, change);
    if (!next.added.length && !next.removed.length) return { ...next, before, error: null };
    let failed = null;
    let done = 0;
    for (const request of tagRequests(cleanerId, next)) {
      try {
        await l27Write(request, bearer, email, 'cleaner tags');
        done++;
      } catch (err) {
        failed = err;
        break;
      }
    }
    // Refused outright (writes off, no permission): nothing changed, so nothing to read back.
    if (failed && !done && failed.status === 403) throw failed;
    let held;
    try {
      held = await readTags(cleanerId, bearer);
    } catch {
      throw failed || Object.assign(new Error("Launch27 took the change, but the tags couldn't be read back. Check them in Launch27."), { status: 502 });
    }
    const s = await load();
    const c = s?.byId.get(Number(cleanerId));
    if (c) {
      const fresh = parseCleaner({ id: c.id, title: c.title, tags_info: held });
      Object.assign(c, { tags: fresh.tags, rules: fresh.rules, gender: fresh.gender });
      s.pairs = resolvePairs(s.cleaners);
    }
    const has = (list, t) => list.some((x) => x.id === t.id);
    const now = `Tags in Launch27 now: ${held.map((t) => t.name).join(', ') || 'none'}.`;
    const error = failed ? `${failed.message} ${now}` : sameTags(held, next.tags) ? null : `Launch27 doesn't hold exactly what was asked. ${now}`;
    return { tags: held, before, added: next.added.filter((t) => has(held, t)), removed: next.removed.filter((t) => !has(held, t)), error };
  }

  // Everything the cleaner profile needs from the planner's stored schedule.
  async function cleanerProfile(cleanerId) {
    const s = await need();
    const c = s.byId.get(Number(cleanerId));
    if (!c) throw Object.assign(new Error('This cleaner is not in the active list'), { status: 404 });
    const t = s.today;
    const mine = (from, to) => s.future.filter((v) => v.date >= from && v.date <= to && v.team_ids.includes(c.id)).sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
    const todayVisits = mine(t, t);
    const next14 = mine(addDays(t, 1), addDays(t, 14));
    const weekStart = mondayOf(t);
    const week = [1, 2, 3, 4, 5, 6, 0].map((wd) => {
      const d = addDays(weekStart, (wd + 6) % 7);
      const w = windowFor(c, d);
      const booked = (s.busy.get(`${c.id}|${d}`) || []).reduce((m, v) => m + v.duration, 0);
      return { date: d, day: DAYNAME[wd], past: d < t, working: !!w, unavailable: dayOff(c, d), capacity_h: w ? Math.round(openMinutes(w) / 6) / 10 : 0, booked_h: Math.round(booked / 6) / 10 };
    });
    // Today: their day in order, with drive estimates between visits and any problems.
    const w0 = windowFor(c, t);
    let prev = null;
    const today = todayVisits.map((v) => {
      const drive = prev ? travelMinutes(km(prev, v), c.rules.transit) : null;
      const issues = [];
      if (!w0) issues.push('Not a working day for them');
      else if (v.end > w0[1]) issues.push(`Ends after their ${clock(w0[1])} finish`);
      else if (v.start < w0[0]) issues.push(`Starts before their ${clock(w0[0])} start`);
      else if (breakHit(w0, v.start, v.end)) issues.push(`Runs into their ${breakHit(w0, v.start, v.end).map(clock).join('–')} break`);
      if (prev && prev.end + (drive || 0) > v.start) issues.push('Tight: not enough time to get there');
      prev = v;
      const cu = s.customers.get(v.customer_id);
      return { ...visitOut(s, v), end: clock(v.end), services: v.services, drive_before: drive, issues, note: cu?.prefs.consistent ? 'wants the same cleaner every time' : null };
    });
    // Clients who asked never to have them; usual hours as plain text.
    const avoidedBy = [...s.customers.values()].filter((cu) => rulesOut(cu.prefs, c)).length;
    const rows = c.availability || [];
    const groups = [];
    for (const wd of [1, 2, 3, 4, 5, 6, 0]) {
      // Every block of a split day (8am – 1pm, 2:15pm – 6pm), not just the first.
      const usual = workingWindow(rows.filter((x) => !x.date), addDays(weekStart, (wd + 6) % 7));
      const label = usual ? windowBlocks(usual).map(([a, b]) => `${clock(a)} – ${clock(b)}`).join(', ') : 'Off';
      const g = groups.at(-1);
      if (g && g.label === label) g.days.push(DAYNAME[wd]);
      else groups.push({ label, days: [DAYNAME[wd]] });
    }
    const hours = groups.map((g) => ({ days: g.days.length > 2 ? `${g.days[0]} – ${g.days.at(-1)}` : g.days.join(', '), label: g.label }));
    // Upcoming days off (portal marks and Launch27) and dates with other hours, next 8 weeks.
    const daysOff = [];
    const changedDays = [];
    for (let d = t; d <= addDays(t, AHEAD_DAYS); d = addDays(d, 1)) {
      if (dayOff(c, d)) daysOff.push(d);
      else {
        const ch = dateChange(c, d);
        if (ch?.kind === 'changed') changedDays.push({ date: d, hours: ch.hours, usual: ch.usual });
      }
    }
    return {
      taken_at: s.taken_at,
      today_date: t,
      cleaner: { ...cleanerOut(c), title: c.title },
      hours,
      days_off: daysOff,
      changed_days: changedDays,
      week: { days: week, booked_h: Math.round(week.reduce((a, d) => a + d.booked_h, 0) * 10) / 10, capacity_h: Math.round(week.reduce((a, d) => a + d.capacity_h, 0) * 10) / 10 },
      today,
      today_drive_min: today.reduce((a, v) => a + (v.drive_before || 0), 0),
      next14: { cleans: next14.length, hours: Math.round(next14.reduce((a, v) => a + v.duration, 0) / 6) / 10 },
      rules: [
        ...avoidsList(c.rules.avoids).map((x) => `${x}: not sent to a home that clashes`),
        ...c.rules.doNotPair.map((n) => `Never paired with ${n.replace(/\b\w/g, (x) => x.toUpperCase())} on a booking`),
        c.rules.noShort ? 'No short (2-hour) bookings' : null,
        c.rules.confirmFirst ? 'Call or text to confirm before giving them a new booking' : null,
        c.rules.lastMinute ? 'Happy to take last-minute bookings' : null,
        c.rules.transit ? 'Travels by public transit' : null,
        avoidedBy ? `${avoidedBy} client${avoidedBy === 1 ? ' has' : 's have'} asked never to have them` : null,
      ].filter(Boolean),
    };
  }

  // The cleaner on a booking (for the Inbox's Cleaner field). null when unknown.
  async function cleanerForBooking(bookingId) {
    const s = await need();
    const v = s.visits.find((x) => Number(x.id) === Number(bookingId));
    const id = v?.team_ids?.[0];
    return id ? { id, name: s.byId.get(id)?.name || `Cleaner ${id}` } : null;
  }

  // pairs: who must not work the same visit, from the cleaners' "Do not pair with …" tags, and the
  // tags that couldn't be matched to a cleaner (for the Data check).
  async function cleaners() {
    const s = await need();
    return { cleaners: s.cleaners.map(cleanerOut).sort((a, b) => Number(b.assignable) - Number(a.assignable) || a.name.localeCompare(b.name)), pairs: { taken_at: s.taken_at, ...pairsOut(s.pairs) } };
  }

  // QA/dev only: the data underneath changed completely (a new QA copy, or back to sample
  // data). Forget the stored snapshot and open items so nothing is compared across the switch.
  // True when the stored snapshot was taken from different data than what is served now.
  async function dataChanged() {
    if (config.l27Mode !== 'mock') return false;
    const loaded = await load();
    return !!loaded && loaded.sample !== dataTag();
  }
  async function reset() {
    if (config.l27Mode !== 'mock') throw new Error('reset is only for sample/QA data');
    if (running) await running;
    await db.tx(async (q) => {
      await q.query('DELETE FROM schedule_snapshots');
      await q.query("UPDATE schedule_changes SET resolved_at = now(), resolution = 'gone' WHERE resolved_at IS NULL");
      await q.query('DELETE FROM schedule_unavailable');
      await q.query('DELETE FROM utilization_days'); // sample/QA data switched: its history goes too
    });
    snap = null;
  }
  // Read-only view of the saved copy for the Utilization report: cleaners with their Launch27 hours,
  // visits from today on, closed dates and days marked unavailable in this app.
  async function utilizationSource() {
    const s = await need();
    return {
      taken_at: s.taken_at,
      today: s.today,
      full_at: s.full_at || s.taken_at,
      cleaners_by: s.cleaners_by || null,
      cleaners: s.cleaners.map((c) => ({ ...cleanerOut(c), availability: c.availability || [], availability_error: c.availability_error || null })),
      // From HISTORY_DAYS back, so past weeks can be shown too.
      history_from: addDays(s.today, -HISTORY_DAYS),
      visits: s.visits.filter((v) => v.date >= addDays(s.today, -HISTORY_DAYS)),
      holidays: s.holidays || [],
      unavailable,
      excluded: exclusionMap(s.excluded),
    };
  }

  // ---------- daily history (Utilization) ----------
  // Today's and yesterday's picture, saved on every refresh and then left alone: the cleaners with
  // the hours they had set for that day, the day's visits, closed dates and days marked unavailable.
  // Past weeks in Utilization use these instead of rebuilding from cleaners' current hours.
  // Never fails a refresh.
  const VISIT_FIELDS = ['key', 'id', 'date', 'start', 'end', 'duration', 'team_ids', 'team_hours', 'location_id', 'customer_id', 'customer', 'kind', 'freq', 'addr', 'lat', 'lng', 'partner_kind', 'partner_name', 'account_name'];
  function dayRecord(s, d) {
    return {
      v: 1,
      day: d,
      cleaners: s.cleaners.map((c) => ({
        ...cleanerOut(c),
        rules: { transit: !!c.rules?.transit },
        availability: (c.availability || []).filter((r) => !r.date || String(r.date).slice(0, 10) === d),
      })),
      visits: s.visits.filter((v) => v.date === d).map((v) => Object.fromEntries(VISIT_FIELDS.map((k) => [k, v[k] ?? null]))),
      holidays: (s.holidays || []).filter((h) => h.date === d),
      unavailable: [...unavailable].filter(([, days]) => days.has(d)).map(([id]) => id),
      excluded: (s.excluded || []).filter((x) => x.date === d).map((x) => x.cleaner_id),
    };
  }
  async function recordDays(s) {
    try {
      for (const d of [addDays(s.today, -1), s.today]) {
        await db.query('INSERT INTO utilization_days (day, data, recorded_at) VALUES ($1, $2::jsonb, now()) ON CONFLICT (day) DO UPDATE SET data = EXCLUDED.data, recorded_at = now()', [d, JSON.stringify(dayRecord(s, d))]);
      }
    } catch (err) {
      log.warn('utilization: could not save the daily record', { error: err.message });
    }
  }
  // Saved days between from and to (inclusive), oldest first.
  async function recordedDays(from, to) {
    const rows = (await db.query('SELECT day, data FROM utilization_days WHERE day >= $1 AND day <= $2 ORDER BY day', [from, to])).rows;
    return rows.map((r) => ({ day: dateStr(r.day), ...r.data }));
  }
  async function firstRecordedDay() {
    const row = (await db.query('SELECT min(day) AS d FROM utilization_days')).rows[0];
    return row?.d ? dateStr(row.d) : null;
  }

  // Recommended cleaners for unassigned visits (by visit key), the same ranking the planner uses.
  async function recommendFor(keys = [], limit = 3) {
    const s = await need();
    const ctx = ctxFor(s);
    const byKey = new Map(s.visits.map((v) => [v.key, v]));
    const out = {};
    for (const key of keys) {
      const v = byKey.get(key);
      if (!v || v.team_ids.length || v.date < s.today) continue;
      const cust = s.customers.get(v.customer_id);
      const job = { dates: [v.date], start: v.start, duration: v.duration, place: { lat: v.lat, lng: v.lng }, customerId: v.customer_id, kind: v.kind, services: v.services, prefs: cust?.prefs, mainCleanerId: cust?.main?.id, history: cust?.history, firstDate: v.date };
      out[key] = rankCleaners(job, cleanersFor(s, v), ctx, { limit }).map((c) => ({ cleaner_id: c.cleaner_id, name: c.name, score: c.score, free: c.fits > 0, travel: c.travel, reasons: c.reasons.map((r) => ({ text: r.text, tone: r.tone })) }));
    }
    return out;
  }

  return { utilizationSource, teamAvailability, cleanerTags, saveCleanerTags, cleanerBrief, readAvailability, weeklyAffected, saveWeekly, setExcluded, isExcluded, availabilityDays, saveAvailability, recommendFor, recordedDays, firstRecordedDay, reset, dataChanged, cleanerProfile, cleanerForBooking, clientWishes: clientWishesOut, sync, start, soon, maybeRun, status, overview, plan, gapOptions, unassigned, continuity, changes, resolveChange, findSlots, checkSlot, assign, markUnavailable, cleaners, isRunning: () => !!running, _load: load, _window: windowFor };
}

