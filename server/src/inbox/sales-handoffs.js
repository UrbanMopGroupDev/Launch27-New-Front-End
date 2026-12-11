// What Sales promised a customer: when the sales call was, who took it, how many cleaners, what
// was in scope, any special arrangement, and a short note. Shown as the "Sales promised" card on
// the customer profile, the booking page, the inbox side panel and the complaint tracker.
// Anyone signed in can add, change and delete; who did it and when is kept on the row and in the
// audit log. Deleting is soft. Kept in the platform only: nothing here goes to Launch27, and
// nothing here calls the Sales Hub. See docs/sales-handoff.md.
import { audit } from './service.js';

export const HANDOFF_NOTES_MAX = 500;
const REP_MAX = 80;
export const CLEANERS_PROMISED = ['1', '2', '3+'];
export const SCOPE = [
  { key: 'inside_oven', label: 'Inside oven' },
  { key: 'inside_fridge', label: 'Inside fridge' },
  { key: 'inside_cabinets', label: 'Inside cabinets' },
  { key: 'baseboards', label: 'Baseboards' },
  { key: 'windows_tracks', label: 'Windows / tracks' },
  { key: 'walls', label: 'Walls' },
  { key: 'basement', label: 'Basement' },
  { key: 'garage', label: 'Garage' },
];
export const ARRANGEMENTS = [
  { key: 'price_locked', label: 'Price locked' },
  { key: 'specific_cleaner', label: 'Specific cleaner promised' },
  { key: 'arrival_time', label: 'Specific arrival time promised' },
  { key: 'first_clean_discount', label: 'First-clean discount' },
  { key: 'other', label: 'Other' },
];
export const HANDOFF_OPTIONS = { cleaners: CLEANERS_PROMISED, scope: SCOPE, arrangements: ARRANGEMENTS, notes_max: HANDOFF_NOTES_MAX };

const SCOPE_KEYS = SCOPE.map((s) => s.key);
const ARRANGEMENT_KEYS = ARRANGEMENTS.map((a) => a.key);
const fail = (status, message) => Object.assign(new Error(message), { status });
const idOf = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const clean = (s) => String(s ?? '').replace(/\r\n?/g, '\n').trim();
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;

const COLUMNS = `h.id, h.contact_id, h.l27_customer_id, h.l27_booking_id, h.call_at, h.sales_rep, h.cleaners_promised, h.scope, h.arrangement,
  h.notes, h.source, h.created_at, h.updated_at, h.created_by, h.updated_by,
  COALESCE(cu.name, cu.email) AS created_by_name, COALESCE(uu.name, uu.email) AS updated_by_name`;
const FROM = 'sales_handoffs h LEFT JOIN users cu ON cu.id = h.created_by LEFT JOIN users uu ON uu.id = h.updated_by';
const scopeOf = (v) => {
  const list = typeof v === 'string' ? JSON.parse(v || '[]') : v || [];
  return SCOPE_KEYS.filter((k) => list.includes(k));
};
const out = (r) => ({
  id: Number(r.id),
  contact_id: r.contact_id == null ? null : Number(r.contact_id),
  customer_id: r.l27_customer_id == null ? null : Number(r.l27_customer_id),
  booking_id: r.l27_booking_id == null ? null : Number(r.l27_booking_id),
  call_at: r.call_at ? new Date(r.call_at).toISOString() : null,
  sales_rep: r.sales_rep || null,
  cleaners_promised: r.cleaners_promised || null,
  scope: scopeOf(r.scope),
  arrangement: r.arrangement || null,
  notes: r.notes || null,
  source: r.source,
  created_at: r.created_at,
  updated_at: r.updated_at,
  created_by_name: r.created_by_name || null,
  updated_by_name: r.updated_by_name || null,
  edited: r.updated_by != null,
});

