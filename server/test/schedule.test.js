import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { nameMatches, nameIs, resolvePrefs, windowBlocks, openMinutes, parseCleaner, customerPrefs, cycleWeek, cycleWeeks, frequencyKind, fitsDay, rankCleaners, workingWindow, openGaps, mainCleaner, seriesDates } from '../src/schedule/rules.js';
import { createSchedule, tipChanges, tipOf } from '../src/schedule/service.js';
import { cleanersNeeded, hourlyCleaners, shortBy } from '../src/schedule/crew.js';
import { createWriteLog } from '../src/writes.js';
import { openDb } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';

const quiet = { info() {}, warn() {}, error() {} };

describe('schedule: cleaner codes and tags', () => {
  test('status from the title codes', () => {
    const s = (title) => parseCleaner({ id: 1, title });
    assert.equal(s('(1)(F)Jane Doe').status, 'active');
    assert.equal(s('(1)(F)Jane Doe').name, 'Jane Doe');
    assert.equal(s('(2)(M)(FT)Ewen T').status, 'new');
    assert.equal(s('(2)(M)(FT)Ewen T').hoursType, 'FT');
    assert.equal(s('(3)(F)Ann').assignable, false);
    assert.equal(s('(X)(1)(M)Bob').status, 'off_schedule');
    assert.equal(s('ON HOLD(1)(F)Jisele B').status, 'on_hold');
    assert.equal(s('ON HOLD (2)(F)Nicole T').name, 'Nicole T');
    assert.equal(s('Fabrice Name').status, 'no_code');
    assert.equal(s('Fabrice Name').assignable, false);
    assert.equal(s('(1)(F)Jane').gender, 'F');
  });
  test('tags become rules', () => {
    const c = parseCleaner({ id: 1, title: '(1)(M)Karlo', tags_info: ['Maximum of 45 mins travel time to a booking', 'Do not pair with Jean', 'Can take last minute bookings', 'No 2-HOUR Booking', "Do not assign new booking without cleaner's confirmation via call or text", 'Public transit', 'Move in/out cleaner'].map((name) => ({ name })) });
    assert.equal('maxTravelMin' in c.rules, false, 'a travel tag is not a rule: distance only ranks');
    assert.deepEqual(c.rules.doNotPair, ['jean']);
    assert.ok(c.rules.lastMinute && c.rules.noShort && c.rules.confirmFirst && c.rules.transit && c.rules.moveOut);
  });
  test('customer tags: preferences and do-not-assign', () => {
    const p = customerPrefs([{ name: 'Prefers female cleaner' }, { name: 'DO NOT assign Amy' }, { name: 'Prefers Loveline' }, { name: 'prefers consistent cleaner' }]);
    assert.ok(p.prefersFemale && p.consistent && !p.femaleOnly);
    assert.deepEqual(p.avoid, ['amy']);
    assert.deepEqual(p.prefers, ['loveline']);
    assert.ok(customerPrefs([{ name: '#female cleaner only' }]).femaleOnly);
  });
});

describe('schedule: names on client tags', () => {
  test('"do not assign" errs toward ruling out; "prefers" has to be exact', () => {
    // Near spellings and accents are the same name; so is every cleaner sharing the first name.
    assert.ok(nameMatches('Sylvia K', 'silvia'));
    assert.ok(nameMatches('Sílvia Perez', 'silvia'));
    assert.ok(nameMatches('Maria A', 'maria') && nameMatches('Maria B', 'maria'));
    assert.ok(nameMatches('Katherine D', 'catherine'));
    // Short names are not stretched (Maria is not Marie), and other names stay out.
    assert.ok(!nameMatches('Marie T', 'maria'));
    assert.ok(!nameMatches('Silvana R', 'silvia'));
    // A last initial narrows it; words that are not an initial are ignored.
    assert.ok(nameMatches('Silvia Perez', 'silvia p') && !nameMatches('Silvia Khan', 'silvia p'));
    assert.ok(nameMatches('Fatu B', "fatu cleaner's request"));
    // Prefers: exact first name only.
    assert.ok(nameIs('Caysi M', 'caysi') && nameIs('Caysi M', 'caysi m'));
    assert.ok(!nameIs('Sylvia K', 'silvia') && !nameIs('Caysi M', 'caysi t'));
  });
  test('wishes resolved against the cleaners: unknown and shared names are reported, not guessed', () => {
    const cleaners = [{ id: 1, name: 'Maria A', assignable: true }, { id: 2, name: 'Maria B', assignable: true }, { id: 3, name: 'Sylvia K', assignable: true }, { id: 4, name: 'Caysi M', assignable: true }, { id: 5, name: 'Caysi T', assignable: false }];
    const r = resolvePrefs(customerPrefs(['Do not assign Silvia', 'Do not assign Zed', 'Prefers Maria', 'Prefers Caysi']), cleaners);
    assert.deepEqual([...r.avoidIds], [3]);
    assert.deepEqual([...r.preferIds], [4], 'the one Caysi taking bookings');
    assert.deepEqual(r.unmatched, ['zed']);
    assert.deepEqual(r.ambiguous, [{ name: 'maria', cleaners: ['Maria A', 'Maria B'] }]);
    assert.deepEqual([...resolvePrefs(customerPrefs(['Prefers Maria B']), cleaners).preferIds], [2]);
  });
});

describe('schedule: a split day (8-1, then 2:15-6)', () => {
  const rows = [{ weekday: 5, date: null, dayoff: false, start_time: '14:15', end_time: '18:00' }, { weekday: 5, date: null, dayoff: false, start_time: '08:00', end_time: '13:00' }];
  const FRI = '2026-11-06';
  test('the break is closed: nothing is booked across it, gaps and hours leave it out', () => {
    const w = workingWindow(rows, FRI);
    assert.deepEqual([...w], [480, 1080]);
    assert.deepEqual(w.breaks, [[780, 855]]);
    assert.deepEqual(windowBlocks(w), [[480, 780], [855, 1080]]);
    assert.equal(openMinutes(w), 525);
    assert.equal(fitsDay({ window: w, start: 600, duration: 180, place: {} }).ok, true);
    assert.equal(fitsDay({ window: w, start: 720, duration: 120, place: {} }).reason, 'outside hours');
    assert.equal(fitsDay({ window: w, start: 780, duration: 60, place: {} }).ok, false);
    assert.equal(fitsDay({ window: w, start: 855, duration: 180, place: {} }).ok, true);
    assert.deepEqual(openGaps(w, [], 120), [[480, 780], [855, 1080]]);
    // An ordinary day has no breaks.
    assert.equal(workingWindow([rows[1]], FRI).breaks, undefined);
  });
});

