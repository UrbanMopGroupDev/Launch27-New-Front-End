// The cutover from Kustomer: make the inbox's open list match Kustomer's, once, when the team
// moves over.
//
// Before it, the inbox holds two things that don't describe real work:
//   - live conversations that arrived while the team was still answering in Kustomer: open,
//     auto-assigned and past their reply target, although they were handled in Kustomer;
//   - Kustomer's history, imported as done, including the conversations still open there.
//
// Check (changes nothing) and Apply do the same reading:
//   keep   the conversations still open or snoozed in Kustomer. Each is asked from Kustomer
//          again, so one closed there since the export is not kept (asking takes minutes on a
//          real account, so service.js runs Check and Apply in the background and reuses an
//          answer for an hour: a re-check, and Apply after a Check, don't ask twice). With
//          "keep_days", only the ones with a message in the last N days are kept: a real
//          account has thousands that were never closed in Kustomer, and the team's open list
//          there is a search over recent ones. They are
//          opened here in Kustomer's queue, with Kustomer's owner (matched by email, then name,
//          or picked by hand), with no reply target. Snoozed ones come over open and marked.
//   close  every other open or snoozed conversation whose last message is before the cutoff:
//          marked done with no owner and no reply target; its unread notifications are read.
//          Nothing is sent to anyone.
// A conversation with a message at or after the cutoff is left as it is: it is new work.
//
// An opened email conversation takes over the Gmail thread of the live copy it replaces (the
// one the mailbox received while Kustomer was in use), so the customer's next reply lands on
// it and not on the copy that was marked done.
//
// Every change is recorded with what the conversation was before, so the latest cutover can
// be undone; a conversation someone has touched since is left as it is.
import { normalizeEmail, normalizePhone } from '../inbox/normalize.js';
import { OUR_IDENTITIES } from '../inbox/seed.js';
import { MigrationError } from './export.js';
import { openInKustomer } from './dryrun.js';
import * as K from './normalize.js';

const DISPOSITION = { audience: 'Customer', reason: 'Other', outcome: 'No action needed', note: 'Handled in Kustomer before the move' };
const CLOSED_TEXT = 'Marked done at the move from Kustomer: it was handled there';
const LIST_LIMIT = 500;
const lower = (v) => String(v || '').trim().toLowerCase();
const ours = (channel, value) => {
  const v = channel === 'email' ? normalizeEmail(value) : channel === 'sms' ? normalizePhone(value) : null;
  return v && (OUR_IDENTITIES[channel] || []).includes(v) ? v : null;
};

