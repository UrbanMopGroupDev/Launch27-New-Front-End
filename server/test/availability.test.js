// Cleaner availability changed from the portal (docs/availability.md): the checks, what Launch27 is
// sent, the visits a change leaves outside the cleaner's hours, and the save through the planner.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkChanges, checkWeekly, dateRange, toRows, visitsAffected, createAvailabilityHistory, weeklyRequest } from '../src/schedule/availability.js';
import { createSchedule } from '../src/schedule/service.js';
import { createWriteLog } from '../src/writes.js';
import { createMockLaunch27 } from '../src/mock/launch27.js';
import { utilizationFacts, utilizationReport } from '../src/reports/utilization.js';
import { openDb } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';

const quiet = { info() {}, warn() {}, error() {} };
const NOW = Date.parse('2026-11-02T14:00:00Z'); // Mon Nov 2, 9 am Toronto
const weekly = [1, 2, 3, 4, 5].map((d) => ({ weekday: d, dayoff: false, start_time: '08:00', end_time: '17:00' }));

describe('availability: checks and rows', () => {
  test('checkChanges keeps today to a year ahead, each date once, valid times', () => {
    assert.deepEqual(checkChanges([{ date: '2026-11-03', dayoff: true }], '2026-11-02'), [{ date: '2026-11-03', dayoff: true }]);
    assert.deepEqual(checkChanges([{ date: '2026-11-03', start_time: '09:00', end_time: '13:00' }], '2026-11-02'), [{ date: '2026-11-03', start_time: '09:00', end_time: '13:00' }]);
    assert.throws(() => checkChanges([{ date: '2026-11-01', dayoff: true }], '2026-11-02'), /past/);
    assert.throws(() => checkChanges([{ date: '2028-01-01', dayoff: true }], '2026-11-02'), /year/);
    assert.throws(() => checkChanges([{ date: '2026-11-03', dayoff: true }, { date: '2026-11-03', usual: true }], '2026-11-02'), /twice/);
    assert.throws(() => checkChanges([{ date: '2026-11-03', start_time: '13:00', end_time: '09:00' }], '2026-11-02'), /after the start/);
    assert.throws(() => checkChanges([], '2026-11-02'), /which dates/);
  });
  test('dateRange lists the days and caps the span', () => {
    assert.deepEqual(dateRange('2026-11-03', '2026-11-05'), ['2026-11-03', '2026-11-04', '2026-11-05']);
    assert.throws(() => dateRange('2026-11-05', '2026-11-03'), /on or after/);
    assert.throws(() => dateRange('2026-11-01', '2027-03-01'), /At most/);
  });
  test('toRows: back to usual hours is the weekday\'s hours, or a day off; split days are refused', () => {
    assert.deepEqual(toRows([{ date: '2026-11-03', usual: true }], weekly), [{ date: '2026-11-03', start_time: '08:00', end_time: '17:00' }]);
    assert.deepEqual(toRows([{ date: '2026-11-08', usual: true }], weekly), [{ date: '2026-11-08', dayoff: true }]); // a Sunday
    const split = [{ weekday: 2, dayoff: false, start_time: '08:00', end_time: '12:00' }, { weekday: 2, dayoff: false, start_time: '13:00', end_time: '17:00' }];
    assert.throws(() => toRows([{ date: '2026-11-03', usual: true }], split), (e) => e.status === 409 && /split/.test(e.message));
  });
  test('visitsAffected: every visit on a day off, visits outside new hours', () => {
    const days = [{ date: '2026-11-03', visits: [{ id: 7, start: 540, duration: 180, time: '9:00', end: '12:00', customer: 'Client 1' }] }];
    assert.equal(visitsAffected([{ date: '2026-11-03', dayoff: true }], days).length, 1);
    assert.equal(visitsAffected([{ date: '2026-11-03', start_time: '08:00', end_time: '12:00' }], days).length, 0);
    assert.deepEqual(visitsAffected([{ date: '2026-11-03', start_time: '10:00', end_time: '17:00' }], days), [{ date: '2026-11-03', time: '9:00', end: '12:00', customer: 'Client 1', booking_id: 7 }]);
  });
});

