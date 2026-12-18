// Booking page › Changes: what happened to one booking, from the platform's own records.
//   1. Changes this platform sent to Launch27 (the write log, l27_writes): who, when, what,
//      and whether Launch27 took it.
//   2. Changes the planner noticed in Launch27 between two reads (schedule_changes: moved,
//      cleaner changed, cancelled): what it was and what it became. Who made them is not known.
//   3. Texts and emails sent from the platform in a conversation linked to the booking.
//   4. Tips changed in Launch27 itself (a client tipping online, or someone in Launch27), as the
//      planner's reads saw them (booking_tip_changes): the tip before and after. Who is not known
//      here; Launch27's own Changes list, merged in by the page, names them when it has the tip.
// Read only. Nothing here calls Launch27. Launch27's own Changes list
// (GET /v1/staff/bookings/:id/history) is read by the booking page with the signed-in person's
// own login and merged in there (docs/booking-changes.md).
// The booking's own facts (created by, cancelled by, comments) are added by the page, which
// already has the booking loaded.

const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
const clock = (h, m) => `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'pm' : 'am'}`;
// Launch27 takes a booking's time as local time with no zone ("2026-12-28T08:00:00").
export function localWhen(value) {
  const m = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!m) return value ? String(value) : null;
  const parts = Object.fromEntries(DAY.formatToParts(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))).map((p) => [p.type, p.value.replace('.', '')]));
  return `${parts.weekday} ${parts.month} ${parts.day}, ${clock(Number(m[4]), Number(m[5]))}`;
}
const hours = (min) => {
  const n = Number(min);
  if (!Number.isFinite(n) || n <= 0) return null;
  const h = Math.floor(n / 60);
  const r = Math.round(n % 60);
  return r ? `${h} h ${r} min` : `${h} h`;
};
const short = (s, max = 120) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const teamIds = (teams) => (Array.isArray(teams) ? teams.map((t) => Number(t?.id ?? t)).filter(Boolean) : []);

// The parts of a booking request worth showing. Never the customer's details or payment fields.
function fieldsOf(request, teamName) {
  const r = request && typeof request === 'object' ? request : {};
  const out = {};
  if (r.service_date != null) out['Date and time'] = localWhen(r.service_date);
  if (r.duration != null) out.Length = hours(r.duration);
  if (r.arrival_window != null) out['Arrival window'] = `${Number(r.arrival_window)} min`;
  if (Array.isArray(r.teams)) out.Cleaners = teamIds(r.teams).map(teamName).join(', ') || 'Nobody';
  if (r.frequency_id != null) out.Frequency = `#${r.frequency_id}`;
  if (Array.isArray(r.services)) out.Services = JSON.stringify(r.services.map((s) => [s?.id, (s?.pricing_parameters || []).map((p) => [p?.id, p?.quantity]), (s?.extras || []).map((p) => [p?.id, p?.quantity])]));
  if ('staff_notes' in r) out['Staff notes'] = short(r.staff_notes);
  if ('customer_notes' in r) out['Customer notes'] = short(r.customer_notes);
  if (r.payment_method != null) out['Paid by'] = String(r.payment_method);
  if ('discount_code' in r) out['Discount code'] = r.discount_code ? String(r.discount_code) : '';
  if ('tip' in r) out.Tip = r.tip == null ? '' : String(r.tip);
  if ('price_adjustment' in r) out['Price adjustment'] = r.price_adjustment == null ? '' : String(r.price_adjustment);
  if ('sms_notifications' in r) out['Text alerts'] = r.sms_notifications === false ? 'Off' : 'On';
  return out;
}
// Shown as "changed" only: the values are ids or long lists that mean nothing on screen.
const OPAQUE = new Set(['Services', 'Frequency']);
const HEADLINE = ['Date and time', 'Length', 'Cleaners'];

