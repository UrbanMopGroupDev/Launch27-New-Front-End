// How far a cleaner will go, from their Launch27 tags: what is read, what is left unread, and
// that Find a Slot (the same finder Sales' availability uses) never offers a visit over the
// limit, measured from the job before it that day or else from home, and says who was left out.
// All names and places are made up.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { overTravelLimit, parseCleaner, parseTravelLimits, rankCleaners } from '../src/schedule/rules.js';
import { createSchedule } from '../src/schedule/service.js';
import { createWriteLog } from '../src/writes.js';
import { openDb } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';

const fixtures = JSON.parse(readFileSync(new URL('../../web/src/lib/travelLimits.fixtures.json', import.meta.url), 'utf8'));
const quiet = { info() {}, warn() {}, error() {} };
// Home at 45.40, -75.70. One hundredth of a degree north is about 1.1 km.
const mk = (id, title, tags = [], lat = 45.4) => parseCleaner({ id, title, latitude: lat, longitude: -75.7, tags_info: tags.map((name) => ({ name })) });

describe('travel limits: reading the tags (the same list the Dispatch board is tested on)', () => {
  for (const c of fixtures.tags) {
    test(c.tags.join(' + '), () => assert.deepEqual(parseTravelLimits(c.tags), { km: c.km, min: c.min, unread: c.unread }));
  }
  test('a cleaner carries both limits and the tags that could not be read', () => {
    const c = mk(1, '(1)(F)Ada Example', ['Vehicle', 'Only within 5-10 km', 'Maximum of 45 mins travel time to a booking', '15 km on weekends']);
    assert.equal(c.rules.maxTravelKm, 10);
    assert.equal(c.rules.maxTravelMin, 45);
    assert.deepEqual(c.rules.travelUnread, ['15 km on weekends']);
    const none = mk(2, '(1)(F)Bea Sample', ['Vehicle', 'Can take last minute bookings']);
    assert.deepEqual([none.rules.maxTravelKm, none.rules.maxTravelMin, none.rules.travelUnread], [null, null, []]);
  });
});

describe('travel limits: is this trip too far', () => {
  fixtures.trips.forEach((c, i) => {
    test(`${i + 1}: ${c.km ?? '-'} km / ${c.min ?? '-'} min, ${c.distance ?? 'unknown'} km away`, () => {
      const over = overTravelLimit({ name: c.name, rules: { maxTravelKm: c.km, maxTravelMin: c.min, transit: c.transit } }, c.distance);
      assert.equal(over ? over.text : null, c.over);
    });
  });
});

