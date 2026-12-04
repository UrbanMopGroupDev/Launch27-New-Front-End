// Case tools on the complaint tracker (docs/complaint-tracker.md, "Case tools"):
//   1. the late-complaint window (reported more than N days after the visit),
//   2. one owner per case, changed only by Escalate or a manager's Reassign,
//   3. structured resolutions (Offered -> Accepted / Declined -> Fulfilled),
//   4. the booking's profit after resolution, with a what-if.
// Every number comes from Launch27 (the booking's subtotal and each cleaner's pay) or a setting;
// a missing input is reported, never guessed. Nothing here is written to Launch27.
import { cleanerRateIndex } from '../complaints/journey.js';

const TZ = 'America/Toronto';
const DAY_MS = 86_400_000;
const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const fail = (status, message) => Object.assign(new Error(message), { status });
const one = async (q, sql, p) => (await q.query(sql, p)).rows[0] || null;
const many = async (q, sql, p) => (await q.query(sql, p)).rows;

// ---------- settings ----------

// Kustomer's Complaint Types the guarantee window applies to (cleaning quality). Damage, billing,
// no-shows and lateness, conduct and safety are never flagged by the window.
export const QUALITY_TYPES = ['Quality of Cleaning', "Not following Client's Instruction", 'Lack of Equipment/Supplies', 'Duration Conflict (Reported Time Mismatch)'];

export const DEFAULT_CASE_SETTINGS = {
  guarantee_window_days: 7,
  window_types: QUALITY_TYPES,
  // Recommended when a complaint is outside the window.
  outside_window_tiers: [
    { label: 'Apology only', min: 0, max: 0 },
    { label: '$5–$10 credit', min: 5, max: 10 },
    { label: '$20–$30 credit toward the next booking', min: 20, max: 30 },
  ],
  stale_business_days: 2,
  repeat_complaint_threshold: 3,
  break_even_band: 5,
  comp_hour_avg_wage: 22,
  labour_burden_pct: 0,
  target_margin_pct: null, // not set until an admin sets it
  damage_escalation_amount: 100,
  one_time_hourly_rate: null, // the client-facing value of a comp hour; not set until an admin sets it
  office_manager_user_ids: [],
  agent_user_ids: [], // empty = everyone signed in can own cases
};

export function normalizeCaseSettings(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const d = DEFAULT_CASE_SETTINGS;
  const num = (v, lo, hi, dflt) => (v !== null && v !== '' && v !== undefined && Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : dflt);
  const ids = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const tiers = Array.isArray(src.outside_window_tiers)
    ? src.outside_window_tiers
        .map((t) => ({ label: String(t?.label || '').trim().slice(0, 80), min: num(t?.min, 0, 1000, 0), max: num(t?.max, 0, 1000, 0) }))
        .filter((t) => t.label)
        .map((t) => ({ ...t, max: Math.max(t.min, t.max) }))
        .slice(0, 6)
    : d.outside_window_tiers.map((t) => ({ ...t }));
  return {
    guarantee_window_days: Math.round(num(src.guarantee_window_days, 0, 365, d.guarantee_window_days)),
    window_types: Array.isArray(src.window_types) ? [...new Set(src.window_types.map(String))] : [...d.window_types],
    outside_window_tiers: tiers,
    stale_business_days: Math.round(num(src.stale_business_days, 1, 60, d.stale_business_days)),
    repeat_complaint_threshold: Math.round(num(src.repeat_complaint_threshold, 1, 100, d.repeat_complaint_threshold)),
    break_even_band: num(src.break_even_band, 0, 1000, d.break_even_band),
    comp_hour_avg_wage: num(src.comp_hour_avg_wage, 1, 500, d.comp_hour_avg_wage),
    labour_burden_pct: num(src.labour_burden_pct, 0, 100, d.labour_burden_pct),
    target_margin_pct: num(src.target_margin_pct, 0, 100, null),
    damage_escalation_amount: num(src.damage_escalation_amount, 0, 100_000, d.damage_escalation_amount),
    one_time_hourly_rate: num(src.one_time_hourly_rate, 1, 1000, null),
    office_manager_user_ids: ids(src.office_manager_user_ids),
    agent_user_ids: ids(src.agent_user_ids),
  };
}

// ---------- 1. the guarantee window ----------

/** The calendar day in Toronto of an instant, as YYYY-MM-DD. */
export function torontoDayOf(value) {
  const t = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(t)) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
}
const dayNumber = (day) => Math.floor(Date.parse(`${day}T12:00:00Z`) / DAY_MS);

/** Calendar days from the service day (YYYY-MM-DD) to the Toronto day the complaint came in. */
export function daysSinceService(serviceDay, receivedAt) {
  if (!serviceDay || !/^\d{4}-\d{2}-\d{2}$/.test(String(serviceDay))) return null;
  const received = torontoDayOf(receivedAt);
  if (!received) return null;
  return dayNumber(received) - dayNumber(String(serviceDay));
}

/**
 * within | outside | na (not a cleaning-quality complaint, or marked Window N/A) | unknown (no service date).
 * A complaint with no Complaint Type yet is treated as cleaning quality (and says so).
 */
export function windowFlag({ serviceDay, receivedAt, complaintType, windowNa = false, windowNaReason = null, settings }) {
  const s = settings || DEFAULT_CASE_SETTINGS;
  const days = daysSinceService(serviceDay, receivedAt);
  const base = { days, window_days: s.guarantee_window_days, service_day: serviceDay || null, received_day: torontoDayOf(receivedAt) };
  if (windowNa) return { ...base, status: 'na', reason: windowNaReason ? `Window N/A: ${windowNaReason}` : 'Window N/A' };
  if (complaintType && !s.window_types.includes(complaintType)) return { ...base, status: 'na', reason: `${complaintType} is not a cleaning-quality complaint` };
  if (days === null) return { ...base, status: 'unknown', reason: 'No service date' };
  const assumed = complaintType ? null : 'Complaint Type not set: treated as cleaning quality';
  return { ...base, status: days > s.guarantee_window_days ? 'outside' : 'within', reason: assumed };
}

// ---------- 2. staleness ----------

/** Weekdays (Mon–Fri, Toronto days) after `from` up to and including `to`. */
export function businessDaysBetween(from, to) {
  const a = torontoDayOf(from);
  const b = torontoDayOf(to);
  if (!a || !b) return 0;
  let n = 0;
  for (let d = dayNumber(a) + 1; d <= dayNumber(b); d++) {
    const wd = new Date(d * DAY_MS).getUTCDay();
    if (wd !== 0 && wd !== 6) n++;
  }
  return n;
}

