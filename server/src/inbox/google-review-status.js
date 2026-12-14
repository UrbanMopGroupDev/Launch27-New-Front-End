// Google review outreach on each customer (what Kustomer's "Google Review" customer field was
// used for): whether the team has asked for a Google review after a happy rating, and how it
// went. Shown and changed on the Customer 360. The Google reviews page lists everyone who rated
// a clean "IT WAS GREAT" (the Google Reviews queue) and hasn't reviewed or opted out yet.
// Kept in the platform only: nothing here goes to Launch27, Google or the customer.
//
//   GET  /api/google-review-status?customer=|contact=      one person's status (or null)
//   PUT  /api/google-review-status                          set or clear it { customer|contact, status|null, note }
//   POST /api/google-review-status/bulk                     supervisors and admins: many at once
//   GET  /api/google-review-status/to-ask?days=&show=       the Google reviews list
import { audit } from './service.js';

export const STATUSES = ['emailed', 'promised', 'received', 'do_not_contact'];
export const STATUS_LABEL = { emailed: "Couldn't reach, emailed", promised: 'Promised a review', received: 'Review received', do_not_contact: 'Do not contact' };
export const NOTE_MAX = 1000;
// The list: who still needs a call. "promised" stays on it until the review comes in.
const OPEN = [null, 'emailed', 'promised'];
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
    status: r.status,
    label: STATUS_LABEL[r.status],
    note: r.note || null,
    source: r.source,
    // From Kustomer: when Kustomer last changed that customer (the status date is not kept there).
    kustomer_updated_at: r.source === 'kustomer' ? r.source_meta?.updated_at || null : null,
    updated_at: r.updated_at,
    updated_by_name: r.updated_by_name || null,
  };

