// Reliability card: time off in days (P1-5).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { timeOff, timeOffUnknown } from '../src/reports/time-off.js';
import { createReports } from '../src/reports/service.js';
import { createSchedule } from '../src/schedule/service.js';
import { createMockLaunch27 } from '../src/mock/launch27.js';
import { openDb } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';

const quiet = { info() {}, warn() {}, error() {} };
// Works Monday to Friday, 8 to 4 (8 hours). 2026-11-02 is a Monday.
const weekly = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ date: null, weekday: d, dayoff: d === 0 || d === 6, start_time: d === 0 || d === 6 ? null : '08:00', end_time: d === 0 || d === 6 ? null : '16:00' }));
const off = (date) => ({ date, weekday: null, dayoff: true, start_time: null, end_time: null });
const hours = (date, a, b) => ({ date, weekday: null, dayoff: false, start_time: a, end_time: b });
const run = (rows, extra = {}) => timeOff({ availability: [...weekly, ...rows], from: '2026-11-02', to: '2026-11-15', ...extra });

describe('time off in days', () => {
  test('nothing off: zero days, and known', () => {
    const r = run([]);
    assert.equal(r.known, true);
    assert.equal(r.days, 0);
    assert.deepEqual(r.dates, []);
  });

  test('a day off on a working day is one day; each date counts once', () => {
    const r = run([off('2026-11-03'), off('2026-11-03'), off('2026-11-10')]);
    assert.equal(r.days, 2);
    assert.equal(r.full_days, 2);
    assert.deepEqual(r.dates.map((d) => d.date), ['2026-11-10', '2026-11-03']);
  });

  test('a day marked unavailable in the app counts like a day off', () => {
    const r = run([], { unavailable: new Set(['2026-11-04']) });
    assert.equal(r.days, 1);
    assert.equal(r.dates[0].part, 1);
  });

  test('a day off in Launch27 that is also marked unavailable is still one day', () => {
    const r = run([off('2026-11-04')], { unavailable: new Set(['2026-11-04']) });
    assert.equal(r.days, 1);
  });

  test('hours cut to under half the usual hours are half a day', () => {
    const r = run([hours('2026-11-05', '08:00', '11:00')]); // 3 of 8 hours
    assert.equal(r.days, 0.5);
    assert.equal(r.half_days, 1);
    assert.deepEqual(r.dates[0], { date: '2026-11-05', part: 0.5, usual_hours: 8, hours: 3 });
  });

  test('a shorter day with half the usual hours or more is not time off', () => {
    assert.equal(run([hours('2026-11-05', '08:00', '12:00')]).days, 0); // exactly half
    assert.equal(run([hours('2026-11-05', '08:00', '14:00')]).days, 0);
    assert.equal(run([hours('2026-11-05', '07:00', '18:00')]).days, 0); // a longer day
  });

  test('a day off on a day they do not usually work is not time off', () => {
    assert.equal(run([off('2026-11-07'), off('2026-11-08')]).days, 0); // Saturday, Sunday
  });

  test('a day the business was closed is not theirs', () => {
    const r = run([off('2026-11-11')], { closed: new Set(['2026-11-11']) });
    assert.equal(r.days, 0);
  });

  test('full and half days add up', () => {
    const r = run([off('2026-11-02'), off('2026-11-03'), hours('2026-11-04', '13:00', '16:00'), hours('2026-11-09', '08:00', '10:00')]);
    assert.equal(r.days, 3);
    assert.equal(r.full_days, 2);
    assert.equal(r.half_days, 2);
  });

  test('only dates inside the period count', () => {
    const r = run([off('2026-10-30'), off('2026-11-16'), off('2026-11-13')]);
    assert.deepEqual(r.dates.map((d) => d.date), ['2026-11-13']);
  });

  test('before the planner keeps one-day changes: counted from that date, and it says so', () => {
    const r = run([off('2026-11-03'), off('2026-11-12')], { knownFrom: '2026-11-09' });
    assert.equal(r.days, 1);
    assert.equal(r.partial, true);
    assert.equal(r.covers_from, '2026-11-09');
  });

  test('a period wholly before what is kept is unknown, never zero', () => {
    const r = run([off('2026-11-03')], { knownFrom: '2026-12-01' });
    assert.equal(r.known, false);
    assert.equal(r.covers_from, null);
    assert.equal(timeOffUnknown().days, null);
  });

  test('a split day (two blocks) uses the open hours, not first start to last end', () => {
    const split = [...weekly.filter((r) => r.weekday !== 1), { date: null, weekday: 1, dayoff: false, start_time: '08:00', end_time: '12:00' }, { date: null, weekday: 1, dayoff: false, start_time: '13:00', end_time: '17:00' }];
    const r = timeOff({ availability: [...split, hours('2026-11-02', '08:00', '11:30')], from: '2026-11-02', to: '2026-11-08' });
    assert.equal(r.days, 0.5); // 3.5 of 8 open hours
    assert.equal(r.dates[0].usual_hours, 8);
  });
});

describe('time off: the cleaner report on the sample Launch27', () => {
  test('the report carries time off in days, matching the planner hours', async () => {
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const fetchImpl = createMockLaunch27({ password: 'demo' });
    const schedule = createSchedule({ db, config, fetchImpl, log: quiet });
    const reports = createReports({ db, config, fetchImpl, schedule, log: quiet });
    await schedule.sync();
    await reports.sync();
    const src = await schedule.utilizationSource();
    const list = await reports.cleaners2('13w', { admin: false });
    let withTimeOff = 0;
    for (const row of list.rows.slice(0, 12)) {
      const one = await reports.cleaner2(row.id, '13w', { admin: false });
      const t = one.reliability.time_off;
      assert.equal(t.known, true);
      const c = src.cleaners.find((x) => x.id === row.id);
      const again = timeOff({ availability: c.availability, unavailable: src.unavailable.get(row.id) || null, from: one.from, to: src.today, knownFrom: src.history_from });
      // The same dates as a recount from the planner's hours (closed days aside).
      assert.ok(t.dates.every((d) => again.dates.some((x) => x.date === d.date && x.part === d.part)));
      assert.equal(t.days, t.full_days + t.half_days / 2);
      assert.ok(t.dates.every((d) => d.date >= one.from && d.date <= src.today));
      if (t.days) withTimeOff++;
    }
    assert.ok(withTimeOff > 0, 'the sample data has cleaners with days off');
  });

  test('without the planner time off is unknown, not zero', async () => {
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const fetchImpl = createMockLaunch27({ password: 'demo' });
    const schedule = createSchedule({ db, config, fetchImpl, log: quiet });
    const reports = createReports({ db, config, fetchImpl, schedule, log: quiet });
    await schedule.sync();
    await reports.sync();
    const list = await reports.cleaners2('13w', { admin: false });
    const broken = { ...schedule, utilizationSource: async () => { throw new Error('planner down'); } };
    const reports2 = createReports({ db, config, fetchImpl, schedule: broken, log: quiet });
    const one = await reports2.cleaner2(list.rows[0].id, '13w', { admin: false });
    assert.equal(one.reliability.time_off.known, false);
    assert.equal(one.reliability.time_off.days, null);
  });
});
