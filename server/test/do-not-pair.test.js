import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseCleaner, rankCleaners, workingWindow } from '../src/schedule/rules.js';
import { clashes, pairsOut, resolvePairs } from '../src/schedule/pairs.js';
import { createSchedule } from '../src/schedule/service.js';
import { createWriteLog } from '../src/writes.js';
import { openDb } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';

const quiet = { info() {}, warn() {}, error() {} };
const mk = (id, title, tags = []) => parseCleaner({ id, title, latitude: 45.4, longitude: -75.7, tags_info: tags.map((name) => ({ name })) });

describe('do not pair: tags matched to cleaners', () => {
  test('tagged on one cleaner, it holds both ways', () => {
    const r = resolvePairs([mk(1, '(1)(F)Ada Example', ['Do not pair with Bea']), mk(2, '(1)(F)Bea Sample'), mk(3, '(1)(M)Cal Test')]);
    assert.deepEqual(r.pairs, [{ a: { id: 1, name: 'Ada Example' }, b: { id: 2, name: 'Bea Sample' } }]);
    assert.deepEqual(clashes(r, 1, [2, 3]), [2]);
    assert.deepEqual(clashes(r, 2, [1, 3]), [1], 'Bea has no tag, but must not be paired with Ada either');
    assert.deepEqual(clashes(r, 3, [1, 2]), []);
    assert.deepEqual([r.unmatched, r.ambiguous, r.unread], [[], [], []]);
  });

  test('tagged on both: still one pair', () => {
    const r = resolvePairs([mk(1, '(1)(F)Ada Example', ['Do not pair with Bea']), mk(2, '(1)(F)Bea Sample', ['DO NOT PAIR WITH ADA'])]);
    assert.equal(r.pairs.length, 1);
  });

  test('a name two cleaners share warns for both and is reported; a last initial settles it', () => {
    const team = (tag) => [mk(1, '(1)(F)Ada Example', [tag]), mk(2, '(1)(F)Maria Alpha'), mk(3, '(1)(F)Maria Beta')];
    const loose = resolvePairs(team('Do not pair with Maria'));
    assert.deepEqual(clashes(loose, 1, [2, 3]), [2, 3]);
    assert.deepEqual(loose.ambiguous, [{ cleaner_id: 1, cleaner: 'Ada Example', tag: 'Do not pair with Maria', name: 'maria', matches: ['Maria Alpha', 'Maria Beta'] }]);
    const exact = resolvePairs(team('Do not pair with Maria B'));
    assert.deepEqual(clashes(exact, 1, [2, 3]), [3]);
    assert.deepEqual(exact.ambiguous, []);
    const full = resolvePairs(team('Do not pair with Maria Beta'));
    assert.deepEqual(clashes(full, 1, [2, 3]), [3]);
    assert.deepEqual(full.ambiguous, []);
  });

  test('two with the name, one no longer working: it means the one who is', () => {
    const r = resolvePairs([mk(1, '(1)(F)Ada Example', ['Do not pair with Maria']), mk(2, '(1)(F)Maria Alpha'), mk(3, 'ON HOLD(1)(F)Maria Beta')]);
    assert.deepEqual(clashes(r, 1, [2, 3]), [2]);
    assert.deepEqual(r.ambiguous, []);
  });

  test('a name nobody has, and a tag that could not be read, are reported, never guessed', () => {
    const r = resolvePairs([mk(1, '(1)(F)Ada Example', ['Do not pair with Zed', 'Pairing: ask the office first']), mk(2, '(1)(F)Bea Sample')]);
    assert.equal(r.pairs.length, 0);
    assert.deepEqual(r.unmatched, [{ cleaner_id: 1, cleaner: 'Ada Example', tag: 'Do not pair with Zed', name: 'zed' }]);
    assert.deepEqual(r.unread, [{ cleaner_id: 1, cleaner: 'Ada Example', tag: 'Pairing: ask the office first' }]);
    assert.deepEqual(Object.keys(pairsOut(r)), ['pairs', 'unmatched', 'ambiguous', 'unread'], 'no Map sent to the page');
  });

  test('other ways of writing it: "don\'t", "never", several names, a near spelling, never themselves', () => {
    const r = resolvePairs([
      mk(1, '(1)(F)Ada Example', ["Don't pair with Bea & Cal"]),
      mk(2, '(1)(F)Bea Sample'),
      mk(3, '(1)(M)Cal Test', ['Never pair with Silvia']),
      mk(4, '(1)(F)Sylvia Demo'),
      mk(5, '(1)(F)Dee Example', ['Do not pair with Dee']),
    ]);
    assert.deepEqual(clashes(r, 1, [2, 3, 4, 5]), [2, 3]);
    assert.deepEqual(clashes(r, 3, [1, 2, 4, 5]), [1, 4]);
    assert.equal(r.unmatched.length, 1, 'Dee names only herself: reported, not paired with herself');
  });
});