// ---------- 3. resolutions ----------

export const RESOLUTION_TYPES = [
  { key: 'apology', label: 'Apology only' },
  { key: 'credit', label: 'Credit toward next booking' },
  { key: 'comp_hours', label: 'Complimentary hours' },
  { key: 'reclean', label: 'Reclean' },
  { key: 'partial_refund', label: 'Partial refund' },
  { key: 'full_refund', label: 'Full refund' },
];
const TYPE_KEYS = RESOLUTION_TYPES.map((t) => t.key);
export const typeLabel = (k) => RESOLUTION_TYPES.find((t) => t.key === k)?.label || k;
// Not blocked outside the window, but they need a justification and the office manager's approval.
export const OVERRIDE_TYPES = ['reclean', 'comp_hours', 'partial_refund', 'full_refund'];
export const STATUS_FLOW = { offered: ['accepted', 'declined'], accepted: ['fulfilled', 'declined'], declined: [], fulfilled: [] };
const COUNTED = { actual: ['accepted', 'fulfilled'], projected: ['offered', 'accepted', 'fulfilled'] };

/** A resolution from a request: { type, amount, pct, hours, cleaner_id, cleaner_name, justification }. */
export function cleanResolution(body = {}, { subtotal = null } = {}) {
  const type = String(body.type || '');
  if (!TYPE_KEYS.includes(type)) throw fail(400, 'Pick a resolution type');
  const pos = (v, what, max) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(String(v).replace(/[$,%\s]/g, ''));
    if (!Number.isFinite(n) || n <= 0 || n > max) throw fail(400, `${what}: use a number above 0`);
    return r2(n);
  };
  const out = { type, amount: null, pct: null, hours: null, cleaner_id: null, cleaner_name: null };
  if (type === 'credit') {
    out.amount = pos(body.amount, 'Credit amount', 10_000);
    if (out.amount === null) throw fail(400, 'Credit: enter the dollar amount');
  } else if (type === 'comp_hours' || type === 'reclean') {
    out.hours = pos(body.hours, 'Hours', 24);
    if (out.hours === null) throw fail(400, `${typeLabel(type)}: enter the hours`);
  } else if (type === 'partial_refund') {
    out.amount = pos(body.amount, 'Refund amount', 100_000);
    out.pct = pos(body.pct, 'Refund %', 100);
    if (out.amount === null && out.pct === null) throw fail(400, 'Partial refund: enter a dollar amount or a % of the booking');
    if (out.amount === null && subtotal == null) throw fail(400, 'Partial refund by %: the booking subtotal is missing, so enter a dollar amount');
    if (out.amount === null) out.amount = r2((subtotal * out.pct) / 100);
    else if (subtotal > 0) out.pct = r2((out.amount / subtotal) * 100);
  } else if (type === 'full_refund') {
    out.amount = subtotal ?? null;
  }
  if (body.cleaner_id !== undefined && body.cleaner_id !== null && body.cleaner_id !== '') {
    const id = Number(body.cleaner_id);
    if (!Number.isInteger(id) || id <= 0) throw fail(400, 'Cleaner: not a valid id');
    out.cleaner_id = id;
    out.cleaner_name = body.cleaner_name ? String(body.cleaner_name).slice(0, 200) : null;
  }
  return out;
}

const burden = (s) => 1 + (Number(s.labour_burden_pct) || 0) / 100;

/**
 * What one resolution costs us, with its inputs (for the drill-down) and anything missing.
 * Reclean: hours x the reclean cleaner's wage. Comp hours: hours x the average wage (the actual
 * cleaner's once fulfilled). Labour lines carry the labour burden %. Credit and refunds: face value.
 */