function world() {
  const teams = [{ id: 1, title: '(1)(F)Ann Usual', latitude: 45.4, longitude: -75.7, share: 22, tags_info: [] }];
  const dated = [];
  const posts = [];
  const bookings = [{ id: 2001, service_date: '2026-11-03T14:00:00Z', duration: 180, frequency: { name: 'One time' }, address: { latitude: 45.4, longitude: -75.7, city: 'Ottawa' }, user: { id: 1, name: 'Client 1', tags_info: [] }, services: [{ name: 'Standard clean' }], teams: [{ id: 1, hours: 3 }] }];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/latest/login') return json({ bearer: 'b' });
    if (u.pathname === '/v1/staff/teams') return json(Number(u.searchParams.get('offset')) ? [] : teams);
    if (u.pathname === '/v1/staff/teams/1/availability/notes') return json([{ id: 5, start_date: '2026-11-03', end_date: '2026-11-04', note: 'Test appointment' }]);
    if (u.pathname === '/v1/staff/teams/1/availability') {
      if (init.method === 'POST') {
        const body = JSON.parse(init.body);
        posts.push(body);
        for (const r of body) {
          const i = dated.findIndex((x) => x.date === r.date);
          if (i >= 0) dated.splice(i, 1);
          dated.push({ id: 9000 + posts.length, weekday: null, ...r, start_time: r.dayoff ? null : r.start_time, end_time: r.dayoff ? null : r.end_time });
        }
        return json(dated.filter((x) => body.some((r) => r.date === x.date)));
      }
      const from = u.searchParams.get('from');
      const to = u.searchParams.get('to');
      return json([...weekly.map((r) => ({ ...r, date: null })), ...(from && to ? dated.filter((r) => r.date >= from && r.date <= to) : [])]);
    }
    if (u.pathname === '/v1/staff/bookings') {
      const from = u.searchParams.get('from');
      const to = u.searchParams.get('to');
      return json(Number(u.searchParams.get('offset')) ? [] : bookings.filter((b) => b.service_date.slice(0, 10) >= from && b.service_date.slice(0, 10) <= to));
    }
    return json({ error: 'nf' }, 404);
  };
  return { dated, posts, fetchImpl };
}

describe('availability: usual weekly hours', () => {
  const week = (over = {}) => [0, 1, 2, 3, 4, 5, 6].map((wd) => over[wd] || (wd === 0 || wd === 6 ? { weekday: wd, dayoff: true } : { weekday: wd, blocks: [{ start_time: '08:00', end_time: '17:00' }] }));
  test('checkWeekly: seven days, day off or blocks, no overlaps', () => {
    const rows = checkWeekly(week({ 2: { weekday: 2, blocks: [{ start_time: '13:00', end_time: '17:00' }, { start_time: '08:00', end_time: '12:00' }] } }));
    assert.equal(rows.filter((r) => r.weekday === 2).length, 2);
    assert.equal(rows.find((r) => r.weekday === 2).start_time, '08:00');
    assert.equal(rows.find((r) => r.weekday === 0).dayoff, true);
    assert.throws(() => checkWeekly(week().slice(0, 6)), /seven/);
    assert.throws(() => checkWeekly(week({ 3: { weekday: 3, blocks: [{ start_time: '08:00', end_time: '12:00' }, { start_time: '11:00', end_time: '15:00' }] } })), /overlap/);
    assert.throws(() => checkWeekly(week({ 3: { weekday: 3, blocks: [{ start_time: '12:00', end_time: '08:00' }] } })), /after the start/);
    assert.deepEqual(weeklyRequest(7, [{ weekday: 1, dayoff: false, start_time: '08:00', end_time: '17:00' }]).body, [{ weekday: 1, date: null, dayoff: false, start_time: '08:00', end_time: '17:00' }]);
  });
});

