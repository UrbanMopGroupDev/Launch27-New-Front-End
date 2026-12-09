// What Sales promised a customer: add, change, delete (who and when kept), what each field
// accepts, the same handoffs from the customer and from their inbox contact, and the routes.
// All names are made up. Nothing here reaches Launch27 or the Sales Hub.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { seed } from '../src/inbox/seed.js';
import * as svc from '../src/inbox/service.js';
import { createApp } from '../src/app.js';
import { ARRANGEMENTS, CLEANERS_PROMISED, HANDOFF_NOTES_MAX, SCOPE, createSalesHandoffs, importSalesHandoffFromSalesHub } from '../src/inbox/sales-handoffs.js';

describe('sales handoffs: add, change, delete', () => {
  let db;
  let handoffs;
  let ada;
  const kim = { id: null };
  const sam = { id: null };
  before(async () => {
    db = await openDb();
    await seed(db);
    handoffs = createSalesHandoffs({ db });
    kim.id = Number((await db.query("INSERT INTO users (email, name) VALUES ('kim@example.com', 'Kim Example') RETURNING id")).rows[0].id);
    sam.id = Number((await db.query("INSERT INTO users (email, name) VALUES ('sam@example.com', 'Sam Example') RETURNING id")).rows[0].id);
    ada = await db.tx((q) => svc.createContact(q, { name: 'Ada Example', roles: ['customer'], l27_customer_id: 501 }));
  });
  after(() => db.close());

  test('the choices are the ones asked for', () => {
    assert.deepEqual(CLEANERS_PROMISED, ['1', '2', '3+']);
    assert.deepEqual(SCOPE.map((s) => s.label), ['Inside oven', 'Inside fridge', 'Inside cabinets', 'Baseboards', 'Windows / tracks', 'Walls', 'Basement', 'Garage']);
    assert.deepEqual(ARRANGEMENTS.map((a) => a.label), ['Price locked', 'Specific cleaner promised', 'Specific arrival time promised', 'First-clean discount', 'Other']);
    assert.equal(HANDOFF_NOTES_MAX, 500);
  });

  test('a handoff written on the customer shows from their inbox contact too, with who added it', async () => {
    const h = await handoffs.add(kim, {
      customer_id: 501, booking_id: 9001, call_at: '2026-12-01T14:30:00-05:00', sales_rep: '  Sam   Example ', cleaners_promised: '2',
      scope: ['baseboards', 'inside_oven'], arrangement: 'price_locked', notes: '  Two cleaners every visit.\r\nPrice held for a year.  ',
    });
    assert.equal(h.customer_id, 501);
    assert.equal(h.booking_id, 9001);
    assert.equal(h.call_at, '2026-12-01T19:30:00.000Z');
    assert.equal(h.sales_rep, 'Sam Example');
    assert.equal(h.cleaners_promised, '2');
    assert.deepEqual(h.scope, ['inside_oven', 'baseboards'], 'kept in the order of the form');
    assert.equal(h.arrangement, 'price_locked');
    assert.equal(h.notes, 'Two cleaners every visit.\nPrice held for a year.');
    assert.equal(h.source, 'platform');
    assert.equal(h.created_by_name, 'Kim Example');
    assert.equal(h.edited, false);

    const later = await handoffs.add(sam, { contact_id: ada.id, call_at: '2026-12-05T10:00:00-05:00', notes: 'Second call: wants Fridays.' });
    assert.equal(later.customer_id, 501, 'a handoff added on the contact carries the Launch27 customer it is linked to');
    for (const who of [{ customer_id: 501 }, { contact_id: ada.id }]) {
      const r = await handoffs.list(who);
      assert.deepEqual(r.handoffs.map((x) => x.id), [later.id, h.id], 'newest sales call first');
      assert.deepEqual(r.options.scope, SCOPE, 'the choices come with every read');
    }
    assert.deepEqual((await handoffs.list({ customer_id: 999 })).handoffs, [], "another customer's page shows none of them");
  });

  test('changing keeps who changed it, and the audit log keeps what each field was', async () => {
    const h = (await handoffs.list({ customer_id: 501 })).handoffs.find((x) => x.booking_id === 9001);
    const next = await handoffs.update(sam, h.id, { cleaners_promised: '3+', scope: ['inside_oven', 'garage'], arrangement: null });
    assert.equal(next.cleaners_promised, '3+');
    assert.deepEqual(next.scope, ['inside_oven', 'garage']);
    assert.equal(next.arrangement, null);
    assert.equal(next.notes, h.notes, 'a field that was not sent is left as it was');
    assert.equal(next.booking_id, 9001);
    assert.equal(next.edited, true);
    assert.equal(next.updated_by_name, 'Sam Example');
    assert.equal(next.created_by_name, 'Kim Example');

    const same = await handoffs.update(kim, h.id, { cleaners_promised: '3+' });
    assert.equal(same.updated_by_name, 'Sam Example', 'saving with nothing changed changes nothing');

    const log = (await db.query("SELECT action, actor_id, detail FROM audit_log WHERE object_type = 'sales_handoff' AND object_id = $1 ORDER BY id", [String(h.id)])).rows;
    assert.deepEqual(log.map((r) => r.action), ['sales_handoff.added', 'sales_handoff.updated']);
    assert.equal(Number(log[0].actor_id), kim.id);
    assert.equal(Number(log[1].actor_id), sam.id);
    assert.deepEqual(log[1].detail.cleaners_promised, { from: '2', to: '3+' });
    assert.deepEqual(log[1].detail.scope, { from: ['inside_oven', 'baseboards'], to: ['inside_oven', 'garage'] });
    assert.deepEqual(log[1].detail.arrangement, { from: 'price_locked', to: null });
    assert.ok(!('notes' in log[1].detail), 'only what changed is logged');
  });

  test('deleting hides the handoff and keeps the row, with who deleted it', async () => {
    const made = await handoffs.add(kim, { customer_id: 501, notes: 'Written by mistake' });
    assert.deepEqual(await handoffs.remove(sam, made.id), { deleted: true, id: made.id });
    assert.ok(!(await handoffs.list({ customer_id: 501 })).handoffs.some((x) => x.id === made.id));
    const row = (await db.query('SELECT deleted_at, deleted_by, notes FROM sales_handoffs WHERE id = $1', [made.id])).rows[0];
    assert.ok(row.deleted_at && Number(row.deleted_by) === sam.id && row.notes, 'soft delete: nothing is lost');
    await assert.rejects(handoffs.remove(sam, made.id), { status: 404 });
    await assert.rejects(handoffs.update(sam, made.id, { notes: 'back' }), { status: 404 });
  });

  test('refuses what the form does not offer, never guesses', async () => {
    const base = { customer_id: 501 };
    await assert.rejects(handoffs.add(kim, { ...base }), { status: 400 }, 'nothing filled in');
    await assert.rejects(handoffs.add(kim, { ...base, notes: '   ' }), { status: 400 });
    await assert.rejects(handoffs.add(kim, { ...base, notes: 'x'.repeat(HANDOFF_NOTES_MAX + 1) }), { status: 400 });
    assert.equal((await handoffs.add(kim, { customer_id: 777, notes: 'x'.repeat(HANDOFF_NOTES_MAX) })).notes.length, HANDOFF_NOTES_MAX, 'exactly 500 characters is fine');
    await assert.rejects(handoffs.add(kim, { ...base, cleaners_promised: '4' }), { status: 400 });
    await assert.rejects(handoffs.add(kim, { ...base, scope: ['inside_oven', 'chimney'] }), { status: 400 });
    await assert.rejects(handoffs.add(kim, { ...base, scope: 'inside_oven' }), { status: 400 });
    await assert.rejects(handoffs.add(kim, { ...base, arrangement: 'free_forever' }), { status: 400 });
    await assert.rejects(handoffs.add(kim, { ...base, call_at: 'next Tuesday-ish' }), { status: 400 });
    await assert.rejects(handoffs.add(kim, { ...base, notes: 'ok', booking_id: 'abc' }), { status: 400 });
    await assert.rejects(handoffs.add(kim, { notes: 'whose?' }), { status: 400 });
    await assert.rejects(handoffs.list({}), { status: 400 });
    await assert.rejects(handoffs.list({ contact_id: 987654 }), { status: 404 });
    const h = (await handoffs.list({ customer_id: 777 })).handoffs[0];
    await assert.rejects(handoffs.update(kim, h.id, { notes: '' }), { status: 400 }, 'emptying the last field is a delete, said plainly');
    assert.equal((await handoffs.list({ customer_id: 777 })).handoffs[0].notes.length, HANDOFF_NOTES_MAX, 'and nothing was changed');
  });

  test('the Sales Hub feed is a named stub that does nothing', async () => {
    const before = (await db.query('SELECT count(*)::int AS n FROM sales_handoffs')).rows[0].n;
    await assert.rejects(importSalesHandoffFromSalesHub({ id: 'hub-1' }, { db }), { status: 501 });
    assert.equal((await db.query('SELECT count(*)::int AS n FROM sales_handoffs')).rows[0].n, before);
  });
});

