// Service areas: a cleaner is only offered for visits in a Launch27 location they work in.
// Grace's case: a Cornwall cleaner was being offered for an Ottawa client.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { NO_AREA, searchArea, splitByArea, worksIn } from '../src/schedule/area.js';
import { createSchedule } from '../src/schedule/service.js';
import { openDb } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';

const quiet = { info() {}, warn() {}, error() {} };
const OTTAWA = 165;
const CORNWALL = 168;

describe('service area: where a search looks', () => {
  const customer = { future: [{ date: '2026-11-10', location_id: OTTAWA }], past: [{ date: '2026-10-01', location_id: CORNWALL }] };
  test('the booking being moved decides, whatever the page shows', () => {
    assert.deepEqual(searchArea({ booking: { location_id: CORNWALL }, customer, locations: [OTTAWA] }), { location_ids: [CORNWALL], source: 'booking' });
  });
  test("else the customer's upcoming visits, else their latest past visit", () => {
    assert.deepEqual(searchArea({ customer, locations: [CORNWALL] }), { location_ids: [OTTAWA], source: 'customer' });
    assert.deepEqual(searchArea({ customer: { future: [], past: [{ date: '2026-09-01', location_id: OTTAWA }, { date: '2026-10-01', location_id: CORNWALL }] } }), { location_ids: [CORNWALL], source: 'customer' });
  });
  test('the business the page shows only when nothing is known about the visit', () => {
    assert.deepEqual(searchArea({ customer: { future: [], past: [] }, locations: [OTTAWA, 166] }), { location_ids: [OTTAWA, 166], source: 'view' });
    assert.deepEqual(searchArea({}), { location_ids: null, source: null });
  });
  test('cleaners are split into: work there, no area set, work elsewhere', () => {
    const ann = { id: 1, location_ids: [OTTAWA] };
    const cora = { id: 2, location_ids: [CORNWALL] };
    const nia = { id: 3, location_ids: [] };
    const both = { id: 4, location_ids: [OTTAWA, CORNWALL] };
    const s = splitByArea([ann, cora, nia, both], [OTTAWA]);
    assert.deepEqual(s.pool.map((c) => c.id), [1, 4]);
    assert.deepEqual(s.no_area.map((c) => c.id), [3]);
    assert.deepEqual(s.elsewhere.map((c) => c.id), [2]);
    assert.ok(worksIn(cora, [CORNWALL]) && !worksIn(cora, [OTTAWA]) && !worksIn(nia, [OTTAWA]));
    // Nothing known about where: nobody is left out.
    assert.equal(splitByArea([ann, cora, nia], null).pool.length, 3);
  });
});