export function createKustomerCutover({ db, getSource, log = () => {}, now = () => Date.now() }) {
  const one = async (q, sql, p) => (await q.query(sql, p)).rows[0] || null;
  const many = async (q, sql, p) => (await q.query(sql, p)).rows;

  // ---- who Kustomer's ids are ----

  /** Read Kustomer's users and queues into kustomer_directory. Returns what couldn't be read. */
  async function refreshDirectory() {
    const src = await Promise.resolve(getSource()).catch(() => null);
    if (!src) return ['Kustomer is not connected here, so its users and queues could not be read'];
    const problems = [];
    for (const [kind, read] of [['user', () => src.source.users()], ['queue', () => src.source.queues()]]) {
      try {
        for (const rec of await read()) {
          const a = rec.attributes || {};
          const name = a.displayName || a.name || [a.firstName, a.lastName].filter(Boolean).join(' ') || null;
          await db.query(
            `INSERT INTO kustomer_directory (kind, kustomer_id, name, email) VALUES ($1,$2,$3,$4)
             ON CONFLICT (kind, kustomer_id) DO UPDATE SET name = EXCLUDED.name, email = EXCLUDED.email, updated_at = now()`,
            [kind, String(rec.id), name, kind === 'user' ? a.email || null : null],
          );
        }
      } catch (err) {
        const denied = err.status === 401 || err.status === 403;
        problems.push(`Kustomer would not list its ${kind}s${denied ? ' (the API key has no read role for them)' : ''}: pick them below`);
      }
    }
    return problems;
  }

  async function directory() {
    const dir = new Map((await many(db, 'SELECT * FROM kustomer_directory')).map((d) => [`${d.kind}:${d.kustomer_id}`, d]));
    const staff = await many(db, 'SELECT id, name, email, active FROM users ORDER BY lower(COALESCE(name, email))');
    const queues = await many(db, 'SELECT id, slug, name FROM queues ORDER BY position, name');
    const staffById = new Map(staff.map((u) => [Number(u.id), u]));
    const queueById = new Map(queues.map((x) => [Number(x.id), x]));
    const byEmail = new Map(staff.map((u) => [normalizeEmail(u.email), u]));
    // A name only decides when one person here has it.
    const byName = new Map();
    for (const u of staff) if (u.name) byName.set(lower(u.name), byName.has(lower(u.name)) ? null : u);
    const queueByName = new Map(queues.map((x) => [lower(x.name), x]));
    const fallback = queues.find((x) => x.slug === 'fallback') || null;
    return {
      staff: staff.map((u) => ({ id: Number(u.id), name: u.name || u.email, active: u.active })),
      queues: queues.map((x) => ({ id: Number(x.id), name: x.name })),
      user(kid) {
        if (!kid) return null;
        const d = dir.get(`user:${kid}`);
        let u = d?.portal_id ? staffById.get(Number(d.portal_id)) : null;
        let how = u ? 'picked' : null;
        if (!u && d?.email && byEmail.get(normalizeEmail(d.email))) [u, how] = [byEmail.get(normalizeEmail(d.email)), 'email'];
        if (!u && d?.name && byName.get(lower(d.name))) [u, how] = [byName.get(lower(d.name)), 'name'];
        return { kustomer_id: kid, kustomer_name: d?.name || null, id: u ? Number(u.id) : null, name: u ? u.name || u.email : null, how };
      },
      queue(kid) {
        const d = kid ? dir.get(`queue:${kid}`) : null;
        let x = d?.portal_id ? queueById.get(Number(d.portal_id)) : null;
        let how = x ? 'picked' : null;
        if (!x && d?.name && queueByName.get(lower(d.name))) [x, how] = [queueByName.get(lower(d.name)), 'name'];
        // No queue in Kustomer, or one not found here: the Default Queue, as for unrouted mail.
        if (!x && fallback) [x, how] = [fallback, kid ? 'default' : 'none'];
        return { kustomer_id: kid || null, kustomer_name: d?.name || null, id: x ? Number(x.id) : null, name: x?.name || null, how };
      },
    };
  }

  // ---- what to keep open ----

  /** Kustomer's conversation as it is right now (null when it can't be read). */
  async function fresh(src, id) {
    try {
      const rec = await src.source.conversation(id);
      return rec ? K.conversation(rec) : null;
    } catch {
      return null;
    }
  }

  /**
   * The conversations to keep open: imported ones Kustomer had as open or snoozed, each asked
   * from Kustomer again so the answer is as of now.
   */
  // known: Kustomer's answers already read a moment ago (Kustomer id -> its conversation), filled
  // in as this reads more. onProgress({ done, total }) after each conversation.
  // since: only conversations with a message at or after it are kept (and asked about); an
  // older one still open in Kustomer was never closed there, and stays done here, in the history.
  async function keepList(exclude = [], { known = null, onProgress = null, since = null } = {}) {
    const every = await many(
      db,
      `SELECT c.id, c.source_id, c.subject, c.channel, c.status, c.their_identity, c.our_identity, c.thread_key, c.last_message_at, co.name AS contact_name,
              c.source_meta->>'status' AS k_status, c.source_meta->'assigned_users' AS k_users, c.source_meta->>'queue' AS k_queue, c.source_meta->>'snooze_until' AS k_snooze
       FROM conversations c LEFT JOIN contacts co ON co.id = c.contact_id
       WHERE c.source = 'kustomer' AND lower(c.source_meta->>'status') IN ('open', 'snoozed')
       ORDER BY c.last_message_at DESC NULLS LAST, c.id DESC`,
    );
    const stored = since ? every.filter((c) => c.last_message_at && new Date(c.last_message_at) >= since) : every;
    const src = stored.length ? await Promise.resolve(getSource()).catch(() => null) : null;
    const dir = await directory();
    const skip = new Set(exclude.map(Number));
    const rows = [];
    let closedSince = 0;
    let unverified = 0;
    let asked = 0;
    onProgress?.({ done: 0, total: stored.length });
    for (const c of stored) {
      let now = known?.get(String(c.source_id)) || null;
      if (!now && src?.source.conversation) {
        now = await fresh(src, c.source_id);
        if (now && known) known.set(String(c.source_id), now);
      }
      onProgress?.({ done: ++asked, total: stored.length });
      if (!now) unverified++;
      const state = now ? { status: now.status, users: now.assigned_users, queue: now.queue, snooze: now.snooze_until } : { status: c.k_status, users: c.k_users || [], queue: c.k_queue, snooze: c.k_snooze };
      if (!openInKustomer(state.status)) {
        closedSince++; // done in Kustomer since the export: not kept
        continue;
      }
      rows.push({
        id: Number(c.id),
        kustomer_id: c.source_id,
        contact_name: c.contact_name,
        subject: c.subject,
        channel: c.channel,
        status: c.status,
        their_identity: c.their_identity,
        our_identity: c.our_identity,
        thread_key: c.thread_key,
        last_message_at: c.last_message_at,
        verified: !!now,
        snoozed: lower(state.status) === 'snoozed',
        snooze_until: state.snooze || null,
        kustomer: { status: state.status, assigned_users: state.users || [], queue: state.queue || null, snooze_until: state.snooze || null },
        owner: dir.user((state.users || [])[0] || null),
        queue: dir.queue(state.queue || null),
        excluded: skip.has(Number(c.id)),
      });
    }
    return { rows, closed_since: closedSince, unverified, dir, not_recent: every.length - stored.length };
  }

  const tally = (rows, key) => {
    const m = new Map();
    for (const r of rows) {
      const k = key(r);
      const e = m.get(k) || { name: k, n: 0, late: 0 };
      e.n += r.n ?? 1;
      e.late += r.late ?? 0;
      m.set(k, e);
    }
    return [...m.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  };

  const CLOSE_WHERE = "c.status IN ('open', 'snoozed') AND COALESCE(c.last_message_at, c.created_at) < $1 AND NOT (c.id = ANY($2::bigint[]))";

  /** Is the import up to date with Kustomer? What the cutover reads is only as fresh as that. */
  async function syncState() {
    const exp = await one(db, 'SELECT id, status, COALESCE(started_at, created_at) AS started_at, finished_at FROM kustomer_export_jobs ORDER BY id DESC LIMIT 1');
    const dry = await one(db, 'SELECT id, status, created_at, finished_at, results FROM kustomer_dry_runs ORDER BY id DESC LIMIT 1');
    const done = await one(db, "SELECT COALESCE(started_at, created_at) AS started_at FROM kustomer_export_jobs WHERE status = 'completed' ORDER BY id DESC LIMIT 1");
    const problems = [];
    if (exp && ['queued', 'running', 'paused'].includes(exp.status)) problems.push('An export from Kustomer is still running or paused: let it finish first');
    if (!dry || dry.status !== 'completed') problems.push('Run the dry run (step 3), then import (step 4), before the cutover');
    else {
      if (exp?.status === 'completed' && exp.finished_at && new Date(exp.finished_at) > new Date(dry.created_at)) problems.push('The latest export finished after the dry run started: run the dry run again, then import');
      const waiting = (dry.results?.new_conversations || 0) + (dry.results?.updated_conversations || 0);
      const imp = await one(db, 'SELECT status FROM kustomer_import_runs WHERE dry_run_id = $1 ORDER BY id DESC LIMIT 1', [dry.id]);
      if (waiting > 0 && imp?.status !== 'completed') problems.push(`${waiting.toLocaleString('en-CA')} conversations from the latest dry run are not imported yet: import them first (step 4)`);
    }
    return { ready: !problems.length, problems, last_export_started_at: done?.started_at || null };
  }

  // "Keep open only what had a message in the last N days", counted back from now. Empty: all.
  const daysOf = (v) => {
    if (v == null || v === '') return null;
    const d = Number(v);
    if (!Number.isInteger(d) || d < 1 || d > 3650) throw new MigrationError(400, 'Days to keep open: a whole number from 1 to 3650, or empty for everything open in Kustomer');
    return d;
  };
  const sinceOf = (days) => (days ? new Date(now() - days * 86_400_000) : null);

  const cutoffOf = (v) => {
    const t = v ? new Date(v) : new Date();
    if (Number.isNaN(t.getTime())) throw new MigrationError(400, 'Pick a date and time for the cutoff');
    if (t.getTime() > Date.now() + 60_000) throw new MigrationError(400, 'The cutoff cannot be in the future');
    return t;
  };

  /** What a cutover would do (reads only, apart from refreshing Kustomer's user and queue names). */
  async function check({ cutoff_at = null, exclude = [], keep_days = null, known = null, onProgress = null } = {}) {
    const days = daysOf(keep_days);
    const sync = await syncState();
    // No time given: when the last finished export began. Nothing after that is in the import,
    // so anything newer is new work.
    const cutoff = cutoffOf(cutoff_at || sync.last_export_started_at);
    const directoryProblems = await refreshDirectory();
    const keep = await keepList(exclude, { known, onProgress, since: sinceOf(days) });
    const kept = keep.rows.filter((r) => !r.excluded);
    const keepIds = kept.map((r) => r.id);
    const closing = await many(
      db,
      `SELECT COALESCE(qu.name, 'No queue') AS queue, COALESCE(u.name, u.email, 'Unassigned') AS owner, COALESCE(c.source, 'live') AS source,
              count(*)::int AS n, count(*) FILTER (WHERE c.sla_breached_at IS NOT NULL)::int AS late
       FROM conversations c LEFT JOIN queues qu ON qu.id = c.queue_id LEFT JOIN users u ON u.id = c.owner_id
       WHERE ${CLOSE_WHERE} GROUP BY 1, 2, 3`,
      [cutoff, keepIds],
    );
    const newer = await one(db, "SELECT count(*)::int AS n FROM conversations c WHERE c.status IN ('open', 'snoozed') AND COALESCE(c.last_message_at, c.created_at) >= $1 AND NOT (c.id = ANY($2::bigint[]))", [cutoff, keepIds]);
    // Kustomer ids on the kept conversations that nobody here answers to yet.
    const pending = (list, pick) => {
      const m = new Map();
      for (const r of list) {
        const x = pick(r);
        if (!x?.kustomer_id) continue;
        const e = m.get(x.kustomer_id) || { ...x, conversations: 0 };
        e.conversations++;
        m.set(x.kustomer_id, e);
      }
      return [...m.values()];
    };
    return {
      cutoff_at: cutoff.toISOString(),
      keep_days: days,
      sync,
      warnings: [
        ...directoryProblems,
        ...(keep.unverified ? [`${keep.unverified} of the conversations to keep open could not be checked with Kustomer just now: they are listed as the last export saw them`] : []),
      ],
      close: {
        total: closing.reduce((s, r) => s + r.n, 0),
        late: closing.reduce((s, r) => s + r.late, 0),
        by_queue: tally(closing, (r) => r.queue),
        by_owner: tally(closing, (r) => r.owner),
        from_kustomer: closing.filter((r) => r.source === 'kustomer').reduce((s, r) => s + r.n, 0),
      },
      keep: {
        total: kept.length,
        closed_since_export: keep.closed_since,
        // Open in Kustomer with no message in the days asked for: not kept, they stay done here.
        not_recent: keep.not_recent,
        rows: keep.rows.slice(0, LIST_LIMIT).map((r) => ({ id: r.id, contact_name: r.contact_name, subject: r.subject, channel: r.channel, status: r.status, last_message_at: r.last_message_at, verified: r.verified, snoozed: r.snoozed, snooze_until: r.snooze_until, owner: r.owner, queue: r.queue, excluded: r.excluded })),
        by_queue: tally(kept, (r) => r.queue.name || 'No queue'),
        by_owner: tally(kept, (r) => r.owner?.name || (r.owner ? 'Not matched yet' : 'Unassigned')),
        users: pending(keep.rows, (r) => r.owner),
        queues: pending(keep.rows, (r) => r.queue),
      },
      newer: newer.n,
      staff: keep.dir.staff,
      queues: keep.dir.queues,
    };
  }

  /** Pick by hand who a Kustomer user is here, or which queue a Kustomer queue is (null: back to the automatic match). */
  async function map(user, { kind, kustomer_id, portal_id = null } = {}) {
    if (!['user', 'queue'].includes(kind) || !kustomer_id) throw new MigrationError(400, 'Pick a Kustomer user or queue');
    const id = portal_id == null || portal_id === '' ? null : Number(portal_id);
    if (id != null && !(await one(db, `SELECT 1 FROM ${kind === 'user' ? 'users' : 'queues'} WHERE id = $1`, [id]))) throw new MigrationError(400, kind === 'user' ? 'No such person' : 'No such queue');
    await db.query(
      `INSERT INTO kustomer_directory (kind, kustomer_id, portal_id) VALUES ($1,$2,$3)
       ON CONFLICT (kind, kustomer_id) DO UPDATE SET portal_id = EXCLUDED.portal_id, updated_at = now()`,
      [kind, String(kustomer_id), id],
    );
    await db.query('INSERT INTO audit_log (actor_id, action, object_type, object_id, detail) VALUES ($1,$2,$3,$4,$5::jsonb)', [user?.id ?? null, 'kustomer.cutover_mapped', 'kustomer_directory', `${kind}:${kustomer_id}`, JSON.stringify({ portal_id: id })]);
    return { kind, kustomer_id: String(kustomer_id), portal_id: id };
  }

  // The live copy of an email conversation Kustomer also holds: the conversation the mailbox
  // received (same Message-ID), about to be marked done. Its Gmail thread goes to the kept one.
  async function liveCopies(ids, cutoff) {
    if (!ids.length) return new Map();
    const rows = await many(
      db,
      `SELECT DISTINCT ON (k.conversation_id) k.conversation_id AS conv, lc.id AS twin, lc.thread_key, lc.our_identity
       FROM messages k
       JOIN messages l ON l.channel = 'email' AND l.meta->>'message_id' = k.meta->>'message_id' AND l.conversation_id <> k.conversation_id
       JOIN conversations lc ON lc.id = l.conversation_id AND lc.source IS NULL AND lc.channel = 'email' AND lc.thread_key IS NOT NULL
        AND COALESCE(lc.last_message_at, lc.created_at) < $2
       WHERE k.conversation_id = ANY($1::bigint[]) AND k.channel = 'email' AND k.meta->>'message_id' IS NOT NULL
       ORDER BY k.conversation_id, l.created_at DESC`,
      [ids, cutoff],
    );
    return new Map(rows.map((r) => [Number(r.conv), r]));
  }

  // Our own address or number on a kept conversation, from its last message, when it is one we send from.
  async function ourSide(conv) {
    if (conv.our_identity || !['email', 'sms'].includes(conv.channel)) return null;
    const last = await one(db, "SELECT direction, from_addr, to_addr FROM messages WHERE conversation_id = $1 AND kind = 'message' ORDER BY created_at DESC, id DESC LIMIT 1", [conv.id]);
    return last ? ours(conv.channel, last.direction === 'out' ? last.from_addr : last.to_addr) : null;
  }

  const BEFORE = `jsonb_build_object('status', c.status, 'owner_id', c.owner_id, 'queue_id', c.queue_id, 'done_at', c.done_at, 'snooze_until', c.snooze_until,
    'sla_due_at', c.sla_due_at, 'sla_breached_at', c.sla_breached_at, 'sla_warned_at', c.sla_warned_at, 'awaiting_reply_since', c.awaiting_reply_since,
    'disposition', c.disposition, 'routed_by', c.routed_by, 'thread_key', c.thread_key, 'our_identity', c.our_identity, 'their_identity', c.their_identity, 'source_meta', c.source_meta)`;

  async function apply(user, { cutoff_at = null, exclude = [], force = false, keep_days = null, known = null, onProgress = null } = {}) {
    const days = daysOf(keep_days);
    const cutoff = cutoffOf(cutoff_at);
    const sync = await syncState();
    if (!sync.ready && !force) throw new MigrationError(409, `${sync.problems[0]}. Tick "apply anyway" to go ahead with what is imported now.`);
    await refreshDirectory();
    const keep = await keepList(exclude, { known, onProgress, since: sinceOf(days) });
    const kept = keep.rows.filter((r) => !r.excluded);
    const keepIds = kept.map((r) => r.id);
    const copies = await liveCopies(keepIds, cutoff);
    for (const r of kept) r.ours = await ourSide(r);
    const at = new Date();
    const run = await db.tx(async (q) => {
      const made = await one(q, 'INSERT INTO kustomer_cutover_runs (cutoff_at, applied_at, created_by) VALUES ($1,$2,$3) RETURNING *', [cutoff, at, user?.id ?? null]);
      // 1. Everything else from before the cutoff: done, nobody's, no reply target.
      await q.query(`INSERT INTO kustomer_cutover_changes (run_id, conversation_id, action, before) SELECT $3, c.id, 'closed', ${BEFORE} FROM conversations c WHERE ${CLOSE_WHERE}`, [cutoff, keepIds, made.id]);
      const closed = await many(
        q,
        `UPDATE conversations c SET status = 'done', done_at = $2, owner_id = NULL, snooze_until = NULL, sla_due_at = NULL, sla_breached_at = NULL, sla_warned_at = NULL,
                awaiting_reply_since = NULL, disposition = COALESCE(c.disposition, $3::jsonb), updated_at = $2
         FROM kustomer_cutover_changes x WHERE x.run_id = $1 AND x.action = 'closed' AND x.conversation_id = c.id
         RETURNING c.id, (x.before->>'sla_breached_at') IS NOT NULL AS late`,
        [made.id, at, JSON.stringify(DISPOSITION)],
      );
      await q.query(
        `INSERT INTO messages (conversation_id, kind, body, meta, created_at)
         SELECT x.conversation_id, 'event', $2, $3::jsonb, $4 FROM kustomer_cutover_changes x WHERE x.run_id = $1 AND x.action = 'closed'`,
        [made.id, CLOSED_TEXT, JSON.stringify({ type: 'cutover', cutover_run: Number(made.id) }), at],
      );
      const read = await many(q, "UPDATE notifications n SET read_at = $2 FROM kustomer_cutover_changes x WHERE x.run_id = $1 AND x.action = 'closed' AND n.conversation_id = x.conversation_id AND n.read_at IS NULL RETURNING n.id", [made.id, at]);
      // 2. What is open in Kustomer: open here, in its queue, with its owner.
      let threads = 0;
      for (const r of kept) {
        await q.query(`INSERT INTO kustomer_cutover_changes (run_id, conversation_id, action, before) SELECT $2, c.id, 'opened', ${BEFORE} FROM conversations c WHERE c.id = $1`, [r.id, made.id]);
        const copy = copies.get(r.id);
        if (copy && !r.thread_key) {
          await q.query("INSERT INTO kustomer_cutover_changes (run_id, conversation_id, action, before) VALUES ($1,$2,'thread',$3::jsonb) ON CONFLICT DO NOTHING", [made.id, copy.twin, JSON.stringify({ thread_key: copy.thread_key, given_to: r.id })]);
          await q.query('UPDATE conversations SET thread_key = NULL WHERE id = $1', [copy.twin]);
          threads++;
        }
        const theirs = (r.channel === 'email' ? normalizeEmail(r.their_identity) : r.channel === 'sms' ? normalizePhone(r.their_identity) : null) || r.their_identity;
        await q.query(
          `UPDATE conversations SET status = 'open', done_at = NULL, snooze_until = NULL, queue_id = $2, owner_id = $3, sla_due_at = NULL, sla_breached_at = NULL,
                  sla_warned_at = NULL, awaiting_reply_since = NULL, routed_by = 'Open in Kustomer at the move', their_identity = $4,
                  thread_key = COALESCE(thread_key, $5), our_identity = COALESCE(our_identity, $6),
                  source_meta = COALESCE(source_meta, '{}'::jsonb) || $7::jsonb, updated_at = $8
           WHERE id = $1`,
          [
            r.id,
            r.queue.id,
            r.owner?.id ?? null,
            theirs,
            r.thread_key ? null : copy?.thread_key || null,
            copy?.our_identity || r.ours || null,
            JSON.stringify({ status: r.kustomer.status, assigned_users: r.kustomer.assigned_users, queue: r.kustomer.queue, snooze_until: r.kustomer.snooze_until, cutover: { run: Number(made.id), snoozed: r.snoozed, snooze_until: r.snooze_until } }),
            at,
          ],
        );
        const who = r.owner?.name ? `assigned to ${r.owner.name}` : r.owner ? `unassigned (${r.owner.kustomer_name || 'its Kustomer owner'} is not matched to anyone here)` : 'unassigned';
        const snooze = r.snoozed ? `. Snoozed in Kustomer${r.snooze_until ? ` until ${new Date(r.snooze_until).toLocaleString('en-CA', { timeZone: 'America/Toronto', dateStyle: 'medium', timeStyle: 'short' })}` : ''}` : '';
        await q.query("INSERT INTO messages (conversation_id, kind, body, meta, created_at) VALUES ($1,'event',$2,$3::jsonb,$4)", [r.id, `Open in Kustomer at the move: ${r.queue.name || 'no queue'}, ${who}${snooze}`, JSON.stringify({ type: 'cutover', cutover_run: Number(made.id), snoozed: r.snoozed || undefined }), at]);
      }
      const counts = { closed: closed.length, late_cleared: closed.filter((c) => c.late).length, notifications_read: read.length, opened: kept.length, snoozed: kept.filter((r) => r.snoozed).length, unassigned: kept.filter((r) => !r.owner?.id).length, threads, closed_in_kustomer_since_export: keep.closed_since, excluded: keep.rows.length - kept.length, keep_days: days, not_recent: keep.not_recent, forced: !sync.ready };
      await q.query('INSERT INTO audit_log (actor_id, action, object_type, object_id, detail) VALUES ($1,$2,$3,$4,$5::jsonb)', [user?.id ?? null, 'kustomer.cutover_applied', 'kustomer_cutover', String(made.id), JSON.stringify({ cutoff_at: cutoff.toISOString(), ...counts })]);
      return one(q, 'UPDATE kustomer_cutover_runs SET counts = $2::jsonb WHERE id = $1 RETURNING *', [made.id, JSON.stringify(counts)]);
    });
    log('info', 'kustomer cutover applied', { run: Number(run.id), ...run.counts, by: user?.id ?? null });
    return run;
  }

  const ts = (k) => `(x.before->>'${k}')::timestamptz`;
  /** Undo the latest cutover: every conversation it changed goes back to what it was, unless someone has touched it since. */
  async function undo(user, id) {
    const run = await one(db, 'SELECT * FROM kustomer_cutover_runs WHERE id = $1', [id]);
    if (!run) throw new MigrationError(404, 'No such cutover');
    if (run.status !== 'applied') throw new MigrationError(409, 'Already undone');
    const latest = await one(db, "SELECT id FROM kustomer_cutover_runs WHERE status = 'applied' ORDER BY id DESC LIMIT 1");
    if (Number(latest.id) !== Number(run.id)) throw new MigrationError(409, 'Only the latest cutover can be undone');
    const out = await db.tx(async (q) => {
      // Untouched since: still stamped with the cutover's own time.
      const back = await many(
        q,
        `UPDATE conversations c SET status = x.before->>'status', owner_id = (x.before->>'owner_id')::bigint, queue_id = (x.before->>'queue_id')::bigint,
                done_at = ${ts('done_at')}, snooze_until = ${ts('snooze_until')}, sla_due_at = ${ts('sla_due_at')}, sla_breached_at = ${ts('sla_breached_at')},
                sla_warned_at = ${ts('sla_warned_at')}, awaiting_reply_since = ${ts('awaiting_reply_since')},
                disposition = NULLIF(x.before->'disposition', 'null'::jsonb), routed_by = x.before->>'routed_by', thread_key = x.before->>'thread_key',
                our_identity = x.before->>'our_identity', their_identity = x.before->>'their_identity',
                source_meta = NULLIF(x.before->'source_meta', 'null'::jsonb), updated_at = now()
         FROM kustomer_cutover_changes x
         WHERE x.run_id = $1 AND x.action IN ('closed', 'opened') AND x.conversation_id = c.id AND c.updated_at = $2
         RETURNING c.id, x.action`,
        [run.id, run.applied_at],
      );
      const ids = back.map((b) => Number(b.id));
      // A Gmail thread goes back to the live copy when the conversation that took it was put back.
      // (A live copy put back above already has it; this is for one that was left as it is.)
      await q.query(
        `UPDATE conversations c SET thread_key = x.before->>'thread_key' FROM kustomer_cutover_changes x
         WHERE x.run_id = $1 AND x.action = 'thread' AND x.conversation_id = c.id AND c.thread_key IS NULL AND (x.before->>'given_to')::bigint = ANY($2::bigint[])`,
        [run.id, ids],
      );
      await q.query("DELETE FROM messages WHERE conversation_id = ANY($1::bigint[]) AND kind = 'event' AND meta->>'type' = 'cutover' AND meta->>'cutover_run' = $2", [ids, String(run.id)]);
      const total = Number((await one(q, "SELECT count(*)::int AS n FROM kustomer_cutover_changes WHERE run_id = $1 AND action IN ('closed', 'opened')", [run.id])).n);
      const undone = { reopened: back.filter((b) => b.action === 'closed').length, put_back_to_done: back.filter((b) => b.action === 'opened').length, kept_as_changed_since: total - back.length };
      await q.query('INSERT INTO audit_log (actor_id, action, object_type, object_id, detail) VALUES ($1,$2,$3,$4,$5::jsonb)', [user?.id ?? null, 'kustomer.cutover_undone', 'kustomer_cutover', String(run.id), JSON.stringify(undone)]);
      return one(q, "UPDATE kustomer_cutover_runs SET status = 'undone', undone_at = now(), undone_by = $2, undone = $3::jsonb WHERE id = $1 RETURNING *", [run.id, user?.id ?? null, JSON.stringify(undone)]);
    });
    log('info', 'kustomer cutover undone', { run: Number(out.id), ...out.undone, by: user?.id ?? null });
    return out;
  }

  return {
    check,
    map,
    apply,
    undo,
    list: () => many(db, 'SELECT r.*, COALESCE(u.name, u.email) AS created_by_name, COALESCE(v.name, v.email) AS undone_by_name FROM kustomer_cutover_runs r LEFT JOIN users u ON u.id = r.created_by LEFT JOIN users v ON v.id = r.undone_by ORDER BY r.id DESC LIMIT 10'),
  };
}
