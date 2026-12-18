// Booking page › Changes: the platform's own record of one booking, newest first.
// Made-up people throughout. Nothing here reaches Launch27: the list only reads the database.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { seed } from '../src/inbox/seed.js';
import * as svc from '../src/inbox/service.js';
import { createApp } from '../src/app.js';
import { createWriteLog } from '../src/writes.js';
import { createBookingChanges, describeWrite, localWhen } from '../src/inbox/booking-changes.js';

const teamName = (id) => ({ 11: 'Ada Example', 12: 'Bea Sample' })[id] || `Cleaner #${id}`;
const edit = (over = {}) => ({ id: 700, user: { id: 5 }, service_date: '2026-12-15T08:00:00', duration: 180, arrival_window: 60, teams: [{ id: 11, share: 22, hours: 3 }], frequency_id: 171, staff_notes: 'Key under the mat', services: [{ id: 1, pricing_parameters: [{ id: 2, quantity: 1 }] }], stripe_payment_method_id: 'pm_secret', phone: '613-555-0100', ...over });

describe('booking changes: what one write was, in words', () => {
  test('a booking time is read as the local time Launch27 was sent', () => {
    assert.equal(localWhen('2026-12-15T08:00:00'), 'Tue Dec 15, 8:00 am');
    assert.equal(localWhen('2026-12-15T13:30:00'), 'Tue Dec 15, 1:30 pm');
    assert.equal(localWhen('2026-12-15T00:05:00'), 'Tue Dec 15, 12:05 am');
    assert.equal(localWhen(null), null);
  });

  test('the first edit says what was saved; a later one says what changed, old to new', () => {
    const first = describeWrite({ method: 'PUT', path: '/v1/staff/bookings/700', request: edit() }, { teamName });
    assert.equal(first.what, 'Booking edited');
    assert.deepEqual(first.changes, [{ field: 'Date and time', to: 'Tue Dec 15, 8:00 am' }, { field: 'Length', to: '3 h' }, { field: 'Cleaners', to: 'Ada Example' }]);

    const next = describeWrite(
      { method: 'PUT', path: '/v1/staff/bookings/700?x=1', request: edit({ service_date: '2026-12-16T13:00:00', duration: 210, teams: [{ id: 11 }, { id: 12 }], staff_notes: '', services: [{ id: 1, pricing_parameters: [{ id: 2, quantity: 2 }] }] }) },
      { teamName, prev: { request: edit() } },
    );
    assert.deepEqual(next.changes, [
      { field: 'Date and time', from: 'Tue Dec 15, 8:00 am', to: 'Wed Dec 16, 1:00 pm' },
      { field: 'Length', from: '3 h', to: '3 h 30 min' },
      { field: 'Cleaners', from: 'Ada Example', to: 'Ada Example, Bea Sample' },
      { field: 'Services', to: 'changed' },
      { field: 'Staff notes', from: 'Key under the mat', to: 'empty' },
    ]);
  });

  test("the customer's details and payment fields are never shown", () => {
    const d = describeWrite({ method: 'PUT', path: '/v1/staff/bookings/700', request: edit({ phone: '613-555-0199', stripe_payment_method_id: 'pm_other', user: { id: 5, email: 'x@example.com' } }) }, { teamName, prev: { request: edit() } });
    assert.deepEqual(d.changes, []);
    assert.ok(!JSON.stringify(d).includes('pm_') && !JSON.stringify(d).includes('613'));
  });

  test('the other kinds of change', () => {
    const d = (method, path, request = {}) => describeWrite({ method, path, request }, { teamName });
    assert.deepEqual(d('POST', '/v1/staff/bookings/assign/teams', { booking_ids: [700], teams: [{ id: 12, hours: 3, share: 22 }] }), { kind: 'assign', what: 'Cleaners set', changes: [{ field: 'Cleaners', to: 'Bea Sample' }] });
    assert.deepEqual(d('POST', '/v1/staff/bookings/assign/teams', { booking_ids: [700], teams: [] }), { kind: 'assign', what: 'Cleaners taken off', changes: [{ field: 'Cleaners', to: 'Nobody' }] });
    assert.deepEqual(d('POST', '/v1/staff/bookings/700/cancel', { confirmed_recurring: { cancel_future: true }, reason: 'Client is away' }), { kind: 'cancel', what: 'Booking cancelled', changes: [{ field: 'Reason', to: 'Client is away' }, { field: 'Also', to: 'the rest of the series' }] });
    assert.equal(d('POST', '/v1/staff/bookings/700/restore').what, 'Booking restored');
    assert.equal(d('POST', '/v1/staff/bookings/700/complete').what, 'Marked complete');
    assert.equal(d('POST', '/v1/staff/bookings/700/future', edit()).what, 'Booking edited (this and the rest of the series)');
    assert.equal(d('PUT', '/v1/staff/bookings/700', edit({ is_mass_update: true })).what, 'Booking edited (this and the rest of the series)');
    assert.deepEqual(d('PUT', '/v1/staff/bookings/700/tip', { tip: 5 }), { kind: 'charge', what: 'Tip set', changes: [{ field: 'Tip', to: '$5.00' }] });
    assert.deepEqual(d('PUT', '/v1/staff/bookings/700/tip', { tip: 0 }), { kind: 'charge', what: 'Tip removed', changes: [{ field: 'Tip', to: '$0.00' }] });
    assert.equal(d('POST', '/v1/staff/bookings/700/something_new').what, 'Change sent to Launch27 (POST something_new)');
  });
});