// ---------- Find a Slot against a stand-in Launch27 ----------
const NOW = Date.parse('2026-11-02T14:00:00Z'); // Mon Nov 2, 9 am Toronto
const at = (date, hour) => `${date}T${String(hour + 5).padStart(2, '0')}:00:00Z`;
function world() {
  let id = 1000;
  const B = (cust, date, hour, team, loc, place) => ({ id: id++, service_date: at(date, hour), duration: 180, frequency: { name: 'Biweekly - 10% off' }, location: { id: loc }, address: { ...place }, user: { id: cust, name: `Client ${cust}`, tags_info: [] }, services: [{ name: 'Standard clean' }], teams: team ? [{ id: team, hours: 3 }] : [] });
  const ott = { latitude: 45.4, longitude: -75.7, city: 'Ottawa' };
  const cwl = { latitude: 45.02, longitude: -74.73, city: 'Cornwall' };
  const teams = [
    { id: 1, title: '(1)(F)Ann Ottawa', latitude: 45.4, longitude: -75.7, share: 22, tags_info: [], locations: [{ id: OTTAWA, name: 'Ottawa' }] },
    { id: 2, title: '(1)(F)Cora Cornwall', latitude: 45.02, longitude: -74.73, share: 22, tags_info: [], locations: [{ id: CORNWALL, name: 'Cornwall' }] },
    { id: 3, title: '(1)(F)Nia Nowhere', latitude: 45.41, longitude: -75.69, share: 22, tags_info: [] },
    { id: 4, title: '(1)(M)Bo Both', latitude: 45.3, longitude: -75.5, share: 22, tags_info: [], locations: [{ id: OTTAWA, name: 'Ottawa' }, { id: CORNWALL, name: 'Cornwall' }] },
  ];
  const avail = Object.fromEntries(teams.map((t) => [t.id, [1, 2, 3, 4, 5].map((d) => ({ weekday: d, date: null, dayoff: false, start_time: '08:00', end_time: '17:00' }))]));
  const bookings = [
    // Client 1 lives in Ottawa; client 2 in Cornwall. Both have a visit coming with nobody on it.
    B(1, '2026-10-20', 9, 1, OTTAWA, ott), B(1, '2026-11-17', 9, null, OTTAWA, ott),
    B(2, '2026-10-21', 9, 2, CORNWALL, cwl), B(2, '2026-11-18', 9, null, CORNWALL, cwl),
  ];
  const fetchImpl = async (url) => {
    const u = new URL(url);
    const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/latest/login') return json({ bearer: 'b' });
    if (u.pathname === '/v1/staff/teams') return json(Number(u.searchParams.get('offset')) ? [] : teams);
    const m = u.pathname.match(/^\/v1\/staff\/teams\/(\d+)\/availability$/);
    if (m) return json(avail[m[1]]);
    if (u.pathname === '/v1/staff/bookings') {
      const from = u.searchParams.get('from');
      const to = u.searchParams.get('to');
      const off = Number(u.searchParams.get('offset') || 0);
      return json(bookings.filter((b) => b.service_date.slice(0, 10) >= from && b.service_date.slice(0, 10) <= to).slice(off, off + 100));
    }
    return json({ error: 'nf' }, 404);
  };
  return { teams, bookings, fetchImpl };
}

