// Undo send (docs/inbox-undo-send.md). Every email and text the team sends from the platform waits 60 seconds before it
// goes: the message is saved as "scheduled" with what will be sent (outbound_holds, migration 0070), shows in the
// conversation with a countdown and Unsend, and the outbox sends it when the time is up. Unsend in those 60 seconds
// cancels it for good; after that it has gone and can't be recalled.
//
// Exactly one of "send" and "unsend" wins: each moves the message out of "scheduled" in one UPDATE that only matches
// while it is still scheduled, so a cancelled message is never handed to Gmail or the SMS provider, and a sent one is never
// marked cancelled. A message is claimed ("sending") before the provider is called; if the server stops in that moment
// it is marked "failed" with a note to check, never sent twice.
//
// States: scheduled (waiting) -> sending -> sent | queued | failed | sandbox | not_connected; scheduled -> cancelled (unsent).
import { json } from '../db/index.js';
import { sendOutbound } from './channels.js';
import { afterReplySent, audit, InboxError, notify, resultMeta, scheduledTime } from './service.js';

/** How long every message waits before it goes. Always on; there is no setting. */
export const SEND_HOLD_MS = 60_000;
/** How often the outbox looks for messages whose time is up. */
export const RELEASE_EVERY_MS = 2_000;
/** A message still "sending" this long after it was claimed: the server stopped mid-send. */
const STUCK_MS = 5 * 60_000;

const one = async (q, sql, p) => (await q.query(sql, p)).rows[0] || null;
const many = async (q, sql, p) => (await q.query(sql, p)).rows;
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v) || {};

/** Keep what will be sent with the held message. Files are kept as base64 until it goes. */
export async function holdOutbound(q, { messageId, sendAt, kind, payload }) {
  const files = (payload.attachments || []).map((f) => ({ filename: f.filename, type: f.type, data: Buffer.from(f.data).toString('base64') }));
  await q.query('INSERT INTO outbound_holds (message_id, send_at, kind, payload) VALUES ($1,$2,$3,$4::jsonb)', [messageId, sendAt.toISOString(), kind, json({ ...payload, attachments: files })]);
}

const restore = (payload) => ({ ...payload, attachments: (payload.attachments || []).map((f) => ({ ...f, data: Buffer.from(f.data, 'base64') })) });

/**
 * Unsend a held message: only while it is still waiting and its time is not up. Returns the cancelled message and
 * what was typed (to put back in the reply box). Refused once it has gone.
 */
export async function unsend(q, user, convId, messageId, { now = new Date() } = {}) {
  const by = user.name || user.email || 'someone';
  const msg = await one(
    q,
    `UPDATE messages m SET delivery_state = 'cancelled', meta = COALESCE(m.meta, '{}'::jsonb) || $4::jsonb
     WHERE m.id = $1 AND m.conversation_id = $2 AND m.delivery_state = 'scheduled'
       AND EXISTS (SELECT 1 FROM outbound_holds h WHERE h.message_id = m.id AND h.send_at > $3)
     RETURNING *`,
    [messageId, convId, now.toISOString(), json({ unsent_by: by, unsent_by_id: user.id ?? null, unsent_at: now.toISOString(), note: `Unsent by ${by}` })],
  );
  if (!msg) {
    const was = await one(q, 'SELECT delivery_state FROM messages WHERE id = $1 AND conversation_id = $2', [messageId, convId]);
    if (!was) throw new InboxError(404, 'Message not found');
    if (was.delivery_state === 'cancelled') throw new InboxError(409, 'This message was already unsent.');
    throw new InboxError(409, 'Too late to unsend: this message has already gone.');
  }
  await q.query('DELETE FROM outbound_holds WHERE message_id = $1', [messageId]);
  await audit(q, user.id, 'message.unsent', 'conversation', convId, { message_id: msg.id, channel: msg.channel, to: msg.to_addr, ...(parse(msg.meta).scheduled_for ? { was_scheduled_for: parse(msg.meta).scheduled_for } : {}) });
  const meta = parse(msg.meta);
  return { message: msg, typed: typeof meta.typed === 'string' ? meta.typed : null };
}

/** A message waiting for a time someone picked (Schedule send), not the 60 seconds every message waits. */
const WAITING_ON_PICKED_TIME = "m.delivery_state = 'scheduled' AND m.meta ? 'scheduled_for' AND NOT m.meta ? 'send_now'";

const goneOrNot = async (q, convId, messageId) => {
  const was = await one(q, 'SELECT delivery_state, meta FROM messages WHERE id = $1 AND conversation_id = $2', [messageId, convId]);
  if (!was) return new InboxError(404, 'Message not found');
  if (was.delivery_state === 'cancelled') return new InboxError(409, 'This message was cancelled.');
  if (was.delivery_state === 'scheduled') return new InboxError(409, 'This message is already on its way: unsend it instead.');
  return new InboxError(409, 'Too late: this message has already gone.');
};