describe('booking changes: the list for one booking', () => {
  let db;
  let changes;
  let writes;
  const at = (iso) => new Date(iso).toISOString();
  const schedule = { cleaners: async () => ({ cleaners: [{ id: 11, name: 'Ada Example' }, { id: 12, name: 'Bea Sample' }] }) };
  before(async () => {
    db = await openDb();
    await seed(db);
    writes = createWriteLog({ db });
    changes = createBookingChanges({ db, schedule });
    await db.query("INSERT INTO users (email, name) VALUES ('kim@example.com', 'Kim Example')");
    const stamp = (id, when) => db.query('UPDATE l27_writes SET at = $2 WHERE id = $1', [id, when]);
    const last = async () => Number((await db.query('SELECT max(id) AS id FROM l27_writes')).rows[0].id);

    // 1. Kim edits the booking (first edit from the platform).
    await writes.record({ email: 'Kim@Example.com', source: 'app screens', method: 'PUT', path: '/v1/staff/bookings/700', body: edit(), outcome: 'done', status: 200 });
    await stamp(await last(), '2026-12-10T15:00:00Z');
    // 2. An edit while saving is off: recorded, not sent.
    await writes.record({ email: 'kim@example.com', source: 'app screens', method: 'PUT', path: '/v1/staff/bookings/700', body: edit({ duration: 240 }), outcome: 'blocked', status: 403 });
    await stamp(await last(), '2026-12-10T15:30:00Z');
    // 3. Kim moves it and adds a cleaner. The planner notices both a few minutes later.
    await writes.record({ email: 'kim@example.com', source: 'app screens', method: 'PUT', path: '/v1/staff/bookings/700', body: edit({ service_date: '2026-12-16T13:00:00', teams: [{ id: 11 }, { id: 12 }] }), outcome: 'done', status: 200 });
    await stamp(await last(), '2026-12-10T16:00:00Z');
    await db.query("INSERT INTO schedule_changes (key, kind, due, visit_key, title, detail, created_at) VALUES ('moved:700:a', 'moved', '2026-12-16', '700', 'Client moved from Tue Dec 15 8:00 to Wed Dec 16 13:00', '{}', '2026-12-10T16:03:00Z')");
    // 4. Somebody changes the cleaner in Launch27 itself the next day: only the planner saw it.
    await db.query(`INSERT INTO schedule_changes (key, kind, due, visit_key, title, detail, created_at) VALUES ('cleaner_changed:700:12', 'cleaner_changed', '2026-12-16', '700', 'Client · Wed Dec 16: Ada Example & Bea Sample → Bea Sample', '{"from":[11,12],"to":[12]}', '2026-12-11T14:00:00Z')`);
    // A planner problem on the same visit is not a change to the booking.
    await db.query("INSERT INTO schedule_changes (key, kind, due, visit_key, title, detail, created_at) VALUES ('unassigned:700', 'unassigned', '2026-12-16', '700', 'No cleaner', '{}', '2026-12-11T14:00:00Z')");
    // 5. The planner assigns, by someone with no user row; another booking's write is not ours.
    await writes.record({ email: 'new.person@example.com', source: 'planner assign', method: 'POST', path: '/v1/staff/bookings/assign/teams', body: { booking_ids: [700], teams: [{ id: 99, hours: 3 }] }, outcome: 'refused', status: 422, error: 'no' });
    await stamp(await last(), '2026-12-12T09:00:00Z');
    await writes.record({ email: 'kim@example.com', source: 'app screens', method: 'PUT', path: '/v1/staff/bookings/701', body: edit({ id: 701 }), outcome: 'done', status: 200 });
    // 6. A text to the customer from a conversation linked to the booking; a note and a reply are not notifications.
    const kim = Number((await db.query("SELECT id FROM users WHERE email = 'kim@example.com'")).rows[0].id);
    const contact = await db.tx((q) => svc.createContact(q, { name: 'Cora Client', roles: ['customer'], l27_customer_id: 5 }));
    const conv = Number((await db.query("INSERT INTO conversations (contact_id, channel, l27_booking_id) VALUES ($1, 'sms', 700) RETURNING id", [contact.id])).rows[0].id);
    await db.query("INSERT INTO messages (conversation_id, kind, direction, channel, body, author_id, delivery_state, created_at) VALUES ($1, 'message', 'out', 'sms', 'On our way', $2, 'sent', '2026-12-13T12:00:00Z')", [conv, kim]);
    await db.query("INSERT INTO messages (conversation_id, kind, direction, channel, body, delivery_state, created_at) VALUES ($1, 'message', 'in', 'sms', 'Thanks', 'received', '2026-12-13T12:05:00Z')", [conv]);
    await db.query("INSERT INTO messages (conversation_id, kind, body, author_id, created_at) VALUES ($1, 'note', 'Internal', $2, '2026-12-13T12:06:00Z')", [conv, kim]);
    await db.query("INSERT INTO messages (conversation_id, kind, direction, channel, body, author_id, delivery_state, created_at) VALUES ($1, 'message', 'out', 'email', 'Receipt', NULL, 'not_connected', '2026-12-13T13:00:00Z')", [conv]);
    changes.conv = conv;
  });
  after(() => db.close());

  test('newest first: who, what, when, where it came from, and whether Launch27 took it', async () => {
    const { events, launch27_history: l27 } = await changes.list(700);
    assert.deepEqual(events.map((e) => [e.at, e.source, e.who, e.what, e.outcome]), [
      [at('2026-12-13T13:00:00Z'), 'platform', 'Sent automatically', 'Email sent to the customer', 'failed'],
      [at('2026-12-13T12:00:00Z'), 'platform', 'Kim Example', 'Text sent to the customer', 'done'],
      [at('2026-12-12T09:00:00Z'), 'platform', 'new.person@example.com', 'Cleaners set', 'refused'],
      [at('2026-12-11T14:00:00Z'), 'launch27', null, 'Cleaner changed', null],
      [at('2026-12-10T16:00:00Z'), 'platform', 'Kim Example', 'Booking edited', 'done'],
      [at('2026-12-10T15:30:00Z'), 'platform', 'Kim Example', 'Booking edited', 'blocked'],
      [at('2026-12-10T15:00:00Z'), 'platform', 'Kim Example', 'Booking edited', 'done'],
    ]);
    // Launch27's own Changes list is read by the page with the person's own login.
    assert.deepEqual(l27, { available: true, read_by: 'browser' });
  });

  test('an edit is compared with the last one Launch27 took, not with one that was never sent', async () => {
    const { events } = await changes.list(700);
    const moved = events.find((e) => e.at === at('2026-12-10T16:00:00Z'));
    assert.deepEqual(moved.changes, [
      { field: 'Date and time', from: 'Tue Dec 15, 8:00 am', to: 'Wed Dec 16, 1:00 pm' },
      { field: 'Cleaners', from: 'Ada Example', to: 'Ada Example, Bea Sample' },
    ]);
    // The planner saw the same move three minutes later: kept on this line, not listed twice.
    assert.equal(moved.confirmed, 'Client moved from Tue Dec 15 8:00 to Wed Dec 16 13:00');
    const blocked = events.find((e) => e.outcome === 'blocked');
    assert.deepEqual(blocked.changes, [{ field: 'Length', from: '3 h', to: '4 h' }]);
    assert.equal(blocked.note, 'Not sent: saving to Launch27 was off');
  });

  test('a change made in Launch27 itself shows what it was and what it became, and says who is not known', async () => {
    const { events } = await changes.list(700);
    const seen = events.find((e) => e.source === 'launch27');
    assert.deepEqual(seen.changes, [{ field: 'Cleaners', from: 'Ada Example, Bea Sample', to: 'Bea Sample' }]);
    assert.equal(seen.who, null);
    assert.match(seen.note, /Made in Launch27/);
    assert.ok(!events.some((e) => e.what === 'No cleaner'), 'planner problems are not booking changes');
  });

  test('messages link to their conversation; a refused change and an unsent message say so', async () => {
    const { events } = await changes.list(700);
    const text = events.find((e) => e.what === 'Text sent to the customer');
    assert.equal(text.link, `/inbox/${changes.conv}`);
    assert.deepEqual(text.changes, [{ field: 'To', to: 'Cora Client' }]);
    assert.ok(!JSON.stringify(events).includes('On our way'), 'the message text stays in the inbox');
    assert.equal(events.find((e) => e.what === 'Email sent to the customer').note, 'Not sent: no texting or email connected here');
    const refused = events.find((e) => e.outcome === 'refused');
    assert.deepEqual([refused.note, refused.from_screen, refused.changes], ['Launch27 refused it, so nothing changed', 'Scheduling planner', [{ field: 'Cleaners', to: 'Cleaner #99' }]]);
  });

  test('a booking with nothing recorded, and one that is not a booking', async () => {
    assert.deepEqual((await changes.list(999)).events, []);
    await assert.rejects(() => changes.list('abc'), (e) => e.status === 400);
  });

  test('the list still comes back when the planner has not read Launch27 yet', async () => {
    const bare = createBookingChanges({ db, schedule: { cleaners: async () => { throw new Error('not ready'); } } });
    const { events } = await bare.list(700);
    assert.equal(events.find((e) => e.source === 'launch27').changes[0].to, 'Cleaner #12');
  });
});