// ---- reading what was typed: each field is checked, never guessed ----
function fields(input = {}, cur = null) {
  const next = cur
    ? { booking_id: cur.booking_id, call_at: cur.call_at, sales_rep: cur.sales_rep, cleaners_promised: cur.cleaners_promised, scope: cur.scope, arrangement: cur.arrangement, notes: cur.notes }
    : { booking_id: null, call_at: null, sales_rep: null, cleaners_promised: null, scope: [], arrangement: null, notes: null };
  if (has(input, 'booking_id')) {
    if (input.booking_id == null || input.booking_id === '') next.booking_id = null;
    else if (!(next.booking_id = idOf(input.booking_id))) throw fail(400, 'Bad booking number');
  }
  if (has(input, 'call_at')) {
    if (input.call_at == null || input.call_at === '') next.call_at = null;
    else {
      const d = new Date(input.call_at);
      if (Number.isNaN(d.getTime())) throw fail(400, 'Give the date and time of the sales call');
      next.call_at = d.toISOString();
    }
  }
  if (has(input, 'sales_rep')) {
    const rep = clean(input.sales_rep).replace(/\s+/g, ' ');
    if (rep.length > REP_MAX) throw fail(400, `Keep the sales rep's name under ${REP_MAX} characters`);
    next.sales_rep = rep || null;
  }
  if (has(input, 'cleaners_promised')) {
    const n = input.cleaners_promised == null || input.cleaners_promised === '' ? null : String(input.cleaners_promised);
    if (n && !CLEANERS_PROMISED.includes(n)) throw fail(400, 'Cleaners promised is 1, 2 or 3+');
    next.cleaners_promised = n;
  }
  if (has(input, 'scope')) {
    const list = input.scope == null ? [] : input.scope;
    if (!Array.isArray(list)) throw fail(400, 'Scope is a list of what was promised');
    const unknown = list.find((k) => !SCOPE_KEYS.includes(k));
    if (unknown !== undefined) throw fail(400, `Not one of the scope choices: ${String(unknown).slice(0, 40)}`);
    next.scope = SCOPE_KEYS.filter((k) => list.includes(k));
  }
  if (has(input, 'arrangement')) {
    const a = input.arrangement == null || input.arrangement === '' ? null : String(input.arrangement);
    if (a && !ARRANGEMENT_KEYS.includes(a)) throw fail(400, 'Not one of the special arrangements');
    next.arrangement = a;
  }
  if (has(input, 'notes')) {
    const text = clean(input.notes);
    if (text.length > HANDOFF_NOTES_MAX) throw fail(400, `Keep the notes under ${HANDOFF_NOTES_MAX} characters`);
    next.notes = text || null;
  }
  return next;
}
const empty = (f) => !f.call_at && !f.sales_rep && !f.cleaners_promised && !f.scope.length && !f.arrangement && !f.notes;
const FIELDS = ['booking_id', 'call_at', 'sales_rep', 'cleaners_promised', 'scope', 'arrangement', 'notes'];
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function createSalesHandoffs({ db }) {
  // Whose handoff this is. A support contact brings the Launch27 customer it is linked to, so
  // one customer's handoffs are the same from every page.
  async function person(q, { customer_id = null, contact_id = null } = {}) {
    let customer = idOf(customer_id);
    const contact = idOf(contact_id);
    if (contact) {
      const c = (await q.query('SELECT l27_customer_id FROM contacts WHERE id = $1', [contact])).rows[0];
      if (!c) throw fail(404, 'No such contact');
      customer ||= idOf(c.l27_customer_id);
    }
    if (!customer && !contact) throw fail(400, 'Say whose sales handoff this is: a customer or a contact');
    return { customer, contact };
  }

  /** A customer's handoffs that haven't been deleted, newest sales call first. */
  async function list(who, q = db) {
    const p = await person(q, who);
    const rows = (
      await q.query(
        `SELECT ${COLUMNS} FROM ${FROM}
         WHERE h.deleted_at IS NULL AND (
              ($1::bigint IS NOT NULL AND (h.l27_customer_id = $1 OR h.contact_id IN (SELECT id FROM contacts WHERE l27_customer_id = $1)))
           OR ($2::bigint IS NOT NULL AND h.contact_id = $2))
         ORDER BY COALESCE(h.call_at, h.created_at) DESC, h.id DESC`,
        [p.customer, p.contact],
      )
    ).rows;
    return { handoffs: rows.map(out), options: HANDOFF_OPTIONS };
  }

  const one = async (q, id) => (await q.query(`SELECT ${COLUMNS} FROM ${FROM} WHERE h.id = $1 AND h.deleted_at IS NULL`, [id])).rows[0] || null;

  async function add(user, input = {}) {
    const f = fields(input);
    if (empty(f)) throw fail(400, 'Fill in at least one thing Sales promised');
    return db.tx(async (q) => {
      const p = await person(q, input);
      const row = (
        await q.query(
          `INSERT INTO sales_handoffs (contact_id, l27_customer_id, l27_booking_id, call_at, sales_rep, cleaners_promised, scope, arrangement, notes, source, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,'platform',$10) RETURNING id`,
          [p.contact, p.customer, f.booking_id, f.call_at, f.sales_rep, f.cleaners_promised, JSON.stringify(f.scope), f.arrangement, f.notes, user?.id ?? null],
        )
      ).rows[0];
      await audit(q, user?.id, 'sales_handoff.added', 'sales_handoff', row.id, { customer_id: p.customer, contact_id: p.contact, booking_id: f.booking_id });
      return out(await one(q, row.id));
    });
  }

  async function update(user, id, patch = {}) {
    const hid = idOf(id);
    if (!hid) throw fail(400, 'Bad handoff id');
    return db.tx(async (q) => {
      const row = await one(q, hid);
      if (!row) throw fail(404, 'This sales handoff is gone');
      const cur = out(row);
      const next = fields(patch, cur);
      if (empty(next)) throw fail(400, 'Nothing would be left. Delete the handoff instead.');
      const changed = FIELDS.filter((k) => !same(cur[k], next[k]));
      if (!changed.length) return cur;
      await q.query(
        `UPDATE sales_handoffs SET l27_booking_id = $2, call_at = $3, sales_rep = $4, cleaners_promised = $5, scope = $6::jsonb, arrangement = $7, notes = $8,
           updated_by = $9, updated_at = now() WHERE id = $1`,
        [hid, next.booking_id, next.call_at, next.sales_rep, next.cleaners_promised, JSON.stringify(next.scope), next.arrangement, next.notes, user?.id ?? null],
      );
      // The audit log keeps what each field was and what it became.
      await audit(q, user?.id, 'sales_handoff.updated', 'sales_handoff', hid, Object.fromEntries(changed.map((k) => [k, { from: cur[k], to: next[k] }])));
      return out(await one(q, hid));
    });
  }

  /** Soft delete: the handoff stops showing; who deleted it and when is kept. */
  async function remove(user, id) {
    const hid = idOf(id);
    if (!hid) throw fail(400, 'Bad handoff id');
    return db.tx(async (q) => {
      const row = await one(q, hid);
      if (!row) throw fail(404, 'This sales handoff is gone');
      await q.query('UPDATE sales_handoffs SET deleted_at = now(), deleted_by = $2 WHERE id = $1', [hid, user?.id ?? null]);
      const cur = out(row);
      await audit(q, user?.id, 'sales_handoff.deleted', 'sales_handoff', hid, { customer_id: cur.customer_id, contact_id: cur.contact_id, booking_id: cur.booking_id });
      return { deleted: true, id: hid };
    });
  }

  return { list, add, update, remove };
}

