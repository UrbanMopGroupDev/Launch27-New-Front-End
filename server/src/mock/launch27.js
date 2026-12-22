import { readFileSync } from 'node:fs';
import { priceBooking, r2 } from './pricing.js';
import { FREQ_DAYS, frequencyKind } from '../schedule/rules.js';
// Synthetic, in-process stand-in for the Launch27 API (L27_MODE=mock).
//
// Development and QA run against this instead of the real tenant: Launch27 holds real
// customer data and has no test tenant, and live writes notify real customers. Data is
// generated deterministically (same day → same bookings), uses example.com emails and
// 555 phone numbers, and covers the endpoints the app uses. Writes (assign, cancel,
// restore, edit, create) apply to an in-memory overlay, so editing flows can be tested
// end to end; the overlay resets when the process restarts.
//
// Usage: createApp(config, { fetchImpl: createMockLaunch27({ password }) })

const FIRST = ['Avery', 'Jordan', 'Taylor', 'Morgan', 'Riley', 'Casey', 'Quinn', 'Jamie', 'Drew', 'Reese', 'Skyler', 'Rowan', 'Emerson', 'Hayden', 'Parker', 'Sage', 'Logan', 'Blake', 'Cameron', 'Dakota'];
const LAST = ['Tremblay', 'Martin', 'Roy', 'Gagnon', 'Lee', 'Wilson', 'Johnson', 'MacDonald', 'Taylor', 'Campbell', 'Anderson', 'Smith', 'Brown', 'Leblanc', 'Clark', 'Young', 'Wright', 'Scott', 'Morin', 'Fortin'];
const STREETS = ['Bank St', 'Elgin St', 'Somerset St W', 'Carling Ave', 'Bronson Ave', 'Rideau St', 'Main St', 'Richmond Rd', 'Wellington St W', 'Montreal Rd', 'Merivale Rd', 'Baseline Rd'];
const COMMENTS_GOOD = ['Great job, thank you!', 'Spotless as always.', 'Very friendly and thorough.', 'Kitchen looks amazing.', 'Always on time, thanks.'];
const COMMENTS_BAD = ['Missed the baseboards and the kitchen floor.', 'Arrived late and seemed rushed.', 'Bathroom still had streaks.', 'Not as thorough as last time.'];

const LOCATIONS = [
  { id: 1, name: 'Ottawa', active: true, default: true, postcodes: ['K1A'], booking_spots_mode: 'flexible', counts: {} },
  { id: 167, name: 'Commercial Ottawa', active: true, default: false, postcodes: ['K1A'], booking_spots_mode: 'flexible', counts: {} },
  // The rest of UrbanMop's locations (Residential: Kitchener-Waterloo, Carpet Cleaning; Commercial: Cornwall).
  { id: 2, name: 'Kitchener-Waterloo', active: true, default: false, postcodes: ['N2L'], booking_spots_mode: 'flexible', counts: {} },
  { id: 3, name: 'Carpet Cleaning', active: true, default: false, postcodes: ['K1A'], booking_spots_mode: 'flexible', counts: {} },
  { id: 168, name: 'Cornwall', active: true, default: false, postcodes: ['K6H'], booking_spots_mode: 'flexible', counts: {} },
];
const SERVICES = [
  { id: 1180, name: 'One Bedroom Home', price: 137.5, duration: 150 },
  { id: 1181, name: 'Two Bedroom Home', price: 137.5, duration: 180 },
  { id: 1182, name: 'Three Bedroom Home', price: 151.25, duration: 210 },
  { id: 1186, name: 'Hourly Cleaning', price: 55, duration: 180 },
  { id: 21, name: 'Commercial', price: 120, duration: 120 },
];
// Real service catalog (services, extras, prices, booking questions) so dev/QA forms match
// production. Business configuration only; see catalog.json.
// Two sample discount codes for trying the booking form in dev/QA.
const DISCOUNTS = [
  { id: 1, code: 'WELCOME10', percent: 10, amount: 0, mode: 'booking' },
  { id: 2, code: 'SAVE25', percent: 0, amount: 25, mode: 'booking' },
];
const CATALOG = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'));
const EXTRAS = CATALOG.services.find((x) => x.id === 1180).extras;
const FREQUENCIES = [
  { id: 171, name: 'One time', interval: 'o', percent: 0 },
  { id: 12, name: 'Biweekly - 10% off', interval: 'b', percent: 10 },
  { id: 73, name: 'Monthly - 5% off', interval: 'm', percent: 5 },
  { id: 74, name: 'Weekly - 15% off', interval: 'w', percent: 15 },
];
const COLORS = ['#ffb8b8', '#b8d8ff', '#c8f0c0', '#ffe2a8', '#e0c8ff', '#a8ece6', '#ffd0e8', '#d6d6d6'];

// Small deterministic PRNG so the same seed always gives the same data.
function rng(seed) {
  let s = seed % 2147483647 || 1;
  const next = () => (s = (s * 16807) % 2147483647) / 2147483647;
  return { next, int: (n) => Math.floor(next() * n), pick: (arr) => arr[Math.floor(next() * arr.length)] };
}
const hash = (str) => [...str].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const iso = (d) => d.toISOString().replace('.000Z', 'Z');
const DAY0 = Date.UTC(2020, 0, 1);
// Bump when the generated schedule changes shape, so the planner starts fresh instead of
// reading the switch as hundreds of moved and cancelled visits.
export const SAMPLE_VERSION = 8;
// Monday of week A in the scheduling planner's 4-week cycle (server/src/schedule/rules.js).
const CYCLE_IDX = Math.round((Date.UTC(2026, 10, 2) - DAY0) / 86_400_000);
// Launch27 takes service_date as local (Toronto) wall-clock time and returns UTC.
export function torontoToUtc(local) {
  if (!local) return new Date().toISOString();
  const guess = new Date(`${String(local).slice(0, 19)}Z`);
  const asToronto = new Date(guess.toLocaleString('en-US', { timeZone: 'America/Toronto' }));
  const asUtc = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(guess.getTime() + (asUtc - asToronto)).toISOString().replace('.000Z', 'Z');
}
const dayIndex = (date) => Math.round((Date.parse(`${date}T00:00:00Z`) - DAY0) / 86_400_000);
const dateOf = (index) => new Date(DAY0 + index * 86_400_000).toISOString().slice(0, 10);

// Status codes in the title follow UrbanMop's convention: (1) active, (2) new hire,
// (3) not ready, (X) off schedule, "ON HOLD" in front = not taking bookings; (F)/(M), (FT)/(PT).
// 14-16: homemaking cleaners for the commercial partners and hospital programs.
const TEAM_CODES = ['(1)(F)', '(1)(M)', '(1)(F)(FT)', '(1)(F)', '(2)(F)', '(1)(M)(PT)', '(1)(F)', '(2)(M)', '(1)(F)(PT)', '(3)(F)', '(1)(M)', 'ON HOLD(1)(F)', '(X)(1)(M)', '(1)(F)', '(1)(F)(FT)', '(1)(F)', '(2)(F)(FT)'];
// The booking form's "Any Pets?" answers, by client: most have none.
const PETS = { 0: { id: 36, label: 'No Pets', name: 'no', other: '' }, 1: { id: 33, label: 'Yes - Dog', name: 'yes_dog', other: '' }, 2: { id: 32, label: 'Yes - Cat', name: 'yes_cat', other: '' }, 3: { id: 34, label: 'Yes - Cat and Dog', name: 'yes_cat_and_dog', other: '' } };
const TEAM_TAGS = [
  // "Do not pair with": Avery and Quinn (the third cleaner) must not share a visit.
  ['Own Equipment', 'Vehicle', 'Female', 'Best for homemaking/recurring clients', 'Do not pair with Quinn'],
  ['Own Equipment', 'Vehicle', 'Male', 'Can take last minute bookings'],
  ['Own Equipment', 'Vehicle', 'Female', 'Speaks French', 'Non-smoking only'],
  ['Own Equipment', 'Public transit', 'Female'],
  // A name no cleaner has: listed in the Data check as a tag to fix.
  ['Own Equipment', 'Vehicle', 'Female', 'Do not pair with Zed'],
  ['Own Equipment', 'Vehicle', 'Male', 'Maximum of 45 mins travel time to a booking'],
  ['Own Equipment', 'Vehicle', 'Female', 'Deep cleaning cleaner', 'Move in/out cleaner'],
  ['Own Equipment', 'Vehicle', 'Male', 'No 2-HOUR Booking'],
  ['Own Equipment', 'Vehicle', 'Female', 'Afraid of dogs'],
  ['Own Equipment', 'Vehicle', 'Female'],
  ['Own Equipment', 'Vehicle', 'Male', 'Pet allergy'],
  ['Own Equipment', 'Vehicle', 'Female'],
  ['Own Equipment', 'Vehicle', 'Male'],
  ['Own Equipment', 'Vehicle', 'Female', 'Do not assign new booking without cleaner\'s confirmation via call or text'],
  ['Own Equipment', 'Vehicle', 'Female', 'Employee', 'Team Lead'],
];
// Raise readiness in the synthetic data: when each cleaner started, who got a raise in August
// (their visits before it pay $1 less), and one cleaner already at the $25 ceiling.
const TEAM_STARTED_DAYS_AGO = [900, 1400, 760, 520, 75, 640, 1100, 110, 450, 40, 820, 300, 980, 610, 1200, 700, 160];
const RAISED_AUG = new Set([1, 3, 6]);
const RAISE_DATE = '2026-08-04';
// A few cleaners who often finish residential cleans early (shortcutting risk).
const EARLY_FINISHERS = new Set([7]);
// A reliable cleaner (always on time, never forgets to check out): the one who looks raise-ready.
const STAR_CLEANER = 9000;
// Weekly hours per cleaner (weekday 0 = Sunday): varied so the planner has gaps to show.
export function mockAvailability(teamId) {
  const i = Number(teamId) - 9000;
  const pattern = [
    [1, 2, 3, 4, 5], [1, 2, 3, 4, 5, 6], [1, 2, 3, 4], [2, 3, 4, 5, 6], [1, 3, 5], [1, 2, 3, 4, 5],
    [1, 2, 3, 4, 5], [2, 4, 6], [1, 2, 3], [1, 2, 3, 4, 5], [1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5], [1, 2, 3, 4, 5], [3, 4, 5, 6],
  ][((i % 14) + 14) % 14];
  const [start, end] = [['08:00', '17:00'], ['09:00', '16:00'], ['08:00', '15:00'], ['10:00', '17:00']][((i % 4) + 4) % 4];
  return [0, 1, 2, 3, 4, 5, 6].map((d) => ({ id: Number(teamId) * 10 + d, date: null, weekday: d, dayoff: !pattern.includes(d), start_time: pattern.includes(d) ? start : null, end_time: pattern.includes(d) ? end : null }));
}

