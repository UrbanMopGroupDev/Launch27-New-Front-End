// Check-in and late-arrival alerts (P1-6): the flags, the job, the Slack post, the routes.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { arrivalWindow, createLateAlerts, lateList, lateStatus, slackText, LATE_EVERY_MS } from '../src/alerts/late.js';
import { createMockLaunch27 } from '../src/mock/launch27.js';
import { createSyncBearer } from '../src/inbox/lookup.js';
import { openDb } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';

const quiet = { info() {}, warn() {}, error() {} };
const at = (hhmm) => Date.parse(`2026-12-14T${hhmm}:00-05:00`); // Toronto, Monday Dec 14
const iso = (hhmm) => new Date(at(hhmm)).toISOString();
// An 8–9 visit with one cleaner. tt: { enroute, checkin } as Toronto clock times.
const visit = (id, { start = '08:00', window = 60, cleaner = [9001, '(1) Ada Example'], tt = null, active = true, customer = 'Test Client' } = {}) => ({
  id, active, service_date: iso(start), arrival_window: window, user: { name: customer },
  teams: [{ id: cleaner[0], title: cleaner[1], assigned: true, time_tracking: tt ? { enroute_started_at: tt.enroute ? iso(tt.enroute) : null, checkin_at: tt.checkin ? iso(tt.checkin) : null, checkout_at: null } : null }],
});
const status = (v, now) => lateStatus(v, v.teams[0], at(now));

describe('late alerts: the flags', () => {
  test("each booking's own arrival window is used", () => {
    assert.deepEqual(arrivalWindow(visit(1)).map((x) => new Date(x).toISOString()), [iso('08:00'), iso('09:00')]);
    assert.deepEqual(arrivalWindow(visit(1, { start: '13:00', window: 60 })).map((x) => new Date(x).toISOString()), [iso('13:00'), iso('14:00')]);
    assert.deepEqual(arrivalWindow(visit(1, { start: '10:30', window: 0 })).map((x) => new Date(x).toISOString()), [iso('10:30'), iso('10:30')]);
  });

  test('before the window starts nothing is flagged', () => {
    assert.equal(status(visit(1), '07:59'), null);
  });

  test('window started, no "en route" and no check-in: not on the way', () => {
    assert.deepEqual(status(visit(1), '08:00'), { kind: 'no_enroute', minutes: 0, enroute_at: null, checkin_at: null });
    assert.equal(status(visit(1), '08:20').minutes, 20);
  });

  test('on the way inside the window is fine until the window ends', () => {
    const v = visit(1, { tt: { enroute: '07:50' } });
    assert.equal(status(v, '08:30'), null);
    assert.equal(status(v, '08:59'), null);
  });

  test('window ended with no check-in: not checked in, whether or not they are on the way', () => {
    assert.deepEqual(status(visit(1), '09:00'), { kind: 'no_checkin', minutes: 0, enroute_at: null, checkin_at: null });
    const s = status(visit(1, { tt: { enroute: '08:40' } }), '09:12');
    assert.equal(s.kind, 'no_checkin');
    assert.equal(s.minutes, 12);
    assert.equal(new Date(s.enroute_at).toISOString(), iso('08:40'));
  });

  test('checked in inside the window clears it, even with no "en route"', () => {
    assert.equal(status(visit(1, { tt: { checkin: '08:05' } }), '08:30'), null);
    assert.equal(status(visit(1, { tt: { checkin: '09:00' } }), '11:00'), null);
  });

  test('checked in after the window: arrived late, kept for the day', () => {
    const s = status(visit(1, { tt: { enroute: '08:50', checkin: '09:14' } }), '15:00');
    assert.equal(s.kind, 'late');
    assert.equal(s.minutes, 14);
  });

  test('an afternoon visit uses its own 1–2 window', () => {
    const v = visit(2, { start: '13:00' });
    assert.equal(status(v, '12:59'), null);
    assert.equal(status(v, '13:10').kind, 'no_enroute');
    assert.equal(status(v, '14:05').kind, 'no_checkin');
  });

  test('the list: cancelled visits and unassigned cleaners left out; most urgent first', () => {
    const rows = [
      visit(1, { start: '09:00', cleaner: [9002, '(1) Bea Sample'] }), // not on the way at 9:30
      visit(2, { start: '08:00', cleaner: [9003, '(2) Cy Sample'], tt: { checkin: '09:20' } }), // arrived late
      visit(3, { start: '08:00' }), // not checked in
      visit(4, { start: '08:00', active: false }),
      { ...visit(5, { start: '08:00' }), teams: [{ id: 9004, title: 'Dee Sample', assigned: false, time_tracking: null }] },
      visit(6, { start: '08:00', tt: { checkin: '08:10' } }), // fine
      visit(7, { start: '11:00' }), // not due
    ];
    const list = lateList(rows, at('09:30'));
    assert.deepEqual(list.map((x) => [x.booking_id, x.kind]), [[3, 'no_checkin'], [1, 'no_enroute'], [2, 'late']]);
    assert.equal(list[0].cleaner, 'Ada Example');
    assert.equal(list[0].window, '8:00 AM – 9:00 AM');
    assert.equal(list[0].customer, 'Test Client');
    assert.equal(list[1].cleaner, 'Bea Sample');
  });

  test('a visit with two cleaners is flagged per cleaner', () => {
    const v = visit(1);
    v.teams.push({ id: 9002, title: '(2) Bea Sample', assigned: true, time_tracking: { enroute_started_at: null, checkin_at: iso('08:10'), checkout_at: null } });
    assert.deepEqual(lateList([v], at('09:05')).map((x) => [x.cleaner_id, x.kind]), [[9001, 'no_checkin']]);
  });

  test('the Slack line names the cleaner, the window and the client; no phone or address', () => {
    const [x] = lateList([visit(1, { tt: { enroute: '08:40' } })], at('09:05'));
    assert.equal(slackText(x), ':warning: Ada Example has not checked in (8:00 AM – 9:00 AM window, Test Client). On the way since 8:40 AM.');
    const [y] = lateList([visit(1)], at('09:05'));
    assert.match(slackText(y, 'https://example.test/bookings/1'), /Not marked on the way either\. https:\/\/example\.test\/bookings\/1$/);
  });
});

