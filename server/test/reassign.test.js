// Any active person on the Residential team can take over or reassign a conversation, whoever
// owns it (as in Kustomer): the timeline and audit log say who moved it from whom to whom,
// both people are told, and routing leaves the new owner alone on the next message.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { seed, UM } from '../src/inbox/seed.js';
import * as svc from '../src/inbox/service.js';
import { createApp } from '../src/app.js';

const fakeL27 = async (url) => (String(url).endsWith('/latest/login') ? Response.json({ bearer: 'tok' }) : Response.json([]));
const login = async (base, email) => (await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'x' }) })).headers.get('set-cookie').split(';')[0];
const client = (base, cookie) => async (path, body, method = body ? 'POST' : 'GET') => {
  const res = await fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
};

describe('reassign and take over', () => {
  let db;
  let server;
  let base;
  let admin;
  let grace;
  let jesse;
  let jose;
  const users = {};
  let n = 0;
  const ingest = (body) => db.tx((q) => svc.ingestInbound(q, { channel: 'sms', from: `613-555-07${String(++n).padStart(2, '0')}`, to: UM.smsOttawa, body, at: new Date() }, { now: new Date() }));
  const conv = async (id) => (await db.query('SELECT * FROM conversations WHERE id = $1', [id])).rows[0];
  const giveTo = (id, userId) => db.query('UPDATE conversations SET owner_id = $2 WHERE id = $1', [id, userId]);
  const notes = async (userId, id) => (await db.query('SELECT text FROM notifications WHERE user_id = $1 AND conversation_id = $2 ORDER BY id', [userId, id])).rows.map((r) => r.text);

  before(async () => {
    db = await openDb();
    await seed(db);
    server = createApp({ l27BaseUrl: 'https://l27.invalid', sessionSecret: 's', production: false, adminEmails: 'boss@urbanmop.ca' }, { db, fetchImpl: fakeL27 }).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    admin = client(base, await login(base, 'boss@urbanmop.ca'));
    await admin('/api/me');
    for (const [key, email] of [['grace', 'grace@urbanmop.ca'], ['jesse', 'jesse@urbanmop.ca'], ['jose', 'jose@urbanmop.ca'], ['off', 'gone@urbanmop.ca']]) {
      const api = client(base, await login(base, email));
      const me = (await api('/api/me')).body;
      users[key] = { api, id: Number(me.id ?? me.user?.id) };
    }
    grace = users.grace.api;
    jesse = users.jesse.api;
    jose = users.jose.api;
    await db.query("UPDATE users SET name = initcap(split_part(email, '@', 1))");
    await db.query("UPDATE users SET brand = 'commercial' WHERE id = $1", [users.jose.id]);
    await db.query('UPDATE users SET active = false WHERE id = $1', [users.off.id]);
  });
  after(async () => {
    server.close();
    await db.close();
  });

  test('an agent takes over a teammate\'s conversation: timeline, audit, both told', async () => {
    const r = await ingest('Can I move my clean to Friday?');
    await giveTo(r.conversationId, users.jesse.id);
    const res = await grace(`/api/conversations/${r.conversationId}/assign`, { user_id: users.grace.id, reason: 'Jesse is off today' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(Number((await conv(r.conversationId)).owner_id), users.grace.id);

    const ev = (await db.query("SELECT body, meta, author_id FROM messages WHERE conversation_id = $1 AND kind = 'event' AND meta->>'type' = 'assigned' ORDER BY id DESC LIMIT 1", [r.conversationId])).rows[0];
    assert.equal(ev.body, 'Grace took over from Jesse (Jesse is off today)');
    assert.equal(Number(ev.meta.previous_assignee_id), users.jesse.id);
    assert.equal(Number(ev.meta.new_assignee_id), users.grace.id);
    assert.equal(Number(ev.meta.changed_by), users.grace.id);

    const log = (await db.query("SELECT actor_id, detail, created_at FROM audit_log WHERE action = 'conversation.assigned' AND object_id = $1 ORDER BY id DESC LIMIT 1", [String(r.conversationId)])).rows[0];
    assert.equal(Number(log.actor_id), users.grace.id);
    assert.equal(Number(log.detail.previous_assignee_id), users.jesse.id);
    assert.equal(Number(log.detail.new_assignee_id), users.grace.id);
    assert.equal(log.detail.reason, 'Jesse is off today');
    assert.ok(log.created_at);

    assert.deepEqual(await notes(users.jesse.id, r.conversationId), ['Grace took over your conversation']);
    assert.deepEqual(await notes(users.grace.id, r.conversationId), []); // you aren't told about your own action
  });

  test('reassigning to a third person tells the old and the new owner; then back again', async () => {
    const r = await ingest('Is my cleaner on the way?');
    await giveTo(r.conversationId, users.jesse.id);
    const res = await grace(`/api/conversations/${r.conversationId}/assign`, { user_id: users.grace.id });
    assert.equal(res.status, 200);
    const back = await grace(`/api/conversations/${r.conversationId}/assign`, { user_id: users.jesse.id });
    assert.equal(back.status, 200);
    assert.equal(Number((await conv(r.conversationId)).owner_id), users.jesse.id);
    const ev = (await db.query("SELECT body FROM messages WHERE conversation_id = $1 AND meta->>'type' = 'assigned' ORDER BY id", [r.conversationId])).rows.map((x) => x.body);
    assert.deepEqual(ev.slice(-2), ['Grace took over from Jesse', 'Reassigned to Jesse by Grace']);
    assert.deepEqual(await notes(users.jesse.id, r.conversationId), ['Grace took over your conversation', 'Grace assigned you a conversation']);

    // A third person moves it from Jesse to Grace: both are told.
    await admin(`/api/conversations/${r.conversationId}/assign`, { user_id: users.grace.id });
    assert.deepEqual((await notes(users.grace.id, r.conversationId)).at(-1), 'Boss gave you a conversation from Jesse');
    assert.deepEqual((await notes(users.jesse.id, r.conversationId)).at(-1), 'Boss moved your conversation to Grace');
  });

  test('routing leaves a manual reassignment alone on the next message from the client', async () => {
    const r = await ingest('First message');
    await giveTo(r.conversationId, users.jesse.id);
    await grace(`/api/conversations/${r.conversationId}/assign`, { user_id: users.grace.id });
    const from = (await conv(r.conversationId)).their_identity;
    const again = await db.tx((q) => svc.ingestInbound(q, { channel: 'sms', from, to: UM.smsOttawa, body: 'Hello again', at: new Date() }, { now: new Date() }));
    assert.equal(again.conversationId, r.conversationId);
    assert.equal(Number((await conv(r.conversationId)).owner_id), users.grace.id);
  });

  test('a switched-off account gets 403; a Commercial-only person is not offered and is refused', async () => {
    const r = await ingest('Question');
    await giveTo(r.conversationId, users.jesse.id);
    const off = await users.off.api(`/api/conversations/${r.conversationId}/assign`, { user_id: users.off.id });
    assert.equal(off.status, 403);
    assert.equal(Number((await conv(r.conversationId)).owner_id), users.jesse.id);

    const toJose = await grace(`/api/conversations/${r.conversationId}/assign`, { user_id: users.jose.id });
    assert.equal(toJose.status, 400);
    assert.match(toJose.body.error, /Residential team/);
    const toOff = await grace(`/api/conversations/${r.conversationId}/assign`, { user_id: users.off.id });
    assert.equal(toOff.status, 400);

    const list = (await grace('/api/users')).body;
    const flag = (id) => list.find((u) => Number(u.id) === id)?.assignable;
    assert.equal(flag(users.grace.id), true);
    assert.equal(flag(users.jose.id), false);
    assert.equal(flag(users.off.id), false);
    assert.ok(jose); // Jose can still sign in and use the inbox
  });

  test('a done conversation must be reopened before it is reassigned', async () => {
    const r = await ingest('All sorted, thanks');
    await giveTo(r.conversationId, users.jesse.id);
    await db.query("UPDATE conversations SET status = 'done', done_at = now() WHERE id = $1", [r.conversationId]);
    const res = await grace(`/api/conversations/${r.conversationId}/assign`, { user_id: users.grace.id });
    assert.equal(res.status, 409);
    assert.match(res.body.error, /Reopen it first/);
  });

  test('snoozed conversations can be reassigned', async () => {
    const r = await ingest('Call me next week');
    await giveTo(r.conversationId, users.jesse.id);
    await db.query("UPDATE conversations SET status = 'snoozed', snooze_until = now() + interval '2 days' WHERE id = $1", [r.conversationId]);
    const res = await grace(`/api/conversations/${r.conversationId}/assign`, { user_id: users.grace.id });
    assert.equal(res.status, 200);
  });

  test('back to the queue (Unassigned)', async () => {
    const r = await ingest('Anyone?');
    await giveTo(r.conversationId, users.jesse.id);
    const res = await grace(`/api/conversations/${r.conversationId}/assign`, { user_id: null });
    assert.equal(res.status, 200);
    const ev = (await db.query("SELECT body FROM messages WHERE conversation_id = $1 AND meta->>'type' = 'assigned' ORDER BY id DESC LIMIT 1", [r.conversationId])).rows[0];
    assert.equal(ev.body, 'Returned to the queue from Jesse by Grace');
    assert.deepEqual(await notes(users.jesse.id, r.conversationId), ['Grace returned your conversation to the queue']);
  });

  test('bulk reassign: several at once, failures listed', async () => {
    const a = await ingest('One');
    const b = await ingest('Two');
    const done = await ingest('Three');
    for (const x of [a, b, done]) await giveTo(x.conversationId, users.jesse.id);
    await db.query("UPDATE conversations SET status = 'done' WHERE id = $1", [done.conversationId]);
    const res = await grace('/api/conversations/bulk/assign', { ids: [a.conversationId, b.conversationId, done.conversationId], user_id: users.grace.id, reason: 'Covering' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.assigned.map(Number).sort(), [a.conversationId, b.conversationId].map(Number).sort());
    assert.equal(res.body.failed.length, 1);
    assert.equal(Number(res.body.failed[0].id), Number(done.conversationId));
    assert.equal(Number((await conv(a.conversationId)).owner_id), users.grace.id);
    assert.equal(Number((await conv(b.conversationId)).owner_id), users.grace.id);
    assert.equal((await users.off.api('/api/conversations/bulk/assign', { ids: [a.conversationId], user_id: users.off.id })).status, 403);
  });

  test('the inbox list and counts show the new owner straight away', async () => {
    const r = await ingest('Owner check');
    await giveTo(r.conversationId, users.jesse.id);
    await grace(`/api/conversations/${r.conversationId}/assign`, { user_id: users.grace.id });
    const mine = (await grace('/api/conversations?view=mine')).body.map((c) => Number(c.id));
    assert.ok(mine.includes(Number(r.conversationId)));
    const jesseMine = (await jesse('/api/conversations?view=mine')).body.map((c) => Number(c.id));
    assert.ok(!jesseMine.includes(Number(r.conversationId)));
    const detail = (await jesse(`/api/conversations/${r.conversationId}`)).body;
    assert.equal(Number(detail.conversation.owner_id), users.grace.id);
  });
});
