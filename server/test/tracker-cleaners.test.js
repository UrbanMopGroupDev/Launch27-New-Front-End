// Several cleaners on one complaint (two cleaners sent to the same clean).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { createApp } from '../src/app.js';
import { createMockLaunch27 } from '../src/mock/launch27.js';
import { loadConfig } from '../src/config.js';
import { MAX_CLEANERS, cleanerColumns, cleanerTitle, createTracker } from '../src/tracker/service.js';
import { buildCustomerProfile } from '../src/tracker/customer.js';

const quiet = Object.assign(() => {}, { info() {}, warn() {}, error() {}, debug() {} });
const NOW = Date.parse('2026-12-15T15:00:00Z');
const user = { id: 1, name: 'Ana Agent', email: 'ana@example.com' };
const MARIA = { id: 77, name: 'Maria Gonzalez' };
const SHAKAR = { id: 78, name: 'Shakar Ali' };

describe('Several cleaners on one complaint', () => {
  test('the picked list becomes the three columns: every name, the first linked id, the list itself', () => {
    assert.deepEqual(cleanerColumns([MARIA, SHAKAR]), { cleaners: JSON.stringify([MARIA, SHAKAR]), cleaner_name: 'Maria Gonzalez, Shakar Ali', cleaner_id: 77 });
    // One cleaner is stored the way it always was.
    assert.deepEqual(cleanerColumns([MARIA]), { cleaners: '[]', cleaner_name: 'Maria Gonzalez', cleaner_id: 77 });
    assert.deepEqual(cleanerColumns([]), { cleaners: '[]', cleaner_name: null, cleaner_id: null });
    // A name nobody linked can sit beside a linked one; the id kept is the first linked one.
    assert.deepEqual(cleanerColumns([{ name: ' Typed Name ' }, SHAKAR]), { cleaners: JSON.stringify([{ id: null, name: 'Typed Name' }, SHAKAR]), cleaner_name: 'Typed Name, Shakar Ali', cleaner_id: 78 });
    // The same cleaner twice is one cleaner.
    assert.equal(cleanerColumns([MARIA, { ...MARIA }, { name: 'typed  name' }, { name: 'Typed Name' }]).cleaner_name, 'Maria Gonzalez, typed  name');
    assert.throws(() => cleanerColumns('Maria'), /send a list/);
    assert.throws(() => cleanerColumns([{ id: 77 }]), /name missing/);
    assert.throws(() => cleanerColumns([{ id: 'x', name: 'A' }]), /not a valid id/);
    assert.throws(() => cleanerColumns(Array.from({ length: MAX_CLEANERS + 1 }, (_, i) => ({ id: i + 1, name: `Cleaner ${i + 1}` }))), /6 at most/);
  });

  test('create with two cleaners, add and remove, and go back to one', async () => {
    const db = await openDb();
    try {
      await db.query("INSERT INTO users (email, name, role) VALUES ('ana@example.com', 'Ana Agent', 'admin')");
      const t = createTracker({ db, config: { l27Mode: 'mock' }, log: quiet, now: () => NOW });
      const stored = async (id) => (await db.query('SELECT cleaner_id::int AS cleaner_id, cleaner_name, cleaners FROM complaint_records WHERE id = $1', [id])).rows[0];

      let r = (await t.create(user, { title: 'Missed areas', cleaners: [MARIA, SHAKAR] })).record;
      const id = Number(r.id);
      assert.deepEqual(r.cleaners, [MARIA, SHAKAR]);
      assert.deepEqual([Number(r.cleaner_id), r.cleaner_name], [77, 'Maria Gonzalez, Shakar Ali']);

      // The list, and its search, read every name.
      const found = await t.list({ view: 'um-portal-required', q: 'shakar' });
      assert.deepEqual(found.rows.map((x) => [Number(x.id), x.cleaner_name]), [[id, 'Maria Gonzalez, Shakar Ali']]);
      assert.deepEqual(found.rows[0].cleaners, [MARIA, SHAKAR]);

      // A third, typed in; then the first one taken off.
      r = (await t.patch(user, id, { cleaners: [MARIA, SHAKAR, { name: 'New Helper' }] })).record;
      assert.equal(r.cleaner_name, 'Maria Gonzalez, Shakar Ali, New Helper');
      r = (await t.patch(user, id, { cleaners: [SHAKAR, { name: 'New Helper' }] })).record;
      assert.deepEqual([Number(r.cleaner_id), r.cleaner_name, r.cleaners], [78, 'Shakar Ali, New Helper', [SHAKAR, { id: null, name: 'New Helper' }]]);

      // Down to one: stored as a single cleaner again, and still read as a list of one.
      r = (await t.patch(user, id, { cleaners: [SHAKAR] })).record;
      assert.deepEqual(r.cleaners, [SHAKAR]);
      assert.deepEqual(await stored(id), { cleaner_id: 78, cleaner_name: 'Shakar Ali', cleaners: [] });

      // The older ways of setting one cleaner replace a list.
      await t.patch(user, id, { cleaners: [MARIA, SHAKAR] });
      r = (await t.patch(user, id, { cleaner_id: 77, cleaner_name: 'Maria Gonzalez' })).record;
      assert.deepEqual(r.cleaners, [MARIA]);
      await t.patch(user, id, { cleaners: [MARIA, SHAKAR] });
      r = (await t.patch(user, id, { cleaner_name: 'Someone Typed' })).record;
      assert.deepEqual([r.cleaner_id, r.cleaners], [null, [{ id: null, name: 'Someone Typed' }]]);
      assert.deepEqual((await stored(id)).cleaners, []);

      // None at all.
      r = (await t.patch(user, id, { cleaners: [] })).record;
      assert.deepEqual([r.cleaner_id, r.cleaner_name, r.cleaners], [null, null, []]);

      // Another change leaves the cleaners alone.
      await t.patch(user, id, { cleaners: [MARIA, SHAKAR] });
      r = (await t.patch(user, id, { status: 'Awaiting client response' })).record;
      assert.deepEqual(r.cleaners, [MARIA, SHAKAR]);

      // Bulk: the same cleaners on every ticked complaint.
      const other = Number((await t.create(user, { title: 'Second' })).record.id);
      await t.bulk(user, [id, other], { cleaners: [SHAKAR, MARIA] });
      assert.equal((await t.get(other)).record.cleaner_name, 'Shakar Ali, Maria Gonzalez');
      await assert.rejects(t.patch(user, id, { cleaners: [{ id: 5 }] }), /name missing/);
    } finally {
      await db.close();
    }
  });

  test('complaints made before this read as a list of their one cleaner, and linking names leaves lists alone', async () => {
    const db = await openDb();
    try {
      await db.query("INSERT INTO users (email, name, role) VALUES ('ana@example.com', 'Ana Agent', 'admin')");
      const t = createTracker({ db, config: { l27Mode: 'mock' }, log: quiet, now: () => NOW });
      await db.query("INSERT INTO complaint_records (title, cleaner_id, cleaner_name) VALUES ('Linked', 77, 'Maria Gonzalez'), ('Typed', NULL, 'shakar ali'), ('Nobody', NULL, NULL)");
      const rows = Object.fromEntries((await t.list({ view: 'um-portal-required' })).rows.map((r) => [r.title, r.cleaners]));
      assert.deepEqual(rows, { Linked: [MARIA], Typed: [{ id: null, name: 'shakar ali' }], Nobody: [] });

      const two = Number((await t.create(user, { title: 'Two', cleaners: [{ name: 'Shakar Ali' }, MARIA] })).record.id);
      const linked = await t.linkNames([{ id: 77, title: '(OTT) Maria Gonzalez' }, { id: 78, title: 'Shakar Ali' }]);
      assert.equal(linked.cleaners, 1, 'the single typed name is linked');
      const after = Object.fromEntries((await t.list({ view: 'um-portal-required' })).rows.map((r) => [r.title, r.cleaners]));
      assert.deepEqual(after.Typed, [SHAKAR]);
      assert.deepEqual((await t.get(two)).record.cleaners, [{ id: null, name: 'Shakar Ali' }, MARIA], 'a list is as it was picked');
    } finally {
      await db.close();
    }
  });

  test("the customer card's cleaner pattern counts a complaint once for each of its cleaners", () => {
    const complaints = [
      { id: 1, complaint_created_on: '2026-10-01', cleaner_id: 77, cleaner_name: 'Maria Gonzalez', cleaners: [MARIA] },
      { id: 2, complaint_created_on: '2026-11-01', cleaner_id: 78, cleaner_name: 'Shakar Ali', cleaners: [SHAKAR] },
      { id: 3, complaint_created_on: '2026-12-01', cleaner_id: 77, cleaner_name: 'Maria Gonzalez, Shakar Ali', cleaners: [MARIA, SHAKAR] },
    ];
    const p = buildCustomerProfile({ record: complaints[2], complaints, today: '2026-12-15' });
    assert.deepEqual(p.cleaners.top.map((c) => [c.name, c.n]), [['Maria Gonzalez', 2], ['Shakar Ali', 2]]);
    assert.equal(p.cleaners.pattern, 'same_cleaner');
    assert.equal(p.cleaners.this_cleaner_before, 1);
    // A first complaint about two cleaners is one visit's crew, not "different cleaners".
    const first = buildCustomerProfile({ record: complaints[2], complaints: [complaints[2]], today: '2026-12-15' });
    assert.deepEqual([first.cleaners.pattern, first.cleaners.top, first.cleaners.this_cleaner_before], ['one', [{ name: 'Maria Gonzalez, Shakar Ali', n: 1 }], 0]);
    // Without the list (an older row), it is the one cleaner, as before.
    const old = buildCustomerProfile({ record: { id: 1, cleaner_id: 77, cleaner_name: 'Maria Gonzalez' }, complaints: [{ id: 1, complaint_created_on: '2026-10-01', cleaner_id: 77, cleaner_name: 'Maria Gonzalez' }], today: '2026-12-15' });
    assert.deepEqual([old.cleaners.pattern, old.cleaners.top.length, old.cleaners.this_cleaner_before], ['one', 1, 0]);
  });

  test("over the API: picked cleaners get Launch27's names, never the browser's", async () => {
    const db = await openDb();
    const mock = createMockLaunch27({ password: 'demo' });
    const config = loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo', COMPLAINT_CASE_V2: '0' });
    const server = createApp(config, { db, fetchImpl: mock, log: quiet }).listen(0);
    await new Promise((r) => server.once('listening', r));
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const cookie = (await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'ben@example.com', password: 'demo' }) })).headers.get('set-cookie').split(';')[0];
      const call = async (path, method = 'GET', body) => {
        const res = await fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json() };
      };
      const teams = (await call('/l27/v1/staff/teams?limit=3')).body;
      const [a, b, c] = teams;
      const names = [a, b, c].map(cleanerTitle);

      const made = await call('/api/tracker/complaints', 'POST', { title: 'Missed Areas : two cleaners', customer_name: 'Ada Example', complaint_notes: 'Missed the kitchen', complaint_type: 'Quality of Cleaning', cleaners: [{ id: a.id, name: 'Not This Name' }, { id: b.id }] });
      assert.equal(made.status, 201);
      assert.deepEqual(made.body.record.cleaners, [{ id: a.id, name: names[0] }, { id: b.id, name: names[1] }]);
      assert.equal(made.body.record.cleaner_name, `${names[0]}, ${names[1]}`);
      const id = made.body.record.id;

      const added = await call(`/api/tracker/complaints/${id}`, 'PATCH', { cleaners: [{ id: a.id }, { id: b.id }, { id: c.id }, { name: 'Typed Helper' }] });
      assert.equal(added.body.record.cleaner_name, `${names.join(', ')}, Typed Helper`);
      assert.equal((await call(`/api/tracker/complaints/${id}`, 'PATCH', { cleaners: [{ id: 999999 }] })).status, 400);
      assert.equal((await call(`/api/tracker/complaints/${id}`, 'PATCH', { cleaners: 'Maria' })).status, 400);
      // One cleaner picked the old way still works.
      const one = await call(`/api/tracker/complaints/${id}`, 'PATCH', { cleaner_id: b.id });
      assert.deepEqual(one.body.record.cleaners, [{ id: b.id, name: names[1] }]);
      assert.equal((await call(`/api/tracker/complaints/${id}`)).body.record.cleaner_name, names[1]);
    } finally {
      server.close();
      await db.close();
    }
  });
});