describe('/api/sales-handoffs', () => {
  let db;
  let server;
  let base;
  const outbound = [];
  before(async () => {
    db = await openDb();
    await seed(db);
    const fetchImpl = async (url) => {
      outbound.push(String(url));
      return Response.json({ bearer: 'tok' });
    };
    server = createApp({ l27BaseUrl: 'https://l27.invalid', sessionSecret: 's', production: false, adminEmails: 'boss@example.com' }, { db, fetchImpl }).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    server.close();
    await db.close();
  });
  const login = async (email) => (await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'x' }) })).headers.get('set-cookie').split(';')[0];
  const call = async (cookie, method, path, body) => {
    const res = await fetch(`${base}/api${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  test('anyone signed in can add, see, change and delete; nobody else can read them; nothing is sent anywhere', async () => {
    assert.equal((await fetch(`${base}/api/sales-handoffs?customer=7`)).status, 401);
    const boss = await login('boss@example.com');
    await call(boss, 'GET', '/me');
    const agent = await login('agent@example.com');
    assert.equal((await call(agent, 'GET', '/me')).body.role, 'agent');
    const sent = outbound.length;

    const made = await call(agent, 'POST', '/sales-handoffs', { customer: 7, booking_id: 321, cleaners_promised: '1', scope: ['walls'], arrangement: 'arrival_time', notes: 'Arrive at 9 sharp' });
    assert.equal(made.status, 201);
    assert.equal(made.body.customer_id, 7);
    assert.equal(made.body.booking_id, 321);
    const seen = await call(boss, 'GET', '/sales-handoffs?customer=7');
    assert.deepEqual(seen.body.handoffs.map((h) => h.notes), ['Arrive at 9 sharp']);
    assert.equal(seen.body.options.notes_max, 500);
    assert.equal(seen.body.options.arrangements.length, 5);

    const changed = await call(boss, 'PATCH', `/sales-handoffs/${made.body.id}`, { notes: 'Arrive at 9 sharp, side door' });
    assert.equal(changed.body.notes, 'Arrive at 9 sharp, side door');
    assert.equal(changed.body.edited, true);
    const bad = await call(boss, 'PATCH', `/sales-handoffs/${made.body.id}`, { cleaners_promised: 'many' });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /1, 2 or 3\+/);
    assert.equal((await call(boss, 'GET', '/sales-handoffs')).status, 400);

    assert.equal((await call(agent, 'DELETE', `/sales-handoffs/${made.body.id}`)).status, 200);
    assert.deepEqual((await call(boss, 'GET', '/sales-handoffs?customer=7')).body.handoffs, []);
    assert.equal((await call(agent, 'DELETE', `/sales-handoffs/${made.body.id}`)).status, 404);
    assert.equal(outbound.length, sent, 'no request left the platform: not to Launch27, not to the Sales Hub');
  });
});