describe('schedule: the 4-week cycle', () => {
  test('weeks A-D from the anchor Monday', () => {
    assert.equal(cycleWeek('2026-11-02'), 'A');
    assert.equal(cycleWeek('2026-11-08'), 'A');
    assert.equal(cycleWeek('2026-11-10'), 'B');
    assert.equal(cycleWeek('2026-11-30'), 'A');
    assert.equal(cycleWeek('2026-10-27'), 'D');
  });
  test('frequencies map onto it', () => {
    assert.equal(frequencyKind('Prepaid Biweekly'), 'bi');
    assert.equal(frequencyKind('Biweekly 15% Off - Limited Time Only'), 'bi');
    assert.equal(frequencyKind('Tri-Weekly'), 'tri');
    assert.equal(frequencyKind('Weekly - 15% off'), 'weekly');
    assert.equal(frequencyKind('Monthly*'), 'monthly');
    assert.equal(frequencyKind('One Time'), 'one');
    assert.equal(cycleWeeks('bi', '2026-11-10'), 'BD');
    assert.equal(cycleWeeks('weekly', '2026-11-10'), 'ABCD');
    assert.equal(cycleWeeks('monthly', '2026-11-17'), 'C');
    assert.deepEqual(seriesDates('bi', '2026-11-10', '2026-12-10'), ['2026-11-10', '2026-11-24', '2026-12-08']);
  });
});

describe('schedule: fitting and ranking', () => {
  const rows = [1, 2, 3, 4, 5].map((d) => ({ weekday: d, date: null, dayoff: false, start_time: '09:00', end_time: '17:00' }));
  test('working window, day off, marked unavailable', () => {
    assert.deepEqual(workingWindow(rows, '2026-11-03'), [540, 1020]);
    assert.equal(workingWindow(rows, '2026-11-07'), null);
    assert.equal(workingWindow(rows, '2026-11-03', new Set(['2026-11-03'])), null);
    assert.deepEqual(workingWindow([...rows, { date: '2026-11-03', weekday: 2, dayoff: false, start_time: '12:00', end_time: '14:00' }], '2026-11-03'), [720, 840]);
  });
  test('travel time between visits counts', () => {
    const busy = [{ start: 540, end: 720, lat: 45.40, lng: -75.70, key: 'a' }];
    const near = { lat: 45.401, lng: -75.701 };
    const far = { lat: 45.30, lng: -75.95 };
    assert.equal(fitsDay({ window: [540, 1020], busy, start: 730, duration: 120, place: near }).ok, true);
    assert.equal(fitsDay({ window: [540, 1020], busy, start: 730, duration: 120, place: far }).reason, 'not enough time to get there');
    assert.equal(fitsDay({ window: [540, 1020], busy, start: 600, duration: 60, place: near }).reason, 'already booked');
    assert.equal(fitsDay({ window: [540, 1020], busy, start: 960, duration: 120, place: near }).reason, 'outside hours');
    assert.deepEqual(openGaps([540, 1020], busy, 120), [[720, 1020]]);
  });
  test('usual cleaner first; do-not-assign, female-only and status respected; recurring must fit', () => {
    const mk = (id, title, extra = {}) => ({ ...parseCleaner({ id, title, latitude: 45.40, longitude: -75.70 }), availability: rows, ...extra });
    const cleaners = [mk(1, '(1)(M)Amy Lee'), mk(2, '(1)(F)Bea Ray'), mk(3, '(1)(F)Cleo Dee'), mk(4, '(3)(F)Not Ready'), mk(5, 'ON HOLD(1)(F)Held')];
    const busy = new Map([['3|2026-11-17', [{ start: 540, end: 720, lat: 45.4, lng: -75.7, key: 'x' }]]]);
    const ctx = { today: '2026-11-02', windowFor: (c, d) => workingWindow(c.availability, d), busyFor: (id, d) => busy.get(`${id}|${d}`) || [], weekLoad: () => ({ booked: 10, capacity: 40 }) };
    const job = { dates: ['2026-11-03', '2026-11-17'], start: 600, duration: 180, place: { lat: 45.401, lng: -75.701 }, kind: 'bi', prefs: customerPrefs([{ name: 'DO NOT assign Amy' }]), mainCleanerId: 3, history: new Map([[3, 4], [2, 1]]) };
    const ranked = rankCleaners(job, cleaners, ctx);
    assert.deepEqual(ranked.map((r) => r.cleaner_id), [3, 2]);
    assert.equal(ranked[0].fits, 1, 'usual cleaner is busy on one date');
    assert.ok(ranked[0].reasons.some((r) => r.text === 'Usual cleaner'));
    const female = rankCleaners({ ...job, prefs: customerPrefs([{ name: 'female cleaner only' }]), mainCleanerId: null }, cleaners, ctx);
    assert.ok(female.every((r) => r.cleaner_id !== 1));
  });
  test('a "max N min travel" tag never leaves a cleaner out: distance only ranks', () => {
    // Ada lives about 30 km from the home, an hour's drive, far over the 20 minutes on her tag; Bea lives beside it.
    const mk = (id, title, lat, lng, tags = []) => ({ ...parseCleaner({ id, title, latitude: lat, longitude: lng, tags_info: tags.map((name) => ({ name })) }), availability: rows });
    const far = mk(1, '(1)(F)Ada Example', 45.40, -75.32, ['Maximum of 20 mins travel time to a booking', 'max 20 min']);
    const near = mk(2, '(1)(F)Bea Sample', 45.401, -75.701);
    const ctx = { today: '2026-11-02', windowFor: (c, d) => workingWindow(c.availability, d), busyFor: () => [], weekLoad: () => ({ booked: 10, capacity: 40 }) };
    const job = { dates: ['2026-11-03'], start: 600, duration: 180, place: { lat: 45.40, lng: -75.70 }, kind: 'one' };
    const ranked = rankCleaners(job, [far, near], ctx);
    assert.deepEqual(ranked.map((r) => r.cleaner_id), [2, 1], 'both are offered; the nearer one first');
    assert.ok(ranked[1].travel > 20, 'the far cleaner is offered although the trip is longer than the tag says');
    assert.deepEqual(rankCleaners(job, [far], ctx).map((r) => r.cleaner_id), [1], 'offered when they are the only one');
  });
  test('main cleaner = most of the last 6 visits', () => {
    const v = (date, id) => ({ date, team_ids: [id] });
    assert.deepEqual(mainCleaner([v('2026-01-01', 9), v('2026-09-01', 1), v('2026-09-15', 2), v('2026-09-29', 1), v('2026-10-13', 1)]), { id: 1, visits: 3, of: 5 });
  });
});

