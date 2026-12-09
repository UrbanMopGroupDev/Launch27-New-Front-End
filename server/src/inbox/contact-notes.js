// Pinned notes on a customer or a cleaner (what Kustomer's pinned notes were used for): shown at
// the top of the customer profile, the booking page, the inbox sidebar, the cleaner profile and
// the Dispatch booking drawer. Anyone signed in can add, edit, unpin and delete; who did it and
// when is kept on the note and in the audit log. Deleting is soft. Nothing here goes to Launch27.
import { audit } from './service.js';

export const NOTE_MAX = 4000;
const fail = (status, message) => Object.assign(new Error(message), { status });
const idOf = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const clean = (s) => String(s ?? '').replace(/\r\n?/g, '\n').trim();
const short = (s) => (s.length > 500 ? `${s.slice(0, 500)}…` : s);

const COLUMNS = `n.id, n.body, n.pinned, n.source, n.contact_id, n.l27_customer_id, n.l27_team_id, n.created_at, n.updated_at,
  n.created_by, n.updated_by, COALESCE(cu.name, cu.email) AS created_by_name, COALESCE(uu.name, uu.email) AS updated_by_name`;
const FROM = 'contact_notes n LEFT JOIN users cu ON cu.id = n.created_by LEFT JOIN users uu ON uu.id = n.updated_by';
const out = (r) => ({
  id: Number(r.id), body: r.body, pinned: !!r.pinned, source: r.source,
  contact_id: r.contact_id == null ? null : Number(r.contact_id), customer_id: r.l27_customer_id == null ? null : Number(r.l27_customer_id), team_id: r.l27_team_id == null ? null : Number(r.l27_team_id),
  created_at: r.created_at, updated_at: r.updated_at, created_by_name: r.created_by_name || null, updated_by_name: r.updated_by_name || null,
  edited: r.updated_by != null,
});

export function createContactNotes({ db }) {
  // Who the request is about. A support contact brings the Launch27 customer or cleaner it is
  // linked to, so one person's notes are the same from every page.
  async function person(q, { customer_id = null, team_id = null, contact_id = null } = {}) {
    let customer = idOf(customer_id);
    let team = idOf(team_id);
    const contact = idOf(contact_id);
    if (contact) {
      const c = (await q.query('SELECT l27_customer_id, l27_team_id FROM contacts WHERE id = $1', [contact])).rows[0];
      if (!c) throw fail(404, 'No such contact');
      customer ||= idOf(c.l27_customer_id);
      team ||= idOf(c.l27_team_id);
    }
    if (!customer && !team && !contact) throw fail(400, 'Say whose notes these are: a customer, a cleaner or a contact');
    return { customer, team, contact };
  }

  /** Every note of a person that hasn't been deleted: pinned first, newest first. */
  async function list(who, q = db) {
    const p = await person(q, who);
    const rows = (
      await q.query(
        `SELECT ${COLUMNS} FROM ${FROM}
         WHERE n.deleted_at IS NULL AND (
              ($1::bigint IS NOT NULL AND (n.l27_customer_id = $1 OR n.contact_id IN (SELECT id FROM contacts WHERE l27_customer_id = $1)))
           OR ($2::bigint IS NOT NULL AND (n.l27_team_id = $2 OR n.contact_id IN (SELECT id FROM contacts WHERE l27_team_id = $2)))
           OR ($3::bigint IS NOT NULL AND n.contact_id = $3))
         ORDER BY n.pinned DESC, n.created_at DESC, n.id DESC`,
        [p.customer, p.team, p.contact],
      )
    ).rows;
    return { notes: rows.map(out) };
  }

  const one = async (q, id) => (await q.query(`SELECT ${COLUMNS} FROM ${FROM} WHERE n.id = $1 AND n.deleted_at IS NULL`, [id])).rows[0] || null;
  const body = (v) => {
    const text = clean(v);
    if (!text) throw fail(400, 'Write the note first');
    if (text.length > NOTE_MAX) throw fail(400, `Keep the note under ${NOTE_MAX} characters`);
    return text;
  };

  async function add(user, { body: text, pinned = true, ...who } = {}) {
    const b = body(text);
    return db.tx(async (q) => {
      const p = await person(q, who);
      const row = (await q.query('INSERT INTO contact_notes (contact_id, l27_customer_id, l27_team_id, body, pinned, source, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [p.contact, p.customer, p.team, b, pinned !== false, 'platform', user?.id ?? null])).rows[0];
      await audit(q, user?.id, 'contact_note.added', 'contact_note', row.id, { customer_id: p.customer, team_id: p.team, contact_id: p.contact, pinned: pinned !== false });
      return out(await one(q, row.id));
    });
  }

  /** Change the text, or pin / unpin. */
  async function update(user, id, patch = {}) {
    const noteId = idOf(id);
    if (!noteId) throw fail(400, 'Bad note id');
    return db.tx(async (q) => {
      const cur = await one(q, noteId);
      if (!cur) throw fail(404, 'This note is gone');
      const next = { body: patch.body === undefined ? cur.body : body(patch.body), pinned: patch.pinned === undefined ? !!cur.pinned : !!patch.pinned };
      if (next.body === cur.body && next.pinned === !!cur.pinned) return out(cur);
      await q.query('UPDATE contact_notes SET body = $2, pinned = $3, updated_by = $4, updated_at = now() WHERE id = $1', [noteId, next.body, next.pinned, user?.id ?? null]);
      const detail = {};
      if (next.body !== cur.body) detail.body = { from: short(cur.body), to: short(next.body) };
      if (next.pinned !== !!cur.pinned) detail.pinned = next.pinned;
      await audit(q, user?.id, 'contact_note.updated', 'contact_note', noteId, detail);
      return out(await one(q, noteId));
    });
  }

  /** Soft delete: the note stops showing; who deleted it and when is kept. */
  async function remove(user, id) {
    const noteId = idOf(id);
    if (!noteId) throw fail(400, 'Bad note id');
    return db.tx(async (q) => {
      const cur = await one(q, noteId);
      if (!cur) throw fail(404, 'This note is gone');
      await q.query('UPDATE contact_notes SET deleted_at = now(), deleted_by = $2 WHERE id = $1', [noteId, user?.id ?? null]);
      await audit(q, user?.id, 'contact_note.deleted', 'contact_note', noteId, { source: cur.source, body: short(cur.body) });
      return { deleted: true, id: noteId };
    });
  }

  return { list, add, update, remove };
}

/** /api/notes: read and change a person's notes. Everyone signed in. */
export function registerContactNoteRoutes(r, { db, wrap }) {
  const notes = createContactNotes({ db });
  const h = (fn) =>
    wrap(async (req, res) => {
      try {
        await fn(req, res);
      } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        throw err;
      }
    });
  const who = (src = {}) => ({ customer_id: src.customer ?? src.customer_id, team_id: src.cleaner ?? src.team_id, contact_id: src.contact ?? src.contact_id });
  r.get('/notes', h(async (req, res) => res.json(await notes.list(who(req.query)))));
  r.post('/notes', h(async (req, res) => res.status(201).json(await notes.add(req.user, { ...who(req.body), body: req.body?.body, pinned: req.body?.pinned }))));
  r.patch('/notes/:id', h(async (req, res) => res.json(await notes.update(req.user, req.params.id, { body: req.body?.body, pinned: req.body?.pinned }))));
  r.delete('/notes/:id', h(async (req, res) => res.json(await notes.remove(req.user, req.params.id))));
  return notes;
}