describe('travel limits: ranking', () => {
  const window = [8 * 60, 17 * 60];
  const ctxOf = (busy = {}, told = []) => ({ windowFor: () => window, busyFor: (id, d) => busy[`${id}|${d}`] || [], onTravelLimit: (c, reason) => told.push([c.id, reason]) });
  const far = { lat: 45.5, lng: -75.7 }; // about 11 km north of home
  const job = (over = {}) => ({ dates: ['2026-11-04'], start: 13 * 60, duration: 120, place: far, kind: 'one', ...over });
  const ada = mk(1, '(1)(F)Ada Example', ['Only within 5-10 km']);
  const cal = mk(3, '(1)(M)Cal Test');

  test('from home: a visit past the limit is not offered, and the reason is told', () => {
    const told = [];
    const out = rankCleaners(job(), [ada, cal], ctxOf({}, told));
    assert.deepEqual(out.map((x) => x.cleaner_id), [3]);
    assert.deepEqual(told, [[1, "Over Ada's 10 km limit"]]);
  });

  test('from the job before it: close to that job is fine, even when home is far', () => {
    const told = [];
    const busy = { '1|2026-11-04': [{ start: 9 * 60, end: 12 * 60, lat: 45.49, lng: -75.7, key: 'b1' }] };
    const out = rankCleaners(job(), [ada], ctxOf(busy, told));
    assert.deepEqual(out.map((x) => x.cleaner_id), [1]);
    assert.deepEqual(told, []);
  });

  test('from the job before it: far from that job is too far, even when home is close', () => {
    const told = [];
    const near = { lat: 45.41, lng: -75.7 }; // 1 km from home
    const busy = { '1|2026-11-04': [{ start: 8 * 60, end: 10 * 60, lat: 45.52, lng: -75.7, key: 'b1' }] }; // 12 km from the visit
    assert.deepEqual(rankCleaners(job({ place: near }), [ada], ctxOf({}, [])).map((x) => x.cleaner_id), [1], 'with no job before it, home counts');
    assert.deepEqual(rankCleaners(job({ place: near }), [ada], ctxOf(busy, told)), []);
    assert.deepEqual(told, [[1, "Over Ada's 10 km limit"]]);
  });

  test('a recurring visit: the dates over the limit do not count as free', () => {
    const told = [];
    const busy = { '1|2026-11-04': [{ start: 9 * 60, end: 12 * 60, lat: 45.49, lng: -75.7, key: 'b1' }] };
    const [r] = rankCleaners(job({ dates: ['2026-11-04', '2026-11-11'], kind: 'weekly' }), [ada], ctxOf(busy, told));
    assert.equal(r.fits, 1, 'free and close on the 4th (after a job nearby), too far from home on the 11th');
    assert.equal(r.misses['over their travel limit'], 1);
    assert.ok(r.reasons.some((x) => /Over Ada's 10 km limit/.test(x.text) && x.tone === 'warn'));
    assert.deepEqual(told, [[1, "Over Ada's 10 km limit"]]);
  });

  test('a job being moved does not count as the job before it', () => {
    const busy = { '1|2026-11-04': [{ start: 9 * 60, end: 12 * 60, lat: 45.49, lng: -75.7, key: 'moving' }] };
    const out = rankCleaners(job(), [ada], ctxOf(busy, []), { ignoreKeys: new Set(['moving']) });
    assert.deepEqual(out, [], 'without it she comes from home, which is too far');
  });

  test('the stricter of the two limits wins', () => {
    const both = mk(5, '(1)(F)Eve Example', ['within 20 km', '10 minute drive']);
    const told = [];
    assert.deepEqual(rankCleaners(job({ place: { lat: 45.44, lng: -75.7 } }), [both], ctxOf({}, told)), []);
    assert.deepEqual(told, [[5, "Over Eve's 10 min limit"]]);
  });
});

// ---------- the planner against a stand-in Launch27 ----------
const NOW = Date.parse('2026-11-02T14:00:00Z'); // Mon Nov 2, 9 am Toronto
const at = (date, hour) => `${date}T${String(hour + 5).padStart(2, '0')}:00:00Z`;
function world() {
  const team = (id, title, tags) => ({ id, title, latitude: 45.4, longitude: -75.7, share: 22, tags_info: tags.map((name) => ({ name })), locations: [{ id: 1 }] });
  const teams = [
    team(1, '(1)(F)Ada Example', ['Only within 5-10 km']),
    team(2, '(1)(F)Bea Sample', ['10 minute drive', 'km: ask first']),
    team(3, '(1)(M)Cal Test', []),
    team(4, '(1)(F)Dee Example', ['within 10 km']),
  ];
  const week = [1, 2, 3, 4, 5].map((d) => ({ weekday: d, date: null, dayoff: false, start_time: '08:00', end_time: '17:00' }));
  // Dee has a morning job 10 km north of home on Wed Nov 4, 1 km from the visit being placed.
  const bookings = [{
    id: 900, service_date: at('2026-11-04', 9), duration: 180, frequency: { name: 'One time' }, address: { latitude: 45.49, longitude: -75.7, city: 'Ottawa', full_address: '1 Test St' },
    user: { id: 1, name: 'Client One', tags_info: [] }, teams: [{ id: 4, hours: 3 }], services: [{ name: 'Standard clean' }], location: { id: 1 },
  }];
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push(`${init.method || 'GET'} ${u.pathname}`);
    const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/latest/login') return json({ bearer: 'b' });
    if (u.pathname === '/v1/staff/teams') return json(Number(u.searchParams.get('offset')) ? [] : teams);
    if (/^\/v1\/staff\/teams\/\d+\/availability$/.test(u.pathname)) return json(week);
    if (u.pathname === '/v1/staff/bookings') {
      const from = u.searchParams.get('from');
      const to = u.searchParams.get('to');
      const list = bookings.filter((b) => b.service_date.slice(0, 10) >= from && b.service_date.slice(0, 10) <= to);
      const off = Number(u.searchParams.get('offset') || 0);
      return json(list.slice(off, off + 100));
    }
    return json({ error: 'nf' }, 404);
  };
  return { fetchImpl, calls };
}

describe('travel limits: Find a Slot', () => {
  test('nobody is offered a visit past their limit, and everyone left out is named with the reason', async () => {
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const w = world();
    const s = createSchedule({ db, config, fetchImpl: w.fetchImpl, log: quiet, now: () => NOW, writes: createWriteLog({ db }) });
    await s.sync();
    const visit = { lat: 45.5, lng: -75.7, duration: 120, kind: 'one' }; // about 11 km north of everyone's home

    // Wednesday: Dee is 1 km away after her morning job, so she is offered; Ada and Bea come from home.
    const wed = await s.findSlots({ ...visit, from: '2026-11-04', days: 1 });
    assert.deepEqual([...new Set(wed.slots.map((x) => x.cleaner.id))].sort(), [3, 4]);
    assert.ok(wed.slots.find((x) => x.cleaner.id === 4).start >= 12 * 60, 'Dee is offered after her morning job, not before it');
    assert.deepEqual(wed.travel_left_out, [
      { id: 1, name: 'Ada Example', reason: "Over Ada's 10 km limit" },
      { id: 2, name: 'Bea Sample', reason: "Over Bea's 10 min limit" },
    ]);

    // Thursday: Dee has no job before it, so she comes from home: too far, and named.
    const thu = await s.findSlots({ ...visit, from: '2026-11-05', days: 1 });
    assert.deepEqual([...new Set(thu.slots.map((x) => x.cleaner.id))], [3]);
    assert.deepEqual(thu.travel_left_out.map((x) => x.id), [1, 2, 4]);

    // Both days asked for: Dee has a slot on Wednesday, so she is not listed as left out.
    const both = await s.findSlots({ ...visit, from: '2026-11-04', days: 2 });
    assert.deepEqual(both.travel_left_out.map((x) => x.id), [1, 2]);

    // A visit 4 km away: Ada (10 km) is offered; Bea's 10-minute drive is still too short.
    const near = await s.findSlots({ ...visit, lat: 45.436, from: '2026-11-05', days: 1 });
    assert.ok(near.slots.some((x) => x.cleaner.id === 1) && near.slots.some((x) => x.cleaner.id === 4));
    assert.deepEqual(near.travel_left_out, [{ id: 2, name: 'Bea Sample', reason: "Over Bea's 10 min limit" }]);

    // 1 km away: everyone is offered and nobody is listed.
    const close = await s.findSlots({ ...visit, lat: 45.41, from: '2026-11-05', days: 1 });
    assert.deepEqual([...new Set(close.slots.map((x) => x.cleaner.id))].sort(), [1, 2, 3, 4]);
    assert.deepEqual(close.travel_left_out, []);

    // The Data check reads the limits and the unreadable tag from the planner's list of cleaners.
    const list = (await s.cleaners()).cleaners;
    assert.deepEqual(list.map((c) => [c.name, c.rules.maxTravelKm, c.rules.maxTravelMin, c.rules.travelUnread]), [
      ['Ada Example', 10, null, []], ['Bea Sample', null, 10, ['km: ask first']], ['Cal Test', null, null, []], ['Dee Example', 10, null, []],
    ]);
    assert.ok(w.calls.every((c) => c.startsWith('GET ') || c === 'POST /latest/login'), 'only reads: nothing was written to Launch27');
  });
});
