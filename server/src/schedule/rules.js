// Scheduling planner: pure rules. Cleaners, the 4-week cycle, availability, travel, and
// how a cleaner is ranked for a visit or a whole recurring series.

import { cleanerAvoids, homeClash } from './home-prefs.js';
const TZ = 'America/Toronto';
const DAY = 86_400_000;
const pad = (n) => String(n).padStart(2, '0');

// ---------- dates ----------
const DATE_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const TIME_FMT = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
export const localDate = (iso) => DATE_FMT.format(new Date(iso));
export function localMinutes(iso) {
  const [h, m] = TIME_FMT.format(new Date(iso)).split(':').map(Number);
  return (h % 24) * 60 + m;
}
export const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY);
export const weekday = (d) => new Date(`${d}T12:00:00Z`).getUTCDay(); // 0 = Sunday
export const mondayOf = (d) => addDays(d, -((weekday(d) + 6) % 7));
export const hhmm = (min) => `${pad(Math.floor(min / 60) % 24)}:${pad(min % 60)}`;
// "09:00", "9:00:00", "9:00 AM", "5pm", "17:30" -> minutes since midnight.
export const toMinutes = (s) => {
  const m = String(s ?? '').trim().match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([ap])?\.?\s*m?\.?$/i);
  if (!m) {
    const [h, mm] = String(s || '0:0').split(':').map(Number);
    return (h || 0) * 60 + (mm || 0);
  }
  let h = Number(m[1]) % 24;
  const ap = m[3]?.toLowerCase();
  if (ap === 'p' && h < 12) h += 12;
  if (ap === 'a' && h === 12) h = 0;
  return h * 60 + Number(m[2] || 0);
};

// ---------- the 4-week cycle ----------
// Week A is the week of the anchor Monday; weeks repeat A, B, C, D.
export const CYCLE_ANCHOR = '2026-11-02';
export const CYCLE = ['A', 'B', 'C', 'D'];
export function cycleWeek(d, anchor = CYCLE_ANCHOR) {
  const n = Math.floor(daysBetween(anchor, mondayOf(d)) / 7);
  return CYCLE[((n % 4) + 4) % 4];
}
export function frequencyKind(name) {
  const n = String(name || '').toLowerCase();
  if (/one\s*-?\s*time/.test(n)) return 'one';
  if (/tri\s*-?\s*weekly/.test(n)) return 'tri';
  if (/bi\s*-?\s*weekly/.test(n)) return 'bi';
  if (/weekly/.test(n)) return 'weekly';
  if (/month/.test(n)) return 'monthly';
  return 'one';
}
export const isPrepaid = (name) => /prepaid/i.test(String(name || ''));
export const FREQ_LABEL = { weekly: 'Weekly', bi: 'Biweekly', monthly: 'Monthly', tri: 'Every 3 weeks', one: 'One-time' };
export const FREQ_DAYS = { weekly: 7, bi: 14, tri: 21, monthly: 28, one: 0 };
// Which cycle weeks a series occupies, given one of its dates.
export function cycleWeeks(kind, d) {
  const w = cycleWeek(d);
  const i = CYCLE.indexOf(w);
  if (kind === 'weekly') return 'ABCD';
  if (kind === 'bi') return [CYCLE[i], CYCLE[(i + 2) % 4]].sort().join('');
  return w; // monthly, one-time and every-3-weeks sit on the week they fall in
}