// ---------- service against a stand-in Launch27 ----------
const NOW = Date.parse('2026-11-02T14:00:00Z'); // Mon Nov 2, 9 am Toronto
function at(date, hour) {
  return `${date}T${String(hour + 5).padStart(2, '0')}:00:00Z`;
}
let id = 1000;
const B = (cust, date, hour, freq, team, extra = {}) => ({ id: id++, service_date: at(date, hour), duration: 180, frequency: { name: freq }, address: { latitude: 45.40, longitude: -75.70, city: 'Ottawa' }, user: { id: cust, name: `Client ${cust}`, tags_info: [] }, services: [{ name: 'Standard clean' }], teams: team ? [{ id: team, hours: 3 }] : [], ...extra });
function world() {
  id = 1000;
  const teams = [
    { id: 1, title: '(1)(F)Ann Usual', latitude: 45.40, longitude: -75.70, share: 22, tags_info: [{ name: 'Vehicle' }] },
    { id: 2, title: '(1)(F)Bea Backup', latitude: 45.41, longitude: -75.69, share: 22, tags_info: [] },
    { id: 3, title: 'ON HOLD(1)(F)Cat Held', latitude: 45.40, longitude: -75.70, share: 22, tags_info: [] },
  ];
  const avail = Object.fromEntries(teams.map((t) => [t.id, [1, 2, 3, 4, 5].map((d) => ({ weekday: d, date: null, dayoff: false, start_time: '08:00', end_time: '17:00' }))]));
  const dated = {}; // team id -> one-day changes [{ date, dayoff, start_time, end_time }]
  const bookings = [
    // Client 1: biweekly with Ann for months; upcoming visits have no cleaner.
    B(1, '2026-09-08', 9, 'Biweekly - 10% off', 1), B(1, '2026-09-22', 9, 'Biweekly - 10% off', 1), B(1, '2026-10-06', 9, 'Biweekly - 10% off', 1), B(1, '2026-10-20', 9, 'Biweekly - 10% off', 1),
    B(1, '2026-11-03', 9, 'Biweekly - 10% off', null), B(1, '2026-11-17', 9, 'Biweekly - 10% off', null),
    // Client 2: weekly with the held cleaner.
    B(2, '2026-10-26', 13, 'Weekly - 15% off', 3), B(2, '2026-11-04', 13, 'Weekly - 15% off', 3),
    // Client 3: one-time with Bea.
    B(3, '2026-11-05', 9, 'One time', 2),
  ];
  const posts = [];
  const profiles = {}; // customer id -> profile tag names, as Launch27 has them right now
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/latest/login') return json({ bearer: 'b' });
    if (u.pathname === '/v1/staff/teams') return json(Number(u.searchParams.get('offset')) ? [] : teams);
    const m = u.pathname.match(/^\/v1\/staff\/teams\/(\d+)\/availability$/);
    // Like Launch27: one-day changes come back only when a date range is asked for.
    if (m && opts.availability === 'down') return json({ error: 'busy' }, 503);
    if (m && opts.refuseRange && u.searchParams.get('from')) return json({ error: 'range too long' }, 400);
    if (m) return json([...avail[m[1]], ...(u.searchParams.get('from') && u.searchParams.get('to') ? (dated[m[1]] || []).filter((r) => r.date >= u.searchParams.get('from') && r.date <= u.searchParams.get('to')) : [])]);
    if (u.pathname === '/v1/staff/bookings/assign/teams' && init.method === 'POST') {
      const body = JSON.parse(init.body);
      posts.push(body);
      for (const bid of body.booking_ids) {
        const b = bookings.find((x) => x.id === bid);
        b.teams = body.teams.map((t) => ({ id: t.id, hours: t.hours }));
      }
      return json({});
    }
    const one = u.pathname.match(/^\/v1\/staff\/bookings\/(\d+)$/);
    if (one) {
      const b = bookings.find((x) => x.id === Number(one[1]));
      return b ? json(b) : json({ error: 'not found' }, 404);
    }
    if (u.pathname === '/v1/staff/bookings') {
      const from = u.searchParams.get('from');
      const to = u.searchParams.get('to');
      const list = bookings.filter((b) => b.service_date.slice(0, 10) >= from && b.service_date.slice(0, 10) <= to);
      const off = Number(u.searchParams.get('offset') || 0);
      return json(list.slice(off, off + 100));
    }
    const cust = u.pathname.match(/^\/v1\/staff\/customers\/(\d+)$/);
    if (cust && profiles[cust[1]]) return json({ id: Number(cust[1]), tags_info: profiles[cust[1]].map((name) => ({ name })) });
    return json({ error: 'nf' }, 404);
  };
  const opts = {}; // test switches: refuseRange, availability: 'down'
  return { teams, avail, dated, bookings, posts, profiles, fetchImpl, opts };
}

describe('schedule: hours filled leaves Sundays out', () => {
  test('a Sunday open in Launch27 counts in capacity but not in the Monday-to-Saturday figures', async () => {
    const w = world();
    const id = String(w.teams[0].id);
    w.avail[id].push({ weekday: 0, date: null, dayoff: false, start_time: '08:00', end_time: '17:00' });
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const s = createSchedule({ db, config, fetchImpl: w.fetchImpl, log: quiet, now: () => NOW, writes: createWriteLog({ db }) });
    await s.sync();
    const ov = await s.overview();
    const row = ov.rows.find((r) => String(r.id) === id);
    const wk = row.weeks[1]; // a full week ahead
    assert.equal(wk.capacity, 54, 'Monday to Friday 9 h + Sunday 9 h');
    assert.equal(wk.capacity_ops, 45, 'Sunday left out');
    assert.ok(wk.booked_ops <= wk.booked);
  });
});