describe('/api/bookings/:id/changes', () => {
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

  test('needs a sign-in, is open to everyone signed in, and reads nothing from Launch27', async () => {
    assert.equal((await fetch(`${base}/api/bookings/700/changes`)).status, 401);
    const cookie = (await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'agent@example.com', password: 'x' }) })).headers.get('set-cookie').split(';')[0];
    await createWriteLog({ db }).record({ email: 'agent@example.com', source: 'app screens', method: 'POST', path: '/v1/staff/bookings/700/cancel', body: { reason: 'Away' }, outcome: 'done', status: 200 });
    const before = outbound.length;
    const res = await fetch(`${base}/api/bookings/700/changes`, { headers: { cookie } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.events.map((e) => [e.what, e.changes]), [['Booking cancelled', [{ field: 'Reason', to: 'Away' }]]]);
    assert.equal(body.launch27_history.available, true);
    assert.equal((await fetch(`${base}/api/bookings/abc/changes`, { headers: { cookie } })).status, 400);
    assert.deepEqual(outbound.slice(before), []);
  });
});

// A client tips online in Launch27: the planner's read notices it (booking_tip_changes) and the
// booking's Changes tab lists it, with the tip before and after.
describe('booking changes: tips changed in Launch27', () => {
  let db;
  let changes;
  let writes;
  const tip = (booking, from, to, prev, seen) => db.query('INSERT INTO booking_tip_changes (booking_id, tip_from, tip_to, visit_date, prev_read_at, seen_at) VALUES ($1,$2,$3,$4,$5,$6)', [booking, from, to, '2026-12-15', prev, seen]);
  before(async () => {
    db = await openDb();
    await seed(db);
    writes = createWriteLog({ db });
    changes = createBookingChanges({ db, schedule: { cleaners: async () => ({ cleaners: [] }) } });
    await db.query("INSERT INTO users (email, name) VALUES ('kim@example.com', 'Kim Example')");
    const stamp = async (when) => db.query('UPDATE l27_writes SET at = $1 WHERE id = (SELECT max(id) FROM l27_writes)', [when]);
    // Booking 800: the client tips $20 after the visit, then makes it $25, then takes it off.
    await tip(800, 0, 20, '2026-12-17T13:00:00Z', '2026-12-17T14:00:00Z');
    await tip(800, 20, 25, '2026-12-17T14:00:00Z', '2026-12-17T15:00:00Z');
    await tip(800, 25, 0, null, '2026-12-17T18:00:00Z');
    // Booking 801: Kim saves a $15 tip with the Tip button; the planner sees it on its next read.
    await writes.record({ email: 'kim@example.com', source: 'app screens', method: 'PUT', path: '/v1/staff/bookings/801/tip', body: { tip: 15 }, outcome: 'done', status: 200 });
    await stamp('2026-12-17T14:10:00Z');
    await tip(801, 0, 15, '2026-12-17T14:00:00Z', '2026-12-17T15:00:00Z');
    // Booking 802: a tip refused by Launch27, then the client tips $15 themselves later.
    await writes.record({ email: 'kim@example.com', source: 'app screens', method: 'PUT', path: '/v1/staff/bookings/802/tip', body: { tip: 15 }, outcome: 'refused', status: 422, error: 'no' });
    await stamp('2026-12-17T14:10:00Z');
    await tip(802, 0, 15, '2026-12-17T14:00:00Z', '2026-12-17T15:00:00Z');
  });
  after(() => db.close());

  test('a tip added, changed and removed in Launch27: old and new, newest first, who not known', async () => {
    const { events } = await changes.list(800);
    assert.deepEqual(events.map((e) => [e.at, e.source, e.kind, e.what, e.changes, e.who]), [
      ['2026-12-17T18:00:00.000Z', 'launch27', 'tip', 'Tip removed', [{ field: 'Tip', from: '$25.00', to: '$0.00' }], null],
      ['2026-12-17T15:00:00.000Z', 'launch27', 'tip', 'Tip changed', [{ field: 'Tip', from: '$20.00', to: '$25.00' }], null],
      ['2026-12-17T14:00:00.000Z', 'launch27', 'tip', 'Tip added', [{ field: 'Tip', from: '$0.00', to: '$20.00' }], null],
    ]);
    const added = events.at(-1);
    assert.equal(added.noticed, true);
    assert.equal(added.noticed_since, '2026-12-17T13:00:00.000Z');
    assert.equal(added.note, "Made in Launch27 (for example a client tipping online) after Dec 17, 8:00 a.m., when the platform last read it. Noticed on the platform's next read, so the time shown is when it was seen.");
    assert.equal(events[0].noticed_since, null);
    assert.equal(events[0].note, "Made in Launch27 (for example a client tipping online). Noticed on the platform's next read, so the time shown is when it was seen.");
  });

  test('a tip saved from the platform and seen on the next read is one line, the platform\'s', async () => {
    const { events } = await changes.list(801);
    assert.deepEqual(events.map((e) => [e.source, e.who, e.what, e.outcome]), [['platform', 'Kim Example', 'Tip set', 'done']]);
    assert.equal(events[0].confirmed, 'Tip of $15.00 seen in Launch27');
  });

  test('a tip Launch27 refused from the platform does not hide the tip the client then added', async () => {
    const { events } = await changes.list(802);
    assert.deepEqual(events.map((e) => [e.source, e.what, e.outcome]), [['launch27', 'Tip added', null], ['platform', 'Tip set', 'refused']]);
  });
});
