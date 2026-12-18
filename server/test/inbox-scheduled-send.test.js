// Schedule send (docs/inbox-scheduled-send.md): an email or text written now and sent at a time the person picks. It is
// held like any message (Undo send), until that time: reschedule, send now, cancel; a failure is never silent.
import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { seed, UM } from '../src/inbox/seed.js';
import * as svc from '../src/inbox/service.js';
import { SEND_HOLD_MS, createOutbox, listScheduled, reschedule, sendNow, unsend } from '../src/inbox/outbox.js';
import { createApp } from '../src/app.js';

const min = (d, m) => new Date(d.getTime() + m * 60_000);
const hours = (d, h) => min(d, h * 60);
// A whole minute, as the picker gives it.
const t0 = () => { const d = new Date(); d.setUTCSeconds(0, 0); return d; };

describe('Schedule send: the picked time, the outbox, reschedule, send now, cancel', () => {
  let db;
  let agent;
  let other;
  let n = 0;
  const sent = [];
  let refuse = null;
  const connectors = {
    email: { name: 'test', send: async (m) => { if (refuse) throw new Error(refuse); sent.push(m); return { id: `e${sent.length}`, message_id: `<e${sent.length}@test.example>`, thread_key: `t${sent.length}` }; } },
    sms: { name: 'test', send: async (m) => { if (refuse) throw new Error(refuse); sent.push(m); return { id: `s${sent.length}` }; } },
  };
  const hold = { connectors, holdMs: SEND_HOLD_MS };
  let outbox;
  const msg = async (id) => (await db.query('SELECT * FROM messages WHERE id = $1', [id])).rows[0];
  const conv = async (id) => (await db.query('SELECT * FROM conversations WHERE id = $1', [id])).rows[0];
  const holds = async (id) => (await db.query('SELECT * FROM outbound_holds WHERE message_id = $1', [id])).rows;
  const audits = async (id, action) => (await db.query("SELECT * FROM audit_log WHERE object_type = 'conversation' AND object_id = $1 AND action = $2 ORDER BY id", [String(id), action])).rows;
  const textIn = async () => {
    n += 1;
    const from = `+1613556${String(1000 + n)}`;
    const r = await db.tx((q) => svc.ingestInbound(q, { channel: 'sms', from, to: UM.smsOttawa, body: 'Hello' }));
    return { id: r.conversationId, from };
  };
  const emailIn = async () => {
    n += 1;
    const from = `sched${n}@example.com`;
    const r = await db.tx((q) => svc.ingestInbound(q, { channel: 'email', from, from_name: 'Ada Example', to: UM.info, subject: 'Monday', body: 'What time on Monday?', thread_key: `gm:${from}` }));
    return { id: r.conversationId, from };
  };

  before(async () => {
    db = await openDb();
    await seed(db);
    agent = (await db.query("INSERT INTO users (email, name, role, presence) VALUES ('sched-agent@example.com','Kim Example','agent','offline') RETURNING *")).rows[0];
    other = (await db.query("INSERT INTO users (email, name, role, presence) VALUES ('sched-other@example.com','Sam Example','agent','offline') RETURNING *")).rows[0];
    outbox = createOutbox({ db, connectors });
  });
  after(() => db.close());
  // Each test starts with nothing waiting, so a later clock only sends that test's own messages.
  beforeEach(async () => {
    await db.query("UPDATE messages SET delivery_state = 'cancelled' WHERE delivery_state = 'scheduled'");
    await db.query('DELETE FROM outbound_holds');
  });

  test('a text scheduled for tomorrow is saved, not sent, and says who scheduled it and when', async () => {
    const { id } = await textIn();
    const now = t0();
    const at = hours(now, 24);
    const before = sent.length;
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Reminder: Monday 8 am, two cleaners', send_at: at.toISOString() }, { ...hold, now }));
    assert.equal(m.delivery_state, 'scheduled');
    assert.equal(m.meta.send_at, at.toISOString());
    assert.equal(m.meta.scheduled_for, at.toISOString());
    assert.equal(m.meta.scheduled_by, 'Kim Example');
    assert.equal(m.meta.scheduled_at, now.toISOString());
    assert.equal(sent.length, before);
    assert.equal(new Date((await holds(m.id))[0].send_at).toISOString(), at.toISOString());
    const log = await audits(id, 'message.scheduled');
    assert.equal(Number(log.at(-1).actor_id), Number(agent.id));
    assert.equal(log.at(-1).detail.send_at, at.toISOString());
    assert.equal(log.at(-1).detail.picked, true);
    // Not after the usual 60 seconds, nor an hour before its time.
    await outbox.release({ now: min(now, 2) });
    await outbox.release({ now: hours(now, 23) });
    assert.equal(sent.length, before);
    assert.equal((await msg(m.id)).delivery_state, 'scheduled');
    // Nothing counts it as a reply until it goes.
    assert.ok((await conv(id)).awaiting_reply_since, 'still waiting for our reply');
  });

  test('at its time it is sent once, and then counts as the reply', async () => {
    const { id, from } = await textIn();
    const now = t0();
    const at = hours(now, 20);
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'See you Monday', send_at: at.toISOString() }, { ...hold, now }));
    const before = sent.length;
    assert.equal(await outbox.release({ now: at }), 1);
    assert.equal(sent.length, before + 1);
    assert.equal(sent.at(-1).to, from);
    assert.equal(sent.at(-1).body, 'See you Monday');
    const done = await msg(m.id);
    assert.equal(done.delivery_state, 'sent');
    assert.ok(done.meta.sent_at);
    assert.equal(done.meta.scheduled_for, at.toISOString(), 'still says when it was scheduled for');
    assert.equal((await holds(m.id)).length, 0);
    assert.equal((await conv(id)).awaiting_reply_since, null);
    assert.equal(await outbox.release({ now: hours(at, 1) }), 0);
    assert.equal(sent.length, before + 1, 'never twice');
    assert.equal((await audits(id, 'message.sent')).length, 1);
  });

  test('an email is scheduled the same way, with its subject, signature and thread', async () => {
    const { id, from } = await emailIn();
    const now = t0();
    const at = hours(now, 30);
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'We arrive between 8 and 9.', send_at: at.toISOString() }, { ...hold, now }));
    assert.equal(m.channel, 'email');
    assert.equal(m.delivery_state, 'scheduled');
    const before = sent.length;
    await outbox.release({ now: at });
    assert.equal(sent.length, before + 1);
    assert.equal(sent.at(-1).to, from);
    assert.equal(sent.at(-1).subject, 'Re: Monday');
    assert.equal(sent.at(-1).thread.key, `gm:${from}`);
    assert.match(sent.at(-1).body, /We arrive between 8 and 9\./);
    assert.equal((await msg(m.id)).delivery_state, 'sent');
  });

  test('a time in the past, a time that is not a time, and one too far ahead are refused; nothing is saved', async () => {
    const { id } = await textIn();
    const now = t0();
    const count = async () => Number((await db.query("SELECT count(*) AS c FROM messages WHERE conversation_id = $1 AND direction = 'out'", [id])).rows[0].c);
    await assert.rejects(db.tx((q) => svc.reply(q, agent, id, { body: 'x', send_at: hours(now, -1).toISOString() }, { ...hold, now })), /has passed/);
    await assert.rejects(db.tx((q) => svc.reply(q, agent, id, { body: 'x', send_at: new Date(now.getTime() + 20_000).toISOString() }, { ...hold, now })), /has passed/);
    await assert.rejects(db.tx((q) => svc.reply(q, agent, id, { body: 'x', send_at: 'next week sometime' }, { ...hold, now })), /Pick a date and time/);
    await assert.rejects(db.tx((q) => svc.reply(q, agent, id, { body: 'x', send_at: hours(now, 24 * 91).toISOString() }, { ...hold, now })), /within the next 90 days/);
    assert.equal(await count(), 0);
  });

  test('without a picked time a reply is the usual 60-second hold, unchanged', async () => {
    const { id } = await textIn();
    const now = new Date();
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'On our way' }, { ...hold, now }));
    assert.equal(m.meta.send_at, new Date(now.getTime() + 60_000).toISOString());
    assert.equal(m.meta.scheduled_for, undefined);
    await assert.rejects(db.tx((q) => reschedule(q, agent, id, m.id, hours(now, 5).toISOString(), { now })), /already on its way/);
    await assert.rejects(db.tx((q) => sendNow(q, agent, id, m.id, { now })), /already on its way/);
    const before = sent.length;
    await outbox.release({ now: new Date(now.getTime() + 60_000) });
    assert.equal(sent.length, before + 1);
  });

  test('Reschedule moves it: not sent at the old time, sent at the new one; anyone on the team can; audited', async () => {
    const { id } = await textIn();
    const now = t0();
    const first = hours(now, 10);
    const later = hours(now, 34);
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Reminder', send_at: first.toISOString() }, { ...hold, now }));
    const moved = await db.tx((q) => reschedule(q, other, id, m.id, later.toISOString(), { now: hours(now, 1) }));
    assert.equal(moved.meta.send_at, later.toISOString());
    assert.equal(moved.meta.scheduled_for, later.toISOString());
    assert.equal(moved.meta.rescheduled_by, 'Sam Example');
    assert.equal(moved.meta.scheduled_by, 'Kim Example', 'who scheduled it first is kept');
    const before = sent.length;
    await outbox.release({ now: first });
    await outbox.release({ now: hours(first, 2) });
    assert.equal(sent.length, before, 'not at the old time');
    assert.equal((await holds(m.id)).length, 1, 'what it will send is kept');
    await outbox.release({ now: later });
    assert.equal(sent.length, before + 1);
    const log = await audits(id, 'message.rescheduled');
    assert.equal(log.length, 1);
    assert.equal(Number(log[0].actor_id), Number(other.id));
    assert.equal(log[0].detail.from_time, first.toISOString());
    assert.equal(log[0].detail.send_at, later.toISOString());
    // Once it has gone, it can't be moved.
    await assert.rejects(db.tx((q) => reschedule(q, agent, id, m.id, hours(later, 5).toISOString(), { now: later })), /already gone/);
  });

  test('Reschedule to the past is refused and the message keeps its time', async () => {
    const { id } = await textIn();
    const now = t0();
    const at = hours(now, 10);
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Reminder', send_at: at.toISOString() }, { ...hold, now }));
    await assert.rejects(db.tx((q) => reschedule(q, agent, id, m.id, hours(now, -2).toISOString(), { now })), /has passed/);
    assert.equal((await msg(m.id)).meta.send_at, at.toISOString());
  });

  test('a message whose time was moved while the outbox was picking it up is not sent early', async () => {
    const { id } = await textIn();
    const now = t0();
    const at = hours(now, 3);
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Reminder', send_at: at.toISOString() }, { ...hold, now }));
    // The hold row still says the old time (as the outbox read it a moment ago); the message says the new one.
    await db.query("UPDATE messages SET meta = meta || $2::jsonb WHERE id = $1", [m.id, JSON.stringify({ send_at: hours(at, 5).toISOString() })]);
    const before = sent.length;
    await outbox.release({ now: at });
    assert.equal(sent.length, before);
    assert.equal((await msg(m.id)).delivery_state, 'scheduled');
    assert.equal((await holds(m.id)).length, 1);
  });

  test('Send now puts it in the usual 60-second wait, with Unsend, then it goes', async () => {
    const { id } = await textIn();
    const now = t0();
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Reminder', send_at: hours(now, 40).toISOString() }, { ...hold, now }));
    const at = min(now, 5);
    const going = await db.tx((q) => sendNow(q, other, id, m.id, { now: at }));
    assert.equal(going.meta.send_at, new Date(at.getTime() + 60_000).toISOString());
    assert.equal(going.meta.send_now, true);
    assert.equal(going.meta.send_now_by, 'Sam Example');
    const before = sent.length;
    await outbox.release({ now: new Date(at.getTime() + 30_000) });
    assert.equal(sent.length, before, 'still in its 60 seconds');
    await outbox.release({ now: new Date(at.getTime() + 60_000) });
    assert.equal(sent.length, before + 1);
    assert.equal((await audits(id, 'message.send_now')).length, 1);
    // And one sent now can still be unsent in those 60 seconds.
    const m2 = await db.tx((q) => svc.reply(q, agent, id, { body: 'Second', send_at: hours(now, 40).toISOString() }, { ...hold, now }));
    await db.tx((q) => sendNow(q, agent, id, m2.id, { now: at }));
    const un = await db.tx((q) => unsend(q, agent, id, m2.id, { now: new Date(at.getTime() + 20_000) }));
    assert.equal(un.message.delivery_state, 'cancelled');
    await outbox.release({ now: hours(now, 41) });
    assert.equal(sent.length, before + 1);
  });

  test('Cancel: never sent, the text comes back for editing, audited with who cancelled', async () => {
    const { id } = await textIn();
    const now = t0();
    const at = hours(now, 24);
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Reminder for Monday', send_at: at.toISOString() }, { ...hold, now }));
    const out = await db.tx((q) => unsend(q, other, id, m.id, { now: hours(now, 2) }));
    assert.equal(out.message.delivery_state, 'cancelled');
    assert.equal(out.typed, 'Reminder for Monday');
    assert.equal(out.message.meta.unsent_by, 'Sam Example');
    const before = sent.length;
    await outbox.release({ now: hours(at, 1) });
    assert.equal(sent.length, before);
    assert.equal((await holds(m.id)).length, 0);
    const log = await audits(id, 'message.unsent');
    assert.equal(Number(log[0].actor_id), Number(other.id));
    assert.equal(log[0].detail.was_scheduled_for, at.toISOString());
  });

  test('a send that fails at its time is marked not sent with the reason, and the person who scheduled it is told', async () => {
    const { id } = await textIn();
    const now = t0();
    const at = hours(now, 12);
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Reminder', send_at: at.toISOString() }, { ...hold, now }));
    refuse = 'The number is not reachable';
    try {
      await outbox.release({ now: at });
    } finally {
      refuse = null;
    }
    const failed = await msg(m.id);
    assert.equal(failed.delivery_state, 'failed');
    assert.equal(failed.meta.note, 'The number is not reachable');
    assert.equal(failed.meta.typed, 'Reminder', 'the text is kept, to try again');
    const bell = (await db.query("SELECT * FROM notifications WHERE user_id = $1 AND kind = 'send_failed' AND conversation_id = $2", [agent.id, id])).rows;
    assert.equal(bell.length, 1);
    assert.match(bell[0].text, /Your scheduled text to .* was not sent: The number is not reachable/);
    // It is not tried again by itself.
    const before = sent.length;
    await outbox.release({ now: hours(at, 1) });
    assert.equal(sent.length, before);
  });

  test('a number that texts STOP before the time gets nothing', async () => {
    const { id, from } = await textIn();
    const now = t0();
    const at = hours(now, 12);
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Reminder', send_at: at.toISOString() }, { ...hold, now }));
    await db.query("UPDATE contact_identities SET opted_out = true WHERE kind = 'phone' AND value = $1", [from]);
    const before = sent.length;
    await outbox.release({ now: at });
    assert.equal(sent.length, before);
    const failed = await msg(m.id);
    assert.equal(failed.delivery_state, 'failed');
    assert.match(failed.meta.note, /replied STOP/);
  });

  test('a restart loses nothing: a new outbox sends what came due', async () => {
    const { id } = await textIn();
    const now = t0();
    const at = hours(now, 6);
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Reminder', send_at: at.toISOString() }, { ...hold, now }));
    const fresh = createOutbox({ db, connectors });
    const before = sent.length;
    await fresh.release({ now: hours(at, 2) });
    assert.equal(sent.length, before + 1);
    assert.equal((await msg(m.id)).delivery_state, 'sent');
  });

  test('the list of scheduled messages: only those still waiting for a picked time, soonest first', async () => {
    const a = await textIn();
    const b = await textIn();
    const now = t0();
    const late = await db.tx((q) => svc.reply(q, agent, a.id, { body: 'Later one', send_at: hours(now, 30).toISOString() }, { ...hold, now }));
    const soon = await db.tx((q) => svc.reply(q, other, b.id, { body: 'Sooner one', send_at: hours(now, 4).toISOString() }, { ...hold, now }));
    await db.tx((q) => svc.reply(q, agent, b.id, { body: 'A usual send' }, { ...hold, now })); // the 60 s hold: not listed
    const gone = await db.tx((q) => svc.reply(q, agent, a.id, { body: 'Sent now', send_at: hours(now, 9).toISOString() }, { ...hold, now }));
    await db.tx((q) => sendNow(q, agent, a.id, gone.id, { now })); // on its way: not listed
    const list = await listScheduled(db);
    assert.deepEqual(list.map((r) => Number(r.id)), [Number(soon.id), Number(late.id)]);
    assert.equal(list[0].scheduled_by, 'Sam Example');
    assert.equal(list[0].preview, 'Sooner one');
    assert.equal(list[0].to_addr, b.from);
  });
});

