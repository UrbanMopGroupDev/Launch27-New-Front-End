// Complaint Case v2 (docs/complaint-case.md): the tracker's complaint as a case that says where
// it stands, what is missing and what the fix costs. On with COMPLAINT_CASE_V2 (dev and QA by
// default, production when Derek says). Everything here is the case's own; the tracker's
// records, views and comments are used as they are.
import { many, one, json } from '../db/index.js';
import { audit, reply as inboxReply, readNoteImages } from '../inbox/service.js';
import { guardConnectors, sendableIdentities } from '../inbox/channels.js';
import { createSyncBearer } from '../inbox/lookup.js';
import { UM } from '../inbox/seed.js';
import { normalizeSettings } from '../complaints/settings.js';
import { classifyRules } from '../complaints/taxonomy.js';
import { redact } from '../complaints/redact.js';
import { businessCalendar, torontoDay, DAY_MS } from './business-days.js';
import { RESOLUTION_OPTIONS, marginImpact, needsManager, priceResolution } from './margin.js';

const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const cents = (n) => Math.round((Number(n) || 0) * 100) / 100;
const money = (n) => `$${cents(n).toFixed(2).replace(/\.00$/, '')}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';

// The case's statuses: how each is stored (Kustomer's spelling, so the old views keep working),
// what the bar calls it, its colour, and what the resolution clock does in it.
export const CASE_STATUSES = [
  { key: 'for_review', status: 'For Review', label: 'For Review', color: 'green', clock: 'run' },
  { key: 'awaiting_client', status: 'Awaiting client response', label: 'Awaiting Client Response', color: 'yellow', clock: 'pause' },
  { key: 'reclean_to_schedule', status: 'To schedule a reclean', label: 'Reclean To Schedule', color: 'blue', clock: 'run' },
  { key: 'reclean_scheduled', status: 'Reclean scheduled', label: 'Reclean Scheduled', color: 'darkblue', clock: 'stop' },
  { key: 'for_refund', status: 'For refund', label: 'For Refund', color: 'orange', clock: 'run' },
  { key: 'resolved', status: 'Resolved', label: 'Resolved', color: 'grey', clock: 'stop' },
  { key: 'closed', status: 'Closed', label: 'Closed', color: 'darkgrey', clock: 'stop' },
];
// Kustomer's two statuses the case has no bar for: damage is a flag now, and "resolved, for
// internal investigation" is Resolved.
const LEGACY = { 'damaged item for repair/reimbursement in process': 'for_review', 'complaint resolved | for internal investigation': 'resolved' };
const LEGACY_DAMAGE = 'damaged item for repair/reimbursement in process';
const BY_KEY = new Map(CASE_STATUSES.map((s) => [s.key, s]));
const BY_STATUS = new Map(CASE_STATUSES.map((s) => [s.status.toLowerCase(), s]));
export const statusOf = (status) => {
  const k = String(status || '').toLowerCase();
  return BY_STATUS.get(k) || BY_KEY.get(LEGACY[k]) || BY_KEY.get('for_review');
};
export const AUTO_CLOSED = 'Auto-closed: no response';
const MANAGER_ROLES = ['office_manager', 'gm', 'owner'];

// What the tracker's own picklists call each fix, so the old reports keep reading them.
const FINAL_CATEGORY = { credit: 'Discount on next appointment', comp_hours: 'Complimentary Clean', reclean: 'Reclean', apology: 'No Action Required', refund: 'Partial Refund' };
const SERVICE_TYPES = [
  [/deep/i, 'Deep Cleaning'], [/move/i, 'Move In/Out'], [/hourly/i, 'Hourly Cleaning'], [/homemaking/i, 'Homemaking'], [/prepaid/i, 'Prepaid Package'],
  [/airbnb/i, 'Airbnb Cleaning'], [/commercial/i, 'Commercial Cleaning'], [/carpet/i, 'Carpet Cleaning'], [/regular|standard|recurring/i, 'Regular Cleaning'],
];

// "Looks like a complaint": words that ask for a fix or say the clean fell short. The playbook's
// category rules (taxonomy.js) say what kind; these catch the plain asks they miss.
const ASK_RE = /\b(refund|money back|re-?clean|come back|redo|do it again|send (someone|somebody) back|compensat|complain(t|ing)?|not (happy|satisfied|impressed|acceptable)|unhappy|unsatisfied|dissatisfied|disappointed|unacceptable|poor (job|clean|service|quality)|terrible|awful|(1|one)[- ]star)\b/i;
const NOT_DONE_RE = /\b(wasn'?t|weren'?t|isn'?t|aren'?t|hasn'?t|haven'?t|not|never|barely|hardly)\s+(been\s+)?((properly|really|even|actually|fully)\s+)?(clean|cleaned|done|touched|vacuumed|mopped|wiped|dusted|scrubbed|finished)\b/i;
const LATE_RE = /\b(cleaner|she|he|they|team|nobody|no one|no-one)\b[^.!?\n]{0,60}\b(late|no.?show|didn'?t (show|come|arrive)|never (showed|came|arrived))\b/i;
const STRONG = ['quality_missed', 'quality_rushed', 'damage', 'missing_item', 'conduct_safety'];
/** Complaint signals in a client's message, by the rules: null, or { category, tone, words }. Pure. */
export function complaintSignals(text) {
  const t = String(text || '').slice(0, 20_000);
  if (t.trim().length < 12) return null;
  const r = classifyRules(t);
  const words = [ASK_RE, NOT_DONE_RE, LATE_RE].map((re) => t.match(re)?.[0]).filter(Boolean).map((w) => w.toLowerCase());
  const strong = STRONG.includes(r.category);
  // A booking or billing word alone ("can I reschedule?") is not a complaint: it needs an ask, or an upset tone.
  if (!words.length && !(strong && (r.tone !== 'mild' || r.areas.length)) && !(r.category !== 'other' && r.tone !== 'mild')) return null;
  return { category: r.category, tone: r.tone, areas: r.areas, words: [...new Set(words)].slice(0, 5) };
}

export function createCase({ db, config, fetchImpl = fetch, log = { info() {}, warn() {}, error() {} }, now = () => Date.now(), reports = null, connectors: given = {}, classifier = null, cleanerTitle = (t) => t?.title || '', frequencyOf = () => null, applyPatch = null }) {
  const on = !!config.complaintCaseV2;
  const connectors = guardConnectors(given, config.notificationsMode || 'sandbox');
  const syncBearer = createSyncBearer({ config, fetchImpl });
  const today = () => torontoDay(now());

  // ---------- settings ----------
  async function fullSettings(q = db) {
    const row = await one(q, 'SELECT data FROM complaint_settings WHERE id = 1').catch(() => null);
    return normalizeSettings(row?.data || {});
  }
  /** The case's numbers, with the two the playbook's settings already hold. */
  async function settings(q = db) {
    const s = await fullSettings(q);
    return { ...s.case, reclean_hours: s.costs.reclean_default_hours, wage_default: s.costs.cleaner_hourly_default, roles: s.roles };
  }
  async function saveSettings(user, patch = {}) {
    const s = await fullSettings();
    const { reclean_hours: hours, wage_default: wage, ...rest } = patch || {};
    const next = normalizeSettings({ ...s, case: { ...s.case, ...rest, emails: { ...s.case.emails, ...(rest.emails || {}) } }, costs: { ...s.costs, ...(hours != null ? { reclean_default_hours: hours } : {}), ...(wage != null ? { cleaner_hourly_default: wage } : {}) } });
    await db.query('INSERT INTO complaint_settings (id, data, updated_by, updated_at) VALUES (1, $1::jsonb, $2, now()) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_by = EXCLUDED.updated_by, updated_at = now()', [json(next), user.id]);
    await audit(db, user.id, 'complaint.case_settings', 'complaint_settings', 1, { keys: Object.keys(rest) });
    return settings();
  }
  async function calendar(q = db) {
    const rows = await many(q, 'SELECT day::text AS day FROM holidays').catch(() => []);
    return businessCalendar(rows.map((r) => r.day));
  }
  /** The moment N business days after `at`. */
  const dueFrom = async (at, days) => (await calendar()).add(at, days * DAY_MS);
  const isManager = (user, s) => user?.role === 'admin' || MANAGER_ROLES.includes(s.roles?.[String(user?.email || '').toLowerCase()]);
  async function managers(q, s) {
    const emails = Object.entries(s.roles || {}).filter(([, role]) => MANAGER_ROLES.includes(role)).map(([email]) => email);
    const rows = emails.length ? await many(q, 'SELECT id, name, email FROM users WHERE active AND lower(email) = ANY($1)', [emails]) : [];
    return rows.length ? rows : many(q, "SELECT id, name, email FROM users WHERE active AND role = 'admin'");
  }
  const bell = (q, userId, recordId, text) => (userId ? q.query("INSERT INTO notifications (user_id, kind, complaint_record_id, text) VALUES ($1, 'complaint', $2, $3)", [userId, recordId, text]) : null);
  const ownerOf = (r) => num(r.case_opened_by_user_id) || num(r.created_by);

  // ---------- the booking ----------
  async function l27Get(bearer, path, params = {}) {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '')).toString();
    const res = await fetchImpl(`${config.l27BaseUrl}${path}${qs ? `?${qs}` : ''}`, { headers: { authorization: `Bearer ${bearer}`, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw fail(res.status === 404 ? 404 : 502, res.status === 404 ? 'Launch27 has no booking with that number' : `Launch27 did not answer (${res.status}). Try again in a moment.`);
    return res.json();
  }
  // Cleaner pay is only returned to some Launch27 logins, so the background login reads it when
  // there is one; otherwise the person's own.
  const bearerFor = async (userBearer) => (await syncBearer().catch(() => null)) || userBearer || null;
  const serviceName = (b) => (b.services || []).map((s) => s.name).filter(Boolean).join(' + ') || null;
  const bookingRow = (b) => ({
    id: Number(b.id),
    date: b.service_date ? torontoDay(Date.parse(b.service_date)) : null,
    cleaners: (b.teams || []).map((t) => cleanerTitle(t)).filter(Boolean),
    service: serviceName(b),
    frequency: b.frequency?.name || null,
    revenue: num(b.summary?.revenue ?? b.summary?.tax?.before_tax),
    address: b.address?.full_address || [b.address?.street, b.address?.city].filter(Boolean).join(', ') || null,
    completed: !!b.completed,
  });

  /** The client's last 5 completed bookings, newest first; or one booking looked up by number. */
  async function bookings({ contactId = null, l27CustomerId = null, conversationId = null, bookingId = null } = {}, userBearer = null) {
    const bearer = await bearerFor(userBearer);
    if (!bearer) throw fail(503, 'Launch27 is not available right now');
    if (bookingId) return { customer_id: null, rows: [bookingRow(await l27Get(bearer, `/v1/staff/bookings/${Number(bookingId)}`))] };
    let cid = num(l27CustomerId);
    let linked = null;
    if (!cid && conversationId) {
      const c = await one(db, 'SELECT c.l27_booking_id, co.l27_customer_id FROM conversations c LEFT JOIN contacts co ON co.id = c.contact_id WHERE c.id = $1', [conversationId]);
      cid = num(c?.l27_customer_id);
      linked = num(c?.l27_booking_id);
    }
    if (!cid && contactId) cid = num((await one(db, 'SELECT l27_customer_id FROM contacts WHERE id = $1', [contactId]))?.l27_customer_id);
    if (!cid) return { customer_id: null, rows: [], linked_booking_id: linked };
    const list = await l27Get(bearer, '/v1/staff/bookings', { customers: cid, options: 'completed,exclude_forecasted', sort: 'desc', limit: 5 });
    return { customer_id: cid, rows: (Array.isArray(list) ? list : []).slice(0, 5).map(bookingRow), linked_booking_id: linked };
  }

  // What the client has spent with us, before tax: every completed booking Launch27 has.
  async function lifetimeValue(bearer, customerId) {
    let total = 0;
    for (let offset = 0; offset < 2000; offset += 100) {
      const page = await l27Get(bearer, '/v1/staff/bookings', { customers: customerId, options: 'completed,exclude_forecasted', limit: 100, offset });
      if (!Array.isArray(page)) break;
      for (const b of page) total += num(b.summary?.revenue ?? b.summary?.tax?.before_tax) || 0;
      if (page.length < 100) break;
    }
    return cents(total);
  }

  /**
   * Everything the case takes from its booking: the fields it fills, and the figures the margin
   * panel works with, kept as they were when the booking was linked.
   */
  async function readBooking(bookingId, userBearer = null) {
    const bearer = await bearerFor(userBearer);
    if (!bearer) throw fail(503, 'Launch27 is not available right now, so the booking could not be read. Try again in a moment.');
    const s = await settings();
    const b = await l27Get(bearer, `/v1/staff/bookings/${Number(bookingId)}`);
    const row = bookingRow(b);
    const teams = (b.teams || []).map((t) => ({ id: num(t.id), name: cleanerTitle(t), hours: num(t.hours), rate: num(t.share), earned: num(t.earned) }));
    // Labour: what Launch27 says each cleaner earned on this booking; the nightly copy when this
    // login isn't shown pay; hours x rate when neither has it.
    let labour = null;
    let labourFrom = null;
    if (teams.length && teams.every((t) => t.earned != null)) {
      labour = teams.reduce((n, t) => n + t.earned, 0);
      labourFrom = 'launch27';
    } else {
      const snap = reports?.visitsSnapshot ? await reports.visitsSnapshot().catch(() => null) : null;
      const visit = snap?.byCustomer ? (snap.byCustomer.get(Number(b.user?.id)) || snap.byCustomer.get(String(b.user?.id)) || []).find((v) => Number(v.id) === Number(b.id)) : null;
      if (visit?.teams?.length && visit.teams.every((t) => num(t.earned) != null)) {
        labour = visit.teams.reduce((n, t) => n + Number(t.earned), 0);
        labourFrom = 'launch27';
        for (const t of teams) t.rate ??= num(visit.teams.find((v) => Number(v.id) === t.id)?.rate);
      }
    }
    const hourly = (rate) => rate != null && rate >= 12 && rate <= 80; // a share of the price is not an hourly wage
    const rates = teams.map((t) => t.rate).filter(hourly);
    const wage = rates.length ? cents(rates.reduce((a, c) => a + c, 0) / rates.length) : s.wage_default;
    if (labour == null) {
      const hoursEach = (num(b.duration) || 0) / 60;
      labour = teams.length ? teams.reduce((n, t) => n + (t.hours ?? hoursEach) * (hourly(t.rate) ? t.rate : s.wage_default), 0) : hoursEach * s.wage_default;
      labourFrom = 'estimate';
    }
    // The one-time hourly rate: this booking's own when it is an hourly service, else the setting.
    const h = (b.services || []).find((x) => x.hourly && num(x.price) > 0 && /hourly/i.test(x.name || ''));
    const customerId = num(b.user?.id);
    const ltv = customerId ? await lifetimeValue(bearer, customerId).catch(() => null) : null;
    const moneySnap = {
      booking_id: row.id, date: row.date, service: row.service, frequency: row.frequency, address: row.address, location: b.location?.name || null,
      revenue: row.revenue, labour: cents(labour), labour_from: labourFrom, wage, wage_from: rates.length ? 'launch27' : 'default',
      hour_rate: h ? num(h.price) : s.comp_hour_rate, cleaners: teams, ltv, customer_id: customerId, customer: b.user?.name || null, taken_at: new Date(now()).toISOString(),
    };
    const type = SERVICE_TYPES.find(([re]) => re.test(row.service || ''))?.[1] || null;
    const values = {
      original_service_date: row.date,
      location: [b.location?.name || s.location_default, row.address].filter(Boolean).join(' · ').slice(0, 500),
      ...(type ? { type_of_service: type } : {}),
      ...(frequencyOf(row.frequency) ? { frequency: frequencyOf(row.frequency) } : {}),
      ...(ltv != null ? { ltv_of_client: ltv } : {}),
    };
    return { values, cleaners: teams.map((t) => ({ id: t.id, name: t.name })), money: moneySnap, customer_id: customerId, customer: moneySnap.customer };
  }

  // ---------- rules on a change ----------
  const clean = (v) => String(v ?? '').trim();
  const feedbackDone = (r, s) => clean(r.cleaner_feedback).length >= s.cleaner_feedback_min;
  const noteDone = (r, s) => clean(r.complaint_notes).length >= s.complaint_note_min;
  const pendingEscalation = (r) => Object.entries(r.escalation || {}).filter(([, e]) => e?.state === 'pending').map(([key]) => key);

  /** The live checklist: what the case has and what it still needs. */
  function checklist(r, s, photos = 0) {
    const res = r.case_resolution;
    const pend = pendingEscalation(r);
    return [
      { key: 'booking', label: 'Booking linked', done: !!r.l27_booking_id, field: 'booking', blocks: true },
      { key: 'complaint_type', label: 'Complaint type', done: !!clean(r.complaint_type), field: 'complaint_type', blocks: true },
      { key: 'complaint_notes', label: `Complaint note (${clean(r.complaint_notes).length}/${s.complaint_note_min} characters)`, done: noteDone(r, s), field: 'complaint_notes', blocks: true },
      { key: 'cleaner_feedback', label: feedbackDone(r, s) ? 'Cleaner feedback' : r.cleaner_feedback_pending_on ? `Cleaner feedback (pending: requested ${r.cleaner_feedback_pending_on})` : `Cleaner feedback (${clean(r.cleaner_feedback).length}/${s.cleaner_feedback_min} characters)`, done: feedbackDone(r, s), pending: !feedbackDone(r, s) && !!r.cleaner_feedback_pending_on, field: 'cleaner_feedback', blocks: true },
      { key: 'photos', label: photos ? plural(photos, 'photo') : 'Photos (none received)', done: photos > 0, field: 'photos', blocks: false },
      { key: 'resolution', label: res ? `Solution: ${res.label}` : 'Solution selected', done: !!res, field: 'resolution', blocks: true },
      ...(pend.length ? [{ key: 'approval', label: `Office manager approval (${pend.join(' and ')})`, done: false, field: 'escalation', blocks: true }] : []),
    ];
  }
  /** What stops this case from becoming Resolved or Closed. */
  function blockers(r, s, target) {
    const out = [];
    if (!r.l27_booking_id) out.push('link the booking');
    if (!clean(r.complaint_type)) out.push('pick the Complaint Type');
    if (!noteDone(r, s)) out.push(`write at least ${s.complaint_note_min} characters in the complaint note (it has ${clean(r.complaint_notes).length})`);
    if (!feedbackDone(r, s) && !(target === 'resolved' && r.cleaner_feedback_pending_on)) out.push(`add the cleaner's feedback, at least ${s.cleaner_feedback_min} characters (it has ${clean(r.cleaner_feedback).length})${target === 'resolved' ? ', or mark it pending' : ''}`);
    if (!r.case_resolution) out.push('pick a solution');
    if (pendingEscalation(r).length) out.push('wait for the office manager');
    return out;
  }

  const logStatus = (q, id, from, to, { user = null, name = null, note = null } = {}) =>
    q.query('INSERT INTO complaint_status_log (record_id, from_status, to_status, by_user, by_name, note) VALUES ($1, $2, $3, $4, $5, $6)', [id, from || null, to, user?.id || null, name || user?.name || user?.email || null, note]);

  /** Extra case fields a change may carry (the tracker's own fields are checked by the tracker). */
  function extraValues(body = {}) {
    const set = {};
    if (body.damage_flag !== undefined) set.damage_flag = body.damage_flag === true || body.damage_flag === 'true';
    if (body.damage_estimate !== undefined) {
      const n = body.damage_estimate === null || body.damage_estimate === '' ? null : Number(String(body.damage_estimate).replace(/[$,\s]/g, ''));
      if (n !== null && (!Number.isFinite(n) || n < 0 || n > 1_000_000)) throw fail(400, 'Damage estimate: enter a dollar amount');
      set.damage_estimate = n;
      if (n > 0) set.damage_flag = true;
    }
    if (body.cleaner_feedback_pending !== undefined) set.cleaner_feedback_pending_on = body.cleaner_feedback_pending ? today() : null;
    return set;
  }

  /**
   * Run inside the tracker's change, before it is saved: refuses what the case's rules don't
   * allow, and adds what a status change brings with it. `system`: the daily job or a client's
   * reply, which no rule holds back.
   */
  async function beforePatch(q, user, before, values, { system = null } = {}) {
    const s = await settings(q);
    const parsed = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
    const after = { ...before, ...values };
    for (const k of ['case_resolution', 'escalation']) after[k] = parsed(after[k]);
    if (!system && s.notes_hard_block) {
      if (values.complaint_notes !== undefined && clean(values.complaint_notes).length < s.complaint_note_min) throw fail(400, `Complaint note: write at least ${s.complaint_note_min} characters (what happened, where, the client's own words, what they want).`);
      if (values.cleaner_feedback !== undefined && clean(values.cleaner_feedback) && clean(values.cleaner_feedback).length < s.cleaner_feedback_min) throw fail(400, `Cleaner feedback: write at least ${s.cleaner_feedback_min} characters (the cleaner's account, what they'd do differently).`);
    }
    if (values.cleaner_feedback !== undefined && feedbackDone(after, s) && before.cleaner_feedback_pending_on && values.cleaner_feedback_pending_on === undefined) values.cleaner_feedback_pending_on = null;
    // Damage estimated above the limit goes to the office manager.
    const est = num(after.damage_estimate);
    if ((values.damage_estimate !== undefined || values.damage_flag !== undefined) && after.damage_flag && est != null && est > s.damage_manager_over && !after.escalation?.damage) {
      values.escalation = json({ ...(after.escalation || {}), damage: { state: 'pending', amount: est, requested_by: user?.id || null, requested_by_name: user?.name || user?.email || null, requested_at: new Date(now()).toISOString() } });
      for (const m of await managers(q, s)) if (m.id !== user?.id) await bell(q, m.id, before.id, `Damage over ${money(s.damage_manager_over)} on a complaint (${money(est)}): needs you`);
      await audit(q, user?.id || null, 'complaint.escalated', 'complaint_record', before.id, { reason: 'damage', amount: est });
      after.escalation = JSON.parse(values.escalation);
    }
    if (values.status === undefined || values.status === before.status) return;
    const from = statusOf(before.status);
    const to = statusOf(values.status);
    if (!system) {
      if (to.key === 'resolved' || to.key === 'closed') {
        const stop = blockers(after, s, to.key);
        if (stop.length) throw fail(400, `Before this case can be ${to.label}: ${stop.join('; ')}.`);
      }
      if (to.key === 'for_refund' && !(after.case_resolution?.kind === 'refund' && after.case_resolution?.approval !== 'pending')) throw fail(400, 'For Refund needs an approved refund as the solution.');
    }
    if (to.key === 'awaiting_client') values.awaiting_since = new Date(now()).toISOString();
    else {
      values.awaiting_since = null;
      values.closing_notice_at = null;
    }
    if (to.key !== 'closed') values.close_reason = null;
    if (to.key === 'closed') {
      values.state = 'done';
      values.snooze_until = null;
    } else if (before.state === 'done') values.state = 'open';
    // The tracker's own "re-clean needed?" follows the status.
    if (['reclean_to_schedule', 'reclean_scheduled'].includes(to.key) && !['Yes', 'Done'].includes(before.reclean_scheduling_required) && values.reclean_scheduling_required === undefined) values.reclean_scheduling_required = 'Yes';
    await logStatus(q, before.id, before.status, values.status, system ? { name: system.name, note: system.note } : { user, note: from.key === to.key ? 'Renamed' : null });
  }

  // ---------- the clocks ----------
  /** Where the resolution clock stands, from the status history. Pure given its inputs. */
  function slaOf(r, history, s, cal, at = now()) {
    const created = Date.parse(r.created_at);
    const cur = statusOf(r.status);
    const budget = s.resolution_days * DAY_MS;
    // The statuses the case has been in, in order: [{ from, status }].
    const steps = [{ from: created, status: history[0]?.from_status ?? (history.length ? 'For Review' : r.status) }];
    for (const h of history) steps.push({ from: Math.max(created, Date.parse(h.at)), status: h.to_status });
    let used = 0;
    steps.forEach((step, i) => {
      const until = steps[i + 1]?.from ?? at;
      if (statusOf(step.status).clock === 'run') used += cal.between(step.from, until);
    });
    const left = budget - used;
    return {
      state: cur.clock === 'run' ? 'running' : cur.clock === 'pause' ? 'paused' : 'stopped',
      budget_days: s.resolution_days,
      used_ms: used,
      left_ms: left,
      overdue: left < 0,
      due_at: cur.clock === 'run' && left >= 0 ? new Date(cal.add(at, left)).toISOString() : null,
      first_due_at: new Date(cal.add(created, budget)).toISOString(),
    };
  }
  const span = (ms) => {
    const a = Math.abs(ms);
    const days = Math.floor(a / DAY_MS);
    const hours = Math.floor((a % DAY_MS) / 3_600_000);
    return days >= 1 ? `${plural(days, 'business day')}${hours ? ` ${hours} h` : ''}` : `${Math.max(1, hours)} h`;
  };

  function nextAction(r, s, cal, sla) {
    const cur = statusOf(r.status);
    const res = r.case_resolution;
    const pend = pendingEscalation(r);
    if (cur.key === 'closed') return r.close_reason === AUTO_CLOSED ? 'Closed by itself: the client never replied. A reply from them reopens it.' : 'Nothing left to do.';
    if (pend.length) return `Waiting for the office manager to answer (${pend.map((p) => (p === 'refund' ? 'refund' : 'damage')).join(' and ')}).`;
    if (cur.key === 'awaiting_client') {
      const since = r.awaiting_since ? Date.parse(r.awaiting_since) : null;
      if (!since) return 'Waiting on the client.';
      const quiet = cal.daysBetween(since, now());
      if (r.closing_notice_at) {
        const left = Math.max(0, s.autoclose_close_days - cal.daysBetween(Date.parse(r.closing_notice_at), now()));
        return `Closing notice sent. The case closes in ${plural(left, 'business day')} if the client doesn't reply.`;
      }
      const left = Math.max(0, s.autoclose_notice_days - quiet);
      const waited = quiet < 1 ? 'Waiting for the client to reply.' : `Client hasn't replied in ${plural(quiet, 'business day')}.`;
      if (!s.emails.approved) return `${waited} Client emails are off, so no closing notice goes out: follow up yourself${left ? ` in ${plural(left, 'business day')}` : ' now'}.`;
      return `${waited} The closing notice goes out in ${plural(left, 'business day')} if they don't reply.`;
    }
    if (cur.key === 'reclean_to_schedule') return 'Book the reclean with the client, then set Reclean Scheduled.';
    if (cur.key === 'reclean_scheduled') return feedbackDone(r, s) ? 'Reclean is booked. Close the case once it has happened.' : "Reclean is booked. Get the cleaner's feedback, then close the case once it has happened.";
    if (cur.key === 'for_refund') return 'Refund approved. Process it, tell the client, then set Resolved.';
    if (cur.key === 'resolved') return feedbackDone(r, s) ? 'Agreed with the client. Close the case when it has been carried out.' : "Agreed with the client. Get the cleaner's feedback before closing.";
    if (!r.l27_booking_id) return 'Link the booking this complaint is about.';
    if (!res) return sla?.overdue ? 'Overdue. Pick a solution and tell the client today.' : 'Pick a solution and tell the client.';
    return `Tell the client we're offering ${res.label.toLowerCase()}, then set Awaiting Client Response or Resolved.`;
  }

  /** Everything the case screen shows above the fields. */
  async function describe(r) {
    const s = await settings();
    const cal = await calendar();
    const history = await many(db, 'SELECT id, from_status, to_status, by_name, note, at FROM complaint_status_log WHERE record_id = $1 ORDER BY at, id', [r.id]);
    const photos = r.deleted_at ? await photoRows(r.id) : await syncPhotos(r.id, r.conversation_id);
    const cur = statusOf(r.status);
    const damage = !!r.damage_flag || String(r.status || '').toLowerCase() === LEGACY_DAMAGE;
    const sla = slaOf(r, history, s, cal);
    const created = Date.parse(r.created_at);
    const ended = cur.key === 'closed' ? Date.parse(history.filter((h) => statusOf(h.to_status).key === 'closed').at(-1)?.at || r.updated_at) : now();
    // First reply: the first message we sent on the case's conversation after it was opened.
    let first = null;
    if (r.conversation_id) {
      const out = await one(db, "SELECT min(created_at) AS at FROM messages WHERE conversation_id = $1 AND direction = 'out' AND kind = 'message' AND delivery_state NOT IN ('scheduled', 'cancelled') AND created_at >= $2", [r.conversation_id, r.created_at]);
      const due = cal.add(created, s.first_response_days * DAY_MS);
      first = { due_at: new Date(due).toISOString(), sent_at: out?.at || null, late: out?.at ? Date.parse(out.at) > due : now() > due };
    }
    const m = r.case_money || null;
    const res = r.case_resolution || null;
    const outside = !!(r.original_service_date && Math.round((Date.parse(`${torontoDay(created)}T12:00:00Z`) - Date.parse(`${r.original_service_date}T12:00:00Z`)) / DAY_MS) > s.reporting_window_days);
    const margin = m && m.revenue != null ? marginImpact(m, res, s) : null;
    const esc = r.escalation || {};
    return {
      status: { key: cur.key, label: cur.label, color: cur.color },
      statuses: CASE_STATUSES.map(({ key, status, label, color }) => ({ key, status, label, color })),
      damage: damage ? { estimate: num(r.damage_estimate), needs_manager: num(r.damage_estimate) != null && num(r.damage_estimate) > s.damage_manager_over, limit: s.damage_manager_over } : null,
      days_open: Math.max(0, Math.floor((ended - created) / DAY_MS)),
      sla: { ...sla, text: sla.state === 'paused' ? `SLA paused (${span(sla.left_ms)} left when the client replies)` : sla.state === 'stopped' ? (sla.overdue ? `Resolved ${span(sla.left_ms)} late` : 'SLA met') : sla.overdue ? `Overdue by ${span(sla.left_ms)}` : `${span(sla.left_ms)} left` },
      first_response: first,
      missing: checklist(r, s, photos.length),
      next_action: nextAction(r, s, cal, sla),
      window: { outside, days: s.reporting_window_days, text: outside ? `Outside ${s.reporting_window_days}-day window: no reclean. Apology or small credit only.` : null },
      money: m,
      resolution: res,
      options: RESOLUTION_OPTIONS.map((o) => {
        let preview = null;
        if (m && m.revenue != null && !o.needs) {
          const p = priceResolution({ option: o.key }, m, s);
          preview = { face: p.face, cost: p.cost, band: marginImpact(m, p, s).verdict.band, needs_manager: needsManager(p, m, s) };
        }
        return { ...o, preview, blocked: o.kind === 'reclean' && outside ? `Outside the ${s.reporting_window_days}-day window: office manager only` : null };
      }),
      margin,
      escalation: esc,
      photos,
      history,
      close_reason: r.close_reason || null,
      limits: { complaint_note_min: s.complaint_note_min, cleaner_feedback_min: s.cleaner_feedback_min, credit_cost_ratio: s.credit_cost_ratio, comp_hour_rate: m?.hour_rate ?? s.comp_hour_rate, refund_manager_over_pct: s.refund_manager_over_pct, reclean_hours: s.reclean_hours, notes_hard_block: s.notes_hard_block },
      owner: { id: ownerOf(r), name: r.case_opened_by || r.created_by_name || null },
    };
  }

  // ---------- the solution ----------
  const loadRow = (q, id) => one(q, `SELECT r.*, r.original_service_date::text AS original_service_date, r.cleaner_feedback_pending_on::text AS cleaner_feedback_pending_on FROM complaint_records r WHERE r.id = $1`, [id]);

  async function voidCredits(q, id) {
    await q.query('UPDATE customer_credits SET voided_on = $2 WHERE record_id = $1 AND redeemed_on IS NULL AND voided_on IS NULL', [id, today()]);
  }
  async function issueCredit(q, user, r, priced, s) {
    const expires = s.credit_expiry_days ? new Date(Date.parse(`${today()}T12:00:00Z`) + s.credit_expiry_days * DAY_MS).toISOString().slice(0, 10) : null;
    await q.query(
      `INSERT INTO customer_credits (record_id, contact_id, l27_customer_id, customer_name, amount, our_cost, kind, hours, reason, issued_by, issued_by_name, issued_on, expires_on, source_booking_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [r.id, r.contact_id, r.l27_customer_id, r.customer_name, priced.face, priced.cost, priced.kind === 'comp_hours' ? 'comp_hours' : 'credit', priced.hours, `Complaint #${r.id}: ${priced.label}`, user.id, user.name || user.email, today(), expires, r.l27_booking_id],
    );
  }

  /**
   * Pick the fix. A fix that costs more than the clean made needs a reason (the red band); a
   * refund above the limit goes to the office manager and waits.
   */
  async function setResolution(user, id, body = {}) {
    if (!applyPatch) throw fail(500, 'Not available');
    return db.tx(async (q) => {
      const r = await loadRow(q, id);
      if (!r || r.deleted_at) throw fail(404, 'Complaint not found');
      if (statusOf(r.status).key === 'closed') throw fail(400, 'This case is closed. Reopen it to change the solution.');
      const s = await settings(q);
      const m = r.case_money;
      if (!r.l27_booking_id || !m || m.revenue == null) throw fail(400, 'Link the booking first: the solution is priced from it.');
      const priced = priceResolution({ option: body.option, amount: body.amount, hours: body.hours }, m, s);
      const manager = isManager(user, s);
      const created = Date.parse(r.created_at);
      const outside = r.original_service_date && Math.round((Date.parse(`${torontoDay(created)}T12:00:00Z`) - Date.parse(`${r.original_service_date}T12:00:00Z`)) / DAY_MS) > s.reporting_window_days;
      if (priced.kind === 'reclean' && outside && !manager) throw fail(400, `Outside the ${s.reporting_window_days}-day window: no reclean. Offer an apology or a small credit, or ask the office manager.`);
      const margin = marginImpact(m, priced, s);
      const reason = String(body.confirm_reason || '').trim().slice(0, 1000);
      if (margin.verdict.band === 'red' && !reason) {
        throw fail(409, `This fix costs ${money(margin.verdict.over_by)} more than we made on this clean. Are you sure?`, { needs_confirm: true, over_by: margin.verdict.over_by });
      }
      const waits = needsManager(priced, m, s) && !manager;
      const who = user.name || user.email;
      const resolution = { ...priced, band: margin.verdict.band, net_after: margin.net_after, picked_by: user.id, picked_by_name: who, picked_at: new Date(now()).toISOString(), red_reason: margin.verdict.band === 'red' ? reason : null, approval: waits ? 'pending' : needsManager(priced, m, s) ? 'approved' : 'not_needed' };
      const esc = { ...(r.escalation || {}) };
      if (waits) esc.refund = { state: 'pending', amount: priced.face, pct: priced.pct, note: String(body.note || '').trim().slice(0, 1000) || null, requested_by: user.id, requested_by_name: who, requested_at: resolution.picked_at };
      else if (priced.kind === 'refund' && needsManager(priced, m, s)) esc.refund = { state: 'approved', amount: priced.face, pct: priced.pct, decided_by: user.id, decided_by_name: who, decided_at: resolution.picked_at };
      else delete esc.refund;
      await voidCredits(q, id);
      if (priced.kind === 'credit' || priced.kind === 'comp_hours') await issueCredit(q, user, r, priced, s);
      const set = {
        case_resolution: json(resolution),
        escalation: json(esc),
        proposed_solution_category: FINAL_CATEGORY[priced.kind],
        final_resolution_category: priced.kind === 'refund' && priced.pct >= 100 ? 'Full Refund' : FINAL_CATEGORY[priced.kind],
        manager_impact_assessment: String(priced.cost),
      };
      if (!clean(r.proposed_solution)) set.proposed_solution = priced.face && priced.face !== priced.cost ? `${priced.label} (client sees ${money(priced.face)}, our cost about ${money(priced.cost)})` : `${priced.label}${priced.cost ? ` (${money(priced.cost)})` : ''}`;
      if (priced.cost > 0 && !clean(r.mia_categories)) set.mia_categories = 'Expenses related to recleans or poor-quality cleanings';
      // From For Review the case moves on by itself where the fix says where it goes next.
      if (statusOf(r.status).key === 'for_review' && !waits) {
        if (priced.kind === 'reclean') set.status = 'To schedule a reclean';
        if (priced.kind === 'refund') set.status = 'For refund';
      }
      await applyPatch(q, user, id, set);
      await audit(q, user.id, 'complaint.resolution', 'complaint_record', id, { option: priced.option, face: priced.face, cost: priced.cost, band: margin.verdict.band, approval: resolution.approval });
      if (margin.verdict.band === 'red') {
        await audit(q, user.id, 'complaint.red_resolution', 'complaint_record', id, { over_by: margin.verdict.over_by, reason });
        await q.query('INSERT INTO complaint_record_comments (record_id, author_id, body) VALUES ($1, $2, $3)', [id, user.id, `Picked ${priced.label}, which costs ${money(margin.verdict.over_by)} more than we made on this clean. Reason: ${reason}`]);
      }
      if (waits) {
        for (const mgr of await managers(q, s)) if (mgr.id !== user.id) await bell(q, mgr.id, id, `${who} asks you to approve a ${money(priced.face)} refund${priced.pct != null ? ` (${priced.pct}%)` : ''}`);
        await audit(q, user.id, 'complaint.escalated', 'complaint_record', id, { reason: 'refund', amount: priced.face });
      }
    });
  }

  /** The office manager's answer to an escalation: approve or decline, with a note. */
  async function decide(user, id, body = {}) {
    const what = body.what === 'damage' ? 'damage' : 'refund';
    const approve = body.decision === 'approve';
    if (!approve && body.decision !== 'decline') throw fail(400, 'Approve or decline');
    return db.tx(async (q) => {
      const r = await loadRow(q, id);
      if (!r || r.deleted_at) throw fail(404, 'Complaint not found');
      const s = await settings(q);
      if (!isManager(user, s)) throw fail(403, 'Only the office manager can answer this');
      const e = r.escalation?.[what];
      if (!e || e.state !== 'pending') throw fail(400, 'Nothing is waiting for an answer here');
      const who = user.name || user.email;
      const note = String(body.note || '').trim().slice(0, 1000) || null;
      if (!approve && !note) throw fail(400, 'Say why, so the case owner knows what to offer instead');
      const esc = { ...r.escalation, [what]: { ...e, state: approve ? 'approved' : 'declined', decided_by: user.id, decided_by_name: who, decided_at: new Date(now()).toISOString(), decision_note: note } };
      const set = { escalation: json(esc) };
      if (what === 'refund') {
        if (approve) {
          set.case_resolution = json({ ...r.case_resolution, approval: 'approved' });
          set.manager_approval = who;
          set.manager_approval_user_id = Number(user.id);
          if (statusOf(r.status).key === 'for_review') set.status = 'For refund';
        } else {
          set.case_resolution = null;
          set.manager_impact_assessment = null;
          set.final_resolution_category = null;
        }
      }
      await applyPatch(q, user, id, set);
      await audit(q, user.id, approve ? 'complaint.escalation_approved' : 'complaint.escalation_declined', 'complaint_record', id, { what });
      await q.query('INSERT INTO complaint_record_comments (record_id, author_id, body) VALUES ($1, $2, $3)', [id, user.id, `${approve ? 'Approved' : 'Declined'} the ${what === 'refund' ? `${money(e.amount)} refund` : 'damage claim'}${note ? `: ${note}` : '.'}`]);
      const owner = ownerOf(r);
      if (owner && owner !== Number(user.id)) await bell(q, owner, id, `${who} ${approve ? 'approved' : 'declined'} the ${what === 'refund' ? 'refund' : 'damage claim'} on your case`);
    });
  }

  // ---------- photos ----------
  const photoUrl = (p) => (p.source === 'email' ? `/api/messages/${p.message_id}/attachments/${p.idx}` : p.source === 'sms' ? `/api/messages/${p.message_id}/media/${p.idx}` : p.source === 'note' ? `/api/note-images/${p.note_image_id}` : `/api/tracker/photos/${p.id}`);
  async function photoRows(id) {
    const rows = await many(db, 'SELECT id, source, message_id, idx, note_image_id, filename, content_type, size, created_at FROM complaint_photos WHERE record_id = $1 ORDER BY created_at, id', [id]);
    return rows.map((p) => ({ id: Number(p.id), source: p.source, filename: p.filename, content_type: p.content_type, size: p.size, created_at: p.created_at, url: photoUrl(p), from_thread: p.source !== 'upload' }));
  }
  /** Picture files on the case's conversation become the case's photos: references, never copies. */
  async function syncPhotos(id, conversationId) {
    if (conversationId) {
      const msgs = await many(db, "SELECT id, channel, kind, meta FROM messages WHERE conversation_id = $1 AND (meta ? 'attachments' OR meta ? 'media_types' OR meta ? 'images') ORDER BY id", [conversationId]);
      const found = [];
      for (const m of msgs) {
        const meta = m.meta || {};
        if (m.kind === 'note') (meta.images || []).forEach((f, i) => found.push(['note', m.id, i, f.id, f.filename, f.type, f.size]));
        else if (Array.isArray(meta.attachments)) meta.attachments.forEach((f, i) => /^image\//i.test(f.type || '') && found.push(['email', m.id, i, null, f.filename, f.type, f.size]));
        if (Array.isArray(meta.media_types)) meta.media_types.forEach((t, i) => /^image\//i.test(t || '') && found.push(['sms', m.id, i, null, `Photo ${i + 1}`, t, null]));
      }
      for (const f of found) {
        await db.query(
          `INSERT INTO complaint_photos (record_id, source, message_id, idx, note_image_id, filename, content_type, size) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (record_id, source, message_id, idx) WHERE message_id IS NOT NULL DO NOTHING`,
          [id, ...f],
        );
      }
    }
    const rows = await photoRows(id);
    // "Photos received" follows the gallery: Yes as soon as there is one.
    await db.query("UPDATE complaint_records SET received_photos = $2 WHERE id = $1 AND deleted_at IS NULL AND received_photos IS DISTINCT FROM $2 AND ($2 = 'Yes' OR received_photos IS NULL)", [id, rows.length ? 'Yes' : 'No']);
    return rows;
  }
  /** The fallback: pictures that came another way, dropped onto the case. */
  async function addPhotos(user, id, list) {
    const r = await one(db, 'SELECT id, deleted_at FROM complaint_records WHERE id = $1', [id]);
    if (!r || r.deleted_at) throw fail(404, 'Complaint not found');
    let images;
    try {
      images = readNoteImages(list);
    } catch (err) {
      throw fail(err.status || 400, err.message);
    }
    if (!images.length) throw fail(400, 'Drop a picture first');
    if (images.length > 10) throw fail(400, 'Up to 10 pictures at a time');
    for (const img of images) await db.query("INSERT INTO complaint_photos (record_id, source, filename, content_type, size, data, created_by) VALUES ($1, 'upload', $2, $3, $4, $5, $6)", [id, img.filename, img.type, img.data.length, img.data, user.id]);
    await audit(db, user.id, 'complaint.photos_added', 'complaint_record', id, { count: images.length });
    return syncPhotos(id, null);
  }
  const photoFile = (photoId) => one(db, "SELECT p.filename, p.content_type, p.data FROM complaint_photos p WHERE p.id = $1 AND p.source = 'upload'", [photoId]);
  async function removePhoto(user, photoId) {
    const p = await one(db, "DELETE FROM complaint_photos WHERE id = $1 AND source = 'upload' RETURNING record_id", [photoId]);
    if (!p) throw fail(404, 'Only a picture added by hand can be removed here');
    await audit(db, user.id, 'complaint.photo_removed', 'complaint_record', p.record_id, {});
    return { ok: true };
  }

  // ---------- credits ----------
  const creditStatus = (c, day) => (c.voided_on ? 'Voided' : c.redeemed_on ? 'Redeemed' : c.expires_on && c.expires_on < day ? 'Expired' : 'Issued');
  /** A client's credits, active ones first. By Launch27 customer, contact, or both. */
  async function credits({ l27CustomerId = null, contactId = null } = {}) {
    const cid = num(l27CustomerId);
    let contact = num(contactId);
    if (!cid && !contact) return { active: [], past: [] };
    if (cid && !contact) contact = num((await one(db, 'SELECT id FROM contacts WHERE l27_customer_id = $1 ORDER BY id LIMIT 1', [cid]))?.id);
    const rows = await many(
      db,
      `SELECT id, record_id, amount::float8 AS amount, our_cost::float8 AS our_cost, kind, hours::float8 AS hours, reason, issued_by_name, issued_on::text AS issued_on, expires_on::text AS expires_on,
              redeemed_on::text AS redeemed_on, redeemed_booking_id, redeemed_by_name, voided_on::text AS voided_on, source_booking_id
         FROM customer_credits WHERE ($1::bigint IS NOT NULL AND l27_customer_id = $1) OR ($2::bigint IS NOT NULL AND contact_id = $2)
        ORDER BY issued_on DESC, id DESC LIMIT 200`,
      [cid, contact],
    );
    const day = today();
    const list = rows.map((c) => ({ ...c, id: Number(c.id), record_id: num(c.record_id), status: creditStatus(c, day) }));
    return { active: list.filter((c) => c.status === 'Issued'), past: list.filter((c) => c.status !== 'Issued' && c.status !== 'Voided') };
  }
  async function redeemCredit(user, creditId, body = {}) {
    const booking = num(body.booking_id);
    const undo = body.action === 'reopen';
    const row = undo
      ? await one(db, 'UPDATE customer_credits SET redeemed_on = NULL, redeemed_booking_id = NULL, redeemed_by_name = NULL WHERE id = $1 AND redeemed_on IS NOT NULL RETURNING id, record_id', [creditId])
      : await one(db, 'UPDATE customer_credits SET redeemed_on = $2, redeemed_booking_id = $3, redeemed_by_name = $4 WHERE id = $1 AND redeemed_on IS NULL AND voided_on IS NULL RETURNING id, record_id', [creditId, today(), booking, user.name || user.email]);
    if (!row) throw fail(409, undo ? 'This credit is not marked used' : 'This credit was already used or cancelled');
    await audit(db, user.id, undo ? 'credit.reopened' : 'credit.redeemed', 'customer_credit', creditId, { booking_id: booking });
    return { ok: true };
  }

  // ---------- "looks like a complaint" ----------
  /** The banner for one conversation: null, or { level: yellow | red, ... }. */
  async function flagFor(conversationId) {
    const f = await one(db, 'SELECT conversation_id, message_id, state, signals, flagged_at FROM complaint_flags WHERE conversation_id = $1', [conversationId]);
    if (!f || f.state !== 'open') return null;
    const s = await settings();
    return { state: 'open', level: now() - Date.parse(f.flagged_at) > s.unlogged_hours * 3_600_000 ? 'red' : 'yellow', flagged_at: f.flagged_at, message_id: num(f.message_id), signals: f.signals, reasons: s.not_complaint_reasons, hours: s.unlogged_hours };
  }
  async function dismissFlag(user, conversationId, body = {}) {
    const s = await settings();
    const reason = String(body.reason || '').trim();
    if (!s.not_complaint_reasons.includes(reason)) throw fail(400, 'Pick why this is not a complaint');
    const note = String(body.note || '').trim().slice(0, 500) || null;
    if (reason === 'Other' && !note) throw fail(400, 'Other: say why in a few words');
    const row = await one(db, "UPDATE complaint_flags SET state = 'dismissed', answered_by = $2, answered_at = now(), dismiss_reason = $3, dismiss_note = $4 WHERE conversation_id = $1 AND state = 'open' RETURNING conversation_id, signals", [conversationId, user.id, reason, note]);
    if (!row) throw fail(404, 'Nothing to answer on this conversation');
    await audit(db, user.id, 'complaint.flag_dismissed', 'conversation', conversationId, { reason, note, signals: row.signals });
    return { ok: true };
  }
  /** A case made for a conversation answers its banner. */
  const flagLogged = (q, conversationId, recordId, userId) => q.query("UPDATE complaint_flags SET state = 'logged', record_id = $2, answered_by = $3, answered_at = now() WHERE conversation_id = $1 AND state = 'open'", [conversationId, recordId, userId || null]);
  async function unlogged() {
    const s = await settings();
    const row = await one(db, "SELECT count(*)::int AS n, count(*) FILTER (WHERE f.flagged_at < now() - make_interval(hours => $1::int))::int AS red FROM complaint_flags f JOIN conversations c ON c.id = f.conversation_id WHERE f.state = 'open' AND c.merged_into_id IS NULL", [Math.round(s.unlogged_hours)]);
    return { count: row.n, red: row.red };
  }

  /**
   * Read the inbound messages that arrived since the last pass: flag the ones that look like a
   * complaint, reopen a case its client has replied on, and pick up new photos. The background
   * worker calls it every tick; nothing here runs inside the message's own save.
   */
  async function scan() {
    if (!on) return { read: 0, flagged: 0, reopened: 0 };
    let state = await one(db, 'SELECT last_message_id FROM complaint_scan_state WHERE id = 1');
    if (!state) {
      // The first pass starts from now: the history is never flagged.
      const max = await one(db, 'SELECT COALESCE(max(id), 0) AS id FROM messages');
      await db.query('INSERT INTO complaint_scan_state (id, last_message_id) VALUES (1, $1) ON CONFLICT (id) DO NOTHING', [max.id]);
      return { read: 0, flagged: 0, reopened: 0 };
    }
    const rows = await many(
      db,
      `SELECT m.id, m.conversation_id, m.channel, m.body, m.subject, c.contact_id, co.l27_team_id, co.roles
         FROM messages m JOIN conversations c ON c.id = m.conversation_id LEFT JOIN contacts co ON co.id = c.contact_id
        WHERE m.id > $1 AND m.direction = 'in' AND m.kind = 'message' ORDER BY m.id LIMIT 200`,
      [state.last_message_id],
    );
    let flagged = 0;
    let reopened = 0;
    for (const m of rows) {
      const cases = await many(db, 'SELECT id, status, close_reason, conversation_id FROM complaint_records WHERE conversation_id = $1 AND deleted_at IS NULL ORDER BY id DESC', [m.conversation_id]);
      const live = cases.find((c) => statusOf(c.status).key !== 'closed');
      // A reply from the client: an awaiting case, or one that closed by itself, goes back to For Review.
      const waiting = cases.find((c) => statusOf(c.status).key === 'awaiting_client' || (statusOf(c.status).key === 'closed' && c.close_reason === AUTO_CLOSED));
      if (waiting) {
        await clientReplied(waiting.id).catch((err) => log.warn('complaint case: reopen on reply failed', { id: Number(waiting.id), error: err.message }));
        reopened++;
      }
      for (const c of cases) if (statusOf(c.status).key !== 'closed' || c === waiting) await syncPhotos(c.id, m.conversation_id).catch(() => null);
      const cleaner = m.l27_team_id != null || (Array.isArray(m.roles) && m.roles.includes('cleaner') && !m.roles.includes('customer'));
      if (live || waiting || cleaner || !['email', 'sms'].includes(m.channel)) continue;
      const had = await one(db, 'SELECT state FROM complaint_flags WHERE conversation_id = $1', [m.conversation_id]);
      if (had && had.state !== 'logged') continue; // already asked (open), or answered "not a complaint"
      const text = [m.subject, m.body].filter(Boolean).join('\n');
      let signals = complaintSignals(text);
      if (!signals) continue;
      signals.by = 'rules';
      // Production: the model reads the (redacted) message too, and can say it is not a complaint.
      if (classifier) {
        const model = await classifier(redact(text)).catch(() => null);
        if (model && model.is_complaint === false && Number(model.confidence) >= 0.6) continue;
        if (model?.is_complaint) signals = { ...signals, by: 'rules+model', category: model.category || signals.category, tone: model.tone || signals.tone, summary: String(model.summary || '').slice(0, 300) || undefined };
      }
      await db.query(
        `INSERT INTO complaint_flags (conversation_id, message_id, state, signals, flagged_at) VALUES ($1, $2, 'open', $3::jsonb, $4)
         ON CONFLICT (conversation_id) DO UPDATE SET message_id = EXCLUDED.message_id, state = 'open', signals = EXCLUDED.signals, flagged_at = EXCLUDED.flagged_at, record_id = NULL, answered_by = NULL, answered_at = NULL`,
        [m.conversation_id, m.id, json(signals), new Date(now()).toISOString()],
      );
      flagged++;
    }
    if (rows.length) await db.query('UPDATE complaint_scan_state SET last_message_id = $1 WHERE id = 1', [rows.at(-1).id]);
    return { read: rows.length, flagged, reopened };
  }

  // ---------- waiting on the client ----------
  const SYSTEM_USER = { id: null, name: 'Auto-close', email: null };
  async function clientReplied(id) {
    await db.tx(async (q) => {
      const r = await loadRow(q, id);
      if (!r || r.deleted_at) return;
      const key = statusOf(r.status).key;
      if (!(key === 'awaiting_client' || (key === 'closed' && r.close_reason === AUTO_CLOSED))) return;
      await applyPatch(q, SYSTEM_USER, id, { status: 'For Review' }, { system: { name: 'Client replied', note: key === 'closed' ? 'Reopened: the client replied after it closed by itself' : 'The client replied' } });
      const owner = ownerOf(r);
      if (owner) await bell(q, owner, id, `${r.customer_name || 'The client'} replied on your complaint case: it is back in For Review`);
    });
  }

  // Where a client email goes: the case's own email thread, else a new email to the client.
  async function emailTarget(q, r) {
    const cv = r.conversation_id ? await one(q, 'SELECT id, channel, their_identity, our_identity, subject FROM conversations WHERE id = $1', [r.conversation_id]) : null;
    if (cv?.channel === 'email' && cv.their_identity) return { conversation_id: Number(cv.id), to: cv.their_identity, from: cv.our_identity, thread: true };
    if (r.contact_id) {
      const row = await one(q, "SELECT value FROM contact_identities WHERE contact_id = $1 AND kind = 'email' ORDER BY id LIMIT 1", [r.contact_id]);
      if (row) return { conversation_id: null, to: row.value, from: null, thread: false };
    }
    return null;
  }
  const serviceDay = (d) => (d ? new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', month: 'long', day: 'numeric' }).format(new Date(`${d}T12:00:00Z`)) : 'recently');
  /** One of the case's client emails, filled in. Pure. */
  function fillEmail(template, { client, owner, serviceDate }) {
    const vars = { client_first_name: firstName(client) || 'there', owner_first_name: firstName(owner) || 'The UrbanMop team', service_date: serviceDay(serviceDate) };
    const fill = (t) => String(t || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (all, k) => (k in vars ? vars[k] : ''));
    return { subject: fill(template.subject), body: fill(template.body) };
  }
  /** Send one of the case's emails as its owner. Returns the message, or null when there is nowhere to send it. */
  async function sendCaseEmail(q, r, key, s) {
    const to = await emailTarget(q, r);
    if (!to) return null;
    const ownerId = ownerOf(r);
    const owner = (ownerId && (await one(q, 'SELECT id, name, email FROM users WHERE id = $1', [ownerId]))) || { id: null, name: r.case_opened_by || null, email: null };
    const mail = fillEmail(s.emails[key], { client: r.customer_name, owner: owner.name || r.case_opened_by, serviceDate: r.original_service_date });
    let convId = to.conversation_id;
    if (!convId) {
      const able = sendableIdentities(connectors, 'email');
      const ours = !able || able.includes(UM.customerSuccess) ? UM.customerSuccess : able[0];
      const queue = await one(q, "SELECT id FROM queues WHERE slug = 'customer-success'");
      const conv = await one(q, "INSERT INTO conversations (contact_id, channel, our_identity, their_identity, subject, queue_id, owner_id, routed_by) VALUES ($1,'email',$2,$3,$4,$5,$6,'Complaint case') RETURNING id", [r.contact_id, ours, to.to, mail.subject, queue?.id || null, owner.id]);
      convId = Number(conv.id);
      await q.query('UPDATE complaint_records SET conversation_id = $2 WHERE id = $1 AND conversation_id IS NULL', [r.id, convId]);
    }
    return inboxReply(q, owner, convId, { body: mail.body, channel: 'email', to: to.to, subject: to.thread ? undefined : mail.subject, from: to.from || undefined }, { connectors, signature: false, now: new Date(now()) });
  }

  /**
   * The daily pass over cases waiting on the client: the closing notice after N business days
   * with no reply, then Closed ("Auto-closed: no response") M business days after the notice.
   * Off until the client emails are approved in the settings.
   */
  async function autoClose() {
    const s = await settings();
    const out = { notices: 0, closed: 0, skipped: 0 };
    if (!on || !s.emails.approved) return { ...out, off: !on ? 'case v2 is off' : 'client emails are not approved yet' };
    const cal = await calendar();
    const rows = await many(db, "SELECT id FROM complaint_records WHERE deleted_at IS NULL AND lower(status) = 'awaiting client response' AND awaiting_since IS NOT NULL ORDER BY id");
    for (const row of rows) {
      await db
        .tx(async (q) => {
          const r = await loadRow(q, row.id);
          if (!r || statusOf(r.status).key !== 'awaiting_client' || !r.awaiting_since) return;
          if (!r.closing_notice_at) {
            if (cal.daysBetween(Date.parse(r.awaiting_since), now()) < s.autoclose_notice_days) return;
            const msg = await sendCaseEmail(q, r, 'closing_notice', s);
            if (!msg) {
              // No email address: a person has to follow up. Say so once.
              if (!(r.source_meta || {}).no_email_noted) {
                await q.query("UPDATE complaint_records SET source_meta = source_meta || '{\"no_email_noted\": true}'::jsonb WHERE id = $1", [r.id]);
                await q.query('INSERT INTO complaint_record_comments (record_id, author_name, body) VALUES ($1, $2, $3)', [r.id, 'Auto-close', `No reply in ${s.autoclose_notice_days} business days, and there is no email address to send the closing notice to. Follow up by phone or text.`]);
                if (ownerOf(r)) await bell(q, ownerOf(r), r.id, 'A complaint case has waited on the client with no email to send the closing notice to');
              }
              out.skipped++;
              return;
            }
            await q.query('UPDATE complaint_records SET closing_notice_at = $2, updated_at = now() WHERE id = $1', [r.id, new Date(now()).toISOString()]);
            await q.query('INSERT INTO complaint_record_comments (record_id, author_name, body) VALUES ($1, $2, $3)', [r.id, 'Auto-close', `Closing notice sent to the client: no reply in ${s.autoclose_notice_days} business days.`]);
            await audit(q, null, 'complaint.closing_notice', 'complaint_record', r.id, { message_id: Number(msg.id), delivery: msg.delivery_state });
            out.notices++;
            return;
          }
          if (cal.daysBetween(Date.parse(r.closing_notice_at), now()) < s.autoclose_close_days) return;
          await applyPatch(q, SYSTEM_USER, r.id, { status: 'Closed' }, { system: { name: 'Auto-close', note: AUTO_CLOSED } });
          await q.query('UPDATE complaint_records SET close_reason = $2, closed_date = COALESCE(closed_date, $3), case_closed_by = COALESCE(case_closed_by, $4) WHERE id = $1', [r.id, AUTO_CLOSED, today(), 'Auto-close']);
          await sendCaseEmail(q, r, 'auto_closed', s);
          await q.query('INSERT INTO complaint_record_comments (record_id, author_name, body) VALUES ($1, $2, $3)', [r.id, 'Auto-close', `Closed: no reply ${s.autoclose_close_days} business days after the closing notice.`]);
          await audit(q, null, 'complaint.auto_closed', 'complaint_record', r.id, {});
          out.closed++;
        })
        .catch((err) => log.warn('complaint case: auto-close failed for one case', { id: Number(row.id), error: err.message }));
    }
    return out;
  }

  /** The worker's tick: read new messages every time; the auto-close pass once a business day, after 9 am Toronto. */
  async function tick() {
    if (!on) return;
    await scan();
    const day = today();
    const hour = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(new Date(now())));
    if (hour < 9 || !(await calendar()).isBusinessDay(day)) return;
    const done = await one(db, 'UPDATE complaint_scan_state SET last_daily_run = $1 WHERE id = 1 AND last_daily_run IS DISTINCT FROM $1 RETURNING id', [day]);
    if (done) {
      const res = await autoClose();
      log.info('complaint cases: daily pass', res);
    }
  }

  return { on, settings, saveSettings, dueFrom, isManager, bookings, readBooking, extraValues, beforePatch, logStatus, describe, setResolution, decide, syncPhotos, addPhotos, photoFile, removePhoto, credits, redeemCredit, flagFor, dismissFlag, flagLogged, unlogged, scan, clientReplied, autoClose, tick, fillEmail, slaOf, checklist };
}
