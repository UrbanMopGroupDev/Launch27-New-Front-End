// Kustomer's Google review statuses (the customer field "Google Review", googleReviewStr),
// brought onto each customer here (google_review_status), so the team knows who has already
// been asked, who promised, who has reviewed, and who must not be contacted again.
//
// Read straight from Kustomer with its customer search, one search per status: the export
// walked Kustomer's customer list, which stops short of every customer, so it is not relied on
// here. Nothing is written to Kustomer, and nothing is sent to anyone.
//
//   check()     read-only: how many statuses Kustomer has and where each would go
//   start()     sets them; safe to run again (Kustomer's latest value replaces an earlier import's)
//   rollback()  undoes one run: what it set goes back to what was there before, except statuses
//               someone has changed here since
//
// Where a status goes, in order: the Launch27 id Kustomer keeps on the customer (l27IdStr); the
// latest dry run's match; a profile an earlier import made for that Kustomer customer; the same
// matching the dry run uses (email, then phone). Cleaners and people with no profile here wait:
// they are counted, not guessed. A status someone set here is never overwritten. Someone with
// only a note here (no status yet) gets Kustomer's status on that same row, and keeps the note.
import * as K from './normalize.js';
import { buildDirectory, matchCustomer } from './dryrun.js';
import { sanitize } from './export.js';

/** Kustomer's values, and ours. */
export const KUSTOMER_REVIEW_VALUES = {
  'Couldnt reach but sent an email for review': 'emailed',
  'Reached and promised to give review': 'promised',
  'Received Already': 'received',
  'Client does not wish to be contacted again': 'do_not_contact',
};
export const REVIEW_STATUSES = ['emailed', 'promised', 'received', 'do_not_contact'];
// Several Kustomer profiles for one customer: the strongest status wins.
const RANK = { emailed: 1, promised: 2, received: 3, do_not_contact: 4 };
export const strongest = (a, b) => (!a ? b : !b ? a : RANK[b] > RANK[a] ? b : a);

const fail = (status, message) => Object.assign(new Error(message), { status });
const num = (v) => (v == null || v === '' ? null : Number(v));
const posInt = (v) => {
  const n = Number(String(v ?? '').trim());
  return Number.isInteger(n) && n > 0 ? n : null;
};

