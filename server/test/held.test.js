// "Still on it?": the nudge for a conversation its owner hasn't touched, and the supervisors'
// notice past three hours. Made-up people and numbers only.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { seed } from '../src/inbox/seed.js';
import * as svc from '../src/inbox/service.js';
import { checkHeld, lastTouch } from '../src/inbox/held.js';
import { createApp } from '../src/app.js';

describe('held conversations', () => {
  let db;
  let ana;
  let boss;
  const t0 = new Date('2026-12-17T09:00:00-05:00');
  const at = (min) => new Date(t0.getTime() + min * 60_000);
  const sent = [];
  const notify = async (q, userId, kind, convId, text) => sent.push({ userId: Number(userId), kind, convId: Number(convId), text });
  const run = (now, settings = {}) => db.tx((q) => checkHeld(q, { now, settings, supervisors: [{ id: boss.id }, { id: ana.id }], notify }));
  let conv;

  before(async () => {
    db = await openDb();
    await seed(db);
    const mk = async (email, name, role = 'agent') => (await db.query("INSERT INTO users (email, name, role, presence) VALUES ($1,$2,$3,'available') RETURNING *", [email, name, role])).rows[0];
    ana = await mk('ana@example.com', 'Ana Example');
    boss = await mk('lead@example.com', 'Lead Example', 'supervisor');
  });
  after(() => db.close());
  beforeEach(async () => {
    sent.length = 0;
    await db.query("UPDATE conversations SET status = 'done'");
    await db.query("UPDATE users SET presence = 'available' WHERE id = $1", [ana.id]);
    conv = (await db.query("INSERT INTO conversations (channel, their_identity, status, owner_id, created_at) VALUES ('sms', '+16135550101', 'open', $1, $2) RETURNING *", [ana.id, t0])).rows[0];
    await db.query("INSERT INTO messages (conversation_id, kind, direction, body, created_at) VALUES ($1, 'message', 'in', 'Hi', $2)", [conv.id, t0]);
  });

  test('an hour untouched: one nudge to the owner, not again within the hour', async () => {
    assert.deepEqual((await run(at(59))).nudged, []);
    assert.deepEqual((await run(at(61))).nudged, [Number(conv.id)]);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].userId, Number(ana.id));
    assert.match(sent[0].text, /over an hour\. Still on it\?/);
    assert.deepEqual((await run(at(90))).nudged, [], 'once an hour');
    assert.deepEqual((await run(at(122))).nudged, [Number(conv.id)], 'and again an hour later');
  });

  test('anything the owner does, or a new message from the person, starts the hour again', async () => {
    await db.tx((q) => svc.addEvent(q, ana, conv.id, 'Ana Example is still working on it', { type: 'still_on_it' }));
    await db.query('UPDATE messages SET created_at = $2 WHERE conversation_id = $1 AND author_id IS NOT NULL', [conv.id, at(50)]);
    assert.equal(new Date(await lastTouch(db, conv.id)).getTime(), at(50).getTime());
    assert.deepEqual((await run(at(100))).nudged, []);
    assert.deepEqual((await run(at(111))).nudged, [Number(conv.id)]);
    await db.query("INSERT INTO messages (conversation_id, kind, direction, body, created_at) VALUES ($1, 'message', 'in', 'Any news?', $2)", [conv.id, at(150)]);
    assert.deepEqual((await run(at(200))).nudged, []);
  });

  test('nothing while the owner is not Available; snoozed and done are left alone', async () => {
    await db.query("UPDATE users SET presence = 'offline' WHERE id = $1", [ana.id]);
    assert.deepEqual(await run(at(300)), { nudged: [], escalated: [] });
    await db.query("UPDATE users SET presence = 'available' WHERE id = $1", [ana.id]);
    await db.query("UPDATE conversations SET status = 'snoozed' WHERE id = $1", [conv.id]);
    assert.deepEqual(await run(at(300)), { nudged: [], escalated: [] });
  });

  test('past three hours supervisors hear once (not the owner as a supervisor); settings change or turn it off', async () => {
    const r = await run(at(181));
    assert.deepEqual(r.escalated, [Number(conv.id)]);
    const lead = sent.filter((x) => x.kind === 'held_long');
    assert.deepEqual(lead.map((x) => x.userId), [Number(boss.id)]);
    assert.match(lead[0].text, /Ana Example has had a conversation for over 3 hours/);
    assert.deepEqual((await run(at(300))).escalated, [], 'once per stretch');

    await db.query("UPDATE conversations SET held_nudged_at = NULL, held_escalated_at = NULL WHERE id = $1", [conv.id]);
    assert.deepEqual(await run(at(500), { held_alert_minutes: 0, held_escalate_minutes: 0 }), { nudged: [], escalated: [] });
    assert.deepEqual((await run(at(31), { held_alert_minutes: 30 })).nudged, [Number(conv.id)]);
  });

  test('several at once: one summary each, not one per conversation', async () => {
    const two = (await db.query("INSERT INTO conversations (channel, their_identity, status, owner_id, created_at) VALUES ('sms', '+16135550102', 'open', $1, $2) RETURNING id", [ana.id, t0])).rows[0].id;
    const r = await run(at(200));
    assert.deepEqual(r.nudged.sort(), [Number(conv.id), Number(two)].sort());
    const notes = (await db.query("SELECT user_id, kind, text, link FROM notifications WHERE kind IN ('held','held_long') ORDER BY id")).rows;
    assert.equal(notes.filter((n) => n.kind === 'held').length, 1);
    assert.match(notes.find((n) => n.kind === 'held').text, /^2 of your conversations/);
    assert.equal(notes.find((n) => n.kind === 'held').link, '/inbox?view=mine');
    assert.match(notes.find((n) => n.kind === 'held_long').text, /^2 conversations .* \(Ana Example\)$/);
    await db.query('DELETE FROM notifications');
  });

  test('the worker tick runs it', async () => {
    const r = await db.tx((q) => svc.tick(q, at(61)));
    assert.equal(r.nudged >= 1, true);
  });

  test('an empty conversation someone started (New conversation, then left) is never nudged about', async () => {
    await db.query("UPDATE conversations SET status = 'done' WHERE id = $1", [conv.id]);
    const empty = (await db.query("INSERT INTO conversations (channel, their_identity, status, owner_id, routed_by, created_at) VALUES ('sms', '+16135550102', 'open', $1, 'Started by agent', $2) RETURNING id", [ana.id, t0])).rows[0].id;
    const r = await run(at(200));
    assert.deepEqual([r.nudged, r.escalated], [[], []], 'not work: hidden from Mine, so no "Still on it?" and no supervisor notice');
    assert.equal(sent.length, 0);
    // Once something is written in it (a saved draft), it is work and is nudged like any other.
    await db.query('UPDATE conversations SET draft = $2 WHERE id = $1', [empty, 'Hi, about Thursday']);
    assert.deepEqual((await run(at(201))).nudged, [Number(empty)]);
  });
});