/**
 * For a later feed from the Sales Hub: turn one Sales Hub record into a sales handoff
 * (source 'sales_hub', source_id the record's own id, so a record is only ever added once).
 *
 * NOT BUILT. It reads nothing, calls nothing and writes nothing: the Sales Hub's record shape
 * hasn't been agreed, and this platform does not call the Sales Hub. When the feed is designed,
 * map its fields onto the same checks `fields()` applies above, and write through the same table.
 */
export async function importSalesHandoffFromSalesHub(/* record, { db, user } */) {
  throw fail(501, 'The Sales Hub feed is not built yet. Sales handoffs are entered by hand.');
}

/** /api/sales-handoffs: read and change what Sales promised a customer. Everyone signed in. */
export function registerSalesHandoffRoutes(r, { db, wrap }) {
  const handoffs = createSalesHandoffs({ db });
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
  r.get('/sales-handoffs', h(async (req, res) => res.json(await handoffs.list(who(req.query)))));
  r.post('/sales-handoffs', h(async (req, res) => res.status(201).json(await handoffs.add(req.user, { ...(req.body || {}), ...who(req.body || {}) }))));
  r.patch('/sales-handoffs/:id', h(async (req, res) => res.json(await handoffs.update(req.user, req.params.id, req.body || {}))));
  r.delete('/sales-handoffs/:id', h(async (req, res) => res.json(await handoffs.remove(req.user, req.params.id))));
  return handoffs;
}
