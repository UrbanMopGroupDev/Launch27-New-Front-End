// Team scorecard (Support › Scorecard, docs/scorecard.md): each person's week from what the inbox
// already records. Weeks run Monday to Sunday, Ottawa time. Nothing here is written anywhere.
//
// - done: conversations they owned that were marked done in the week (merged ones left out).
// - replies: messages they sent (email and text).
// - reply_minutes: the median time from a customer's message to their reply, for replies that
//   answered a customer (clock time, not business hours).
// - done_hours: the median time from the conversation reaching them (assigned, else created) to done.
// - nudges: "Still on it?" asks (held.js) on their conversations.
// - open_now / oldest_open_at: what they hold right now (this week only).
import { getSettings } from './workforce.js';

export const TZ = 'America/Toronto';

/** Monday 00:00 Ottawa time of the week `weeksAgo` before the one `now` is in, and the Monday after. */
async function weekOf(q, now, weeksAgo) {
  const r = (
    await q.query(
      `SELECT (date_trunc('week', $1::timestamptz AT TIME ZONE '${TZ}') - make_interval(weeks => $2::int)) AT TIME ZONE '${TZ}' AS start,
              (date_trunc('week', $1::timestamptz AT TIME ZONE '${TZ}') - make_interval(weeks => $2::int - 1)) AT TIME ZONE '${TZ}' AS "end"`,
      [now, weeksAgo],
    )
  ).rows[0];
  return { start: new Date(r.start).toISOString(), end: new Date(r.end).toISOString() };
}

const num = (v) => (v == null ? null : Math.round(Number(v) * 10) / 10);

/** Each person's numbers for [start, end), keyed by user id. */
export async function weekNumbers(q, { start, end }) {
  const by = new Map();
  const row = (id) => {
    const k = Number(id);
    if (!by.has(k)) by.set(k, { done: 0, replies: 0, reply_minutes: null, done_hours: null, nudges: 0 });
    return by.get(k);
  };
  const done = await q.query(
    `SELECT c.owner_id AS id, count(*)::int AS n,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM c.done_at - GREATEST(c.created_at, COALESCE(a.at, c.created_at))) / 3600) AS hours
       FROM conversations c
       LEFT JOIN LATERAL (SELECT max(m.created_at) AS at FROM messages m
                           WHERE m.conversation_id = c.id AND m.kind = 'event' AND m.meta->>'type' = 'assigned'
                             AND m.meta->>'to' = c.owner_id::text AND m.created_at <= c.done_at) a ON true
      WHERE c.status = 'done' AND c.done_at >= $1 AND c.done_at < $2 AND c.owner_id IS NOT NULL AND c.merged_into_id IS NULL
      GROUP BY c.owner_id`,
    [start, end],
  );
  for (const r of done.rows) Object.assign(row(r.id), { done: r.n, done_hours: num(r.hours) });
  // A reply answers a customer when the message before it in the conversation came in from them.
  const replies = await q.query(
    `WITH m AS (
       SELECT author_id, direction, created_at,
              lag(direction) OVER w AS prev_dir, lag(created_at) OVER w AS prev_at
         FROM messages
        WHERE kind = 'message' AND created_at >= $1::timestamptz - interval '30 days' AND created_at < $2
       WINDOW w AS (PARTITION BY conversation_id ORDER BY created_at, id))
     SELECT author_id AS id, count(*)::int AS n,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM created_at - prev_at) / 60) FILTER (WHERE prev_dir = 'in') AS minutes
       FROM m WHERE direction = 'out' AND author_id IS NOT NULL AND created_at >= $1 AND created_at < $2
      GROUP BY author_id`,
    [start, end],
  );
  for (const r of replies.rows) Object.assign(row(r.id), { replies: r.n, reply_minutes: num(r.minutes) });
  const nudges = await q.query(
    `SELECT (meta->>'owner')::bigint AS id, count(*)::int AS n FROM messages
      WHERE kind = 'event' AND meta->>'type' = 'held_nudge' AND created_at >= $1 AND created_at < $2 GROUP BY 1`,
    [start, end],
  );
  for (const r of nudges.rows) row(r.id).nudges = r.n;
  return by;
}

const EMPTY = { done: 0, replies: 0, reply_minutes: null, done_hours: null, nudges: 0 };

/** Rank by conversations done, then replies; ties share a rank. */
export function rankRows(rows) {
  const sorted = [...rows].sort((a, b) => b.done - a.done || b.replies - a.replies || String(a.name).localeCompare(String(b.name)));
  let rank = 0;
  let prev = null;
  sorted.forEach((r, i) => {
    const key = `${r.done}|${r.replies}`;
    if (key !== prev) rank = i + 1;
    prev = key;
    r.rank = r.done || r.replies ? rank : null; // nothing done: no rank
  });
  return sorted;
}

/**
 * The scorecard for a week (`weeksAgo` 0 = this week, 1 = last week) as `viewer` may see it:
 * the whole team when the board is shared or they lead, else only their own row.
 */
export async function scorecard(q, viewer, { weeksAgo = 0, now = new Date() } = {}) {
  const settings = await getSettings(q);
  const lead = ['supervisor', 'admin'].includes(viewer.role);
  const shared = lead || settings.scorecard_shared !== false;
  const week = await weekOf(q, now, weeksAgo);
  const before = await weekOf(q, now, weeksAgo + 1);
  const cur = await weekNumbers(q, week);
  const prev = await weekNumbers(q, before);
  const open = weeksAgo === 0
    ? new Map((await q.query(
        `SELECT owner_id AS id, count(*)::int AS n, min(created_at) AS oldest FROM conversations
          WHERE status = 'open' AND owner_id IS NOT NULL AND merged_into_id IS NULL GROUP BY owner_id`,
      )).rows.map((r) => [Number(r.id), r]))
    : new Map();
  // The Residential support team: active agents, and anyone else with something this week.
  const users = (await q.query("SELECT id, name, email, role, photo_at FROM users WHERE active IS NOT FALSE AND brand IS DISTINCT FROM 'commercial'")).rows;
  let rows = users
    .filter((u) => u.role === 'agent' || cur.has(Number(u.id)) || open.has(Number(u.id)))
    .map((u) => {
      const id = Number(u.id);
      const o = open.get(id);
      return {
        id,
        name: u.name || u.email,
        photo_at: u.photo_at,
        ...EMPTY,
        ...cur.get(id),
        before: { ...EMPTY, ...prev.get(id) },
        open_now: o ? o.n : weeksAgo === 0 ? 0 : null,
        oldest_open_at: o ? new Date(o.oldest).toISOString() : null,
      };
    });
  rows = rankRows(rows);
  const ranking = settings.scorecard_ranking !== false;
  if (!ranking) for (const r of rows) r.rank = null;
  if (!shared) rows = rows.filter((r) => r.id === Number(viewer.id));
  return { week, before, shared, ranking, timezone: TZ, people: rows, me: Number(viewer.id) };
}
