// Cleaner-side preferences: a cleaner's own pet and smoking rules (their Launch27 tags) against
// what a home is known to have (the booking form's "Any Pets?" answer, the client's tags).
// A clash is never offered, and the reason is always sent back. Made-up people throughout.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanerAvoids, homeClash, homeFacts, petsAnswer } from '../src/schedule/home-prefs.js';
import { parseCleaner, rankCleaners } from '../src/schedule/rules.js';
import { createSchedule, homeOf } from '../src/schedule/service.js';
import { createWriteLog } from '../src/writes.js';
import { openDb } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';

const fixtures = JSON.parse(readFileSync(new URL('../../web/src/lib/cleanerPrefs.fixtures.json', import.meta.url), 'utf8'));
const quiet = { info() {}, warn() {}, error() {} };
const mk = (id, title, tags = []) => parseCleaner({ id, title, latitude: 45.4, longitude: -75.7, tags_info: tags.map((name) => ({ name })) });
const pets = (label, other = '') => [{ id: 267, title: 'Parking on Premise?', values: [{ label: 'Yes' }] }, { id: 270, title: 'Any Pets?', values: [{ label, other }] }];

describe('cleaner preferences: reading (the same list the Dispatch board is tested on)', () => {
  for (const c of fixtures.cleaners) test(`cleaner tags ${JSON.stringify(c.tags)}`, () => assert.deepEqual(cleanerAvoids(c.tags), c.avoids));
  for (const h of fixtures.homes) test(`home: answer ${JSON.stringify(h.answer)}, tags ${JSON.stringify(h.tags)}`, () => assert.deepEqual(homeFacts(h.answer, h.tags), h.home));
  for (const x of fixtures.clashes) test(`${JSON.stringify(x.cleaner)} at ${JSON.stringify(x.home)} -> ${x.clash}`, () => assert.equal(homeClash(cleanerAvoids(x.cleaner), x.home), x.clash));

  test('the cleaner keeps their rules after their tags are read, as tag objects too', () => {
    const c = mk(1, '(1)(F)Ada Example', ['Vehicle', 'Pet allergy', 'Non-smoking only']);
    assert.deepEqual(c.rules.avoids, { pets: 'Pet allergy', cats: null, dogs: null, smoking: 'Non-smoking homes only' });
    assert.equal(c.rules.afraidOfDogs, false);
  });

  test('the "Any Pets?" answer is found among the booking form answers', () => {
    assert.equal(petsAnswer(pets('Yes - Dog')), 'Yes - Dog');
    assert.equal(petsAnswer(pets('Yes - Other', '2 cats')), 'Yes - Other 2 cats');
    assert.equal(homeFacts(petsAnswer(pets('Yes - Other', '2 cats'))).pets, 'cat');
    assert.equal(homeFacts(petsAnswer(pets('Yes - Other', 'a rabbit'))).pets, 'other');
    assert.equal(petsAnswer([{ id: 267, title: 'Parking on Premise?', values: [{ label: 'Yes' }] }]), null);
    assert.equal(petsAnswer([{ id: 270, title: 'Any Pets?', values: [] }]), null);
    assert.equal(petsAnswer(null), null);
  });

  test('a tag that names a cleaner says nothing about the home', () => {
    assert.deepEqual(homeFacts(null, ['Do not assign Cat', 'Prefers Kitten', 'DO NOT assign Smokey']), { pets: null, smoking: false });
  });

  test("a client's home: the next visit's answer, else the latest past one", () => {
    const v = (date, answer) => ({ date, pets: answer });
    assert.equal(homeOf({ past: [v('2026-10-01', 'Yes - Cat'), v('2026-10-15', 'No Pets')], future: [v('2026-11-20', 'Yes - Dog'), v('2026-11-06', 'Yes - Cat and Dog')], tags: [] }).pets, 'cat_dog');
    assert.equal(homeOf({ past: [v('2026-10-15', 'No Pets'), v('2026-10-01', 'Yes - Cat')], future: [v('2026-11-06', null)], tags: [] }).pets, 'none');
    assert.deepEqual(homeOf({ past: [], future: [], tags: ['Smoker'] }), { pets: null, smoking: true });
    assert.deepEqual(homeOf(null, ['Has a dog']), { pets: 'dog', smoking: false });
  });
});