export function createGoogleReviewStatus({ db }) {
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

  /** Set (or clear, with status null) one person's status. Whoever sets it owns it: imports leave it alone. */
  async function set(user, { status, note, ...who } = {}, { source = 'platform', q: outer = null } = {}) {
    if (status === undefined) throw fail(400, 'Say which status (or null to clear it)');
    if (status !== null && !STATUSES.includes(status)) throw fail(400, `Status must be one of ${STATUSES.join(', ')}, or empty`);
    const text = note === undefined ? undefined : clean(note) || null;
    if (text && text.length > NOTE_MAX) throw fail(400, `Keep the note under ${NOTE_MAX} characters`);
    const work = async (q) => {
      const p = await person(q, who);
      const cur = await find(q, p, true);
      if (status === null) {
        if (!cur) return { status: null };
        await q.query('DELETE FROM google_review_status WHERE id = $1', [cur.id]);
        await audit(q, user?.id, 'google_review_status.cleared', 'customer', p.customer || `contact:${p.contact}`, { from: cur.status });
        return { status: null };
      }
      if (cur && cur.status === status && (text === undefined || text === (cur.note || null))) return { status: out(cur) };
      if (cur) {
        await q.query('UPDATE google_review_status SET status = $2, note = $3, source = $4, updated_by = $5, updated_at = now() WHERE id = $1', [cur.id, status, text === undefined ? cur.note : text, source, user?.id ?? null]);
      } else {
        await q.query('INSERT INTO google_review_status (l27_customer_id, contact_id, status, note, source, updated_by) VALUES ($1,$2,$3,$4,$5,$6)', [p.customer, p.contact, status, text ?? null, source, user?.id ?? null]);
      }
      await audit(q, user?.id, 'google_review_status.set', 'customer', p.customer || `contact:${p.contact}`, { from: cur?.status || null, to: status, source });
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
          if (cur && only_if_empty) {
            result.skipped_has_status++;
            continue;
          }
          if (cur?.status === r.status) {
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
   * The Google reviews list: one row per person who has a conversation in the Google Reviews
   * queue (a rating of "IT WAS GREAT") in the last `days` days, newest first, with their status.
   * show: 'open' (no status, emailed or promised: the default), 'all', or one status.
   */
  async function toAsk({ days = 120, show = 'open', limit = 500 } = {}) {
    const d = Math.min(730, Math.max(1, Number(days) || 120));
    const statuses = show === 'all' ? null : STATUSES.includes(show) ? [show] : OPEN.filter(Boolean);
    const withNone = show === 'all' || show === 'open';
    const rows = (
      await db.query(
        `WITH rated AS (
           SELECT DISTINCT ON (COALESCE('c' || ct.l27_customer_id, 'k' || ct.id))
                  c.id AS conversation_id, c.subject, c.last_message_at, c.status AS conversation_status,
                  ct.id AS contact_id, ct.name, ct.l27_customer_id
           FROM conversations c
           JOIN queues q ON q.id = c.queue_id AND q.slug = $1
           JOIN contacts ct ON ct.id = c.contact_id
           WHERE c.last_message_at > now() - make_interval(days => $2::int)
           ORDER BY COALESCE('c' || ct.l27_customer_id, 'k' || ct.id), c.last_message_at DESC
         )
         SELECT r.*, s.status, s.note, s.source, s.updated_at AS status_updated_at, COALESCE(u.name, u.email) AS updated_by_name
         FROM rated r
         LEFT JOIN google_review_status s ON (r.l27_customer_id IS NOT NULL AND s.l27_customer_id = r.l27_customer_id)
                                          OR (r.l27_customer_id IS NULL AND s.l27_customer_id IS NULL AND s.contact_id = r.contact_id)
         LEFT JOIN users u ON u.id = s.updated_by
         WHERE ($3::text[] IS NULL OR s.status = ANY($3::text[]) OR ($4::boolean AND s.status IS NULL))
         ORDER BY r.last_message_at DESC
         LIMIT $5`,
        [QUEUE, d, statuses, withNone, Math.min(2000, Number(limit) || 500)],
      )
    ).rows;
    const counts = (
      await db.query(
        `SELECT s.status, count(*)::int AS n FROM (
           SELECT DISTINCT ON (COALESCE('c' || ct.l27_customer_id, 'k' || ct.id)) ct.id, ct.l27_customer_id
           FROM conversations c JOIN queues q ON q.id = c.queue_id AND q.slug = $1 JOIN contacts ct ON ct.id = c.contact_id
           WHERE c.last_message_at > now() - make_interval(days => $2::int)) r
         LEFT JOIN google_review_status s ON (r.l27_customer_id IS NOT NULL AND s.l27_customer_id = r.l27_customer_id)
                                          OR (r.l27_customer_id IS NULL AND s.l27_customer_id IS NULL AND s.contact_id = r.id)
         GROUP BY s.status`,
        [QUEUE, d],
      )
    ).rows;
    const by = Object.fromEntries(counts.map((c) => [c.status || 'none', c.n]));
    return {
      days: d,
      show,
      counts: { none: by.none || 0, emailed: by.emailed || 0, promised: by.promised || 0, received: by.received || 0, do_not_contact: by.do_not_contact || 0 },
      people: rows.map((r) => ({
        contact_id: Number(r.contact_id),
        customer_id: r.l27_customer_id == null ? null : Number(r.l27_customer_id),
        name: r.name || null,
        conversation_id: Number(r.conversation_id),
        subject: r.subject || null,
        rated_at: r.last_message_at,
        conversation_status: r.conversation_status,
        status: r.status || null,
        label: r.status ? STATUS_LABEL[r.status] : 'Not asked yet',
        note: r.note || null,
        source: r.source || null,
        status_updated_at: r.status_updated_at || null,
        updated_by_name: r.updated_by_name || null,
      })),
    };
  }

  return { get, set, bulk, toAsk };
}

/** /api/google-review-status: everyone signed in reads and sets; bulk is for supervisors and admins. */
export function registerGoogleReviewStatusRoutes(r, { db, wrap, needRole }) {
  const svc = createGoogleReviewStatus({ db });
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