// The QA copy has no availability: infer each cleaner's working days and hours from the
// visits they actually have in it (Toronto time). Days worked at least twice count when
// they have plenty of visits; cleaners with none get a plain weekday 9 to 5.
const TORONTO = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
const TORONTO_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' });
const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
function hoursFromVisits(bookings) {
  const byTeam = new Map(); // id -> weekday -> { n, start, end } in minutes
  for (const b of bookings) {
    if (b.active === false || !b.service_date) continue;
    const parts = Object.fromEntries(TORONTO.formatToParts(new Date(b.service_date)).map((x) => [x.type, x.value]));
    const wd = WD[parts.weekday];
    const start = Number(parts.hour) * 60 + Number(parts.minute);
    const end = start + (Number(b.duration) || Number(b.blocked_duration) || 180);
    for (const t of b.teams || []) {
      const days = byTeam.get(t.id) || byTeam.set(t.id, new Map()).get(t.id);
      const d = days.get(wd) || { n: 0, start: Infinity, end: 0 };
      d.n += 1;
      d.start = Math.min(d.start, start);
      d.end = Math.max(d.end, end);
      days.set(wd, d);
    }
  }
  return byTeam;
}
// Copies made before forecasts were kept hold only the bookings Launch27 has created, so future
// recurring visits thin out after a few weeks. Rebuild them the way Launch27 forecasts: each
// recurring client's latest visit repeats on its rhythm (same weekday, time and cleaner) up to the
// end of the copy. Dates where that client already has a visit are left alone, so a copy that
// does carry forecasts gets nothing extra.
export function forecastMissing(copy) {
  const end = String(copy.window?.to || '').slice(0, 10);
  const made = Date.parse(copy.created_at || '') || Date.now();
  if (!end) return [];
  const day = (iso) => TORONTO_DAY.format(new Date(iso));
  const taken = new Set();
  const series = new Map(); // customer + frequency + weekday + time -> latest visit
  for (const b of copy.bookings || []) {
    if (!b.service_date || !b.user?.id) continue;
    taken.add(`${b.user.id}|${day(b.service_date)}`);
    if (b.active === false || b.cancellation) continue;
    const step = FREQ_DAYS[frequencyKind(b.frequency?.name)];
    if (!step) continue;
    const parts = Object.fromEntries(TORONTO.formatToParts(new Date(b.service_date)).map((x) => [x.type, x.value]));
    const k = `${b.user.id}|${b.frequency?.name}|${parts.weekday}|${parts.hour}:${parts.minute}`;
    const cur = series.get(k);
    if (!cur || b.service_date > cur.service_date) series.set(k, b);
  }
  const out = [];
  for (const b of series.values()) {
    const step = FREQ_DAYS[frequencyKind(b.frequency?.name)];
    // A series whose last visit is more than two gaps before the copy was made has stopped.
    if (Date.parse(b.service_date) < made - 2 * step * 86_400_000) continue;
    for (let n = 1; n < 60; n++) {
      const at = new Date(Date.parse(b.service_date) + n * step * 86_400_000);
      const d = day(at.toISOString());
      if (d > end) break;
      if (taken.has(`${b.user.id}|${d}`)) continue;
      taken.add(`${b.user.id}|${d}`);
      out.push({ ...b, id: null, forecasted_from_booking: { id: b.forecasted_from_booking?.id || b.id }, service_date: at.toISOString().replace('.000Z', 'Z'), completed: false, time_tracking: [], feedback: null, charges: undefined, cancellation: undefined, created_at: b.created_at });
    }
  }
  return out;
}

export function copyAvailability(teamId, hoursByTeam) {
  const days = hoursByTeam.get(Number(teamId));
  const total = days ? [...days.values()].reduce((a, d) => a + d.n, 0) : 0;
  const min = total >= 6 ? 2 : 1;
  const hhmm = (mins) => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
  return [0, 1, 2, 3, 4, 5, 6].map((wd) => {
    const d = days?.get(wd);
    const works = days ? !!d && d.n >= min : wd >= 1 && wd <= 5;
    const start = d ? Math.max(6 * 60, Math.floor(d.start / 60) * 60) : 9 * 60;
    const end = d ? Math.min(21 * 60, Math.max(start + 4 * 60, Math.ceil(d.end / 60) * 60)) : 17 * 60;
    return { id: Number(teamId) * 10 + wd, date: null, weekday: wd, dayoff: !works, start_time: works ? hhmm(start) : null, end_time: works ? hhmm(end) : null };
  });
}

// Two made-up cleaners who no longer work here: on Launch27's full list, not on its active one.
const FORMER_TEAMS = [
  { id: 9901, title: '(1)(F)Robin Former', first_name: 'Robin', last_name: 'Former', email: 'former1@example.com', phone: '(613) 555-0391', city: 'Ottawa', bg_color: '#d1d5db', fg_color: '#000000', active: false, confirmed: true, share: 22, tags_info: [], locations: [{ id: 1, name: 'Ottawa', active: true, default: true }] },
  { id: 9902, title: '(1)(M)Devon Former', first_name: 'Devon', last_name: 'Former', email: 'former2@example.com', phone: '(613) 555-0392', city: 'Cornwall', bg_color: '#d1d5db', fg_color: '#000000', active: false, confirmed: true, share: 22, tags_info: [], locations: [{ id: 168, name: 'Cornwall', active: true, default: false }] },
];

function buildTeams() {
  const r = rng(42);
  // One tag per name, shared by the cleaners who have it, as in Launch27.
  const tagNames = [...new Set([...TEAM_TAGS.flat(), 'Best for homemaking/recurring clients'])];
  const tagId = (name) => 700 + tagNames.indexOf(name);
  return Array.from({ length: 17 }, (_, i) => {
    const first = FIRST[(i * 3) % FIRST.length];
    const last = LAST[(i * 7) % LAST.length];
    return {
      id: 9000 + i,
      title: `${TEAM_CODES[i]}${first} ${last}`,
      first_name: first,
      last_name: last,
      email: `cleaner${i + 1}@example.com`,
      phone: `(613) 555-02${String(i).padStart(2, '0')}`,
      address: `${100 + i * 7} ${r.pick(STREETS)}`,
      city: 'Ottawa',
      state: 'ON',
      zip: 'K1A 0A1',
      latitude: 45.35 + r.next() * 0.15,
      longitude: -75.8 + r.next() * 0.2,
      notes: '',
      rating: 0,
      stars: 4 + Math.round(r.next() * 10) / 10,
      ratings_count: 5 + r.int(40),
      fg_color: '#000000',
      bg_color: COLORS[i % COLORS.length],
      active: true,
      confirmed: true,
      share: i === 2 ? 25 : [20, 21, 22, 22, 22, 23, 24][i % 7],
      created_at: iso(new Date(Date.UTC(2026, 10, 12) - TEAM_STARTED_DAYS_AGO[i] * 86_400_000)),
      tags_info: (TEAM_TAGS[i] || ['Own Equipment', 'Vehicle', 'Female', 'Best for homemaking/recurring clients']).map((name) => ({ id: tagId(name), name })),
            // 0-9 Residential Ottawa; 10 works both (shared); 11-12 Commercial Ottawa; 13 Cornwall.
      locations: (i < 10 ? [LOCATIONS[0]] : i === 10 ? [LOCATIONS[0], LOCATIONS[1]] : i < 13 || i > 13 ? [LOCATIONS[1]] : [LOCATIONS[4]]).map(({ id, name }) => ({ id, name, active: true, default: id === 1 })),
    };
  });
}