describe('cleaner preferences: ranking', () => {
  const ctxOf = (told = []) => ({ windowFor: () => [8 * 60, 17 * 60], busyFor: () => [], onHomeClash: (c, reason) => told.push([c.id, reason]) });
  const job = (home) => ({ dates: ['2026-11-04'], start: 13 * 60, duration: 120, place: { lat: 45.41, lng: -75.7 }, kind: 'one', prefs: home === undefined ? undefined : { home } });
  const ada = mk(1, '(1)(F)Ada Example', ['Pet allergy']);
  const bea = mk(2, '(1)(F)Bea Sample', ['Afraid of dogs']);
  const cal = mk(3, '(1)(M)Cal Test');
  const dee = mk(4, '(1)(F)Dee Example', ['Non-smoking only']);
  const all = [ada, bea, cal, dee];

  test('a home with a dog: the pet-allergic cleaner and the one afraid of dogs are not offered, and why is told', () => {
    const told = [];
    const out = rankCleaners(job({ pets: 'dog', smoking: false }), all, ctxOf(told));
    assert.deepEqual(out.map((x) => x.cleaner_id).sort(), [3, 4]);
    assert.deepEqual(told, [[1, 'Pet allergy: the home has a dog'], [2, 'Afraid of dogs: the home has a dog']]);
  });

  test('a home with a cat: only the pet-allergic cleaner is left out', () => {
    const told = [];
    assert.deepEqual(rankCleaners(job({ pets: 'cat', smoking: false }), all, ctxOf(told)).map((x) => x.cleaner_id).sort(), [2, 3, 4]);
    assert.deepEqual(told, [[1, 'Pet allergy: the home has a cat']]);
  });

  test("a client tagged as a smoker: the non-smoking-only cleaner is left out", () => {
    const told = [];
    assert.deepEqual(rankCleaners(job({ pets: 'none', smoking: true }), all, ctxOf(told)).map((x) => x.cleaner_id).sort(), [1, 2, 3]);
    assert.deepEqual(told, [[4, "Non-smoking homes only: the client's tags say they smoke"]]);
  });

  test('nothing known about the home, or no pets: everyone is offered and nobody is named', () => {
    for (const home of [undefined, null, { pets: null, smoking: false }, { pets: 'none', smoking: false }]) {
      const told = [];
      assert.deepEqual(rankCleaners(job(home), all, ctxOf(told)).map((x) => x.cleaner_id).sort(), [1, 2, 3, 4]);
      assert.deepEqual(told, []);
    }
  });

  test('a cleaner read before this was built (no rules kept) is offered as before', () => {
    const old = { ...cal, id: 9, rules: { ...cal.rules, avoids: undefined } };
    assert.deepEqual(rankCleaners(job({ pets: 'dog', smoking: true }), [old], ctxOf()).map((x) => x.cleaner_id), [9]);
  });
});