describe('profile photos and "Still on it" over /api', () => {
  let db;
  let server;
  let base;
  let cookie;
  const config = { l27BaseUrl: 'https://l27.invalid', sessionSecret: 's', allowWrites: false, production: false, adminEmails: 'boss@urbanmop.ca' };
  const fetchImpl = async (url) => (url.endsWith('/latest/login') ? Response.json({ bearer: 'tok' }) : Response.json([]));
  const api = (path, body, method = body ? 'POST' : 'GET') =>
    fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

  before(async () => {
    db = await openDb();
    await seed(db);
    server = createApp(config, { fetchImpl, db }).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'boss@urbanmop.ca', password: 'x' }) });
    cookie = res.headers.get('set-cookie').split(';')[0];
  });
  after(async () => {
    server.close();
    await db.close();
  });

  test('a photo is saved, served back as the same picture, and removed', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    assert.equal((await api('/api/me/photo', { type: 'image/gif', data: jpeg.toString('base64') }, 'PUT')).status, 400);
    const saved = await (await api('/api/me/photo', { type: 'image/jpeg', data: jpeg.toString('base64') }, 'PUT')).json();
    assert.ok(saved.photo_at);
    const got = await api(`/api/users/${saved.id}/photo`);
    assert.equal(got.status, 200);
    assert.equal(got.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), jpeg);
    const users = await (await api('/api/users')).json();
    assert.ok(users.find((u) => u.id === saved.id).photo_at);
    assert.equal((await api('/api/me/photo', null, 'DELETE')).status < 300, true);
    assert.equal((await api(`/api/users/${saved.id}/photo`)).status, 404);
  });

  test('"Still on it" is for the owner of an open conversation, and starts the clock again', async () => {
    const me = await (await api('/api/me')).json();
    const id = (await (await api('/api/simulate/inbound', { channel: 'sms', from: '613-555-0177', text: 'Hi, can I move my clean?' })).json()).conversationId;
    assert.equal((await api(`/api/conversations/${id}/still-on-it`, {})).status, 403);
    await api(`/api/conversations/${id}/assign`, { user_id: me.id });
    await db.query("UPDATE messages SET created_at = now() - interval '2 hours' WHERE conversation_id = $1", [id]);
    await db.query("UPDATE conversations SET created_at = now() - interval '2 hours' WHERE id = $1", [id]);
    const before = await db.tx((q) => lastTouch(q, id));
    assert.equal((await api(`/api/conversations/${id}/still-on-it`, {})).status, 200);
    const after2 = await db.tx((q) => lastTouch(q, id));
    assert.ok(new Date(after2) > new Date(before) || new Date(after2) > new Date(Date.now() - 60_000));
    const detail = await (await api(`/api/conversations/${id}`)).json();
    assert.equal(detail.untouched.alert_minutes, 60);
  });
});