// ---------- cleaners ----------
// Title codes (UrbanMop convention): (1) active, (2) new hire OK to work, (3) not ready,
// (X) off schedule, "ON HOLD" in front = not taking bookings, (F)/(M), (FT)/(PT).
export const STATUS_LABEL = { active: 'Active', new: 'New hire', not_ready: 'Not ready', off_schedule: 'Off schedule', on_hold: 'On hold', no_code: 'No code' };
export function parseCleaner(t) {
  const title = String(t.title || '');
  const codes = [...title.matchAll(/\(([^)]*)\)/g)].map((m) => m[1].trim().toUpperCase());
  const onHold = /on\s*hold/i.test(title);
  const level = codes.find((c) => /^[123]$/.test(c)) || null;
  const tags = (t.tags_info || []).map((g) => String(g.name || '').trim()).filter(Boolean);
  const lc = tags.map((x) => x.toLowerCase());
  const has = (re) => lc.some((x) => re.test(x));
  const status = onHold ? 'on_hold' : codes.includes('X') ? 'off_schedule' : level === '1' ? 'active' : level === '2' ? 'new' : level === '3' ? 'not_ready' : 'no_code';
  const name = title.replace(/^\s*(on\s*hold\s*)?(\s*\([^)]*\))*\s*/i, '').trim() || [t.first_name, t.last_name].filter(Boolean).join(' ') || `Cleaner ${t.id}`;
  const travel = parseTravelLimits(tags);
  const transit = has(/public\s*trans/) && !has(/^vehicle$|company vehicle/);
  return {
    id: Number(t.id),
    name,
    title,
    status,
    // Launch27 locations the cleaner works in (decides their brand).
    location_ids: (t.locations || []).map((l) => Number(l.id)).filter(Boolean),
    assignable: status === 'active' || status === 'new',
    isNew: status === 'new',
    gender: codes.includes('F') || has(/^female$/) ? 'F' : codes.includes('M') || has(/^male$/) ? 'M' : null,
    hoursType: codes.includes('FT') ? 'FT' : codes.includes('PT') ? 'PT' : null,
    color: t.bg_color || '#94A3B8',
    // Launch27's "Exclude from Schedule": not offered in booking spots.
    excluded: !!t.options?.excluded_from_spots,
    phone: t.phone || null,
    lat: Number.isFinite(Number(t.latitude)) && t.latitude !== null ? Number(t.latitude) : null,
    lng: Number.isFinite(Number(t.longitude)) && t.longitude !== null ? Number(t.longitude) : null,
    tags,
    rules: {
      transit,
      // How far they will go, from their tags ("within 5-10 km", "10 minute drive", "max 45 min").
      // Both can be set; a trip over either is too far. travelUnread: tags about km or minutes
      // that couldn't be read, so they are not applied (listed in the Data check to fix).
      maxTravelKm: travel.km,
      maxTravelMin: travel.min,
      travelUnread: travel.unread,
      lastMinute: has(/last\s*minute/),
      noShort: has(/no\s*2\s*-?\s*hour/),
      confirmFirst: has(/without (the )?cleaner'?s confirmation/),
      afraidOfDogs: has(/afraid of dogs/),
      // Pets and smoking they can't work around ("Pet allergy", "No cats", "Non-smoking only"): see home-prefs.js.
      avoids: cleanerAvoids(tags),
      french: has(/french/),
      deepClean: has(/deep clean/),
      moveOut: has(/move in\s*\/\s*out cleaner/) && !has(/^no move/),
      recurringBest: has(/recurring/),
      doNotPair: lc.map((x) => x.match(/do not pair with\s+(.+)/)).filter(Boolean).map((m) => m[1].trim()),
    },
  };
}