describe('availability: read and save through the planner', () => {
  test('a day off is sent to Launch27, logged, and the planner sees it at once', async () => {
    const w = world();
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const writes = createWriteLog({ db });
    const s = createSchedule({ db, config, fetchImpl: w.fetchImpl, log: quiet, now: () => NOW, writes });
    await s.sync();

    const live = await s.readAvailability(1, '2026-11-03', '2026-11-03', 'b');
    assert.equal(live.weekly.length, 5);
    const before = await s.availabilityDays(1, '2026-11-03', '2026-11-03', live);
    assert.equal(before[0].kind, 'usual');
    assert.equal(before[0].visits.length, 1);
    assert.equal(before[0].visits[0].outside, false);
    assert.deepEqual(before[0].notes, ['Test appointment']);

    await s.saveAvailability(1, [{ date: '2026-11-03', dayoff: true }], 'b', 'ops@example.com', 'mark a day off');
    assert.deepEqual(w.posts, [[{ date: '2026-11-03', dayoff: true }]]);
    const logged = (await writes.list()).rows.filter((r) => r.source === 'mark a day off');
    assert.equal(logged.length, 1);
    assert.equal(logged[0].outcome, 'done');
    assert.equal(logged[0].user_email, 'ops@example.com');
    // The planner's copy has the day off now: her visit that day is flagged.
    assert.ok((await s.changes()).items.some((i) => i.title.includes('Ann Usual')));
    // The profile's Working hours and the plan show the Launch27 day off (not only portal marks).
    const prof = await s.cleanerProfile(1);
    assert.ok(prof.days_off.includes('2026-11-03'));
    assert.equal((await s.plan(1)).weeks[0].cells.find((x) => x.date === '2026-11-03').unavailable, true);
    await s.saveAvailability(1, [{ date: '2026-11-04', start_time: '09:00', end_time: '13:00' }], 'b');
    assert.deepEqual((await s.cleanerProfile(1)).changed_days.map((x) => x.date), ['2026-11-04']);
    // The team view shows the same day off and the changed hours.
    const team = await s.teamAvailability({ from: '2026-11-02', days: 7 });
    const ann = team.cleaners.find((x) => x.id === 1);
    assert.equal(ann.days.find((x) => x.date === '2026-11-03').state, 'off');
    assert.equal(ann.days.find((x) => x.date === '2026-11-04').state, 'changed');
    assert.equal(ann.days.find((x) => x.date === '2026-11-05').state, 'work');
    assert.equal(ann.days.find((x) => x.date === '2026-11-07').state, 'none');
    assert.equal(ann.week.days_off, 1);
    const after = await s.availabilityDays(1, '2026-11-03', '2026-11-03', await s.readAvailability(1, '2026-11-03', '2026-11-03', 'b'));
    assert.equal(after[0].kind, 'day_off');
    assert.equal(after[0].visits[0].outside, true);

    // Back to the usual hours: saved with the weekly hours, read as usual again.
    await s.saveAvailability(1, toRows([{ date: '2026-11-03', usual: true }], live.weekly), 'b');
    const back = await s.availabilityDays(1, '2026-11-03', '2026-11-03', await s.readAvailability(1, '2026-11-03', '2026-11-03', 'b'));
    assert.equal(back[0].kind, 'usual');

    const history = createAvailabilityHistory({ db });
    await history.record([{ cleaner_id: 1, cleaner_name: 'Ann Usual', date: '2026-11-03', before: { hours: '8:00–17:00', kind: 'usual' }, after: { date: '2026-11-03', dayoff: true }, outcome: 'saved', source: 'mark_off', by_name: 'Ops' }]);
    const rows = await history.list(1);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].date, '2026-11-03');
    assert.equal(rows[0].source, 'mark_off');
  });

  test('weekly hours and exclude: saved against the test Launch27, refused against the live one until recorded', async () => {
    const w = world();
    const extra = [];
    const fetchImpl = async (url, init = {}) => {
      if ((init.method === 'POST' && !url.includes('/login')) || init.method === 'PUT') extra.push({ path: new URL(url).pathname, method: init.method, body: JSON.parse(init.body) });
      if (init.method === 'PUT') return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      return w.fetchImpl(url, init);
    };
    const db = await openDb();
    const base = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const writes = createWriteLog({ db });
    const s = createSchedule({ db, config: base, fetchImpl, log: quiet, now: () => NOW, writes });
    await s.sync();
    // Tuesdays off from now on: her Nov 3 visit would be outside.
    const rows = checkWeekly([0, 1, 2, 3, 4, 5, 6].map((wd) => (wd === 0 || wd === 6 || wd === 2 ? { weekday: wd, dayoff: true } : { weekday: wd, blocks: [{ start_time: '08:00', end_time: '17:00' }] })));
    assert.deepEqual((await s.weeklyAffected(1, rows)).map((v) => v.date), ['2026-11-03']);
    await s.saveWeekly(1, rows, 'b', 'ops@example.com');
    assert.equal(extra[0].path, '/v1/staff/teams/1/availability');
    assert.equal(extra[0].body.length, 7);
    assert.equal((await s.plan(1)).weeks[0].cells.find((x) => x.date === '2026-11-03')?.off ?? true, true);
    await s.setExcluded(1, true, 'b');
    assert.deepEqual(extra[1], { path: '/v1/staff/teams/1', method: 'PUT', body: { options: { excluded_from_spots: true } } });
    assert.equal(await s.isExcluded(1), true);

    const live = createSchedule({ db, config: { ...base, l27Mode: 'live' }, fetchImpl, log: quiet, now: () => NOW, writes });
    const sent = extra.length;
    await assert.rejects(() => live.saveWeekly(1, rows, 'b'), (e) => e.status === 409 && e.code === 'needs_recording');
    await assert.rejects(() => live.setExcluded(1, true, 'b'), (e) => e.code === 'needs_recording');
    assert.equal(extra.length, sent);
  });

  test('with Launch27 writes off nothing is sent, and the attempt is logged as blocked', async () => {
    const w = world();
    const db = await openDb();
    const config = { ...loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' }), allowWrites: false };
    const writes = createWriteLog({ db });
    const s = createSchedule({ db, config, fetchImpl: w.fetchImpl, log: quiet, now: () => NOW, writes });
    await s.sync();
    await assert.rejects(() => s.saveAvailability(1, [{ date: '2026-11-03', dayoff: true }], 'b'), (e) => e.status === 403);
    assert.equal(w.posts.length, 0);
    assert.equal((await writes.list()).rows[0].outcome, 'blocked');
  });
});