describe('Find a Slot: only cleaners who work where the visit is', () => {
  const setup = async () => {
    const w = world();
    const db = await openDb();
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
    const s = createSchedule({ db, config, fetchImpl: w.fetchImpl, log: quiet, now: () => NOW });
    await s.sync();
    return { w, s };
  };
  const names = (r) => [...new Set(r.slots.map((x) => x.cleaner.name))].sort();

  test('an Ottawa client is never offered a Cornwall-only cleaner, with no location sent by the page', async () => {
    const { s } = await setup();
    const r = await s.findSlots({ customer_id: 1, duration: 180, kind: 'one', limit: 50 });
    assert.deepEqual(names(r), ['Ann Ottawa', 'Bo Both']);
    assert.deepEqual(r.area, { location_ids: [OTTAWA], source: 'customer' });
    assert.equal(r.other_area, 1, 'Cora works elsewhere');
  });

  test('a Cornwall client gets Cornwall cleaners, even when the page is showing the other business', async () => {
    const { s } = await setup();
    const r = await s.findSlots({ customer_id: 2, duration: 180, kind: 'one', limit: 50, locations: [OTTAWA] });
    assert.deepEqual(names(r), ['Bo Both', 'Cora Cornwall']);
    assert.equal(r.area.source, 'customer');
  });

  test('moving a booking: the booking’s own location decides', async () => {
    const { w, s } = await setup();
    const cornwallVisit = w.bookings.find((b) => b.user.id === 2 && !b.teams.length);
    const r = await s.findSlots({ customer_id: 2, duration: 180, kind: 'one', limit: 50, booking_id: cornwallVisit.id });
    assert.deepEqual(r.area, { location_ids: [CORNWALL], source: 'booking' });
    assert.ok(names(r).every((n) => n !== 'Ann Ottawa'));
  });

  test('a cleaner with no service area is left out, and the search says who and why', async () => {
    const { s } = await setup();
    const r = await s.findSlots({ customer_id: 1, duration: 180, kind: 'one', limit: 50 });
    assert.ok(!names(r).includes('Nia Nowhere'));
    assert.deepEqual(r.left_out, [{ id: 3, name: 'Nia Nowhere', reason: NO_AREA }]);
  });

  test('nothing known about the visit: the page’s business is used; with nothing at all, nobody is left out', async () => {
    const { s } = await setup();
    const view = await s.findSlots({ duration: 180, kind: 'one', limit: 50, locations: [CORNWALL] });
    assert.deepEqual(names(view), ['Bo Both', 'Cora Cornwall']);
    assert.equal(view.area.source, 'view');
    const open = await s.findSlots({ duration: 180, kind: 'one', limit: 50 });
    assert.deepEqual(names(open), ['Ann Ottawa', 'Bo Both', 'Cora Cornwall', 'Nia Nowhere']);
    assert.deepEqual(open.left_out, []);
  });

  test('Launch27 sent no locations for anybody: nobody is filtered, rather than an empty list', async () => {
    const w = world();
    for (const t of w.teams) delete t.locations;
    const db = await openDb();
    const s = createSchedule({ db, config: loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' }), fetchImpl: w.fetchImpl, log: quiet, now: () => NOW });
    await s.sync();
    const r = await s.findSlots({ customer_id: 1, duration: 180, kind: 'one', limit: 50 });
    assert.equal(names(r).length, 4);
    assert.deepEqual(r.area, { location_ids: null, source: null });
    assert.deepEqual(r.left_out, []);
  });

  test('the planner’s suggestions for a visit with no cleaner follow the same rule', async () => {
    const { w, s } = await setup();
    const ottawaVisit = w.bookings.find((b) => b.user.id === 1 && !b.teams.length);
    const rec = await s.recommendFor([String(ottawaVisit.id)], 10);
    const offered = rec[String(ottawaVisit.id)].map((c) => c.name).sort();
    assert.deepEqual(offered, ['Ann Ottawa', 'Bo Both']);
    const un = await s.unassigned();
    const cornwall = un.series.find((x) => x.customer === 'Client 2');
    assert.ok(cornwall.candidates.length > 0 && cornwall.candidates.every((c) => ['Cora Cornwall', 'Bo Both'].includes(c.name)));
  });

  test("a partner's account (several clients on one Launch27 account) is placed by its visits", async () => {
    const { w, s } = await setup();
    // Account 9 is a partner in Cornwall: two clients at two addresses, so no single customer record.
    const base = w.bookings.find((b) => b.user.id === 2 && !b.teams.length);
    w.bookings.push({ ...base, id: 2001, user: { id: 9, name: 'Partner Example', email: 'partner@example.com', tags_info: [] }, address: { ...base.address, address: '1 Test St' } });
    w.bookings.push({ ...base, id: 2002, user: { id: 9, name: 'Partner Example', email: 'partner@example.com', tags_info: [] }, address: { ...base.address, address: '2 Test St' } });
    await s.sync();
    const r = await s.findSlots({ customer_id: 9, duration: 180, kind: 'one', limit: 50 });
    assert.deepEqual(r.area, { location_ids: [CORNWALL], source: 'customer' });
    assert.ok(names(r).every((n) => n !== 'Ann Ottawa'));
  });

  test('the usual cleaner works in another area: said so, not silently empty', async () => {
    const { w, s } = await setup();
    // Client 1's usual cleaner is Ann (Ottawa); their next visit is filed under Cornwall.
    w.bookings.find((b) => b.user.id === 1 && !b.teams.length).location = { id: CORNWALL };
    await s.sync();
    const r = await s.findSlots({ customer_id: 1, duration: 180, kind: 'one', cleaner: 'same' });
    assert.equal(r.slots.length, 0);
    assert.deepEqual(r.left_out, [{ id: 1, name: 'Ann Ottawa', reason: 'Works in another service area' }]);
  });
});
