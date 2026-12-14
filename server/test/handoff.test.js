// Hand off to Commercial: the conversation is emailed to support@urbanmop.ca from one of our
// addresses (client details, every message and note, oldest first) and marked done here, with a
// timeline entry and an audit row. A failed send changes nothing.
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

async function start({ live = true, email } = {}) {
  const db = await openDb();
  await seed(db);
  const config = { l27BaseUrl: 'https://l27.invalid', sessionSecret: 's', production: live, adminEmails: 'boss@urbanmop.ca', ...(live ? { notificationsMode: 'live' } : {}) };
  const server = createApp(config, { db, fetchImpl: fakeL27, connectors: email ? { email } : {} }).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = client(base, await login(base, 'boss@urbanmop.ca'));
  await admin('/api/me');
  const grace = client(base, await login(base, 'grace@urbanmop.ca'));
  const graceId = Number((await grace('/api/me')).body.id);
  const jesse = client(base, await login(base, 'jesse@urbanmop.ca'));
  const jesseId = Number((await jesse('/api/me')).body.id);
  await db.query("UPDATE users SET name = initcap(split_part(email, '@', 1))");
  return { db, server, admin, grace, graceId, jesseId };
}

describe('hand off to Commercial', () => {
  const sent = [];
  let fail = false;
  const email = {
    name: 'gmail',
    identities: [UM.info, UM.billing],
    send: async (m) => {
      if (fail) throw new Error('Gmail said no');
      sent.push(m);
      return { id: `g${sent.length}`, thread_key: null, message_id: `<m${sent.length}@x>` };
    },
  };
  let env;
  let n = 0;
  const conv = async (id) => (await env.db.query('SELECT * FROM conversations WHERE id = $1', [id])).rows[0];
  const ingest = (input) => env.db.tx((q) => svc.ingestInbound(q, { at: new Date(), ...input }, { now: new Date() }));
  const textConv = async (body) => (await ingest({ channel: 'sms', from: `613-555-06${String(++n).padStart(2, '0')}`, to: UM.smsOttawa, body })).conversationId;

  before(async () => {
    env = await start({ email });
  });
  after(async () => {
    env.server.close();
    await env.db.close();
  });

  test('the Reassign panel offers Commercial (support@urbanmop.ca)', async () => {
    const meta = (await env.grace('/api/meta')).body;
    assert.deepEqual(meta.handoff_targets, [{ key: 'commercial', label: 'Commercial', to: 'support@urbanmop.ca' }]);
  });

  test('preview shows the exact email and changes nothing', async () => {
    const id = await textConv('We need our office cleaned weekly');
    const before = sent.length;
    const res = await env.grace(`/api/conversations/${id}/handoff/preview`, { target: 'commercial', note: 'Office lead' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.to, 'support@urbanmop.ca');
    assert.equal(res.body.from, UM.info); // a text conversation goes from info@
    assert.match(res.body.body, /Note from Grace:\nOffice lead/);
    assert.match(res.body.body, /We need our office cleaned weekly/);
    assert.equal(sent.length, before);
    assert.equal((await conv(id)).status, 'open');
  });

  test('send: email to support@, done here, timeline, audit, owner told', async () => {
    const id = await textConv('Hi, I manage a dental clinic and want a quote');
    await env.db.query('UPDATE conversations SET owner_id = $2 WHERE id = $1', [id, env.jesseId]);
    await env.grace(`/api/conversations/${id}/messages`, { body: 'Thanks! Passing you to our Commercial team.', channel: 'sms' });
    await env.grace(`/api/conversations/${id}/notes`, { body: 'Commercial client, 3 rooms' });
    const res = await env.grace(`/api/conversations/${id}/handoff`, { target: 'commercial', note: 'Clinic quote' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.status, 'done');
    assert.deepEqual(res.body.handoff, { team: 'Commercial', to: 'support@urbanmop.ca', state: 'sent' });

    const m = sent.at(-1);
    assert.equal(m.to, 'support@urbanmop.ca');
    assert.equal(m.from, UM.info);
    assert.equal(m.channel, 'email');
    assert.match(m.subject, /^Handed off from Residential: /);
    assert.match(m.body, /Handed off from UrbanMop Residential by Grace\./);
    assert.match(m.body, /Phone: \(613\) 555-06/);
    assert.match(m.body, /dental clinic/);
    assert.match(m.body, /Passing you to our Commercial team/);
    assert.match(m.body, /Internal note, Grace\nCommercial client, 3 rooms/);
    // Oldest first.
    assert.ok(m.body.indexOf('dental clinic') < m.body.indexOf('Passing you'));

    const c = await conv(id);
    assert.equal(c.status, 'done');
    assert.equal(c.disposition.outcome, 'Escalated');
    assert.match(c.disposition.note, /Handed off to Commercial \(support@urbanmop.ca\): Clinic quote/);
    const ev = (await env.db.query("SELECT body, meta FROM messages WHERE conversation_id = $1 AND meta->>'type' = 'handoff'", [id])).rows[0];
    assert.equal(ev.body, 'Handed off to Commercial by Grace: emailed to support@urbanmop.ca (Clinic quote). Marked done here.');
    assert.equal(ev.meta.state, 'sent');
    const log = (await env.db.query("SELECT actor_id, detail FROM audit_log WHERE action = 'conversation.handoff' AND object_id = $1", [String(id)])).rows[0];
    assert.equal(Number(log.actor_id), env.graceId);
    assert.equal(log.detail.to, 'support@urbanmop.ca');
    const notes = (await env.db.query('SELECT text FROM notifications WHERE user_id = $1 AND conversation_id = $2', [env.jesseId, id])).rows.map((r) => r.text);
    assert.deepEqual(notes, ['Grace handed your conversation off to Commercial']);
  });

  test('an email conversation goes from its own address', async () => {
    const r = await ingest({ channel: 'email', from: 'pm@example.com', to: UM.billing, subject: 'Building contract', body: 'Can you clean our building?' });
    const res = await env.grace(`/api/conversations/${r.conversationId}/handoff`, { target: 'commercial' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(sent.at(-1).from, UM.billing);
    assert.match(sent.at(-1).subject, /\(Building contract\)$/);
    assert.match(sent.at(-1).body, /Email: pm@example.com/);
  });

  test('a failed send changes nothing', async () => {
    const id = await textConv('Fail case');
    fail = true;
    try {
      const res = await env.grace(`/api/conversations/${id}/handoff`, { target: 'commercial' });
      assert.equal(res.status, 502);
      assert.match(res.body.error, /didn't go out/);
    } finally {
      fail = false;
    }
    assert.equal((await conv(id)).status, 'open');
    assert.equal((await env.db.query("SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1 AND meta->>'type' = 'handoff'", [id])).rows[0].n, 0);
  });

  test('done conversations, unknown teams and switched-off accounts are refused', async () => {
    const id = await textConv('Already sorted');
    assert.equal((await env.grace(`/api/conversations/${id}/handoff`, { target: 'sales-team' })).status, 400);
    await env.db.query("UPDATE conversations SET status = 'done' WHERE id = $1", [id]);
    const done = await env.grace(`/api/conversations/${id}/handoff`, { target: 'commercial' });
    assert.equal(done.status, 409);
    await env.db.query("UPDATE conversations SET status = 'open' WHERE id = $1", [id]);
    await env.db.query('UPDATE users SET active = false WHERE id = $1', [env.graceId]);
    try {
      assert.equal((await env.grace(`/api/conversations/${id}/handoff`, { target: 'commercial' })).status, 403);
    } finally {
      await env.db.query('UPDATE users SET active = true WHERE id = $1', [env.graceId]);
    }
  });
});

describe('hand off outside production', () => {
  test('dev/QA: recorded as a test email, never sent; still marked done', async () => {
    const sent = [];
    const env = await start({ live: false, email: { name: 'gmail', identities: [UM.info], send: async (m) => (sent.push(m), { id: 'x' }) } });
    try {
      const r = await env.db.tx((q) => svc.ingestInbound(q, { channel: 'sms', from: '613-555-0699', to: UM.smsOttawa, body: 'Office quote', at: new Date() }, { now: new Date() }));
      const res = await env.grace(`/api/conversations/${r.conversationId}/handoff`, { target: 'commercial' });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.handoff.state, 'sandbox');
      assert.equal(sent.length, 0);
      const ev = (await env.db.query("SELECT body FROM messages WHERE conversation_id = $1 AND meta->>'type' = 'handoff'", [r.conversationId])).rows[0];
      assert.match(ev.body, /test environment: recorded, not sent/);
    } finally {
      env.server.close();
      await env.db.close();
    }
  });
});