describe('availability: test Launch27', () => {
  test('saves dated rows as Launch27 does and returns them on a range read', async () => {
    const f = createMockLaunch27({ now: () => NOW });
    const init = (method, body) => ({ method, headers: { authorization: 'Bearer mock-bearer', 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const bad = await f('https://mock.test/v1/staff/teams/1/availability', init('POST', { date: '2026-11-03' }));
    assert.equal(bad.status, 400);
    const ok = await f('https://mock.test/v1/staff/teams/1/availability', init('POST', [{ date: '2026-11-03', dayoff: true }]));
    assert.equal(ok.status, 200);
    const rows = await (await f('https://mock.test/v1/staff/teams/1/availability?from=2026-11-03&to=2026-11-03', init('GET'))).json();
    assert.ok(rows.some((r) => r.date === '2026-11-03' && r.dayoff));
  });
});

// The whole path against the test Launch27: the planner saves, Launch27 keeps, the planner reads back.
describe('availability: the same hours on several days, a split Friday, and Exclude', () => {
  const BEARER = 'mock-bearer';
  async function planner(l27Mode = 'mock') {
    const fetchImpl = createMockLaunch27({ now: () => NOW });
    const db = await openDb();
    const config = { ...loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' }), l27Mode };
    const writes = createWriteLog({ db });
    const s = createSchedule({ db, config, fetchImpl, log: quiet, now: () => NOW, writes });
    return { s, writes, fetchImpl };
  }
  const FRIDAY = [{ start_time: '08:00', end_time: '13:00' }, { start_time: '14:15', end_time: '18:00' }];
  const week = () => checkWeekly([0, 1, 2, 3, 4, 5, 6].map((wd) => (wd === 0 || wd === 6 ? { weekday: wd, dayoff: true } : { weekday: wd, blocks: wd === 5 ? FRIDAY : [{ start_time: '08:00', end_time: '17:00' }] })));

  test('Monday to Thursday 8–5 and a Friday of 8–1 and 2:15–6 are saved and read back the same', async () => {
    const { s, writes } = await planner();
    await s.sync();
    const id = (await s.cleaners()).cleaners.find((c) => c.assignable).id;
    const rows = week();
    assert.deepEqual(rows.filter((r) => r.weekday === 5).map((r) => [r.start_time, r.end_time]), [['08:00', '13:00'], ['14:15', '18:00']]);
    await s.saveWeekly(id, rows, BEARER, 'ops@example.com');
    const read = await s.readAvailability(id, '2026-11-02', '2026-11-08', BEARER);
    const byDay = (wd) => read.weekly.filter((r) => r.weekday === wd && !r.dayoff).map((r) => [r.start_time, r.end_time]).sort();
    for (const wd of [1, 2, 3, 4]) assert.deepEqual(byDay(wd), [['08:00', '17:00']]);
    assert.deepEqual(byDay(5), [['08:00', '13:00'], ['14:15', '18:00']], 'both Friday blocks survive the save');
    assert.deepEqual([byDay(6), byDay(0)], [[], []]);
    // The break is closed in the planner too: 1:00 to 2:15 on Friday is not bookable.
    const friday = (await s.availabilityDays(id, '2026-11-06', '2026-11-06', read))[0];
    assert.equal(friday.hours, '8am–1pm, 2:15pm–6pm');
    const log = (await writes.list()).rows[0];
    assert.equal(log.outcome, 'done');
  });

  test('against the live Launch27 the same save is refused, nothing is sent, and the refusal is logged', async () => {
    const { s, writes } = await planner('mock');
    await s.sync();
    const id = (await s.cleaners()).cleaners.find((c) => c.assignable).id;
    // Same database and Launch27 stand-in, but the server believes it is talking to the live Launch27.
    const sent = [];
    const { s: live, writes: liveWrites } = await (async () => {
      const fetchImpl = createMockLaunch27({ now: () => NOW });
      const spy = async (url, init = {}) => { if (init.method && init.method !== 'GET' && !String(url).includes('/login')) sent.push(String(url)); return fetchImpl(url, init); };
      const db = await openDb();
      const config = { ...loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' }), l27Mode: 'live' };
      const w = createWriteLog({ db });
      return { s: createSchedule({ db, config, fetchImpl: spy, log: quiet, now: () => NOW, writes: w }), writes: w };
    })();
    await assert.rejects(() => live.saveWeekly(id, week(), BEARER, 'ops@example.com'), (e) => e.status === 409 && e.code === 'needs_recording');
    await assert.rejects(() => live.setExcluded(id, true, BEARER, 'ops@example.com'), (e) => e.status === 409 && e.code === 'needs_recording');
    assert.deepEqual(sent, [], 'no request left for Launch27');
    const rows = (await liveWrites.list()).rows;
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.outcome === 'blocked' && /recording/.test(r.error || r.detail || JSON.stringify(r))));
    assert.equal((await writes.list()).rows.length, 0);
  });

  test('an excluded cleaner is not offered or ranked, is named as left out, and has no capacity; put back, they return', async () => {
    const { s } = await planner();
    await s.sync();
    const before = await s.findSlots({ duration: 120, kind: 'one', days: 14, limit: 200 });
    const id = before.slots[0].cleaner.id;
    const name = before.slots[0].cleaner.name;
    assert.deepEqual(before.excluded_out, []);
    const cap = async () => (await s.utilizationSource()).cleaners.find((c) => c.id === id);
    assert.equal((await cap()).excluded, false);

    await s.setExcluded(id, true, BEARER, 'ops@example.com');
    assert.equal(await s.isExcluded(id), true);
    const out = await s.findSlots({ duration: 120, kind: 'one', days: 14, limit: 200 });
    assert.ok(out.slots.length > 0 && out.slots.every((x) => x.cleaner.id !== id), 'never offered while excluded');
    assert.deepEqual(out.excluded_out, [{ id, name, reason: 'Excluded from schedule in Launch27' }]);
    assert.equal((await cap()).excluded, true);
    assert.ok((await s.teamAvailability({})).cleaners.find((c) => c.id === id).excluded, 'Contacts › Cleaners shows Excluded');

    await s.setExcluded(id, false, BEARER, 'ops@example.com');
    const back = await s.findSlots({ duration: 120, kind: 'one', days: 14, limit: 200 });
    assert.ok(back.slots.some((x) => x.cleaner.id === id));
    assert.deepEqual(back.excluded_out, []);
  });

  test('hours filled: an excluded cleaner\'s hours are not capacity (their booked visits still count)', () => {
    const hours = [1, 2, 3, 4, 5].map((d) => ({ id: d, date: null, weekday: d, dayoff: false, start_time: '09:00', end_time: '17:00' }));
    const home = { lat: 45.4215, lng: -75.6972 };
    const mk = (id, excluded) => ({ id, name: `Cleaner ${id}`, area: 'Central', assignable: true, excluded, location_ids: [1], ...home, rules: {}, availability: hours });
    const visits = [{ key: 'v1', date: '2026-11-10', start: 540, end: 720, duration: 180, team_ids: [2], team_hours: {}, location_id: 1, customer_id: 100, kind: 'weekly', ...home }];
    const report = (cleaners) => utilizationReport({ facts: utilizationFacts({ today: '2026-11-09', cleaners, visits, holidays: [], until: '2026-11-13' }), from: '2026-11-09', to: '2026-11-13', maxTo: '2026-11-13' });
    const both = report([mk(1, false), mk(2, false)]).totals;
    const one = report([mk(1, false), mk(2, true)]).totals;
    assert.equal(both.available_h, 80, 'two cleaners, five 8-hour days each');
    assert.equal(one.available_h, 40, 'the excluded cleaner adds no hours');
    assert.equal(one.excluded_h, 40, 'their hours are shown as excluded, not lost');
    assert.equal(one.assigned_h, both.assigned_h, 'their booked visit is still counted');
  });
});
