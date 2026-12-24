// Google review outreach on each customer (what Kustomer's "Google Review" customer field was
// used for): whether the team has asked for a Google review after a happy rating, and how it
// went. Shown and changed on the Customer 360. The Google reviews page lists everyone who rated
// a clean "IT WAS GREAT" (Launch27's ratings, plus the Google Reviews queue) and hasn't reviewed
// or opted out yet: the list of who to call.
// A note can be kept with or without a status ("No answer, try Friday" on someone not asked
// yet): a row with a note and no status is a note only, and that person stays on To ask.
// Kept in the platform only: nothing here goes to Launch27, Google or the customer.
//
//   GET  /api/google-review-status?customer=|contact=      one person's status (or null)
//   PUT  /api/google-review-status                          set or clear it { customer|contact, status|null, note }
//                                                           (note without status: only the note changes)
//   POST /api/google-review-status/bulk                     supervisors and admins: many at once
//   GET  /api/google-review-status/to-ask?days=&show=       the Google reviews list (show: open | asked | received | do_not_contact | all)
import { audit } from './service.js';

export const STATUSES = ['emailed', 'promised', 'received', 'do_not_contact'];
export const STATUS_LABEL = { emailed: "Couldn't reach, emailed", promised: 'Promised a review', received: 'Review received', do_not_contact: 'Do not contact' };
export const NOTE_MAX = 1000;
// Already asked once (couldn't reach and emailed, or promised a review): not asked again, so
// they are off the list of who to call and on their own tab.
const ASKED = ['emailed', 'promised'];
const QUEUE = 'google-reviews';

const fail = (status, message) => Object.assign(new Error(message), { status });
const idOf = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const clean = (s) => String(s ?? '').replace(/\r\n?/g, '\n').trim();

const COLUMNS = `s.id, s.l27_customer_id, s.contact_id, s.status, s.note, s.source, s.source_meta, s.updated_by, s.created_at, s.updated_at, COALESCE(u.name, u.email) AS updated_by_name`;
const FROM = 'google_review_status s LEFT JOIN users u ON u.id = s.updated_by';
const out = (r) =>
  r && {
    id: Number(r.id),
    customer_id: r.l27_customer_id == null ? null : Number(r.l27_customer_id),
    contact_id: r.contact_id == null ? null : Number(r.contact_id),
    status: r.status || null,
    label: STATUS_LABEL[r.status] || 'Not asked yet',
    note: r.note || null,
    source: r.source,
    // From Kustomer: when Kustomer last changed that customer (the status date is not kept there).
    kustomer_updated_at: r.source === 'kustomer' ? r.source_meta?.updated_at || null : null,
    updated_at: r.updated_at,
    updated_by_name: r.updated_by_name || null,
  };

