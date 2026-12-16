import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { seed, UM } from '../src/inbox/seed.js';
import * as svc from '../src/inbox/service.js';
import { routingHealth, checkStall } from '../src/inbox/routing-health.js';

describe('routing check and stall alert', () => {
  let db;
  let ana;
  let kim;
  let boss;
  let phone = 300;
  const t0 = new Date('2026-12-16T10:00:00-05:00');
  const status = async (slug) => (await db.query('SELECT id FROM agent_statuses WHERE slug = $1', [slug])).rows[0].id;
  const setStatus = async (u, slug) => {
    const id = await status(slug);
    return db.tx((q) => svc.setStatus(q, u, id));
  };
  const text = (to = UM.smsOttawa, at = t0) => db.tx((q) => svc.ingestInbound(q, { channel: 'sms', from: `613-555-0${phone++}`, to, body: 'Hi' }, { now: at }));
  const queueId = async (slug) => (await db.query('SELECT id FROM queues WHERE slug = $1', [slug])).rows[0].id;
  const owner = async (id) => (await db.query('SELECT owner_id FROM conversations WHERE id = $1', [id])).rows[0].owner_id;
  const reasonOf = (health, id) => health.conversations.find((c) => c.id === Number(id))?.reason;

  before(async () => {
    db = await openDb();
    await seed(db);
    const mk = async (email, name, role = 'agent') => (await db.query('INSERT INTO users (email, name, role) VALUES ($1,$2,$3) RETURNING *', [email, name, role])).rows[0];
    ana = await mk('ana@example.com', 'Ana');
    kim = await mk('kim@example.com', 'Kim');
    boss = await mk('boss@example.com', 'Boss', 'supervisor');
    // Kim works Operations only (the default for a new sign-in); nobody works Sales.
    await db.query('DELETE FROM team_members');
    await db.query('INSERT INTO queue_members (queue_id, user_id) VALUES ($1,$2)', [await queueId('operations'), kim.id]);
  });
  after(() => db.close());
  beforeEach(async () => {
    await db.query("UPDATE conversations SET status = 'done', owner_id = NULL");
    await db.query('DELETE FROM notifications');
    svc.resetStallAlert();
  });

  test('says why a waiting conversation is not assigned', async () => {
    await setStatus(kim, 'offline');
    const r = await text();
    let h = await routingHealth(db);
    assert.equal(reasonOf(h, r.conversationId), 'nobody_available');

    // Kim is Available but not on Sales: a Sales conversation shows "nobody works this queue".
    await setStatus(kim, 'available');
    assert.equal(Number(await owner(r.conversationId)), Number(kim.id), 'coming back pulls it');
    const salesQueue = await queueId('sales');
    const sales = (await db.query("INSERT INTO conversations (channel, their_identity, queue_id, status) VALUES ('sms', '+16135550999', $1, 'open') RETURNING id", [salesQueue])).rows[0].id;
    h = await routingHealth(db);
    assert.equal(reasonOf(h, sales), 'no_members');
    const kimRow = h.agents.find((a) => a.id === Number(kim.id));
    assert.deepEqual(kimRow.queues, ['Operations Queue']);
    assert.equal(kimRow.available, true);

    // Manual queue.
    await db.query("UPDATE queues SET routing_mode = 'manual' WHERE slug = 'sales'");
    h = await routingHealth(db);
    assert.equal(reasonOf(h, sales), 'manual_queue');
    await db.query("UPDATE queues SET routing_mode = 'least_busy' WHERE slug = 'sales'");

    // At the limit.
    await db.query("UPDATE users SET capacity = '{\"total\": 1}'::jsonb WHERE id = $1", [kim.id]);
    const r2 = await text();
    h = await routingHealth(db);
    assert.equal(reasonOf(h, r2.conversationId), 'all_full');
    await db.query("UPDATE users SET capacity = '{}'::jsonb WHERE id = $1", [kim.id]);
    await setStatus(kim, 'offline');
  });

  test('a waiting conversation with no queue goes to the Default Queue and is routed', async () => {
    await db.query('INSERT INTO queue_members (queue_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [await queueId('fallback'), kim.id]);
    await setStatus(kim, 'available');
    const id = (await db.query("INSERT INTO conversations (channel, their_identity, status) VALUES ('email', 'x@example.com', 'open') RETURNING id")).rows[0].id;
    assert.equal(reasonOf(await routingHealth(db), id), 'no_queue');
    const r = await db.tx((q) => svc.tick(q, new Date()));
    assert.equal(r.queueless, 1);
    const c = (await db.query('SELECT queue_id, owner_id FROM conversations WHERE id = $1', [id])).rows[0];
    assert.equal(Number(c.queue_id), Number(await queueId('fallback')));
    assert.equal(Number(c.owner_id), Number(kim.id), 'the worker refill assigns it');
    await db.query('DELETE FROM queue_members WHERE user_id = $1 AND queue_id = $2', [kim.id, await queueId('fallback')]);
    await setStatus(kim, 'offline');
  });

  test('stall alert: many waiting with someone Available tells supervisors once an hour and logs', async () => {
    await setStatus(ana, 'available'); // Ana is on no queue: Available, but nothing reaches her.
    await db.query("UPDATE workspace_settings SET value = '3'::jsonb WHERE key = 'stall_alert_count'");
    for (let i = 0; i < 3; i++) await text();
    const later = new Date(t0.getTime() + 20 * 60_000);
    const lines = [];
    const log = { warn: (msg, d) => lines.push({ msg, d }) };
    const r = await db.tx((q) => svc.tick(q, later, { log }));
    assert.equal(r.stalled, true);
    assert.equal(lines[0].msg, 'routing stalled');
    assert.equal(lines[0].d.reasons.nobody_available, 3);
    const notes = (await db.query("SELECT user_id, text, link FROM notifications WHERE kind = 'routing_stalled'")).rows;
    assert.ok(notes.some((n) => Number(n.user_id) === Number(boss.id)));
    assert.match(notes[0].text, /3 conversations have waited over 15 min with 1 person Available \(3: nobody who works this queue is available\)/);
    assert.equal(notes[0].link, '/supervisor#routing');

    // Not again within the hour; again after it.
    const again = await db.tx((q) => svc.tick(q, new Date(later.getTime() + 10 * 60_000), { log }));
    assert.equal(again.stalled, false);
    const hourLater = await db.tx((q) => svc.tick(q, new Date(later.getTime() + 61 * 60_000), { log }));
    assert.equal(hourLater.stalled, true);
    await setStatus(ana, 'offline');
  });

  test('no alert when nobody is Available, when under the threshold, or when switched off', async () => {
    await db.query("UPDATE workspace_settings SET value = '2'::jsonb WHERE key = 'stall_alert_count'");
    for (let i = 0; i < 2; i++) await text();
    const later = new Date(t0.getTime() + 20 * 60_000);
    assert.equal(await db.tx((q) => checkStall(q, { now: later, supervisors: async () => [] })), null, 'nobody Available');
    await setStatus(ana, 'available');
    assert.equal(await db.tx((q) => checkStall(q, { now: new Date(t0.getTime() + 5 * 60_000), supervisors: async () => [] })), null, 'not waiting long enough yet');
    assert.ok(await db.tx((q) => checkStall(q, { now: later, supervisors: async () => [] })));
    await db.query("UPDATE workspace_settings SET value = '0'::jsonb WHERE key = 'stall_alert_count'");
    assert.equal(await db.tx((q) => checkStall(q, { now: later, supervisors: async () => [] })), null, 'switched off');
    await setStatus(ana, 'offline');
  });
});