// What one line of the write log was, in words. prev: the last request of the same kind that
// Launch27 took for this booking, so an edit can say what it changed.
export function describeWrite(row, { prev = null, teamName = (id) => `Cleaner #${id}` } = {}) {
  const path = String(row.path || '').split('?')[0];
  const req = row.request && typeof row.request === 'object' ? row.request : {};
  const tail = path.match(/\/bookings\/\d+\/?(.*)$/)?.[1] || '';
  const m = String(row.method || '').toUpperCase();
  if (/\/bookings\/assign\/teams$/.test(path)) {
    const ids = teamIds(req.teams);
    return { kind: 'assign', what: ids.length ? 'Cleaners set' : 'Cleaners taken off', changes: [{ field: 'Cleaners', to: ids.map(teamName).join(', ') || 'Nobody' }] };
  }
  if (tail === 'cancel') {
    const changes = [];
    if (req.reason) changes.push({ field: 'Reason', to: short(req.reason) });
    if (req.confirmed_recurring?.cancel_future) changes.push({ field: 'Also', to: 'the rest of the series' });
    return { kind: 'cancel', what: 'Booking cancelled', changes };
  }
  if (tail === 'restore') return { kind: 'restore', what: 'Booking restored', changes: [] };
  if (tail === 'complete') return { kind: 'complete', what: 'Marked complete', changes: [] };
  if (tail === 'comments') return { kind: 'comment', what: m === 'DELETE' ? 'Comment removed' : 'Comment added', changes: [] };
  if (tail === 'charges') return { kind: 'charge', what: 'Charge made', changes: [] };
  if (tail === 'tip') {
    // Launch27's tip request is { tip } (0 removes it). The amount before is in Launch27's own
    // Changes list, which the booking page shows next to this line.
    const tip = Number(req.tip);
    if (!Number.isFinite(tip)) return { kind: 'charge', what: 'Tip changed', changes: [] };
    return { kind: 'charge', what: tip > 0 ? 'Tip set' : 'Tip removed', changes: [{ field: 'Tip', to: `$${tip.toFixed(2)}` }] };
  }
  if (tail === 'cancellation_fee') return { kind: 'charge', what: 'Cancellation fee changed', changes: [] };
  if ((tail === '' && m === 'PUT') || tail === 'future') {
    const series = tail === 'future' || req.is_mass_update === true;
    const now = fieldsOf(req, teamName);
    const was = prev ? fieldsOf(prev.request, teamName) : null;
    let changes;
    if (was) {
      changes = Object.keys(now).filter((f) => f in was && was[f] !== now[f]).map((f) => (OPAQUE.has(f) ? { field: f, to: 'changed' } : { field: f, from: was[f] || 'empty', to: now[f] || 'empty' }));
    } else {
      // The first edit from the platform: there is nothing to compare with, so say what was saved.
      changes = HEADLINE.filter((f) => now[f]).map((f) => ({ field: f, to: now[f] }));
      // Money is always shown: a tip saved with the edit.
      if (now.Tip && Number(now.Tip) > 0) changes.push({ field: 'Tip', to: `$${Number(now.Tip).toFixed(2)}` });
    }
    return { kind: 'edit', what: series ? 'Booking edited (this and the rest of the series)' : 'Booking edited', changes, compared: !!was };
  }
  if (tail === '' && m === 'DELETE') return { kind: 'delete', what: 'Booking deleted', changes: [] };
  return { kind: 'other', what: `Change sent to Launch27 (${m} ${tail || 'booking'})`, changes: [] };
}