/**
 * Move a scheduled message to another time (docs/inbox-scheduled-send.md). Only while it is still waiting for the time
 * someone picked. The message row is changed first, in one UPDATE, so sending and rescheduling can't both win.
 */
export async function reschedule(q, user, convId, messageId, sendAt, { now = new Date() } = {}) {
  const at = scheduledTime(sendAt, now);
  const by = user.name || user.email || 'someone';
  const before = await one(q, "SELECT meta->>'send_at' AS send_at FROM messages WHERE id = $1 AND conversation_id = $2", [messageId, convId]);
  const msg = await one(
    q,
    `UPDATE messages m SET meta = m.meta || $3::jsonb WHERE m.id = $1 AND m.conversation_id = $2 AND ${WAITING_ON_PICKED_TIME} RETURNING *`,
    [messageId, convId, json({ send_at: at.toISOString(), scheduled_for: at.toISOString(), rescheduled_by: by, rescheduled_at: now.toISOString() })],
  );
  if (!msg) throw await goneOrNot(q, convId, messageId);
  await q.query('UPDATE outbound_holds SET send_at = $2 WHERE message_id = $1', [messageId, at.toISOString()]);
  await audit(q, user.id, 'message.rescheduled', 'conversation', convId, { message_id: msg.id, channel: msg.channel, to: msg.to_addr, from_time: before?.send_at || null, send_at: at.toISOString() });
  return msg;
}

/**
 * Send a scheduled message now: it joins the usual 60-second wait (holdMs), so it shows the countdown and Unsend like
 * any message just sent.
 */
export async function sendNow(q, user, convId, messageId, { holdMs = SEND_HOLD_MS, now = new Date() } = {}) {
  const at = new Date(now.getTime() + holdMs);
  const by = user.name || user.email || 'someone';
  const msg = await one(
    q,
    `UPDATE messages m SET meta = m.meta || $3::jsonb WHERE m.id = $1 AND m.conversation_id = $2 AND ${WAITING_ON_PICKED_TIME} RETURNING *`,
    [messageId, convId, json({ send_at: at.toISOString(), send_now: true, send_now_by: by, send_now_at: now.toISOString() })],
  );
  if (!msg) throw await goneOrNot(q, convId, messageId);
  await q.query('UPDATE outbound_holds SET send_at = $2 WHERE message_id = $1', [messageId, at.toISOString()]);
  await audit(q, user.id, 'message.send_now', 'conversation', convId, { message_id: msg.id, channel: msg.channel, to: msg.to_addr, was_scheduled_for: parse(msg.meta).scheduled_for || null });
  return msg;
}

/**
 * Every message waiting for its picked time, soonest first, with who it goes to. where / params: the caller's rule
 * for which conversations this person may see (params start at $1).
 */
export async function listScheduled(q, { where = 'TRUE', params = [] } = {}) {
  return many(
    q,
    `SELECT m.id, m.conversation_id, m.channel, m.to_addr, m.subject, left(m.body, 200) AS preview, m.meta->>'send_at' AS send_at,
            m.meta->>'scheduled_by' AS scheduled_by, m.meta->>'scheduled_at' AS scheduled_at, m.author_id, ct.name AS contact_name
       FROM messages m JOIN conversations c ON c.id = m.conversation_id LEFT JOIN contacts ct ON ct.id = c.contact_id
      WHERE ${WAITING_ON_PICKED_TIME} AND ${where}
      ORDER BY (m.meta->>'send_at')::timestamptz, m.id LIMIT 300`,
    params,
  );
}

/**
 * Sends held messages when their time is up. db: the database (each step its own transaction); connectors: the same
 * (guarded) connectors the routes use. Call release() every few seconds; start() does that.
 */