export function createGoogleReviewStatus({ db, reports = null, now = () => Date.now(), log = null }) {
  // Who: a support contact linked to Launch27 counts as that customer, so one person has one status.
  async function person(q, { customer_id = null, contact_id = null } = {}) {
    let customer = idOf(customer_id);
    const contact = idOf(contact_id);
    if (contact && !customer) {
      const c = (await q.query('SELECT l27_customer_id FROM contacts WHERE id = $1', [contact])).rows[0];
      if (!c) throw fail(404, 'No such contact');
      customer = idOf(c.l27_customer_id);
    }
    if (!customer && !contact) throw fail(400, 'Say whose status this is: a customer or a contact');
    return { customer, contact: customer ? null : contact };
  }
  const find = async (q, p, lock = false) =>
    (
      await q.query(
        `SELECT ${COLUMNS} FROM ${FROM} WHERE ${p.customer ? 's.l27_customer_id = $1' : 's.l27_customer_id IS NULL AND s.contact_id = $1'}${lock ? ' FOR UPDATE OF s' : ''}`,
        [p.customer || p.contact],
      )
    ).rows[0] || null;

  async function get(who, q = db) {
    return { status: out(await find(q, await person(q, who))) };
  }

  /**
   * Set (or clear, with status null) one person's status, their note, or both. Left out, the
   * status or the note stays as it is; a note stays when the status changes or is cleared, so
   * "Not asked yet" can carry a note. Whoever sets it owns it: imports leave it alone.
   */
  async function set(user, { status, note, ...who } = {}, { source = 'platform', q: outer = null } = {}) {
    const text = note === undefined ? undefined : clean(note) || null;
    if (status === undefined && text === undefined) throw fail(400, 'Say which status (or null to clear it), or give a note');
    if (status != null && !STATUSES.includes(status)) throw fail(400, `Status must be one of ${STATUSES.join(', ')}, or empty`);
    if (text && text.length > NOTE_MAX) throw fail(400, `Keep the note under ${NOTE_MAX} characters`);
    const work = async (q) => {
      const p = await person(q, who);
      const cur = await find(q, p, true);
      const subject = p.customer || `contact:${p.contact}`;
      const was = cur?.status || null;
      const next = status === undefined ? was : status;
      const nextNote = text === undefined ? cur?.note || null : text;
      if (!next && !nextNote) {
        if (!cur) return { status: null };
        await q.query('DELETE FROM google_review_status WHERE id = $1', [cur.id]);
        if (was) await audit(q, user?.id, 'google_review_status.cleared', 'customer', subject, { from: was });
        else await audit(q, user?.id, 'google_review_status.note', 'customer', subject, { note: 'removed' });
        return { status: null };
      }
      if (cur && was === next && (cur.note || null) === nextNote) return { status: out(cur) };
      if (cur) {
        await q.query('UPDATE google_review_status SET status = $2, note = $3, source = $4, updated_by = $5, updated_at = now() WHERE id = $1', [cur.id, next, nextNote, source, user?.id ?? null]);
      } else {
        await q.query('INSERT INTO google_review_status (l27_customer_id, contact_id, status, note, source, updated_by) VALUES ($1,$2,$3,$4,$5,$6)', [p.customer, p.contact, next, nextNote, source, user?.id ?? null]);
      }
      // The log says what changed, never the note's words.
      if (was !== next && next) await audit(q, user?.id, 'google_review_status.set', 'customer', subject, { from: was, to: next, source });
      else if (was !== next) await audit(q, user?.id, 'google_review_status.cleared', 'customer', subject, { from: was });
      else await audit(q, user?.id, 'google_review_status.note', 'customer', subject, { note: nextNote ? (cur?.note ? 'changed' : 'added') : 'removed' });
      return { status: out(await find(q, p)) };
    };
    return outer ? work(outer) : db.tx(work);
  }

  /**
   * Many at once (e.g. customers matched to a review on Google). Never replaces "do not
   * contact", and with only_if_empty leaves anyone who already has a status alone.
   */
  async function bulk(user, { rows = [], only_if_empty = false, source = 'platform' } = {}) {
    if (!Array.isArray(rows) || !rows.length) throw fail(400, 'Nothing to set');
    if (rows.length > 2000) throw fail(400, 'At most 2,000 at a time');
    if (!['platform', 'google'].includes(source)) throw fail(400, 'Source must be platform or google');
    const result = { set: 0, unchanged: 0, skipped_do_not_contact: 0, skipped_has_status: 0, errors: [] };
    await db.tx(async (q) => {
      for (const [i, r] of rows.entries()) {
        try {
          const p = await person(q, { customer_id: r.customer ?? r.customer_id, contact_id: r.contact ?? r.contact_id });
          const cur = await find(q, p, true);
          if (cur?.status === 'do_not_contact' && r.status !== 'do_not_contact') {
            result.skipped_do_not_contact++;
            continue;
          }
          if (cur?.status && only_if_empty) {
            result.skipped_has_status++;
            continue;
          }
          if (cur?.status && cur.status === r.status) {
            result.unchanged++;
            continue;
          }
          await set(user, { status: r.status, note: r.note, customer_id: p.customer, contact_id: p.contact }, { source, q });
          result.set++;
        } catch (err) {
          if (!err.status) throw err;
          if (result.errors.length < 50) result.errors.push({ row: i, error: err.message });
        }
      }
    });
    return result;
  }

  /**
   * Everyone Launch27 has a happy rating for ("It was great", rating 2) since `since`: one entry
   * per customer, their latest. From the reports' copy of Launch27 (built nightly, 12 months), so
   * it does not depend on the rating email reaching the inbox. Partner clients booked under one
   * account (homemaking, hospital programs) are left out: they are not ours to call.
   */
  async function happyRatings(since) {
    if (!reports) return { asOf: null, byCustomer: new Map() };
    let snap;
    try {
      snap = await reports.visitsSnapshot();
    } catch {
      return { asOf: null, byCustomer: new Map() }; // not built yet
    }
    const byCustomer = new Map();
    for (const v of snap.visits || []) {
      if (v.rating?.r !== 2 || v.partner_kind === 'homemaking' || v.partner_kind === 'program') continue;
      const customer = idOf(v.customer_id);
      if (!customer) continue;
      // Launch27 doesn't always say when the rating came in: then the evening of the clean.
      const at = Date.parse(v.rating.at) || v.at + 6 * 3_600_000;
      if (!(at >= since)) continue;
      const cur = byCustomer.get(customer);
      if (cur && cur.at >= at) continue;
      byCustomer.set(customer, {
        at,
        name: v.customer || null,
        booking_id: Number(v.id) || null,
        service_date: v.date || null,
        cleaners: (v.teams || []).map((t) => t.name).filter(Boolean),
        location: v.location_name || null,
        comment: v.rating.comment || null,
      });
    }
    return { asOf: snap.taken_at || null, byCustomer };
  }

  /**
   * The Google reviews list: who to call. One row per person who rated a clean "It was great"
   * in the last `days` days, newest first, with their phone, the clean and cleaner, and their
   * status. Two sources, merged per person:
   *   - Launch27's ratings (happyRatings above): every happy rating, whoever handled the email;
   *   - conversations in the Google Reviews queue (the rating email), for a rating newer than
   *     last night's copy of Launch27 or from someone Launch27 doesn't know.
   * show: 'open' (not asked yet: the default, who to call), 'asked' (emailed or promised: asked
   * once, not asked again), 'all', or one status. Someone with a note and no status is not
   * asked yet: on 'open', with their note.
   */
  async function toAsk({ days = 120, show = 'open', limit = 500 } = {}) {
    const d = Math.min(730, Math.max(1, Number(days) || 120));
    const max = Math.min(2000, Math.max(1, Number(limit) || 500));
    const ratings = await happyRatings(now() - d * 86_400_000);
    const people = new Map();
    for (const [customer, r] of ratings.byCustomer) {
      people.set(`c${customer}`, { customer_id: customer, contact_id: null, name: r.name, rated_at: new Date(r.at).toISOString(), via: 'rating', booking_id: r.booking_id, service_date: r.service_date, cleaners: r.cleaners, location: r.location, comment: r.comment, conversation_id: null, subject: null, conversation_status: null });
    }
    const emails = (
      await db.query(
        `SELECT DISTINCT ON (COALESCE('c' || ct.l27_customer_id, 'k' || ct.id))
                c.id AS conversation_id, c.subject, c.last_message_at, c.status AS conversation_status,
                ct.id AS contact_id, ct.name, ct.l27_customer_id
         FROM conversations c
         JOIN queues q ON q.id = c.queue_id AND q.slug = $1
         JOIN contacts ct ON ct.id = c.contact_id
         WHERE c.last_message_at > now() - make_interval(days => $2::int)
         ORDER BY COALESCE('c' || ct.l27_customer_id, 'k' || ct.id), c.last_message_at DESC`,
        [QUEUE, d],
      )
    ).rows;
    for (const e of emails) {
      const customer = idOf(e.l27_customer_id);
      const key = customer ? `c${customer}` : `k${e.contact_id}`;
      const mail = { contact_id: Number(e.contact_id), conversation_id: Number(e.conversation_id), subject: e.subject || null, conversation_status: e.conversation_status };
      const cur = people.get(key);
      const at = new Date(e.last_message_at).toISOString();
      if (cur) Object.assign(cur, mail, { name: cur.name || e.name || null, rated_at: at > cur.rated_at ? at : cur.rated_at });
      else people.set(key, { customer_id: customer, name: e.name || null, rated_at: at, via: 'email', booking_id: null, service_date: null, cleaners: [], location: null, comment: null, ...mail });
    }

    const list = [...people.values()];
    const customers = list.filter((p) => p.customer_id).map((p) => p.customer_id);
    // Their support contact, when they have one (for its phone and email, and the link).
    if (customers.length) {
      const own = (await db.query('SELECT DISTINCT ON (l27_customer_id) id, l27_customer_id FROM contacts WHERE l27_customer_id = ANY($1::bigint[]) ORDER BY l27_customer_id, id', [customers])).rows;
      for (const c of own) {
        const p = people.get(`c${Number(c.l27_customer_id)}`);
        if (p && !p.contact_id) p.contact_id = Number(c.id);
      }
    }
    const contacts = list.filter((p) => p.contact_id).map((p) => p.contact_id);
    const [statuses, l27, identities] = await Promise.all([
      db.query(`SELECT ${COLUMNS} FROM ${FROM} WHERE s.l27_customer_id = ANY($1::bigint[]) OR (s.l27_customer_id IS NULL AND s.contact_id = ANY($2::bigint[]))`, [customers, contacts]),
      customers.length ? db.query('SELECT customer_id, name, phone, email FROM customer_segments WHERE customer_id = ANY($1::bigint[])', [customers]) : { rows: [] },
      contacts.length ? db.query("SELECT DISTINCT ON (contact_id, kind) contact_id, kind, value FROM contact_identities WHERE contact_id = ANY($1::bigint[]) AND kind IN ('phone', 'email') ORDER BY contact_id, kind, id", [contacts]) : { rows: [] },
    ]);
    const statusOf = new Map(statuses.rows.map((r) => [r.l27_customer_id != null ? `c${Number(r.l27_customer_id)}` : `k${Number(r.contact_id)}`, r]));
    const l27Of = new Map(l27.rows.map((r) => [Number(r.customer_id), r]));
    const idsOf = new Map();
    for (const r of identities.rows) idsOf.set(`${Number(r.contact_id)}:${r.kind}`, r.value);

    const counts = { none: 0, emailed: 0, promised: 0, received: 0, do_not_contact: 0 };
    const rows = [];
    for (const [key, p] of people) {
      const st = statusOf.get(key) || null;
      counts[st?.status || 'none']++;
      const wanted = show === 'all' ? true : show === 'asked' ? ASKED.includes(st?.status) : STATUSES.includes(show) ? st?.status === show : !st?.status;
      if (!wanted) continue;
      const c = p.customer_id ? l27Of.get(p.customer_id) : null;
      rows.push({
        contact_id: p.contact_id,
        customer_id: p.customer_id,
        name: p.name || c?.name || null,
        phone: c?.phone || (p.contact_id && idsOf.get(`${p.contact_id}:phone`)) || null,
        email: c?.email || (p.contact_id && idsOf.get(`${p.contact_id}:email`)) || null,
        rated_at: p.rated_at,
        via: p.via,
        booking_id: p.booking_id,
        service_date: p.service_date,
        cleaners: p.cleaners,
        location: p.location,
        comment: p.comment,
        conversation_id: p.conversation_id,
        subject: p.subject,
        conversation_status: p.conversation_status,
        status: st?.status || null,
        label: st?.status ? STATUS_LABEL[st.status] : 'Not asked yet',
        note: st?.note || null,
        source: st?.source || null,
        status_updated_at: st?.updated_at || null,
        updated_by_name: st?.updated_by_name || null,
      });
    }
    rows.sort((a, b) => (a.rated_at < b.rated_at ? 1 : a.rated_at > b.rated_at ? -1 : 0));
    // Counts only (no names): shows in the logs whether the list is being fed.
    if (show === 'open') log?.('info', 'google reviews list', { days: d, from_ratings: ratings.byCustomer.size, from_emails: emails.length, ratings_as_of: ratings.asOf, ...counts, with_phone: rows.filter((r) => r.phone).length, with_note: rows.filter((r) => r.note).length, to_ask: rows.length });
    return { days: d, show, counts, total: rows.length, ratings_as_of: ratings.asOf, people: rows.slice(0, max) };
  }

  return { get, set, bulk, toAsk };
}