const OUTCOME_NOTE = {
  refused: 'Launch27 refused it, so nothing changed',
  blocked: 'Not sent: saving to Launch27 was off',
  failed: 'No answer from Launch27; check the booking',
};
const SOURCE_NAME = { 'app screens': null, 'planner assign': 'Scheduling planner' };
const NOTICED = { moved: 'Date or time changed', cleaner_changed: 'Cleaner changed', cancelled: 'Booking cancelled' };
// A change the planner notices within this long after the platform sent one is that same change.
const SAME_CHANGE_MS = 20 * 60_000;
// A tip is noticed on the hourly full read (past visits) or the next quick one: without the time of
// the read before, a tip the platform saved this long before it was seen is that same tip.
const TIP_WINDOW_MS = 2 * 60 * 60_000;
const money = (n) => `$${Number(n).toFixed(2)}`;
// "$15.00", "15" or "empty" (no tip) in cents; NaN for anything else.
const cents = (v) => {
  const t = String(v ?? '').replace(/[$,\s]/g, '');
  if (t === '' || /^empty$/i.test(t)) return 0;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
};
const TORONTO = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function createBookingChanges({ db, schedule = null }) {
  async function names() {
    try {
      const list = schedule?.cleaners ? (await schedule.cleaners()).cleaners : [];
      const byId = new Map(list.map((c) => [Number(c.id), c.name]));
      return (id) => byId.get(Number(id)) || `Cleaner #${id}`;
    } catch {
      return (id) => `Cleaner #${id}`; // the planner has not read Launch27 yet
    }
  }

  async function list(bookingId) {
    const id = Number(bookingId);
    if (!Number.isInteger(id) || id <= 0) throw Object.assign(new Error('Unknown booking'), { status: 400 });
    const teamName = await names();
    const iso = (d) => new Date(d).toISOString();

    const writes = (await db.query(
      `SELECT w.id, w.at, w.user_email, w.source, w.method, w.path, w.outcome, w.status, w.request, w.error, u.name AS user_name
         FROM l27_writes w LEFT JOIN users u ON lower(u.email) = lower(w.user_email)
        WHERE w.booking_id = $1 ORDER BY w.at, w.id`, [id])).rows;
    const events = [];
    const lastOk = new Map(); // kind -> the last request Launch27 took
    for (const w of writes) {
      const first = describeWrite(w, { teamName });
      const d = first.kind === 'edit' ? describeWrite(w, { teamName, prev: lastOk.get('edit') || null }) : first;
      if (w.outcome === 'done') lastOk.set(d.kind, w);
      events.push({
        id: `w${w.id}`, at: iso(w.at), source: 'platform', kind: d.kind, what: d.what, changes: d.changes,
        who: w.user_name || w.user_email || null,
        from_screen: SOURCE_NAME[w.source] ?? null,
        outcome: w.outcome,
        note: OUTCOME_NOTE[w.outcome] || null,
        link: null,
      });
    }

    const seen = (await db.query(
      `SELECT id, kind, title, detail, created_at FROM schedule_changes
        WHERE visit_key = $1 AND kind IN ('moved', 'cleaner_changed', 'cancelled') ORDER BY created_at, id`, [String(id)])).rows;
    for (const s of seen) {
      const detail = s.detail || {};
      const changes = [];
      if (s.kind === 'cleaner_changed') changes.push({ field: 'Cleaners', from: teamIds(detail.from).map(teamName).join(', ') || 'Nobody', to: teamIds(detail.to).map(teamName).join(', ') || 'Nobody' });
      const at = new Date(s.created_at).getTime();
      // The platform's own change, seen again on the planner's next read: one line, not two.
      const mine = events.filter((e) => e.source === 'platform' && e.outcome === 'done' && at >= new Date(e.at).getTime() && at - new Date(e.at).getTime() <= SAME_CHANGE_MS
        && ((s.kind === 'cancelled' && e.kind === 'cancel') || (s.kind === 'cleaner_changed' && (e.kind === 'assign' || e.kind === 'edit')) || (s.kind === 'moved' && e.kind === 'edit'))).at(-1);
      if (mine) {
        mine.confirmed = s.title;
        continue;
      }
      events.push({ id: `s${s.id}`, at: iso(s.created_at), source: 'launch27', kind: s.kind, what: NOTICED[s.kind], detail: s.title, changes, who: null, from_screen: null, outcome: null, note: 'Made in Launch27. Seen on the planner\'s next read, so the time is when it was noticed.', link: null });
    }

    // Tips changed in Launch27 itself, seen on the planner's reads.
    const tips = (await db.query(
      'SELECT id, tip_from, tip_to, prev_read_at, seen_at FROM booking_tip_changes WHERE booking_id = $1 ORDER BY seen_at, id', [id])).rows;
    for (const t of tips) {
      const from = Number(t.tip_from);
      const to = Number(t.tip_to);
      const at = new Date(t.seen_at).getTime();
      const since = t.prev_read_at ? new Date(t.prev_read_at).getTime() : at - TIP_WINDOW_MS;
      // A tip the platform saved (the Tip button, or an edit with a tip), seen again on the next
      // read: one line, the platform's, which knows who.
      const mine = events.filter((e) => {
        if (e.source !== 'platform' || e.outcome !== 'done' || !['charge', 'edit'].includes(e.kind)) return false;
        const tip = e.changes.find((c) => /^tip$/i.test(c.field));
        const when = new Date(e.at).getTime();
        return tip && cents(tip.to) === Math.round(to * 100) && when >= since - 60_000 && when <= at;
      }).at(-1);
      if (mine) {
        mine.confirmed = `Tip of ${money(to)} seen in Launch27`;
        continue;
      }
      events.push({
        id: `t${t.id}`, at: iso(t.seen_at), source: 'launch27', kind: 'tip',
        what: to === 0 ? 'Tip removed' : from === 0 ? 'Tip added' : 'Tip changed',
        changes: [{ field: 'Tip', from: money(from), to: money(to) }],
        who: null, from_screen: null, outcome: null, link: null,
        // Launch27's own Changes list, when the page can read it, has this tip with who and the exact time.
        noticed: true,
        noticed_since: t.prev_read_at ? iso(t.prev_read_at) : null,
        note: `Made in Launch27 (for example a client tipping online)${t.prev_read_at ? ` after ${TORONTO.format(new Date(t.prev_read_at))}, when the platform last read it` : ''}. Noticed on the platform's next read, so the time shown is when it was seen.`,
      });
    }

    const sent = (await db.query(
      `SELECT m.id, m.created_at, m.channel, m.delivery_state, m.subject, u.name AS user_name, u.email AS user_email,
              c.id AS conversation_id, ct.name AS contact_name, ct.l27_team_id, ct.l27_customer_id
         FROM messages m JOIN conversations c ON c.id = m.conversation_id
         LEFT JOIN users u ON u.id = m.author_id LEFT JOIN contacts ct ON ct.id = c.contact_id
        WHERE c.l27_booking_id = $1 AND m.kind = 'message' AND m.direction = 'out' AND COALESCE(m.delivery_state, '') <> 'cancelled' ORDER BY m.created_at, m.id`, [id])).rows;
    for (const m of sent) {
      const to = m.l27_team_id ? 'the cleaner' : m.l27_customer_id ? 'the customer' : 'a contact';
      const ch = m.channel === 'sms' ? 'Text' : m.channel === 'email' ? 'Email' : m.channel ? `${m.channel[0].toUpperCase()}${m.channel.slice(1)} message` : 'Message';
      const bad = ['failed', 'not_connected'].includes(m.delivery_state);
      events.push({
        id: `m${m.id}`, at: iso(m.created_at), source: 'platform', kind: 'message', what: `${ch} sent to ${to}`,
        changes: [{ field: 'To', to: m.contact_name || to }, ...(m.subject ? [{ field: 'Subject', to: short(m.subject, 80) }] : [])],
        who: m.user_name || m.user_email || 'Sent automatically', from_screen: 'Inbox',
        outcome: bad ? 'failed' : 'done', note: m.delivery_state === 'not_connected' ? 'Not sent: no texting or email connected here' : bad ? 'It did not go out' : null,
        link: `/inbox/${m.conversation_id}`,
      });
    }

    events.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    return {
      events,
      // Launch27's own Changes list is read by the booking page with the person's own login
      // (GET /v1/staff/bookings/:id/history) and merged in there.
      launch27_history: { available: true, read_by: 'browser' },
    };
  }
  return { list };
}

export function registerBookingChangeRoutes(r, { db, wrap, schedule = null }) {
  const svc = createBookingChanges({ db, schedule });
  r.get('/bookings/:id/changes', wrap(async (req, res) => {
    if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Unknown booking' });
    res.json(await svc.list(req.params.id));
  }));
  return svc;
}