export function resolutionCost(res, { settings, wageOf = () => null, subtotal = null }) {
  const s = settings || DEFAULT_CASE_SETTINGS;
  const b = burden(s);
  const hours = Number(res.hours) || 0;
  switch (res.type) {
    case 'apology':
      return { cost: 0, inputs: [], missing: [] };
    case 'credit':
      return { cost: r2(Number(res.amount)), inputs: [{ label: 'Credit (face value)', value: r2(Number(res.amount)) }], missing: [] };
    case 'partial_refund':
      return { cost: r2(Number(res.amount)), inputs: [{ label: 'Refund', value: r2(Number(res.amount)) }, ...(res.pct != null ? [{ label: '% of booking subtotal', value: Number(res.pct), unit: '%' }] : [])], missing: [] };
    case 'full_refund': {
      const amt = res.amount != null ? Number(res.amount) : subtotal;
      if (amt == null) return { cost: null, inputs: [], missing: ['booking subtotal (for the full refund)'] };
      return { cost: r2(amt), inputs: [{ label: 'Booking subtotal refunded', value: r2(amt) }], missing: [] };
    }
    case 'comp_hours': {
      const actual = res.status === 'fulfilled' && res.cleaner_id ? wageOf(res.cleaner_id) : null;
      const wage = actual ?? s.comp_hour_avg_wage;
      const inputs = [
        { label: 'Hours', value: hours, unit: 'h' },
        { label: actual != null ? `Wage of ${res.cleaner_name || 'the cleaner who did it'}` : 'Average cleaner wage (setting)', value: wage, unit: '/h' },
      ];
      if (b !== 1) inputs.push({ label: 'Labour burden', value: s.labour_burden_pct, unit: '%' });
      const missing = res.status === 'fulfilled' && res.cleaner_id && actual == null ? [`wage for ${res.cleaner_name || 'the cleaner who did it'} (the average is used)`] : [];
      return { cost: r2(hours * wage * b), inputs, missing, estimated: actual == null };
    }
    case 'reclean': {
      if (!res.cleaner_id) return { cost: null, inputs: [{ label: 'Hours', value: hours, unit: 'h' }], missing: ['the reclean cleaner'] };
      const wage = wageOf(res.cleaner_id);
      if (wage == null) return { cost: null, inputs: [{ label: 'Hours', value: hours, unit: 'h' }], missing: [`wage on file for ${res.cleaner_name || `cleaner #${res.cleaner_id}`}`] };
      const inputs = [{ label: 'Hours', value: hours, unit: 'h' }, { label: `Wage of ${res.cleaner_name || 'the reclean cleaner'}`, value: wage, unit: '/h' }];
      if (b !== 1) inputs.push({ label: 'Labour burden', value: s.labour_burden_pct, unit: '%' });
      return { cost: r2(hours * wage * b), inputs, missing: [] };
    }
    default:
      return { cost: null, inputs: [], missing: ['resolution type'] };
  }
}

/** The client-facing line for complimentary hours. Never called a reclean or a credit. */
export function compHoursWording(hours, rate) {
  const h = Number(hours);
  const hText = Number.isInteger(h) ? String(h) : String(r2(h));
  if (!(rate > 0)) return { text: `${hText}-hour complimentary cleaning on us.`, missing: 'one-time hourly rate (Case settings) for the "a $ value" part' };
  return { text: `${hText}-hour complimentary cleaning on us (a $${(h * rate).toFixed(2).replace(/\.00$/, '')} value).`, value: r2(h * rate), missing: null };
}

// ---------- 4. profit after resolution ----------

/** A Launch27 booking (GET /v1/staff/bookings/:id) -> what the profit panel needs. */
export function bookingFacts(b) {
  if (!b || b.id == null) return null;
  const sub = b.summary?.revenue;
  const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  return {
    id: Number(b.id),
    service_day: b.service_date ? torontoDayOf(b.service_date) : null,
    // Revenue: after discounts, before tax, without the tip; add-ons and extra time included.
    subtotal: num(sub),
    total: num(b.summary?.total),
    tax: num(b.summary?.tax?.tax_amount),
    tip: num(b.summary?.tip),
    services: (b.services || []).map((x) => x?.name).filter(Boolean),
    frequency: b.frequency?.name || null,
    teams: (b.teams || []).map((t) => ({
      id: Number(t.id),
      name: String(t.title || [t.first_name, t.last_name].filter(Boolean).join(' ') || `Cleaner #${t.id}`).replace(/^\s*(on\s*hold\s*)?(\s*\([^)]*\))*\s*/i, '').trim(),
      hours: num(t.hours),
      earned: num(t.earned),
      rate: num(t.share),
    })),
  };
}

/** Cleaner labour on the booking: each cleaner's payout, else hours x their rate on the booking. */
export function labourCost(booking, settings) {
  const s = settings || DEFAULT_CASE_SETTINGS;
  const lines = [];
  const missing = [];
  if (!booking) return { cost: null, lines, missing: ['linked Launch27 booking'] };
  if (!booking.teams.length) return { cost: null, lines, missing: ['cleaners on the booking'] };
  for (const t of booking.teams) {
    if (t.earned != null) lines.push({ label: `${t.name}: pay for the booking`, value: r2(t.earned), basis: 'payout', hours: t.hours, rate: t.rate });
    else if (t.hours > 0 && t.rate > 0) lines.push({ label: `${t.name}: ${t.hours} h × $${t.rate}/h`, value: r2(t.hours * t.rate), basis: 'hours x wage', hours: t.hours, rate: t.rate });
    else missing.push(`pay or wage for ${t.name}`);
  }
  if (missing.length) return { cost: null, lines, missing };
  const raw = lines.reduce((x, l) => x + l.value, 0);
  const b = burden(s);
  if (b !== 1) lines.push({ label: `Labour burden ${s.labour_burden_pct}%`, value: r2(raw * (b - 1)), basis: 'burden' });
  return { cost: r2(raw * b), lines, missing };
}

export function pillFor(e, settings) {
  const band = Number((settings || DEFAULT_CASE_SETTINGS).break_even_band) || 0;
  if (e == null) return 'incomplete';
  if (Math.abs(e) <= band) return 'break_even';
  return e > 0 ? 'profitable' : 'losing';
}

/**
 * The profit panel. basis 'actual' counts accepted and fulfilled resolutions; 'projected' also
 * counts offered ones, plus `extra` (what-if options). Numbers that depend on a missing input are null.
 */
export function profitPanel({ booking, resolutions = [], settings, wageOf = () => null, basis = 'actual', extra = [] }) {
  const s = settings || DEFAULT_CASE_SETTINGS;
  const missing = [];
  const A = booking?.subtotal ?? null;
  if (!booking) missing.push('linked Launch27 booking');
  else if (A == null) missing.push('booking subtotal');
  const lab = labourCost(booking, s);
  if (booking) missing.push(...lab.missing);
  const B = lab.cost;
  const C = A != null && B != null ? r2(A - B) : null;
  const counted = [...resolutions.filter((x) => COUNTED[basis].includes(x.status)), ...extra];
  const dLines = counted.map((x) => {
    const c = resolutionCost(x, { settings: s, wageOf, subtotal: A });
    return { id: x.id ?? null, type: x.type, label: typeLabel(x.type), status: x.status || 'what-if', value: c.cost, inputs: c.inputs, missing: c.missing, estimated: !!c.estimated };
  });
  for (const l of dLines) if (l.value == null) missing.push(...l.missing);
  const D = dLines.some((l) => l.value == null) ? null : r2(dLines.reduce((x, l) => x + l.value, 0));
  const E = C != null && D != null ? r2(C - D) : null;
  const pct = (x) => (x != null && A > 0 ? Math.round((x / A) * 1000) / 10 : null);
  const pill = missing.length ? 'incomplete' : pillFor(E, s);
  return {
    basis,
    label: basis === 'projected' ? 'Projected' : 'Actual',
    complete: missing.length === 0,
    missing: [...new Set(missing)],
    revenue: { value: A, inputs: booking ? [{ label: 'Booking subtotal (after discounts, before HST, no tip)', value: A }, ...(booking.total != null ? [{ label: 'Total paid, for reference', value: booking.total }] : []), ...(booking.tax != null ? [{ label: 'HST, not counted', value: booking.tax }] : []), ...(booking.tip ? [{ label: 'Tip, not counted', value: booking.tip }] : [])] : [] },
    labour: { value: B, inputs: lab.lines },
    gross: { value: C, margin_pct: pct(C) },
    resolution: { value: D, lines: dLines },
    after: { value: E, margin_pct: pct(E) },
    target_margin_pct: s.target_margin_pct,
    pill,
    summary: pill === 'losing' ? `We're −$${Math.abs(E).toFixed(2)} on this booking.` : pill === 'incomplete' ? `Incomplete: missing ${[...new Set(missing)].join(', ')}` : null,
  };
}

/** Why the Escalate prompt shows (never escalates by itself). */
export function escalationReasons({ resolutions = [], profit = null, complaintCount = 0, complaintType = null, settings, isManager = false }) {
  const s = settings || DEFAULT_CASE_SETTINGS;
  const out = [];
  const live = resolutions.filter((x) => x.status !== 'declined');
  if (!isManager) {
    if (live.some((x) => x.approval === 'pending')) out.push('A resolution outside the guarantee window needs the office manager’s approval');
    if (live.some((x) => x.type === 'partial_refund' || x.type === 'full_refund')) out.push('A refund is above an agent’s authority');
    const total = live.reduce((x, r) => x + (Number(r.cost) || 0), 0);
    if (/damage/i.test(complaintType || '') && total > s.damage_escalation_amount) out.push(`Damage resolution over $${s.damage_escalation_amount}`);
  }
  if (profit && profit.after.value != null && profit.after.value < 0) out.push('This resolution makes the booking lose money');
  if (complaintCount >= s.repeat_complaint_threshold) out.push(`Repeat complainer: ${complaintCount} complaints (threshold ${s.repeat_complaint_threshold})`);
  return out;
}

export const RESOLVED_STATUSES = ['Complaint Resolved | For Internal Investigation', 'Closed'];

// ---------- the service ----------

export function createCases({ db, config, now = () => Date.now(), tracker, reports = null, log = { warn() {} } }) {
  const enabled = !!config.trackerCases;
  const userName = (u) => u?.name || u?.email || null;

  async function getSettings(q = db) {
    const row = await one(q, 'SELECT data FROM complaint_case_settings WHERE id = 1');
    return normalizeCaseSettings(row?.data || {});
  }
  async function saveSettings(user, body) {
    const s = normalizeCaseSettings(body || {});
    await db.query('INSERT INTO complaint_case_settings (id, data, updated_by, updated_at) VALUES (1, $1::jsonb, $2, now()) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_by = EXCLUDED.updated_by, updated_at = now()', [JSON.stringify(s), user.id]);
    return s;
  }
  const isManager = (user, s) => user?.role === 'admin' || s.office_manager_user_ids.includes(Number(user?.id));

  async function event(q, recordId, user, kind, detail = {}) {
    await q.query('INSERT INTO complaint_case_events (record_id, actor_id, actor_name, kind, detail, at) VALUES ($1, $2, $3, $4, $5::jsonb, $6)', [recordId, user?.id ?? null, userName(user), kind, JSON.stringify(detail), new Date(now()).toISOString()]);
  }
  async function notify(q, userId, recordId, text) {
    await q.query("INSERT INTO notifications (user_id, kind, complaint_record_id, text) VALUES ($1, 'assigned', $2, $3)", [userId, recordId, text]);
  }

  const RECORD_SQL = `SELECT r.id, r.title, r.status, r.state, r.complaint_type, r.cleaner_id, r.cleaner_name, r.l27_booking_id, r.created_at,
      r.case_owner_user_id, r.complaint_received_at, r.service_date::text AS service_date, r.original_service_date::text AS original_service_date,
      r.window_na, r.window_na_reason, r.edited_at, COALESCE(o.name, o.email) AS case_owner
    FROM complaint_records r LEFT JOIN users o ON o.id = r.case_owner_user_id`;
  async function record(q, id) {
    const r = await one(q, `${RECORD_SQL} WHERE r.id = $1`, [id]);
    if (!r) throw fail(404, 'Complaint not found');
    return r;
  }
  const serviceOf = (r) => (r.service_date ? { day: r.service_date, source: 'booking' } : r.original_service_date ? { day: r.original_service_date, source: 'complaint' } : { day: null, source: null });
  const windowOf = (r, s) => windowFlag({ serviceDay: serviceOf(r).day, receivedAt: r.complaint_received_at || r.created_at, complaintType: r.complaint_type, windowNa: r.window_na, windowNaReason: r.window_na_reason, settings: s });

  // Who may work a case: its owner, or an office manager / admin.
  function canWork(user, r, s) {
    return Number(r.case_owner_user_id) === Number(user.id) || isManager(user, s);
  }
  function mustWork(user, r, s) {
    if (!r.case_owner_user_id) throw fail(409, 'Nobody owns this case yet. Take it first.');
    if (!canWork(user, r, s)) throw fail(403, `Only the case owner (${r.case_owner || 'someone else'}) or an office manager can do this`);
  }

  // Wages: the cleaner's pay rate on this booking, else the median of their pay per hour on
  // recent Launch27 visits (the reports' copy). No rate on file -> null (reported as missing).
  let rateCache = null;
  async function rateIndex() {
    if (!reports?.visitsSnapshot) return () => null;
    try {
      const snap = await reports.visitsSnapshot();
      if (!rateCache || rateCache.at !== snap.taken_at) rateCache = { at: snap.taken_at, rateOf: cleanerRateIndex(snap.visits || []) };
      return rateCache.rateOf;
    } catch {
      return () => null;
    }
  }
  async function wageFn(booking) {
    const rateOf = await rateIndex();
    return (cleanerId) => {
      const onBooking = booking?.teams.find((t) => t.id === Number(cleanerId));
      if (onBooking?.rate > 0) return onBooking.rate;
      return rateOf(Number(cleanerId)) ?? null;
    };
  }

  // The linked booking, read from Launch27 with the agent's own login (cached 5 minutes).
  const bookingCache = new Map();
  async function bookingFor(r, fetchBooking) {
    if (!r.l27_booking_id) return { booking: null, error: null };
    const hit = bookingCache.get(Number(r.l27_booking_id));
    if (hit && hit.at > now() - 5 * 60_000) return { booking: hit.booking, error: null };
    if (!fetchBooking) return { booking: null, error: 'Launch27 is not available right now' };
    try {
      const booking = bookingFacts(await fetchBooking(Number(r.l27_booking_id)));
      bookingCache.set(Number(r.l27_booking_id), { at: now(), booking });
      return { booking, error: null };
    } catch (err) {
      log.warn('complaint case: booking not read', { error: err.message });
      return { booking: null, error: `Booking #${r.l27_booking_id} could not be read from Launch27` };
    }
  }
  // The booking's day is the service date: stored on the case (and logged) when it is new or changed.
  async function syncServiceDate(r, booking) {
    if (!booking?.service_day || booking.service_day === r.service_date) return r;
    await db.tx(async (q) => {
      await q.query('UPDATE complaint_records SET service_date = $2 WHERE id = $1', [r.id, booking.service_day]);
      await event(q, r.id, null, 'service_date', { from: r.service_date, to: booking.service_day, booking_id: booking.id });
    });
    return { ...r, service_date: booking.service_day };
  }

  async function resolutionsOf(q, id) {
    return (await many(q, `SELECT x.*, x.amount::float8 AS amount, x.pct::float8 AS pct, x.hours::float8 AS hours, x.cost::float8 AS cost, x.booking_subtotal::float8 AS booking_subtotal,
                                  COALESCE(a.name, a.email) AS approved_by_name, COALESCE(c.name, c.email) AS created_by_name
                             FROM complaint_case_resolutions x LEFT JOIN users a ON a.id = x.approved_by LEFT JOIN users c ON c.id = x.created_by
                            WHERE x.record_id = $1 ORDER BY x.id`, [id])).map((x) => ({ ...x, id: Number(x.id), cleaner_id: x.cleaner_id ? Number(x.cleaner_id) : null }));
  }

  async function lastActivity(q, r) {
    const row = await one(q, `SELECT GREATEST($2::timestamptz, $3::timestamptz,
        (SELECT max(at) FROM complaint_case_events WHERE record_id = $1),
        (SELECT max(created_at) FROM complaint_record_comments WHERE record_id = $1)) AS at`, [r.id, r.created_at, r.edited_at]);
    return row?.at || r.created_at;
  }
  const isOpen = (r) => r.state !== 'done' && r.status !== 'Closed';

  /** Everything the case panel shows. `fetchBooking(id)` reads Launch27 with the agent's login. */
  async function panel(user, id, { fetchBooking = null } = {}) {
    const s = await getSettings();
    let r = await record(db, id);
    const { booking, error: bookingError } = await bookingFor(r, fetchBooking);
    r = await syncServiceDate(r, booking);
    const wageOf = await wageFn(booking);
    const resolutions = (await resolutionsOf(db, id)).map((x) => {
      const c = resolutionCost(x, { settings: s, wageOf, subtotal: booking?.subtotal ?? x.booking_subtotal });
      return { ...x, cost_now: c.cost, cost_inputs: c.inputs, cost_missing: c.missing, wording: x.type === 'comp_hours' ? compHoursWording(x.hours, s.one_time_hourly_rate) : null };
    });
    const actual = profitPanel({ booking, resolutions, settings: s, wageOf, basis: 'actual' });
    const projected = profitPanel({ booking, resolutions, settings: s, wageOf, basis: 'projected' });
    const profile = tracker?.customerProfile ? await tracker.customerProfile(id).catch(() => null) : null;
    const complaintCount = profile?.complaints?.total || 0;
    const manager = isManager(user, s);
    const win = windowOf(r, s);
    const contributors = await many(db, 'SELECT c.user_id, c.reason, c.added_at, COALESCE(u.name, u.email) AS name FROM complaint_case_contributors c LEFT JOIN users u ON u.id = c.user_id WHERE c.record_id = $1 ORDER BY c.added_at', [id]);
    const timeline = await many(db, 'SELECT id, actor_id, actor_name, kind, detail, at FROM complaint_case_events WHERE record_id = $1 ORDER BY at, id', [id]);
    const last = await lastActivity(db, r);
    const idle = businessDaysBetween(last, now());
    // Client roll-up: what resolutions have cost across all their complaints.
    const ids = (profile?.complaints?.list || []).map((c) => c.id);
    const spent = ids.length ? await one(db, "SELECT COALESCE(sum(cost), 0)::float8 AS cost FROM complaint_case_resolutions WHERE record_id = ANY($1::bigint[]) AND status IN ('accepted','fulfilled')", [ids]) : { cost: 0 };
    const ltv = profile?.value?.ltv ?? null;
    const projectedForPrompt = projected.after.value != null ? projected : actual;
    return {
      enabled: true,
      settings: { guarantee_window_days: s.guarantee_window_days, outside_window_tiers: s.outside_window_tiers, break_even_band: s.break_even_band, target_margin_pct: s.target_margin_pct, comp_hour_avg_wage: s.comp_hour_avg_wage, one_time_hourly_rate: s.one_time_hourly_rate, stale_business_days: s.stale_business_days, damage_escalation_amount: s.damage_escalation_amount },
      types: RESOLUTION_TYPES,
      override_types: OVERRIDE_TYPES,
      owner: r.case_owner_user_id ? { id: Number(r.case_owner_user_id), name: r.case_owner } : null,
      contributors: contributors.map((c) => ({ ...c, user_id: Number(c.user_id) })),
      me: { id: Number(user.id), is_owner: Number(r.case_owner_user_id) === Number(user.id), is_manager: manager, can_work: !!r.case_owner_user_id && canWork(user, r, s), can_take: !r.case_owner_user_id },
      office_managers: await many(db, 'SELECT id, COALESCE(name, email) AS name FROM users WHERE id = ANY($1::bigint[]) AND active ORDER BY 2', [s.office_manager_user_ids]),
      received_at: r.complaint_received_at || r.created_at,
      received_set: !!r.complaint_received_at,
      service: { ...serviceOf(r), booking_id: r.l27_booking_id ? Number(r.l27_booking_id) : null, booking_error: bookingError },
      window: win,
      window_na: { on: r.window_na, reason: r.window_na_reason },
      booking: booking ? { id: booking.id, subtotal: booking.subtotal, total: booking.total, services: booking.services, frequency: booking.frequency, cleaners: booking.teams.map((t) => ({ id: t.id, name: t.name })) } : null,
      resolutions,
      profit: { actual, projected, has_offered: resolutions.some((x) => x.status === 'offered') },
      escalation: isOpen(r) ? escalationReasons({ resolutions, profit: projectedForPrompt, complaintCount, complaintType: r.complaint_type, settings: s, isManager: manager }) : [],
      stale: { last_activity: last, business_days: idle, stale: isOpen(r) && idle >= s.stale_business_days, after: s.stale_business_days },
      pending_approval: resolutions.some((x) => x.status !== 'declined' && (x.approval === 'pending' || x.approval === 'rejected')),
      client: { complaints: complaintCount, ltv, resolution_cost: r2(spent.cost), ltv_net: ltv != null ? r2(ltv - spent.cost) : null },
      timeline,
    };
  }

  // ----- ownership -----
  async function take(user, id) {
    return db.tx(async (q) => {
      const r = await record(q, id);
      if (r.case_owner_user_id) throw fail(409, `${r.case_owner || 'Someone'} already owns this case`);
      await q.query('UPDATE complaint_records SET case_owner_user_id = $2 WHERE id = $1 AND case_owner_user_id IS NULL', [id, user.id]);
      await event(q, id, user, 'owner.taken', { to: Number(user.id), to_name: userName(user) });
      return { owner: Number(user.id) };
    });
  }
  async function escalate(user, id, { reason, to_user_id } = {}) {
    const why = String(reason || '').trim();
    if (why.length < 3) throw fail(400, 'Say why you are escalating');
    const s = await getSettings();
    if (!s.office_manager_user_ids.length) throw fail(409, 'No office manager is set in Case settings');
    const to = to_user_id ? Number(to_user_id) : s.office_manager_user_ids[0];
    if (!s.office_manager_user_ids.includes(to)) throw fail(400, 'Escalate to an office manager');
    return db.tx(async (q) => {
      const r = await record(q, id);
      if (Number(r.case_owner_user_id) !== Number(user.id)) throw fail(403, 'Only the case owner can escalate');
      if (to === Number(user.id)) throw fail(400, 'You are the office manager already');
      const target = await one(q, 'SELECT id, COALESCE(name, email) AS name FROM users WHERE id = $1 AND active', [to]);
      if (!target) throw fail(400, 'That office manager has no active login');
      await q.query('UPDATE complaint_records SET case_owner_user_id = $2 WHERE id = $1', [id, to]);
      await q.query('INSERT INTO complaint_case_contributors (record_id, user_id, reason, added_by) VALUES ($1, $2, $3, $2) ON CONFLICT (record_id, user_id) DO NOTHING', [id, user.id, 'Escalated the case']);
      await event(q, id, user, 'escalated', { from: Number(user.id), from_name: userName(user), to, to_name: target.name, reason: why });
      await notify(q, to, id, `${userName(user)} escalated a complaint to you: ${why.slice(0, 120)}`);
      return { owner: to };
    });
  }
  async function reassign(user, id, { reason, to_user_id } = {}) {
    const s = await getSettings();
    if (!isManager(user, s)) throw fail(403, 'Only an office manager or an admin can reassign a case');
    const why = String(reason || '').trim();
    if (why.length < 3) throw fail(400, 'Say why you are reassigning');
    const to = Number(to_user_id);
    if (!Number.isInteger(to) || to <= 0) throw fail(400, 'Pick who takes the case');
    if (s.agent_user_ids.length && !s.agent_user_ids.includes(to) && !s.office_manager_user_ids.includes(to)) throw fail(400, 'That person is not a complaint agent (Case settings)');
    return db.tx(async (q) => {
      const r = await record(q, id);
      const target = await one(q, 'SELECT id, COALESCE(name, email) AS name FROM users WHERE id = $1 AND active', [to]);
      if (!target) throw fail(400, 'That person has no active login');
      if (Number(r.case_owner_user_id) === to) throw fail(400, `${target.name} already owns this case`);
      await q.query('UPDATE complaint_records SET case_owner_user_id = $2 WHERE id = $1', [id, to]);
      await event(q, id, user, 'reassigned', { from: r.case_owner_user_id ? Number(r.case_owner_user_id) : null, from_name: r.case_owner, to, to_name: target.name, reason: why });
      if (to !== Number(user.id)) await notify(q, to, id, `${userName(user)} gave you a complaint case`);
      return { owner: to };
    });
  }

  // ----- window -----
  async function setWindow(user, id, body = {}) {
    const s = await getSettings();
    return db.tx(async (q) => {
      const r = await record(q, id);
      mustWork(user, r, s);
      if (body.complaint_received_at !== undefined) {
        const t = body.complaint_received_at === null || body.complaint_received_at === '' ? null : Date.parse(body.complaint_received_at);
        if (t !== null && !Number.isFinite(t)) throw fail(400, 'Complaint received: use a date and time');
        if (t !== null && t > now() + 60_000) throw fail(400, 'Complaint received can’t be in the future');
        const svc = serviceOf(r).day;
        if (t !== null && svc && torontoDayOf(t) < svc) throw fail(400, 'Complaint received can’t be before the service date');
        const value = t === null ? null : new Date(t).toISOString();
        await q.query('UPDATE complaint_records SET complaint_received_at = $2 WHERE id = $1', [id, value]);
        await event(q, id, user, 'received_at', { from: r.complaint_received_at, to: value });
      }
      if (body.window_na !== undefined) {
        const on = body.window_na === true;
        const why = String(body.window_na_reason || '').trim().slice(0, 500);
        if (on && why.length < 3) throw fail(400, 'Window N/A needs a reason');
        await q.query('UPDATE complaint_records SET window_na = $2, window_na_reason = $3 WHERE id = $1', [id, on, on ? why : null]);
        await event(q, id, user, 'window_na', { on, reason: on ? why : null });
      }
      return { ok: true };
    });
  }

  // ----- resolutions -----
  async function context(user, id, fetchBooking) {
    const s = await getSettings();
    const r = await record(db, id);
    const { booking } = await bookingFor(r, fetchBooking);
    return { s, r: await syncServiceDate(r, booking), booking, wageOf: await wageFn(booking) };
  }
  const needsOverride = (type, win) => win.status === 'outside' && OVERRIDE_TYPES.includes(type);

  async function addResolution(user, id, body = {}, { fetchBooking = null } = {}) {
    const { s, r, booking, wageOf } = await context(user, id, fetchBooking);
    mustWork(user, r, s);
    if (!isOpen(r)) throw fail(409, 'This case is closed');
    const res = cleanResolution(body, { subtotal: booking?.subtotal ?? null });
    const win = windowOf(r, s);
    const override = needsOverride(res.type, win);
    const justification = String(body.justification || '').trim().slice(0, 2000);
    if (override && justification.length < 10) throw fail(400, `Outside the guarantee window (${win.days} days after the service): a ${typeLabel(res.type).toLowerCase()} needs a justification (at least a sentence) and the office manager’s approval`);
    const c = resolutionCost({ ...res, status: 'offered' }, { settings: s, wageOf, subtotal: booking?.subtotal ?? null });
    return db.tx(async (q) => {
      const row = await one(q, `INSERT INTO complaint_case_resolutions (record_id, type, amount, pct, hours, cleaner_id, cleaner_name, booking_subtotal, cost, cost_missing, outside_window, justification, approval, created_by)
                                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [id, res.type, res.amount, res.pct, res.hours, res.cleaner_id, res.cleaner_name, booking?.subtotal ?? null, c.cost, c.missing.join('; ') || null, win.status === 'outside', justification || null, override ? 'pending' : null, user.id]);
      const detail = { resolution_id: Number(row.id), type: res.type, amount: res.amount, pct: res.pct, hours: res.hours, cleaner: res.cleaner_name, cost: c.cost };
      await event(q, id, user, 'resolution.offered', detail);
      if (override) {
        await event(q, id, user, 'override', { ...detail, days: win.days, window_days: win.window_days, justification });
        await event(q, id, user, 'approval.requested', { resolution_id: Number(row.id) });
        for (const m of s.office_manager_user_ids) if (m !== Number(user.id)) await notify(q, m, id, `${userName(user)} needs your approval: ${typeLabel(res.type).toLowerCase()} outside the guarantee window`);
      }
      return { id: Number(row.id), approval: override ? 'pending' : null };
    });
  }

  async function resolutionRow(q, rid) {
    const x = await one(q, 'SELECT x.*, x.amount::float8 AS amount, x.pct::float8 AS pct, x.hours::float8 AS hours, x.booking_subtotal::float8 AS booking_subtotal FROM complaint_case_resolutions x WHERE x.id = $1', [rid]);
    if (!x) throw fail(404, 'Resolution not found');
    return x;
  }

  async function setResolution(user, rid, body = {}, { fetchBooking = null } = {}) {
    const s = await getSettings();
    const x0 = await resolutionRow(db, rid);
    const { r, booking, wageOf } = await context(user, Number(x0.record_id), fetchBooking);
    mustWork(user, r, s);
    const status = String(body.status || x0.status);
    if (status !== x0.status && !STATUS_FLOW[x0.status]?.includes(status)) throw fail(400, `A resolution that is ${x0.status} can’t become ${status}`);
    if ((status === 'accepted' || status === 'fulfilled') && x0.approval && x0.approval !== 'approved') throw fail(409, x0.approval === 'rejected' ? 'The office manager turned this resolution down' : 'Waiting for the office manager’s approval');
    const next = { ...x0, status };
    if (body.cleaner_id !== undefined) {
      const id = body.cleaner_id === null || body.cleaner_id === '' ? null : Number(body.cleaner_id);
      if (id !== null && (!Number.isInteger(id) || id <= 0)) throw fail(400, 'Cleaner: not a valid id');
      next.cleaner_id = id;
      next.cleaner_name = id ? String(body.cleaner_name || '').slice(0, 200) || null : null;
    }
    const c = resolutionCost({ ...next, cleaner_id: next.cleaner_id ? Number(next.cleaner_id) : null }, { settings: s, wageOf, subtotal: booking?.subtotal ?? x0.booking_subtotal });
    return db.tx(async (q) => {
      await q.query('UPDATE complaint_case_resolutions SET status = $2, cleaner_id = $3, cleaner_name = $4, cost = $5, cost_missing = $6, updated_at = now() WHERE id = $1', [rid, status, next.cleaner_id, next.cleaner_name, c.cost, c.missing.join('; ') || null]);
      if (status !== x0.status) await event(q, Number(x0.record_id), user, `resolution.${status}`, { resolution_id: Number(rid), type: x0.type, cost: c.cost });
      else if (body.cleaner_id !== undefined) await event(q, Number(x0.record_id), user, 'resolution.cleaner', { resolution_id: Number(rid), cleaner: next.cleaner_name, cost: c.cost });
      return { id: Number(rid), status, cost: c.cost };
    });
  }

  async function approve(user, rid, { decision, note } = {}) {
    const s = await getSettings();
    if (!isManager(user, s)) throw fail(403, 'Only an office manager can approve this');
    if (!['approve', 'reject'].includes(decision)) throw fail(400, 'Approve or reject');
    return db.tx(async (q) => {
      const x = await resolutionRow(q, rid);
      if (x.approval !== 'pending') throw fail(409, 'This resolution is not waiting for approval');
      const value = decision === 'approve' ? 'approved' : 'rejected';
      await q.query('UPDATE complaint_case_resolutions SET approval = $2, approved_by = $3, approved_at = now(), approval_note = $4, updated_at = now() WHERE id = $1', [rid, value, user.id, String(note || '').trim().slice(0, 1000) || null]);
      await event(q, Number(x.record_id), user, `approval.${value}`, { resolution_id: Number(rid), type: x.type, note: String(note || '').trim() || null });
      const r = await one(q, 'SELECT case_owner_user_id FROM complaint_records WHERE id = $1', [x.record_id]);
      if (r?.case_owner_user_id && Number(r.case_owner_user_id) !== Number(user.id)) await notify(q, r.case_owner_user_id, x.record_id, `${userName(user)} ${value} the ${typeLabel(x.type).toLowerCase()}`);
      return { id: Number(rid), approval: value };
    });
  }

  /** Side-by-side options: each one's cost and the booking's projected profit with it. Saves nothing. */
  async function whatIf(user, id, options = [], { fetchBooking = null } = {}) {
    const { s, r, booking, wageOf } = await context(user, id, fetchBooking);
    const list = (Array.isArray(options) ? options : []).slice(0, 4);
    const resolutions = (await resolutionsOf(db, id)).map((x) => ({ ...x, cleaner_id: x.cleaner_id ? Number(x.cleaner_id) : null }));
    const win = windowOf(r, s);
    const manager = isManager(user, s);
    return {
      window: win,
      options: list.map((o) => {
        let res;
        try {
          res = cleanResolution(o, { subtotal: booking?.subtotal ?? null });
        } catch (err) {
          return { error: err.message, input: o };
        }
        const profit = profitPanel({ booking, resolutions, settings: s, wageOf, basis: 'projected', extra: [{ ...res, status: 'what-if' }] });
        const override = needsOverride(res.type, win);
        return {
          option: res,
          label: typeLabel(res.type),
          cost: resolutionCost(res, { settings: s, wageOf, subtotal: booking?.subtotal ?? null }),
          profit,
          needs_justification: override,
          needs_approval: override,
          escalate: !manager && (override || res.type.endsWith('refund')) ? true : profit.after.value != null && profit.after.value < 0,
          wording: res.type === 'comp_hours' ? compHoursWording(res.hours, s.one_time_hourly_rate) : null,
        };
      }),
    };
  }

  // ----- hooks from the tracker's own field changes -----
  // A case waiting on (or refused) an approval can't move to Resolved or Closed, or be marked done.
  async function guardPatch(q, user, id, before, values) {
    const resolving = (values.status && RESOLVED_STATUSES.includes(values.status) && !RESOLVED_STATUSES.includes(before.status)) || (values.state === 'done' && before.state !== 'done');
    if (!resolving) return;
    const held = await many(q, "SELECT type, approval FROM complaint_case_resolutions WHERE record_id = $1 AND status <> 'declined' AND approval IN ('pending','rejected')", [id]);
    if (held.length) throw fail(409, `Complaint #${id} can’t be resolved yet: ${held.map((h) => `${typeLabel(h.type).toLowerCase()} ${h.approval === 'pending' ? 'is waiting for the office manager’s approval' : 'was turned down; decline it first'}`).join('; ')}`);
  }
  async function afterPatch(q, user, id, before, values) {
    if (values.status !== undefined && values.status !== before.status) await event(q, id, user, 'status', { from: before.status, to: values.status });
    if (values.state !== undefined && values.state !== before.state) await event(q, id, user, 'state', { from: before.state, to: values.state });
  }
  async function afterCreate(q, user, id) {
    await event(q, id, user, 'created', { owner: Number(user.id), owner_name: userName(user) });
  }

  // ----- lists and the dashboard -----
  async function decorate(rows) {
    if (!rows.length) return rows;
    const s = await getSettings();
    return rows.map((r) => ({ ...r, window: windowOf(r, s) }));
  }

  async function openCases(user, { mine = false } = {}) {
    const s = await getSettings();
    if (!mine && !isManager(user, s)) throw fail(403, 'Only an office manager or an admin sees every open case');
    const rows = await many(db, `${RECORD_SQL} WHERE r.state <> 'done' AND COALESCE(r.status, '') <> 'Closed' ${mine ? 'AND r.case_owner_user_id = $1' : ''} ORDER BY r.created_at`, mine ? [user.id] : []);
    const ids = rows.map((r) => Number(r.id));
    const acts = ids.length ? await many(db, `SELECT r.id, GREATEST(r.created_at, r.edited_at, (SELECT max(at) FROM complaint_case_events e WHERE e.record_id = r.id), (SELECT max(created_at) FROM complaint_record_comments c WHERE c.record_id = r.id)) AS at FROM complaint_records r WHERE r.id = ANY($1::bigint[])`, [ids]) : [];
    const lastOf = new Map(acts.map((a) => [Number(a.id), a.at]));
    const pending = ids.length ? new Set((await many(db, "SELECT DISTINCT record_id FROM complaint_case_resolutions WHERE record_id = ANY($1::bigint[]) AND approval = 'pending' AND status <> 'declined'", [ids])).map((x) => Number(x.record_id))) : new Set();
    const cases = rows.map((r) => {
      const last = lastOf.get(Number(r.id)) || r.created_at;
      const idle = businessDaysBetween(last, now());
      return {
        id: Number(r.id), title: r.title, status: r.status || 'No status', owner: r.case_owner, owner_id: r.case_owner_user_id ? Number(r.case_owner_user_id) : null,
        days_open: Math.max(0, Math.floor((now() - Date.parse(r.created_at)) / DAY_MS)),
        window: windowOf(r, s), stale: idle >= s.stale_business_days, idle_business_days: idle, pending_approval: pending.has(Number(r.id)),
      };
    });
    const groups = [];
    for (const c of cases) {
      let g = groups.find((x) => x.status === c.status);
      if (!g) groups.push((g = { status: c.status, cases: [] }));
      g.cases.push(c);
    }
    return { cases, groups, stale_after: s.stale_business_days };
  }

  async function dashboard(user, { from = null, to = null } = {}) {
    const s = await getSettings();
    const day = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const end = day(to) || torontoDayOf(now());
    const start = day(from) || new Date(Date.parse(`${end}T12:00:00Z`) - 89 * DAY_MS).toISOString().slice(0, 10);
    const rows = await many(db, `${RECORD_SQL} WHERE (COALESCE(r.complaint_received_at, r.created_at) AT TIME ZONE '${TZ}')::date BETWEEN $1::date AND $2::date`, [start, end]);
    const byId = new Map(rows.map((r) => [Number(r.id), { ...r, window: windowOf(r, s) }]));
    const res = byId.size ? await many(db, "SELECT x.record_id, x.type, x.status, x.cost::float8 AS cost, x.updated_at FROM complaint_case_resolutions x WHERE x.record_id = ANY($1::bigint[]) AND x.status IN ('accepted','fulfilled')", [[...byId.keys()]]) : [];
    const add = (m, k, v) => m.set(k, r2((m.get(k) || 0) + v));
    const byMonth = new Map();
    const byType = new Map();
    const byCleaner = new Map();
    const byWindow = new Map();
    let total = 0;
    let unknownCost = 0;
    for (const x of res) {
      if (x.cost == null) {
        unknownCost++;
        continue;
      }
      const r = byId.get(Number(x.record_id));
      total += x.cost;
      add(byMonth, torontoDayOf(r.complaint_received_at || r.created_at).slice(0, 7), x.cost);
      add(byType, typeLabel(x.type), x.cost);
      add(byCleaner, r.cleaner_name || 'No cleaner', x.cost);
      add(byWindow, r.window.status, x.cost);
    }
    const sorted = (m) => [...m].map(([key, cost]) => ({ key, cost })).sort((a, b) => b.cost - a.cost);
    const all = [...byId.values()];
    return {
      from: start, to: end,
      cases: all.length,
      outside_window: all.filter((r) => r.window.status === 'outside').length,
      outside_window_open: all.filter((r) => r.window.status === 'outside' && isOpen(r)).length,
      within_window: all.filter((r) => r.window.status === 'within').length,
      resolution_cost: r2(total),
      cost_unknown: unknownCost,
      by_month: [...byMonth].map(([key, cost]) => ({ key, cost })).sort((a, b) => a.key.localeCompare(b.key)),
      by_type: sorted(byType),
      by_cleaner: sorted(byCleaner),
      by_window: sorted(byWindow),
    };
  }

  return { enabled, getSettings, saveSettings, isManager, panel, take, escalate, reassign, setWindow, addResolution, setResolution, approve, whatIf, guardPatch, afterPatch, afterCreate, decorate, openCases, dashboard };
}