describe('do not pair: suggestions', () => {
  const rows = [1, 2, 3, 4, 5].map((d) => ({ weekday: d, date: null, dayoff: false, start_time: '09:00', end_time: '17:00' }));
  test('a cleaner is never suggested to join someone they must not be paired with', () => {
    const cleaners = [mk(1, '(1)(F)Ada Example', ['Do not pair with Bea']), mk(2, '(1)(F)Bea Sample'), mk(3, '(1)(M)Cal Test')].map((c) => ({ ...c, availability: rows }));
    const ctx = { today: '2026-11-02', pairs: resolvePairs(cleaners), windowFor: (c, d) => workingWindow(c.availability, d), busyFor: () => [], weekLoad: () => ({ booked: 10, capacity: 40 }) };
    const job = { dates: ['2026-11-03'], start: 600, duration: 180, place: { lat: 45.401, lng: -75.701 }, kind: 'one' };
    const ids = (j) => rankCleaners(j, cleaners, ctx).map((r) => r.cleaner_id).sort();
    assert.deepEqual(ids(job), [1, 2, 3], 'a visit with nobody on it: everyone is offered');
    assert.deepEqual(ids({ ...job, withIds: [1] }), [1, 3], 'joining Ada: Bea is not offered');
    assert.deepEqual(ids({ ...job, withIds: [2] }), [2, 3], 'joining Bea: Ada is not offered (the tag is on Ada only)');
    assert.deepEqual(ids({ ...job, withIds: [3] }), [1, 2, 3]);
  });
});

// ---------- the planner against a stand-in Launch27 ----------
const NOW = Date.parse('2026-11-02T14:00:00Z'); // Mon Nov 2, 9 am Toronto
const at = (date, hour) => `${date}T${String(hour + 5).padStart(2, '0')}:00:00Z`;
function world() {
  const teams = [
    { id: 1, title: '(1)(F)Ada Example', latitude: 45.4, longitude: -75.7, share: 22, tags_info: [{ name: 'Do not pair with Bea' }, { name: 'Do not pair with Zed' }] },
    { id: 2, title: '(1)(F)Bea Sample', latitude: 45.41, longitude: -75.69, share: 22, tags_info: [] },
    { id: 3, title: '(1)(M)Cal Test', latitude: 45.4, longitude: -75.7, share: 22, tags_info: [] },
    { id: 4, title: '(1)(F)Dee Example', latitude: 45.4, longitude: -75.7, share: 22, tags_info: [] },
  ];
  const week = [1, 2, 3, 4, 5].map((d) => ({ weekday: d, date: null, dayoff: false, start_time: '08:00', end_time: '17:00' }));
  const booking = (id, cust, date, hour, team) => ({
    id, service_date: at(date, hour), duration: 180, frequency: { name: 'One time' }, address: { latitude: 45.4, longitude: -75.7, city: 'Ottawa', full_address: `${cust} Test St` },
    user: { id: cust, name: `Client ${cust}`, tags_info: [] }, teams: team.map((t) => ({ id: t, hours: 3 })), services: [{ name: 'Standard clean' }], location: { id: 1 },
  });
  const bookings = [
    booking(900, 1, '2026-11-04', 9, [1, 3]), // Ada and Cal share this visit
    booking(901, 2, '2026-11-05', 9, [4]), // Dee on her own
  ];
  const fetchImpl = async (url) => {
    const u = new URL(url);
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
  return { fetchImpl };
}

describe('do not pair: the planner', () => {
  test('the pairs and the tags that match nobody are listed; moving a shared visit never offers a restricted cleaner, and says so', async () => {
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const s = createSchedule({ db, config, fetchImpl: world().fetchImpl, log: quiet, now: () => NOW, writes: createWriteLog({ db }) });
    await s.sync();

    const p = (await s.cleaners()).pairs;
    assert.deepEqual(p.pairs, [{ a: { id: 1, name: 'Ada Example' }, b: { id: 2, name: 'Bea Sample' } }]);
    assert.deepEqual(p.unmatched.map((x) => x.tag), ['Do not pair with Zed']);

    // Moving the visit Ada and Cal share: Bea is not offered to join it (Ada is on it); Dee is.
    const shared = await s.findSlots({ customer_id: 1, duration: 180, kind: 'one', booking_id: 900 });
    const offered = new Set(shared.slots.map((x) => x.cleaner.id));
    assert.ok(!offered.has(2), 'Bea is never offered for a visit Ada is on');
    assert.ok(offered.has(4) && offered.has(1) && offered.has(3), 'everyone else is, including the two already on it');
    assert.deepEqual(shared.pair_left_out, [{ id: 2, name: 'Bea Sample', reason: "Don't pair with Ada Example" }]);

    // A visit with one cleaner, or a new booking: nobody is left out (whoever is picked takes it alone).
    const single = await s.findSlots({ customer_id: 2, duration: 180, kind: 'one', booking_id: 901 });
    assert.deepEqual(single.pair_left_out, []);
    assert.ok(single.slots.some((x) => x.cleaner.id === 2));
    const fresh = await s.findSlots({ customer_id: 1, duration: 180, kind: 'one' });
    assert.deepEqual(fresh.pair_left_out, []);
    assert.ok(fresh.slots.some((x) => x.cleaner.id === 2));
  });
});