export function createKustomerReviewStatus({ db, getSource, l27Directory, ourDomains = [], enabled = true, log = () => {}, batch = 200 }) {
  let running = false;
  const one = async (sql, p) => (await db.query(sql, p)).rows[0] || null;

  /** Every Kustomer customer with a Google review status. */
  async function readKustomer() {
    const src = await getSource();
    if (!src) throw fail(409, 'KUSTOMER_API_KEY is not set in this environment');
    const found = [];
    const totals = {};
    for (const [value, status] of Object.entries(KUSTOMER_REVIEW_VALUES)) {
      let res;
      try {
        res = await src.source.searchCustomers({ and: [{ customer_custom_googleReviewStr: { equals: value } }] });
      } catch (err) {
        if (err.status === 401 || err.status === 403) throw fail(409, 'Kustomer refused the customer search: the API key needs the search role (see docs/kustomer-migration.md)');
        throw err;
      }
      totals[status] = res.records.length;
      if (res.total != null && res.total !== res.records.length) log('warn', 'kustomer review search returned fewer than its total', { status, total: res.total, read: res.records.length });
      for (const raw of res.records) {
        if (raw?.attributes?.custom?.googleReviewStr !== value) continue; // the search said so; the record must agree
        found.push({ raw, kc: K.customer(raw), status, value, l27_id: posInt(raw.attributes.custom.l27IdStr), updated_at: raw.attributes.updatedAt || null });
      }
    }
    return { src: src.kind, found, totals };
  }

  /** What an import would do. Changes nothing. */
  async function scan() {
    const { src, found, totals } = await readKustomer();
    const { customers = [], teams = [] } = await l27Directory();
    const contactRows = (await db.query('SELECT i.kind, i.value, c.id AS contact_id, c.l27_customer_id, c.l27_team_id FROM contact_identities i JOIN contacts c ON c.id = i.contact_id')).rows;
    const dir = buildDirectory({ customers, teams, contacts: contactRows, ourDomains });
    const l27Ids = new Set(customers.map((c) => Number(c.id)));
    const kids = found.map((f) => f.kc.id);

    // The latest dry run's decisions, and profiles an import made, for these Kustomer customers.
    const plan = new Map();
    const run = await one("SELECT id FROM kustomer_dry_runs WHERE status = 'completed' ORDER BY id DESC LIMIT 1");
    if (run && kids.length) for (const r of (await db.query('SELECT kustomer_customer_id, match, target, l27_customer_id, l27_team_id, contact_id FROM kustomer_plan_customers WHERE run_id = $1 AND kustomer_customer_id = ANY($2::text[])', [run.id, kids])).rows) plan.set(r.kustomer_customer_id, r);
    const made = new Map();
    if (kids.length) for (const r of (await db.query('SELECT kustomer_customer_id, min(contact_id) AS contact_id FROM kustomer_contacts WHERE kustomer_customer_id = ANY($1::text[]) GROUP BY kustomer_customer_id', [kids])).rows) made.set(r.kustomer_customer_id, num(r.contact_id));

    const decide = (f) => {
      if (f.l27_id && l27Ids.has(f.l27_id)) return { l27_customer_id: f.l27_id, match: 'l27_id' };
      const p = plan.get(f.kc.id);
      if (p?.target === 'customer' && p.l27_customer_id) return { l27_customer_id: num(p.l27_customer_id), match: `dry_run:${p.match}` };
      if (p?.target === 'cleaner') return { cleaner: true };
      if (p?.contact_id) return { contact_id: num(p.contact_id), match: `dry_run:${p.match}` };
      if (made.get(f.kc.id)) return { contact_id: made.get(f.kc.id), match: 'imported_profile' };
      const m = matchCustomer(f.kc, dir);
      if (m.target === 'customer') return { l27_customer_id: m.l27_customer_id, match: m.match };
      if (m.target === 'cleaner') return { cleaner: true };
      if (m.target === 'contact') return { contact_id: m.contact_id, match: m.match };
      return null;
    };

    // A contact linked to Launch27 counts as that customer (one status per person); one that has gone is no place to put it.
    const decided = found.map((f) => ({ f, t: decide(f) }));
    const contactIds = [...new Set(decided.map((d) => d.t?.contact_id).filter(Boolean))];
    const contacts = new Map();
    if (contactIds.length) for (const r of (await db.query('SELECT id, l27_customer_id, l27_team_id FROM contacts WHERE id = ANY($1::bigint[])', [contactIds])).rows) contacts.set(Number(r.id), r);

    const counts = { source: src, in_kustomer: found.length, by_kustomer_status: totals, customers: 0, to_set: 0, to_update: 0, unchanged: 0, kept: 0, cleaners: 0, waiting: 0, duplicates: 0, by_status: { emailed: 0, promised: 0, received: 0, do_not_contact: 0 }, by_match: {} };
    const waiting = [];
    const byTarget = new Map(); // "c:<l27 id>" | "k:<contact id>" -> item
    for (const { f, t } of decided) {
      let target = t;
      if (target?.contact_id) {
        const c = contacts.get(target.contact_id);
        if (!c) target = null;
        else if (c.l27_team_id && !c.l27_customer_id) target = { cleaner: true };
        else if (c.l27_customer_id) target = { l27_customer_id: num(c.l27_customer_id), contact_id: target.contact_id, match: target.match };
      }
      if (target?.cleaner) {
        counts.cleaners++;
        continue;
      }
      if (!target) {
        counts.waiting++;
        if (waiting.length < 100) waiting.push({ kustomer_customer_id: f.kc.id, name: f.kc.name, status: f.status });
        continue;
      }
      const key = target.l27_customer_id ? `c:${target.l27_customer_id}` : `k:${target.contact_id}`;
      const prev = byTarget.get(key);
      if (prev) {
        counts.duplicates++;
        prev.status = strongest(prev.status, f.status);
        prev.customer_ids.push(f.kc.id);
        if (f.updated_at && (!prev.updated_at || f.updated_at > prev.updated_at)) prev.updated_at = f.updated_at;
        continue;
      }
      counts.by_match[target.match] = (counts.by_match[target.match] || 0) + 1;
      byTarget.set(key, { l27_customer_id: target.l27_customer_id || null, contact_id: target.l27_customer_id ? null : target.contact_id, status: f.status, value: f.value, customer_ids: [f.kc.id], updated_at: f.updated_at });
    }

    // What is here already.
    const items = [...byTarget.values()];
    const cust = items.filter((i) => i.l27_customer_id).map((i) => i.l27_customer_id);
    const cont = items.filter((i) => !i.l27_customer_id).map((i) => i.contact_id);
    const here = new Map();
    if (cust.length) for (const r of (await db.query('SELECT * FROM google_review_status WHERE l27_customer_id = ANY($1::bigint[])', [cust])).rows) here.set(`c:${r.l27_customer_id}`, r);
    if (cont.length) for (const r of (await db.query('SELECT * FROM google_review_status WHERE l27_customer_id IS NULL AND contact_id = ANY($1::bigint[])', [cont])).rows) here.set(`k:${r.contact_id}`, r);
    const todo = [];
    for (const it of items) {
      counts.customers++;
      counts.by_status[it.status]++;
      const cur = here.get(it.l27_customer_id ? `c:${it.l27_customer_id}` : `k:${it.contact_id}`);
      if (!cur) {
        counts.to_set++;
        todo.push({ ...it, existing: null });
      } else if (cur.status == null) {
        // A note only (nobody has set a status): Kustomer's status goes on it, the note stays.
        counts.to_set++;
        todo.push({ ...it, existing: null, note_row: cur });
      } else if (cur.source !== 'kustomer' || cur.updated_by != null) counts.kept++; // set here by someone: theirs stands
      else if (cur.status === it.status) counts.unchanged++;
      else {
        counts.to_update++;
        todo.push({ ...it, existing: cur });
      }
    }
    return { counts, todo, waiting };
  }

  const guard = () => {
    if (!enabled) throw fail(403, 'Importing from Kustomer is switched off');
    if (running) throw fail(409, 'Google review statuses are already being imported');
  };
  const get = (id) => one('SELECT r.*, COALESCE(u.name, u.email) AS created_by_name FROM kustomer_review_runs r LEFT JOIN users u ON u.id = r.created_by WHERE r.id = $1', [id]);

  return {
    isActive: () => running,
    /** Counts, plus the people waiting for a profile (team only: names, no addresses). Changes nothing. */
    async check() {
      const { counts, waiting } = await scan();
      return { ...counts, waiting_people: waiting };
    },
    list: async () => (await db.query('SELECT r.*, COALESCE(u.name, u.email) AS created_by_name FROM kustomer_review_runs r LEFT JOIN users u ON u.id = r.created_by ORDER BY r.id DESC LIMIT 20')).rows,
    /** Set every status Kustomer has that isn't here yet, or that Kustomer has changed since. */
    async start(user) {
      guard();
      running = true;
      const run = await one('INSERT INTO kustomer_review_runs (created_by) VALUES ($1) RETURNING id', [user?.id ?? null]);
      try {
        const { counts, todo } = await scan();
        let set = 0;
        for (let i = 0; i < todo.length; i += batch) {
          await db.tx(async (q) => {
            for (const it of todo.slice(i, i + batch)) {
              const meta = { customer_ids: it.customer_ids, value: it.value, updated_at: it.updated_at };
              if (it.note_row) {
                // Keep who wrote the note, so a roll-back of this run puts the row back as a note only.
                const previous = { status: null, note_only: true, source: it.note_row.source, updated_by: num(it.note_row.updated_by) };
                const r = await q.query(
                  "UPDATE google_review_status SET status = $2, source = 'kustomer', source_meta = $3::jsonb, source_id = $4, import_run_id = $5, updated_by = NULL, updated_at = now() WHERE id = $1 AND status IS NULL RETURNING id",
                  [it.note_row.id, it.status, JSON.stringify({ ...meta, previous }), `kustomer:customer:${it.customer_ids[0]}`, run.id],
                );
                set += r.rows.length;
              } else if (it.existing) {
                // Keep what was there, so a roll-back of this run puts it back.
                const previous = { status: it.existing.status, import_run_id: num(it.existing.import_run_id), source_meta: it.existing.source_meta || null };
                const r = await q.query(
                  "UPDATE google_review_status SET status = $2, source_meta = $3::jsonb, source_id = $4, import_run_id = $5, updated_at = now() WHERE id = $1 AND source = 'kustomer' AND updated_by IS NULL RETURNING id",
                  [it.existing.id, it.status, JSON.stringify({ ...meta, previous }), `kustomer:customer:${it.customer_ids[0]}`, run.id],
                );
                set += r.rows.length;
              } else {
                const r = await q.query(
                  `INSERT INTO google_review_status (l27_customer_id, contact_id, status, source, source_id, source_meta, import_run_id, created_at, updated_at)
                   VALUES ($1, $2, $3, 'kustomer', $4, $5::jsonb, $6, COALESCE($7::timestamptz, now()), now())
                   ON CONFLICT DO NOTHING RETURNING id`,
                  [it.l27_customer_id, it.contact_id, it.status, `kustomer:customer:${it.customer_ids[0]}`, JSON.stringify(meta), run.id, it.updated_at],
                );
                set += r.rows.length;
              }
            }
          });
        }
        await db.query("UPDATE kustomer_review_runs SET status = 'completed', counts = $2::jsonb, finished_at = now() WHERE id = $1", [run.id, JSON.stringify({ ...counts, set })]);
        log('info', 'kustomer google review statuses imported', { run: Number(run.id), set, waiting: counts.waiting, by: user?.id ?? null });
      } catch (err) {
        await db.query("UPDATE kustomer_review_runs SET status = 'failed', last_error = $2, finished_at = now() WHERE id = $1", [run.id, sanitize(err)]).catch(() => {});
        log('error', 'kustomer google review import failed', { run: Number(run.id), error: sanitize(err) });
        throw err;
      } finally {
        running = false;
      }
      return get(run.id);
    },
    /**
     * Undo one run: statuses it set go back to what an earlier import had set, or go (a note
     * that was there before the run stays), except any someone has changed here since (a
     * person's decision stays).
     */
    async rollback(user, id) {
      guard();
      const run = await get(id);
      if (!run) throw fail(404, 'No such import');
      if (run.status === 'rolled_back') throw fail(409, 'Already rolled back');
      const r = await db.tx(async (q) => {
        const rows = (await q.query("SELECT id, source_meta FROM google_review_status WHERE source = 'kustomer' AND import_run_id = $1 AND updated_by IS NULL", [id])).rows;
        let undone = 0;
        for (const row of rows) {
          const prev = row.source_meta?.previous;
          if (prev?.status) await q.query('UPDATE google_review_status SET status = $2, import_run_id = $3, source_meta = $4::jsonb, updated_at = now() WHERE id = $1', [row.id, prev.status, prev.import_run_id, JSON.stringify(prev.source_meta || {})]);
          // It was a note only before this run: the status goes, the note and its writer stay.
          else if (prev?.note_only) await q.query('UPDATE google_review_status SET status = NULL, source = $2, updated_by = (SELECT id FROM users WHERE id = $3), import_run_id = NULL, source_id = NULL, source_meta = NULL, updated_at = now() WHERE id = $1', [row.id, prev.source || 'platform', prev.updated_by ?? null]);
          else await q.query('DELETE FROM google_review_status WHERE id = $1', [row.id]);
          undone++;
        }
        const kept = (await q.query("SELECT count(*)::int AS n FROM google_review_status WHERE source = 'kustomer' AND import_run_id = $1 AND updated_by IS NOT NULL", [id])).rows[0].n;
        return { undone, kept };
      });
      await db.query("UPDATE kustomer_review_runs SET status = 'rolled_back', rolled_back_at = now(), rolled_back_by = $2, rolled_back_rows = $3, kept_rows = $4 WHERE id = $1", [id, user?.id ?? null, r.undone, r.kept]);
      log('info', 'kustomer google review statuses rolled back', { run: Number(id), undone: r.undone, kept: r.kept, by: user?.id ?? null });
      return get(id);
    },
    /** A restart mid-import leaves the run marked failed; importing again picks up the rest. */
    async recover() {
      await db.query("UPDATE kustomer_review_runs SET status = 'failed', last_error = 'Interrupted by a server restart. Import again to set the rest.', finished_at = now() WHERE status = 'running'");
    },
  };
}
