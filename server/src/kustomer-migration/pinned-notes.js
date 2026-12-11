// Kustomer's pinned notes, brought onto each customer's and cleaner's profile (contact_notes).
//
// In Kustomer a pin sits on the timeline entry that holds the note: the conversation record
// carries `pinned: true`. The export already keeps every conversation record whole, with its
// notes, so this reads the stored export only: nothing is asked of Kustomer, and nothing is sent
// anywhere. A note that is itself marked pinned is taken too.
//
//   check()     read-only: how many pinned notes there are and where each would go
//   start()     adds them; safe to run again (one row per Kustomer note, ever: kustomer:note:<id>)
//   rollback()  removes what one run added, except notes someone has changed since
//
// Where a note goes, in order: the profile its conversation was imported onto; a profile an
// earlier import made for that Kustomer customer; the latest dry run's match (a Launch27
// customer or cleaner, or an inbox contact). With none of those the note waits: it is counted,
// not guessed.
import * as K from './normalize.js';
import { sanitize } from './export.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const flagged = (raw) => {
  const a = raw?.attributes || {};
  return a.pinned === true || a.isPinned === true || !!a.pinnedAt;
};
const num = (v) => (v == null ? null : Number(v));

export function createKustomerPinnedNotes({ db, vault, enabled = true, log = () => {}, chunk = 500, batch = 100 }) {
  let running = false;
  const one = async (sql, p) => (await db.query(sql, p)).rows[0] || null;

  // Every stored record of one kind, opened, a page at a time.
  async function each(kind, fn) {
    let cursor = '';
    for (;;) {
      const rows = (await db.query('SELECT kustomer_id, customer_id, conversation_id, data FROM kustomer_records WHERE kind = $1 AND kustomer_id > $2 ORDER BY kustomer_id LIMIT $3', [kind, cursor, chunk])).rows;
      if (!rows.length) return;
      for (const r of rows) {
        let raw = null;
        try {
          raw = vault.open(r.data);
        } catch {
          raw = null; // unreadable record: counted by the caller
        }
        fn(r, raw);
      }
      cursor = rows.at(-1).kustomer_id;
    }
  }

  /** The pinned notes in the stored export and where each would go. Read-only. */
  async function scan() {
    const pinnedConvs = new Map(); // conversation id -> kustomer customer id
    let unreadable = 0;
    await each('conversation', (r, raw) => {
      if (!raw) unreadable++;
      else if (flagged(raw)) pinnedConvs.set(r.kustomer_id, r.customer_id || K.conversation(raw).customer_id || null);
    });
    const found = [];
    const withNote = new Set();
    let empty = 0;
    await each('note', (r, raw) => {
      if (!raw) return void unreadable++;
      const inPinned = r.conversation_id && pinnedConvs.has(r.conversation_id);
      if (!inPinned && !flagged(raw)) return;
      const n = K.note(raw);
      if (inPinned) withNote.add(r.conversation_id);
      if (!n.body.trim()) return void empty++;
      found.push({ source_id: `kustomer:note:${n.id}`, body: n.body.trim(), created_at: n.created_at, conversation_id: r.conversation_id || null, kustomer_customer_id: r.customer_id || (r.conversation_id && pinnedConvs.get(r.conversation_id)) || null, author: n.created_by });
    });

    // Where each Kustomer customer's notes go.
    const convIds = [...new Set(found.map((f) => f.conversation_id).filter(Boolean))];
    const custIds = [...new Set(found.map((f) => f.kustomer_customer_id).filter(Boolean))];
    const byConv = new Map();
    const byCust = new Map();
    if (convIds.length) for (const r of (await db.query("SELECT source_id, contact_id FROM conversations WHERE source = 'kustomer' AND source_id = ANY($1::text[]) AND contact_id IS NOT NULL", [convIds])).rows) byConv.set(r.source_id, { contact_id: num(r.contact_id) });
    if (custIds.length) {
      const run = await one("SELECT id FROM kustomer_dry_runs WHERE status = 'completed' ORDER BY id DESC LIMIT 1");
      if (run) {
        for (const r of (await db.query('SELECT kustomer_customer_id, target, l27_customer_id, l27_team_id, contact_id FROM kustomer_plan_customers WHERE run_id = $1 AND kustomer_customer_id = ANY($2::text[])', [run.id, custIds])).rows) {
          if (r.target === 'customer' && r.l27_customer_id) byCust.set(r.kustomer_customer_id, { l27_customer_id: num(r.l27_customer_id), contact_id: num(r.contact_id) });
          else if (r.target === 'cleaner' && r.l27_team_id) byCust.set(r.kustomer_customer_id, { l27_team_id: num(r.l27_team_id), contact_id: num(r.contact_id) });
          else if (r.contact_id) byCust.set(r.kustomer_customer_id, { contact_id: num(r.contact_id) });
        }
      }
      // A profile an import made for them, or one any of their conversations was imported onto, wins.
      for (const r of (await db.query('SELECT kustomer_customer_id, min(contact_id) AS contact_id FROM kustomer_contacts WHERE kustomer_customer_id = ANY($1::text[]) GROUP BY kustomer_customer_id', [custIds])).rows) byCust.set(r.kustomer_customer_id, { contact_id: num(r.contact_id) });
      for (const r of (await db.query("SELECT source_meta->>'kustomer_customer_id' AS kid, min(contact_id) AS contact_id FROM conversations WHERE source = 'kustomer' AND contact_id IS NOT NULL AND source_meta->>'kustomer_customer_id' = ANY($1::text[]) GROUP BY 1", [custIds])).rows) byCust.set(r.kid, { contact_id: num(r.contact_id) });
    }
    // A contact that has gone since is not a place to put a note; one linked to Launch27 brings its ids.
    const contactIds = [...new Set([...byConv.values(), ...byCust.values()].map((t) => t.contact_id).filter(Boolean))];
    const contacts = new Map();
    if (contactIds.length) for (const r of (await db.query('SELECT id, l27_customer_id, l27_team_id FROM contacts WHERE id = ANY($1::bigint[])', [contactIds])).rows) contacts.set(Number(r.id), r);
    const resolve = (t) => {
      if (!t) return null;
      const c = t.contact_id ? contacts.get(t.contact_id) : null;
      const target = { contact_id: c ? t.contact_id : null, l27_customer_id: t.l27_customer_id ?? num(c?.l27_customer_id) ?? null, l27_team_id: t.l27_team_id ?? num(c?.l27_team_id) ?? null };
      return target.contact_id || target.l27_customer_id || target.l27_team_id ? target : null;
    };
    const existing = new Set();
    const sourceIds = found.map((f) => f.source_id);
    if (sourceIds.length) for (const r of (await db.query('SELECT source_id FROM contact_notes WHERE source_id = ANY($1::text[])', [sourceIds])).rows) existing.add(r.source_id);

    const counts = { pinned_conversations: pinnedConvs.size, notes: found.length, to_import: 0, already_imported: 0, waiting: 0, without_note: [...pinnedConvs.keys()].filter((id) => !withNote.has(id)).length, empty, unreadable, by_target: { customer: 0, cleaner: 0, contact: 0 } };
    const items = [];
    for (const f of found) {
      if (existing.has(f.source_id)) {
        counts.already_imported++;
        continue;
      }
      const target = resolve((f.conversation_id && byConv.get(f.conversation_id)) || byCust.get(f.kustomer_customer_id));
      if (!target) {
        counts.waiting++;
        continue;
      }
      counts.to_import++;
      counts.by_target[target.l27_customer_id ? 'customer' : target.l27_team_id ? 'cleaner' : 'contact']++;
      items.push({ ...f, target });
    }
    return { counts, items };
  }

  const guard = () => {
    if (!enabled) throw fail(403, 'Importing from Kustomer is switched off');
    if (running) throw fail(409, 'Pinned notes are already being imported');
  };
  const get = (id) => one('SELECT r.*, COALESCE(u.name, u.email) AS created_by_name FROM kustomer_note_runs r LEFT JOIN users u ON u.id = r.created_by WHERE r.id = $1', [id]);

  return {
    isActive: () => running,
    /** Counts only (no names or text): what an import would do. Changes nothing. */
    async check() {
      const stored = await one("SELECT count(*)::int AS n FROM kustomer_records WHERE kind = 'conversation'");
      return { exported_conversations: stored?.n || 0, ...(await scan()).counts };
    },
    list: async () => (await db.query('SELECT r.*, COALESCE(u.name, u.email) AS created_by_name FROM kustomer_note_runs r LEFT JOIN users u ON u.id = r.created_by ORDER BY r.id DESC LIMIT 20')).rows,
    /** Add every pinned note that isn't here yet. Safe to run again. */
    async start(user) {
      guard();
      running = true;
      const run = await one('INSERT INTO kustomer_note_runs (created_by) VALUES ($1) RETURNING id', [user?.id ?? null]);
      try {
        const { counts, items } = await scan();
        let imported = 0;
        for (let i = 0; i < items.length; i += batch) {
          await db.tx(async (q) => {
            for (const it of items.slice(i, i + batch)) {
              const res = await q.query(
                `INSERT INTO contact_notes (contact_id, l27_customer_id, l27_team_id, body, pinned, source, source_id, source_meta, import_run_id, created_at, updated_at)
                 VALUES ($1,$2,$3,$4,true,'kustomer',$5,$6::jsonb,$7,COALESCE($8::timestamptz, now()),COALESCE($8::timestamptz, now()))
                 ON CONFLICT (source_id) WHERE source_id IS NOT NULL DO NOTHING RETURNING id`,
                [it.target.contact_id, it.target.l27_customer_id, it.target.l27_team_id, it.body, it.source_id, JSON.stringify({ conversation_id: it.conversation_id, customer_id: it.kustomer_customer_id, author: it.author || undefined }), run.id, it.created_at],
              );
              imported += res.rows.length;
            }
          });
        }
        await db.query("UPDATE kustomer_note_runs SET status = 'completed', counts = $2::jsonb, finished_at = now() WHERE id = $1", [run.id, JSON.stringify({ ...counts, imported })]);
        log('info', 'kustomer pinned notes imported', { run: Number(run.id), imported, waiting: counts.waiting, by: user?.id ?? null });
      } catch (err) {
        await db.query("UPDATE kustomer_note_runs SET status = 'failed', last_error = $2, finished_at = now() WHERE id = $1", [run.id, sanitize(err)]).catch(() => {});
        log('error', 'kustomer pinned notes import failed', { run: Number(run.id), error: sanitize(err) });
        throw err;
      } finally {
        running = false;
      }
      return get(run.id);
    },
    /**
     * Undo one run: the notes it added go, except any that someone has since edited, unpinned or
     * deleted (those were a person's decision; they stay as they are and are not imported again).
     */
    async rollback(user, id) {
      guard();
      const run = await get(id);
      if (!run) throw fail(404, 'No such import');
      if (run.status === 'rolled_back') throw fail(409, 'Already rolled back');
      const r = await db.tx(async (q) => {
        const gone = await q.query("DELETE FROM contact_notes WHERE source = 'kustomer' AND import_run_id = $1 AND updated_by IS NULL AND deleted_at IS NULL RETURNING id", [id]);
        const kept = await q.query("SELECT count(*)::int AS n FROM contact_notes WHERE source = 'kustomer' AND import_run_id = $1", [id]);
        return { removed: gone.rows.length, kept: kept.rows[0].n };
      });
      await db.query("UPDATE kustomer_note_runs SET status = 'rolled_back', rolled_back_at = now(), rolled_back_by = $2, rolled_back_notes = $3, kept_notes = $4 WHERE id = $1", [id, user?.id ?? null, r.removed, r.kept]);
      log('info', 'kustomer pinned notes rolled back', { run: Number(id), removed: r.removed, kept: r.kept, by: user?.id ?? null });
      return get(id);
    },
    /** A restart mid-import leaves the run marked failed; running it again picks up the rest. */
    async recover() {
      await db.query("UPDATE kustomer_note_runs SET status = 'failed', last_error = 'Interrupted by a server restart. Import again to add the rest.', finished_at = now() WHERE status = 'running'");
    },
  };
}
