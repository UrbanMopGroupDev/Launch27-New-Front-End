// Undo send (docs/inbox-undo-send.md): every email and text waits 60 seconds; Unsend in that time means it is never
// delivered; after it, it has gone and can't be recalled.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { seed, UM } from '../src/inbox/seed.js';
import * as svc from '../src/inbox/service.js';
import { SEND_HOLD_MS, createOutbox, unsend } from '../src/inbox/outbox.js';
import { createApp } from '../src/app.js';

const sec = (d, s) => new Date(d.getTime() + s * 1000);

describe('Undo send: the hold, Unsend and the outbox', () => {
  let db;
  let agent;
  let n = 0;
  const sent = [];
  let gate = null; // when set, a send waits for it (to unsend while the provider is being called)
  const connectors = {
    email: { name: 'test', send: async (m) => { if (gate) await gate; sent.push(m); return { id: `e${sent.length}`, message_id: `<e${sent.length}@test.example>`, thread_key: `t${sent.length}` }; } },
    sms: { name: 'test', send: async (m) => { if (gate) await gate; sent.push(m); return { id: `s${sent.length}` }; } },
  };
  const hold = { connectors, holdMs: SEND_HOLD_MS };
  let outbox;
  const msg = async (id) => (await db.query('SELECT * FROM messages WHERE id = $1', [id])).rows[0];
  const conv = async (id) => (await db.query('SELECT * FROM conversations WHERE id = $1', [id])).rows[0];
  const holds = async (id) => (await db.query('SELECT * FROM outbound_holds WHERE message_id = $1', [id])).rows;
  // A text from a new client, so the conversation is waiting for our reply.
  const textIn = async () => {
    n += 1;
    const from = `+1613555${String(1000 + n)}`;
    const r = await db.tx((q) => svc.ingestInbound(q, { channel: 'sms', from, to: UM.smsOttawa, body: 'Can you come Friday?' }));
    return { id: r.conversationId, from };
  };
  const emailIn = async () => {
    n += 1;
    const from = `client${n}@example.com`;
    const r = await db.tx((q) => svc.ingestInbound(q, { channel: 'email', from, from_name: 'Ada Example', to: UM.info, subject: 'Windows', body: 'Can you add the windows?', thread_key: `gm:${from}` }));
    return { id: r.conversationId, from };
  };

  before(async () => {
    db = await openDb();
    await seed(db);
    agent = (await db.query("INSERT INTO users (email, name, role, presence) VALUES ('undo-agent@example.com','Alex Agent','agent','offline') RETURNING *")).rows[0];
    outbox = createOutbox({ db, connectors });
  });
  after(() => db.close());

  test('a reply is held for 60 s: saved as scheduled, nothing handed to the provider, the reply box cleared', async () => {
    const { id } = await textIn();
    await db.query("UPDATE conversations SET draft = 'See you Friday' WHERE id = $1", [id]);
    const t = new Date();
    const before = sent.length;
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'See you Friday' }, { ...hold, now: t }));
    assert.equal(m.delivery_state, 'scheduled');
    assert.equal(m.meta.send_at, sec(t, 60).toISOString());
    assert.equal(m.meta.typed, 'See you Friday');
    assert.equal(sent.length, before, 'not sent yet');
    assert.equal((await holds(m.id)).length, 1);
    const c = await conv(id);
    assert.equal(c.draft, null);
    assert.ok(c.awaiting_reply_since, 'not counted as a reply until it goes');
    assert.equal(c.first_response_at, null);
  });

  test('the outbox sends it when the time is up, once; then the conversation counts it', async () => {
    await outbox.release({ now: sec(new Date(), 3600) }); // the message left waiting by the test before
    const { id, from } = await textIn();
    const t = new Date();
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'On our way' }, { ...hold, now: t }));
    const before = sent.length;
    assert.equal(await outbox.release({ now: sec(t, 59) }), 0, 'not before 60 s');
    assert.equal(sent.length, before);
    assert.equal(await outbox.release({ now: sec(t, 60) }), 1);
    assert.equal(sent.length, before + 1);
    assert.equal(sent.at(-1).to, from);
    assert.equal(sent.at(-1).body, 'On our way');
    const done = await msg(m.id);
    assert.equal(done.delivery_state, 'sent');
    assert.match(done.external_id, /^test:s\d+$/);
    assert.equal((await holds(m.id)).length, 0);
    const c = await conv(id);
    assert.equal(c.awaiting_reply_since, null);
    assert.ok(c.first_response_at);
    assert.equal(c.last_preview, 'On our way');
    // Run again: nothing more goes.
    assert.equal(await outbox.release({ now: sec(t, 120) }), 0);
    assert.equal(sent.length, before + 1);
  });

  test('Unsend in the 60 s: cancelled, the typed text comes back, and it is never delivered', async () => {
    const { id } = await emailIn();
    const t = new Date();
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Yes, we can add them.', channel: 'email' }, { ...hold, now: t }));
    const out = await db.tx((q) => unsend(q, agent, id, m.id, { now: sec(t, 30) }));
    assert.equal(out.typed, 'Yes, we can add them.', 'what was typed, without the signature');
    assert.equal(out.message.delivery_state, 'cancelled');
    assert.equal(out.message.meta.unsent_by, 'Alex Agent');
    const before = sent.length;
    assert.equal(await outbox.release({ now: sec(t, 600) }), 0);
    assert.equal(sent.length, before, 'never handed to Gmail');
    assert.equal((await msg(m.id)).delivery_state, 'cancelled');
    assert.equal((await holds(m.id)).length, 0);
    assert.ok((await conv(id)).awaiting_reply_since, 'still waiting for our reply');
    await assert.rejects(db.tx((q) => unsend(q, agent, id, m.id, { now: sec(t, 31) })), /already unsent/);
  });

  test('after 60 s it can no longer be unsent (and it still goes)', async () => {
    const { id } = await textIn();
    const t = new Date();
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Running 10 minutes late' }, { ...hold, now: t }));
    await assert.rejects(db.tx((q) => unsend(q, agent, id, m.id, { now: sec(t, 60) })), (err) => err.status === 409 && /Too late/.test(err.message));
    assert.equal(await outbox.release({ now: sec(t, 61) }), 1);
    assert.equal((await msg(m.id)).delivery_state, 'sent');
    await assert.rejects(db.tx((q) => unsend(q, agent, id, m.id, { now: sec(t, 30) })), /already gone/);
  });

  test('Unsend while the outbox is sending it is refused: exactly one of the two wins', async () => {
    const { id } = await textIn();
    const t = new Date();
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Confirmed for 9am' }, { ...hold, now: t }));
    let open;
    gate = new Promise((r) => { open = r; });
    const going = outbox.release({ now: sec(t, 60) });
    // Wait until it has been claimed.
    for (let i = 0; i < 50 && (await msg(m.id)).delivery_state !== 'sending'; i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.equal((await msg(m.id)).delivery_state, 'sending');
    await assert.rejects(db.tx((q) => unsend(q, agent, id, m.id, { now: sec(t, 1) })), /already gone/);
    open();
    gate = null;
    assert.equal(await going, 1);
    assert.equal((await msg(m.id)).delivery_state, 'sent');
  });

  test('Unsend wins over a send that starts after it: the claim finds nothing to send', async () => {
    const { id } = await textIn();
    const t = new Date();
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Wrong person' }, { ...hold, now: t }));
    await db.tx((q) => unsend(q, agent, id, m.id, { now: sec(t, 59) }));
    const before = sent.length;
    await outbox.release({ now: sec(t, 60) });
    assert.equal(sent.length, before);
    assert.equal((await msg(m.id)).delivery_state, 'cancelled');
  });

  test('someone who texts STOP during the 60 s gets nothing; the sender is told', async () => {
    const { id, from } = await textIn();
    const t = new Date();
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Reminder: Friday 9am' }, { ...hold, now: t }));
    await db.query("UPDATE contact_identities SET opted_out = true WHERE kind = 'phone' AND value = $1", [from]);
    const before = sent.length;
    await outbox.release({ now: sec(t, 60) });
    assert.equal(sent.length, before);
    const done = await msg(m.id);
    assert.equal(done.delivery_state, 'failed');
    assert.match(done.meta.note, /replied STOP/);
    const bell = (await db.query("SELECT * FROM notifications WHERE user_id = $1 AND kind = 'send_failed' AND conversation_id = $2", [agent.id, id])).rows;
    assert.equal(bell.length, 1);
  });

  test('a provider refusal after the hold is shown on the message and in the sender\'s bell', async () => {
    const { id } = await textIn();
    const t = new Date();
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Hello' }, { ...hold, now: t }));
    const refusing = createOutbox({ db, connectors: { sms: { name: 'test', send: async () => { throw new Error('Number not reachable'); } } } });
    await refusing.release({ now: sec(t, 60) });
    const done = await msg(m.id);
    assert.equal(done.delivery_state, 'failed');
    assert.equal(done.meta.note, 'Number not reachable');
    assert.equal((await db.query("SELECT 1 FROM notifications WHERE user_id = $1 AND kind = 'send_failed' AND conversation_id = $2", [agent.id, id])).rows.length, 1);
  });

  test('an email\'s files are kept with it and go out unchanged', async () => {
    const { id } = await emailIn();
    const t = new Date();
    const data = Buffer.from('%PDF-1.4 quote');
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'The quote is attached.', channel: 'email', attachments: [{ filename: 'quote.pdf', type: 'application/pdf', data: data.toString('base64') }] }, { ...hold, now: t }));
    assert.deepEqual(m.meta.attachments, [{ filename: 'quote.pdf', type: 'application/pdf', size: data.length }]);
    await outbox.release({ now: sec(t, 60) });
    const out = sent.at(-1);
    assert.equal(out.channel, 'email');
    assert.equal(out.attachments.length, 1);
    assert.ok(Buffer.isBuffer(out.attachments[0].data));
    assert.ok(out.attachments[0].data.equals(data));
    assert.equal(out.thread.inReplyTo !== undefined, true);
    const c = await conv(id);
    assert.equal(c.thread_key, `gm:${(await msg(m.id)).to_addr}`, 'stays on the customer\'s thread');
  });

  test('what is typed in the reply box during the 60 s stays there after it goes', async () => {
    const { id } = await textIn();
    const t = new Date();
    await db.tx((q) => svc.reply(q, agent, id, { body: 'First' }, { ...hold, now: t }));
    await db.query("UPDATE conversations SET draft = 'Second, half written' WHERE id = $1", [id]);
    await outbox.release({ now: sec(t, 60) });
    assert.equal((await conv(id)).draft, 'Second, half written');
  });

  test('held messages go oldest first', async () => {
    const a = await textIn();
    const b = await textIn();
    const t = new Date();
    await db.tx((q) => svc.reply(q, agent, b.id, { body: 'second' }, { ...hold, now: sec(t, 1) }));
    await db.tx((q) => svc.reply(q, agent, a.id, { body: 'first' }, { ...hold, now: t }));
    const before = sent.length;
    assert.equal(await outbox.release({ now: sec(t, 61) }), 2);
    assert.deepEqual(sent.slice(before).map((m) => m.body), ['first', 'second']);
  });

  test('a send the server stopped in the middle of is marked to check, never sent again', async () => {
    const { id } = await textIn();
    const t = new Date();
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Half sent' }, { ...hold, now: t }));
    await db.query("UPDATE messages SET delivery_state = 'sending' WHERE id = $1", [m.id]);
    await db.query('UPDATE outbound_holds SET claimed_at = $2 WHERE message_id = $1', [m.id, sec(t, 60).toISOString()]);
    const before = sent.length;
    await outbox.release({ now: sec(t, 120) });
    assert.equal((await msg(m.id)).delivery_state, 'sending', 'not yet: it may still be going');
    await outbox.release({ now: sec(t, 60 + 6 * 60) });
    const done = await msg(m.id);
    assert.equal(done.delivery_state, 'failed');
    assert.match(done.meta.note, /may or may not have gone/);
    assert.equal(sent.length, before);
    assert.equal((await holds(m.id)).length, 0);
  });

  test('the same Send twice (a double click, a retry) holds one message, not two', async () => {
    const { id } = await textIn();
    const t = new Date();
    const a = await db.tx((q) => svc.reply(q, agent, id, { body: 'Booked', idempotency_key: 'k-undo-1' }, { ...hold, now: t }));
    const b = await db.tx((q) => svc.reply(q, agent, id, { body: 'Booked', idempotency_key: 'k-undo-1' }, { ...hold, now: t }));
    assert.equal(String(a.id), String(b.id));
    assert.equal((await db.query("SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1 AND kind = 'message' AND direction = 'out'", [id])).rows[0].n, 1);
    const before = sent.length;
    await outbox.release({ now: sec(t, 60) });
    assert.equal(sent.length, before + 1);
  });

  test('a number kept as STOP after its contact went (sms_opt_outs) gets nothing either', async () => {
    const { id, from } = await textIn();
    const t = new Date();
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Reminder' }, { ...hold, now: t }));
    await db.query("INSERT INTO sms_opt_outs (phone) VALUES ($1) ON CONFLICT DO NOTHING", [from]);
    const before = sent.length;
    await outbox.release({ now: sec(t, 60) });
    assert.equal(sent.length, before);
    assert.equal((await msg(m.id)).delivery_state, 'failed');
  });

  test('a provider that answers "queued" (Twilio) is not reported as a failure', async () => {
    const { id } = await textIn();
    const t = new Date();
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Hi there' }, { ...hold, now: t }));
    const twilio = createOutbox({ db, connectors: { sms: { name: 'twilio', send: async () => ({ id: 'SM1', state: 'queued' }) } } });
    await twilio.release({ now: sec(t, 60) });
    const done = await msg(m.id);
    assert.equal(done.delivery_state, 'queued');
    assert.equal(done.external_id, 'twilio:SM1');
    assert.equal((await db.query("SELECT 1 FROM notifications WHERE user_id = $1 AND kind = 'send_failed' AND conversation_id = $2", [agent.id, id])).rows.length, 0);
  });

  test('holdMs 0 still sends at once (the low-level call; the portal\'s routes always hold)', async () => {
    const { id } = await textIn();
    const m = await db.tx((q) => svc.reply(q, agent, id, { body: 'Now' }, { connectors }));
    assert.equal(m.delivery_state, 'sent');
  });
});