const NOW = Date.parse('2026-11-02T14:00:00Z'); // Mon Nov 2, 9 am Toronto
const at = (date, hour) => `${date}T${String(hour + 5).padStart(2, '0')}:00:00Z`;
function world() {
  const team = (id, title, tags) => ({ id, title, latitude: 45.4, longitude: -75.7, share: 22, tags_info: tags.map((name) => ({ name })), locations: [{ id: 1 }] });
  const teams = [
    team(1, '(1)(F)Ada Example', ['Pet allergy']),
    team(2, '(1)(F)Bea Sample', ['Afraid of dogs']),
    team(3, '(1)(M)Cal Test', []),
    team(4, '(1)(F)Dee Example', ['Non-smoking only', 'No cats']),
  ];
  const week = [1, 2, 3, 4, 5].map((d) => ({ weekday: d, date: null, dayoff: false, start_time: '08:00', end_time: '17:00' }));
  const visit = (id, date, userId, name, tags, answer, teamIds = []) => ({
    id, service_date: at(date, 9), duration: 120, frequency: { name: 'One time' }, address: { latitude: 45.41, longitude: -75.7, city: 'Ottawa', full_address: `${userId} Test St` },
    user: { id: userId, name, tags_info: tags.map((n) => ({ name: n })) }, teams: teamIds.map((t) => ({ id: t, hours: 2 })), services: [{ name: 'Standard clean' }], location: { id: 1 },
    custom_fields: answer ? pets(answer) : [],
  });
  const bookings = [
    visit(901, '2026-11-10', 1, 'Dog Home', [], 'Yes - Dog'),
    visit(902, '2026-11-10', 2, 'Cat Smoker', ['Smoker'], 'Yes - Cat'),
    visit(903, '2026-11-10', 3, 'No Pets Home', ['VIP'], 'No Pets'),
    visit(904, '2026-11-10', 4, 'Not Asked', [], null),
    visit(905, '2026-11-10', 5, 'Tagged Dog', ['Has a dog'], 'No Pets', [3]),
  ];
  const profile = { 2: ['Smoker'], 3: ['VIP', 'Smoking household'] };
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push(`${init.method || 'GET'} ${u.pathname}`);
    const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/latest/login') return json({ bearer: 'b' });
    if (u.pathname === '/v1/staff/teams') return json(Number(u.searchParams.get('offset')) ? [] : teams);
    if (/^\/v1\/staff\/teams\/\d+\/availability$/.test(u.pathname)) return json(week);
    const cust = u.pathname.match(/^\/v1\/staff\/customers\/(\d+)$/);
    if (cust) return json({ id: Number(cust[1]), tags_info: (profile[cust[1]] || []).map((name) => ({ name })) });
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
async function planner() {
  const db = await openDb();
  const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' });
  const w = world();
  const s = createSchedule({ db, config, fetchImpl: w.fetchImpl, log: quiet, now: () => NOW, writes: createWriteLog({ db }) });
  await s.sync();
  return { s, w, db };
}
const offered = (r) => [...new Set(r.slots.map((x) => x.cleaner.id))].sort();

describe('cleaner preferences: Find a Slot', () => {
  test('a clash is never offered, and everyone left out is named with the reason', async () => {
    const { s } = await planner();
    const q = { duration: 120, kind: 'one', from: '2026-11-05', days: 1 };

    const dog = await s.findSlots({ ...q, customer_id: 1 });
    assert.deepEqual(offered(dog), [3, 4]);
    assert.deepEqual(dog.home_left_out, [
      { id: 1, name: 'Ada Example', reason: 'Pet allergy: the home has a dog' },
      { id: 2, name: 'Bea Sample', reason: 'Afraid of dogs: the home has a dog' },
    ]);
    assert.deepEqual(dog.home, { pets: 'dog', smoking: false });

    // A cat and a smoker's tag: Ada (pets) and Dee (no cats; the first reason is the one shown).
    const cat = await s.findSlots({ ...q, customer_id: 2 });
    assert.deepEqual(offered(cat), [2, 3]);
    assert.deepEqual(cat.home_left_out, [
      { id: 1, name: 'Ada Example', reason: 'Pet allergy: the home has a cat' },
      { id: 4, name: 'Dee Example', reason: 'No cats: the home has a cat' },
    ]);

    // No pets, not a smoker: everyone, nobody named.
    const none = await s.findSlots({ ...q, customer_id: 3 });
    assert.deepEqual(offered(none), [1, 2, 3, 4]);
    assert.deepEqual(none.home_left_out, []);

    // The question was never answered: nothing is known, so nobody is left out on a guess.
    const unknown = await s.findSlots({ ...q, customer_id: 4 });
    assert.deepEqual(offered(unknown), [1, 2, 3, 4]);
    assert.deepEqual(unknown.home, { pets: null, smoking: false });

    // The form says no pets but the client's tag names a dog: the tag counts.
    const tagged = await s.findSlots({ ...q, customer_id: 5 });
    assert.deepEqual(offered(tagged), [3, 4]);

    // A new client (no customer yet): nothing known, everyone offered.
    const lead = await s.findSlots({ ...q, lat: 45.41, lng: -75.7 });
    assert.deepEqual(offered(lead), [1, 2, 3, 4]);
    assert.deepEqual([lead.home_left_out, lead.home], [[], null]);
  });

  test("a smoking tag added to the client's Launch27 profile since the last sync counts at once", async () => {
    const { s } = await planner();
    const r = await s.findSlots({ duration: 120, kind: 'one', from: '2026-11-05', days: 1, customer_id: 3 }, 'bearer');
    assert.deepEqual(offered(r), [1, 2, 3]);
    assert.deepEqual(r.home_left_out, [{ id: 4, name: 'Dee Example', reason: "Non-smoking homes only: the client's tags say they smoke" }]);
  });
});

describe('cleaner preferences: picking a cleaner by hand', () => {
  test('the booking form is told who clashes and why', async () => {
    const { s } = await planner();
    const w = await s.clientWishes(1, null);
    assert.deepEqual(w.blocked, [
      { id: 1, name: 'Ada Example', reason: 'Pet allergy: the home has a dog' },
      { id: 2, name: 'Bea Sample', reason: 'Afraid of dogs: the home has a dog' },
    ]);
    assert.deepEqual((await s.clientWishes(3, null)).blocked, []);
  });

  test('the planner refuses to assign a clash, says why, and sends nothing to Launch27', async () => {
    const { s, w } = await planner();
    const before = w.calls.length;
    await assert.rejects(
      () => s.assign({ visit_keys: ['901'], cleaner_id: 1 }, 'bearer'),
      (e) => e.status === 409 && e.code === 'client_wishes' && /Ada Example can't take Dog Home's visit\. Pet allergy: the home has a dog/.test(e.message),
    );
    assert.deepEqual(w.calls.slice(before).filter((c) => !c.startsWith('GET ')), []);
  });

  test("the cleaner's plan lists their own rules", async () => {
    const { s } = await planner();
    const list = (await s.cleaners()).cleaners;
    assert.deepEqual(list.map((c) => [c.name, c.rules.avoids]), [
      ['Ada Example', { pets: 'Pet allergy', cats: null, dogs: null, smoking: null }],
      ['Bea Sample', { pets: null, cats: null, dogs: 'Afraid of dogs', smoking: null }],
      ['Cal Test', { pets: null, cats: null, dogs: null, smoking: null }],
      ['Dee Example', { pets: null, cats: 'No cats', dogs: null, smoking: 'Non-smoking homes only' }],
    ]);
  });
});