function buildCustomers() {
  const r = rng(7);
  return Array.from({ length: 160 }, (_, i) => {
    const first = FIRST[i % FIRST.length];
    const last = LAST[(i * 3 + 1 + Math.floor(i / 20)) % LAST.length];
    return {
      id: 50000 + i,
      company_name: i % 13 === 0 ? `${last} Property Group` : null,
      first_name: first,
      last_name: last,
      email: `customer${i + 1}@example.com`,
      has_generated_email: false,
      phone: `(613) 555-${String(100 + i).padStart(4, '0')}`,
      address: `${10 + i * 3} ${r.pick(STREETS)}`,
      city: r.pick(['Ottawa', 'Ottawa', 'Nepean', 'Gloucester', 'Kanata']),
      state: 'ON',
      zip: 'K1A 0A1',
      latitude: 45.3 + r.next() * 0.2,
      longitude: -75.85 + r.next() * 0.3,
      notes: i % 9 === 0 ? 'Prefers the same cleaner each visit.' : null,
      referral_code: `REF${1000 + i}`,
      active: true,
      confirmed: true,
      is_new_customer: i % 17 === 0,
      created_at: iso(new Date(DAY0 - (400 - i * 4) * 86_400_000)),
      // Tags like real customers carry: VIP, cleaner preferences, do-not-assign.
      tags_info: [
        i % 11 === 0 ? 'VIP' : null,
        i % 5 === 1 ? 'Prefers female cleaner' : null,
        i % 9 === 2 ? 'prefers consistent cleaner' : null,
        i % 7 === 3 ? `Prefers ${FIRST[(i * 3 + 3) % FIRST.length]}` : null,
        i % 8 === 4 ? `DO NOT assign ${FIRST[(i * 3 + 6) % FIRST.length]}` : null,
        i % 13 === 5 ? '#female cleaner only' : null,
        i % 19 === 6 ? 'Smoker' : null,
      ].filter(Boolean).map((name, k) => ({ id: 800 + i * 10 + k, name, type: 'regular', color: null })),
      // Mix like the real business: 20% weekly, 45% biweekly, 15% monthly, 20% one-time.
      // Commercial clients are mostly weekly contracts; a few every two weeks.
      frequency: i % 5 === 4 ? FREQUENCIES[i % 15 === 14 ? 3 : 1] : FREQUENCIES[[3, 3, 3, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 0, 0, 0, 0][i % 20]],
      // About 1 in 5 clients are commercial (a quarter of those in Cornwall).
      location: i % 5 === 4 ? (i % 20 === 19 ? LOCATIONS[4] : LOCATIONS[1]) : LOCATIONS[0],
    };
  });
}

// Synthetic quote inquiries for the /admin/quotes page. booking_draft mirrors a
// POST /v1/staff/bookings body (see BookingForm.tsx's fromQuoteDraft), so "Create
// booking from this quote" has something real to prefill from in dev/QA.
function buildQuotes(nowMs) {
  const r = rng(99);
  return Array.from({ length: 16 }, (_, i) => {
    const first = FIRST[(i * 5 + 2) % FIRST.length];
    const last = LAST[(i * 11 + 4) % LAST.length];
    const svc = CATALOG.services[r.int(7)];
    const freq = FREQUENCIES[r.int(FREQUENCIES.length)];
    const hourly = svc.hourly ? { quantity: 1, minutes: 180 } : null;
    const pricing_parameters = (svc.pricing_parameters || []).map((p, pi) => ({ id: p.id, quantity: pi === 0 ? 1 + r.int(2) : 0 }));
    const extra = svc.extras?.length && r.next() < 0.3 ? svc.extras[r.int(svc.extras.length)] : null;
    const extras = extra ? [{ id: extra.id, quantity: 1, recurring: null }] : [];
    const basePrice = hourly ? svc.price * (hourly.minutes / 60) * hourly.quantity : svc.price;
    const ppTotal = pricing_parameters.reduce((s, p) => s + (svc.pricing_parameters.find((x) => x.id === p.id)?.price || 0) * p.quantity, 0);
    const extrasTotal = extras.reduce((s, x) => s + (extra?.price || 0) * x.quantity, 0);
    const subtotal = basePrice + ppTotal + extrasTotal;
    const discount = r2(subtotal * (freq.percent / 100));
    const createdDaysAgo = 2 + r.int(45);
    const createdAt = new Date(nowMs - createdDaysAgo * 86_400_000);
    const expiresAt = new Date(createdAt.getTime() + 7 * 86_400_000);
    const phone = `(613) 555-030${i % 10}`;
    // A quote "becomes" a booking two days after it was created, on a day that genuinely
    // has a booking (not a Sunday, when the mock schedules none), so the link resolves.
    const bookedDayIdx = dayIndex(iso(createdAt).slice(0, 10)) + 2;
    const bookedWeekday = new Date(`${dateOf(bookedDayIdx)}T12:00:00Z`).getUTCDay();
    const booked = i % 7 === 3 && createdDaysAgo > 3 && bookedWeekday !== 0;
    return {
      id: 70000 + i,
      digest: `mockquote${i}`,
      name: `${first} ${last}`,
      first_name: first,
      last_name: last,
      email: `lead${i + 1}@example.com`,
      phone,
      created_at: iso(createdAt),
      expires_at: iso(expiresAt),
      created_by: i % 3 === 0 ? { id: 1, first_name: 'Demo', last_name: 'User', name: 'Demo User', role: 'admin' } : null,
      booking_draft: {
        email: `lead${i + 1}@example.com`,
        first_name: first,
        last_name: last,
        location_id: LOCATIONS[0].id,
        address: `${200 + i * 5} ${r.pick(STREETS)}`,
        city: 'Ottawa',
        state: 'ON',
        zip: 'K1A 0A1',
        phone,
        sms_notifications: true,
        frequency_id: freq.id,
        services: [{ id: svc.id, hourly, extras, pricing_parameters }],
        discount_code: null,
        price_adjustment_recurring: false,
        tip_recurring: false,
        final_price: r2(subtotal - discount),
        payment_method: 'check',
        arrival_window: 60,
        custom_fields: CATALOG.custom_fields.slice(0, 2).map((f) => ({ id: f.id, values: f.options?.length ? [{ id: f.options[r.int(f.options.length)].id, other: null }] : [] })),
      },
      booking_ids: booked ? [bookedDayIdx * 100] : null,
    };
  });
}

function filterQuotes(list, q) {
  const from = q.get('from');
  const to = q.get('to');
  return list.filter((quote) => {
    const d = quote.created_at.slice(0, 10);
    return (!from || d >= from) && (!to || d <= to);
  });
}