// What a customer's tags say about cleaners.
export function customerPrefs(tags = []) {
  const names = tags.map((t) => String(t?.name ?? t ?? '').trim()).filter(Boolean);
  const lc = names.map((x) => x.toLowerCase());
  const prefers = [];
  const avoid = [];
  for (const x of lc) {
    const no = x.match(/do\s*not\s*assign\s+(.+)/);
    if (no) {
      avoid.push(no[1].replace(/[^a-zÀ-ɏ' -]/gi, '').trim());
      continue;
    }
    const p = x.match(/^#?\s*prefer(?:s|red)?\s+(.+)/);
    if (p && !/female|male|consistent|same/.test(p[1])) prefers.push(p[1].replace(/[^a-zÀ-ɏ' -]/gi, '').trim());
  }
  return {
    femaleOnly: lc.some((x) => /female/.test(x) && /only/.test(x)),
    prefersFemale: lc.some((x) => /female/.test(x)),
    prefersMale: lc.some((x) => /\bmale\b/.test(x) && !/female/.test(x)),
    consistent: lc.some((x) => /consistent|same cleaner/.test(x)),
    prefers,
    avoid,
  };
}
// ---------- matching a name on a tag to a cleaner ----------
// Tags are typed by hand ("do not assign Silvia", "prefers Caysi P"). A lone letter after the
// first name is a last initial and narrows the match; anything else after it is ignored.
const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z' -]/g, ' ').trim();
const nameParts = (s) => {
  const words = plain(s).split(/\s+/).filter(Boolean);
  return { first: words[0] || '', second: words[1] || '', last: words.length > 1 ? words.at(-1) : '' };
};
// One letter added, dropped or swapped.
function oneLetterApart(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}
// Silvia / Sylvia, Catherine / Katherine: the same name spelled another way.
const soundsSame = (a, b) => {
  const fold = (x) => x.replace(/y/g, 'i');
  return fold(a) === fold(b) || (Math.min(a.length, b.length) >= 6 && oneLetterApart(a, b));
};
const initialFits = (cleaner, wanted) => wanted.second.length !== 1 || !cleaner.last || cleaner.last[0] === wanted.second;
// "Do not assign": errs toward ruling out. Same first name (or a near spelling), every cleaner
// who has it; the office can still assign anyway.
export const nameMatches = (cleanerName, wanted) => {
  const w = nameParts(wanted);
  if (!w.first) return false;
  const c = nameParts(cleanerName);
  return (c.first === w.first || soundsSame(c.first, w.first) || plain(cleanerName).includes(plain(wanted))) && initialFits(c, w);
};
// "Prefers": exact first name only (and last initial when given).
export const nameIs = (cleanerName, wanted) => {
  const w = nameParts(wanted);
  const c = nameParts(cleanerName);
  return !!w.first && c.first === w.first && initialFits(c, w);
};
// Work out, against the actual cleaners, who a client's wishes rule out and who they ask for.
// A "prefers" name counts only when it points at exactly one cleaner (one taking bookings, when
// several share the name); names matching nobody, or more than one, are reported, not guessed.
export function resolvePrefs(prefs, cleaners = []) {
  const avoidIds = new Set();
  const preferIds = new Set();
  const unmatched = [];
  const ambiguous = [];
  for (const n of prefs.avoid) {
    const hit = cleaners.filter((c) => nameMatches(c.name, n));
    if (!hit.length) unmatched.push(n);
    for (const c of hit) avoidIds.add(c.id);
  }
  for (const n of prefs.prefers) {
    const all = cleaners.filter((c) => nameIs(c.name, n));
    const hit = all.length > 1 && all.some((c) => c.assignable) ? all.filter((c) => c.assignable) : all;
    if (!hit.length) unmatched.push(n);
    else if (hit.length > 1) ambiguous.push({ name: n, cleaners: hit.map((c) => c.name) });
    else preferIds.add(hit[0].id);
  }
  return { ...prefs, avoidIds, preferIds, unmatched, ambiguous };
}
// With resolved wishes use the ids; plain customerPrefs fall back to the names.
export const rulesOut = (prefs, c) => (prefs?.avoidIds ? prefs.avoidIds.has(c.id) : !!prefs?.avoid?.some((n) => nameMatches(c.name, n)));
export const askedFor = (prefs, c) => (prefs?.preferIds ? prefs.preferIds.has(c.id) : !!prefs?.prefers?.some((n) => nameIs(c.name, n)));

// ---------- availability ----------
// Launch27 rows: weekly (date null, weekday 0-6) and date-specific overrides; plus dates the
// office marked unavailable in this app.
// A date row only overrides the weekly hours when it says something: a day off, or its own times
// (Launch27 can return a row for a date with neither). A day can have several blocks (8–12 and
// 1–5): the window runs from the first start to the last end, and the closed stretches between
// blocks are kept on it as window.breaks ([[from, to], …]) so nothing is booked across them.
const hasTimes = (r) => r.start_time && r.end_time && toMinutes(r.end_time) > toMinutes(r.start_time);
function dayRows(rows, d) {
  const dated = rows.filter((r) => r.date && String(r.date).slice(0, 10) === d && (r.dayoff || hasTimes(r)));
  if (dated.length) return dated;
  return rows.filter((r) => !r.date && Number(r.weekday) === weekday(d));
}
export function workingWindow(rows = [], d, unavailableDates = null) {
  if (unavailableDates?.has(d)) return null;
  const list = dayRows(rows, d);
  if (list.some((r) => r.dayoff && !hasTimes(r)) && !list.some((r) => !r.dayoff && hasTimes(r))) return null;
  const open = list.filter((r) => !r.dayoff && hasTimes(r));
  if (!open.length) return null;
  const blocks = [];
  for (const [a, b] of open.map((r) => [toMinutes(r.start_time), toMinutes(r.end_time)]).sort((x, y) => x[0] - y[0])) {
    const lastBlock = blocks.at(-1);
    if (lastBlock && a <= lastBlock[1]) lastBlock[1] = Math.max(lastBlock[1], b);
    else blocks.push([a, b]);
  }
  const w = [blocks[0][0], blocks.at(-1)[1]];
  if (blocks.length > 1) w.breaks = blocks.slice(1).map((b, i) => [blocks[i][1], b[0]]);
  return w;
}
// The open blocks of a window, in order: [[480, 780], [855, 1080]] for 8–1 and 2:15–6.
export function windowBlocks(w) {
  if (!w) return [];
  const edges = [w[0], ...(w.breaks || []).flat(), w[1]];
  return edges.reduce((out, x, i) => (i % 2 ? [...out, [edges[i - 1], x]] : out), []);
}
// Minutes open inside a window (breaks taken out).
export const openMinutes = (w) => windowBlocks(w).reduce((m, [a, b]) => m + b - a, 0);
// The break a visit would run into, if any.
export const breakHit = (w, start, end) => (w?.breaks || []).find(([a, b]) => start < b && end > a) || null;
// Every open block of a date, in time order, overlaps joined (a split Friday 8–1 and 2:15–6 is
// two blocks; the 1–2:15 break is not open).
export function workingBlocks(rows = [], d, unavailableDates = null) {
  if (!workingWindow(rows, d, unavailableDates)) return [];
  const list = dayRows(rows, d).filter((r) => !r.dayoff && hasTimes(r)).map((r) => [toMinutes(r.start_time), toMinutes(r.end_time)]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [a, b] of list) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
// A day's capacity as Scheduling insights counts it (breaks in split days taken out). The
// Utilization report's "Check the numbers" uses the same, so the two always tie.
export const capacityMinutes = (w) => (w ? openMinutes(w) : 0);
// Minutes a cleaner is open on a date: the sum of that day's blocks (a split day counts its gap as closed).
export function workingMinutes(rows = [], d, unavailableDates = null) {
  return workingBlocks(rows, d, unavailableDates).reduce((m, [a, b]) => m + b - a, 0);
}
export function weeklyHours(rows = []) {
  let min = 0;
  for (let w = 0; w < 7; w++) {
    for (const row of rows.filter((r) => !r.date && Number(r.weekday) === w)) {
      if (!row.dayoff && hasTimes(row)) min += toMinutes(row.end_time) - toMinutes(row.start_time);
    }
  }
  return min / 60;
}

// ---------- how far a cleaner will go (from their Launch27 tags) ----------
// Read: "within 5 km", "5-10 km" (the larger number), "max 10 km", "10 km radius",
// "10 minute drive", "10 min drive", "max 45 min", "Maximum of 45 mins travel time to a booking".
// A tag is read only when nothing else is left in it once the travel words are taken out, so
// "15 km on weekends" or "80,000 km on the car" is never applied by guesswork: it goes to `unread`.
// web/src/lib/travelLimits.ts reads tags the same way; both are tested on one list
// (web/src/lib/travelLimits.fixtures.json).
const KM_WORD = 'km|kms|kilometers?|kilometres?';
const MIN_WORD = 'min|mins|minutes?';
const TRAVEL_FILLER = /\b(?:only|within|up to|max(?:imum)?|no more than|not more than|under|less than|of|a|an|the|travels?|travell?ing|drives?|driving|commutes?|distance|time|radius|limit|away|from home|of home|to (?:a |the )?(?:booking|job|client)s?|per (?:booking|job)|bookings?|jobs?)\b/g;
const MENTIONS_TRAVEL = new RegExp(`\\b(?:${KM_WORD})\\b|\\d\\s*-?\\s*(?:${MIN_WORD})\\b`);
const LIMIT_SHAPE = new RegExp(`^(?:(\\d+(?:\\.\\d+)?)\\s*(?:-|to)\\s*)?(\\d+(?:\\.\\d+)?)\\s*-?\\s*(${KM_WORD}|${MIN_WORD})$`);
const MINUTES_ARE_TRAVEL = /max|driv|travel|commut|within|radius|away|from home|up to|no more than|not more than/;
const OLD_MAX_MIN = /max(?:imum)?\s*(?:of\s*)?(\d+)\s*min/; // the form read before km limits: kept as it was
export function parseTravelLimits(tags = []) {
  let kmMax = null;
  let minMax = null;
  const unread = [];
  const tighter = (cur, n) => (cur == null ? n : Math.min(cur, n));
  for (const raw of tags) {
    const t = String(raw || '').toLowerCase().replace(/[–—]/g, '-').trim();
    if (!MENTIONS_TRAVEL.test(t)) continue;
    const rest = t.replace(/[,:;()!]|\.(?!\d)/g, ' ').replace(TRAVEL_FILLER, ' ').replace(/\s+/g, ' ').trim();
    const m = rest.match(LIMIT_SHAPE);
    const n = m ? Math.max(Number(m[2]), m[1] ? Number(m[1]) : 0) : 0;
    const isKm = m ? /^k/.test(m[3]) : false;
    if (m && n > 0 && isKm) kmMax = tighter(kmMax, n);
    else if (m && n > 0 && MINUTES_ARE_TRAVEL.test(t)) minMax = tighter(minMax, n);
    else {
      const old = t.match(OLD_MAX_MIN);
      if (old && Number(old[1]) > 0) minMax = tighter(minMax, Number(old[1]));
      else unread.push(String(raw).trim());
    }
  }
  return { km: kmMax, min: minMax, unread };
}

// ---------- travel ----------
export function km(a, b) {
  if (!a || !b || a.lat == null || b.lat == null || a.lng == null || b.lng == null) return null;
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
// Rough city drive (or transit) minutes; unknown distance counts as 20 minutes.
export function travelMinutes(distanceKm, transit = false) {
  if (distanceKm == null) return 20;
  return Math.round(transit ? 10 + distanceKm * 4 : 6 + distanceKm * 2);
}
// A trip of unknown length (an address not on the map yet) counts as 20 minutes, about 7 km.
export const UNKNOWN_TRIP_KM = 7;
/**
 * Is this trip further than the cleaner will go? null when it is fine or they have no limit.
 * distanceKm is from where they will be: the job before it that day, else their home.
 * With both a km and a minutes limit, a trip over either one is too far (the stricter wins).
 */
export function overTravelLimit(c, distanceKm) {
  const maxKm = c.rules?.maxTravelKm ?? null;
  const maxMin = c.rules?.maxTravelMin ?? null;
  if (maxKm == null && maxMin == null) return null;
  const first = String(c.name || '').trim().split(/\s+/)[0] || 'this cleaner';
  const estimated = distanceKm == null;
  const tail = estimated ? ' (address not on the map: counted as a 20 min trip)' : '';
  if (maxKm != null && (estimated ? UNKNOWN_TRIP_KM : distanceKm) > maxKm) return { unit: 'km', limit: maxKm, estimated, text: `Over ${first}'s ${maxKm} km limit${tail}` };
  if (maxMin != null && travelMinutes(distanceKm, c.rules?.transit) > maxMin) return { unit: 'min', limit: maxMin, estimated, text: `Over ${first}'s ${maxMin} min limit${tail}` };
  return null;
}
// Area from the home base, relative to downtown Ottawa.
const CENTRE = { lat: 45.4215, lng: -75.6972 };
export function areaOf(p) {
  const d = km(p, CENTRE);
  if (d == null) return 'Unknown';
  if (d < 5) return 'Central';
  const dy = p.lat - CENTRE.lat;
  const dx = (p.lng - CENTRE.lng) * Math.cos((CENTRE.lat * Math.PI) / 180);
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'East' : 'West';
  return dy > 0 ? 'North' : 'South';
}

// ---------- fitting a visit into a cleaner's day ----------
// busy: that cleaner's visits that day [{ start, end, lat, lng, key }]
export function fitsDay({ window, busy = [], start, duration, place, transit = false, ignoreKeys = null }) {
  if (!window) return { ok: false, reason: 'not working' };
  if (start < window[0] || start + duration > window[1]) return { ok: false, reason: 'outside hours' };
  if (breakHit(window, start, start + duration)) return { ok: false, reason: 'outside hours' };
  let travel = null;
  for (const v of busy) {
    if (ignoreKeys?.has(v.key)) continue;
    const t = travelMinutes(km(v, place), transit);
    if (v.end <= start) {
      if (v.end + t > start) return { ok: false, reason: 'not enough time to get there' };
      travel = travel == null ? t : Math.min(travel, t);
    } else if (v.start >= start + duration) {
      if (start + duration + t > v.start) return { ok: false, reason: 'not enough time for the next visit' };
    } else return { ok: false, reason: 'already booked' };
  }
  return { ok: true, travel };
}

// Open stretches of a day (at least `min` minutes) after bookings.
export function openGaps(window, busy = [], min = 120) {
  if (!window) return [];
  const sorted = [...busy, ...(window.breaks || []).map(([start, end]) => ({ start, end }))].sort((a, b) => a.start - b.start);
  const gaps = [];
  let t = window[0];
  for (const v of sorted) {
    if (v.start - t >= min) gaps.push([t, v.start]);
    t = Math.max(t, v.end);
  }
  if (window[1] - t >= min) gaps.push([t, window[1]]);
  return gaps;
}

// ---------- ranking ----------
// job: { dates: [YYYY-MM-DD], start, duration, place: {lat,lng}, customerId, kind, services: [names],
//        prefs (customerPrefs), mainCleanerId, history: Map(cleanerId -> visits), firstDate }
// ctx: { windowFor(cleaner, date), busyFor(cleanerId, date), weekLoad(cleanerId, date) -> { booked, capacity }, today }
//        onTravelLimit?(cleaner, reason): told when a cleaner is left out, on any date, by their own travel limit
//        onHomeClash?(cleaner, reason): told when a cleaner is left out by their own pet or smoking rule }
export function rankCleaners(job, cleaners, ctx, { limit = 5, ignoreKeys = null } = {}) {
  const out = [];
  for (const c of cleaners) {
    if (!c.assignable) continue;
    if (rulesOut(job.prefs, c)) continue;
    if (job.prefs?.femaleOnly && c.gender !== 'F') continue;
    // Their own pet or smoking rule against what the home is known to have: never offered, and said why.
    const clash = homeClash(c.rules.avoids, job.prefs?.home);
    if (clash) {
      ctx.onHomeClash?.(c, clash);
      continue;
    }
    if (c.rules.noShort && job.duration <= 120) continue;
    const homeKm = km(c, job.place);
    const limited = c.rules.maxTravelKm != null || c.rules.maxTravelMin != null;
    let tooFar = null;
    let fits = 0;
    let travelSum = 0;
    let travelN = 0;
    const misses = {};
    for (const d of job.dates) {
      if (limited) {
        // Their limit is measured from where they will be: the job before this one that day, else home.
        const before = ctx.busyFor(c.id, d).filter((v) => !ignoreKeys?.has(v.key) && v.end <= job.start).sort((a, b) => b.end - a.end)[0];
        const over = overTravelLimit(c, before ? km(before, job.place) : homeKm);
        if (over) {
          tooFar ||= over;
          misses['over their travel limit'] = (misses['over their travel limit'] || 0) + 1;
          continue;
        }
      }
      const f = fitsDay({ window: ctx.windowFor(c, d), busy: ctx.busyFor(c.id, d), start: job.start, duration: job.duration, place: job.place, transit: c.rules.transit, ignoreKeys });
      if (f.ok) {
        fits++;
        const t = f.travel ?? travelMinutes(homeKm, c.rules.transit);
        travelSum += t;
        travelN++;
      } else misses[f.reason] = (misses[f.reason] || 0) + 1;
    }
    if (tooFar) ctx.onTravelLimit?.(c, tooFar.text);
    if (!fits) continue;
    const reasons = [];
    let score = 0;
    const seen = job.history?.get(c.id) || 0;
    if (job.mainCleanerId === c.id) {
      score += 60;
      reasons.push({ text: 'Usual cleaner', tone: 'good' });
    } else if (seen) {
      score += Math.min(seen * 5, 25);
      reasons.push({ text: `Cleaned here ${seen} time${seen === 1 ? '' : 's'} before`, tone: 'good' });
    } else reasons.push({ text: 'New to this client', tone: 'neutral' });
    // The client's own ask comes before the usual cleaner (who is only inferred from past visits).
    const preferred = askedFor(job.prefs, c);
    if (preferred) {
      score += 80;
      reasons.push({ text: 'Client asked for them', tone: 'good' });
    }
    const ratio = fits / job.dates.length;
    score += ratio * 30;
    if (ratio === 1) reasons.push({ text: job.dates.length > 1 ? `Free all ${job.dates.length} dates` : 'Free then', tone: 'good' });
    else reasons.push({ text: `Free ${fits} of ${job.dates.length} dates`, tone: 'warn' });
    if (tooFar) reasons.push({ text: `${tooFar.text} on some dates`, tone: 'warn' });
    const travel = travelN ? Math.round(travelSum / travelN) : null;
    if (travel != null) {
      score += Math.max(0, 20 - travel / 2);
      reasons.push({ text: `About ${travel} min away`, tone: travel <= 15 ? 'good' : travel <= 30 ? 'neutral' : 'warn' });
    }
    const load = ctx.weekLoad?.(c.id, job.dates[0]);
    if (load && load.capacity > 0) {
      const util = load.booked / load.capacity;
      score += Math.max(0, 1 - util) * 10;
      if (util < 0.5) reasons.push({ text: 'Has lots of room', tone: 'good' });
      else if (util > 0.9) reasons.push({ text: 'Nearly full that week', tone: 'warn' });
    }
    if (job.prefs?.prefersFemale && c.gender === 'F') {
      score += 10;
      reasons.push({ text: 'Female cleaner, as the client prefers', tone: 'good' });
    } else if (job.prefs?.prefersMale && c.gender === 'M') score += 10;
    const svc = (job.services || []).join(' ').toLowerCase();
    if (/deep/.test(svc) && c.rules.deepClean) {
      score += 8;
      reasons.push({ text: 'Deep-clean specialist', tone: 'good' });
    }
    if (/move/.test(svc) && c.rules.moveOut) {
      score += 8;
      reasons.push({ text: 'Move in/out specialist', tone: 'good' });
    }
    if (job.kind !== 'one' && c.rules.recurringBest) score += 5;
    if (ctx.today && job.firstDate && daysBetween(ctx.today, job.firstDate) <= 1 && c.rules.lastMinute) {
      score += 10;
      reasons.push({ text: 'Takes last-minute bookings', tone: 'good' });
    }
    if (c.isNew) reasons.push({ text: 'New hire', tone: 'neutral' });
    if (c.rules.confirmFirst) reasons.push({ text: 'Call or text to confirm first', tone: 'warn' });
    out.push({ cleaner_id: c.id, name: c.name, color: c.color, status: c.status, preferred, score: Math.round(Math.min(score / 160, 1) * 100) / 100, fits, total: job.dates.length, travel, reasons, misses });
  }
  return out.sort((a, b) => Number(b.preferred) - Number(a.preferred) || b.score - a.score).slice(0, limit);
}

// The client's main cleaner: who did most of their last 6 assigned visits.
export function mainCleaner(pastVisits) {
  const assigned = pastVisits.filter((v) => v.team_ids?.length).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
  const counts = new Map();
  for (const v of assigned) for (const id of v.team_ids) counts.set(id, (counts.get(id) || 0) + 1);
  let best = null;
  for (const [id, n] of counts) if (!best || n > best.n) best = { id, n };
  return best ? { id: best.id, visits: best.n, of: assigned.length } : null;
}

// Dates of a series from `from` for `weeks` weeks.
export function seriesDates(kind, firstDate, until) {
  const step = FREQ_DAYS[kind];
  if (!step) return [firstDate];
  const out = [];
  for (let d = firstDate; d <= until; d = addDays(d, step)) out.push(d);
  return out;
}