// A stand-in for Launch27 and Slack: serves `rows` as today's time tracking and records Slack posts.
function fakeWorld(rows) {
  const posts = [];
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    calls.push(`${opts.method || 'GET'} ${u.host}${u.pathname}`);
    const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
    if (u.host === 'slack.com') {
      posts.push(JSON.parse(opts.body));
      return json(200, { ok: true });
    }
    if (u.pathname === '/v1/staff/bookings/time_tracking') {
      assert.equal(u.searchParams.get('from'), '2026-12-14');
      assert.equal(u.searchParams.get('to'), '2026-12-14');
      return json(200, Number(u.searchParams.get('offset')) ? [] : rows());
    }
    return json(404, {});
  };
  return { fetchImpl, posts, calls };
}

async function setup({ rows, config = {}, clock }) {
  const db = await openDb();
  const world = fakeWorld(rows);
  const cfg = { l27BaseUrl: 'https://l27.test', slackBotToken: null, lateAlertsSlackChannel: null, notificationsMode: 'sandbox', publicUrl: null, ...config };
  const late = createLateAlerts({ db, config: cfg, fetchImpl: world.fetchImpl, syncBearer: async () => 'bearer', log: quiet, now: () => clock.t });
  return { db, late, ...world };
}

describe('late alerts: the job', () => {
  test('reads today every few minutes in working hours, and only reads (GET)', async () => {
    const clock = { t: at('05:30') };
    const { late, calls } = await setup({ rows: () => [visit(1)], clock });
    await late.maybeRun();
    assert.equal(calls.length, 0, 'nothing before 6 am');
    clock.t = at('08:10');
    await late.maybeRun();
    assert.equal(calls.length, 1);
    await late.maybeRun();
    assert.equal(calls.length, 1, 'not again inside the interval');
    clock.t += LATE_EVERY_MS;
    await late.maybeRun();
    assert.equal(calls.length, 2);
    clock.t = at('21:30');
    await late.maybeRun();
    assert.equal(calls.length, 2, 'nothing after 9 pm');
    assert.ok(calls.every((c) => c.startsWith('GET l27.test/v1/staff/bookings/time_tracking')));
  });

  test('the panel list: live minutes, first seen, cleared when the cleaner checks in', async () => {
    const clock = { t: at('09:05') };
    let rows = [visit(1), visit(2, { start: '09:00', cleaner: [9002, '(1) Bea Sample'] })];
    const { late, db } = await setup({ rows: () => rows, clock });
    await late.run();
    let out = await late.list();
    assert.deepEqual(out.items.map((x) => [x.booking_id, x.kind, x.minutes]), [[1, 'no_checkin', 5], [2, 'no_enroute', 5]]);
    assert.deepEqual(out.counts, { no_checkin: 1, no_enroute: 1, late: 0 });
    assert.ok(out.items[0].first_seen_at);
    assert.equal(out.slack, false);
    // Between reads the minutes keep counting from the clock.
    clock.t = at('09:07');
    out = await late.list();
    assert.equal(out.items[0].minutes, 7);
    // The cleaner checks in late; the next read clears the flag and it shows as arrived late.
    rows = [visit(1, { tt: { checkin: '09:08' } }), visit(2, { start: '09:00', cleaner: [9002, '(1) Bea Sample'], tt: { enroute: '09:06' } })];
    clock.t = at('09:09');
    await late.run();
    out = await late.list();
    assert.deepEqual(out.items.map((x) => [x.booking_id, x.kind]), [[1, 'late']]);
    const cleared = (await db.query('SELECT kind, cleared_at FROM late_alerts ORDER BY kind')).rows;
    assert.ok(cleared.every((r) => r.cleared_at), 'both flags are cleared in the record');
  });

  test('mark handled: kept, greyed, with who; undo; unknown visit refused', async () => {
    const clock = { t: at('09:05') };
    const { late, db } = await setup({ rows: () => [visit(1)], clock });
    const user = (await db.query("INSERT INTO users (email, name, role) VALUES ('lead@example.com', 'Lee Lead', 'agent') RETURNING id")).rows[0];
    await late.run();
    await late.setHandled({ booking_id: 1, cleaner_id: 9001 }, user.id);
    let out = await late.list();
    assert.equal(out.items[0].handled, true);
    assert.equal(out.items[0].handled_by, 'Lee Lead');
    assert.equal(out.counts.no_checkin, 0, 'handled ones are not counted');
    await late.setHandled({ booking_id: 1, cleaner_id: 9001, handled: false }, user.id);
    out = await late.list();
    assert.equal(out.items[0].handled, false);
    await assert.rejects(() => late.setHandled({ booking_id: 77, cleaner_id: 9001 }, user.id), { status: 404 });
    await assert.rejects(() => late.setHandled({ booking_id: 'x', cleaner_id: 9001 }, user.id), { status: 400 });
  });

  test('Slack is off unless a channel is set: nothing is posted', async () => {
    const clock = { t: at('09:05') };
    const { late, posts } = await setup({ rows: () => [visit(1)], clock, config: { slackBotToken: 'xoxb-test', notificationsMode: 'live' } });
    await late.run();
    assert.equal(posts.length, 0);
  });

  test('Slack needs the token and live notifications too', async () => {
    const clock = { t: at('09:05') };
    const a = await setup({ rows: () => [visit(1)], clock, config: { lateAlertsSlackChannel: 'C123', notificationsMode: 'live' } });
    await a.late.run();
    assert.equal(a.posts.length, 0, 'no token');
    const b = await setup({ rows: () => [visit(1)], clock, config: { lateAlertsSlackChannel: 'C123', slackBotToken: 'xoxb-test', notificationsMode: 'sandbox' } });
    await b.late.run();
    assert.equal(b.posts.length, 0, 'sandbox notifications');
  });

  test('with a channel set: one post per visit not checked in, never repeated, none for "not on the way"', async () => {
    const clock = { t: at('09:05') };
    const rows = [visit(1), visit(2, { start: '09:00', cleaner: [9002, '(1) Bea Sample'] })];
    const { late, posts } = await setup({ rows: () => rows, clock, config: { lateAlertsSlackChannel: 'C123', slackBotToken: 'xoxb-test', notificationsMode: 'live', publicUrl: 'https://ops.example.test' } });
    await late.run();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].channel, 'C123');
    assert.match(posts[0].text, /Ada Example has not checked in \(8:00 AM – 9:00 AM window, Test Client\)/);
    assert.match(posts[0].text, /https:\/\/ops\.example\.test\/bookings\/1$/);
    clock.t = at('09:08');
    await late.run();
    await late.run();
    assert.equal(posts.length, 1, 'the same visit is not posted again');
    // Bea's window ends at 10 with no check-in: one more post.
    clock.t = at('10:02');
    await late.run();
    assert.equal(posts.length, 2);
    assert.match(posts[1].text, /Bea Sample has not checked in/);
    assert.equal((await late.list()).slack, true);
  });

  test('a failed read keeps the last list and says so; a failed Slack post does not stop the job', async () => {
    const clock = { t: at('09:05') };
    let fail = false;
    const db = await openDb();
    const posts = [];
    const fetchImpl = async (url) => {
      const u = new URL(url);
      if (u.host === 'slack.com') return { ok: true, status: 200, json: async () => ({ ok: false, error: 'not_in_channel' }) };
      if (fail) return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => [visit(1)] };
    };
    const late = createLateAlerts({ db, config: { l27BaseUrl: 'https://l27.test', slackBotToken: 'xoxb-test', lateAlertsSlackChannel: 'C123', notificationsMode: 'live' }, fetchImpl, syncBearer: async () => 'bearer', log: quiet, now: () => clock.t });
    await late.run();
    assert.equal(posts.length, 0);
    let out = await late.list();
    assert.equal(out.items.length, 1, 'the flag is listed even though Slack refused');
    fail = true;
    clock.t = at('09:09');
    await late.run();
    out = await late.list();
    assert.equal(out.items.length, 1);
    assert.match(out.error, /503/);
  });

  test('no Launch27 login: the panel says it could not read, with an empty list', async () => {
    const clock = { t: at('09:05') };
    const db = await openDb();
    const late = createLateAlerts({ db, config: { l27BaseUrl: 'https://l27.test' }, fetchImpl: async () => assert.fail('no request without a login'), syncBearer: async () => null, log: quiet, now: () => clock.t });
    const out = await late.list();
    assert.equal(out.taken_at, null);
    assert.deepEqual(out.items, []);
    assert.match(out.error, /login/);
  });

  test('with no list yet, an open panel asks Launch27 at most twice a minute', async () => {
    const clock = { t: at('09:05') };
    const db = await openDb();
    let reads = 0;
    const fetchImpl = async () => {
      reads++;
      return { ok: false, status: 503, json: async () => ({}) };
    };
    const late = createLateAlerts({ db, config: { l27BaseUrl: 'https://l27.test' }, fetchImpl, syncBearer: async () => 'bearer', log: quiet, now: () => clock.t });
    await late.list();
    await late.list();
    clock.t += 10_000;
    await late.list();
    assert.equal(reads, 1);
    clock.t += 30_000;
    const out = await late.list();
    assert.equal(reads, 2);
    assert.match(out.error, /503/);
  });

  test('the list can be narrowed to one business by the planner\'s locations', async () => {
    const clock = { t: at('09:05') };
    const db = await openDb();
    const world = fakeWorld(() => [visit(1), visit(2, { cleaner: [9002, '(1) Bea Sample'] }), visit(3, { cleaner: [9003, '(1) Cy Sample'] })]);
    const schedule = { utilizationSource: async () => ({ visits: [{ id: 1, location_id: 1, customer: 'Ada at 1 Test St' }, { id: 2, location_id: 4 }] }) };
    const late = createLateAlerts({ db, config: { l27BaseUrl: 'https://l27.test' }, fetchImpl: world.fetchImpl, syncBearer: async () => 'bearer', schedule, log: quiet, now: () => clock.t });
    await late.run();
    assert.deepEqual((await late.list({ locations: [1] })).items.map((x) => x.booking_id), [1, 3], 'a visit the planner does not know is shown, not hidden');
    assert.deepEqual((await late.list({ locations: [4] })).items.map((x) => x.booking_id), [2, 3]);
    assert.equal((await late.list()).items.length, 3);
    // The planner's name for the client wins (a partner's booking carries the partner's account name).
    assert.equal((await late.list()).items[0].customer, 'Ada at 1 Test St');
    assert.equal((await late.list()).items[1].customer, 'Test Client');
  });
});

describe('late alerts: on the sample Launch27', () => {
  test('reads the mock with the background login; visits under way show en route before check-in', async () => {
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    // 9:20 am Toronto on a weekday: the 8–9 windows have just ended.
    const clock = Date.parse('2026-12-14T09:20:00-05:00');
    const fetchImpl = createMockLaunch27({ password: 'demo', now: () => clock });
    const late = createLateAlerts({ db, config, fetchImpl, syncBearer: createSyncBearer({ config, fetchImpl }), log: quiet, now: () => clock });
    await late.run();
    const out = await late.list();
    assert.ok(out.taken_at);
    assert.equal(out.slack, false, 'never Slack outside production');
    assert.ok(out.items.some((x) => x.kind === 'no_checkin'), 'the sample has a visit running late');
    for (const x of out.items) {
      assert.ok(['no_checkin', 'no_enroute', 'late'].includes(x.kind));
      assert.ok(x.cleaner && x.window && x.minutes >= 0);
      assert.ok(!x.cleaner.startsWith('('), 'the "(1)" or "(F)(FT)" in front of a cleaner is dropped');
    }
  });
});
