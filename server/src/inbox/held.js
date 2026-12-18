// "Still on it?": a nudge for an open conversation its owner hasn't touched for a while.
//
// The clock is the last time the conversation moved on our side or theirs: the owner wrote,
// noted, or did something on it (anything they authored), it was assigned to them or came back
// from a snooze, or the person wrote in. So a fresh reply from a customer never counts as
// "held", and "Still on it" (an event the owner authors) starts the hour again.
//
// Gentle by design: only while the owner is Available, at most once an hour per conversation,
// and supervisors hear about it only past held_escalate_minutes (default three hours).
// Settings: held_alert_minutes (60; 0 = off), held_escalate_minutes (180; 0 = off).
// An empty conversation someone started isn't work (HAS_CONTENT): it is never nudged about.

import { HAS_CONTENT } from './workforce.js';

export const LAST_TOUCH_SQL = `GREATEST(c.created_at, COALESCE((
  SELECT max(m.created_at) FROM messages m
  WHERE m.conversation_id = c.id
    AND (m.author_id = c.owner_id OR m.direction = 'in' OR (m.kind = 'event' AND m.meta->>'type' IN ('assigned', 'woken')))
), c.created_at))`;

const mins = (n) => `${Number(n)} minutes`;

/** When the owner last touched an open conversation (see above), or null. */
export async function lastTouch(q, convId) {
  const r = await q.query(`SELECT ${LAST_TOUCH_SQL} AS at FROM conversations c WHERE c.id = $1 AND c.status = 'open' AND c.owner_id IS NOT NULL`, [convId]);
  return r.rows[0]?.at || null;
}

/**
 * One pass (from the worker's tick): nudge owners, tell supervisors about long ones.
 * Returns { nudged, escalated } (conversation ids).
 */
export async function checkHeld(q, { now = new Date(), settings = {}, supervisors = [], notify }) {
  const alert = Number(settings.held_alert_minutes ?? 60);
  const escalate = Number(settings.held_escalate_minutes ?? 180);
  const out = { nudged: [], escalated: [] };
  if (!(alert > 0) && !(escalate > 0)) return out;
  const rows = (
    await q.query(
      `SELECT c.id, c.owner_id, c.held_nudged_at, c.held_escalated_at, u.name AS owner_name, u.email AS owner_email, t.at AS touched
       FROM conversations c JOIN users u ON u.id = c.owner_id
       CROSS JOIN LATERAL (SELECT ${LAST_TOUCH_SQL} AS at) t
       WHERE c.status = 'open' AND ${HAS_CONTENT} AND u.active AND u.presence = 'available'
         AND t.at <= $1::timestamptz - $2::interval`,
      [now, mins(Math.min(...[alert, escalate].filter((n) => n > 0)))],
    )
  ).rows;
  const nudges = new Map(); // owner -> [conversation ids]
  const long = [];
  for (const r of rows) {
    const held = (now - new Date(r.touched)) / 60_000;
    if (alert > 0 && held >= alert && (!r.held_nudged_at || now - new Date(r.held_nudged_at) >= alert * 60_000)) {
      await q.query('UPDATE conversations SET held_nudged_at = $2 WHERE id = $1', [r.id, now]);
      // A line in the conversation, which the team scorecard counts (scorecard.js). It is no one's
      // action, so it doesn't count as touching the conversation.
      await q.query("INSERT INTO messages (conversation_id, kind, body, meta, created_at) VALUES ($1, 'event', $2, $3::jsonb, $4)", [
        r.id,
        `Asked ${r.owner_name || r.owner_email} if they're still on it`,
        JSON.stringify({ type: 'held_nudge', owner: Number(r.owner_id) }),
        now,
      ]);
      nudges.set(Number(r.owner_id), [...(nudges.get(Number(r.owner_id)) || []), Number(r.id)]);
      out.nudged.push(Number(r.id));
    }
    if (escalate > 0 && held >= escalate && (!r.held_escalated_at || new Date(r.held_escalated_at) < new Date(r.touched))) {
      await q.query('UPDATE conversations SET held_escalated_at = $2 WHERE id = $1', [r.id, now]);
      long.push(r);
      out.escalated.push(Number(r.id));
    }
  }
  // One notice each: about the conversation when it is one, a summary when there are several
  // (e.g. the first pass after this was switched on), so nobody's bell fills up.
  const span = (m) => (m >= 120 ? `${Math.floor(m / 60)} hours` : m >= 60 ? 'an hour' : `${m} minutes`);
  for (const [owner, ids] of nudges) {
    if (ids.length === 1) await notify(q, owner, 'held', ids[0], `This conversation has been with you for over ${span(alert)}. Still on it?`);
    else await q.query("INSERT INTO notifications (user_id, kind, text, link) VALUES ($1, 'held', $2, '/inbox?view=mine')", [owner, `${ids.length} of your conversations have had nothing done on them for over ${span(alert)}. Still on them? Snooze or finish the ones you can.`]);
  }
  for (const s of supervisors) {
    const theirs = long.filter((r) => Number(r.owner_id) !== Number(s.id));
    if (theirs.length === 1) await notify(q, s.id, 'held_long', theirs[0].id, `${theirs[0].owner_name || theirs[0].owner_email} has had a conversation for over ${span(escalate)} with nothing done on it`);
    else if (theirs.length > 1) await q.query("INSERT INTO notifications (user_id, kind, text, link) VALUES ($1, 'held_long', $2, '/supervisor')", [s.id, `${theirs.length} conversations have had nothing done on them for over ${span(escalate)} (${[...new Set(theirs.map((r) => r.owner_name || r.owner_email))].join(', ')})`]);
  }
  return out;
}