describe('Undo send through the portal (routes)', () => {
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

  before(async () => {
    db = await openDb();
    await seed(db);
    // The real hold (no sendHoldMs given), with the outbox run by the test.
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

  test('Send holds the message for 60 s; Unsend cancels it and gives the text back; the outbox never sends it', async () => {
    const r = await db.tx((q) => svc.ingestInbound(q, { channel: 'sms', from: '+16135550190', to: UM.smsOttawa, body: 'Hi' }));
    const id = r.conversationId;
    const posted = await api(`/api/conversations/${id}/messages`, { body: 'Oops, wrong client' });
    assert.equal(posted.status, 201);
    assert.equal(posted.body.delivery_state, 'scheduled');
    const sendAt = Date.parse(posted.body.meta.send_at);
    assert.ok(Math.abs(sendAt - Date.now() - 60_000) < 5_000, 'about 60 s from now');
    assert.equal(sent.length, 0);
    const detail = await api(`/api/conversations/${id}`);
    assert.ok(detail.body.server_time, 'the countdown follows the server clock');
    assert.equal(detail.body.messages.find((m) => m.id === posted.body.id).delivery_state, 'scheduled');
    const un = await api(`/api/conversations/${id}/messages/${posted.body.id}/unsend`, {});
    assert.equal(un.status, 200);
    assert.equal(un.body.typed, 'Oops, wrong client');
    assert.equal(un.body.message.delivery_state, 'cancelled');
    await app.locals.outbox.release({ now: new Date(Date.now() + 120_000) });
    assert.equal(sent.length, 0);
    const again = await api(`/api/conversations/${id}/messages/${posted.body.id}/unsend`, {});
    assert.equal(again.status, 409);
  });

  test('Text from a customer\'s page (a new conversation) is held the same way, then sent', async () => {
    const contact = (await db.query("INSERT INTO contacts (name) VALUES ('Ada Example') RETURNING id")).rows[0];
    const started = await api('/api/conversations', { contact_id: contact.id, channel: 'sms', to: '613-555-0191', body: 'Your visit is confirmed' });
    assert.equal(started.status, 201);
    const m = (await db.query("SELECT * FROM messages WHERE conversation_id = $1 AND kind = 'message'", [started.body.id])).rows[0];
    assert.equal(m.delivery_state, 'scheduled');
    assert.equal(sent.length, 0);
    await app.locals.outbox.release({ now: new Date(Date.now() + 61_000) });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, '+16135550191');
    assert.equal((await db.query('SELECT delivery_state FROM messages WHERE id = $1', [m.id])).rows[0].delivery_state, 'sent');
  });
});