// snapshot: optional () => copy of real data with contact details masked (QA). When it returns a copy,
// that data is served instead of the generated synthetic data.
export function createMockLaunch27({ password = 'demo', now = () => Date.now(), snapshot = () => null } = {}) {
  const genTeams = buildTeams();
  const genCustomers = buildCustomers();
  let teams = genTeams;
  let customers = genCustomers;
  let snap = null;
  let snapByDay = new Map();
  let snapById = new Map();
  let snapHours = new Map();
  function syncSnapshot() {
    const s = snapshot();
    if (s === snap) return;
    snap = s;
    if (s) {
      teams = s.teams;
      customers = s.customers.map((c) => ({ ...c }));
      snapByDay = new Map();
      snapById = new Map();
      for (const b of [...s.bookings, ...forecastMissing(s)]) {
        const d = b.service_date ? TORONTO_DAY.format(new Date(b.service_date)) : '';
        if (!snapByDay.has(d)) snapByDay.set(d, []);
        snapByDay.get(d).push(b);
        if (b.id) snapById.set(b.id, b);
      }
      snapHours = hoursFromVisits(s.bookings);
    } else {
      teams = genTeams;
      customers = genCustomers;
    }
  }
  const catalogServices = (loc) => (snap ? snap.services[loc] || Object.values(snap.services)[0] || [] : CATALOG.services);
  const allServices = () => (snap ? Object.values(snap.services).flat() : CATALOG.services);
  const frequencyList = () => (snap ? snap.staff_frequencies : FREQUENCIES);
  const quotes = buildQuotes(now());
  // Each client's series: weekday, time, service, usual cleaner and (for biweekly/monthly)
  // which weeks of the planner's 4-week cycle. Deterministic, so the data is stable.
  // Fixed when the mock starts so visits don't drift day to day while a server runs.
  const baseIdx = dayIndex(new Date(now()).toISOString().slice(0, 10));
  // Each cleaner's taken time per weekday and cycle week, so home slots don't overlap.
  const taken = new Map(); // `${teamId}:${weekday}:${letter}` -> [[start, end]] in hours
  const hoursOf = (teamId, weekday) => {
    const row = mockAvailability(teamId)[weekday];
    return row.dayoff ? null : [Number(row.start_time.slice(0, 2)), Number(row.end_time.slice(0, 2))];
  };
  const isFree = (teamId, weekday, letters, start, end) =>
    letters.every((l) => !(taken.get(`${teamId}:${weekday}:${l}`) || []).some(([s0, e0]) => start < e0 + 0.5 && s0 < end + 0.5));
  const take = (teamId, weekday, letters, start, end) => {
    for (const l of letters) {
      const k = `${teamId}:${weekday}:${l}`;
      (taken.get(k) || taken.set(k, []).get(k)).push([start, end]);
    }
  };
  const series = genCustomers.map((c, i) => {
    const r = rng(hash(`series:${c.id}:${i * 7919}`));
    r.next();
    const interval = c.frequency.interval;
    const svc = [167, 168].includes(c.location.id) ? SERVICES[4] : SERVICES[r.int(4)];
    const baths = 1 + r.int(3);
    const len = (svc.duration + (baths - 1) * 30) / 60;
    if (interval === 'o') {
      const first = -300 + r.int(345);
      return { c, svc, hour: [8, 9, 10, 12, 13][r.int(5)], baths, len, once: r.next() < 0.3 && first < -60 ? [first, first + 35 + r.int(40)] : [first] };
    }
    const every = interval === 'w' ? 1 : interval === 'b' ? 2 : 4;
    const phase = every === 1 ? 0 : r.int(every);
    const letters = [0, 1, 2, 3].filter((l) => l % every === phase);
    const local = genTeams.filter((t) => t.locations[0].id === c.location.id);
    // Most clients sit with an active or new cleaner; a few with someone who needs replacing.
    const preferred = r.next() < 0.93 ? local.filter((t) => /^\((1|2)\)/.test(t.title)) : local;
    const days = [1, 2, 3, 4, 5, 1, 2, 3, 4, 5, 6];
    const start = r.int(days.length);
    for (let d = 0; d < days.length; d++) {
      const weekday = days[(start + d) % days.length];
      const order = [...preferred].sort((x, y) => hash(`${c.id}:${x.id}`) - hash(`${c.id}:${y.id}`));
      for (const t of order) {
        const h = hoursOf(t.id, weekday);
        if (!h) continue;
        for (let hour = h[0]; hour + len <= h[1]; hour++) {
          if (!isFree(t.id, weekday, letters, hour, hour + len)) continue;
          take(t.id, weekday, letters, hour, hour + len);
          return {
            c, svc, hour, baths, len, weekday, every, phase, teamId: t.id,
            startAgo: 20 + r.int(480),
            endAgo: r.next() < 0.12 ? 10 + r.int(200) : null,
          };
        }
      }
    }
    // No room anywhere: the client still books, but nobody is set to clean for them.
    return { c, svc, hour: 9, baths, len, weekday: days[start], every, phase, teamId: null, startAgo: 20 + r.int(200), endAgo: null };
  });
  // Commercial partners book every client from one account (as in UrbanMop's Launch27):
  // Carefor and OWCS for ongoing homemaking, plus three hospital transition programs.
  const account = (id, first, last, email, company) => ({ id, first_name: first, last_name: last, email, company_name: company, is_new_customer: false, tags_info: [] });
  const PARTNERS = {
    carefor: { acct: account(80001, 'Carefor', 'Homemaking', 'carefor-homemaking@example.com', 'CAREFOR'), svc: { id: 1190, name: 'Carefor Homemaking (1 Cleaner x 2.00 Hours)', price: 80, duration: 120 } },
    owcs: { acct: account(80002, 'OWCS', 'Homemaking', 'owcs@example.com', 'OWCS'), svc: { id: 1191, name: 'OWCS Homemaking (1 Cleaner x 2.00 Hours)', price: 80, duration: 120 } },
  };
  const PROGRAM_ACCOUNTS = [
    { code: 'B@H', acct: account(80011, 'Bruyere', 'at Home', 'bruyereathome@example.com', 'CAREFOR'), svc: { id: 1192, name: 'Homemaking(B@H) (1 Cleaner x 2.00 Hours)', price: 80, duration: 120 }, perWeek: 1, since: 480 },
    { code: 'QCH @ Home', acct: account(80012, 'QCH', 'at Home', 'qch-at-home@example.com', null), svc: { id: 1193, name: 'Homemaking(QCH @ Home) (1 Cleaner x 2.00 Hours)', price: 80, duration: 120 }, perWeek: 2, since: 330 },
    { code: 'MFT @ Home', acct: account(80013, 'MFT', 'at Home', 'mft-at-home@example.com', null), svc: { id: 1194, name: 'Homemaking (MFT @ Home) (1 Cleaner x 2.00 Hours)', price: 80, duration: 120 }, perWeek: 1, since: 270 },
  ];
  const notesFor = (first, last, r) => [`${first} ${last}`, `(613) 555-${String(1000 + r.int(8999))}`, r.next() < 0.3 ? `Prefers ${FIRST[r.int(FIRST.length)]}` : r.next() < 0.2 ? 'Female cleaner only' : ''].filter(Boolean).join('\n');
  for (const sp of series) {
    if (sp.once || ![167, 168].includes(sp.c.location.id)) continue;
    const i = sp.c.id - 50000;
    if (i % 15 === 14) continue; // a few stay as their own commercial accounts
    const pr = sp.c.location.id === 168 || i % 2 === 0 ? PARTNERS.carefor : PARTNERS.owcs;
    Object.assign(sp, { account: pr.acct, svc: pr.svc, baths: 1, len: 2, notes: notesFor(sp.c.first_name, sp.c.last_name, rng(hash(`notes:${sp.c.id}`))) });
  }
  // Program patients: a few new each week; 4 weekly, 2 every two weeks, 1 monthly (the plan),
  // though some get 6 weekly visits instead, as the real data shows. Older visits were booked
  // under the Ottawa location; since spring 2026, under Commercial Ottawa.
  const programByDay = new Map(); // day index -> visit specs
  const PLAN = [0, 7, 14, 21, 35, 49, 77];
  const SIX_WEEKLY = [0, 7, 14, 21, 28, 35];
  // Program visits go to any active Ottawa-area cleaner, commercial cleaners first.
  const commercialTeams = genTeams.filter((t) => t.locations.some((l) => l.id === 167 || l.id === 1) && /^\((1|2)\)/.test(t.title)).sort((x, y) => Number(y.locations.some((l) => l.id === 167)) - Number(x.locations.some((l) => l.id === 167)));
  const progTaken = new Set();
  const letterOf = (di) => (((Math.floor((di - CYCLE_IDX) / 7)) % 4) + 4) % 4;
  for (const pa of PROGRAM_ACCOUNTS) {
    const r = rng(hash(`program:${pa.code}`));
    for (let w = Math.floor(pa.since / 7); w >= -2; w--) {
      for (let k = 0; k < pa.perWeek + (r.next() < 0.3 ? 1 : 0); k++) {
        const weekday = 1 + r.int(5);
        const startIdx = baseIdx - w * 7 + ((weekday - new Date(`${new Date(now()).toISOString().slice(0, 10)}T12:00:00Z`).getUTCDay() + 7) % 7);
        const offsets = r.next() < 0.7 ? PLAN : SIX_WEEKLY;
        const hour = [9, 11.5, 14][r.int(3)];
        const first = FIRST[r.int(FIRST.length)];
        const last = LAST[r.int(LAST.length)];
        const n = r.int(900);
        const patient = { id: pa.acct.id, first_name: first, last_name: last, email: pa.acct.email, phone: `(613) 555-${String(1000 + n).slice(-4)}`, address: `${100 + n} ${STREETS[r.int(STREETS.length)]}`, city: 'Ottawa', zip: 'K1A 0A1', latitude: 45.3 + r.next() * 0.2, longitude: -75.85 + r.next() * 0.3, is_new_customer: false, tags_info: [], frequency: FREQUENCIES[3] };
        const freeOn = (t, di, hr = hour) => { const wd = new Date(DAY0 + di * 86_400_000).getUTCDay(); const h = hoursOf(t.id, wd); return h && hr >= h[0] && hr + 2 <= h[1] && !progTaken.has(`${t.id}:${di}:${hr}`) && isFree(t.id, wd, [letterOf(di)], hr, hr + 2); };
        const notes = notesFor(first, last, r);
        let prev = null;
        offsets.forEach((o, vi) => {
          const di = startIdx + o;
          // Same cleaner as last visit when free, else whoever is free that day.
          let at = hour;
          let team = prev && freeOn(prev, di) && r.next() < 0.75 ? prev : commercialTeams.find((t) => freeOn(t, di)) || null;
          // Nobody free at the usual slot: one of the other two daily slots.
          for (const alt of [9, 11.5, 14]) {
            if (team) break;
            team = commercialTeams.find((t) => freeOn(t, di, alt)) || null;
            if (team) at = alt;
          }
          prev = team || prev;
          if (team) progTaken.add(`${team.id}:${di}:${at}`);
          const historic = di < baseIdx - 180;
          const spec = { c: { ...patient, location: historic ? LOCATIONS[0] : LOCATIONS[1] }, account: pa.acct, svc: pa.svc, hour: at, baths: 1, len: 2, teamId: team && r.next() > 0.06 ? team.id : null, notes, freq: vi < 4 || offsets === SIX_WEEKLY ? FREQUENCIES[3] : FREQUENCIES[0], program: true };
          (programByDay.get(di) || programByDay.set(di, []).get(di)).push(spec);
        });
      }
    }
  }
  const overlay = new Map(); // booking id -> partial changes
  const created = new Map(); // booking id -> booking created through the API
  // booking id -> Launch27's change history (GET /v1/staff/bookings/:id/history), newest first:
  // { who: { id, type, name }, what: { title, info, details: [{ title, old, new }] }, when }.
  const history = new Map();
  const DEMO_STAFF = { id: 1, type: 'Tenant::Admin', name: 'Demo User' };
  const remember = (id, what) => history.set(id, [{ who: DEMO_STAFF, what: { info: null, details: [], ...what }, when: new Date(now()).toISOString(), request_origin: null }, ...(history.get(id) || [])]);
  const money2 = (n) => (n == null ? null : Number(n).toFixed(2));
  let nextId = 900_000;
  // Availability saved through the API (one-off changes by team, then date).
  const availSaved = new Map();
  const weeklySaved = new Map(); // team id -> weekly rows saved through the API
  const excludedSaved = new Map(); // team id -> excluded from schedule
  const tagsSaved = new Map(); // team id -> tags_info, once changed
  let nextAvailId = 500_000;

  function bookingsForDay(date) {
    if (snap) {
      const list = [...(snapByDay.get(date) || [])];
      for (const b of created.values()) if (b.service_date.slice(0, 10) === date) list.push(b);
      return list.map(applyOverlay);
    }
    const idx = dayIndex(date);
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    const wk = Math.floor((idx - CYCLE_IDX) / 7);
    const todayIdx = baseIdx;
    // Recurring clients repeat on their own slot; one-time clients appear on their date(s).
    const due = [];
    for (const sp of series) {
      if (sp.once) {
        if (sp.once.includes(idx - todayIdx)) due.push(sp);
        continue;
      }
      if (sp.weekday !== weekday || idx < todayIdx - sp.startAgo || idx > todayIdx + 400 || (sp.endAgo != null && idx > todayIdx - sp.endAgo)) continue;
      if (sp.every === 2 && ((wk % 2) + 2) % 2 !== sp.phase) continue;
      if (sp.every === 4 && ((wk % 4) + 4) % 4 !== sp.phase) continue;
      if (rng(hash(`${date}:${sp.c.id}`)).next() < 0.04) continue; // the odd skipped visit
      due.push(sp);
    }
    // One-time clients go to whoever is free that day.
    const busy = due.filter((sp) => !sp.once);
    for (const sp of due) {
      if (!sp.once) continue;
      const local = genTeams.filter((t) => t.locations[0].id === sp.c.location.id && /^\((1|2)\)/.test(t.title));
      let pick = null;
      for (const t of local) {
        const h = hoursOf(t.id, weekday);
        if (!h) continue;
        for (let hour = Math.max(h[0], sp.hour); hour + sp.len <= h[1] && !pick; hour++) {
          if (busy.some((o) => o.teamId === t.id && hour < o.hour + o.len + 0.5 && o.hour < hour + sp.len + 0.5)) continue;
          pick = { ...sp, hour, teamId: t.id };
        }
        if (pick) break;
      }
      const chosen = pick || { ...sp, teamId: null };
      busy.push(chosen);
      due[due.indexOf(sp)] = chosen;
    }
    for (const ps of programByDay.get(idx) || []) due.push(ps);
    due.sort((a, b) => a.hour - b.hour || a.c.id - b.c.id);
    const list = due.slice(0, 99).map((sp, k) => makeBooking(idx * 100 + k, date, rng(hash(`${date}:${sp.c.id}:v`)), sp.c, sp, idx - todayIdx));
    for (const b of created.values()) if (b.service_date.slice(0, 10) === date) list.push(b);
    return list.map(applyOverlay);
  }

  // sp: the client's series (fixed service, time, usual cleaner); daysAhead: from today.
  function makeBooking(id, date, r, c = customers[(id * 7 + 3) % customers.length], sp = null, daysAhead = 0) {
    const svc = sp ? sp.svc : [167, 168].includes(c.location.id) ? SERVICES[4] : SERVICES[r.int(4)];
    const hour = sp ? sp.hour : [8, 8, 9, 9, 10, 12, 13, 13, 14][r.int(9)];
    const start = new Date(`${date}T${String(Math.floor(hour) + 5).padStart(2, '0')}:${hour % 1 ? '30' : '00'}:00Z`); // ~EST
    const extras = r.next() < (sp ? 0.04 : 0.2) ? [{ ...r.pick(EXTRAS), quantity: 1 }] : [];
    const baths = sp ? sp.baths : 1 + r.int(3);
    const pp = [
      { id: 137, type: 'flat', name: 'Full Bathrooms', price: 27.5, quantity: baths, total: 27.5 * baths },
      { id: 138, type: 'flat', name: 'Half Bathrooms', price: 18.33, quantity: 0, total: 0 },
    ];
    const subtotal = svc.price + pp.reduce((s, p) => s + p.total, 0) + extras.reduce((s, x) => s + x.price, 0);
    const freq = sp?.freq || c.frequency;
    const discount = Math.round(subtotal * (freq.percent / 100) * 100) / 100;
    const revenue = Math.round((subtotal - discount) * 100) / 100;
    const tax = Math.round(revenue * 0.13 * 100) / 100;
    const duration = svc.duration + (baths - 1) * 30 + extras.length * 60;
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    const local = teams.filter((t) => t.locations[0].id === c.location.id);
    let team;
    let unassigned;
    if (sp) {
      // Usual cleaner most of the time; sometimes someone covers; a few future visits not yet assigned.
      const roll = r.next();
      unassigned = !sp.teamId || (daysAhead > 0 && daysAhead <= 56 && roll < 0.06);
      const cover = roll >= 0.06 && roll < 0.14;
      const others = local.filter((t) => t.id !== sp.teamId && /^\((1|2)\)/.test(t.title) && !mockAvailability(t.id)[weekday].dayoff);
      team = (cover && others.length ? others[r.int(others.length)] : teams.find((t) => t.id === sp.teamId)) || local[0];
    } else {
      unassigned = r.next() < 0.08;
      team = local[r.int(local.length)] || local[0];
    }
    const hours = Math.round((duration / 60) * 100) / 100;
    const past = start.getTime() + duration * 60_000 < now();
    // The star cleaner is never badly late, so dev has someone who looks raise-ready.
    const late = r.next() < 0.08 && team?.id !== STAR_CLEANER ? 50 : 0;
    const checkin = new Date(start.getTime() + (Math.floor(r.int(20) * 0.75) + late) * 60_000);
    const tIdx = team ? team.id - 9000 : -1;
    // Drawn from the booking id, not the shared random stream, so other synthetic data is unchanged.
    const h = ((Number(id) * 2654435761) >>> 0) % 1000;
    const spread = r.next();
    const shortcut = EARLY_FINISHERS.has(tIdx) && h < 350;
    const checkout = new Date(checkin.getTime() + duration * 60_000 * (shortcut ? 0.55 + (h % 15) / 100 : 0.85 + spread * 0.4));
    // Now and then a cleaner forgets to check out.
    const forgotCheckout = h % 67 === 3 && tIdx !== STAR_CLEANER - 9000;
    // About 1 in 90 past recurring visits is a free re-clean (the Launch27 "Reclean" service, $0).
    const isReclean = !!sp && past && h % 89 === 7;
    const rate = team ? (RAISED_AUG.has(tIdx) && date < RAISE_DATE ? team.share - 1 : team.share) : 0;
    // About half of visits have the cleaner tapping 'en route' (as in real data), with a drive distance.
    const tapsEnroute = r.next() < 0.5;
    const driveKm = Math.round((2 + r.next() * 22) * 10) / 10;
    // A visit under way shows what the cleaner has tapped so far: "en route" first, then the
    // check-in. About 1 in 6 of the visits not yet finished runs late (checks in 100 minutes after
    // the start), so the "Late / not checked in" panel has something to show. Finished visits are
    // unchanged.
    const runningLate = !past && h % 6 === 1;
    const seenCheckin = runningLate ? new Date(start.getTime() + 100 * 60_000) : checkin;
    const enrouteAt = tapsEnroute ? new Date(seenCheckin.getTime() - (10 + Math.round(driveKm * 2)) * 60_000) : null;
    const arrived = past || seenCheckin.getTime() < now();
    const onTheWay = !arrived && !!enrouteAt && enrouteAt.getTime() < now();
    const tracking = !unassigned && (arrived || onTheWay)
      ? [{ id: id * 10, booking_id: id, team: { id: team.id, title: team.title, image: null }, state: 'draft', enroute_started_at: enrouteAt ? iso(enrouteAt) : null, enroute_finished_at: arrived && tapsEnroute ? iso(seenCheckin) : null, checkin_at: arrived ? iso(seenCheckin) : null, checkin_latitude: arrived ? c.latitude : null, checkin_longitude: arrived ? c.longitude : null, checkout_at: past && !forgotCheckout ? iso(checkout) : null, distance: arrived && tapsEnroute ? driveKm : null, distance_unit: 'km', active: true }]
      : [];
    const rated = past && r.next() < 0.15;
    const rating = r.next() < 0.78 ? 2 : r.next() < 0.5 ? 1 : 0;
    const card = r.next() < 0.75;
    const charged = past && card ? [{ id: id * 10 + 1, amount: revenue + tax, status: 'succeeded', charged_date: iso(checkout), description: `UrbanMop - ${date}`, payment_method_info: { code: 'stripe', text: 'visa - 4242' } }] : [];
    return {
      id,
      digest: `mock${id}`,
      location: { id: c.location.id, name: c.location.name, active: true, default: c.location.id === 1, postcodes: [] },
      location_id: c.location.id,
      user: sp?.account ? { id: sp.account.id, name: `${sp.account.email} -`, email: sp.account.email, first_name: sp.account.first_name, last_name: sp.account.last_name, company_name: sp.account.company_name, is_new_customer: false, tags_info: [] } : { id: c.id, name: `${c.first_name} ${c.last_name}`, email: c.email, first_name: c.first_name, last_name: c.last_name, is_new_customer: c.is_new_customer, tags_info: c.tags_info || [] },
      service_date: iso(start),
      arrival_window: 60,
      address: { full_address: `${c.address}, ${c.city}, ON ${c.zip}`, street: c.address, city: c.city, state: 'ON', zip: c.zip, latitude: c.latitude, longitude: c.longitude },
      phone: c.phone,
      frequency: freq,
      payment_method_info: card ? { code: 'stripe', text: 'visa - 4242', brand: 'visa', last4: '4242' } : { code: 'check', text: 'Cash / cheque' },
      // An hourly booking says how many cleaners it is for ("2 Cleaners x 3.00 Hours"); one in four is booked for
      // two with one cleaner on it, so the planner's "Short a cleaner" has something to show.
      services: [{ id: svc.id, name: isReclean ? 'Reclean' : svc.name, price: isReclean ? 0 : svc.price, hourly: svc.id === 1186 ? { title: 'Cleaner', quantity: id % 4 === 0 ? 2 : 1, minutes: duration } : undefined, extras: extras.map((x) => ({ ...x, total: x.price, recurring: false })), pricing_parameters: pp, commercial: svc.id === 21 }],
      teams: unassigned ? [] : [{ id: team.id, title: team.title, image: null, share: rate, hours, earned: Math.round(rate * hours * 100) / 100, fg_color: '#000000', bg_color: team.bg_color }],
      staff_notes: sp?.notes || null,
      customer_notes: r.next() < 0.1 ? 'Please use the side door.' : null,
      duration,
      blocked_duration: duration,
      active: true,
      completed: past,
      created_at: iso(new Date(start.getTime() - (2 + r.int(30)) * 86_400_000)),
      created_by: { id: 1, name: 'Synthetic Data' },
      custom_fields: [
        { id: 267, title: 'Parking on Premise?', type: 'drop_down', values: [{ id: 16, label: 'Yes', name: 'yes', other: '' }] },
        // Some homes have a dog, a cat or both (cleaners tagged "Pet allergy", "Afraid of dogs" are kept away).
        { id: 270, title: 'Any Pets?', type: 'drop_down', values: [PETS[c.id % 6] || PETS[0]] },
      ],
      summary: isReclean ? { services: 0, pricing_parameters: 0, extras: 0, discount: 0, adjustment: 0, revenue: 0, tax: { before_tax: 0, tax_percent: 13, tax_amount: 0, after_tax: 0 }, tip: 0, total: 0 } : { services: svc.price, pricing_parameters: pp.reduce((s, p) => s + p.total, 0), extras: extras.reduce((s, x) => s + x.price, 0), discount, adjustment: 0, revenue, tax: { before_tax: revenue, tax_percent: 13, tax_amount: tax, after_tax: revenue + tax }, tip: 0, total: Math.round((revenue + tax) * 100) / 100 },
      // Launch27 lets staff change the tip on a past visit too (its "edit tip" action).
      actions: { edit: !past, cancel: !past, late_cancel: false, recurring_cancel: c.frequency.id !== 171 && !past, complete: past, edit_tip: true },
      time_tracking: tracking,
      charges: { charged, onhold: [], refunded: [], marked_paid: [], outstanding: past && !card ? Math.round((revenue + tax) * 100) / 100 : 0 },
      feedback: rated ? { stars: rating === 2 ? 5 : rating === 1 ? 2.5 : 1, rating, comment: rating === 2 ? r.pick(COMMENTS_GOOD) : r.pick(COMMENTS_BAD), rated_at: iso(new Date(checkout.getTime() + 3 * 3_600_000)) } : null,
      cancellation: null,
    };
  }

  // Price a booking the office built in the form, roughly as Launch27 does: list prices,
  // frequency discount, 13% HST.
  function pricedFromBody(body, fallback) {
    if (!Array.isArray(body?.services) || !body.services.length) return {};
    const services = body.services.slice(0, 1).map((line) => {
      const svc = allServices().find((x) => x.id === Number(line.id)) || { id: line.id, name: `Service ${line.id}`, price: 0, extras: [], pricing_parameters: [] };
      const pricing_parameters = (line.pricing_parameters || []).map((pp) => {
        const def = svc.pricing_parameters.find((x) => x.id === pp.id) || { name: `Item ${pp.id}`, price: 0 };
        return { id: pp.id, type: 'flat', name: def.name, price: def.price, quantity: pp.quantity, total: r2(def.price * pp.quantity) };
      });
      const extras = (line.extras || []).map((x) => {
        const def = svc.extras.find((e) => e.id === x.id) || { name: `Extra ${x.id}`, price: 0 };
        return { id: x.id, name: def.name, price: def.price, quantity: x.quantity, total: r2(def.price * x.quantity), quantity_based: !!def.quantity_based, recurring: !!def.recurring, discount_by_frequency: def.discount_by_frequency !== false, discount_by_code: def.discount_by_code !== false };
      });
      const hourly = line.hourly ? { title: 'Cleaner', quantity: line.hourly.quantity || 1, minutes: line.hourly.minutes } : undefined;
      const price = hourly ? r2(svc.price * (hourly.minutes / 60) * hourly.quantity) : svc.price;
      return { id: svc.id, name: svc.name, price, hourly, pricing_parameters, extras, commercial: !!svc.commercial, discount_by_frequency: svc.discount_by_frequency !== false, discount_by_code: svc.discount_by_code !== false };
    });
    const freqs = frequencyList();
    const freq = freqs.find((f) => f.id === Number(body.frequency_id)) || fallback?.frequency || freqs[0];
    const freqPct = freqs.find((f) => f.id === freq.id)?.percent || 0;
    const code = body.discount_code ? DISCOUNTS.find((d) => d.code.toLowerCase() === String(body.discount_code).toLowerCase()) : null;
    const p = priceBooking({ services, frequency_percent: freqPct, code, adjustment: Number(body.price_adjustment) || 0, tip: Number(body.tip) || 0, tax_percent: 13 });
    const extraMinutes = services.reduce((t, x) => t + x.extras.length * 60 + Math.max(0, (x.pricing_parameters[0]?.quantity || 1) - 1) * 30, 0);
    const baseMinutes = services.reduce((t, x) => t + (x.hourly ? x.hourly.minutes : allServices().find((c) => c.id === x.id)?.duration || 150), 0);
    const discount_info = {};
    if (p.frequency_discount) discount_info.frequency_amount = p.frequency_discount;
    if (code) Object.assign(discount_info, { discount_code: code.code, discount_amount: p.code_discount });
    return {
      services,
      frequency: { id: freq.id, name: freq.name },
      arrival_window: Number(body.arrival_window) || 60,
      duration: baseMinutes + extraMinutes,
      price_adjustment_comment: body.price_adjustment_comment || null,
      discount_info,
      summary: {
        services: p.services,
        pricing_parameters: p.pricing_parameters,
        extras: p.extras,
        discount: r2(p.frequency_discount + p.code_discount),
        adjustment: p.adjustment,
        adjustment_after_tax: false,
        revenue: p.revenue,
        tax: { before_tax: p.revenue, tax_percent: 13, tax_amount: p.tax, after_tax: r2(p.revenue + p.tax) },
        tip: p.tip,
        total: p.total,
      },
    };
  }

  function applyOverlay(b) {
    const o = overlay.get(b.id);
    return o ? { ...b, ...o } : b;
  }
  function findBooking(id) {
    if (created.has(id)) return applyOverlay(created.get(id));
    if (snap) return snapById.has(id) ? applyOverlay(snapById.get(id)) : null;
    const date = dateOf(Math.floor(id / 100));
    return bookingsForDay(date).find((b) => b.id === id) || null;
  }
  // Without dates Launch27 returns a customer's whole history; here that means the last
  // year plus the next two months (wholeHistory). Otherwise just the given day(s).
  function bookingsInRange(from, to, wholeHistory = false) {
    const out = [];
    const today = dayIndex(new Date(now()).toISOString().slice(0, 10));
    if (wholeHistory && !from && !to) {
      for (let d = today - 365; d <= today + 60; d++) out.push(...bookingsForDay(dateOf(d)));
      return out;
    }
    const start = dayIndex(from || dateOf(today));
    const end = Math.min(dayIndex(to || from || dateOf(start)), start + 120);
    for (let d = start; d <= end; d++) out.push(...bookingsForDay(dateOf(d)));
    return out;
  }
  function teamPayload(t) {
    const team = teams.find((x) => x.id === t.id);
    return { id: t.id, title: team?.title || `Team ${t.id}`, image: null, share: t.share, hours: t.hours, earned: Math.round((t.share || 0) * (t.hours || 0) * 100) / 100, fg_color: '#000000', bg_color: team?.bg_color };
  }

  // Filters used by the app's pages.
  function filterBookings(list, q) {
    const filter = q.get('filter');
    const options = (q.get('options') || '').split(',');
    const customerId = Number(q.get('customers')) || null;
    let out = list;
    if (customerId) out = out.filter((b) => b.user.id === customerId);
    // ?teams=<id>[,<id>]: only bookings assigned to those cleaners (as Launch27 does).
    const teamIds = (q.get('teams') || '').split(',').map(Number).filter(Boolean);
    if (teamIds.length) out = out.filter((b) => b.teams.some((t) => teamIds.includes(t.id)));
    if (filter === 'cancelled') out = out.filter((b) => !b.active);
    else out = out.filter((b) => b.active);
    if (filter === 'unassigned') out = out.filter((b) => !b.teams.length);
    if (filter === 'recurring') out = out.filter((b) => b.frequency.id !== 171);
    if (filter === 'new_customer') out = out.filter((b) => b.user.is_new_customer);
    if (options.includes('with_feedback')) out = out.filter((b) => b.feedback);
    if (options.includes('completed')) out = out.filter((b) => b.completed);
    if (options.includes('not_completed')) out = out.filter((b) => !b.completed);
    const text = (q.get('query') || '').toLowerCase();
    if (text) out = out.filter((b) => `${b.id} ${b.user.name} ${b.address.full_address}`.toLowerCase().includes(text));
    return q.get('sort') === 'desc' ? [...out].reverse() : out;
  }

  const page = (list, q) => {
    const limit = Math.min(Number(q.get('limit')) || 100, 100);
    const offset = Number(q.get('offset')) || 0;
    return list.slice(offset, offset + limit);
  };

  function customersFor(q) {
    const text = (q.get('query') || '').toLowerCase();
    const digits = text.replace(/\D/g, '');
    if (!text) return customers;
    // Like Launch27, match a phone number typed with or without formatting.
    return customers.filter((c) => `${c.first_name} ${c.last_name} ${c.email} ${c.phone}`.toLowerCase().includes(text) || (digits.length >= 7 && `1${c.phone.replace(/\D/g, '')}`.endsWith(digits)));
  }

  function route(method, path, q, body) {
    syncSnapshot();
    let m;
    // Auth
    if (method === 'POST' && /^\/(latest|v1)\/login$/.test(path)) {
      return body?.password === password ? [200, { id: 1, type: 'Tenant::Admin', email: body.email, first_name: 'Demo', last_name: 'User', bearer: 'mock-bearer' }] : [401, { error: 'Invalid email or password (synthetic data: use MOCK_PASSWORD)' }];
    }
    if (path === '/v1/profile') return [200, { user_id: 1, user_type: 'Tenant::Admin', email: 'demo@example.com', first_name: 'Demo', last_name: 'User' }];
    if (path.startsWith('/v1/settings')) return [200, { logo: null, timezone: 'America/Toronto', currency: 'CAD' }];

    // Reference data
    const locations = snap ? snap.locations : LOCATIONS;
    if (path === '/v1/staff/locations') return [200, locations];
    // Closed dates: Christmas, Boxing Day and New Year's Day, every location.
    if (path === '/v1/staff/holidays') {
      const y = new Date(now()).getUTCFullYear();
      const rows = [[`${y}-12-25`, 'Christmas Day'], [`${y}-12-26`, 'Boxing Day'], [`${y + 1}-01-01`, "New Year's Day"]].map(([date, description], i) => ({ id: 500 + i, date, start_time: '00:00', end_time: '23:59', description }));
      return [200, page(rows, q)];
    }
    // Daily spots: no cleaner excluded from booking on any date.
    if (/^\/v1\/staff\/locations\/\d+\/spots$/.test(path)) return [200, { grid: [], days: [] }];
    if (path === '/v1/staff/locations/count') return [200, { count: locations.length }];
    if (path === '/v1/booking/services' || path === '/v1/staff/services') return [200, catalogServices(q.get('location_id'))];
    if (path === '/v1/booking/frequencies') return [200, snap ? snap.frequencies[q.get('location_id')] || Object.values(snap.frequencies)[0] || [] : FREQUENCIES];
    if (path === '/v1/staff/frequencies') return [200, frequencyList()];
    if (path === '/v1/staff/discounts') {
      const text = (q.get('query') || '').toLowerCase();
      return [200, DISCOUNTS.filter((d) => !text || d.code.toLowerCase().includes(text))];
    }
    if (path === '/v1/staff/sales_taxes' && snap) return [200, snap.sales_taxes];
    if (path === '/v1/staff/sales_taxes') return [200, [{ id: 1, effective_date: '2020-06-15', percent: 13, locations: LOCATIONS.map((l) => ({ id: l.id, name: l.name })) }]];
    if (path === '/v1/staff/booking_form/custom_fields' || path === '/v1/booking/custom_fields')
      return [200, snap ? snap.custom_fields : CATALOG.custom_fields];

    // Teams
    // ?filter=active as Launch27 does: the QA copy holds every cleaner ever, most no longer active.
    // The unfiltered list also carries cleaners who are no longer active (generated data only).
    const teamList = () => (q.get('filter') === 'active' ? teams.filter((t) => t.active !== false) : snap ? teams : [...teams, ...FORMER_TEAMS]);
    const withSaved = (t) => ({
      ...t,
      ...(excludedSaved.has(t.id) ? { options: { ...(t.options || {}), excluded_from_spots: excludedSaved.get(t.id) } } : {}),
      ...(tagsSaved.has(t.id) ? { tags_info: tagsSaved.get(t.id) } : {}),
    });
    // One list of tags for the account: the cleaners' tags, one entry per name (the first id seen).
    const tagCatalog = () => {
      const byName = new Map();
      for (const t of teams) for (const g of t.tags_info || []) if (!byName.has(g.name)) byName.set(g.name, { type: 'regular', color: null, ordering: byName.size + 1, ...g });
      return [...byName.values()];
    };
    if (path === '/v1/staff/tags') return [200, page(tagCatalog(), q)];
    if (path === '/v1/staff/tags/count') return [200, { count: tagCatalog().length }];
    // As Launch27's team page: POST { id } adds one tag, DELETE …/tags/:tag_id removes one; both answer the list.
    if ((m = path.match(/^\/v1\/staff\/teams\/(\d+)\/tags(?:\/(\d+))?$/))) {
      const t = teams.find((x) => x.id === Number(m[1]));
      if (!t) return [404, { error: 'Not found' }];
      const current = withSaved(t).tags_info || [];
      if (method === 'POST') {
        const tag = tagCatalog().find((g) => g.id === body?.id);
        if (!tag) return [422, { error: 'tag: not found' }];
        if (!current.some((g) => g.id === tag.id)) tagsSaved.set(t.id, [...current, tag]);
      } else if (method === 'DELETE' && m[2]) tagsSaved.set(t.id, current.filter((g) => g.id !== Number(m[2])));
      return [200, withSaved(t).tags_info || []];
    }
    if (path === '/v1/staff/teams') return [200, page(teamList().map(withSaved), q)];
    if (path === '/v1/staff/teams/count') return [200, { count: teamList().length }];
    // Time-off notes: one made-up note for some cleaners, so the calendar shows how they look.
    if ((m = path.match(/^\/v1\/staff\/teams\/(\d+)\/availability\/notes$/)) && method === 'GET') {
      const from = q.get('from');
      const to = q.get('to');
      if (!from || !to || hash(`note:${m[1]}`) % 3) return [200, []];
      const d = new Date(Date.parse(`${from}T12:00:00Z`) + (hash(`notes:${m[1]}`) % 20) * 86_400_000).toISOString().slice(0, 10);
      return [200, d <= to ? [{ id: Number(m[1]) * 10, start_date: d, end_date: d, note: "Doctor's appointment" }] : []];
    }
    if ((m = path.match(/^\/v1\/staff\/teams\/(\d+)\/availability$/))) {
      // As Launch27 (recorded from its own "Specific date" screen): POST a list of dated rows; each
      // replaces that date's one-off change and comes back with a new id. There is no delete.
      const saved = availSaved.get(Number(m[1])) || new Map();
      if (method === 'POST') {
        if (!Array.isArray(body)) return [400, { error: 'json: cannot unmarshal object into Go value of type []validator.Availability' }];
        const out = [];
        // Weekly rows (no date): replace the usual hours of the weekdays sent. (Not yet recorded from
        // Launch27 itself; see docs/availability.md.)
        const weeklyRows = body.filter((r) => r && !r.date && r.weekday != null);
        if (weeklyRows.length) {
          const kept = (weeklySaved.get(Number(m[1])) || (snap ? copyAvailability(m[1], snapHours) : mockAvailability(m[1]))).filter((r) => !weeklyRows.some((w) => Number(w.weekday) === Number(r.weekday)));
          const rows = weeklyRows.map((r) => ({ id: nextAvailId++, date: null, weekday: Number(r.weekday), dayoff: !!r.dayoff, start_time: r.dayoff ? null : r.start_time, end_time: r.dayoff ? null : r.end_time }));
          weeklySaved.set(Number(m[1]), [...kept, ...rows].sort((a, b) => a.weekday - b.weekday));
          out.push(...rows);
        }
        for (const r of body.filter((x) => !(x && !x.date && x.weekday != null))) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r?.date || ''))) return [400, { error: 'date: invalid' }];
          const row = r.dayoff ? { id: nextAvailId++, date: r.date, start_time: null, end_time: null, weekday: null, dayoff: true } : { id: nextAvailId++, date: r.date, start_time: r.start_time, end_time: r.end_time, weekday: null, dayoff: false };
          saved.set(r.date, row);
          out.push(row);
        }
        availSaved.set(Number(m[1]), saved);
        return [200, out];
      }
      const weekly = weeklySaved.get(Number(m[1])) || (snap ? copyAvailability(m[1], snapHours) : mockAvailability(m[1]));
      // Like Launch27: one-day changes (a day off, a short day) only come back with a date range.
      const from = q.get('from');
      const to = q.get('to');
      if (!from || !to) return [200, weekly];
      const dated = [];
      for (let d = Date.parse(`${from}T12:00:00Z`); d <= Date.parse(`${to}T12:00:00Z`) && dated.length < 60; d += 86_400_000) {
        const date = new Date(d).toISOString().slice(0, 10);
        const h = hash(`off:${m[1]}:${date}`) % 40;
        const wd = new Date(d).getUTCDay();
        const base = weekly.find((r) => r.weekday === wd);
        if (!base || base.dayoff) continue;
        if (h === 0) dated.push({ id: Number(m[1]) * 1000 + dated.length, date, weekday: null, dayoff: true, start_time: null, end_time: null });
        else if (h === 1) dated.push({ id: Number(m[1]) * 1000 + dated.length, date, weekday: null, dayoff: false, start_time: base.start_time, end_time: '12:30' });
      }
      const inRange = [...saved.values()].filter((r) => r.date >= from && r.date <= to);
      return [200, [...weekly, ...dated.filter((r) => !saved.has(r.date)), ...inRange]];
    }
    if ((m = path.match(/^\/v1\/staff\/teams\/(\d+)$/))) {
      const t = teams.find((x) => x.id === Number(m[1]));
      if (!t) return [404, { error: 'Not found' }];
      // Exclude from Schedule (options.excluded_from_spots). Not yet recorded from Launch27 itself.
      if (method === 'PUT' && body?.options && 'excluded_from_spots' in body.options) excludedSaved.set(t.id, !!body.options.excluded_from_spots);
      return [200, withSaved(t)];
    }

    // Customers
    if (path === '/v1/staff/customers') return [200, page(customersFor(q), q)];
    if (path === '/v1/staff/customers/count') return [200, { count: customersFor(q).length }];
    if ((m = path.match(/^\/v1\/staff\/customers\/(\d+)\/setup\/billing$/))) return [200, (snap && snap.cards[m[1]]) || { cards: [] }];
    if ((m = path.match(/^\/v1\/staff\/customers\/(\d+)(\/(phones|addresses|tags))?$/))) {
      const c = customers.find((x) => x.id === Number(m[1]));
      if (!c) return [404, { error: 'Not found' }];
      if (method === 'PUT') {
        Object.assign(c, body || {});
        return [200, c];
      }
      if (m[3] === 'phones') return [200, [{ id: 1, phone: c.phone, label: null, preferred: true }]];
      if (m[3] === 'addresses') return [200, [{ id: 1, address: c.address, city: c.city, state: c.state, zip: c.zip, preferred: true }]];
      if (m[3] === 'tags') return [200, c.tags_info || []];
      return [200, c];
    }

    // Bookings
    if (path === '/v1/staff/bookings' && method === 'GET') return [200, page(filterBookings(bookingsInRange(q.get('from'), q.get('to'), q.has('customers')), q), q)];
    if (path === '/v1/staff/bookings/count') return [200, { count: filterBookings(bookingsInRange(q.get('from'), q.get('to'), q.has('customers')), q).length }];
    if (path === '/v1/staff/bookings/time_tracking') return [200, page(bookingsInRange(q.get('from'), q.get('to')).filter((b) => b.active).map(toTimeTracking), q)];
    if (path === '/v1/staff/bookings/time_tracking/count') return [200, { count: bookingsInRange(q.get('from'), q.get('to')).filter((b) => b.active).length }];
    if (path === '/v1/staff/charges') return [200, page(bookingsInRange(q.get('from'), q.get('to')), q)];
    if (path === '/v1/staff/charges/count') return [200, { count: bookingsInRange(q.get('from'), q.get('to')).length }];
    if (path === '/v1/staff/bookings/assign/teams' && method === 'POST') {
      for (const id of body?.booking_ids || []) overlay.set(id, { ...overlay.get(id), teams: (body.teams || []).map(teamPayload) });
      return [200, {}];
    }
    if (path === '/v1/staff/bookings' && method === 'POST') {
      const id = nextId++;
      const c = customers.find((x) => x.id === body?.user?.id) || customers[0];
      const base = makeBooking(dayIndex(String(body?.service_date || '').slice(0, 10)) * 100, String(body?.service_date || dateOf(0)).slice(0, 10), rng(id));
      created.set(id, { ...base, id, user: { id: c.id, name: `${c.first_name} ${c.last_name}`, email: c.email }, service_date: torontoToUtc(body?.service_date), staff_notes: body?.staff_notes || null, customer_notes: body?.customer_notes || null, teams: (body?.teams || []).map((tid) => teamPayload({ id: Number(tid), hours: 3, share: 22 })), time_tracking: [], feedback: null, completed: false, charges: { charged: [], onhold: [], refunded: [], marked_paid: [], outstanding: 0 }, ...pricedFromBody(body, base), duration: Number(body?.duration) || 0 });
      return [200, { id }];
    }
    if ((m = path.match(/^\/v1\/staff\/bookings\/(\d+)(\/[a-z_]+)?$/))) {
      const id = Number(m[1]);
      const b = findBooking(id);
      if (!b) return [404, { error: 'Not found' }];
      const sub = m[2];
      if (method === 'PUT' && !sub) {
        const patch = { staff_notes: body?.staff_notes ?? b.staff_notes, customer_notes: body?.customer_notes ?? b.customer_notes };
        if (body?.service_date) patch.service_date = torontoToUtc(body.service_date);
        Object.assign(patch, pricedFromBody(body, b));
        // Launch27 keeps the duration a save sends, and makes the booking 0 minutes when it sends none.
        patch.duration = Number(body?.duration) || 0;
        if (Array.isArray(body?.teams)) patch.teams = body.teams.map((t) => teamPayload(typeof t === 'object' ? t : { id: t, hours: b.duration / 60, share: 22 }));
        overlay.set(id, { ...overlay.get(id), ...patch });
        remember(id, { title: 'Updated Booking', details: body?.tip !== undefined && Number(body.tip || 0) !== Number(b.summary?.tip || 0) ? [{ title: 'Tip', old: money2(b.summary?.tip || 0), new: money2(body.tip || 0) }] : [] });
        return [200, findBooking(id)];
      }
      if (method === 'POST' && sub === '/cancel') {
        overlay.set(id, { ...overlay.get(id), active: false, cancellation: { fee: 0, date: new Date(now()).toISOString(), reason: body?.reason || null, cancelled_by: { name: 'Demo User' } }, actions: { ...b.actions, edit: false, cancel: false, recurring_cancel: false } });
        return [200, {}];
      }
      if (method === 'POST' && sub === '/restore') {
        overlay.set(id, { ...overlay.get(id), active: true, cancellation: null, actions: { ...b.actions, edit: true, cancel: true } });
        return [200, {}];
      }
      if (method === 'PUT' && sub === '/tip') {
        // Launch27 takes { tip } (0 removes it) and answers with the booking.
        const tip = Number(body?.tip);
        if (!Number.isFinite(tip) || tip < 0) return [422, { tip: [{ type: 'invalid', message: 'must be a positive number or zero' }] }];
        const s = b.summary || {};
        const before = Number(s.tip) || 0;
        const rounded = Math.round(tip * 100) / 100;
        overlay.set(id, { ...overlay.get(id), summary: { ...s, tip: rounded, total: Math.round(((Number(s.total) || 0) - before + rounded) * 100) / 100 } });
        remember(id, { title: 'Updated Booking', details: [{ title: 'Tip', old: money2(before), new: money2(rounded) }] });
        return [200, findBooking(id)];
      }
      if (method === 'GET' && sub === '/history') {
        const offset = Number(q.get('offset')) || 0;
        const limit = Number(q.get('limit')) || 50;
        return [200, (history.get(id) || []).slice(offset, offset + limit)];
      }
      if (sub === '/comments') return [200, []];
      if (sub === '/recurring') {
        // The next visits for the same customer after this one.
        const next = snap ? [...snapById.values(), ...created.values()].filter((x) => x.user?.id === b.user?.id && x.active && x.service_date > b.service_date).sort((x, y) => x.service_date.localeCompare(y.service_date)).slice(0, 5).map(applyOverlay) : [];
        return [200, next];
      }
      if (!sub) return [200, b];
    }

    // Quotes
    if (path === '/v1/staff/quotes') return [200, page(filterQuotes(quotes, q), q)];
    if (path === '/v1/staff/quotes/count') return [200, { count: filterQuotes(quotes, q).length }];

    // Reports
    if (path === '/v1/staff/reports/customer_feedbacks') return [200, []];
    if (path === '/v1/staff/reports/dashboard') return [200, dashboard(q)];

    // Anything else: empty but well-formed.
    if (method !== 'GET') return [200, {}];
    if (path.endsWith('/count')) return [200, { count: 0 }];
    return [200, []];
  }

  function toTimeTracking(b) {
    return { id: b.id, active: b.active, user: b.user, service_date: b.service_date, arrival_window: b.arrival_window, services: b.services, summary: b.summary, estimated_duration: b.duration, teams: b.teams.map((t) => ({ ...t, assigned: true, time_tracking: b.time_tracking.find((x) => x.team?.id === t.id) || null })) };
  }

  function dashboard(q) {
    const list = bookingsInRange(q.get('from'), q.get('to')).filter((b) => b.active);
    const revenue = list.reduce((s, b) => s + b.summary.revenue, 0);
    const byDay = new Map();
    for (const b of list) {
      const d = b.service_date.slice(0, 10);
      const e = byDay.get(d) || { n: 0, r: 0 };
      e.n += 1;
      e.r += b.summary.revenue;
      byDay.set(d, e);
    }
    const days = [...byDay.entries()].sort();
    const trend = { bookings_current: list.length, bookings_previous: list.length, bookings_change: 0, sales_current: revenue, sales_previous: revenue, sales_change: 0, avg_revenue_current: list.length ? revenue / list.length : 0, avg_revenue_previous: 0, avg_revenue_change: 0 };
    return {
      sales: { total_revenue: revenue, repeat_customers: { recurring_revenue: revenue * 0.75, one_time_revenue: revenue * 0.25, recurring_revenue_percent: 75 }, new_customers: { revenue: revenue * 0.1, revenue_percent: 10 }, revenue_data: { day: [['Day', 'Sales'], ...days.map(([d, e]) => [d, Math.round(e.r)])] } },
      bookings: { total_count: list.length, repeat_customers: { recurring_count: 0, one_time_count: 0, recurring_count_percent: 0 }, new_customers: { count: 0, count_percent: 0 }, active_bookings_customers_count: customers.length, recurring_bookings_customers_count: 0, bookings_data: { day: [['Day', 'Bookings'], ...days.map(([d, e]) => [d, e.n])] }, total_Estduration: 0, total_timeReported: 0, total_timecredited: 0, total_timetravel: 0 },
      customers: { count: customers.length, recurring_count: 0, recurring_percent: 0 },
      churn_data: [['Month', 'Churn / Growth']],
      extra_data: [['Extra', 'Sales']],
      trends_data: { day: trend, week: trend, month: trend, year: trend },
    };
  }

  // fetch-compatible entry point.
  return async function mockFetch(url, init = {}) {
    const u = new URL(url);
    const method = (init.method || 'GET').toUpperCase();
    let body = null;
    if (init.body) {
      try {
        body = JSON.parse(typeof init.body === 'string' ? init.body : Buffer.from(init.body).toString('utf8'));
      } catch {
        body = null;
      }
    }
    const path = u.pathname.replace(/\/+$/, '');
    const authed = method === 'POST' && /\/login$/.test(path) ? true : String(init.headers?.authorization || init.headers?.Authorization || '') === 'Bearer mock-bearer';
    if (!authed) return Response.json({ error: 'unauthorized' }, { status: 401 });
    const [status, payload] = route(method, path, u.searchParams, body);
    return Response.json(payload, { status, headers: { 'x-synthetic-data': '1' } });
  };
}