/** /api/google-review-status: everyone signed in reads and sets; bulk is for supervisors and admins. */
export function registerGoogleReviewStatusRoutes(r, { db, wrap, needRole, reports = null, log = null }) {
  const svc = createGoogleReviewStatus({ db, reports, log });
  const h = (fn) =>
    wrap(async (req, res) => {
      try {
        await fn(req, res);
      } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        throw err;
      }
    });
  const who = (src = {}) => ({ customer_id: src.customer ?? src.customer_id, contact_id: src.contact ?? src.contact_id });
  r.get('/google-review-status/to-ask', h(async (req, res) => res.json(await svc.toAsk({ days: req.query.days, show: req.query.show || 'open' }))));
  r.get('/google-review-status', h(async (req, res) => res.json(await svc.get(who(req.query)))));
  r.put('/google-review-status', h(async (req, res) => res.json(await svc.set(req.user, { ...who(req.body), status: req.body && 'status' in req.body ? req.body.status : undefined, note: req.body?.note }))));
  r.post('/google-review-status/bulk', needRole('supervisor', 'admin'), h(async (req, res) => res.json(await svc.bulk(req.user, { rows: req.body?.rows, only_if_empty: req.body?.only_if_empty === true, source: req.body?.source || 'platform' }))));
  return svc;
}