describe('schedule: sync, plan, assign, changes', () => {
  test('end to end on a small schedule', async () => {
    const w = world();
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    let clock = NOW;
    const writes = createWriteLog({ db });
    const s = createSchedule({ db, config, fetchImpl: w.fetchImpl, log: quiet, now: () => clock, writes });
    await s.sync();

    const ov = await s.overview();
    assert.equal(ov.counts.assignable, 2);
    assert.equal(ov.counts.by_status.on_hold, 1);
    assert.equal(ov.counts.unassigned_visits, 2);
    assert.equal(ov.weeks[0].cycle, 'A');

    // Unassigned series: client 1's two biweekly visits, usual cleaner Ann first.
    const un = await s.unassigned();
    assert.equal(un.total_series, 1);
    assert.equal(un.series[0].visits.length, 2);
    assert.match(un.series[0].when, /weeks B\/D|weeks A\/C/);
    assert.equal(un.series[0].candidates[0].name, 'Ann Usual');
    assert.ok(un.series[0].candidates.every((c) => c.name !== 'Cat Held'));

    // Changes: unassigned + held cleaner's client.
    const ch = await s.changes();
    const kinds = ch.items.map((i) => i.kind).sort();
    assert.ok(kinds.includes('unassigned'));
    assert.ok(kinds.includes('cleaner_unavailable'));
    const un2 = ch.items.filter((i) => i.kind === 'unassigned');
    assert.equal(un2.length, 1, 'one card per series, not per visit');
    assert.equal(un2[0].series.count, 2);
    assert.equal(un2[0].suggestions[0].name, 'Ann Usual');
    const held = ch.items.find((i) => i.kind === 'cleaner_unavailable');
    assert.ok(held.suggestions.length > 0 && held.suggestions.every((x) => x.name !== 'Cat Held'));

    // Plan for Ann: 4 weeks, gaps where she is free.
    const plan = await s.plan(1);
    assert.equal(plan.weeks.length, 4);
    assert.ok(plan.weeks[0].cells.some((c) => c.gaps.length));

    // Find a slot: biweekly 3h for client 1 -> Ann, free every date.
    const slots = await s.findSlots({ customer_id: 1, duration: 180, kind: 'bi' });
    assert.ok(slots.slots.length > 0);
    assert.equal(slots.slots[0].cleaner.name, 'Ann Usual');
    assert.ok(slots.slots.every((x) => x.cleaner.name !== 'Cat Held'));

    // Rescheduling: the client asked for the same cleaner -> only Ann's openings.
    const same = await s.findSlots({ customer_id: 1, duration: 180, kind: 'bi', cleaner: 'same' });
    assert.equal(same.cleaner, 'same');
    assert.ok(same.slots.length > 0 && same.slots.every((x) => x.cleaner.name === 'Ann Usual'));
    // Same cleaner but nothing fits (8h a week) -> no slots, and a count of what others could do.
    const tight = await s.findSlots({ customer_id: 1, duration: 600, kind: 'weekly', cleaner: 'same' });
    assert.equal(tight.slots.length, 0);
    assert.equal(typeof tight.any_count, 'number');
    // No usual cleaner on file -> falls back to any cleaner and says so.
    const fresh = await s.findSlots({ duration: 180, kind: 'one', cleaner: 'same' });
    assert.equal(fresh.no_usual, true);
    assert.equal(fresh.cleaner, 'any');
    // Moving an existing booking: its own time no longer blocks the search.
    const own = w.bookings.find((b) => b.team_ids?.includes?.(1) || (b.teams || []).some((t) => t.id === 1));
    assert.ok(own, "Ann has a booking to move");
    {
      const without = await s.findSlots({ customer_id: 1, duration: 180, kind: 'one', cleaner: 'same' });
      const moving = await s.findSlots({ customer_id: 1, duration: 180, kind: 'one', cleaner: 'same', booking_id: own.id });
      assert.ok(moving.slots.length >= without.slots.length);
    }

    // Assign the series to Ann: one Launch27 call per real booking, change resolved.
    const res = await s.assign({ visit_keys: un.series[0].visits.map((v) => v.key), cleaner_id: 1 }, 'user-bearer', 'planner@example.com');
    assert.equal(res.assigned, 2);
    assert.deepEqual(w.posts[0], { booking_ids: [w.bookings[4].id], teams: [{ id: 1, hours: 3, share: 22 }] });
    // The planner's assignment is in the write log, with who did it and what was sent.
    const logged = (await writes.list()).rows.filter((r) => r.source === 'planner assign' && r.outcome === 'done');
    assert.equal(logged.length, w.posts.length);
    assert.equal(logged.at(-1).user_email, 'planner@example.com');
    assert.equal(logged.at(-1).booking_id, w.bookings[4].id);
    assert.ok((await s.changes()).items.every((i) => i.kind !== 'unassigned'));
    await assert.rejects(() => s.assign({ visit_keys: ['x'], cleaner_id: 3 }, 'b'), /on hold/);

    // Marking Ann unavailable on Nov 3 flags her visit there.
    await s.markUnavailable(1, '2026-11-03', {});
    assert.ok((await s.changes()).items.some((i) => i.kind === 'cleaner_unavailable' && i.title.includes('Ann Usual')));
    await s.markUnavailable(1, '2026-11-03', { on: false });

    // A customer moves a visit, another is cancelled, and Bea's hours change: next sync sees all three.
    w.bookings[4].service_date = at('2026-11-04', 11);
    const cancelled = w.bookings.splice(8, 1)[0];
    w.avail[2] = w.avail[2].map((r) => ({ ...r, end_time: '12:00' }));
    clock += 20 * 60_000;
    await s.sync();
    const after = (await s.changes()).items;
    assert.ok(after.some((i) => i.kind === 'moved' && /moved from Tue, Nov 3 9am to Wed, Nov 4 11am/.test(i.title)));
    assert.ok(after.some((i) => i.kind === 'cancelled' && i.title.includes(cancelled.user.name)));
    assert.ok(after.some((i) => i.kind === 'availability' && i.title.includes("Bea Backup's hours changed")));

    // Dismissing removes it from the list.
    const one = after.find((i) => i.kind === 'cancelled');
    await s.resolveChange(one.id, 'dismissed', null);
    assert.ok((await s.changes()).items.every((i) => i.id !== one.id));
  });

  test('client tags are read live from the profile: slots, the booking form and assigning all respect them', async () => {
    const w = world();
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const s = createSchedule({ db, config, fetchImpl: w.fetchImpl, log: quiet, now: () => NOW });
    await s.sync();
    // Tagged after the sync: the snapshot knows nothing, the profile does.
    w.profiles[1] = ['Do not assign Ann', 'Prefers Bea'];
    const stale = await s.findSlots({ customer_id: 1, duration: 180, kind: 'bi' });
    assert.equal(stale.slots[0].cleaner.name, 'Ann Usual', 'without a login only the synced tags are known');
    assert.equal(stale.wishes.source, 'synced');
    const live = await s.findSlots({ customer_id: 1, duration: 180, kind: 'bi' }, 'user-bearer');
    assert.ok(live.slots.length > 0 && live.slots.every((x) => x.cleaner.name === 'Bea Backup'));
    assert.deepEqual([live.wishes.source, live.wishes.prefs.avoid, live.wishes.prefs.prefers], ['profile', ['Ann'], ['Bea']]);
    assert.ok(live.slots[0].reasons.some((r) => r.text === 'Client asked for them'));
    assert.deepEqual(live.asked_for, ['Bea Backup']);
    // Asked for on the tags, but the usual cleaner is still allowed: the asked-for cleaner comes first.
    w.profiles[1] = ['Prefers Bea', 'Do not assign Zed'];
    const both = await s.findSlots({ customer_id: 1, duration: 180, kind: 'bi' }, 'user-bearer');
    assert.equal(both.slots[0].cleaner.name, 'Bea Backup');
    assert.ok(both.slots.some((x) => x.cleaner.name === 'Ann Usual'));
    assert.deepEqual(both.wishes.prefs.unmatched, ['Zed']);
    w.profiles[1] = ['Do not assign Ann', 'Prefers Bea'];
    // Usual cleaner only, but she is ruled out: nothing, and the count of other cleaners' slots respects the tag too.
    const same = await s.findSlots({ customer_id: 1, duration: 180, kind: 'bi', cleaner: 'same' }, 'user-bearer');
    assert.equal(same.slots.length, 0);
    assert.ok(same.any_count > 0);
    // A client with no bookings in the planner still has their profile tags applied.
    w.profiles[77] = ['DO NOT assign Bea'];
    const fresh = await s.findSlots({ customer_id: 77, duration: 180, kind: 'one' }, 'user-bearer');
    assert.ok(fresh.slots.length > 0 && fresh.slots.every((x) => x.cleaner.name !== 'Bea Backup'));
    assert.deepEqual(fresh.wishes.prefs.avoid, ['Bea']);
    // The booking form: who is ruled out and who was asked for.
    const wishes = await s.clientWishes(1, 'user-bearer');
    assert.deepEqual(wishes.blocked, [{ id: 1, name: 'Ann Usual', reason: 'Client asked never to have them' }]);
    assert.deepEqual(wishes.asked_for, [2]);
    assert.deepEqual(await s.clientWishes(999, 'user-bearer'), { prefs: null, source: null, blocked: [], asked_for: [] });
    // Assigning the ruled-out cleaner is refused and nothing is sent to Launch27.
    const un = await s.unassigned();
    await assert.rejects(() => s.assign({ visit_keys: un.series[0].visits.map((v) => v.key), cleaner_id: 1 }, 'user-bearer'), (err) => err.status === 409 && /asked never to have Ann Usual/.test(err.message));
    assert.equal(w.posts.length, 0);
    // "Assign anyway": the office overrides the tag for one visit.
    assert.equal((await s.assign({ visit_keys: [un.series[0].visits[0].key], cleaner_id: 1, override: true }, 'user-bearer')).assigned, 1);
    assert.equal(w.posts.length, 1);
    assert.equal((await s.assign({ visit_keys: un.series[0].visits.map((v) => v.key), cleaner_id: 2 }, 'user-bearer')).assigned, 2);
    // Launch27 unreachable: fall back to the synced tags rather than failing the search.
    const down = createSchedule({ db, config, fetchImpl: async (url, init) => (/\/customers\//.test(url) ? Promise.reject(new Error('down')) : w.fetchImpl(url, init)), log: quiet, now: () => NOW });
    assert.equal((await down.findSlots({ customer_id: 1, duration: 180, kind: 'bi' }, 'user-bearer')).wishes.source, 'synced');
  });

  test('regenerated sample data starts the planner fresh instead of flagging every visit as moved', async () => {
    const w = world();
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const s = createSchedule({ db, config, fetchImpl: w.fetchImpl, log: quiet, now: () => NOW });
    await s.sync();
    // Pretend the stored snapshot came from an older generator, then the sample visits all change.
    await db.query("UPDATE schedule_snapshots SET data = data - 'sample'");
    await db.query("INSERT INTO schedule_changes (key, kind, title) VALUES ('old:1', 'moved', 'Old noise')");
    for (const b of w.bookings) b.service_date = b.service_date.replace(/T(\d\d)/, (m, h) => `T${String((Number(h) + 1) % 24).padStart(2, '0')}`);
    const s2 = createSchedule({ db, config, fetchImpl: w.fetchImpl, log: quiet, now: () => NOW });
    await s2.sync();
    const items = (await s2.changes()).items;
    assert.ok(!items.some((i) => ['moved', 'cancelled', 'cleaner_changed'].includes(i.kind)), 'no diff noise');
    assert.ok(!items.some((i) => i.title === 'Old noise'), 'old open items are cleared');
  });

  test('a QA copy arriving is noticed, and reset clears the planner for a clean rebuild', async () => {
    const w = world();
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    let tag = 2;
    const s = createSchedule({ db, config, fetchImpl: w.fetchImpl, log: quiet, now: () => NOW, dataTag: () => tag });
    await s.sync();
    assert.equal(await s.dataChanged(), false);
    tag = 'qa:2026-11-03T01:57:09Z';
    assert.equal(await s.dataChanged(), true, 'sample-stamped snapshot vs a QA copy');
    await s.reset();
    assert.equal((await db.query('SELECT count(*)::int AS n FROM schedule_snapshots')).rows[0].n, 0);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM schedule_changes WHERE resolved_at IS NULL')).rows[0].n, 0);
    await s.sync();
    assert.equal(await s.dataChanged(), false, 'stamped with the copy after the rebuild');
    const live = createSchedule({ db, config: loadConfig({ APP_ENV: 'production', NODE_ENV: 'production', L27_MODE: 'live' }), fetchImpl: w.fetchImpl, log: quiet });
    await assert.rejects(() => live.reset(), /only for sample/);
  });

  test('without a sync login (production today), it refreshes with the viewer\'s own login while the planner is open', async () => {
    const w = world();
    const db = await openDb();
    const config = { ...loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' }), l27Mode: 'live', l27SyncEmail: null, l27SyncPassword: null };
    const seen = [];
    const fetchImpl = (url, init = {}) => {
      seen.push(init.headers?.authorization || '');
      return w.fetchImpl(url, init);
    };
    let clock = NOW;
    const s = createSchedule({ db, config, fetchImpl, log: quiet, now: () => clock });
    const settle = async () => {
      await new Promise((r) => setTimeout(r, 30));
      while (s.isRunning()) await new Promise((r) => setTimeout(r, 20));
    };
    await s.maybeRun();
    await settle();
    assert.equal((await s.status()).taken_at, null, 'no login, nobody watching: nothing runs');
    await s.maybeRun({ bearer: 'viewer-token' });
    await settle();
    const first = await s.status();
    assert.ok(first.taken_at, 'a viewer starts the first full load');
    assert.ok(seen.length && seen.every((h) => h === 'Bearer viewer-token'), "uses the viewer's login");
    await s.maybeRun({ bearer: 'viewer-token' });
    await settle();
    assert.equal((await s.status()).taken_at, first.taken_at, 'not again within 3 minutes');
    clock += 4 * 60_000;
    await s.maybeRun({ bearer: 'viewer-token' });
    await settle();
    assert.notEqual((await s.status()).taken_at, first.taken_at, 'quick refresh after 3 minutes');
  });

  test('one-day changes in Launch27 (a day off, a short day) override the weekly hours', async () => {
    const w = world();
    w.dated[1] = [
      { id: 91, date: '2026-11-11', weekday: null, dayoff: true, start_time: null, end_time: null },
      { id: 92, date: '2026-11-13', weekday: null, dayoff: false, start_time: '09:00', end_time: '12:30' },
    ];
    const db = await openDb();
    const s = createSchedule({ db, config: loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' }), fetchImpl: w.fetchImpl, log: quiet, now: () => NOW });
    await s.sync();
    const cells = (await s.plan(1)).weeks.flatMap((wk) => wk.cells);
    const day = (d) => cells.find((c) => c.date === d);
    assert.ok(day('2026-11-11').off, 'day off shows as not working');
    assert.ok(!day('2026-11-11').gaps.length, 'no open time offered on a day off');
    assert.match(day('2026-11-13').hours, /12:30/, 'short day ends at 12:30');
    assert.ok(day('2026-11-13').gaps.every((g) => g.end <= 12 * 60 + 30));
  });

  test('Launch27 refusing the dated request keeps the weekly hours (never reads as all off)', async () => {
    const w = world();
    w.opts.refuseRange = true;
    const warned = [];
    const db = await openDb();
    const s = createSchedule({ db, config: loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' }), fetchImpl: w.fetchImpl, log: { ...quiet, warn: (m, f) => warned.push([m, f]) }, now: () => NOW, retryDelayMs: 0 });
    await s.sync();
    const cells = (await s.plan(1)).weeks.flatMap((wk) => wk.cells);
    assert.ok(!cells.find((c) => c.date === '2026-11-04').off, 'a weekday is still a working day');
    const profile = await s.cleanerProfile(1);
    assert.ok(profile.hours.some((h) => h.label !== 'Off'), 'weekly hours shown on the cleaner page');
    assert.ok(warned.some(([m, f]) => /hours/.test(m) && f.refused > 0), 'the refusal is logged');
  });

  test('Launch27 hours unavailable on a refresh: the last known hours are kept', async () => {
    const w = world();
    const db = await openDb();
    let at = NOW;
    const s = createSchedule({ db, config: loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' }), fetchImpl: w.fetchImpl, log: quiet, now: () => at, retryDelayMs: 0 });
    await s.sync();
    w.opts.availability = 'down';
    at += 2 * 3600_000;
    await s.sync();
    const profile = await s.cleanerProfile(1);
    assert.ok(profile.hours.some((h) => h.label !== 'Off'), 'still has its hours');
    assert.ok(!(await s.changes()).items.some((c) => c.kind === 'availability'), 'no "hours changed" alerts from a failed read');
  });

  test('hours read by an older version: the next look at the planner re-reads them in full', async () => {
    const w = world();
    const db = await openDb();
    const cfg = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const s = createSchedule({ db, config: cfg, fetchImpl: w.fetchImpl, log: quiet, now: () => NOW, retryDelayMs: 0 });
    await s.sync();
    await db.query("UPDATE schedule_snapshots SET data = data - 'hours_v'");
    const s2 = createSchedule({ db, config: cfg, fetchImpl: w.fetchImpl, log: quiet, now: () => NOW + 60_000, retryDelayMs: 0 });
    await s2.maybeRun({ bearer: 'b' });
    while (s2.isRunning()) await new Promise((r) => setTimeout(r, 20));
    const runs = (await db.query('SELECT trigger FROM schedule_runs ORDER BY id')).rows.map((r) => r.trigger);
    assert.equal(runs.at(-1), 'viewer:full');
    await db.close();
  });

  test('quick refresh: next 14 days every few minutes; moved further out reads as moved, not cancelled', async () => {
    const w = world();
    const db = await openDb();
    let clock = NOW;
    const s = createSchedule({ db, config: loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' }), fetchImpl: w.fetchImpl, log: quiet, now: () => clock });
    await s.maybeRun();
    await new Promise((r) => setTimeout(r, 50));
    while (s.isRunning()) await new Promise((r) => setTimeout(r, 20));
    const first = await s.status();
    assert.ok(first.taken_at && first.full_at === first.taken_at, 'first refresh is a full one');

    // Client 3's one-time moves from Nov 5 to Nov 25 (beyond 14 days); client 2's Nov 4 visit is cancelled.
    const moved = w.bookings.find((b) => b.user.id === 3);
    moved.service_date = at('2026-11-25', 10);
    const cancelledAt = w.bookings.findIndex((b) => b.user.id === 2 && b.service_date.startsWith('2026-11-04'));
    w.bookings.splice(cancelledAt, 1);

    clock += 4 * 60_000; // past the quick-refresh interval, well before the hourly full one
    await s.maybeRun();
    await new Promise((r) => setTimeout(r, 50));
    while (s.isRunning()) await new Promise((r) => setTimeout(r, 20));
    const st = await s.status();
    assert.notEqual(st.taken_at, first.taken_at);
    assert.equal(st.full_at, first.full_at, 'a quick refresh, not a full one');
    const items = (await s.changes()).items;
    assert.ok(items.some((i) => i.kind === 'moved' && /Client 3 moved from Thu, Nov 5 9am to Wed, Nov 25 10am/.test(i.title)));
    assert.ok(items.some((i) => i.kind === 'cancelled' && i.title.includes('Client 2')));
    assert.ok(!items.some((i) => i.kind === 'cancelled' && i.title.includes('Client 3')));
    // The moved visit is in the schedule at its new date.
    const plan = await s.plan(2);
    assert.ok(plan.weeks.some((wk) => wk.cells.some((c) => c.date === '2026-11-25' && c.visits.some((v) => v.customer === 'Client 3'))));

    // An hour on, the next refresh is a full one.
    clock += 61 * 60_000;
    await s.maybeRun();
    await new Promise((r) => setTimeout(r, 50));
    while (s.isRunning()) await new Promise((r) => setTimeout(r, 20));
    assert.notEqual((await s.status()).full_at, first.full_at);
  });

  test('production refreshes only with its own read-only login', async () => {
    const db = await openDb();
    const warnings = [];
    const s = createSchedule({ db, config: loadConfig({ APP_ENV: 'production', NODE_ENV: 'production', L27_MODE: 'live' }), fetchImpl: async () => { throw new Error('no calls'); }, log: { ...quiet, warn: (m) => warnings.push(m) }, now: () => NOW });
    await s.maybeRun();
    assert.match(warnings[0], /L27_SYNC_EMAIL/);
    await assert.rejects(() => s.overview(), /not been loaded yet/);
  });
});

describe('QA copy: cleaner hours come from their visits', () => {
  test('working days and hours inferred in Toronto time; no visits means a weekday 9 to 5', async () => {
    const { copyAvailability } = await import('../src/mock/launch27.js');
    const { createMockLaunch27 } = await import('../src/mock/launch27.js');
    const visit = (id, date, hourUtc, dur, team) => ({ id, active: true, service_date: `${date}T${String(hourUtc).padStart(2, '0')}:00:00Z`, duration: dur, teams: [{ id: team }] });
    const bookings = [
      visit(1, '2026-11-02', 13, 180, 77), visit(2, '2026-11-09', 18, 120, 77), // Mondays 8am and 1pm Toronto
      visit(3, '2026-11-04', 14, 240, 77), visit(4, '2026-11-11', 14, 240, 77), // Wednesdays 9am
      visit(5, '2026-11-06', 14, 180, 77), visit(6, '2026-11-07', 14, 180, 77), // a Friday and a Saturday, once each
    ];
    const f = createMockLaunch27({ snapshot: () => ({ teams: [{ id: 77, title: '(1) A B' }, { id: 78, title: '(1) C D' }], customers: [], bookings, services: {}, locations: [] }) });
    const get = async (id) => (await f(`https://x.launch27.com/v1/staff/teams/${id}/availability`, { headers: { authorization: 'Bearer mock-bearer' } })).json();
    const a = await get(77);
    assert.deepEqual(a.filter((d) => !d.dayoff).map((d) => [d.weekday, d.start_time, d.end_time]), [[1, '08:00', '15:00'], [3, '09:00', '13:00']]);
    const b = await get(78);
    assert.deepEqual(b.filter((d) => !d.dayoff).map((d) => d.weekday), [1, 2, 3, 4, 5]);
    assert.equal(typeof copyAvailability, 'function');
  });
});

describe('schedule: short a cleaner', () => {
  const hourly = (cleaners, minutes = 180) => ({ services: [{ name: 'Hourly Cleaning', hourly: { title: 'Cleaner', quantity: cleaners, minutes } }] });
  // Four bookings in the week of Nov 2: booked for two with one on it, a long one with one cleaner, a long one
  // with two, and an hourly one that says one cleaner for six hours.
  function shortWorld() {
    const w = world();
    w.bookings.push(
      B(4, '2026-11-05', 13, 'One time', 2, hourly(2)),
      B(5, '2026-11-06', 9, 'One time', 1, { duration: 360 }),
      B(6, '2026-11-09', 9, 'One time', 1, { duration: 360, teams: [{ id: 1, hours: 3 }, { id: 2, hours: 3 }] }),
      B(7, '2026-11-10', 9, 'One time', 1, { duration: 360, ...hourly(1, 360) }),
    );
    return w;
  }
  const setup = async (env = {}) => {
    const w = shortWorld();
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo', ...env });
    let clock = NOW;
    const s = createSchedule({ db, config, fetchImpl: w.fetchImpl, log: quiet, now: () => clock });
    await s.sync();
    return { w, s, later: () => { clock += 20 * 60_000; return s.sync(); } };
  };
  const short = async (s) => (await s.changes()).items.filter((i) => i.kind === 'short_team');

  test('the rule: an hourly service says how many; otherwise a long booking calls for two', () => {
    assert.equal(hourlyCleaners(hourly(2).services), 2);
    assert.equal(hourlyCleaners([{ name: 'Standard clean' }]), null);
    const rule = { two: 5, three: 9 };
    assert.deepEqual(cleanersNeeded({ hourly_cleaners: 3, duration: 120 }, rule), { needed: 3, why: 'hourly', hours: null });
    assert.equal(cleanersNeeded({ hourly_cleaners: 1, duration: 600 }, rule), null, 'one cleaner for ten hours is what was booked');
    assert.deepEqual(cleanersNeeded({ hourly_cleaners: null, duration: 300 }, rule), { needed: 2, why: 'long', hours: 5 });
    assert.equal(cleanersNeeded({ hourly_cleaners: null, duration: 299 }, rule), null);
    // Three cleaners from nine hours: nine exactly calls for three, a minute under is still two.
    assert.deepEqual(cleanersNeeded({ hourly_cleaners: null, duration: 539 }, rule), { needed: 2, why: 'long', hours: 5 });
    assert.deepEqual(cleanersNeeded({ hourly_cleaners: null, duration: 540 }, rule), { needed: 3, why: 'long', hours: 9 });
    assert.deepEqual(cleanersNeeded({ hourly_cleaners: null, duration: 570 }, rule), { needed: 3, why: 'long', hours: 9 });
    assert.equal(cleanersNeeded({ hourly_cleaners: null, duration: 600 }, { two: 0, three: 0 }), null, '0 turns the length rule off');
    assert.deepEqual(cleanersNeeded({ hourly_cleaners: null, duration: 600 }, { two: 5, three: 0 }), { needed: 2, why: 'long', hours: 5 }, 'three off: a long booking still calls for two');
    assert.equal(shortBy({ team_ids: [], hourly_cleaners: 2, duration: 180 }, rule), null, 'no cleaner at all is "Needs a cleaner"');
    assert.deepEqual(shortBy({ team_ids: [7, 8], hourly_cleaners: 3, duration: 180 }, rule), { needed: 3, why: 'hourly', hours: null, have: 2 });
    assert.equal(shortBy({ team_ids: [7, 8], hourly_cleaners: null, duration: 539 }, rule), null);
    assert.deepEqual(shortBy({ team_ids: [7, 8], hourly_cleaners: null, duration: 540 }, rule), { needed: 3, why: 'long', hours: 9, have: 2 }, 'two on a nine-hour booking: short one');
    assert.deepEqual(shortBy({ team_ids: [7, 8], hourly_cleaners: null, duration: 600 }, rule), { needed: 3, why: 'long', hours: 9, have: 2 }, 'two on a ten-hour booking: short one');
  });

  test('flags the booking with one cleaner of two, says why, and lists who is free to join', async () => {
    const { s } = await setup();
    const items = await short(s);
    assert.deepEqual(items.map((i) => i.visit.customer).sort(), ['Client 4', 'Client 5']);
    const booked = items.find((i) => i.visit.customer === 'Client 4');
    assert.match(booked.title, /Short a cleaner: Client 4 · Thu, Nov 5 1pm · 1 of 2/);
    assert.equal(booked.detail.why, 'hourly');
    assert.equal(booked.detail.needed, 2);
    // Bea is on it and stays; Ann is free then; Cat is on hold.
    assert.deepEqual(booked.suggestions.map((x) => x.name), ['Ann Usual']);
    const long = items.find((i) => i.visit.customer === 'Client 5');
    assert.equal(long.detail.why, 'long');
    assert.equal(long.detail.visit_hours, 6);
    assert.equal(long.detail.long_hours, 5);
    assert.equal((await s.overview()).counts.open_changes >= 2, true);
  });

  test('a second cleaner added in Launch27 clears it on the next refresh', async () => {
    const { w, s, later } = await setup();
    w.bookings.find((b) => b.user.id === 4).teams.push({ id: 1, hours: 3 });
    await later();
    assert.deepEqual((await short(s)).map((i) => i.visit.customer), ['Client 5']);
  });

  test('dismissed or handled: that visit is not flagged again', async () => {
    const { s, later } = await setup();
    const [a, b] = await short(s);
    await s.resolveChange(a.id, 'dismissed', null);
    await s.resolveChange(b.id, 'fixed', null);
    await later();
    assert.equal((await short(s)).length, 0);
  });

  test('a repeating client: Dismiss covers the later visits of the series, Handled only that visit', async () => {
    const { w, s, later } = await setup();
    // Client 8 every week, six hours, one cleaner: this Thursday and next.
    w.bookings.push(B(8, '2026-11-05', 9, 'Weekly - 15% off', 1, { duration: 360 }), B(8, '2026-11-12', 9, 'Weekly - 15% off', 1, { duration: 360 }));
    await later();
    const theirs = async () => (await short(s)).filter((i) => i.visit.customer === 'Client 8');
    assert.equal((await theirs()).length, 2);
    await s.resolveChange((await theirs())[0].id, 'fixed', null);
    await later();
    assert.deepEqual((await theirs()).map((i) => i.visit.date), ['2026-11-12'], 'Handled settles that visit only');
    await s.resolveChange((await theirs())[0].id, 'dismissed', null);
    w.bookings.push(B(8, '2026-11-16', 9, 'Weekly - 15% off', 1, { duration: 360 }), B(8, '2026-11-13', 13, 'Weekly - 15% off', 1, { duration: 360 }));
    await later();
    // Same weekday and time is the same series (Mon Nov 16 is another one, as is Friday at 1).
    assert.deepEqual((await theirs()).map((i) => i.visit.date).sort(), ['2026-11-13', '2026-11-16']);
  });

  test('nine hours or longer calls for three: two cleaners on it is still short one', async () => {
    const { w, s, later } = await setup();
    w.bookings.push(B(9, '2026-11-11', 8, 'One time', 1, { duration: 540, teams: [{ id: 1, hours: 5 }, { id: 2, hours: 5 }] }));
    await later();
    const item = (await short(s)).find((i) => i.visit.customer === 'Client 9');
    assert.match(item.title, /Short a cleaner: Client 9 · Wed, Nov 11 8am · 2 of 3/);
    assert.deepEqual([item.detail.needed, item.detail.have, item.detail.why, item.detail.long_hours], [3, 2, 'long', 9]);
  });

  test("the planner's Assign swaps the cleaner, so it leaves the flag open", async () => {
    const { w, s } = await setup();
    const visit = String(w.bookings.find((b) => b.user.id === 5).id);
    await s.assign({ visit_keys: [visit], cleaner_id: 2 }, 'user-bearer');
    assert.ok((await short(s)).some((i) => i.visit.customer === 'Client 5'));
  });

  test('TWO_CLEANER_HOURS and THREE_CLEANER_HOURS: other lengths, or 0 to turn a step off', async () => {
    assert.deepEqual(loadConfig({ APP_ENV: 'development', L27_MODE: 'mock' }).crewHours, { two: 5, three: 9 });
    assert.deepEqual(loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', TWO_CLEANER_HOURS: '6', THREE_CLEANER_HOURS: '0' }).crewHours, { two: 6, three: 0 });
    assert.deepEqual((await short((await setup({ TWO_CLEANER_HOURS: '0' })).s)).map((i) => i.visit.customer), ['Client 4']);
    assert.deepEqual((await short((await setup({ TWO_CLEANER_HOURS: '7' })).s)).map((i) => i.visit.customer), ['Client 4']);
    assert.equal((await short((await setup({ TWO_CLEANER_HOURS: '3' })).s)).length > 2, true, 'every 3-hour booking with one cleaner');
  });
});

// A client tips online in Launch27 (usually after the visit): the planner's next read notices the
// tip on the booking changed, for the booking's Changes tab (booking_tip_changes).
describe('schedule: tips changed in Launch27', () => {
  test('a tip is read from the booking; only a tip both reads carried is compared', () => {
    assert.equal(tipOf({ summary: { tip: 12.5 } }), 12.5);
    assert.equal(tipOf({ summary: { tip: '20.0' } }), 20);
    assert.equal(tipOf({ summary: { tip: 0 } }), 0);
    assert.equal(tipOf({ summary: {} }), null);
    assert.equal(tipOf({}), null);
    const v = (key, tip, extra = {}) => ({ key, id: Number(key), date: '2026-10-20', tip, ...extra });
    const prev = { taken_at: '2026-11-02T13:00:00.000Z', visits: [v('1', 0), v('2', 10), v('3', null), v('4', 5), v('5', 0)] };
    const next = { taken_at: '2026-11-02T14:00:00.000Z', visits: [v('1', 20), v('2', 10), v('3', 15), v('4', 0), v('6', 30), { key: 'f9-2026-11-20', id: null, date: '2026-11-20', tip: 5 }] };
    assert.deepEqual(tipChanges(prev, next), [
      { booking_id: 1, from: 0, to: 20, visit_date: '2026-10-20', prev_read_at: '2026-11-02T13:00:00.000Z' },
      { booking_id: 4, from: 5, to: 0, visit_date: '2026-10-20', prev_read_at: '2026-11-02T13:00:00.000Z' },
    ]);
  });

  test("a tip added on a past visit is noticed on the next read; the first read with tips reports nothing", async () => {
    const w = world();
    const db = await openDb();
    let clock = NOW;
    const s = createSchedule({ db, config: loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' }), fetchImpl: w.fetchImpl, log: quiet, now: () => clock });
    const tips = async () => (await db.query('SELECT booking_id, tip_from, tip_to, visit_date, prev_read_at, seen_at FROM booking_tip_changes ORDER BY id')).rows;
    // A read from before tips were kept: Launch27's rows had no summary.
    await s.sync();
    const past = w.bookings.find((b) => b.user.id === 1 && b.service_date.startsWith('2026-10-20'));
    for (const b of w.bookings) b.summary = { tip: 0, total: 150 };
    past.summary = { tip: 10, total: 160 };
    clock += 61 * 60_000;
    await s.sync();
    assert.deepEqual(await tips(), [], 'nothing to compare with: no line for every tip already there');

    // The client tips $25 on that visit (it was $10).
    const before = (await s.status()).taken_at;
    past.summary = { tip: 25, total: 175 };
    clock += 61 * 60_000;
    await s.sync();
    const rows = await tips();
    assert.equal(rows.length, 1);
    assert.deepEqual([Number(rows[0].booking_id), Number(rows[0].tip_from), Number(rows[0].tip_to)], [past.id, 10, 25]);
    assert.equal(new Date(rows[0].prev_read_at).toISOString(), before);
    assert.equal(new Date(rows[0].seen_at).toISOString(), new Date(clock).toISOString());
    assert.equal(rows[0].visit_date instanceof Date ? rows[0].visit_date.toISOString().slice(0, 10) : String(rows[0].visit_date).slice(0, 10), '2026-10-20');

    // Read again with nothing changed: no new line. The tip on an upcoming visit, seen on a quick read.
    clock += 61 * 60_000;
    await s.sync();
    assert.equal((await tips()).length, 1);
    const soon = w.bookings.find((b) => b.user.id === 3);
    soon.summary = { tip: 15, total: 165 };
    clock += 5 * 60_000;
    await s.sync({ kind: 'near' });
    assert.deepEqual((await tips()).slice(1).map((r) => [Number(r.booking_id), Number(r.tip_from), Number(r.tip_to)]), [[soon.id, 0, 15]]);
    // The Scheduling page's "Changes to handle" is not where tips go.
    assert.ok(!(await s.changes()).items.some((i) => /tip/i.test(i.kind)));
    await db.close();
  });
});