describe('Schedule send through the portal (routes)', () => {
  let db;
  let server;
  let base;
  let cookie;
  let app;
  const sent = [];
  const config = { l27BaseUrl: 'https://l27.invalid', sessionSecret: 's', production: true, notificationsMode: 'live', adminEmails: 'boss@urbanmop.ca' };
  const fetchImpl = async (url) => (url.endsWith('/latest/login') ? Response.json({ bearer: 'tok' }) : Response.json([]));
  const connectors = { sms: { name: 'test', send: async (m) => { sent.push(m); return { id: `r${sent.length}` }; } } };
  const api = async (path, body, method = body ? 'POST' : 'GET') => {
    const res = await fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  const inHours = (h) => { const d = new Date(Date.now() + h * 3_600_000); d.setUTCSeconds(0, 0); return d; };

  before(async () => {
    db = await openDb();
    await seed(db);
    app = createApp(config, { fetchImpl, db, connectors, startOutbox: false });
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'boss@urbanmop.ca', password: 'x' }) });
    cookie = res.headers.get('set-cookie').split(';')[0];
  });
  after(async () => {
    server.close();
    await db.close();
  });

  test('schedule, see it in the list, reschedule, send now, and it goes after the 60 seconds', async () => {
    const r = await db.tx((q) => svc.ingestInbound(q, { channel: 'sms', from: '+16135550170', to: UM.smsOttawa, body: 'Hi' }));
    const id = r.conversationId;
    const at = inHours(26);
    const posted = await api(`/api/conversations/${id}/messages`, { body: 'Reminder: Monday at 8', send_at: at.toISOString() });
    assert.equal(posted.status, 201);
    assert.equal(posted.body.delivery_state, 'scheduled');
    assert.equal(posted.body.meta.scheduled_for, at.toISOString());
    assert.equal(sent.length, 0);

    const list = await api('/api/scheduled-messages');
    assert.equal(list.status, 200);
    assert.ok(list.body.server_time);
    assert.equal(list.body.messages.length, 1);
    assert.equal(list.body.messages[0].id, Number(posted.body.id));
    assert.equal(list.body.messages[0].conversation_id, Number(id));
    assert.equal(list.body.messages[0].mine, true);
    assert.equal(list.body.messages[0].send_at, at.toISOString());

    const later = inHours(50);
    const moved = await api(`/api/conversations/${id}/messages/${posted.body.id}/reschedule`, { send_at: later.toISOString() });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.message.meta.send_at, later.toISOString());
    const past = await api(`/api/conversations/${id}/messages/${posted.body.id}/reschedule`, { send_at: inHours(-3).toISOString() });
    assert.equal(past.status, 400);
    assert.match(past.body.error, /has passed/);

    await app.locals.outbox.release({ now: new Date(at.getTime() + 60_000) });
    assert.equal(sent.length, 0, 'not at the first time');

    const now = await api(`/api/conversations/${id}/messages/${posted.body.id}/send-now`, {});
    assert.equal(now.status, 200);
    assert.ok(Math.abs(Date.parse(now.body.message.meta.send_at) - Date.now() - 60_000) < 5_000, 'the usual 60 seconds');
    assert.equal((await api('/api/scheduled-messages')).body.messages.length, 0);
    await app.locals.outbox.release({ now: new Date(Date.now() + 61_000) });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body, 'Reminder: Monday at 8');
    const again = await api(`/api/conversations/${id}/messages/${posted.body.id}/send-now`, {});
    assert.equal(again.status, 409);
  });

  test('a past time is refused by the route, and Cancel (unsend) works a day ahead', async () => {
    const r = await db.tx((q) => svc.ingestInbound(q, { channel: 'sms', from: '+16135550171', to: UM.smsOttawa, body: 'Hi' }));
    const id = r.conversationId;
    const bad = await api(`/api/conversations/${id}/messages`, { body: 'Too late', send_at: inHours(-1).toISOString() });
    assert.equal(bad.status, 400);
    const ok = await api(`/api/conversations/${id}/messages`, { body: 'Reminder', send_at: inHours(24).toISOString() });
    assert.equal(ok.status, 201);
    const un = await api(`/api/conversations/${id}/messages/${ok.body.id}/unsend`, {});
    assert.equal(un.status, 200);
    assert.equal(un.body.typed, 'Reminder');
    const before = sent.length;
    await app.locals.outbox.release({ now: inHours(30) });
    assert.equal(sent.length, before);
  });
});