export function createOutbox({ db, connectors = {}, log = () => {}, every = RELEASE_EVERY_MS }) {
  let running = null;

  // Claim it: from here nobody can unsend it, and nobody else sends it.
  const claim = (id, now) => db.tx(async (q) => {
    // The time is checked again here, on the message itself: one moved to a later time a moment ago (Reschedule) waits.
    const m = await one(q, `UPDATE messages SET delivery_state = 'sending' WHERE id = $1 AND delivery_state = 'scheduled'
      AND COALESCE((meta->>'send_at')::timestamptz, '-infinity'::timestamptz) <= $2 RETURNING *`, [id, now.toISOString()]);
    if (!m) {
      // Unsent in the meantime (or already done): nothing to send. One still waiting (rescheduled) keeps what it will send.
      await q.query("DELETE FROM outbound_holds WHERE message_id = $1 AND NOT EXISTS (SELECT 1 FROM messages WHERE id = $1 AND delivery_state IN ('scheduled', 'sending'))", [id]);
      return null;
    }
    const hold = await one(q, 'UPDATE outbound_holds SET claimed_at = $2 WHERE message_id = $1 RETURNING *', [id, now.toISOString()]);
    return hold ? { msg: m, hold } : null;
  });

  async function sendOne(id, now) {
    const claimed = await claim(id, now);
    if (!claimed) return null;
    const { msg, hold } = claimed;
    const payload = restore(parse(hold.payload));
    let result;
    // Someone who texted STOP in the meantime gets nothing.
    const stopped = msg.channel === 'sms' ? await one(db, "SELECT 1 FROM contact_identities WHERE kind = 'phone' AND value = $1 AND opted_out UNION ALL SELECT 1 FROM sms_opt_outs WHERE phone = $1 LIMIT 1", [msg.to_addr]) : null;
    if (stopped) result = { state: 'failed', provider: null, note: `${msg.to_addr} replied STOP, so this text was not sent.` };
    else result = await sendOutbound(payload, connectors);
    await db.tx(async (q) => {
      const done = await one(q, `UPDATE messages SET delivery_state = $2, external_id = COALESCE($3, external_id), meta = COALESCE(meta, '{}'::jsonb) || $4::jsonb
        WHERE id = $1 RETURNING *`, [msg.id, result.state, result.external_id || null, json({ ...resultMeta(result), sent_at: new Date().toISOString() })]);
      await q.query('DELETE FROM outbound_holds WHERE message_id = $1', [msg.id]);
      await afterReplySent(q, done, result, { clearDraft: false });
      if (!['sent', 'sandbox', 'queued', 'delivered'].includes(result.state) && done.author_id) {
        await notify(q, done.author_id, 'send_failed', done.conversation_id, `Your ${parse(done.meta).scheduled_for ? 'scheduled ' : ''}${done.channel === 'sms' ? 'text' : 'email'} to ${done.to_addr} was not sent${result.note ? `: ${String(result.note).slice(0, 200)}` : ''}`);
      }
    });
    return result.state;
  }

  // Claimed, then the server stopped before it finished: we can't tell whether it went, so it is never sent again.
  async function settleStuck(now) {
    const stuck = await many(db, "SELECT h.message_id FROM outbound_holds h JOIN messages m ON m.id = h.message_id WHERE m.delivery_state = 'sending' AND h.claimed_at < $1", [new Date(now.getTime() - STUCK_MS).toISOString()]);
    for (const { message_id: id } of stuck) {
      await db.tx(async (q) => {
        const m = await one(q, `UPDATE messages SET delivery_state = 'failed', meta = COALESCE(meta, '{}'::jsonb) || $2::jsonb WHERE id = $1 AND delivery_state = 'sending' RETURNING *`,
          [id, json({ note: 'The portal restarted while this was being sent, so it may or may not have gone. Check with the person before sending it again.' })]);
        await q.query('DELETE FROM outbound_holds WHERE message_id = $1', [id]);
        if (m?.author_id) await notify(q, m.author_id, 'send_failed', m.conversation_id, `Check whether your ${m.channel === 'sms' ? 'text' : 'email'} to ${m.to_addr} went: the portal restarted while sending it`);
      });
      log('warn', 'held message left mid-send; marked failed', { message: Number(id) });
    }
  }

  /** Send every held message whose time is up (oldest first). Returns how many were tried. One run at a time. */
  async function release({ now = new Date() } = {}) {
    if (running) return running;
    running = (async () => {
      await settleStuck(now);
      const due = await many(db, "SELECT h.message_id FROM outbound_holds h JOIN messages m ON m.id = h.message_id WHERE h.send_at <= $1 AND m.delivery_state = 'scheduled' ORDER BY h.send_at, h.message_id LIMIT 50", [now.toISOString()]);
      let n = 0;
      for (const { message_id: id } of due) {
        try {
          if (await sendOne(id, now)) n += 1;
        } catch (err) {
          log('error', 'held message not sent', { message: Number(id), error: err.message });
        }
      }
      return n;
    })().finally(() => { running = null; });
    return running;
  }

  let timer = null;
  function start() {
    if (timer) return;
    timer = setInterval(() => { release().catch((err) => log('error', 'outbox failed', { error: err.message })); }, every);
    timer.unref?.();
  }
  function stop() {
    clearInterval(timer);
    timer = null;
  }
  return { release, start, stop };
}
